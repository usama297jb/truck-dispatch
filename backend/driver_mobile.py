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
