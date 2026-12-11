=== FILE: backend/driver_mobile.py ===
import hashlib
import hmac
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

import db

DRIVER_HEADER = "X-Driver-Token"
PIN_ITERATIONS = 200000
PIN_DIGITS = 6
MAX_FAILED = 5
LOCK_MINUTES = 15
SESSION_HOURS = 14
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
CHUNK = 1024 * 1024

ALLOWED_TYPES = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "application/pdf": "pdf",
}

STATUS_EVENTS = ("at_pickup", "loaded", "in_transit", "at_delivery", "delivered", "delay")
DOC_TYPES = ("pod", "bol", "lumper", "other")

CITY_STATE_RE = re.compile(r"^\s*([^,]+?)\s*,\s*([A-Za-z]{2})\s*$")

SCHEMA = """
CREATE TABLE IF NOT EXISTS tracking_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    load_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK(event_type IN ('dispatched','at_pickup','loaded','in_transit','at_delivery','delivered','delay','note')),
    location_text TEXT,
    note TEXT,
    eta TEXT,
    is_public INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS driver_access (
    truck_unit TEXT PRIMARY KEY,
    pin_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_by TEXT,
    created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS driver_sessions (
    token TEXT PRIMARY KEY,
    truck_unit TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS pod_uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    load_id TEXT NOT NULL,
    truck_unit TEXT NOT NULL,
    doc_type TEXT NOT NULL CHECK(doc_type IN ('pod','bol','lumper','other')),
    filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    content_type TEXT,
    size INTEGER,
    note TEXT,
    uploaded_at TEXT DEFAULT (datetime('now')),
    verified_by TEXT,
    verified_at TEXT
);
"""


def _utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


