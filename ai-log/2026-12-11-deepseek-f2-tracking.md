=== FILE: backend/tracking.py ===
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

=== FILE: backend/test_tracking.py ===
import json
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

import db
from tracking import make_router


@pytest.fixture
def ctx(tmp_path, monkeypatch):
    dbfile = tmp_path / "test.db"

    def connect():
        con = sqlite3.connect(str(dbfile))
        con.row_factory = sqlite3.Row
        return con

    monkeypatch.setattr(db, "connect", connect)

    audits = []

    def fake_audit(con, username, action, obj, ip=""):
        audits.append({"username": username, "action": action, "obj": obj, "ip": ip})

    monkeypatch.setattr(db, "audit", fake_audit)

    con = connect()
    con.executescript(
        """
        CREATE TABLE loads (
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
            weight REAL,
            booked_at TEXT
        );
        CREATE TABLE trucks (
            unit TEXT PRIMARY KEY,
            driver TEXT
        );
        INSERT INTO loads
            (id, broker, origin, dest, dest_state, miles, rate, status, truck_unit, commodity, weight, booked_at)
        VALUES
            ('L1', 'ACME BROKER', 'Chicago, IL', 'Dallas, TX', 'TX', 925, 2500, 'booked', 'TRK-1', 'Steel coils', 40000, datetime('now'));
        INSERT INTO trucks (unit, driver) VALUES ('TRK-1', 'SECRET DRIVER');
        """
    )
    con.commit()
    con.close()

    app = FastAPI()

    def fake_current_user(x_test_user: str | None = Header(default=None)):
        if not x_test_user:
            raise HTTPException(status_code=401, detail="unauthorized")
        return {"id": 1, "username": x_test_user, "role": "admin"}

    app.include_router(make_router(fake_current_user, lambda user: None))
    client = TestClient(app)

    return SimpleNamespace(client=client, connect=connect, audits=audits, dbfile=dbfile)


def auth(user="alice"):
    return {"X-Test-User": user}


def create_link(ctx, load_id="L1", hours=168):
    return ctx.client.post(
        "/api/tracking/links",
        json={"load_id": load_id, "expires_in_hours": hours},
        headers=auth(),
    )


def post_event(ctx, **payload):
    body = {"load_id": "L1", "event_type": "note", "is_public": True}
    body.update(payload)
    return ctx.client.post("/api/tracking/events", json=body, headers=auth())


def test_create_link_returns_201_and_path(ctx):
    r = create_link(ctx)
    assert r.status_code == 201
    data = r.json()
    assert data["token"]
    assert data["path"] == "/#track/" + data["token"]
    assert data["expires_at"]


def test_create_link_unknown_load_404(ctx):
    r = create_link(ctx, load_id="NOPE")
    assert r.status_code == 404


def test_public_view_without_auth_increments_view_count(ctx):
    token = create_link(ctx).json()["token"]

    r = ctx.client.get(f"/api/tracking/public/{token}")
    assert r.status_code == 200

    con = ctx.connect()
    row = con.execute(
        "SELECT view_count, last_viewed_at FROM tracking_links WHERE token = ?", (token,)
    ).fetchone()
    con.close()

    assert row["view_count"] == 1
    assert row["last_viewed_at"]


def test_public_payload_has_no_internal_or_private_data(ctx):
    token = create_link(ctx).json()["token"]

    post_event(ctx, event_type="note", note="INTERNAL-SECRET-NOTE", is_public=False)
    post_event(ctx, event_type="in_transit", location_text="Springfield", is_public=True)

    r = ctx.client.get(f"/api/tracking/public/{token}")
    assert r.status_code == 200
    payload = r.json()
    text = json.dumps(payload)

    for secret in ("ACME BROKER", "2500", "925", "TRK-1", "SECRET DRIVER", "INTERNAL-SECRET-NOTE"):
        assert secret not in text

    assert all(e["event_type"] != "note" for e in payload["events"])
    assert payload["load"]["ref"] == "L1"


def test_progress_follows_latest_public_event_and_ignores_delay_note(ctx):
    token = create_link(ctx).json()["token"]
    url = f"/api/tracking/public/{token}"

    post_event(ctx, event_type="dispatched")
    assert ctx.client.get(url).json()["progress"] == 10

    post_event(ctx, event_type="delay")
    assert ctx.client.get(url).json()["progress"] == 10

    post_event(ctx, event_type="in_transit")
    assert ctx.client.get(url).json()["progress"] == 60

    post_event(ctx, event_type="note")
    assert ctx.client.get(url).json()["progress"] == 60


