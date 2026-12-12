"""Driver settlements — weekly pay statements built from delivered loads.

Pay profile per truck unit (per mile / percent of linehaul / flat per load, optional
deadhead pay, recurring weekly deductions).  POST /generate builds a *draft* settlement
for every truck with delivered loads in that week; manual lines (advances, fuel,
reimbursements) can be added to a draft; admin approves, then marks paid.  Approved
and paid settlements are locked.  A load is paid in at most one settlement.

Week attribution: a load belongs to the Monday-start week of its delivery time
(first 'delivered' tracking event), falling back to booked_at.
"""
import csv
import io
import json
from datetime import date, datetime, timedelta
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator

import db

PAY_TYPES = ("per_mile", "percent", "per_load")
LINE_KINDS = ("load", "deduction", "reimbursement", "advance")
NEGATIVE_KINDS = ("deduction", "advance")


def monday_of(d: date) -> date:
    return d - timedelta(days=d.weekday())


def _parse_week(value: str) -> date:
    try:
        d = date.fromisoformat(value)
    except (TypeError, ValueError):
        raise HTTPException(422, "week_start must be YYYY-MM-DD")
    return monday_of(d)


def _username(user) -> str:
    if isinstance(user, dict):
        return str(user.get("username") or "")
    return str(getattr(user, "username", "") or "")


def load_pay(profile: dict, miles: float, deadhead: float, rate: float) -> float:
    """Driver pay for one load under a pay profile."""
    pay_type = profile["pay_type"]
    pay_rate = float(profile["pay_rate"] or 0)
    if pay_type == "per_mile":
        paid_miles = float(miles or 0) + (float(deadhead or 0) if profile.get("pay_deadhead") else 0)
        return round(paid_miles * pay_rate, 2)
    if pay_type == "percent":
        return round(float(rate or 0) * pay_rate / 100.0, 2)
    return round(pay_rate, 2)


def describe_pay(profile: dict) -> str:
    r = float(profile["pay_rate"] or 0)
    if profile["pay_type"] == "per_mile":
        return f"${r:.2f}/mi" + (" incl. deadhead" if profile.get("pay_deadhead") else "")
    if profile["pay_type"] == "percent":
        return f"{r:g}% of linehaul"
    return f"${r:.2f} per load"


class Deduction(BaseModel):
    description: str = Field(..., min_length=1, max_length=80)
    amount: float = Field(..., gt=0, le=100000)


class ProfileIn(BaseModel):
    driver: Optional[str] = Field(None, max_length=80)
    pay_type: Literal["per_mile", "percent", "per_load"]
    pay_rate: float = Field(..., gt=0, le=100000)
    pay_deadhead: bool = False
    weekly_deductions: List[Deduction] = []

    @field_validator("pay_rate")
    @classmethod
    def _pct_cap(cls, v, info):
        if info.data.get("pay_type") == "percent" and v > 100:
            raise ValueError("percent pay cannot exceed 100")
        return v


class GenerateIn(BaseModel):
    week_start: str
    units: Optional[List[str]] = None


class LineIn(BaseModel):
    kind: Literal["deduction", "reimbursement", "advance"]
    description: str = Field(..., min_length=1, max_length=120)
    amount: float = Field(..., gt=0, le=100000)


SCHEMA = """
CREATE TABLE IF NOT EXISTS driver_pay_profiles (
  unit TEXT PRIMARY KEY,
  driver TEXT,
  pay_type TEXT NOT NULL CHECK(pay_type IN ('per_mile','percent','per_load')),
  pay_rate REAL NOT NULL,
  pay_deadhead INTEGER NOT NULL DEFAULT 0,
  weekly_deductions TEXT NOT NULL DEFAULT '[]',
  updated_by TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit TEXT NOT NULL,
  driver TEXT,
  week_start TEXT NOT NULL,
  pay_basis TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','paid')),
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  approved_by TEXT, approved_at TEXT,
  paid_at TEXT, paid_ref TEXT,
  UNIQUE(unit, week_start)
);
CREATE TABLE IF NOT EXISTS settlement_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  settlement_id INTEGER NOT NULL REFERENCES settlements(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('load','deduction','reimbursement','advance')),
  load_id TEXT,
  description TEXT,
  miles REAL DEFAULT 0,
  amount REAL NOT NULL,          -- signed: deductions/advances negative
  auto INTEGER NOT NULL DEFAULT 0,  -- 1 = generated (replaced on regenerate)
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_settle_lines ON settlement_lines(settlement_id);
CREATE INDEX IF NOT EXISTS idx_settle_lines_load ON settlement_lines(load_id);
"""


