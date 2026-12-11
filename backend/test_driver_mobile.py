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