def test_expired_revoked_and_unknown_tokens_share_404_message(ctx):
    r1 = create_link(ctx).json()
    r2 = create_link(ctx).json()

    revoke = ctx.client.post(f"/api/tracking/links/{r2['id']}/revoke", headers=auth())
    assert revoke.status_code == 200

    con = ctx.connect()
    con.execute(
        "UPDATE tracking_links SET expires_at = '2000-01-01 00:00:00' WHERE id = ?",
        (r1["id"],),
    )
    con.commit()
    con.close()

    expected = "Tracking link not found or expired"
    for token in (r1["token"], r2["token"], "unknown-token"):
        r = ctx.client.get(f"/api/tracking/public/{token}")
        assert r.status_code == 404
        assert r.json()["detail"] == expected


def test_delivered_event_flips_booked_load_to_delivered(ctx):
    r = post_event(ctx, event_type="delivered")
    assert r.status_code == 201

    con = ctx.connect()
    row = con.execute("SELECT status FROM loads WHERE id = 'L1'").fetchone()
    con.close()

    assert row["status"] == "delivered"


def test_eta_validation_rejects_bad_value(ctx):
    r = post_event(ctx, event_type="in_transit", eta="not-a-date")
    assert r.status_code == 422


def test_rate_limit_429_on_61st_public_request(ctx):
    token = create_link(ctx).json()["token"]
    url = f"/api/tracking/public/{token}"

    for i in range(60):
        r = ctx.client.get(url)
        assert r.status_code == 200, f"request {i + 1} failed: {r.text}"

    r = ctx.client.get(url)
    assert r.status_code == 429


def test_links_list_computes_active_expired_revoked(ctx):
    ids = [create_link(ctx).json()["id"] for _ in range(3)]

    ctx.client.post(f"/api/tracking/links/{ids[1]}/revoke", headers=auth())

    con = ctx.connect()
    con.execute(
        "UPDATE tracking_links SET expires_at = '2000-01-01 00:00:00' WHERE id = ?",
        (ids[2],),
    )
    con.commit()
    con.close()

    r = ctx.client.get("/api/tracking/links?load_id=L1", headers=auth())
    assert r.status_code == 200
    statuses = {link["status"] for link in r.json()}
    assert statuses == {"active", "revoked", "expired"}


def test_audit_recorded_for_link_and_event_actions(ctx):
    link = create_link(ctx).json()

    ctx.client.post(f"/api/tracking/links/{link['id']}/revoke", headers=auth())
    post_event(ctx, event_type="in_transit")

    actions = {a["action"] for a in ctx.audits}
    assert "create_tracking_link" in actions
    assert "revoke_tracking_link" in actions
    assert "create_tracking_event" in actions

=== FILE: frontend/src/TrackingPanel.jsx ===
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getToken } from './session.js';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Flag,
  Link2,
  MapPin,
  Navigation,
  Package,
  Search,
  ShieldAlert,
  StickyNote,
  Truck,
  X,
} from 'lucide-react';

const API = import.meta.env.VITE_API_URL ?? '';

const EVENT_TYPES = [
  { value: 'dispatched', label: 'Dispatched', Icon: Truck },
  { value: 'at_pickup', label: 'At pickup', Icon: MapPin },
  { value: 'loaded', label: 'Loaded', Icon: Package },
  { value: 'in_transit', label: 'In transit', Icon: Navigation },
  { value: 'at_delivery', label: 'At delivery', Icon: Flag },
  { value: 'delivered', label: 'Delivered', Icon: CheckCircle2 },
  { value: 'delay', label: 'Delay', Icon: AlertTriangle },
  { value: 'note', label: 'Note', Icon: StickyNote },
];

const LABELS = {
  dispatched: 'Dispatched',
  at_pickup: 'Arrived at pickup',
  loaded: 'Loaded',
  in_transit: 'In transit',
  at_delivery: 'Arrived at delivery',
  delivered: 'Delivered',
  delay: 'Delay reported',
  note: 'Update',
};