def _has_table(con, name: str) -> bool:
    return con.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone() is not None


def delivered_loads_for_week(con, week: date) -> list:
    """Delivered loads whose delivery date falls in [week, week+7)."""
    start, end = week.isoformat(), (week + timedelta(days=7)).isoformat()
    if _has_table(con, "tracking_events"):
        sql = """
        SELECT l.id, l.truck_unit, l.origin, l.dest, l.miles, l.deadhead, l.rate,
               COALESCE((SELECT MIN(e.created_at) FROM tracking_events e
                         WHERE e.load_id = l.id AND e.event_type = 'delivered'),
                        l.booked_at) AS delivered_at
        FROM loads l WHERE l.status = 'delivered' AND l.truck_unit IS NOT NULL
        """
    else:
        sql = """
        SELECT id, truck_unit, origin, dest, miles, deadhead, rate, booked_at AS delivered_at
        FROM loads WHERE status = 'delivered' AND truck_unit IS NOT NULL
        """
    out = []
    for r in con.execute(sql).fetchall():
        d = (r["delivered_at"] or "")[:10]
        if d and start <= d < end:
            out.append(dict(r))
    return out


def _totals(con, sid: int) -> dict:
    row = con.execute(
        """SELECT
             COALESCE(SUM(CASE WHEN kind='load' THEN amount END),0) AS gross,
             COALESCE(SUM(CASE WHEN kind='reimbursement' THEN amount END),0) AS reimbursements,
             COALESCE(-SUM(CASE WHEN kind IN ('deduction','advance') THEN amount END),0) AS deductions,
             COALESCE(SUM(amount),0) AS net,
             COALESCE(SUM(CASE WHEN kind='load' THEN 1 END),0) AS load_count,
             COALESCE(SUM(CASE WHEN kind='load' THEN miles END),0) AS miles
           FROM settlement_lines WHERE settlement_id=?""",
        (sid,),
    ).fetchone()
    return {k: (round(row[k], 2) if isinstance(row[k], float) else row[k]) for k in row.keys()}


def _profile_dict(row) -> dict:
    d = dict(row)
    d["pay_deadhead"] = bool(d["pay_deadhead"])
    try:
        d["weekly_deductions"] = json.loads(d["weekly_deductions"] or "[]")
    except ValueError:
        d["weekly_deductions"] = []
    d["pay_basis"] = describe_pay(d)
    return d


