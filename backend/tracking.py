import secrets
import time
from collections import defaultdict, deque
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator

import db

EVENT_TYPES = (
    "dispatched",
    "at_pickup",
    "loaded",
    "in_transit",
    "at_delivery",
    "delivered",
    "delay",
    "note",
)

PROGRESS = {
    "dispatched": 10,
    "at_pickup": 25,
    "loaded": 40,
    "in_transit": 60,
    "at_delivery": 85,
    "delivered": 100,
}

LABELS = {
    "dispatched": "Dispatched",
    "at_pickup": "Arrived at pickup",
    "loaded": "Loaded",
    "in_transit": "In transit",
    "at_delivery": "Arrived at delivery",
    "delivered": "Delivered",
    "delay": "Delay reported",
    "note": "Update",
}

PROGRESS_TYPES = ("dispatched", "at_pickup", "loaded", "in_transit", "at_delivery", "delivered")


def _now_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _username(user) -> str:
    if isinstance(user, dict):
        return str(user.get("username") or "")
    return str(getattr(user, "username", "") or "")


class LinkCreate(BaseModel):
    load_id: str = Field(..., min_length=1, max_length=100)
    expires_in_hours: int = Field(168, ge=1, le=720)


class EventCreate(BaseModel):
    load_id: str = Field(..., min_length=1, max_length=100)
    event_type: str
    location_text: Optional[str] = Field(None, max_length=120)
    note: Optional[str] = Field(None, max_length=500)
    eta: Optional[str] = None
    is_public: bool = True

    @field_validator("event_type")
    @classmethod
    def _validate_event_type(cls, v: str) -> str:
        if v not in EVENT_TYPES:
            raise ValueError("invalid event_type")
        return v

    @field_validator("eta")
    @classmethod
    def _validate_eta(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v == "":
            return None
        try:
            datetime.fromisoformat(v.replace("Z", "+00:00"))
            return v
        except ValueError:
            pass
        try:
            date.fromisoformat(v)
            return v
        except ValueError:
            raise ValueError("eta must be an ISO datetime or date")


def make_router(current_user, admin_only):
    router = APIRouter(prefix="/api/tracking", tags=["tracking"])

    con = db.connect()
    try:
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS tracking_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                token TEXT UNIQUE NOT NULL,
                load_id TEXT NOT NULL,
                created_by TEXT,
                created_at TEXT DEFAULT (datetime('now')),
                expires_at TEXT NOT NULL,
                revoked INTEGER NOT NULL DEFAULT 0,
                view_count INTEGER NOT NULL DEFAULT 0,
                last_viewed_at TEXT
            )
            """
        )
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS tracking_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                load_id TEXT NOT NULL,
                event_type TEXT NOT NULL CHECK(event_type IN (
                    'dispatched','at_pickup','loaded','in_transit',
                    'at_delivery','delivered','delay','note'
                )),
                location_text TEXT,
                note TEXT,
                eta TEXT,
                is_public INTEGER NOT NULL DEFAULT 1,
                created_by TEXT,
                created_at TEXT DEFAULT (datetime('now'))
            )
            """
        )
        con.execute(
            "CREATE INDEX IF NOT EXISTS idx_tracking_events_load ON tracking_events(load_id)"
        )
        con.commit()
    finally:
        con.close()

    def get_con():
        c = db.connect()
        try:
            yield c
        finally:
            c.close()

    rate_buckets = defaultdict(deque)

    def _rate_limit(request: Request) -> None:
        ip = request.client.host if request.client else "unknown"
        now = time.time()
        bucket = rate_buckets[ip]
        while bucket and now - bucket[0] >= 60:
            bucket.popleft()
        if len(bucket) >= 60:
            raise HTTPException(status_code=429, detail="Too many requests, please wait a minute.")
        bucket.append(now)

    @router.post("/links", status_code=201)
    def create_link(payload: LinkCreate, user=Depends(current_user), con=Depends(get_con)):
        load = con.execute("SELECT id FROM loads WHERE id = ?", (payload.load_id,)).fetchone()
        if not load:
            raise HTTPException(status_code=404, detail="Load not found")

        token = secrets.token_urlsafe(24)
        expires_at = (
            datetime.now(timezone.utc) + timedelta(hours=payload.expires_in_hours)
        ).strftime("%Y-%m-%d %H:%M:%S")

        cur = con.execute(
            "INSERT INTO tracking_links (token, load_id, created_by, expires_at) VALUES (?, ?, ?, ?)",
            (token, payload.load_id, _username(user), expires_at),
        )
        link_id = cur.lastrowid
        db.audit(con, _username(user), "create_tracking_link", f"load:{payload.load_id}")
        con.commit()

        return {
            "id": link_id,
            "token": token,
            "path": "/#track/" + token,
            "expires_at": expires_at,
        }

    @router.get("/links")
    def list_links(
        load_id: Optional[str] = Query(default=None),
        user=Depends(current_user),
        con=Depends(get_con),
    ):
        if load_id:
            rows = con.execute(
                "SELECT * FROM tracking_links WHERE load_id = ? ORDER BY id DESC",
                (load_id,),
            ).fetchall()
        else:
            rows = con.execute("SELECT * FROM tracking_links ORDER BY id DESC").fetchall()

        now = _now_str()
        out = []
        for r in rows:
            if r["revoked"]:
                status = "revoked"
            elif r["expires_at"] <= now:
                status = "expired"
            else:
                status = "active"
            out.append(
                {
                    "id": r["id"],
                    "token": r["token"],
                    "load_id": r["load_id"],
                    "created_by": r["created_by"],
                    "created_at": r["created_at"],
                    "expires_at": r["expires_at"],
                    "revoked": r["revoked"],
                    "view_count": r["view_count"],
                    "last_viewed_at": r["last_viewed_at"],
                    "status": status,
                }
            )
        return out

    @router.post("/links/{link_id}/revoke")
    def revoke_link(link_id: int, user=Depends(current_user), con=Depends(get_con)):
        row = con.execute("SELECT id FROM tracking_links WHERE id = ?", (link_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Link not found")
        con.execute("UPDATE tracking_links SET revoked = 1 WHERE id = ?", (link_id,))
        db.audit(con, _username(user), "revoke_tracking_link", f"link:{link_id}")
        con.commit()
        return {"id": link_id, "revoked": True}

    @router.post("/events", status_code=201)
    def create_event(payload: EventCreate, user=Depends(current_user), con=Depends(get_con)):
        load = con.execute(
            "SELECT id, status FROM loads WHERE id = ?", (payload.load_id,)
        ).fetchone()
        if not load:
            raise HTTPException(status_code=404, detail="Load not found")

        cur = con.execute(
            """
            INSERT INTO tracking_events
                (load_id, event_type, location_text, note, eta, is_public, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.load_id,
                payload.event_type,
                payload.location_text,
                payload.note,
                payload.eta,
                1 if payload.is_public else 0,
                _username(user),
            ),
        )
        event_id = cur.lastrowid

        if payload.event_type == "delivered" and load["status"] == "booked":
            con.execute(
                "UPDATE loads SET status = 'delivered' WHERE id = ? AND status = 'booked'",
                (payload.load_id,),
            )

        db.audit(
            con,
            _username(user),
            "create_tracking_event",
            f"load:{payload.load_id}:{payload.event_type}",
        )
        con.commit()

        row = con.execute("SELECT * FROM tracking_events WHERE id = ?", (event_id,)).fetchone()
        return dict(row)

    @router.get("/events")
    def list_events(
        load_id: str = Query(...),
        user=Depends(current_user),
        con=Depends(get_con),
    ):
        rows = con.execute(
            "SELECT * FROM tracking_events WHERE load_id = ? ORDER BY created_at DESC, id DESC",
            (load_id,),
        ).fetchall()
        return [dict(r) for r in rows]

    @router.get("/loads")
    def list_loads(user=Depends(current_user), con=Depends(get_con)):
        rows = con.execute(
            """
            SELECT
                l.id,
                l.origin,
                l.dest,
                l.status,
                l.truck_unit,
                (
                    SELECT e.event_type
                    FROM tracking_events e
                    WHERE e.load_id = l.id
                    ORDER BY e.created_at DESC, e.id DESC
                    LIMIT 1
                ) AS latest_event_type,
                (
                    SELECT COUNT(*)
                    FROM tracking_links tl
                    WHERE tl.load_id = l.id
                      AND tl.revoked = 0
                      AND tl.expires_at > datetime('now')
                ) AS active_link_count
            FROM loads l
            WHERE l.status = 'booked'
               OR (l.status = 'delivered' AND l.booked_at >= datetime('now', '-7 days'))
            ORDER BY l.booked_at DESC
            """
        ).fetchall()
        return [dict(r) for r in rows]

    @router.get("/public/{token}")
    def public_tracking(token: str, request: Request, con=Depends(get_con)):
        _rate_limit(request)

        link = con.execute(
            "SELECT * FROM tracking_links WHERE token = ?", (token,)
        ).fetchone()
        now = _now_str()
        if not link or link["revoked"] or link["expires_at"] <= now:
            raise HTTPException(status_code=404, detail="Tracking link not found or expired")

        load = con.execute(
            "SELECT id, origin, dest, status, commodity FROM loads WHERE id = ?",
            (link["load_id"],),
        ).fetchone()
        if not load:
            raise HTTPException(status_code=404, detail="Tracking link not found or expired")

        con.execute(
            "UPDATE tracking_links SET view_count = view_count + 1, last_viewed_at = datetime('now') WHERE id = ?",
            (link["id"],),
        )
        con.commit()

        event_rows = con.execute(
            """
            SELECT event_type, location_text, note, created_at
            FROM tracking_events
            WHERE load_id = ? AND is_public = 1
            ORDER BY created_at ASC, id ASC
            """,
            (link["load_id"],),
        ).fetchall()

        eta_row = con.execute(
            """
            SELECT eta
            FROM tracking_events
            WHERE load_id = ? AND is_public = 1 AND eta IS NOT NULL AND eta != ''
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """,
            (link["load_id"],),
        ).fetchone()

        progress_row = con.execute(
            """
            SELECT event_type
            FROM tracking_events
            WHERE load_id = ? AND is_public = 1
              AND event_type IN ('dispatched','at_pickup','loaded','in_transit','at_delivery','delivered')
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """,
            (link["load_id"],),
        ).fetchone()

        progress = PROGRESS.get(progress_row["event_type"], 0) if progress_row else 0

        return {
            "load": {
                "ref": load["id"],
                "origin": load["origin"],
                "dest": load["dest"],
                "status": load["status"],
                "commodity": load["commodity"],
            },
            "eta": eta_row["eta"] if eta_row else None,
            "progress": progress,
            "events": [
                {
                    "event_type": r["event_type"],
                    "label": LABELS.get(r["event_type"], r["event_type"]),
                    "location_text": r["location_text"],
                    "note": r["note"],
                    "created_at": r["created_at"],
                }
                for r in event_rows
            ],
            "expires_at": link["expires_at"],
        }

    return router

