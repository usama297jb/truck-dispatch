import sqlite3
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

import db
from fleet import make_router, schedule_status

TODAY = date.today()


def d(days):
    return (TODAY + timedelta(days=days)).isoformat()


@pytest.fixture
def ctx(tmp_path, monkeypatch):
    dbfile = tmp_path / "t.db"

    def connect():
        con = sqlite3.connect(str(dbfile))
        con.row_factory = sqlite3.Row
        return con

    monkeypatch.setattr(db, "connect", connect)
    monkeypatch.setattr(db, "audit", lambda *a, **k: None)
    long_ago = (datetime.now(timezone.utc) - timedelta(hours=6)).strftime("%Y-%m-%d %H:%M:%S")
    con = connect()
    con.executescript(f"""
        CREATE TABLE trucks(unit TEXT PRIMARY KEY, driver TEXT, status TEXT, city TEXT, state TEXT,
                            empty_date TEXT, equipment TEXT);
        INSERT INTO trucks VALUES('101','Marcus Webb','loaded','Dallas','TX',NULL,'Van'),
                                 ('102','Ray Delgado','empty','Houston','TX','{d(-5)}','Van');
        CREATE TABLE invoices(id TEXT PRIMARY KEY, broker TEXT, amount REAL, issued_at TEXT,
                              bucket TEXT, paid_at TEXT);
        INSERT INTO invoices VALUES('INV-1','Slow Pay LLC',1200,'2026-09-01','61+',NULL),
                                   ('INV-2','Good Pay',900,'2026-09-01','61+','2026-10-01');
        CREATE TABLE detention(id INTEGER PRIMARY KEY, truck_unit TEXT, site TEXT, started_at TEXT, status TEXT);
        INSERT INTO detention VALUES(1,'101','Walmart DC','{long_ago}','running');
        CREATE TABLE documents(id INTEGER PRIMARY KEY, kind TEXT, filename TEXT, expiry_date TEXT);
        INSERT INTO documents VALUES(1,'coi','coi.pdf','{d(10)}'),(2,'coi','new.pdf','{d(200)}');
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


def test_schedule_status_math():
    s = {"interval_miles": 15000, "interval_days": 90, "last_odometer": 100000, "last_date": d(-30)}
    assert schedule_status(s, 105000, TODAY)["status"] == "ok"
    assert schedule_status(s, 114500, TODAY)["status"] == "due_soon"
    st = schedule_status(s, 116000, TODAY)
    assert st["status"] == "overdue" and st["miles_left"] == -1000
    s2 = {"interval_days": 90, "last_date": d(-80)}
    assert schedule_status(s2, None, TODAY) == {"next_odometer": None, "next_date": d(10),
                                                "miles_left": None, "days_left": 10, "status": "due_soon"}
    assert schedule_status({"interval_miles": 1000}, 5, TODAY)["status"] == "unknown"


def test_odometer_cannot_go_backwards(ctx):
    assert ctx.c.put("/api/fleet/odometer/101", json={"odometer": 120000}, headers=H).status_code == 200
    assert ctx.c.put("/api/fleet/odometer/101", json={"odometer": 110000}, headers=H).status_code == 409
    assert ctx.c.put("/api/fleet/odometer/999", json={"odometer": 1}, headers=H).status_code == 404


def test_schedule_due_and_service_resets_it(ctx):
    ctx.c.put("/api/fleet/odometer/101", json={"odometer": 116000}, headers=H)
    r = ctx.c.post("/api/fleet/schedules", headers=H, json={
        "unit": "101", "service_type": "Oil change", "interval_miles": 15000,
        "last_odometer": 100000, "last_date": d(-40)})
    assert r.status_code == 201
    assert ctx.c.post("/api/fleet/schedules", headers=H,
                      json={"unit": "101", "service_type": "x"}).status_code == 422
    due = ctx.c.get("/api/fleet/due", headers=H).json()
    assert due[0]["status"] == "overdue" and due[0]["miles_left"] == -1000

    rec = ctx.c.post("/api/fleet/records", headers=H, json={
        "unit": "101", "service_type": "oil change", "service_date": d(0),
        "odometer": 116200, "cost": 289.5, "vendor": "Speedco"})
    assert rec.status_code == 201 and rec.json()["schedule_reset"] is True
    due = ctx.c.get("/api/fleet/due", headers=H).json()
    assert due[0]["status"] == "ok" and due[0]["next_odometer"] == 131200
    recs = ctx.c.get("/api/fleet/records?unit=101", headers=H).json()
    assert len(recs["records"]) == 1
    trucks = {t["unit"]: t for t in ctx.c.get("/api/fleet/trucks", headers=H).json()}
    assert trucks["101"]["odometer"] == 116200 and trucks["101"]["maint_overdue"] == 0


def test_credentials_status_and_renew(ctx):
    r = ctx.c.post("/api/fleet/credentials", headers=H, json={
        "subject_type": "driver", "unit": "101", "kind": "medical_card", "expires_on": d(5)})
    assert r.status_code == 201
    cid = r.json()["id"]
    ctx.c.post("/api/fleet/credentials", headers=H, json={
        "subject_type": "truck", "unit": "102", "kind": "registration", "expires_on": d(-1)})
    ctx.c.post("/api/fleet/credentials", headers=H, json={
        "subject_type": "truck", "unit": "102", "kind": "annual_inspection", "expires_on": d(300)})
    assert ctx.c.post("/api/fleet/credentials", headers=H, json={
        "subject_type": "truck", "unit": "102", "kind": "bogus", "expires_on": d(1)}).status_code == 422
    creds = ctx.c.get("/api/fleet/credentials", headers=H).json()
    assert [c["status"] for c in creds] == ["expired", "expiring", "valid"]
    assert creds[1]["holder"] == "Marcus Webb"
    assert ctx.c.post(f"/api/fleet/credentials/{cid}/renew", json={"expires_on": d(700)},
                      headers=H).status_code == 200
    assert ctx.c.get("/api/fleet/credentials", headers=H).json()[-1]["days_left"] == 700


def test_alert_feed_collects_every_module_and_snoozes(ctx):
    ctx.c.post("/api/fleet/credentials", headers=H, json={
        "subject_type": "driver", "unit": "101", "kind": "cdl", "expires_on": d(3)})
    out = ctx.c.get("/api/alerts", headers=H).json()
    cats = {a["category"] for a in out["alerts"]}
    assert {"compliance", "billing", "operations"} <= cats
    titles = " | ".join(a["title"] for a in out["alerts"])
    assert "CDL for Marcus Webb expires in 3 days" in titles
    assert "Invoice INV-1" in titles and "INV-2" not in titles
    assert "Detention running" in titles
    assert "Truck 102 empty 5 days" in titles
    assert "COI expiring: coi.pdf" in titles and "new.pdf" not in titles
    assert out["alerts"][0]["severity"] == "critical"
    assert out["total"] == sum(out["counts"].values())

    key = next(a["key"] for a in out["alerts"] if a["category"] == "billing")
    assert ctx.c.post(f"/api/alerts/{key}/snooze", json={"days": 3}, headers=H).status_code == 200
    after = ctx.c.get("/api/alerts", headers=H).json()
    assert after["total"] == out["total"] - 1
    ctx.c.delete("/api/alerts/snoozes", headers=H)
    assert ctx.c.get("/api/alerts", headers=H).json()["total"] == out["total"]


def test_alerts_require_login(ctx):
    assert ctx.c.get("/api/alerts").status_code == 401
    assert ctx.c.get("/api/fleet/due").status_code == 401