def make_router(current_user, admin_only):
    router = APIRouter(prefix="/api/settlements", tags=["settlements"])

    con = db.connect()
    try:
        con.executescript(SCHEMA)
        con.commit()
    finally:
        con.close()

    def get_con():
        c = db.connect()
        c.execute("PRAGMA foreign_keys=ON")
        try:
            yield c
        finally:
            c.close()

    def _get_settlement(con, sid: int):
        row = con.execute("SELECT * FROM settlements WHERE id=?", (sid,)).fetchone()
        if not row:
            raise HTTPException(404, "Settlement not found")
        return row

    def _full(con, row) -> dict:
        d = dict(row)
        d.update(_totals(con, row["id"]))
        d["lines"] = [
            dict(r) for r in con.execute(
                "SELECT * FROM settlement_lines WHERE settlement_id=? "
                "ORDER BY CASE kind WHEN 'load' THEN 0 WHEN 'reimbursement' THEN 1 ELSE 2 END, id",
                (row["id"],),
            ).fetchall()
        ]
        return d

    # ------------------------------------------------------------ pay profiles
    @router.get("/profiles")
    def list_profiles(user=Depends(current_user), con=Depends(get_con)):
        trucks = con.execute("SELECT unit, driver FROM trucks ORDER BY unit").fetchall()
        profiles = {
            r["unit"]: _profile_dict(r)
            for r in con.execute("SELECT * FROM driver_pay_profiles").fetchall()
        }
        out = []
        for t in trucks:
            p = profiles.pop(t["unit"], None)
            out.append({"unit": t["unit"], "truck_driver": t["driver"], "profile": p})
        for unit, p in profiles.items():  # profile for a truck since removed
            out.append({"unit": unit, "truck_driver": None, "profile": p})
        return out

    @router.put("/profiles/{unit}")
    def put_profile(unit: str, body: ProfileIn, admin=Depends(admin_only), con=Depends(get_con)):
        truck = con.execute("SELECT driver FROM trucks WHERE unit=?", (unit,)).fetchone()
        if not truck:
            raise HTTPException(404, "Unknown truck")
        driver = (body.driver or truck["driver"] or "").strip()
        con.execute(
            """INSERT INTO driver_pay_profiles(unit, driver, pay_type, pay_rate, pay_deadhead,
                                               weekly_deductions, updated_by, updated_at)
               VALUES(?,?,?,?,?,?,?,datetime('now'))
               ON CONFLICT(unit) DO UPDATE SET driver=excluded.driver, pay_type=excluded.pay_type,
                 pay_rate=excluded.pay_rate, pay_deadhead=excluded.pay_deadhead,
                 weekly_deductions=excluded.weekly_deductions, updated_by=excluded.updated_by,
                 updated_at=excluded.updated_at""",
            (unit, driver, body.pay_type, body.pay_rate, int(body.pay_deadhead),
             json.dumps([d.model_dump() for d in body.weekly_deductions]), _username(admin)),
        )
        db.audit(con, _username(admin), "PAY_PROFILE_SET", f"{unit} {body.pay_type} {body.pay_rate}")
        con.commit()
        return _profile_dict(con.execute("SELECT * FROM driver_pay_profiles WHERE unit=?", (unit,)).fetchone())

    # ------------------------------------------------------------ generate
    @router.post("/generate")
    def generate(body: GenerateIn, user=Depends(current_user), con=Depends(get_con)):
        week = _parse_week(body.week_start)
        wk = week.isoformat()
        loads = delivered_loads_for_week(con, week)
        by_unit = {}
        for l in loads:
            by_unit.setdefault(l["truck_unit"], []).append(l)
        if body.units:
            by_unit = {u: v for u, v in by_unit.items() if u in set(body.units)}

        profiles = {r["unit"]: _profile_dict(r) for r in con.execute("SELECT * FROM driver_pay_profiles")}
        created, updated, skipped = [], [], []
        who = _username(user)
        for unit in sorted(by_unit):
            prof = profiles.get(unit)
            if not prof:
                skipped.append({"unit": unit, "reason": "no pay profile"})
                continue
            existing = con.execute(
                "SELECT * FROM settlements WHERE unit=? AND week_start=?", (unit, wk)
            ).fetchone()
            if existing and existing["status"] != "draft":
                skipped.append({"unit": unit, "reason": f"already {existing['status']}"})
                continue
            if existing:
                sid = existing["id"]
                con.execute("DELETE FROM settlement_lines WHERE settlement_id=? AND auto=1", (sid,))
                con.execute("UPDATE settlements SET driver=?, pay_basis=? WHERE id=?",
                            (prof["driver"], prof["pay_basis"], sid))
                updated.append(sid)
            else:
                cur = con.execute(
                    "INSERT INTO settlements(unit, driver, week_start, pay_basis, created_by) VALUES(?,?,?,?,?)",
                    (unit, prof["driver"], wk, prof["pay_basis"], who),
                )
                sid = cur.lastrowid
                created.append(sid)
            n_loads = 0
            for l in sorted(by_unit[unit], key=lambda x: x["delivered_at"] or ""):
                taken = con.execute(
                    "SELECT 1 FROM settlement_lines WHERE load_id=? AND kind='load' AND settlement_id<>?",
                    (l["id"], sid),
                ).fetchone()
                if taken:
                    continue
                miles = float(l["miles"] or 0) + (float(l["deadhead"] or 0) if prof["pay_deadhead"] else 0)
                con.execute(
                    "INSERT INTO settlement_lines(settlement_id, kind, load_id, description, miles, amount, auto, created_by)"
                    " VALUES(?,?,?,?,?,?,1,?)",
                    (sid, "load", l["id"], f"{l['origin'] or '?'} → {l['dest'] or '?'}", miles,
                     load_pay(prof, l["miles"], l["deadhead"], l["rate"]), who),
                )
                n_loads += 1
            for d in prof["weekly_deductions"]:
                con.execute(
                    "INSERT INTO settlement_lines(settlement_id, kind, description, amount, auto, created_by)"
                    " VALUES(?,?,?,?,1,?)",
                    (sid, "deduction", d["description"], -abs(float(d["amount"])), who),
                )
            if n_loads == 0 and not existing:
                # every load already settled elsewhere: don't leave an empty draft
                con.execute("DELETE FROM settlements WHERE id=?", (sid,))
                created.remove(sid)
                skipped.append({"unit": unit, "reason": "loads already settled"})
        db.audit(con, who, "SETTLEMENTS_GENERATED",
                 f"week {wk}: {len(created)} new, {len(updated)} refreshed")
        con.commit()
        return {"week_start": wk, "created": created, "updated": updated, "skipped": skipped}

    # ------------------------------------------------------------ list / read
    @router.get("")
    def list_settlements(
        week_start: Optional[str] = None,
        status: Optional[str] = Query(None, pattern="^(draft|approved|paid)$"),
        unit: Optional[str] = None,
        user=Depends(current_user),
        con=Depends(get_con),
    ):
        q, args = "SELECT * FROM settlements WHERE 1=1", []
        if week_start:
            q += " AND week_start=?"; args.append(_parse_week(week_start).isoformat())
        if status:
            q += " AND status=?"; args.append(status)
        if unit:
            q += " AND unit=?"; args.append(unit)
        rows = con.execute(q + " ORDER BY week_start DESC, unit", args).fetchall()
        out = []
        for r in rows:
            d = dict(r); d.update(_totals(con, r["id"])); out.append(d)
        summary = {
            s: round(sum(x["net"] for x in out if x["status"] == s), 2)
            for s in ("draft", "approved", "paid")
        }
        return {"settlements": out, "summary": summary}

    @router.get("/unsettled")
    def unsettled(week_start: str, user=Depends(current_user), con=Depends(get_con)):
        """Delivered loads in the week that are not on any settlement yet."""
        week = _parse_week(week_start)
        out = []
        for l in delivered_loads_for_week(con, week):
            if not con.execute("SELECT 1 FROM settlement_lines WHERE load_id=? AND kind='load'",
                               (l["id"],)).fetchone():
                out.append(l)
        return out

    @router.get("/{sid}")
    def get_one(sid: int, user=Depends(current_user), con=Depends(get_con)):
        return _full(con, _get_settlement(con, sid))

    # ------------------------------------------------------------ edit draft
    @router.post("/{sid}/lines", status_code=201)
    def add_line(sid: int, body: LineIn, user=Depends(current_user), con=Depends(get_con)):
        s = _get_settlement(con, sid)
        if s["status"] != "draft":
            raise HTTPException(409, "Only draft settlements can be edited")
        amount = -body.amount if body.kind in NEGATIVE_KINDS else body.amount
        con.execute(
            "INSERT INTO settlement_lines(settlement_id, kind, description, amount, auto, created_by)"
            " VALUES(?,?,?,?,0,?)",
            (sid, body.kind, body.description.strip(), round(amount, 2), _username(user)),
        )
        db.audit(con, _username(user), "SETTLEMENT_LINE_ADDED", f"#{sid} {body.kind} {amount:.2f}")
        con.commit()
        return _full(con, s)

    @router.delete("/{sid}/lines/{line_id}")
    def delete_line(sid: int, line_id: int, user=Depends(current_user), con=Depends(get_con)):
        s = _get_settlement(con, sid)
        if s["status"] != "draft":
            raise HTTPException(409, "Only draft settlements can be edited")
        cur = con.execute("DELETE FROM settlement_lines WHERE id=? AND settlement_id=?", (line_id, sid))
        if cur.rowcount == 0:
            raise HTTPException(404, "Line not found")
        db.audit(con, _username(user), "SETTLEMENT_LINE_REMOVED", f"#{sid} line {line_id}")
        con.commit()
        return _full(con, s)

    @router.delete("/{sid}")
    def delete_draft(sid: int, user=Depends(current_user), con=Depends(get_con)):
        s = _get_settlement(con, sid)
        if s["status"] != "draft":
            raise HTTPException(409, "Only draft settlements can be deleted")
        con.execute("DELETE FROM settlement_lines WHERE settlement_id=?", (sid,))
        con.execute("DELETE FROM settlements WHERE id=?", (sid,))
        db.audit(con, _username(user), "SETTLEMENT_DELETED", f"#{sid} {s['unit']} {s['week_start']}")
        con.commit()
        return {"ok": True}

    # ------------------------------------------------------------ workflow
    @router.post("/{sid}/approve")
    def approve(sid: int, admin=Depends(admin_only), con=Depends(get_con)):
        s = _get_settlement(con, sid)
        if s["status"] != "draft":
            raise HTTPException(409, f"Settlement is already {s['status']}")
        if _totals(con, sid)["load_count"] == 0:
            raise HTTPException(409, "Settlement has no loads")
        con.execute("UPDATE settlements SET status='approved', approved_by=?, approved_at=datetime('now') WHERE id=?",
                    (_username(admin), sid))
        db.audit(con, _username(admin), "SETTLEMENT_APPROVED", f"#{sid}")
        con.commit()
        return _full(con, _get_settlement(con, sid))

    @router.post("/{sid}/reopen")
    def reopen(sid: int, admin=Depends(admin_only), con=Depends(get_con)):
        s = _get_settlement(con, sid)
        if s["status"] != "approved":
            raise HTTPException(409, "Only approved (unpaid) settlements can be reopened")
        con.execute("UPDATE settlements SET status='draft', approved_by=NULL, approved_at=NULL WHERE id=?", (sid,))
        db.audit(con, _username(admin), "SETTLEMENT_REOPENED", f"#{sid}")
        con.commit()
        return _full(con, _get_settlement(con, sid))

    class PayIn(BaseModel):
        reference: Optional[str] = Field(None, max_length=80)

    @router.post("/{sid}/pay")
    def pay(sid: int, body: PayIn = PayIn(), admin=Depends(admin_only), con=Depends(get_con)):
        s = _get_settlement(con, sid)
        if s["status"] != "approved":
            raise HTTPException(409, "Approve the settlement before marking it paid")
        con.execute("UPDATE settlements SET status='paid', paid_at=datetime('now'), paid_ref=? WHERE id=?",
                    (body.reference, sid))
        db.audit(con, _username(admin), "SETTLEMENT_PAID", f"#{sid} {body.reference or ''}".strip())
        con.commit()
        return _full(con, _get_settlement(con, sid))

    @router.get("/{sid}/statement.csv")
    def statement_csv(sid: int, user=Depends(current_user), con=Depends(get_con)):
        s = _full(con, _get_settlement(con, sid))
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["Driver settlement", f"#{s['id']}"])
        w.writerow(["Truck", s["unit"]]); w.writerow(["Driver", s["driver"] or ""])
        w.writerow(["Week of", s["week_start"]]); w.writerow(["Pay basis", s["pay_basis"] or ""])
        w.writerow(["Status", s["status"]]); w.writerow([])
        w.writerow(["Type", "Load", "Description", "Paid miles", "Amount"])
        for l in s["lines"]:
            w.writerow([l["kind"], l["load_id"] or "", l["description"] or "",
                        l["miles"] or "", f"{l['amount']:.2f}"])
        w.writerow([])
        for k in ("gross", "reimbursements", "deductions", "net"):
            w.writerow([k.capitalize(), "", "", "", f"{s[k]:.2f}"])
        fname = f"settlement_{s['unit']}_{s['week_start']}.csv"
        return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                                 headers={"Content-Disposition": f'attachment; filename="{fname}"'})

    return router