const EXPIRY_OPTIONS = [
  { label: '24 hours', value: 24 },
  { label: '3 days', value: 72 },
  { label: '7 days', value: 168 },
  { label: '30 days', value: 720 },
];

function parseUtc(value) {
  if (!value) return null;
  const iso = value.includes('T') ? value : value.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtDate(value) {
  const d = parseUtc(value);
  return d ? d.toLocaleString() : value || '';
}

function statusPill(status) {
  const styles = {
    active: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    expired: 'border-neutral-700 bg-neutral-800/40 text-neutral-400',
    revoked: 'border-red-500/30 bg-red-500/10 text-red-300',
  };
  return (
    <span
      className={`rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${
        styles[status] || styles.expired
      }`}
    >
      {status}
    </span>
  );
}

export default function TrackingPanel() {
  const [token] = useState(() => getToken());
  const [authError, setAuthError] = useState(false);
  const [loads, setLoads] = useState([]);
  const [links, setLinks] = useState([]);
  const [events, setEvents] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expiryHours, setExpiryHours] = useState(168);
  const [createdUrl, setCreatedUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(null);
  const [eventForm, setEventForm] = useState({
    event_type: 'dispatched',
    location_text: '',
    note: '',
    eta: '',
    is_public: true,
  });
  const urlRef = useRef(null);

  const request = useCallback(
    async (path, options = {}) => {
      const res = await fetch(`${API}${path}`, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(options.headers || {}),
        },
      });

      if (res.status === 401) {
        setAuthError(true);
        throw new Error('unauthorized');
      }

      if (!res.ok) {
        let detail = 'Request failed';
        try {
          const body = await res.json();
          detail = body.detail || detail;
        } catch {
          /* ignore */
        }
        throw new Error(typeof detail === 'string' ? detail : 'Request failed');
      }

      if (res.status === 204) return null;
      return res.json();
    },
    [token]
  );

  const loadLoads = useCallback(async () => {
    try {
      const data = await request('/api/tracking/loads');
      setLoads(Array.isArray(data) ? data : data?.loads || []);
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    }
  }, [request]);

  const refreshLinks = useCallback(async () => {
    if (!selectedId) return;
    try {
      const data = await request(
        `/api/tracking/links?load_id=${encodeURIComponent(selectedId)}`
      );
      setLinks(Array.isArray(data) ? data : []);
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    }
  }, [request, selectedId]);

  const refreshEvents = useCallback(async () => {
    if (!selectedId) return;
    try {
      const data = await request(
        `/api/tracking/events?load_id=${encodeURIComponent(selectedId)}`
      );
      setEvents(Array.isArray(data) ? data : []);
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    }
  }, [request, selectedId]);

  useEffect(() => {
    if (token) loadLoads();
  }, [token, loadLoads]);

  useEffect(() => {
    setCreatedUrl('');
    setConfirmRevoke(null);
    if (!selectedId) {
      setLinks([]);
      setEvents([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [linkData, eventData] = await Promise.all([
          request(`/api/tracking/links?load_id=${encodeURIComponent(selectedId)}`),
          request(`/api/tracking/events?load_id=${encodeURIComponent(selectedId)}`),
        ]);
        if (!cancelled) {
          setLinks(Array.isArray(linkData) ? linkData : []);
          setEvents(Array.isArray(eventData) ? eventData : []);
        }
      } catch (err) {
        if (!cancelled && err.message !== 'unauthorized') setError(err.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId, request]);

  const filteredLoads = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return loads;
    return loads.filter((load) => {
      const haystack = [
        load.id,
        load.origin,
        load.dest,
        load.truck_unit,
        load.status,
        load.latest_event_type,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [loads, search]);

  const selectedLoad = useMemo(
    () => loads.find((load) => load.id === selectedId) || null,
    [loads, selectedId]
  );

  const createLink = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError('');
    setCopied(false);
    try {
      const data = await request('/api/tracking/links', {
        method: 'POST',
        body: JSON.stringify({
          load_id: selectedId,
          expires_in_hours: Number(expiryHours),
        }),
      });
      setCreatedUrl(`${window.location.origin}${data.path}`);
      await refreshLinks();
      await loadLoads();
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const copyUrl = async () => {
    if (!createdUrl) return;
    try {
      await navigator.clipboard.writeText(createdUrl);
    } catch {
      const el = urlRef.current;
      if (el) {
        el.focus();
        el.select();
        try {
          document.execCommand('copy');
        } catch {
          /* ignore */
        }
      }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const revokeLink = async (id) => {
    setBusy(true);
    setError('');
    try {
      await request(`/api/tracking/links/${id}/revoke`, { method: 'POST' });
      setConfirmRevoke(null);
      await refreshLinks();
      await loadLoads();
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const postEvent = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError('');
    try {
      const body = {
        load_id: selectedId,
        event_type: eventForm.event_type,
        is_public: eventForm.is_public,
      };
      if (eventForm.location_text.trim()) body.location_text = eventForm.location_text.trim();
      if (eventForm.note.trim()) body.note = eventForm.note.trim();
      if (eventForm.eta) body.eta = eventForm.eta;

      await request('/api/tracking/events', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setEventForm((prev) => ({
        ...prev,
        location_text: '',
        note: '',
        eta: '',
      }));
      await refreshEvents();
      await loadLoads();
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!token || authError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-950 px-4 text-neutral-100">
        <div className="w-full max-w-sm rounded-xl border border-neutral-800 bg-neutral-900 p-6 text-center shadow-xl">
          <ShieldAlert className="mx-auto h-10 w-10 text-amber-400" />
          <h1 className="mt-3 text-lg font-semibold">Please sign in on the Panels tab</h1>
          <p className="mt-1 text-sm text-neutral-400">
            Tracking links require an internal dispatch session.
          </p>
          <button
            type="button"
            onClick={() => {
              window.location.hash = '#panels';
            }}
            className="mt-5 w-full rounded-lg bg-amber-500 px-4 py-2 font-medium text-neutral-950 transition hover:bg-amber-400"
          >
            Go to Panels
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      <div className="mx-auto max-w-7xl px-3 py-5 sm:px-6 sm:py-6">
        <header className="mb-5 flex items-center gap-3">
          <div className="rounded-xl bg-amber-500/10 p-2 text-amber-400">
            <Link2 className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight">Shipper tracking links</h1>
            <p className="text-sm text-neutral-400">
              Share live shipment status without giving the customer a login.
            </p>
          </div>
        </header>

        {error && (
          <div className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError('')}
              className="rounded p-0.5 text-red-300 hover:bg-red-500/20"
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
          <aside className="rounded-xl border border-neutral-800 bg-neutral-900 p-3 lg:sticky lg:top-4 lg:flex lg:h-[calc(100vh-2rem)] lg:flex-col">
            <div className="relative mb-3">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search loads, cities, trucks"
                className="w-full rounded-lg border border-neutral-800 bg-neutral-950 py-2 pl-9 pr-3 text-sm text-neutral-100 outline-none placeholder:text-neutral-600 focus:border-amber-500"
              />
            </div>

            <div className="max-h-[45vh] space-y-1 overflow-y-auto pr-1 lg:max-h-none lg:flex-1">
              {filteredLoads.map((load) => {
                const active = load.id === selectedId;
                return (
                  <button
                    key={load.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(load.id);
                      setError('');
                    }}
                    className={`w-full rounded-lg border p-3 text-left transition ${
                      active
                        ? 'border-amber-500/60 bg-amber-500/10'
                        : 'border-neutral-800 bg-neutral-950 hover:border-neutral-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{load.id}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                          load.status === 'delivered'
                            ? 'bg-emerald-500/10 text-emerald-300'
                            : 'bg-amber-500/10 text-amber-300'
                        }`}
                      >
                        {load.status}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-sm text-neutral-400">
                      {load.origin} → {load.dest}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-neutral-500">
                      {load.truck_unit && <span>{load.truck_unit}</span>}
                      {load.latest_event_type && (
                        <span>· {LABELS[load.latest_event_type] || load.latest_event_type}</span>
                      )}
                      {Number(load.active_link_count) > 0 && (
                        <span>· {load.active_link_count} active link(s)</span>
                      )}
                    </div>
                  </button>
                );
              })}
              {filteredLoads.length === 0 && (
                <p className="px-2 py-6 text-center text-sm text-neutral-500">No loads found.</p>
              )}
            </div>
          </aside>

          <main className="min-w-0 space-y-4">
            {!selectedLoad ? (
              <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center text-neutral-400">
                Select a load to create tracking links and post customer updates.
              </div>
            ) : (
              <>
                <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Link2 className="h-5 w-5 text-amber-400" />
                      <h2 className="font-medium">Share link</h2>
                    </div>
                    <div className="text-xs text-neutral-500">
                      {selectedLoad.id} · {selectedLoad.origin} → {selectedLoad.dest}
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <select
                      value={expiryHours}
                      onChange={(e) => setExpiryHours(Number(e.target.value))}
                      className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 outline-none focus:border-amber-500"
                    >
                      {EXPIRY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={createLink}
                      disabled={busy}
                      className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-neutral-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Create link
                    </button>
                  </div>

                  {createdUrl && (
                    <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                      <div className="mb-1 text-xs font-medium text-amber-300">
                        New link ready — share this URL
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          ref={urlRef}
                          readOnly
                          value={createdUrl}
                          onFocus={(e) => e.target.select()}
                          className="min-w-0 flex-1 rounded-lg border border-neutral-800 bg-neutral-950 px-2 py-1.5 text-xs text-neutral-200 outline-none"
                        />
                        <button
                          type="button"
                          onClick={copyUrl}
                          className="inline-flex items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-xs text-neutral-200 hover:border-amber-500/50 hover:text-amber-300"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          {copied ? 'Copied' : 'Copy'}
                        </button>
                        <a
                          href={createdUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-xs text-neutral-200 hover:border-amber-500/50 hover:text-amber-300"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Open
                        </a>
                      </div>
                    </div>
                  )}

                  <div className="mt-4 space-y-2">
                    {links.length === 0 && (
                      <p className="text-sm text-neutral-500">No links created for this load yet.</p>
                    )}
                    {links.map((link) => (
                      <div
                        key={link.id}
                        className="flex flex-col gap-2 rounded-lg border border-neutral-800 bg-neutral-950 p-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            {statusPill(link.status)}
                            <span className="truncate font-mono text-xs text-neutral-400">
                              …{String(link.token).slice(-10)}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-neutral-500">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" /> {link.view_count} view(s)
                            </span>
                            <span>Last viewed: {link.last_viewed_at || 'never'}</span>
                            <span>Expires: {link.expires_at}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {confirmRevoke === link.id ? (
                            <>
                              <button
                                type="button"
                                onClick={() => revokeLink(link.id)}
                                disabled={busy}
                                className="rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-xs font-medium text-red-200 hover:bg-red-500/20 disabled:opacity-60"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRevoke(null)}
                                className="rounded-lg border border-neutral-700 px-2.5 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevoke(link.id)}
                              disabled={link.status === 'revoked'}
                              className="rounded-lg border border-neutral-700 px-2.5 py-1.5 text-xs text-neutral-300 hover:border-red-500/40 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <Navigation className="h-5 w-5 text-amber-400" />
                    <h2 className="font-medium">Post update</h2>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {EVENT_TYPES.map(({ value, label, Icon }) => {
                      const active = eventForm.event_type === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          onClick={() =>
                            setEventForm((prev) => ({ ...prev, event_type: value }))
                          }
                          className={`flex flex-col items-center gap-1 rounded-lg border p-3 text-xs transition ${
                            active
                              ? 'border-amber-500/60 bg-amber-500/10 text-amber-300'
                              : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:border-neutral-700'
                          }`}
                        >
                          <Icon className="h-5 w-5" />
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <input
                      value={eventForm.location_text}
                      onChange={(e) =>
                        setEventForm((prev) => ({ ...prev, location_text: e.target.value }))
                      }
                      placeholder="Location (optional)"
                      maxLength={120}
                      className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none placeholder:text-neutral-600 focus:border-amber-500"
                    />
                    <input
                      type="datetime-local"
                      value={eventForm.eta}
                      onChange={(e) => setEventForm((prev) => ({ ...prev, eta: e.target.value }))}
                      className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm text-neutral-200 outline-none focus:border-amber-500"
                    />
                  </div>

                  <textarea
                    value={eventForm.note}
                    onChange={(e) => setEventForm((prev) => ({ ...prev, note: e.target.value }))}
                    placeholder="Note for the customer (optional)"
                    maxLength={500}
                    rows={2}
                    className="mt-2 w-full resize-none rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none placeholder:text-neutral-600 focus:border-amber-500"
                  />

                  <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-neutral-300">
                      <input
                        type="checkbox"
                        checked={eventForm.is_public}
                        onChange={(e) =>
                          setEventForm((prev) => ({ ...prev, is_public: e.target.checked }))
                        }
                        className="h-4 w-4 rounded border-neutral-700 bg-neutral-950 accent-amber-500"
                      />
                      Visible to customer
                    </label>
                    <button
                      type="button"
                      onClick={postEvent}
                      disabled={busy}
                      className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-neutral-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Post update
                    </button>
                  </div>
                </section>

                <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <Clock className="h-5 w-5 text-amber-400" />
                    <h2 className="font-medium">Timeline</h2>
                  </div>

                  {events.length === 0 ? (
                    <p className="text-sm text-neutral-500">No updates posted yet.</p>
                  ) : (
                    <div className="space-y-4">
                      {events.map((ev) => {
                        const isInternal = Number(ev.is_public) === 0;
                        return (
                          <div
                            key={ev.id}
                            className="relative border-l border-neutral-800 pl-4"
                          >
                            <span
                              className={`absolute -left-[5px] top-1.5 h-2 w-2 rounded-full ${
                                isInternal ? 'bg-neutral-500' : 'bg-amber-500'
                              }`}
                            />
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">
                                {LABELS[ev.event_type] || ev.event_type}
                              </span>
                              {isInternal && (
                                <span className="rounded border border-neutral-700 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-neutral-400">
                                  internal
                                </span>
                              )}
                              <span className="text-xs text-neutral-500">
                                {fmtDate(ev.created_at)}
                              </span>
                            </div>
                            {ev.location_text && (
                              <div className="mt-0.5 text-sm text-neutral-400">
                                {ev.location_text}
                              </div>
                            )}
                            {ev.eta && (
                              <div className="mt-0.5 text-xs text-neutral-500">ETA {ev.eta}</div>
                            )}
                            {ev.note && (
                              <div className="mt-1 text-sm text-neutral-300">{ev.note}</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

=== FILE: frontend/src/PublicTracking.jsx ===
import { useEffect, useState } from 'react';

const API = import.meta.env.VITE_API_URL ?? '';

const STEPS = [
  { label: 'Dispatched', pct: 10 },
  { label: 'At pickup', pct: 25 },
  { label: 'Loaded', pct: 40 },
  { label: 'In transit', pct: 60 },
  { label: 'At delivery', pct: 85 },
  { label: 'Delivered', pct: 100 },
];

const LABELS = {
  dispatched: 'Dispatched',
  at_pickup: 'Arrived at pickup',
  loaded: 'Loaded',
  in_transit: 'In transit',
  at_delivery: 'Arrived at delivery',
  delivered: 'Delivered',
  delay: 'Delay reported',
  note: 'Update',
};

function parseUtc(value) {
  if (!value) return null;
  const iso = value.includes('T') ? value : value.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function relativeTime(value) {
  const d = parseUtc(value);
  if (!d) return value || '';
  const seconds = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function formatEta(value) {
  const d = parseUtc(value);
  return d ? d.toLocaleString() : value || '';
}

function Shell({ children }) {
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:py-10">{children}</div>
    </div>
  );
}

export default function PublicTracking({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer;

    async function load() {
      try {
        const res = await fetch(
          `${API}/api/tracking/public/${encodeURIComponent(token)}`
        );
        if (cancelled) return;

        if (res.status === 404) {
          setError('404');
          setLoading(false);
          return;
        }
        if (res.status === 429) {
          setError('429');
          setLoading(false);
          return;
        }
        if (!res.ok) {
          setError('network');
          setLoading(false);
          return;
        }

        const body = await res.json();
        if (cancelled) return;
        setData(body);
        setError(null);
        setLastUpdated(Date.now());
        setLoading(false);
      } catch {
        if (!cancelled) {
          setError('network');
          setLoading(false);
        }
      }
    }

    load();
    timer = window.setInterval(load, 60000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [token]);

  if (loading) {
    return (
      <Shell>
        <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center text-neutral-400">
          Loading shipment…
        </div>
      </Shell>
    );
  }

  if (error === '404') {
    return (
      <Shell>
        <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <h1 className="text-lg font-semibold">Shipment tracking</h1>
          <p className="mt-3 text-neutral-300">
            This tracking link is not valid or has expired.
          </p>
        </div>
      </Shell>
    );
  }

  if (error === '429') {
    return (
      <Shell>
        <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <h1 className="text-lg font-semibold">Shipment tracking</h1>
          <p className="mt-3 text-neutral-300">Too many requests, please wait a minute.</p>
        </div>
      </Shell>
    );
  }

  if (error || !data) {
    return (
      <Shell>
        <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <h1 className="text-lg font-semibold">Shipment tracking</h1>
          <p className="mt-3 text-neutral-300">Unable to load tracking right now.</p>
        </div>
      </Shell>
    );
  }

  const { load, eta, progress, events, expires_at: expiresAt } = data;
  const latest = events.length ? events[events.length - 1] : null;
  const statusLabel = latest
    ? LABELS[latest.event_type] || latest.event_type
    : load.status === 'delivered'
      ? 'Delivered'
      : 'Booked';

  const secondsSinceUpdate = lastUpdated
    ? Math.max(0, Math.floor((now - lastUpdated) / 1000))
    : 0;

  return (
    <Shell>
      <header className="mb-5">
        <div className="text-xs font-medium uppercase tracking-widest text-amber-400">
          Shipment tracking
        </div>
        <h1 className="mt-1 text-2xl font-semibold">Load {load.ref}</h1>
        <p className="mt-1 text-neutral-400">
          {load.origin} <span className="text-neutral-600">→</span> {load.dest}
        </p>
      </header>

      <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-4 sm:p-5">
        <div className="text-xs uppercase tracking-wide text-neutral-500">Current status</div>
        <div className="mt-1 text-2xl font-semibold text-amber-300">{statusLabel}</div>

        <div className="mt-2 text-sm text-neutral-400">
          {eta ? (
            <>ETA: <span className="text-neutral-200">{formatEta(eta)}</span></>
          ) : (
            <>ETA: <span className="text-neutral-500">Not provided yet</span></>
          )}
        </div>

        <div className="mt-6">
          <div className="relative h-2 rounded-full bg-neutral-800">
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-amber-500 transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
            />
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {STEPS.map((step) => {
              const reached = progress >= step.pct;
              return (
                <div key={step.label} className="text-center">
                  <div
                    className={`mx-auto h-2 w-2 rounded-full ${
                      reached ? 'bg-amber-500' : 'bg-neutral-700'
                    }`}
                  />
                  <div
                    className={`mt-1 text-[10px] leading-tight sm:text-[11px] ${
                      reached ? 'text-amber-300' : 'text-neutral-500'
                    }`}
                  >
                    {step.label}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="mt-4 rounded-xl border border-neutral-800 bg-neutral-900 p-4 sm:p-5">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-400">
          Timeline
        </h2>

        {events.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-500">No public updates have been posted yet.</p>
        ) : (
          <div className="mt-4 space-y-5">
            {events.map((ev, index) => (
              <div key={`${ev.event_type}-${ev.created_at}-${index}`} className="relative pl-5">
                <span className="absolute left-0 top-1.5 h-2.5 w-2.5 rounded-full border border-neutral-950 bg-amber-500" />
                {index < events.length - 1 && (
                  <span className="absolute left-[4px] top-4 h-[calc(100%+4px)] w-px bg-neutral-800" />
                )}
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="font-medium text-neutral-100">
                    {ev.label || LABELS[ev.event_type] || ev.event_type}
                  </span>
                  <span className="text-xs text-neutral-500">
                    {relativeTime(ev.created_at)}
                  </span>
                </div>
                {ev.location_text && (
                  <div className="mt-0.5 text-sm text-neutral-400">{ev.location_text}</div>
                )}
                {ev.note && <div className="mt-1 text-sm text-neutral-300">{ev.note}</div>}
              </div>
            ))}
          </div>
        )}
      </section>

      <footer className="mt-5 flex flex-col gap-1 px-1 text-xs text-neutral-500 sm:flex-row sm:items-center sm:justify-between">
        <span>Link expires {formatEta(expiresAt)}</span>
        <span>Last updated {secondsSinceUpdate}s ago</span>
      </footer>
    </Shell>
  );
}