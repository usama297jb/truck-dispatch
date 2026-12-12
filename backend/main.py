"""Dispatch Desk backend — FastAPI + SQLite.
Run from backend\\ with the venv active:  uvicorn main:app --reload --port 8000
Docs (interactive): http://localhost:8000/docs
Folder layout: dispatch-desk\\{frontend, backend, data} — data\\crm.db is the single source of truth.
"""
import asyncio
import json
import secrets
import shutil
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

import requests
from fastapi import (BackgroundTasks, Depends, FastAPI, File, Form, Header,
                     HTTPException, Request, UploadFile)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

import db
from db import DATA, DOCS_DIR, audit, connect

app = FastAPI(title="Dispatch Desk API", version="2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173", "tauri://localhost"],
    allow_methods=["*"], allow_headers=["*"],
)

SCRIPTS = {
    "scraper": db.BASE / "backend" / "scripts" / "scraper.py",
    "scheduler": db.BASE / "backend" / "scripts" / "followup_scheduler.py",
    "profiles": db.BASE / "backend" / "scripts" / "profile_manager.py",
}
DET_FREE_HOURS = 2.0
DET_RATE = 50.0
COST_PER_MILE = 1.65
# Staff sign-ins expire after this many hours (env DD_SESSION_TTL_HOURS overrides).
SESSION_TTL_HOURS = int(__import__("os").environ.get("DD_SESSION_TTL_HOURS", "168"))

# ---------------------------------------------------------------- auth
class LoginIn(BaseModel):
    username: str
    password: str


