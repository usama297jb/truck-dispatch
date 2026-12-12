import sqlite3
from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

import db
from settlements import load_pay, make_router, monday_of

WEEK = monday_of(date(2026, 12, 7)).isoformat()          # 2026-12-07 (Monday)


@pytest.fixture
def ctx(tmp_path, monkeypatch):
    dbfile = tmp_path / "t.db"

    def connect():
        con = sqlite3.connect(str(dbfile))
        con.row_factory = sqlite3.Row
        return con

    monkeypatch.setattr(db, "connect", connect)
    monkeypatch.setattr(db, "audit", lambda *a, **k: None)
    con = connect()
    con.executescript(f"""
        CREATE TABLE trucks(unit TEXT PRIMARY KEY, driver TEXT);
        CREATE TABLE loads(id TEXT PRIMARY KEY, broker TEXT, origin TEXT, dest TEXT, miles INTEGER,
                           rate REAL, deadhead INTEGER, status TEXT, truck_unit TEXT, booked_at TEXT);
        CREATE TABLE tracking_events(id INTEGER PRIMARY KEY, load_id TEXT, event_type TEXT, created_at TEXT);
        INSERT INTO trucks VALUES('101','Marcus Webb'),('102','Ray Delgado');
        INSERT INTO loads VALUES
          ('A','B','Dallas TX','Atlanta GA',800,2000,50,'delivered','101','2026-12-01 08:00:00'),
          ('B','B','Atlanta GA','Miami FL',600,1500,0,'delivered','101','2026-12-08 08:00:00'),
          ('C','B','Houston TX','Austin TX',160,600,10,'delivered','102','2026-12-09 08:00:00'),
          ('D','B','X','Y',100,400,0,'booked','101','2026-12-09 08:00:00'),
          ('E','B','X','Y',100,400,0,'delivered','101','2026-12-20 08:00:00');
        -- A was booked last week but delivered this week (tracking event wins)
        INSERT INTO tracking_events(load_id, event_type, created_at) VALUES('A','delivered','2026-12-07 15:00:00');
    """)
    con.commit(); con.close()

    app = FastAPI()

    def user(x_user: str | None = Header(default=None), x_role: str = Header(default="admin")):
        if not x_user:
            raise HTTPException(401)
        return {"username": x_user, "role": x_role}

    def admin(u=Depends(user)):
        if u["role"] != "admin":
            raise HTTPException(403)
        return u

    app.include_router(make_router(user, admin))
    return SimpleNamespace(c=TestClient(app), connect=connect)


H = {"X-User": "alice"}
DISP = {"X-User": "dan", "X-Role": "dispatcher"}


def set_profile(ctx, unit="101", **kw):
    body = {"pay_type": "per_mile", "pay_rate": 0.6, "pay_deadhead": True,
            "weekly_deductions": [{"description": "Insurance", "amount": 45}]}
    body.update(kw)
    return ctx.c.put(f"/api/settlements/profiles/{unit}", json=body, headers=H)


def test_load_pay_modes():
    assert load_pay({"pay_type": "per_mile", "pay_rate": 0.5, "pay_deadhead": False}, 100, 20, 900) == 50
    assert load_pay({"pay_type": "per_mile", "pay_rate": 0.5, "pay_deadhead": True}, 100, 20, 900) == 60
    assert load_pay({"pay_type": "percent", "pay_rate": 25, "pay_deadhead": False}, 100, 20, 900) == 225
    assert load_pay({"pay_type": "per_load", "pay_rate": 300, "pay_deadhead": False}, 100, 20, 900) == 300


def test_profile_requires_admin_and_known_truck(ctx):
    assert ctx.c.put("/api/settlements/profiles/101", json={"pay_type": "per_load", "pay_rate": 1},
                     headers=DISP).status_code == 403
    assert set_profile(ctx, unit="999").status_code == 404
    r = set_profile(ctx)
    assert r.status_code == 200
    assert r.json()["driver"] == "Marcus Webb"
    assert r.json()["pay_basis"] == "$0.60/mi incl. deadhead"
    assert ctx.c.put("/api/settlements/profiles/101", json={"pay_type": "percent", "pay_rate": 150},
                     headers=H).status_code == 422


def test_generate_builds_draft_with_loads_and_deductions(ctx):
    set_profile(ctx)
    r = ctx.c.post("/api/settlements/generate", json={"week_start": "2026-12-09"}, headers=H)
    assert r.status_code == 200
    data = r.json()
    assert data["week_start"] == WEEK
    assert len(data["created"]) == 1
    assert {"unit": "102", "reason": "no pay profile"} in data["skipped"]

    s = ctx.c.get(f"/api/settlements/{data['created'][0]}", headers=H).json()
    loads = sorted(l["load_id"] for l in s["lines"] if l["kind"] == "load")
    assert loads == ["A", "B"]          # D not delivered, E next week
    assert s["gross"] == pytest.approx((850 + 600) * 0.6)
    assert s["deductions"] == 45
    assert s["net"] == pytest.approx(870 - 45)
    assert s["status"] == "draft"