def _fmt(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S")


def _parse_dt(value: str) -> datetime:
    try:
        return datetime.strptime(value, "%Y-%m-%dT%H:%M:%S")
    except (TypeError, ValueError):
        return datetime(1970, 1, 1)


def _ensure_tables(con) -> None:
    con.executescript(SCHEMA)
    con.commit()


def _db():
    con = db.connect()
    _ensure_tables(con)
    return con


def _hash_pin(pin: str, salt_hex: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", pin.encode("utf-8"), bytes.fromhex(salt_hex), PIN_ITERATIONS
    ).hex()


def _new_pin() -> str:
    return "".join(secrets.choice("0123456789") for _ in range(PIN_DIGITS))


def _safe_id(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]", "_", value or "")
    return cleaned or "load"


class LoginIn(BaseModel):
    truck_unit: str = Field(min_length=1, max_length=64)
    pin: str = Field(min_length=1, max_length=32)


class StatusIn(BaseModel):
    event_type: Literal["at_pickup", "loaded", "in_transit", "at_delivery", "delivered", "delay"]
    location_text: Optional[str] = Field(default=None, max_length=120)
    note: Optional[str] = Field(default=None, max_length=300)


def make_router(current_user, admin_only) -> APIRouter:
    router = APIRouter(tags=["driver-mobile"])

    def _require_driver(con, token: Optional[str]) -> dict:
        if not token:
            raise HTTPException(status_code=401, detail="Driver session required")
        sess = con.execute(
            "SELECT token, truck_unit, expires_at FROM driver_sessions WHERE token = ?",
            (token,),
        ).fetchone()
        if sess is None:
            raise HTTPException(status_code=401, detail="Driver session required")
        if _parse_dt(sess["expires_at"]) <= _utcnow():
            con.execute("DELETE FROM driver_sessions WHERE token = ?", (token,))
            con.commit()
            raise HTTPException(status_code=401, detail="Driver session expired")
        truck = con.execute(
            "SELECT unit, driver FROM trucks WHERE unit = ?", (sess["truck_unit"],)
        ).fetchone()
        if truck is None:
            raise HTTPException(status_code=401, detail="Driver session required")
        return {"unit": truck["unit"], "driver": truck["driver"]}

    # ------------------------------------------------------------------ admin
    @router.get("/api/driver-admin/access")
    def list_driver_access(user: dict = Depends(current_user)):
        con = _db()
        try:
            rows = con.execute(
                """
                SELECT t.unit AS unit,
                       t.driver AS driver,
                       COALESCE(a.active, 0) AS active,
                       CASE WHEN a.pin_hash IS NULL THEN 0 ELSE 1 END AS has_pin,
                       a.locked_until AS locked_until
                FROM trucks t
                LEFT JOIN driver_access a ON a.truck_unit = t.unit
                ORDER BY t.unit
                """
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            con.close()

    @router.post("/api/driver-admin/access/{unit}")
    def create_or_reset_pin(unit: str, user: dict = Depends(current_user)):
        con = _db()
        try:
            truck = con.execute("SELECT unit FROM trucks WHERE unit = ?", (unit,)).fetchone()
            if truck is None:
                raise HTTPException(status_code=404, detail="Unknown truck")
            pin = _new_pin()
            salt = secrets.token_hex(16)
            pin_hash = _hash_pin(pin, salt)
            con.execute(
                """
                INSERT INTO driver_access
                    (truck_unit, pin_hash, salt, active, failed_attempts, locked_until, created_by)
                VALUES (?, ?, ?, 1, 0, NULL, ?)
                ON CONFLICT(truck_unit) DO UPDATE SET
                    pin_hash = excluded.pin_hash,
                    salt = excluded.salt,
                    active = 1,
                    failed_attempts = 0,
                    locked_until = NULL,
                    created_by = excluded.created_by
                """,
                (unit, pin_hash, salt, user["username"]),
            )
            con.execute("DELETE FROM driver_sessions WHERE truck_unit = ?", (unit,))
            db.audit(con, user["username"], "driver_pin_reset", f"truck:{unit}")
            con.commit()
            return {"unit": unit, "pin": pin}
        finally:
            con.close()

    @router.post("/api/driver-admin/access/{unit}/disable")
    def disable_driver_access(unit: str, user: dict = Depends(current_user)):
        con = _db()
        try:
            truck = con.execute("SELECT unit FROM trucks WHERE unit = ?", (unit,)).fetchone()
            if truck is None:
                raise HTTPException(status_code=404, detail="Unknown truck")
            con.execute("UPDATE driver_access SET active = 0 WHERE truck_unit = ?", (unit,))
            con.execute("DELETE FROM driver_sessions WHERE truck_unit = ?", (unit,))
            db.audit(con, user["username"], "driver_pin_disable", f"truck:{unit}")
            con.commit()
            return {"unit": unit, "active": 0}
        finally:
            con.close()

    @router.get("/api/driver-admin/pods")
    def list_pods(load_id: Optional[str] = None, user: dict = Depends(current_user)):
        con = _db()
        try:
            if load_id:
                rows = con.execute(
                    "SELECT * FROM pod_uploads WHERE load_id = ? ORDER BY id DESC",
                    (load_id,),
                ).fetchall()
            else:
                rows = con.execute(
                    "SELECT * FROM pod_uploads ORDER BY id DESC"
                ).fetchall()
            return [dict(r) for r in rows]
        finally:
            con.close()

    @router.get("/api/driver-admin/pods/{pod_id}/file")
    def download_pod(pod_id: int, user: dict = Depends(current_user)):
        con = _db()
        try:
            row = con.execute(
                "SELECT * FROM pod_uploads WHERE id = ?", (pod_id,)
            ).fetchone()
        finally:
            con.close()
        if row is None:
            raise HTTPException(status_code=404, detail="Document not found")
        path = Path(row["stored_path"])
        if not path.exists() or not path.is_file():
            raise HTTPException(status_code=404, detail="File missing on disk")
        return FileResponse(
            str(path),
            media_type=row["content_type"] or "application/octet-stream",
            filename=row["filename"] or path.name,
        )

    @router.post("/api/driver-admin/pods/{pod_id}/verify")
    def verify_pod(pod_id: int, user: dict = Depends(current_user)):
        con = _db()
        try:
            row = con.execute(
                "SELECT * FROM pod_uploads WHERE id = ?", (pod_id,)
            ).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Document not found")
            con.execute(
                "UPDATE pod_uploads SET verified_by = ?, verified_at = datetime('now') WHERE id = ?",
                (user["username"], pod_id),
            )
            db.audit(con, user["username"], "driver_pod_verify", f"pod:{pod_id}")
            con.commit()
            updated = con.execute(
                "SELECT * FROM pod_uploads WHERE id = ?", (pod_id,)
            ).fetchone()
            return dict(updated)
        finally:
            con.close()

    # ----------------------------------------------------------------- driver
    @router.post("/api/driver/login")
    def driver_login(payload: LoginIn):
        con = _db()
        try:
            unit = payload.truck_unit.strip()
            row = con.execute(
                "SELECT * FROM driver_access WHERE truck_unit = ?", (unit,)
            ).fetchone()
            if row is None or not row["active"]:
                raise HTTPException(status_code=401, detail="Invalid truck or PIN")

            now = _utcnow()
            locked_until = row["locked_until"]
            if locked_until and _parse_dt(locked_until) > now:
                raise HTTPException(
                    status_code=423, detail="Too many attempts, try again later"
                )

            candidate = _hash_pin(payload.pin, row["salt"])
            if not hmac.compare_digest(candidate, row["pin_hash"]):
                failed = int(row["failed_attempts"] or 0) + 1
                if failed >= MAX_FAILED:
                    lock_at = _fmt(now + timedelta(minutes=LOCK_MINUTES))
                    con.execute(
                        "UPDATE driver_access SET failed_attempts = 0, locked_until = ? WHERE truck_unit = ?",
                        (lock_at, unit),
                    )
                    con.commit()
                    raise HTTPException(
                        status_code=423, detail="Too many attempts, try again later"
                    )
                con.execute(
                    "UPDATE driver_access SET failed_attempts = ? WHERE truck_unit = ?",
                    (failed, unit),
                )
                con.commit()
                raise HTTPException(status_code=401, detail="Invalid truck or PIN")

            truck = con.execute(
                "SELECT unit, driver FROM trucks WHERE unit = ?", (unit,)
            ).fetchone()
            token = secrets.token_urlsafe(32)
            expires_at = _fmt(now + timedelta(hours=SESSION_HOURS))
            con.execute(
                "DELETE FROM driver_sessions WHERE expires_at <= ?", (_fmt(now),)
            )
            con.execute(
                "INSERT INTO driver_sessions (token, truck_unit, expires_at) VALUES (?, ?, ?)",
                (token, unit, expires_at),
            )
            con.execute(
                "UPDATE driver_access SET failed_attempts = 0, locked_until = NULL WHERE truck_unit = ?",
                (unit,),
            )
            con.commit()
            return {
                "token": token,
                "truck_unit": unit,
                "driver": truck["driver"] if truck else None,
                "expires_at": expires_at,
            }
        finally:
            con.close()

    @router.post("/api/driver/logout")
    def driver_logout(
        x_driver_token: Optional[str] = Header(default=None, alias=DRIVER_HEADER)
    ):
        con = _db()
        try:
            if x_driver_token:
                con.execute(
                    "DELETE FROM driver_sessions WHERE token = ?", (x_driver_token,)
                )
                con.commit()
            return {"ok": True}
        finally:
            con.close()

    @router.get("/api/driver/me")
    def driver_me(
        x_driver_token: Optional[str] = Header(default=None, alias=DRIVER_HEADER)
    ):
        con = _db()
        try:
            truck = _require_driver(con, x_driver_token)
            return {"truck_unit": truck["unit"], "driver": truck["driver"]}
        finally:
            con.close()

    @router.get("/api/driver/loads")
    def driver_loads(
        x_driver_token: Optional[str] = Header(default=None, alias=DRIVER_HEADER)
    ):
        con = _db()
        try:
            truck = _require_driver(con, x_driver_token)
            cutoff = (_utcnow() - timedelta(days=3)).strftime("%Y-%m-%d %H:%M:%S")
            rows = con.execute(
                """
                SELECT id, origin, dest, commodity, weight, status
                FROM loads
                WHERE truck_unit = ?
                  AND (
                        status = 'booked'
                        OR (status = 'delivered' AND COALESCE(booked_at, '') >= ?)
                      )
                ORDER BY COALESCE(booked_at, '') DESC, id DESC
                """,
                (truck["unit"], cutoff),
            ).fetchall()
            out = []
            for row in rows:
                ev = con.execute(
                    """
                    SELECT event_type, location_text, note, created_at
                    FROM tracking_events
                    WHERE load_id = ?
                    ORDER BY id DESC
                    LIMIT 1
                    """,
                    (row["id"],),
                ).fetchone()
                item = {
                    "id": row["id"],
                    "origin": row["origin"],
                    "dest": row["dest"],
                    "commodity": row["commodity"],
                    "weight": row["weight"],
                    "status": row["status"],
                    "latest_event": dict(ev) if ev else None,
                }
                out.append(item)
            return out
        finally:
            con.close()

    @router.post("/api/driver/loads/{load_id}/status")
    def driver_status(
        load_id: str,
        payload: StatusIn,
        x_driver_token: Optional[str] = Header(default=None, alias=DRIVER_HEADER),
    ):
        con = _db()
        try:
            truck = _require_driver(con, x_driver_token)
            unit = truck["unit"]
            load = con.execute(
                "SELECT id, status FROM loads WHERE id = ? AND truck_unit = ?",
                (load_id, unit),
            ).fetchone()
            if load is None:
                raise HTTPException(status_code=404, detail="Load not found")

            con.execute(
                """
                INSERT INTO tracking_events
                    (load_id, event_type, location_text, note, is_public, created_by)
                VALUES (?, ?, ?, ?, 1, ?)
                """,
                (
                    load_id,
                    payload.event_type,
                    payload.location_text.strip() if payload.location_text else None,
                    payload.note.strip() if payload.note else None,
                    "driver:" + unit,
                ),
            )

            if payload.event_type == "delivered":
                con.execute(
                    "UPDATE loads SET status = 'delivered' WHERE id = ?", (load_id,)
                )
                match = CITY_STATE_RE.match(payload.location_text or "")
                if match:
                    con.execute(
                        "UPDATE trucks SET status = 'empty', city = ?, state = ? WHERE unit = ?",
                        (match.group(1).strip(), match.group(2).upper(), unit),
                    )
                else:
                    con.execute(
                        "UPDATE trucks SET status = 'empty' WHERE unit = ?", (unit,)
                    )

            con.commit()
            event = con.execute(
                "SELECT * FROM tracking_events WHERE load_id = ? ORDER BY id DESC LIMIT 1",
                (load_id,),
            ).fetchone()
            return {"ok": True, "event": dict(event)}
        finally:
            con.close()

    @router.post("/api/driver/loads/{load_id}/documents")
    def driver_upload_document(
        load_id: str,
        file: UploadFile = File(...),
        doc_type: str = Form("pod"),
        note: Optional[str] = Form(None),
        x_driver_token: Optional[str] = Header(default=None, alias=DRIVER_HEADER),
    ):
        con = _db()
        try:
            truck = _require_driver(con, x_driver_token)
            unit = truck["unit"]
            load = con.execute(
                "SELECT id FROM loads WHERE id = ? AND truck_unit = ?",
                (load_id, unit),
            ).fetchone()
            if load is None:
                raise HTTPException(status_code=404, detail="Load not found")

            kind = (doc_type or "pod").strip().lower()
            if kind not in DOC_TYPES:
                raise HTTPException(status_code=422, detail="Invalid doc_type")

            ctype = (file.content_type or "").split(";")[0].strip().lower()
            if ctype not in ALLOWED_TYPES:
                raise HTTPException(status_code=415, detail="Unsupported file type")

            ext = ALLOWED_TYPES[ctype]
            folder = Path(db.DATA) / "pod" / _safe_id(load_id)
            folder.mkdir(parents=True, exist_ok=True)
            dest = folder / f"{uuid.uuid4().hex}.{ext}"

            size = 0
            too_big = False
            with open(dest, "wb") as fh:
                while True:
                    chunk = file.file.read(CHUNK)
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > MAX_UPLOAD_BYTES:
                        too_big = True
                        break
                    fh.write(chunk)

            if too_big:
                dest.unlink(missing_ok=True)
                raise HTTPException(status_code=413, detail="File too large (max 8 MB)")
            if size == 0:
                dest.unlink(missing_ok=True)
                raise HTTPException(status_code=400, detail="Empty file")

            cur = con.execute(
                """
                INSERT INTO pod_uploads
                    (load_id, truck_unit, doc_type, filename, stored_path, content_type, size, note)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    load_id,
                    unit,
                    kind,
                    file.filename or dest.name,
                    str(dest),
                    ctype,
                    size,
                    note.strip() if note else None,
                ),
            )
            con.commit()
            row = con.execute(
                "SELECT * FROM pod_uploads WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
            return dict(row)
        finally:
            con.close()

    return router
=== FILE: backend/test_driver_mobile.py ===
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

import db
import driver_mobile

ADMIN = {"X-Test-User": "dispatcher1"}

SEED = """
CREATE TABLE IF NOT EXISTS trucks (
    unit TEXT PRIMARY KEY,
    driver TEXT,
    status TEXT,
    city TEXT,
    state TEXT,
    empty_date TEXT,
    dest_state TEXT,
    equipment TEXT
);
CREATE TABLE IF NOT EXISTS loads (
    id TEXT PRIMARY KEY,
    broker TEXT,
    origin TEXT,
    dest TEXT,
    dest_state TEXT,
    miles INTEGER,
    rate REAL,
    status TEXT,
    truck_unit TEXT,
    commodity TEXT,
    weight TEXT,
    booked_at TEXT
);
INSERT INTO trucks (unit, driver, status) VALUES ('T1', 'Ali', 'loaded');
INSERT INTO trucks (unit, driver, status) VALUES ('T2', 'Bob', 'loaded');
INSERT INTO loads (id, broker, origin, dest, dest_state, miles, rate, status, truck_unit, commodity, weight, booked_at)
VALUES ('L1', 'ACME BROKER', 'Chicago, IL', 'Dallas, TX', 'TX', 900, 2500, 'booked', 'T1', 'Steel coils', '40000', datetime('now'));
INSERT INTO loads (id, broker, origin, dest, dest_state, miles, rate, status, truck_unit, commodity, weight, booked_at)
VALUES ('L2', 'OTHER BROKER', 'Denver, CO', 'Phoenix, AZ', 'AZ', 800, 1800, 'booked', 'T2', 'Lumber', '30000', datetime('now'));
"""


@pytest.fixture()
def env(tmp_path, monkeypatch):
    dbfile = tmp_path / "test.db"

    def fake_connect():
        con = sqlite3.connect(str(dbfile), check_same_thread=False)
        con.row_factory = sqlite3.Row
        return con

    monkeypatch.setattr(db, "connect", fake_connect)
    monkeypatch.setattr(db, "DATA", tmp_path)

    audits = []

    def fake_audit(con, username, action, obj, ip=""):
        audits.append({"username": username, "action": action, "obj": obj})

    monkeypatch.setattr(db, "audit", fake_audit)

    con = fake_connect()
    con.executescript(SEED)
    con.commit()
    con.close()

    app = FastAPI()

    def current_user(x_test_user: str | None = Header(default=None, alias="X-Test-User")):
        if not x_test_user:
            raise HTTPException(status_code=401, detail="no user")
        return {"id": 1, "username": x_test_user, "role": "admin"}

    def admin_only(user: dict = Depends(current_user)):
        return user

    app.include_router(driver_mobile.make_router(current_user, admin_only))
    client = TestClient(app)
    return {"client": client, "tmp": tmp_path, "db": dbfile, "audits": audits}


def _pin(client, unit="T1"):
    res = client.post(f"/api/driver-admin/access/{unit}", headers=ADMIN)
    assert res.status_code == 200, res.text
    return res.json()["pin"]


def _login(client, unit, pin):
    return client.post("/api/driver/login", json={"truck_unit": unit, "pin": pin})


def _token(client, unit="T1"):
    res = _login(client, unit, _pin(client, unit))
    assert res.status_code == 200, res.text
    return res.json()["token"]


def _dh(token):
    return {"X-Driver-Token": token}


def _wrong(pin):
    return "000000" if pin != "000000" else "999999"


def test_pin_create_returns_six_digits_once_and_list_hides_hash(env):
    client = env["client"]
    res = client.post("/api/driver-admin/access/T1", headers=ADMIN)
    assert res.status_code == 200
    body = res.json()
    assert body["unit"] == "T1"
    assert len(body["pin"]) == 6 and body["pin"].isdigit()

    listing = client.get("/api/driver-admin/access", headers=ADMIN)
    assert listing.status_code == 200
    rows = listing.json()
    assert len(rows) == 2
    t1 = [r for r in rows if r["unit"] == "T1"][0]
    assert t1["driver"] == "Ali"
    assert t1["has_pin"] == 1
    assert t1["active"] == 1
    for row in rows:
        assert "pin_hash" not in row
        assert "salt" not in row
        assert "pin" not in row

    assert client.post("/api/driver-admin/access/NOPE", headers=ADMIN).status_code == 404
    assert any(a["action"] == "driver_pin_reset" for a in env["audits"])


def test_login_ok(env):
    client = env["client"]
    pin = _pin(client)
    res = _login(client, "T1", pin)
    assert res.status_code == 200
    body = res.json()
    assert body["truck_unit"] == "T1"
    assert body["driver"] == "Ali"
    assert isinstance(body["token"], str) and len(body["token"]) > 20
    assert body["expires_at"]
    me = client.get("/api/driver/me", headers=_dh(body["token"]))
    assert me.status_code == 200
    assert me.json() == {"truck_unit": "T1", "driver": "Ali"}


def test_wrong_pin_is_401(env):
    client = env["client"]
    pin = _pin(client)
    res = _login(client, "T1", _wrong(pin))
    assert res.status_code == 401
    assert res.json()["detail"] == "Invalid truck or PIN"
    assert _login(client, "NOPE", "123456").status_code == 401


def test_lockout_after_five_failures(env):
    client = env["client"]
    pin = _pin(client)
    wrong = _wrong(pin)
    for _ in range(4):
        assert _login(client, "T1", wrong).status_code == 401
    fifth = _login(client, "T1", wrong)
    assert fifth.status_code == 423
    assert "Too many" in fifth.json()["detail"]
    blocked = _login(client, "T1", pin)
    assert blocked.status_code == 423
    assert "Too many" in blocked.json()["detail"]


def test_disable_kills_sessions(env):
    client = env["client"]
    pin = _pin(client)
    token = _login(client, "T1", pin).json()["token"]
    assert client.get("/api/driver/me", headers=_dh(token)).status_code == 200
    res = client.post("/api/driver-admin/access/T1/disable", headers=ADMIN)
    assert res.status_code == 200
    assert client.get("/api/driver/me", headers=_dh(token)).status_code == 401
    assert _login(client, "T1", pin).status_code == 401
    rows = client.get("/api/driver-admin/access", headers=ADMIN).json()
    t1 = [r for r in rows if r["unit"] == "T1"][0]
    assert t1["active"] == 0
    assert any(a["action"] == "driver_pin_disable" for a in env["audits"])


def test_driver_sees_only_own_loads_without_broker_or_rate(env):
    client = env["client"]
    token = _token(client)
    res = client.get("/api/driver/loads", headers=_dh(token))
    assert res.status_code == 200
    loads = res.json()
    assert [l["id"] for l in loads] == ["L1"]
    item = loads[0]
    assert item["origin"] == "Chicago, IL"
    assert item["dest"] == "Dallas, TX"
    assert item["commodity"] == "Steel coils"
    assert item["weight"] == "40000"
    assert item["status"] == "booked"
    assert "broker" not in item
    assert "rate" not in item
    blob = str(loads)
    assert "ACME BROKER" not in blob
    assert "2500" not in blob


def test_status_update_creates_tracking_event(env):
    client = env["client"]
    token = _token(client)
    res = client.post(
        "/api/driver/loads/L1/status",
        json={"event_type": "at_pickup", "location_text": "Chicago, IL", "note": "arrived"},
        headers=_dh(token),
    )
    assert res.status_code == 200, res.text
    con = sqlite3.connect(str(env["db"]))
    con.row_factory = sqlite3.Row
    row = con.execute("SELECT * FROM tracking_events WHERE load_id = 'L1'").fetchone()
    con.close()
    assert row is not None
    assert row["event_type"] == "at_pickup"
    assert row["created_by"] == "driver:T1"
    assert row["is_public"] == 1
    assert row["location_text"] == "Chicago, IL"
    assert row["note"] == "arrived"


def test_driver_cannot_update_other_truck_load(env):
    client = env["client"]
    token = _token(client)
    res = client.post(
        "/api/driver/loads/L2/status",
        json={"event_type": "loaded"},
        headers=_dh(token),
    )
    assert res.status_code == 404


def test_delivered_updates_load_and_truck(env):
    client = env["client"]
    token = _token(client)
    res = client.post(
        "/api/driver/loads/L1/status",
        json={"event_type": "delivered", "location_text": "Dallas, TX"},
        headers=_dh(token),
    )
    assert res.status_code == 200, res.text
    con = sqlite3.connect(str(env["db"]))
    con.row_factory = sqlite3.Row
    load = con.execute("SELECT status FROM loads WHERE id = 'L1'").fetchone()
    truck = con.execute("SELECT status, city, state FROM trucks WHERE unit = 'T1'").fetchone()
    con.close()
    assert load["status"] == "delivered"
    assert truck["status"] == "empty"
    assert truck["city"] == "Dallas"
    assert truck["state"] == "TX"


def test_upload_jpeg_ok_and_stored(env):
    client = env["client"]
    token = _token(client)
    payload = b"\xff\xd8\xff\xe0" + b"0" * 1024
    res = client.post(
        "/api/driver/loads/L1/documents",
        files={"file": ("pod.jpg", payload, "image/jpeg")},
        data={"doc_type": "pod", "note": "signed at dock"},
        headers=_dh(token),
    )
    assert res.status_code == 200, res.text
    body = res.json()
    stored = Path(body["stored_path"])
    assert stored.exists()
    assert stored.read_bytes() == payload
    assert str(stored).startswith(str(env["tmp"]))
    assert stored.parent.name == "L1"
    assert body["doc_type"] == "pod"
    assert body["size"] == len(payload)
    assert body["truck_unit"] == "T1"


def test_upload_wrong_content_type_415(env):
    client = env["client"]
    token = _token(client)
    res = client.post(
        "/api/driver/loads/L1/documents",
        files={"file": ("notes.txt", b"hello", "text/plain")},
        data={"doc_type": "other"},
        headers=_dh(token),
    )
    assert res.status_code == 415


def test_upload_too_large_413(env):
    client = env["client"]
    token = _token(client)
    big = b"0" * (8 * 1024 * 1024 + 10)
    res = client.post(
        "/api/driver/loads/L1/documents",
        files={"file": ("big.jpg", big, "image/jpeg")},
        data={"doc_type": "pod"},
        headers=_dh(token),
    )
    assert res.status_code == 413


def test_admin_can_list_download_and_verify(env):
    client = env["client"]
    token = _token(client)
    payload = b"\xff\xd8\xff\xe0payload-bytes"
    up = client.post(
        "/api/driver/loads/L1/documents",
        files={"file": ("bol.jpg", payload, "image/jpeg")},
        data={"doc_type": "bol"},
        headers=_dh(token),
    )
    assert up.status_code == 200
    pod_id = up.json()["id"]

    listing = client.get("/api/driver-admin/pods", params={"load_id": "L1"}, headers=ADMIN)
    assert listing.status_code == 200
    rows = listing.json()
    assert len(rows) == 1
    assert rows[0]["id"] == pod_id
    assert rows[0]["verified_by"] is None

    other = client.get("/api/driver-admin/pods", params={"load_id": "L2"}, headers=ADMIN)
    assert other.status_code == 200
    assert other.json() == []

    dl = client.get(f"/api/driver-admin/pods/{pod_id}/file", headers=ADMIN)
    assert dl.status_code == 200
    assert dl.content == payload

    ver = client.post(f"/api/driver-admin/pods/{pod_id}/verify", headers=ADMIN)
    assert ver.status_code == 200
    assert ver.json()["verified_by"] == "dispatcher1"
    assert ver.json()["verified_at"]
    assert any(a["action"] == "driver_pod_verify" for a in env["audits"])


def test_missing_and_expired_driver_token(env):
    client = env["client"]
    assert client.get("/api/driver/me").status_code == 401
    assert client.get("/api/driver/me", headers=_dh("nonsense")).status_code == 401

    con = sqlite3.connect(str(env["db"]))
    past = (datetime.utcnow() - timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%S")
    con.execute(
        "INSERT INTO driver_sessions (token, truck_unit, expires_at) VALUES (?, ?, ?)",
        ("expired-token", "T1", past),
    )
    con.commit()
    con.close()

    res = client.get("/api/driver/me", headers=_dh("expired-token"))
    assert res.status_code == 401
    assert client.get("/api/driver/loads", headers=_dh("expired-token")).status_code == 401
=== FILE: frontend/src/DriverApp.jsx ===
import { useCallback, useEffect, useRef, useState } from "react";
import { Truck, LogOut, MapPin, Camera, Upload, AlertTriangle } from "lucide-react";

const API = import.meta.env.VITE_API_URL ?? "";
const TOKEN_KEY = "dd_driver";
const QUEUE_KEY = "dd_driver_queue";

const EVENTS = [
  { type: "at_pickup", label: "At pickup" },
  { type: "loaded", label: "Loaded" },
  { type: "in_transit", label: "In transit" },
  { type: "at_delivery", label: "At delivery" },
  { type: "delivered", label: "Delivered" },
  { type: "delay", label: "Delay" },
];

const EVENT_LABEL = EVENTS.reduce((acc, ev) => {
  acc[ev.type] = ev.label;
  return acc;
}, {});

function readQueue() {
  try {
    const raw = sessionStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(items) {
  try {
    sessionStorage.setItem(QUEUE_KEY, JSON.stringify(items));
  } catch {
    /* storage full or unavailable */
  }
}

function newId() {
  try {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
  } catch {
    /* ignore */
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function uploadDocument({ token, loadId, file, docType, note, onProgress }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API}/api/driver/loads/${encodeURIComponent(loadId)}/documents`);
    xhr.setRequestHeader("X-Driver-Token", token);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        let parsed = {};
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {
          parsed = {};
        }
        resolve(parsed);
        return;
      }
      let message = "Upload failed";
      if (xhr.status === 401) message = "Session expired";
      else if (xhr.status === 413) message = "File too large (max 8 MB)";
      else if (xhr.status === 415) message = "File type not allowed";
      const err = new Error(message);
      err.status = xhr.status;
      reject(err);
    };
    xhr.onerror = () => {
      const err = new Error("Network error while uploading");
      err.status = 0;
      reject(err);
    };
    const form = new FormData();
    form.append("file", file);
    form.append("doc_type", docType);
    if (note) form.append("note", note);
    xhr.send(form);
  });
}

function LoadDetail({ load, token, onBack, onSubmitStatus, onUnauthorized }) {
  const [pendingEvent, setPendingEvent] = useState(null);
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [geoBusy, setGeoBusy] = useState(false);
  const [docType, setDocType] = useState("pod");
  const [docNote, setDocNote] = useState("");
  const [progress, setProgress] = useState(null);
  const [docCount, setDocCount] = useState(0);
  const [docMessage, setDocMessage] = useState("");
  const fileRef = useRef(null);

  function pick(type) {
    setPendingEvent(type);
    setConfirming(false);
    setMessage("");
  }

  function useMyLocation() {
    if (!navigator.geolocation) {
      setMessage("Location is not available on this device.");
      return;
    }
    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocation(`${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`);
        setGeoBusy(false);
      },
      () => {
        setMessage("Could not read your location.");
        setGeoBusy(false);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  }

  async function send() {
    if (!pendingEvent || busy) return;
    if (pendingEvent === "delivered" && !confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    const result = await onSubmitStatus(load.id, pendingEvent, location, note);
    setBusy(false);
    setConfirming(false);
    if (result.ok) {
      setPendingEvent(null);
      setLocation("");
      setNote("");
      setMessage("Status sent.");
    } else if (result.queued) {
      setPendingEvent(null);
      setLocation("");
      setNote("");
      setMessage("Queued (offline)");
    } else {
      setMessage("Could not send the update. Try again.");
    }
  }

  async function onFile(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    setProgress(0);
    setDocMessage("");
    try {
      await uploadDocument({
        token,
        loadId: load.id,
        file,
        docType,
        note: docNote,
        onProgress: setProgress,
      });
      setDocCount((count) => count + 1);
      setDocMessage("Uploaded.");
      setDocNote("");
      if (fileRef.current) fileRef.current.value = "";
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized();
        return;
      }
      setDocMessage(err.message || "Upload failed");
    } finally {
      setProgress(null);
    }
  }

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="min-h-[48px] px-4 rounded-xl bg-neutral-900 border border-neutral-800 text-sm font-semibold"
      >
        ← All loads
      </button>

      <div className="bg-neutral-900 rounded-2xl p-4">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs text-neutral-400">{load.id}</span>
          <span className="text-xs font-bold uppercase tracking-wide text-amber-400">
            {load.status}
          </span>
        </div>
        <div className="mt-2 text-xl font-bold leading-tight">
          {load.origin} → {load.dest}
        </div>
        <div className="mt-1 text-sm text-neutral-400">
          {load.commodity || "—"}
          {load.weight ? ` · ${load.weight}` : ""}
        </div>
        <div className="mt-2 text-sm text-neutral-500">
          Latest:{" "}
          {load.latest_event
            ? `${EVENT_LABEL[load.latest_event.event_type] || load.latest_event.event_type}${
                load.latest_event.location_text ? ` · ${load.latest_event.location_text}` : ""
              }`
            : "No updates yet"}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {EVENTS.map((ev) => {
          const active = pendingEvent === ev.type;
          return (
            <button
              key={ev.type}
              type="button"
              onClick={() => pick(ev.type)}
              className={`min-h-[56px] rounded-xl px-3 text-base font-bold ${
                ev.type === "delivered" ? "col-span-2" : ""
              } ${active ? "bg-amber-500 text-neutral-950" : "bg-neutral-800 text-neutral-100"}`}
            >
              {ev.label}
            </button>
          );
        })}
      </div>

      {pendingEvent && (
        <div className="bg-neutral-900 rounded-2xl p-4 space-y-3">
          <div className="text-sm font-bold text-amber-400">
            {EVENT_LABEL[pendingEvent]}
          </div>
          <input
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            maxLength={120}
            placeholder="Location (optional)"
            className="w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-base text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
          />
          <button
            type="button"
            onClick={useMyLocation}
            disabled={geoBusy}
            className="w-full min-h-[56px] rounded-xl bg-neutral-800 text-base font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
          >
            <MapPin className="h-5 w-5 text-amber-500" />
            {geoBusy ? "Locating…" : "Use my location"}
          </button>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={300}
            rows={3}
            placeholder="Note (optional)"
            className="w-full rounded-xl bg-neutral-800 px-4 py-3 text-base text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
          />
          {confirming && (
            <div className="rounded-xl border border-amber-500/60 bg-amber-500/10 p-3 text-sm text-amber-300 flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <span>Confirm delivery? This marks the load delivered and frees your truck.</span>
            </div>
          )}
          <button
            type="button"
            onClick={send}
            disabled={busy}
            className={`w-full min-h-[56px] rounded-xl text-lg font-bold disabled:opacity-60 ${
              confirming ? "bg-red-500 text-white" : "bg-amber-500 text-neutral-950"
            }`}
          >
            {busy ? "Sending…" : confirming ? "Confirm delivered" : "Send update"}
          </button>
          <button
            type="button"
            onClick={() => {
              setPendingEvent(null);
              setConfirming(false);
            }}
            className="w-full min-h-[48px] rounded-xl bg-neutral-800 text-sm font-semibold"
          >
            Cancel
          </button>
        </div>
      )}

      {message && (
        <div className="rounded-xl border border-neutral-700 bg-neutral-900 px-4 py-3 text-sm text-neutral-300">
          {message}
        </div>
      )}

      <div className="bg-neutral-900 rounded-2xl p-4 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-neutral-200">
          <Camera className="h-5 w-5 text-amber-500" />
          Documents ({docCount} uploaded this session)
        </div>
        <select
          value={docType}
          onChange={(e) => setDocType(e.target.value)}
          className="w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-base text-neutral-100 outline-none focus:ring-2 focus:ring-amber-500"
        >
          <option value="pod">POD</option>
          <option value="bol">BOL</option>
          <option value="lumper">Lumper</option>
          <option value="other">Other</option>
        </select>
        <input
          value={docNote}
          onChange={(e) => setDocNote(e.target.value)}
          maxLength={300}
          placeholder="Note (optional)"
          className="w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-base text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
        />
        <label className="block">
          <span className="sr-only">Add POD or BOL</span>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,application/pdf"
            capture="environment"
            onChange={onFile}
            className="hidden"
          />
          <span className="w-full min-h-[56px] rounded-xl bg-neutral-800 text-base font-semibold flex items-center justify-center gap-2 cursor-pointer">
            <Upload className="h-5 w-5 text-amber-500" />
            Add POD / BOL photo
          </span>
        </label>
        {progress !== null && (
          <div className="h-3 w-full rounded-full bg-neutral-800 overflow-hidden">
            <div
              className="h-full bg-amber-500 transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
        )}
        {progress !== null && (
          <div className="text-xs text-neutral-400">Uploading… {progress}%</div>
        )}
        {docMessage && <div className="text-sm text-neutral-300">{docMessage}</div>}
      </div>
    </div>
  );
}

export default function DriverApp() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) || "");
  const [me, setMe] = useState(null);
  const [loads, setLoads] = useState([]);
  const [booting, setBooting] = useState(() => Boolean(sessionStorage.getItem(TOKEN_KEY)));
  const [truckInput, setTruckInput] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [loginError, setLoginError] = useState("");
  const [banner, setBanner] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [queue, setQueue] = useState(readQueue);

  const queueRef = useRef(queue);
  const flushingRef = useRef(false);

  useEffect(() => {
    queueRef.current = queue;
    writeQueue(queue);
  }, [queue]);

  const authFetch = useCallback(
    async (path, options = {}) => {
      const headers = { ...(options.headers || {}) };
      if (token) headers["X-Driver-Token"] = token;
      if (options.body && !(options.body instanceof FormData)) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetch(API + path, { ...options, headers });
      if (res.status === 401) {
        sessionStorage.removeItem(TOKEN_KEY);
        setToken("");
        setMe(null);
        setSelectedId(null);
        throw new Error("unauthorized");
      }
      return res;
    },
    [token]
  );

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const [meRes, loadsRes] = await Promise.all([
        authFetch("/api/driver/me"),
        authFetch("/api/driver/loads"),
      ]);
      if (meRes.ok) setMe(await meRes.json());
      if (loadsRes.ok) setLoads(await loadsRes.json());
    } catch {
      /* unauthorized already handled */
    } finally {
      setBooting(false);
    }
  }, [token, authFetch]);

  useEffect(() => {
    if (!token) {
      setBooting(false);
      return;
    }
    setBooting(true);
    refresh();
  }, [token, refresh]);

  const flushQueue = useCallback(async () => {
    if (!token || flushingRef.current) return;
    const pending = queueRef.current;
    if (!pending.length) return;
    flushingRef.current = true;
    const remaining = [];
    let sent = 0;
    try {
      for (let i = 0; i < pending.length; i += 1) {
        const item = pending[i];
        try {
          const res = await fetch(
            `${API}/api/driver/loads/${encodeURIComponent(item.load_id)}/status`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Driver-Token": token,
              },
              body: JSON.stringify(item.body),
            }
          );
          if (res.status === 401) {
            remaining.push(...pending.slice(i));
            sessionStorage.removeItem(TOKEN_KEY);
            setToken("");
            setMe(null);
            break;
          }
          if (res.ok) sent += 1;
          else remaining.push(item);
        } catch {
          remaining.push(item);
        }
      }
      setQueue(remaining);
      if (sent > 0) {
        setBanner(`Sent ${sent} queued update${sent > 1 ? "s" : ""}.`);
        refresh();
      }
    } finally {
      flushingRef.current = false;
    }
  }, [token, refresh]);

  useEffect(() => {
    if (!token) return undefined;
    const interval = setInterval(() => {
      flushQueue();
    }, 20000);
    const onOnline = () => {
      flushQueue();
    };
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(interval);
      window.removeEventListener("online", onOnline);
    };
  }, [token, flushQueue]);

  useEffect(() => {
    if (!banner) return undefined;
    const timer = setTimeout(() => setBanner(""), 4000);
    return () => clearTimeout(timer);
  }, [banner]);

  async function doLogin(event) {
    event.preventDefault();
    setLoginError("");
    const truck = truckInput.trim();
    const pin = pinInput.trim();
    if (!truck || pin.length !== 6) {
      setLoginError("Enter your truck number and 6-digit PIN.");
      return;
    }
    try {
      const res = await fetch(`${API}/api/driver/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ truck_unit: truck, pin }),
      });
      if (res.status === 423) {
        setLoginError("Too many attempts. Try again in 15 minutes.");
        return;
      }
      if (!res.ok) {
        setLoginError("Invalid truck or PIN.");
        return;
      }
      const data = await res.json();
      sessionStorage.setItem(TOKEN_KEY, data.token);
      setPinInput("");
      setToken(data.token);
      setBooting(true);
    } catch {
      setLoginError("Network error. Check your connection.");
    }
  }

  async function doLogout() {
    try {
      await authFetch("/api/driver/logout", { method: "POST" });
    } catch {
      /* ignore */
    }
    sessionStorage.removeItem(TOKEN_KEY);
    setToken("");
    setMe(null);
    setLoads([]);
    setSelectedId(null);
    setTruckInput("");
    setPinInput("");
  }

  async function submitStatus(loadId, eventType, location, note) {
    const body = { event_type: eventType };
    const loc = (location || "").trim();
    const nte = (note || "").trim();
    if (loc) body.location_text = loc.slice(0, 120);
    if (nte) body.note = nte.slice(0, 300);
    try {
      const res = await fetch(
        `${API}/api/driver/loads/${encodeURIComponent(loadId)}/status`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Driver-Token": token,
          },
          body: JSON.stringify(body),
        }
      );
      if (res.status === 401) {
        sessionStorage.removeItem(TOKEN_KEY);
        setToken("");
        setMe(null);
        setSelectedId(null);
        return { ok: false };
      }
      if (!res.ok) return { ok: false };
      await refresh();
      return { ok: true };
    } catch {
      setQueue((current) => [
        ...current,
        { id: newId(), load_id: loadId, body, queued_at: Date.now() },
      ]);
      return { ok: false, queued: true };
    }
  }

  function handleUnauthorized() {
    sessionStorage.removeItem(TOKEN_KEY);
    setToken("");
    setMe(null);
    setSelectedId(null);
  }

  if (booting) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-300 flex items-center justify-center text-lg">
        Loading…
      </div>
    );
  }

  if (!token || !me) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 px-5 py-10">
        <div className="mx-auto w-full max-w-md">
          <div className="flex items-center gap-3 mb-8">
            <Truck className="h-9 w-9 text-amber-500" />
            <div>
              <div className="text-xl font-bold leading-tight">Dispatch Desk</div>
              <div className="text-sm text-neutral-400 leading-tight">Driver companion</div>
            </div>
          </div>
          <form onSubmit={doLogin} className="bg-neutral-900 rounded-2xl p-5 space-y-4">
            <label className="block">
              <span className="text-sm font-semibold text-neutral-300">Truck number</span>
              <input
                value={truckInput}
                onChange={(e) => setTruckInput(e.target.value)}
                autoCapitalize="characters"
                autoComplete="off"
                placeholder="T1"
                className="mt-1 w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-lg text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
              />
            </label>
            <label className="block">
              <span className="text-sm font-semibold text-neutral-300">6-digit PIN</span>
              <input
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                autoComplete="one-time-code"
                placeholder="••••••"
                className="mt-1 w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-2xl tracking-[0.4em] text-neutral-100 placeholder-neutral-600 outline-none focus:ring-2 focus:ring-amber-500"
              />
            </label>
            {loginError && (
              <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm font-semibold text-red-300">
                {loginError}
              </div>
            )}
            <button
              type="submit"
              className="w-full min-h-[56px] rounded-xl bg-amber-500 text-neutral-950 text-lg font-bold"
            >
              Sign in
            </button>
            <p className="text-xs text-neutral-500">
              Ask your dispatcher for a PIN if you do not have one.
            </p>
          </form>
        </div>
      </div>
    );
  }

  const selected = loads.find((load) => load.id === selectedId) || null;

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 pb-16">
      <header className="sticky top-0 z-10 bg-neutral-900 border-b border-neutral-800 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Truck className="h-6 w-6 text-amber-500" />
          <div>
            <div className="font-bold leading-tight">{me.truck_unit}</div>
            <div className="text-xs text-neutral-400 leading-tight">{me.driver || "Driver"}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={doLogout}
          className="min-h-[48px] px-4 rounded-xl bg-neutral-800 text-sm font-semibold flex items-center gap-2"
        >
          <LogOut className="h-4 w-4" />
          Logout
        </button>
      </header>

      {banner && (
        <div className="mx-4 mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-300">
          {banner}
        </div>
      )}

      {queue.length > 0 && (
        <div className="mx-4 mt-3 rounded-xl border border-neutral-700 bg-neutral-900 px-4 py-3 text-sm text-neutral-300">
          Queued (offline): {queue.length} update{queue.length > 1 ? "s" : ""} waiting to send.
        </div>
      )}

      <main className="px-4 py-4 space-y-3">
        {selected ? (
          <LoadDetail
            load={selected}
            token={token}
            onBack={() => setSelectedId(null)}
            onSubmitStatus={submitStatus}
            onUnauthorized={handleUnauthorized}
          />
        ) : (
          <>
            <h2 className="text-xs uppercase tracking-wide text-neutral-400 font-bold">
              Active loads
            </h2>
            {loads.length === 0 && (
              <div className="rounded-2xl bg-neutral-900 px-4 py-6 text-center text-neutral-500">
                No active loads assigned to your truck.
              </div>
            )}
            {loads.map((load) => (
              <button
                key={load.id}
                type="button"
                onClick={() => setSelectedId(load.id)}
                className="w-full text-left bg-neutral-900 rounded-2xl p-4 active:bg-neutral-800"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-neutral-400">{load.id}</span>
                  <span className="text-xs font-bold uppercase tracking-wide text-amber-400">
                    {load.latest_event
                      ? EVENT_LABEL[load.latest_event.event_type] || load.latest_event.event_type
                      : load.status}
                  </span>
                </div>
                <div className="mt-2 text-lg font-bold leading-tight">
                  {load.origin} → {load.dest}
                </div>
                <div className="mt-1 text-sm text-neutral-400">
                  {load.commodity || "—"}
                  {load.weight ? ` · ${load.weight}` : ""}
                </div>
              </button>
            ))}
          </>
        )}
      </main>
    </div>
  );
}
=== FILE: frontend/src/DriverAdminPanel.jsx ===
import { useCallback, useEffect, useState } from "react";
import { Truck, Copy, Eye, CheckCircle2, RefreshCw, KeyRound, Smartphone } from "lucide-react";
import { getToken } from "./session.js";

const API = import.meta.env.VITE_API_URL ?? "";

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(value) {
  if (!value) return "—";
  return String(value).replace("T", " ");
}

function safeToken() {
  try {
    return getToken();
  } catch {
    return null;
  }
}

export default function DriverAdminPanel() {
  const [token] = useState(safeToken);
  const [unauthorized, setUnauthorized] = useState(false);
  const [access, setAccess] = useState([]);
  const [pods, setPods] = useState([]);
  const [loadFilter, setLoadFilter] = useState("");
  const [issued, setIssued] = useState(null);
  const [confirmDisable, setConfirmDisable] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const api = useCallback(
    async (path, options = {}) => {
      const headers = { ...(options.headers || {}) };
      if (token) headers["Authorization"] = `Bearer ${token}`;
      if (options.body && !(options.body instanceof FormData)) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetch(API + path, { ...options, headers });
      if (res.status === 401) {
        setUnauthorized(true);
        throw new Error("unauthorized");
      }
      return res;
    },
    [token]
  );

  const loadAccess = useCallback(async () => {
    try {
      const res = await api("/api/driver-admin/access");
      if (!res.ok) return;
      setAccess(await res.json());
    } catch {
      /* handled by api() */
    }
  }, [api]);

  const loadPods = useCallback(
    async (loadId) => {
      try {
        const qs = loadId ? `?load_id=${encodeURIComponent(loadId)}` : "";
        const res = await api(`/api/driver-admin/pods${qs}`);
        if (!res.ok) return;
        setPods(await res.json());
      } catch {
        /* handled by api() */
      }
    },
    [api]
  );

  useEffect(() => {
    if (!token) return;
    loadAccess();
    loadPods("");
  }, [token, loadAccess, loadPods]);

  async function createPin(unit) {
    setError("");
    setBusy(true);
    try {
      const res = await api(`/api/driver-admin/access/${encodeURIComponent(unit)}`, {
        method: "POST",
      });
      if (!res.ok) {
        setError("Could not create the PIN. Try again.");
        return;
      }
      const data = await res.json();
      setIssued({ unit: data.unit, pin: data.pin });
      setCopied(false);
      await loadAccess();
    } catch {
      setError("Could not create the PIN. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function disableAccess(unit) {
    setError("");
    try {
      const res = await api(
        `/api/driver-admin/access/${encodeURIComponent(unit)}/disable`,
        { method: "POST" }
      );
      if (!res.ok) {
        setError("Could not disable access.");
        return;
      }
      setConfirmDisable(null);
      setIssued((current) => (current && current.unit === unit ? null : current));
      await loadAccess();
    } catch {
      setError("Could not disable access.");
    }
  }

  async function verifyPod(id) {
    try {
      const res = await api(`/api/driver-admin/pods/${id}/verify`, { method: "POST" });
      if (!res.ok) return;
      await loadPods(loadFilter.trim());
    } catch {
      /* ignore */
    }
  }

  async function viewPod(id) {
    try {
      const res = await api(`/api/driver-admin/pods/${id}/file`);
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      setError("Could not open the document.");
    }
  }

  async function copyPin(pin) {
    try {
      await navigator.clipboard.writeText(pin);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Copy failed. Select the PIN manually.");
    }
  }

  if (!token || unauthorized) {
    return (
      <div className="min-h-[60vh] bg-neutral-950 flex items-center justify-center p-6">
        <div className="w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <Truck className="h-10 w-10 text-amber-500 mx-auto mb-4" />
          <p className="text-neutral-200 font-semibold mb-5">
            Please sign in on the Panels tab
          </p>
          <button
            type="button"
            onClick={() => {
              window.location.hash = "#panels";
            }}
            className="min-h-[44px] px-5 rounded-lg bg-amber-500 text-neutral-950 font-bold"
          >
            Go to Panels
          </button>
        </div>
      </div>
    );
  }

  const driverLink = `${window.location.origin}/#driver`;

  return (
    <div className="bg-neutral-950 text-neutral-100 p-6 space-y-8">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-bold flex items-center gap-2">
          <Truck className="h-5 w-5 text-amber-500" />
          Driver Mobile
        </h1>
        <button
          type="button"
          onClick={() => {
            loadAccess();
            loadPods(loadFilter.trim());
          }}
          className="min-h-[40px] px-3 rounded-lg border border-neutral-800 bg-neutral-900 text-sm font-semibold flex items-center gap-2"
        >
          <RefreshCw className="h-4 w-4" />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm text-red-400">
          {error}
        </div>
      )}

      {issued && (
        <div className="rounded-2xl border border-amber-500/60 bg-amber-500/10 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-300">
            <KeyRound className="h-4 w-4" />
            New PIN for truck {issued.unit}
          </div>
          <div className="mt-3 flex items-center gap-3 flex-wrap">
            <span className="font-mono text-3xl font-bold tracking-[0.35em] text-amber-400">
              {issued.pin}
            </span>
            <button
              type="button"
              onClick={() => copyPin(issued.pin)}
              className="min-h-[40px] px-3 rounded-lg bg-amber-500 text-neutral-950 text-xs font-bold flex items-center gap-2"
            >
              <Copy className="h-4 w-4" />
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <div className="mt-3 flex items-center gap-2 text-xs text-neutral-400 break-all">
            <Smartphone className="h-4 w-4 text-neutral-500 shrink-0" />
            <a className="text-amber-400 underline" href={driverLink}>
              {driverLink}
            </a>
          </div>
          <div className="mt-1 text-xs text-neutral-500">
            This PIN is shown only once. Give it to the driver directly.
          </div>
          <button
            type="button"
            onClick={() => setIssued(null)}
            className="mt-3 text-xs font-semibold text-neutral-400 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <section>
        <h2 className="text-lg font-semibold mb-3">Driver access</h2>
        <div className="overflow-x-auto rounded-2xl border border-neutral-800 bg-neutral-900">
          <table className="min-w-full text-sm">
            <thead className="text-left text-neutral-400">
              <tr>
                <th className="px-4 py-3 font-semibold">Truck</th>
                <th className="px-4 py-3 font-semibold">Driver</th>
                <th className="px-4 py-3 font-semibold">PIN status</th>
                <th className="px-4 py-3 font-semibold">Locked</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800">
              {access.length === 0 && (
                <tr>
                  <td className="px-4 py-6 text-neutral-500" colSpan={5}>
                    No trucks found.
                  </td>
                </tr>
              )}
              {access.map((row) => (
                <tr key={row.unit}>
                  <td className="px-4 py-3 font-mono font-semibold text-neutral-100">
                    {row.unit}
                  </td>
                  <td className="px-4 py-3 text-neutral-300">{row.driver || "—"}</td>
                  <td className="px-4 py-3">
                    {row.has_pin ? (
                      row.active ? (
                        <span className="text-emerald-400 font-semibold">Active</span>
                      ) : (
                        <span className="text-neutral-400">Disabled</span>
                      )
                    ) : (
                      <span className="text-neutral-500">No PIN</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {row.locked_until ? (
                      <span className="rounded bg-red-500/15 px-2 py-0.5 text-xs font-semibold text-red-400">
                        Locked
                      </span>
                    ) : (
                      <span className="text-neutral-600">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => createPin(row.unit)}
                        disabled={busy}
                        className="min-h-[36px] px-3 rounded-lg bg-amber-500 text-neutral-950 text-xs font-bold disabled:opacity-50"
                      >
                        {row.has_pin ? "Reset PIN" : "Create PIN"}
                      </button>
                      {confirmDisable === row.unit ? (
                        <>
                          <button
                            type="button"
                            onClick={() => disableAccess(row.unit)}
                            className="min-h-[36px] px-3 rounded-lg bg-red-600 text-white text-xs font-bold"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDisable(null)}
                            className="min-h-[36px] px-3 rounded-lg bg-neutral-800 text-xs font-semibold"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDisable(row.unit)}
                          disabled={!row.has_pin}
                          className="min-h-[36px] px-3 rounded-lg bg-neutral-800 text-xs font-semibold disabled:opacity-40"
                        >
                          Disable
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold mb-3">Documents from drivers</h2>
        <div className="mb-3 flex items-center gap-2 flex-wrap">
          <input
            value={loadFilter}
            onChange={(e) => setLoadFilter(e.target.value)}
            placeholder="Filter by load id"
            className="min-h-[40px] w-56 rounded-lg border border-neutral-800 bg-neutral-900 px-3 text-sm text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
          />
          <button
            type="button"
            onClick={() => loadPods(loadFilter.trim())}
            className="min-h-[40px] px-3 rounded-lg bg-neutral-800 text-xs font-bold"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => {
              setLoadFilter("");
              loadPods("");
            }}
            className="min-h-[40px] px-3 rounded-lg bg-neutral-900 border border-neutral-800 text-xs font-semibold"
          >
            Clear
          </button>
        </div>
        <div className="overflow-x-auto rounded-2xl border border-neutral-800 bg-neutral-900">
          <table className="min-w-full text-sm">
            <thead className="text-left text-neutral-400">
              <tr>
                <th className="px-4 py-3 font-semibold">Load</th>
                <th className="px-4 py-3 font-semibold">Truck</th>
                <th className="px-4 py-3 font-semibold">Type</th>
                <th className="px-4 py-3 font-semibold">Time</th>
                <th className="px-4 py-3 font-semibold">Size</th>
                <th className="px-4 py-3 font-semibold">Verified</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800">
              {pods.length === 0 && (
                <tr>
                  <td className="px-4 py-6 text-neutral-500" colSpan={7}>
                    No documents uploaded.
                  </td>
                </tr>
              )}
              {pods.map((pod) => (
                <tr key={pod.id}>
                  <td className="px-4 py-3 font-mono text-neutral-200">{pod.load_id}</td>
                  <td className="px-4 py-3 font-mono text-neutral-300">{pod.truck_unit}</td>
                  <td className="px-4 py-3 uppercase text-xs font-bold text-neutral-300">
                    {pod.doc_type}
                  </td>
                  <td className="px-4 py-3 text-neutral-400">{formatTime(pod.uploaded_at)}</td>
                  <td className="px-4 py-3 text-neutral-400">{formatSize(pod.size)}</td>
                  <td className="px-4 py-3">
                    {pod.verified_by ? (
                      <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-400">
                        {pod.verified_by}
                      </span>
                    ) : (
                      <span className="text-neutral-600">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => viewPod(pod.id)}
                        className="min-h-[36px] px-3 rounded-lg bg-neutral-800 text-xs font-semibold flex items-center gap-1"
                      >
                        <Eye className="h-4 w-4" />
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => verifyPod(pod.id)}
                        disabled={Boolean(pod.verified_by)}
                        className="min-h-[36px] px-3 rounded-lg bg-amber-500 text-neutral-950 text-xs font-bold flex items-center gap-1 disabled:opacity-40"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Verify
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}