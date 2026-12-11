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