def test_manual_lines_survive_regenerate_and_lock_after_approve(ctx):
    set_profile(ctx)
    sid = ctx.c.post("/api/settlements/generate", json={"week_start": WEEK}, headers=H).json()["created"][0]
    r = ctx.c.post(f"/api/settlements/{sid}/lines", headers=H,
                   json={"kind": "advance", "description": "Fuel advance", "amount": 200})
    assert r.status_code == 201 and r.json()["net"] == pytest.approx(870 - 45 - 200)
    ctx.c.post(f"/api/settlements/{sid}/lines", headers=H,
               json={"kind": "reimbursement", "description": "Lumper", "amount": 75})

    again = ctx.c.post("/api/settlements/generate", json={"week_start": WEEK}, headers=H).json()
    assert again["updated"] == [sid]
    s = ctx.c.get(f"/api/settlements/{sid}", headers=H).json()
    assert s["net"] == pytest.approx(870 - 45 - 200 + 75)
    assert sum(1 for l in s["lines"] if l["kind"] == "deduction") == 1   # not duplicated

    assert ctx.c.post(f"/api/settlements/{sid}/approve", headers=DISP).status_code == 403
    assert ctx.c.post(f"/api/settlements/{sid}/pay", headers=H).status_code == 409   # not approved yet
    assert ctx.c.post(f"/api/settlements/{sid}/approve", headers=H).json()["status"] == "approved"
    assert ctx.c.post(f"/api/settlements/{sid}/lines", headers=H,
                      json={"kind": "deduction", "description": "x", "amount": 1}).status_code == 409
    skipped = ctx.c.post("/api/settlements/generate", json={"week_start": WEEK}, headers=H).json()["skipped"]
    assert {"unit": "101", "reason": "already approved"} in skipped
    paid = ctx.c.post(f"/api/settlements/{sid}/pay", json={"reference": "ACH 123"}, headers=H).json()
    assert paid["status"] == "paid" and paid["paid_ref"] == "ACH 123"
    assert ctx.c.post(f"/api/settlements/{sid}/reopen", headers=H).status_code == 409


def test_load_never_paid_twice_and_unsettled_list(ctx):
    set_profile(ctx)
    before = ctx.c.get(f"/api/settlements/unsettled?week_start={WEEK}", headers=H).json()
    assert sorted(l["id"] for l in before) == ["A", "B", "C"]
    ctx.c.post("/api/settlements/generate", json={"week_start": WEEK}, headers=H)
    left = [l["id"] for l in ctx.c.get(f"/api/settlements/unsettled?week_start={WEEK}", headers=H).json()]
    assert left == ["C"]                 # truck 102 has no profile
    # move load B to truck 102's settlement attempt: it must not be paid again
    con = ctx.connect()
    con.execute("UPDATE loads SET truck_unit='102' WHERE id='B'"); con.commit(); con.close()
    set_profile(ctx, unit="102", pay_type="per_load", pay_rate=250, weekly_deductions=[])
    out = ctx.c.post("/api/settlements/generate", json={"week_start": WEEK, "units": ["102"]}, headers=H).json()
    s = ctx.c.get(f"/api/settlements/{out['created'][0]}", headers=H).json()
    assert [l["load_id"] for l in s["lines"]] == ["C"]


def test_list_summary_delete_and_csv(ctx):
    set_profile(ctx)
    sid = ctx.c.post("/api/settlements/generate", json={"week_start": WEEK}, headers=H).json()["created"][0]
    lst = ctx.c.get("/api/settlements?status=draft", headers=H).json()
    assert len(lst["settlements"]) == 1 and lst["summary"]["draft"] == pytest.approx(825)
    csv_r = ctx.c.get(f"/api/settlements/{sid}/statement.csv", headers=H)
    assert csv_r.status_code == 200 and "text/csv" in csv_r.headers["content-type"]
    assert "Marcus Webb" in csv_r.text and "825.00" in csv_r.text
    assert ctx.c.delete(f"/api/settlements/{sid}", headers=H).json() == {"ok": True}
    assert ctx.c.get(f"/api/settlements/{sid}", headers=H).status_code == 404


def test_requires_login_and_valid_week(ctx):
    assert ctx.c.get("/api/settlements").status_code == 401
    assert ctx.c.post("/api/settlements/generate", json={"week_start": "nope"}, headers=H).status_code == 422