def current_user(authorization: Optional[str] = Header(None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Login required")
    token = authorization[7:]
    con = connect()
    row = con.execute(
        "SELECT u.id, u.username, u.role, s.created_at FROM sessions s JOIN users u ON u.id=s.user_id"
        " WHERE s.token=?",
        (token,),
    ).fetchone()
    if row and row["created_at"] and row["created_at"] < (
        datetime.now(timezone.utc) - timedelta(hours=SESSION_TTL_HOURS)
    ).strftime("%Y-%m-%d %H:%M:%S"):
        con.execute("DELETE FROM sessions WHERE token=?", (token,))
        con.commit()
        row = None
    con.close()
    if not row:
        raise HTTPException(401, "Invalid or expired session")
    return {"id": row["id"], "username": row["username"], "role": row["role"]}


def admin_only(user: dict = Depends(current_user)) -> dict:
    if user["role"] != "admin":
        raise HTTPException(403, "Admin role required")
    return user


@app.post("/api/login")
def login(body: LoginIn):
    con = connect()
    u = con.execute("SELECT * FROM users WHERE username=?", (body.username,)).fetchone()
    if not u or db.hash_password(body.password, u["salt"]) != u["pass_hash"]:
        con.close()
        raise HTTPException(401, "Wrong username or password")
    token = secrets.token_hex(32)
    con.execute("INSERT INTO sessions(token, user_id) VALUES(?,?)", (token, u["id"]))
    audit(con, u["username"], "LOGIN", "session created")
    con.commit()
    con.close()
    return {"token": token, "username": u["username"], "role": u["role"]}


@app.post("/api/logout")
def logout(authorization: Optional[str] = Header(None), user: dict = Depends(current_user)):
    con = connect()
    con.execute("DELETE FROM sessions WHERE token=?", (authorization[7:],))
    con.commit()
    con.close()
    return {"ok": True}


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return user


class UserIn(BaseModel):
    username: str
    password: str
    role: str = "dispatcher"


@app.post("/api/users")
def create_user(body: UserIn, admin: dict = Depends(admin_only)):
    if body.role not in ("admin", "dispatcher", "sales", "broker", "carrier"):
        raise HTTPException(400, "role must be admin, dispatcher, sales, broker or carrier")
    salt = secrets.token_hex(16)
    con = connect()
    try:
        con.execute(
            "INSERT INTO users(username, pass_hash, salt, role) VALUES(?,?,?,?)",
            (body.username, db.hash_password(body.password, salt), salt, body.role),
        )
        audit(con, admin["username"], "USER_CREATED", f"{body.username} ({body.role})")
        con.commit()
    except Exception:
        raise HTTPException(400, "Username already exists")
    finally:
        con.close()
    return {"ok": True}


@app.get("/api/users")
def list_users(admin: dict = Depends(admin_only)):
    con = connect()
    rows = con.execute("SELECT id, username, role, created_at FROM users").fetchall()
    con.close()
    return [dict(r) for r in rows]

# ---------------------------------------------------------------- leads & outreach
@app.get("/api/leads")
def list_leads(type: str = "", state: str = "", min_score: int = 0,
               user: dict = Depends(current_user)):
    con = connect()
    q = "SELECT * FROM companies WHERE score>=?"
    args = [min_score]
    if type:
        q += " AND type=?"; args.append(type)
    if state:
        q += " AND state=?"; args.append(state)
    rows = con.execute(q + " ORDER BY score DESC", args).fetchall()
    con.close()
    return [dict(r) for r in rows]


class LeadIn(BaseModel):
    type: str
    dot: str
    mc: str = ""
    name: str
    state: str = ""
    pu: int = 0
    auth_age_days: int = 0
    score: int = 0
    email: str = ""
    phone: str = ""


@app.post("/api/leads")
def add_lead(body: LeadIn, user: dict = Depends(current_user)):
    con = connect()
    try:
        con.execute(
            "INSERT INTO companies(type,dot,mc,name,state,pu,auth_age_days,score,email,phone)"
            " VALUES(?,?,?,?,?,?,?,?,?,?)",
            (body.type, body.dot, body.mc, body.name, body.state, body.pu,
             body.auth_age_days, body.score, body.email, body.phone),
        )
        audit(con, user["username"], "LEAD_ADDED", f"{body.name} DOT {body.dot}")
        con.commit()
    except Exception:
        raise HTTPException(400, "DOT already exists")
    finally:
        con.close()
    return {"ok": True}


@app.get("/api/outreach")
def list_outreach(user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute(
        "SELECT o.*, c.name AS company, c.state FROM outreach o"
        " LEFT JOIN companies c ON c.id=o.company_id ORDER BY o.id"
    ).fetchall()
    con.close()
    return [dict(r) for r in rows]


class OutreachPatch(BaseModel):
    status: Optional[str] = None
    intent: Optional[str] = None
    days: Optional[int] = None


@app.patch("/api/outreach/{oid}")
def patch_outreach(oid: int, body: OutreachPatch, user: dict = Depends(current_user)):
    allowed = {"new", "sent", "followup", "replied", "qual", "cold"}
    con = connect()
    row = con.execute("SELECT * FROM outreach WHERE id=?", (oid,)).fetchone()
    if not row:
        con.close(); raise HTTPException(404, "Contact not found")
    if body.status:
        if body.status not in allowed:
            con.close(); raise HTTPException(400, "Bad status")
        con.execute("UPDATE outreach SET status=?, last_sent=? WHERE id=?",
                    (body.status, datetime.now().isoformat(timespec="seconds"), oid))
        if body.status == "qual":
            con.execute("UPDATE outreach SET qual_sent=1 WHERE id=?", (oid,))
    if body.intent is not None:
        con.execute("UPDATE outreach SET intent=? WHERE id=?", (body.intent, oid))
        if body.intent == "stop":
            con.execute("UPDATE outreach SET status='cold' WHERE id=?", (oid,))
    if body.days is not None:
        con.execute("UPDATE outreach SET days=? WHERE id=?", (body.days, oid))
    audit(con, user["username"], "OUTREACH_UPDATED", f"id {oid}: {body.status or body.intent}")
    con.commit(); con.close()
    return {"ok": True}


@app.post("/api/outreach/{oid}/send")
def send_outreach(oid: int, user: dict = Depends(current_user)):
    """Queues a real send via followup_scheduler (background job) and advances status."""
    con = connect()
    row = con.execute("SELECT * FROM outreach WHERE id=?", (oid,)).fetchone()
    if not row:
        con.close(); raise HTTPException(404, "Contact not found")
    if row["status"] in ("cold", "replied", "qual"):
        con.close(); raise HTTPException(400, f"Blocked: contact is {row['status']} — no further outreach")
    nxt = "sent" if row["status"] == "new" else "followup"
    con.execute("UPDATE outreach SET status=?, last_sent=? WHERE id=?",
                (nxt, datetime.now().isoformat(timespec="seconds"), oid))
    audit(con, user["username"], "OUTREACH_QUEUED", f"{row['email']} → {nxt}")
    con.commit(); con.close()
    job_id = run_script_job("scheduler")
    return {"ok": True, "status": nxt, "job_id": job_id}

# ---------------------------------------------------------------- carriers, packets, loads, trucks
@app.get("/api/carriers")
def list_carriers(user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute("SELECT * FROM carriers ORDER BY id").fetchall()
    con.close()
    return [dict(r) for r in rows]


class CarrierIn(BaseModel):
    name: str
    mc: str = ""
    dot: str = ""
    equipment: str = ""
    lanes: str = ""
    contact: str = ""
    phone: str = ""
    fee_type: str = "percent"
    fee_value: float = 5.0


@app.post("/api/carriers")
def add_carrier(body: CarrierIn, user: dict = Depends(current_user)):
    if body.fee_type not in ("percent", "flat"):
        raise HTTPException(400, "fee_type must be percent or flat")
    con = connect()
    cur = con.execute(
        "INSERT INTO carriers(name,mc,dot,equipment,lanes,contact,phone,fee_type,fee_value,qualified)"
        " VALUES(?,?,?,?,?,?,?,?,?,1)",
        (body.name, body.mc, body.dot, body.equipment, body.lanes,
         body.contact, body.phone, body.fee_type, body.fee_value),
    )
    audit(con, user["username"], "CARRIER_ADDED", f"{body.name} fee {body.fee_value}{body.fee_type}")
    con.commit()
    cid = cur.lastrowid
    con.close()
    return {"ok": True, "id": cid}


@app.patch("/api/carriers/{cid}/fee")
def set_fee(cid: int, fee_type: str, fee_value: float, user: dict = Depends(current_user)):
    if fee_type not in ("percent", "flat"):
        raise HTTPException(400, "fee_type must be percent or flat")
    con = connect()
    con.execute("UPDATE carriers SET fee_type=?, fee_value=? WHERE id=?", (fee_type, fee_value, cid))
    audit(con, user["username"], "FEE_CHANGED", f"carrier {cid} → {fee_value} {fee_type}")
    con.commit(); con.close()
    return {"ok": True}


@app.get("/api/packets")
def list_packets(user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute(
        "SELECT p.*, c.name AS carrier_name FROM carrier_broker_setup p"
        " JOIN carriers c ON c.id=p.carrier_id ORDER BY p.id"
    ).fetchall()
    con.close()
    return [dict(r) for r in rows]


@app.post("/api/packets/{pid}/advance")
def advance_packet(pid: int, user: dict = Depends(current_user)):
    con = connect()
    row = con.execute("SELECT * FROM carrier_broker_setup WHERE id=?", (pid,)).fetchone()
    if not row:
        con.close(); raise HTTPException(404, "Packet not found")
    nxt = {"not_sent": "sent", "sent": "approved"}.get(row["status"])
    if not nxt:
        con.close(); raise HTTPException(400, "Already approved")
    con.execute("UPDATE carrier_broker_setup SET status=?, updated_at=? WHERE id=?",
                (nxt, date.today().isoformat(), pid))
    audit(con, user["username"], "PACKET_ADVANCED", f"{row['broker']} → {nxt}")
    con.commit(); con.close()
    return {"ok": True, "status": nxt}


@app.get("/api/loads")
def list_loads(user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute(
        "SELECT l.*, c.name AS carrier_name, c.fee_type, c.fee_value FROM loads l"
        " LEFT JOIN carriers c ON c.id=l.carrier_id ORDER BY l.id DESC"
    ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["rpm"] = round(d["rate"] / d["miles"], 2) if d["miles"] else 0
        d["profit"] = round(d["rate"] - (d["miles"] + d["deadhead"]) * COST_PER_MILE, 2)
        d["commission"] = carrier_commission(d["fee_type"], d["fee_value"], d["rate"])
        out.append(d)
    con.close()
    return out


def carrier_commission(fee_type, fee_value, rate) -> float:
    if fee_type == "flat":
        return round(float(fee_value or 0), 2)
    return round(float(rate or 0) * float(fee_value or 0) / 100.0, 2)


class BookIn(BaseModel):
    carrier_id: int
    truck_unit: Optional[str] = None


@app.post("/api/loads/{load_id}/book")
def book_load(load_id: str, body: BookIn, user: dict = Depends(current_user)):
    con = connect()
    load = con.execute("SELECT * FROM loads WHERE id=?", (load_id,)).fetchone()
    if not load:
        con.close(); raise HTTPException(404, "Load not found")
    if load["status"] != "available":
        con.close(); raise HTTPException(400, "Load not available")
    unit = body.truck_unit
    if not unit:
        t = con.execute("SELECT unit FROM trucks WHERE status='empty' LIMIT 1").fetchone()
        if not t:
            con.close(); raise HTTPException(400, "No empty truck — pass truck_unit")
        unit = t["unit"]
    con.execute(
        "UPDATE loads SET status='booked', truck_unit=?, carrier_id=?, booked_at=? WHERE id=?",
        (unit, body.carrier_id, datetime.now().isoformat(timespec="seconds"), load_id),
    )
    con.execute("UPDATE trucks SET status='loaded', dest_state=?, empty_date=NULL WHERE unit=?",
                (load["dest_state"], unit))
    audit(con, user["username"], "LOAD_BOOKED",
          f"{load_id} → truck {unit}, carrier {body.carrier_id}, dest {load['dest_state']}")
    con.commit(); con.close()
    return {"ok": True, "truck": unit}


@app.get("/api/trucks")
def list_trucks(user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute("SELECT * FROM trucks ORDER BY unit").fetchall()
    con.close()
    return [dict(r) for r in rows]


class TruckPatch(BaseModel):
    status: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    empty_date: Optional[str] = None
    weather: Optional[str] = None


@app.patch("/api/trucks/{unit}")
def patch_truck(unit: str, body: TruckPatch, user: dict = Depends(current_user)):
    con = connect()
    fields, args = [], []
    for k, v in body.dict(exclude_none=True).items():
        fields.append(f"{k}=?"); args.append(v)
    if not fields:
        con.close(); raise HTTPException(400, "Nothing to update")
    args.append(unit)
    con.execute(f"UPDATE trucks SET {', '.join(fields)} WHERE unit=?", args)
    audit(con, user["username"], "TRUCK_UPDATED", f"{unit}: {body.dict(exclude_none=True)}")
    con.commit(); con.close()
    return {"ok": True}

# ---------------------------------------------------------------- detention, invoices, commissions
@app.get("/api/detention")
def list_detention(user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute("SELECT * FROM detention WHERE status='running' ORDER BY id").fetchall()
    now = datetime.now()
    out = []
    for r in rows:
        d = dict(r)
        started = datetime.fromisoformat(d["started_at"])
        hrs = (now - started).total_seconds() / 3600.0
        d["elapsed_hours"] = round(hrs, 3)
        d["billable_hours"] = round(max(0.0, hrs - DET_FREE_HOURS), 3)
        d["charge_now"] = round(max(0.0, hrs - DET_FREE_HOURS) * DET_RATE, 2)
        out.append(d)
    con.close()
    return out


class DetStart(BaseModel):
    broker: str
    truck_unit: str
    site: str


@app.post("/api/detention")
def start_detention(body: DetStart, user: dict = Depends(current_user)):
    con = connect()
    cur = con.execute("INSERT INTO detention(broker, truck_unit, site) VALUES(?,?,?)",
                      (body.broker, body.truck_unit, body.site))
    audit(con, user["username"], "DETENTION_STARTED", f"{body.broker} truck {body.truck_unit}")
    con.commit(); did = cur.lastrowid; con.close()
    return {"ok": True, "id": did}


@app.post("/api/detention/{did}/bill")
def bill_detention(did: int, user: dict = Depends(current_user)):
    con = connect()
    row = con.execute("SELECT * FROM detention WHERE id=? AND status='running'", (did,)).fetchone()
    if not row:
        con.close(); raise HTTPException(404, "No running timer with that id")
    hrs = (datetime.now() - datetime.fromisoformat(row["started_at"])).total_seconds() / 3600.0
    billable = max(0.0, hrs - DET_FREE_HOURS)
    charge = round(billable * DET_RATE, 2)
    inv_id = f"INV-D{did:02d}"
    con.execute("UPDATE detention SET status='billed', stopped_at=?, billable_hours=?, charge=? WHERE id=?",
                (datetime.now().isoformat(timespec="seconds"), round(billable, 3), charge, did))
    con.execute("INSERT INTO invoices(id, broker, load_ref, amount) VALUES(?,?,?,?)",
                (inv_id, row["broker"], f"{row['truck_unit']} detention", charge))
    audit(con, user["username"], "DETENTION_BILLED", f"{row['broker']} {billable:.2f}h × USD 50 = USD {charge}")
    con.commit(); con.close()
    return {"ok": True, "invoice": inv_id, "charge": charge}


@app.get("/api/invoices")
def list_invoices(bucket: str = "", user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute("SELECT * FROM invoices ORDER BY issued_at DESC").fetchall()
    out = []
    today = date.today()
    for r in rows:
        d = dict(r)
        age = (today - date.fromisoformat(d["issued_at"])).days
        d["age_days"] = age
        if d["bucket"] != "Paid":
            d["bucket"] = "Current" if age <= 30 else ("31-60" if age <= 60 else "61+")
        if not bucket or d["bucket"] == bucket:
            out.append(d)
    con.close()
    return out


@app.post("/api/invoices/{iid}/remind")
def remind_invoice(iid: str, user: dict = Depends(current_user)):
    con = connect()
    row = con.execute("SELECT * FROM invoices WHERE id=?", (iid,)).fetchone()
    if not row:
        con.close(); raise HTTPException(404, "Invoice not found")
    con.execute("UPDATE invoices SET reminded=1 WHERE id=?", (iid,))
    audit(con, user["username"], "PAYMENT_REMINDER", f"{iid} → {row['broker']}")
    con.commit(); con.close()
    return {"ok": True}


@app.post("/api/invoices/{iid}/paid")
def mark_paid(iid: str, user: dict = Depends(current_user)):
    con = connect()
    con.execute("UPDATE invoices SET bucket='Paid', paid_at=? WHERE id=?",
                (date.today().isoformat(), iid))
    audit(con, user["username"], "INVOICE_PAID", iid)
    con.commit(); con.close()
    return {"ok": True}


def week_monday(d: date) -> str:
    return (d - timedelta(days=d.weekday())).isoformat()


@app.get("/api/commissions")
def commissions(user: dict = Depends(current_user)):
    """Per-load commission (live) + weekly invoice rollup per carrier."""
    con = connect()
    loads = con.execute(
        "SELECT l.id, l.broker, l.rate, l.booked_at, l.carrier_id, c.name AS carrier,"
        " c.fee_type, c.fee_value FROM loads l JOIN carriers c ON c.id=l.carrier_id"
        " WHERE l.status IN ('booked','delivered') AND l.booked_at IS NOT NULL"
    ).fetchall()
    per_load, weeks = [], {}
    for r in loads:
        comm = carrier_commission(r["fee_type"], r["fee_value"], r["rate"])
        wk = week_monday(date.fromisoformat(r["booked_at"][:10]))
        per_load.append({"load_id": r["id"], "carrier": r["carrier"], "broker": r["broker"],
                         "rate": r["rate"], "fee": f'{r["fee_value"]}{"%" if r["fee_type"]=="percent" else " flat"}',
                         "commission": comm, "week": wk})
        key = (r["carrier_id"], wk)
        agg = weeks.setdefault(key, {"carrier": r["carrier"], "carrier_id": r["carrier_id"],
                                     "week_start": wk, "amount": 0.0, "load_count": 0})
        agg["amount"] = round(agg["amount"] + comm, 2)
        agg["load_count"] += 1
    invs = con.execute("SELECT carrier_id, week_start, status, paid_at FROM commission_invoices").fetchall()
    paid_map = {(i["carrier_id"], i["week_start"]): dict(i) for i in invs}
    weekly = []
    for key, agg in weeks.items():
        inv = paid_map.get(key, {})
        agg["status"] = inv.get("status", "unpaid")
        agg["paid_at"] = inv.get("paid_at")
        weekly.append(agg)
    total_unpaid = round(sum(w["amount"] for w in weekly if w["status"] == "unpaid"), 2)
    total_paid = round(sum(w["amount"] for w in weekly if w["status"] == "paid"), 2)
    con.close()
    return {"per_load": per_load, "weekly": weekly,
            "total_unpaid": total_unpaid, "total_paid": total_paid,
            "total": round(total_unpaid + total_paid, 2)}


@app.post("/api/commissions/invoice")
def make_commission_invoice(carrier_id: int, week_start: str, user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute(
        "SELECT rate, booked_at, (SELECT fee_type FROM carriers WHERE id=?) ft,"
        " (SELECT fee_value FROM carriers WHERE id=?) fv FROM loads"
        " WHERE carrier_id=? AND status IN ('booked','delivered')", (carrier_id, carrier_id, carrier_id)
    ).fetchall()
    amount, count = 0.0, 0
    for r in rows:
        if r["booked_at"] and week_monday(date.fromisoformat(r["booked_at"][:10])) == week_start:
            amount += carrier_commission(r["ft"], r["fv"], r["rate"]); count += 1
    if count == 0:
        con.close(); raise HTTPException(400, "No booked loads for that carrier/week")
    try:
        con.execute("INSERT INTO commission_invoices(carrier_id, week_start, amount, load_count)"
                    " VALUES(?,?,?,?)", (carrier_id, week_start, round(amount, 2), count))
        audit(con, user["username"], "COMMISSION_INVOICED",
              f"carrier {carrier_id} week {week_start}: USD {amount:.2f} ({count} loads)")
        con.commit()
    except Exception:
        con.close(); raise HTTPException(400, "Invoice already exists for that week")
    con.close()
    return {"ok": True, "amount": round(amount, 2), "loads": count}


@app.post("/api/commissions/paid")
def commission_paid(carrier_id: int, week_start: str, user: dict = Depends(current_user)):
    con = connect()
    row = con.execute("SELECT id FROM commission_invoices WHERE carrier_id=? AND week_start=?",
                      (carrier_id, week_start)).fetchone()
    if not row:
        con.close(); raise HTTPException(404, "Create the invoice first")
    con.execute("UPDATE commission_invoices SET status='paid', paid_at=? WHERE id=?",
                (date.today().isoformat(), row["id"]))
    audit(con, user["username"], "COMMISSION_PAID", f"carrier {carrier_id} week {week_start}")
    con.commit(); con.close()
    return {"ok": True}

# ---------------------------------------------------------------- documents
DOC_KINDS = {"ratecon", "bol", "pod", "w9", "coi", "authority"}
ALLOWED_EXT = {".pdf", ".png", ".jpg", ".jpeg", ".txt", ".eml", ".docx", ".xlsx"}
MAX_DOC_MB = 20


@app.get("/api/documents")
def list_documents(kind: str = "", load_id: str = "", carrier_id: int = 0,
                   user: dict = Depends(current_user)):
    con = connect()
    q, args = "SELECT * FROM documents WHERE 1=1", []
    if kind:
        q += " AND kind=?"; args.append(kind)
    if load_id:
        q += " AND load_id=?"; args.append(load_id)
    if carrier_id:
        q += " AND carrier_id=?"; args.append(carrier_id)
    rows = con.execute(q + " ORDER BY uploaded_at DESC", args).fetchall()
    today = date.today()
    out = []
    for r in rows:
        d = dict(r)
        if d["expiry_date"]:
            days = (date.fromisoformat(d["expiry_date"]) - today).days
            d["expiry_days_left"] = days
            d["expired"] = days < 0
        out.append(d)
    con.close()
    return out


@app.post("/api/documents")
async def upload_document(
    file: UploadFile = File(...),
    kind: str = Form(...),
    load_id: str = Form(""),
    carrier_id: int = Form(0),
    expiry_date: str = Form(""),
    user: dict = Depends(current_user),
):
    if kind not in DOC_KINDS:
        raise HTTPException(400, f"kind must be one of {sorted(DOC_KINDS)}")
    if not load_id and not carrier_id:
        raise HTTPException(400, "Attach to a load_id or a carrier_id")
    if kind == "coi" and not expiry_date:
        raise HTTPException(400, "COI requires expiry_date (YYYY-MM-DD)")
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(400, f"File type {ext} not allowed")
    content = await file.read()
    if len(content) > MAX_DOC_MB * 1024 * 1024:
        raise HTTPException(400, f"Max {MAX_DOC_MB} MB")
    folder = DOCS_DIR / (f"load_{load_id}" if load_id else f"carrier_{carrier_id}")
    folder.mkdir(parents=True, exist_ok=True)
    safe = "".join(c for c in (file.filename or "doc") if c.isalnum() or c in "._-")[:80]
    stored = folder / f"{datetime.now().strftime('%H%M%S')}_{kind}_{safe}"
    stored.write_bytes(content)
    rel = str(stored.relative_to(DATA))
    con = connect()
    cur = con.execute(
        "INSERT INTO documents(kind, filename, stored_path, load_id, carrier_id, expiry_date, size, uploaded_by)"
        " VALUES(?,?,?,?,?,?,?,?)",
        (kind, file.filename, rel, load_id or None, carrier_id or None,
         expiry_date or None, len(content), user["username"]),
    )
    audit(con, user["username"], "DOC_UPLOADED", f"{kind} → {rel}")
    con.commit(); doc_id = cur.lastrowid; con.close()
    return {"ok": True, "id": doc_id, "path": rel}


@app.get("/api/documents/{doc_id}/download")
def download_document(doc_id: int, user: dict = Depends(current_user)):
    con = connect()
    row = con.execute("SELECT * FROM documents WHERE id=?", (doc_id,)).fetchone()
    con.close()
    if not row:
        raise HTTPException(404, "Document not found")
    path = (DATA / row["stored_path"]).resolve()
    if not str(path).startswith(str(DATA.resolve())) or not path.exists():
        raise HTTPException(404, "File missing on disk")
    return FileResponse(path, filename=row["filename"])


@app.get("/api/documents/expiring")
def expiring_documents(days: int = 14, user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute(
        "SELECT d.*, c.name AS carrier_name FROM documents d"
        " LEFT JOIN carriers c ON c.id=d.carrier_id"
        " WHERE d.expiry_date IS NOT NULL ORDER BY d.expiry_date"
    ).fetchall()
    con.close()
    today = date.today()
    out = []
    for r in rows:
        left = (date.fromisoformat(r["expiry_date"]) - today).days
        if left <= days:
            d = dict(r); d["days_left"] = left
            out.append(d)
    return out

# ---------------------------------------------------------------- fraud log, hot sheet, audit, dashboard
class VerifyIn(BaseModel):
    dot: str
    checks_passed: int
    notes: str = ""


@app.post("/api/verify")
def log_verification(body: VerifyIn, user: dict = Depends(current_user)):
    if body.checks_passed < 6:
        raise HTTPException(400, "All 6 checks must pass before logging — do not book")
    con = connect()
    con.execute("INSERT INTO verification_log(dot, checks, result, username) VALUES(?,?,?,?)",
                (body.dot, "6/6", "PASS — safe to book", user["username"]))
    audit(con, user["username"], "FRAUD_VERIFY", f"DOT {body.dot} 6/6 PASS")
    con.commit(); con.close()
    return {"ok": True}


@app.get("/api/verify")
def verification_log(user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute("SELECT * FROM verification_log ORDER BY id DESC LIMIT 200").fetchall()
    con.close()
    return [dict(r) for r in rows]


class HotSheetIn(BaseModel):
    truck_units: list[str]
    broker_emails: list[str]
    webhook: str = ""


@app.post("/api/hotsheet")
def hot_sheet(body: HotSheetIn, user: dict = Depends(current_user)):
    con = connect()
    units = ",".join("?" for _ in body.truck_units)
    trucks = con.execute(
        f"SELECT * FROM trucks WHERE unit IN ({units}) AND status='empty'", body.truck_units
    ).fetchall() if body.truck_units else []
    if not trucks:
        con.close(); raise HTTPException(400, "No empty trucks in selection")
    lines = [f"{t['equipment']} {t['unit']} empty {t['city']} {t['state']} {t['empty_date'] or 'today'}"
             for t in trucks]
    message = "AVAILABLE — " + " · ".join(lines) + "\nDispatch Desk · MC 1391220"
    job_id = run_script_job("scheduler", extra_args=["--hotsheet", json.dumps(body.broker_emails)])
    posted = False
    if body.webhook:
        try:
            requests.post(body.webhook, data={"content": message}, timeout=10)
            posted = True
        except Exception:
            posted = False
    audit(con, user["username"], "HOTSHEET_BLAST",
          f"{len(trucks)} trucks → {len(body.broker_emails)} brokers (discord={'ok' if posted else 'n/a'})")
    con.commit(); con.close()
    return {"ok": True, "message": message, "recipients": len(body.broker_emails),
            "job_id": job_id, "discord_posted": posted}


@app.get("/api/audit")
def audit_trail(user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute("SELECT * FROM audit_log ORDER BY id DESC LIMIT 300").fetchall()
    con.close()
    return [dict(r) for r in rows]


@app.get("/api/dashboard")
def dashboard(user: dict = Depends(current_user)):
    con = connect()
    empty = con.execute("SELECT COUNT(*) n FROM trucks WHERE status='empty'").fetchone()["n"]
    booked = con.execute("SELECT COUNT(*) n FROM loads WHERE status='booked'").fetchone()["n"]
    followups = con.execute("SELECT COUNT(*) n FROM outreach WHERE status='followup'").fetchone()["n"]
    replies = con.execute("SELECT COUNT(*) n FROM outreach WHERE status='replied'").fetchone()["n"]
    ar = con.execute("SELECT COALESCE(SUM(amount),0) s FROM invoices WHERE bucket!='Paid'").fetchone()["s"]
    running_det = con.execute("SELECT COUNT(*) n FROM detention WHERE status='running'").fetchone()["n"]
    exp_coi = con.execute(
        "SELECT COUNT(*) n FROM documents WHERE expiry_date IS NOT NULL AND expiry_date<=?",
        ((date.today() + timedelta(days=14)).isoformat(),),
    ).fetchone()["n"]
    comm_unpaid = con.execute(
        "SELECT COALESCE(SUM(amount),0) s FROM commission_invoices WHERE status='unpaid'").fetchone()["s"]
    con.close()
    return {"empty_trucks": empty, "loads_booked": booked, "followups_due": followups,
            "replies": replies, "ar_outstanding": round(ar, 2), "detention_running": running_det,
            "coi_expiring_14d": exp_coi, "commission_unpaid": round(comm_unpaid, 2)}

# ---------------------------------------------------------------- script jobs & startup
def run_script_job(script: str, extra_args: list[str] | None = None) -> int:
    """Launch an existing Python script in a subprocess, capture its log into jobs table."""
    path = SCRIPTS.get(script)
    con = connect()
    cur = con.execute("INSERT INTO jobs(script) VALUES(?)", (script,))
    job_id = cur.lastrowid
    con.commit(); con.close()

    def worker():
        c = connect()
        if not path or not path.exists():
            c.execute("UPDATE jobs SET status='error', finished_at=?, log=? WHERE id=?",
                      (datetime.now().isoformat(timespec="seconds"),
                       f"Script not found: {path}\nPut your existing {script} script in backend\\scripts\\",
                       job_id))
            c.commit(); c.close(); return
        try:
            proc = subprocess.run(
                [sys.executable, str(path), *(extra_args or [])],
                capture_output=True, text=True, timeout=1800, cwd=str(db.BASE),
            )
            log = (proc.stdout or "") + (("\n[stderr]\n" + proc.stderr) if proc.stderr else "")
            status = "done" if proc.returncode == 0 else "error"
        except subprocess.TimeoutExpired:
            log, status = "Timed out after 30 minutes", "error"
        except Exception as e:
            log, status = str(e), "error"
        c.execute("UPDATE jobs SET status=?, finished_at=?, log=? WHERE id=?",
                  (status, datetime.now().isoformat(timespec="seconds"), log[-20000:], job_id))
        c.execute("INSERT INTO audit_log(username, action, object) VALUES(?,?,?)",
                  ("system", "JOB_" + status.upper(), f"{script} job {job_id}"))
        c.commit(); c.close()

    import threading
    threading.Thread(target=worker, daemon=True).start()
    return job_id


@app.post("/api/jobs/{script}")
def start_job(script: str, user: dict = Depends(current_user)):
    if script not in SCRIPTS:
        raise HTTPException(400, f"Unknown script. Options: {list(SCRIPTS)}")
    job_id = run_script_job(script)
    con = connect()
    audit(con, user["username"], "JOB_STARTED", f"{script} job {job_id}")
    con.commit(); con.close()
    return {"ok": True, "job_id": job_id}


@app.get("/api/jobs")
def list_jobs(user: dict = Depends(current_user)):
    con = connect()
    rows = con.execute("SELECT id, script, status, started_at, finished_at FROM jobs"
                       " ORDER BY id DESC LIMIT 50").fetchall()
    con.close()
    return [dict(r) for r in rows]


@app.get("/api/jobs/{job_id}")
def job_detail(job_id: int, user: dict = Depends(current_user)):
    con = connect()
    row = con.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    con.close()
    if not row:
        raise HTTPException(404, "Job not found")
    return dict(row)


@app.post("/api/backup")
def manual_backup(admin: dict = Depends(admin_only)):
    path = db.backup_db()
    return {"ok": True, "file": str(path)}


@app.get("/api/backups")
def list_backups(user: dict = Depends(current_user)):
    files = sorted(db.BACKUP_DIR.glob("crm-*.db"), reverse=True)
    return [{"file": f.name, "size_kb": round(f.stat().st_size / 1024, 1)} for f in files]


@app.post("/api/compliance/records-request")
def records_request(broker: str, load_ref: str, user: dict = Depends(current_user)):
    """48-hour transaction records request under 49 CFR 371.3 — logged as evidence."""
    con = connect()
    audit(con, user["username"], "RECORDS_REQUESTED",
          f"{broker} re {load_ref} — electronic records within 48h (371.3)")
    con.commit(); con.close()
    job_id = run_script_job("scheduler", extra_args=["--records-request", broker, load_ref])
    return {"ok": True, "job_id": job_id}


async def nightly_loop():
    """Daily backup + optional 3 AM scrape, while the server runs."""
    while True:
        now = datetime.now()
        target = now.replace(hour=3, minute=0, second=0, microsecond=0)
        if target <= now:
            target += timedelta(days=1)
        await asyncio.sleep((target - now).total_seconds())
        try:
            db.backup_db()
        except Exception as e:
            print(f"[backup error] {e}")
        if (db.BASE / "backend" / "scripts" / "scraper.py").exists():
            run_script_job("scraper")


@app.on_event("startup")
def startup():
    db.init_db()
    try:
        db.backup_db()   # snapshot on every boot too — cheap insurance
    except Exception as e:
        print(f"[backup on startup skipped] {e}")
    loop = asyncio.get_event_loop()
    loop.create_task(nightly_loop())
    print("Dispatch Desk API ready → http://localhost:8000/docs")
    print("Default login: admin / admin123  — change it after first login.")

from crud import make_router
app.include_router(make_router(current_user, admin_only))

from sales_assist import make_router as make_sales_router
app.include_router(make_sales_router(current_user))

from notes import make_router as make_notes_router
app.include_router(make_notes_router(current_user))

from panels import make_router as make_panels_router, install_external_guard
app.include_router(make_panels_router(current_user, admin_only))
install_external_guard(app)

from profitability import make_router as make_profit_router
app.include_router(make_profit_router(current_user, admin_only))

from tracking import make_router as make_tracking_router
app.include_router(make_tracking_router(current_user, admin_only))

from driver_mobile import make_router as make_driver_router
app.include_router(make_driver_router(current_user, admin_only))

from ifta import make_router as make_ifta_router
app.include_router(make_ifta_router(current_user, admin_only))

from settlements import make_router as make_settlements_router
app.include_router(make_settlements_router(current_user, admin_only))

from fleet import make_router as make_fleet_router
app.include_router(make_fleet_router(current_user, admin_only))
