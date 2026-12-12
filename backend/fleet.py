"""Fleet maintenance & compliance, plus the unified alerts feed.

/api/fleet
  odometer      — current odometer per truck
  schedules     — preventive-maintenance intervals (every N miles and/or N days)
  records       — service history; logging a service resets the matching schedule
  credentials   — expiring paperwork for trucks and drivers (CDL, medical card,
                  registration, annual inspection, insurance, IFTA decal, ...)
  due           — every schedule with miles/days remaining and ok|due_soon|overdue

/api/alerts     — one list of everything that needs attention, gathered from every
                  module (maintenance, credentials, documents, invoices, detention,
                  idle trucks, settlements, POD review).  Alerts can be snoozed.
"""
from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

import db

DUE_SOON_MILES = 1000
DUE_SOON_DAYS = 14
CRED_WARN_DAYS = 30
DOC_WARN_DAYS = 30
IDLE_WARN_DAYS = 2
DETENTION_WARN_HOURS = 4

CRED_KINDS = ("cdl", "medical_card", "registration", "annual_inspection",
              "insurance", "ifta_decal", "hazmat", "twic", "other")
CRED_LABELS = {
    "cdl": "CDL", "medical_card": "DOT medical card", "registration": "Registration",
    "annual_inspection": "Annual DOT inspection", "insurance": "Insurance",
    "ifta_decal": "IFTA decal", "hazmat": "Hazmat endorsement", "twic": "TWIC card",
    "other": "Credential",
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS truck_odometer (
  unit TEXT PRIMARY KEY,
  odometer INTEGER NOT NULL,
  updated_by TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS maintenance_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit TEXT NOT NULL,
  service_type TEXT NOT NULL,
  interval_miles INTEGER,
  interval_days INTEGER,
  last_odometer INTEGER,
  last_date TEXT,
  UNIQUE(unit, service_type)
);
CREATE TABLE IF NOT EXISTS maintenance_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit TEXT NOT NULL,
  service_type TEXT NOT NULL,
  service_date TEXT NOT NULL,
  odometer INTEGER,
  cost REAL DEFAULT 0,
  vendor TEXT,
  notes TEXT,
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS fleet_credentials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_type TEXT NOT NULL CHECK(subject_type IN ('truck','driver')),
  unit TEXT NOT NULL,            -- truck unit (for driver creds: the driver's truck)
  holder TEXT,                   -- driver name for driver credentials
  kind TEXT NOT NULL,
  number TEXT,
  expires_on TEXT NOT NULL,
  notes TEXT,
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS alert_snoozes (
  alert_key TEXT PRIMARY KEY,
  until TEXT NOT NULL,
  snoozed_by TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_maint_rec_unit ON maintenance_records(unit, service_date);
CREATE INDEX IF NOT EXISTS idx_cred_expiry ON fleet_credentials(expires_on);
"""


def _username(user) -> str:
    if isinstance(user, dict):
        return str(user.get("username") or "")
    return str(getattr(user, "username", "") or "")


def _iso_date(v: Optional[str], field: str) -> Optional[str]:
    if v in (None, ""):
        return None
    try:
        return date.fromisoformat(v[:10]).isoformat()
    except ValueError:
        raise ValueError(f"{field} must be YYYY-MM-DD")


def _utcnow() -> datetime:
    """Naive UTC, matching SQLite's datetime('now')."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _has_table(con, name: str) -> bool:
    return con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                       (name,)).fetchone() is not None


def _cols(con, table: str) -> set:
    return {r[1] for r in con.execute(f"PRAGMA table_info({table})").fetchall()}


def schedule_status(sched: dict, odometer: Optional[int], today: date) -> dict:
    """Miles/days remaining for a schedule and an overall status."""
    miles_left = days_left = None
    next_odo = next_date = None
    if sched.get("interval_miles") and sched.get("last_odometer") is not None:
        next_odo = int(sched["last_odometer"]) + int(sched["interval_miles"])
        if odometer is not None:
            miles_left = next_odo - int(odometer)
    if sched.get("interval_days") and sched.get("last_date"):
        nd = date.fromisoformat(sched["last_date"][:10]) + timedelta(days=int(sched["interval_days"]))
        next_date = nd.isoformat()
        days_left = (nd - today).days
    status = "ok"
    if (miles_left is not None and miles_left <= 0) or (days_left is not None and days_left <= 0):
        status = "overdue"
    elif (miles_left is not None and miles_left <= DUE_SOON_MILES) or \
         (days_left is not None and days_left <= DUE_SOON_DAYS):
        status = "due_soon"
    elif sched.get("last_odometer") is None and sched.get("last_date") is None:
        status = "unknown"   # never serviced on record
    return {"next_odometer": next_odo, "next_date": next_date,
            "miles_left": miles_left, "days_left": days_left, "status": status}


class OdometerIn(BaseModel):
    odometer: int = Field(..., ge=0, le=5_000_000)


class ScheduleIn(BaseModel):
    unit: str = Field(..., min_length=1, max_length=40)
    service_type: str = Field(..., min_length=1, max_length=60)
    interval_miles: Optional[int] = Field(None, gt=0, le=1_000_000)
    interval_days: Optional[int] = Field(None, gt=0, le=3650)
    last_odometer: Optional[int] = Field(None, ge=0)
    last_date: Optional[str] = None

    @field_validator("last_date")
    @classmethod
    def _d(cls, v):
        return _iso_date(v, "last_date")


class RecordIn(BaseModel):
    unit: str = Field(..., min_length=1, max_length=40)
    service_type: str = Field(..., min_length=1, max_length=60)
    service_date: str
    odometer: Optional[int] = Field(None, ge=0, le=5_000_000)
    cost: float = Field(0, ge=0, le=1_000_000)
    vendor: Optional[str] = Field(None, max_length=120)
    notes: Optional[str] = Field(None, max_length=1000)

    @field_validator("service_date")
    @classmethod
    def _d(cls, v):
        return _iso_date(v, "service_date")


class CredentialIn(BaseModel):
    subject_type: Literal["truck", "driver"]
    unit: str = Field(..., min_length=1, max_length=40)
    holder: Optional[str] = Field(None, max_length=80)
    kind: Literal["cdl", "medical_card", "registration", "annual_inspection",
                  "insurance", "ifta_decal", "hazmat", "twic", "other"]
    number: Optional[str] = Field(None, max_length=60)
    expires_on: str
    notes: Optional[str] = Field(None, max_length=500)

    @field_validator("expires_on")
    @classmethod
    def _d(cls, v):
        return _iso_date(v, "expires_on")


class SnoozeIn(BaseModel):
    days: int = Field(7, ge=1, le=90)


def collect_alerts(con, today: date) -> list:
    """Gather alerts from every module. Missing tables are skipped silently."""
    alerts = []

    def add(key, severity, category, title, detail, view):
        alerts.append({"key": key, "severity": severity, "category": category,
                       "title": title, "detail": detail, "view": view})

    # maintenance
    odo = {r["unit"]: r["odometer"] for r in con.execute("SELECT unit, odometer FROM truck_odometer")}
    for s in con.execute("SELECT * FROM maintenance_schedules").fetchall():
        st = schedule_status(dict(s), odo.get(s["unit"]), today)
        if st["status"] in ("overdue", "due_soon"):
            parts = []
            if st["miles_left"] is not None:
                parts.append(f"{abs(st['miles_left']):,} mi {'over' if st['miles_left'] <= 0 else 'left'}")
            if st["days_left"] is not None:
                parts.append(f"{abs(st['days_left'])} days {'over' if st['days_left'] <= 0 else 'left'}")
            add(f"maint:{s['id']}:{s['last_odometer']}:{s['last_date']}",
                "critical" if st["status"] == "overdue" else "warning", "maintenance",
                f"Truck {s['unit']}: {s['service_type']} {'overdue' if st['status'] == 'overdue' else 'due soon'}",
                ", ".join(parts), "fleet")

    # credentials
    for c in con.execute("SELECT * FROM fleet_credentials").fetchall():
        days = (date.fromisoformat(c["expires_on"]) - today).days
        if days <= CRED_WARN_DAYS:
            who = c["holder"] or f"truck {c['unit']}"
            label = CRED_LABELS.get(c["kind"], c["kind"])
            add(f"cred:{c['id']}:{c['expires_on']}",
                "critical" if days <= 7 else "warning", "compliance",
                f"{label} for {who} {'expired' if days < 0 else 'expires'} "
                f"{'today' if days == 0 else (f'{-days} days ago' if days < 0 else f'in {days} days')}",
                f"Expires {c['expires_on']}" + (f" · #{c['number']}" if c["number"] else ""), "fleet")

    # uploaded documents with an expiry (COI, authority)
    if _has_table(con, "documents"):
        limit = (today + timedelta(days=DOC_WARN_DAYS)).isoformat()
        for d in con.execute(
            "SELECT id, kind, filename, expiry_date FROM documents "
            "WHERE expiry_date IS NOT NULL AND expiry_date<>'' AND expiry_date<=?", (limit,)
        ).fetchall():
            days = (date.fromisoformat(d["expiry_date"][:10]) - today).days
            add(f"doc:{d['id']}:{d['expiry_date']}", "critical" if days <= 7 else "warning", "compliance",
                f"{(d['kind'] or 'Document').upper()} {'expired' if days < 0 else 'expiring'}: {d['filename']}",
                f"Expiry {d['expiry_date']}", "live")

    # receivables
    if _has_table(con, "invoices"):
        for inv in con.execute(
            "SELECT id, broker, amount, issued_at FROM invoices WHERE bucket='61+' AND paid_at IS NULL"
        ).fetchall():
            add(f"inv:{inv['id']}", "warning", "billing",
                f"Invoice {inv['id']} is 61+ days old",
                f"{inv['broker'] or ''} · ${float(inv['amount'] or 0):,.2f}", "demo")

    # detention clocks left running
    if _has_table(con, "detention"):
        for d in con.execute(
            "SELECT id, truck_unit, site, started_at FROM detention WHERE status='running'"
        ).fetchall():
            try:
                started = datetime.fromisoformat(d["started_at"])
            except (TypeError, ValueError):
                continue
            hours = (_utcnow() - started).total_seconds() / 3600
            if hours >= DETENTION_WARN_HOURS:
                add(f"det:{d['id']}", "warning", "operations",
                    f"Detention running {hours:.1f} h on truck {d['truck_unit']}",
                    d["site"] or "", "demo")

    # idle empty trucks
    if _has_table(con, "trucks"):
        for t in con.execute(
            "SELECT unit, driver, city, state, empty_date FROM trucks WHERE status='empty' AND empty_date IS NOT NULL"
        ).fetchall():
            try:
                idle = (today - date.fromisoformat(t["empty_date"][:10])).days
            except ValueError:
                continue
            if idle >= IDLE_WARN_DAYS:
                add(f"idle:{t['unit']}:{t['empty_date']}", "info" if idle < 4 else "warning", "operations",
                    f"Truck {t['unit']} empty {idle} days",
                    f"{t['driver'] or ''} · {t['city'] or ''} {t['state'] or ''}".strip(" ·"), "panels")

    # settlements waiting
    if _has_table(con, "settlements"):
        n = con.execute("SELECT COUNT(*) FROM settlements WHERE status='draft'").fetchone()[0]
        if n:
            add("settle:drafts", "info", "payroll", f"{n} driver settlement{'s' if n != 1 else ''} awaiting approval",
                "Review and approve in Settlements", "settlements")
        n = con.execute("SELECT COUNT(*) FROM settlements WHERE status='approved'").fetchone()[0]
        if n:
            add("settle:approved", "info", "payroll", f"{n} approved settlement{'s' if n != 1 else ''} not yet paid",
                "Mark paid once the driver is paid", "settlements")

    # proof-of-delivery photos waiting for review
    if _has_table(con, "pod_uploads") and "verified_at" in _cols(con, "pod_uploads"):
        n = con.execute("SELECT COUNT(*) FROM pod_uploads WHERE verified_at IS NULL").fetchone()[0]
        if n:
            add("pod:unverified", "info", "billing", f"{n} POD/BOL upload{'s' if n != 1 else ''} to verify",
                "Verify before invoicing", "drivers")

    # snoozes
    now = datetime.now().isoformat(timespec="seconds")
    snoozed = {r["alert_key"] for r in con.execute("SELECT alert_key FROM alert_snoozes WHERE until>?", (now,))}
    rank = {"critical": 0, "warning": 1, "info": 2}
    alerts = [a for a in alerts if a["key"] not in snoozed]
    alerts.sort(key=lambda a: (rank[a["severity"]], a["category"], a["title"]))
    return alerts


def make_router(current_user, admin_only):
    router = APIRouter(tags=["fleet"])

    con = db.connect()
    try:
        con.executescript(SCHEMA)
        con.commit()
    finally:
        con.close()

    def get_con():
        c = db.connect()
        try:
            yield c
        finally:
            c.close()

    def _need_truck(con, unit):
        if not con.execute("SELECT 1 FROM trucks WHERE unit=?", (unit,)).fetchone():
            raise HTTPException(404, "Unknown truck")

    # ------------------------------------------------------------ odometer
    @router.get("/api/fleet/trucks")
    def fleet_trucks(user=Depends(current_user), con=Depends(get_con)):
        today = date.today()
        odo = {r["unit"]: dict(r) for r in con.execute("SELECT * FROM truck_odometer")}
        scheds = {}
        for s in con.execute("SELECT * FROM maintenance_schedules").fetchall():
            o = odo.get(s["unit"], {}).get("odometer")
            scheds.setdefault(s["unit"], []).append(schedule_status(dict(s), o, today)["status"])
        creds = {}
        for c in con.execute("SELECT unit, expires_on FROM fleet_credentials").fetchall():
            days = (date.fromisoformat(c["expires_on"]) - today).days
            creds.setdefault(c["unit"], []).append(days)
        out = []
        for t in con.execute("SELECT unit, driver, status, city, state, equipment FROM trucks ORDER BY unit"):
            sts = scheds.get(t["unit"], [])
            cd = creds.get(t["unit"], [])
            out.append({
                **dict(t),
                "odometer": odo.get(t["unit"], {}).get("odometer"),
                "odometer_updated_at": odo.get(t["unit"], {}).get("updated_at"),
                "maint_overdue": sts.count("overdue"),
                "maint_due_soon": sts.count("due_soon"),
                "creds_expired": sum(1 for d in cd if d < 0),
                "creds_expiring": sum(1 for d in cd if 0 <= d <= CRED_WARN_DAYS),
            })
        return out

    @router.put("/api/fleet/odometer/{unit}")
    def set_odometer(unit: str, body: OdometerIn, user=Depends(current_user), con=Depends(get_con)):
        _need_truck(con, unit)
        prev = con.execute("SELECT odometer FROM truck_odometer WHERE unit=?", (unit,)).fetchone()
        if prev and body.odometer < prev["odometer"]:
            raise HTTPException(409, f"Odometer cannot go backwards (currently {prev['odometer']:,})")
        con.execute(
            "INSERT INTO truck_odometer(unit, odometer, updated_by, updated_at) VALUES(?,?,?,datetime('now'))"
            " ON CONFLICT(unit) DO UPDATE SET odometer=excluded.odometer, updated_by=excluded.updated_by,"
            " updated_at=excluded.updated_at",
            (unit, body.odometer, _username(user)),
        )
        db.audit(con, _username(user), "ODOMETER_SET", f"{unit} {body.odometer}")
        con.commit()
        return {"unit": unit, "odometer": body.odometer}

    # ------------------------------------------------------------ schedules
    @router.get("/api/fleet/due")
    def due(unit: Optional[str] = None, user=Depends(current_user), con=Depends(get_con)):
        today = date.today()
        odo = {r["unit"]: r["odometer"] for r in con.execute("SELECT unit, odometer FROM truck_odometer")}
        q, args = "SELECT * FROM maintenance_schedules", []
        if unit:
            q += " WHERE unit=?"; args.append(unit)
        out = []
        for s in con.execute(q + " ORDER BY unit, service_type", args).fetchall():
            d = dict(s)
            d["odometer"] = odo.get(s["unit"])
            d.update(schedule_status(d, d["odometer"], today))
            out.append(d)
        order = {"overdue": 0, "due_soon": 1, "unknown": 2, "ok": 3}
        out.sort(key=lambda x: (order[x["status"]], x["unit"], x["service_type"]))
        return out

    @router.post("/api/fleet/schedules", status_code=201)
    def upsert_schedule(body: ScheduleIn, user=Depends(current_user), con=Depends(get_con)):
        _need_truck(con, body.unit)
        if not body.interval_miles and not body.interval_days:
            raise HTTPException(422, "Give an interval in miles, days, or both")
        st = body.service_type.strip()
        con.execute(
            """INSERT INTO maintenance_schedules(unit, service_type, interval_miles, interval_days,
                                                 last_odometer, last_date)
               VALUES(?,?,?,?,?,?)
               ON CONFLICT(unit, service_type) DO UPDATE SET interval_miles=excluded.interval_miles,
                 interval_days=excluded.interval_days,
                 last_odometer=COALESCE(excluded.last_odometer, last_odometer),
                 last_date=COALESCE(excluded.last_date, last_date)""",
            (body.unit, st, body.interval_miles, body.interval_days, body.last_odometer, body.last_date),
        )
        db.audit(con, _username(user), "MAINT_SCHEDULE_SET", f"{body.unit} {st}")
        con.commit()
        return dict(con.execute("SELECT * FROM maintenance_schedules WHERE unit=? AND service_type=?",
                                (body.unit, st)).fetchone())

    @router.delete("/api/fleet/schedules/{sid}")
    def delete_schedule(sid: int, user=Depends(current_user), con=Depends(get_con)):
        cur = con.execute("DELETE FROM maintenance_schedules WHERE id=?", (sid,))
        if cur.rowcount == 0:
            raise HTTPException(404, "Schedule not found")
        db.audit(con, _username(user), "MAINT_SCHEDULE_DELETED", f"#{sid}")
        con.commit()
        return {"ok": True}

    # ------------------------------------------------------------ service records
    @router.get("/api/fleet/records")
    def records(unit: Optional[str] = None, limit: int = 200,
                user=Depends(current_user), con=Depends(get_con)):
        q, args = "SELECT * FROM maintenance_records", []
        if unit:
            q += " WHERE unit=?"; args.append(unit)
        rows = [dict(r) for r in con.execute(q + " ORDER BY service_date DESC, id DESC LIMIT ?",
                                             args + [max(1, min(limit, 1000))])]
        year = str(date.today().year)
        ytd = sum(float(r["cost"] or 0) for r in rows if (r["service_date"] or "").startswith(year))
        return {"records": rows, "cost_ytd": round(ytd, 2)}

    @router.post("/api/fleet/records", status_code=201)
    def add_record(body: RecordIn, user=Depends(current_user), con=Depends(get_con)):
        _need_truck(con, body.unit)
        st = body.service_type.strip()
        cur = con.execute(
            "INSERT INTO maintenance_records(unit, service_type, service_date, odometer, cost, vendor, notes, created_by)"
            " VALUES(?,?,?,?,?,?,?,?)",
            (body.unit, st, body.service_date, body.odometer, body.cost, body.vendor, body.notes, _username(user)),
        )
        # reset the matching schedule (case-insensitive service type), only moving forward
        sched = con.execute(
            "SELECT * FROM maintenance_schedules WHERE unit=? AND lower(service_type)=lower(?)", (body.unit, st)
        ).fetchone()
        if sched and (sched["last_date"] is None or body.service_date >= sched["last_date"]):
            con.execute(
                "UPDATE maintenance_schedules SET last_date=?, last_odometer=COALESCE(?, last_odometer) WHERE id=?",
                (body.service_date, body.odometer, sched["id"]),
            )
        # a service reading is a valid odometer reading too
        if body.odometer is not None:
            con.execute(
                "INSERT INTO truck_odometer(unit, odometer, updated_by) VALUES(?,?,?)"
                " ON CONFLICT(unit) DO UPDATE SET odometer=MAX(odometer, excluded.odometer),"
                " updated_by=excluded.updated_by, updated_at=datetime('now')",
                (body.unit, body.odometer, _username(user)),
            )
        db.audit(con, _username(user), "MAINT_RECORDED", f"{body.unit} {st} ${body.cost:.2f}")
        con.commit()
        return {"id": cur.lastrowid, "schedule_reset": bool(sched)}

    @router.delete("/api/fleet/records/{rid}")
    def delete_record(rid: int, admin=Depends(admin_only), con=Depends(get_con)):
        cur = con.execute("DELETE FROM maintenance_records WHERE id=?", (rid,))
        if cur.rowcount == 0:
            raise HTTPException(404, "Record not found")
        db.audit(con, _username(admin), "MAINT_RECORD_DELETED", f"#{rid}")
        con.commit()
        return {"ok": True}

    # ------------------------------------------------------------ credentials
    @router.get("/api/fleet/credentials")
    def credentials(user=Depends(current_user), con=Depends(get_con)):
        today = date.today()
        out = []
        for c in con.execute("SELECT * FROM fleet_credentials ORDER BY expires_on").fetchall():
            d = dict(c)
            d["days_left"] = (date.fromisoformat(c["expires_on"]) - today).days
            d["label"] = CRED_LABELS.get(c["kind"], c["kind"])
            d["status"] = "expired" if d["days_left"] < 0 else (
                "expiring" if d["days_left"] <= CRED_WARN_DAYS else "valid")
            out.append(d)
        return out

    @router.post("/api/fleet/credentials", status_code=201)
    def add_credential(body: CredentialIn, user=Depends(current_user), con=Depends(get_con)):
        truck = con.execute("SELECT driver FROM trucks WHERE unit=?", (body.unit,)).fetchone()
        if not truck:
            raise HTTPException(404, "Unknown truck")
        holder = body.holder or (truck["driver"] if body.subject_type == "driver" else None)
        cur = con.execute(
            "INSERT INTO fleet_credentials(subject_type, unit, holder, kind, number, expires_on, notes, created_by)"
            " VALUES(?,?,?,?,?,?,?,?)",
            (body.subject_type, body.unit, holder, body.kind, body.number, body.expires_on, body.notes,
             _username(user)),
        )
        db.audit(con, _username(user), "CREDENTIAL_ADDED", f"{body.kind} {body.unit} exp {body.expires_on}")
        con.commit()
        return {"id": cur.lastrowid}

    class RenewIn(BaseModel):
        expires_on: str
        number: Optional[str] = Field(None, max_length=60)

        @field_validator("expires_on")
        @classmethod
        def _d(cls, v):
            return _iso_date(v, "expires_on")

    @router.post("/api/fleet/credentials/{cid}/renew")
    def renew_credential(cid: int, body: RenewIn, user=Depends(current_user), con=Depends(get_con)):
        row = con.execute("SELECT * FROM fleet_credentials WHERE id=?", (cid,)).fetchone()
        if not row:
            raise HTTPException(404, "Credential not found")
        con.execute("UPDATE fleet_credentials SET expires_on=?, number=COALESCE(?, number) WHERE id=?",
                    (body.expires_on, body.number, cid))
        db.audit(con, _username(user), "CREDENTIAL_RENEWED", f"#{cid} {row['kind']} → {body.expires_on}")
        con.commit()
        return {"ok": True}

    @router.delete("/api/fleet/credentials/{cid}")
    def delete_credential(cid: int, user=Depends(current_user), con=Depends(get_con)):
        cur = con.execute("DELETE FROM fleet_credentials WHERE id=?", (cid,))
        if cur.rowcount == 0:
            raise HTTPException(404, "Credential not found")
        db.audit(con, _username(user), "CREDENTIAL_DELETED", f"#{cid}")
        con.commit()
        return {"ok": True}

    # ------------------------------------------------------------ alerts
    @router.get("/api/alerts")
    def alerts(user=Depends(current_user), con=Depends(get_con)):
        items = collect_alerts(con, date.today())
        counts = {s: sum(1 for a in items if a["severity"] == s) for s in ("critical", "warning", "info")}
        return {"alerts": items, "counts": counts, "total": len(items)}

    @router.post("/api/alerts/{key:path}/snooze")
    def snooze(key: str, body: SnoozeIn = SnoozeIn(), user=Depends(current_user), con=Depends(get_con)):
        until = (datetime.now() + timedelta(days=body.days)).isoformat(timespec="seconds")
        con.execute(
            "INSERT INTO alert_snoozes(alert_key, until, snoozed_by) VALUES(?,?,?)"
            " ON CONFLICT(alert_key) DO UPDATE SET until=excluded.until, snoozed_by=excluded.snoozed_by",
            (key, until, _username(user)),
        )
        db.audit(con, _username(user), "ALERT_SNOOZED", f"{key} {body.days}d")
        con.commit()
        return {"key": key, "until": until}

    @router.delete("/api/alerts/snoozes")
    def clear_snoozes(user=Depends(current_user), con=Depends(get_con)):
        n = con.execute("DELETE FROM alert_snoozes").rowcount
        con.commit()
        return {"cleared": n}

    return router
