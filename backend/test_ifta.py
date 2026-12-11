import sqlite3
from types import SimpleNamespace

import pytest
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

import db
from ifta import (
    build_report,
    estimate_split,
    make_router,
    parse_state,
    quarter_of,
    quarter_range,
)


@pytest.fixture
def app_client(tmp_path, monkeypatch):
    db_path = str(tmp_path / "ifta_test.db")

    def fake_connect():
        con = sqlite3.connect(db_path)
        con.row_factory = sqlite3.Row
        return con

    monkeypatch.setattr(db, "connect", fake_connect)

    audits = []

    def fake_audit(con, username, action, obj, ip=""):
        audits.append({"username": username, "action": action, "obj": obj})

    monkeypatch.setattr(db, "audit", fake_audit)

    con = fake_connect()
    con.executescript(
        """
        CREATE TABLE trucks(unit TEXT PRIMARY KEY, make TEXT, model TEXT);
        CREATE TABLE loads(
            id TEXT PRIMARY KEY,
            origin TEXT,
            dest TEXT,
            dest_state TEXT,
            miles INTEGER,
            status TEXT,
            truck_unit TEXT,
            booked_at TEXT
        );
        """
    )
    con.execute("INSERT INTO trucks(unit) VALUES('T1')")
    con.execute(
        "INSERT INTO loads(id, origin, dest, miles, status, truck_unit, booked_at) "
        "VALUES(?,?,?,?,?,?,?)",
        ("L1", "Macon GA", "Orlando, FL", 400, "delivered", "T1", "2026-11-01T10:00:00"),
    )
    con.execute(
        "INSERT INTO loads(id, origin, dest, miles, status, truck_unit, booked_at) "
        "VALUES(?,?,?,?,?,?,?)",
        ("L2", "Dallas TX", "Houston TX", 240, "delivered", "T1", "2026-10-15T08:00:00"),
    )
    con.execute(
        "INSERT INTO loads(id, origin, dest, miles, status, truck_unit, booked_at) "
        "VALUES(?,?,?,?,?,?,?)",
        ("L3", "Atlanta GA", "Somewhere", 100, "delivered", "T1", "2026-10-20T12:00:00"),
    )
    con.commit()
    con.close()

    app = FastAPI()

    def current_user(x_test_user: str = Header(None)):
        if x_test_user == "admin":
            return {"id": 1, "username": "admin", "role": "admin"}
        return {"id": 2, "username": x_test_user or "alice", "role": "dispatcher"}

    def admin_only(user=Depends(current_user)):
        if user.get("role") != "admin":
            raise HTTPException(403, "Admin only")
        return user

    app.include_router(make_router(current_user, admin_only))
    client = TestClient(app)
    return SimpleNamespace(client=client, audits=audits, db_path=db_path)


# ----------------------------------------------------------------- pure
def test_parse_state_variants():
    assert parse_state("Macon GA") == "GA"
    assert parse_state("Macon, GA") == "GA"
    assert parse_state("Macon,GA") == "GA"
    assert parse_state("Dallas TX") == "TX"
    assert parse_state("Toronto ON") == "ON"
    assert parse_state("Somewhere") is None
    assert parse_state("") is None
    assert parse_state(None) is None
    assert parse_state("Anchorage AK") is None
    assert parse_state("Honolulu HI") is None
    assert parse_state("Washington DC") is None


def test_estimate_split_same_diff_unknown_and_exact_sum():
    assert estimate_split("GA", "GA", 100) == [("GA", 100.0)]
    sp = estimate_split("GA", "FL", 400)
    assert sp == [("GA", 200.0), ("FL", 200.0)]
    assert sum(m for _, m in sp) == 400
    odd = estimate_split("GA", "FL", 101)
    assert len(odd) == 2
    assert abs(sum(m for _, m in odd) - 101) < 1e-9
    assert odd[0][0] == "GA" and odd[1][0] == "FL"
    assert estimate_split("GA", "XX", 100) == []
    assert estimate_split("XX", "GA", 100) == []
    assert estimate_split("GA", "FL", 0) == [("GA", 0.0), ("FL", 0.0)]


def test_quarter_validation():
    assert quarter_of("2026-10-15") == "2026-Q4"
    assert quarter_of("2026-01-01") == "2026-Q1"
    assert quarter_of("2026-03-31") == "2026-Q1"
    assert quarter_of("2026-04-01") == "2026-Q2"
    assert quarter_range("2026-Q4") == ("2026-10-01", "2026-12-31")
    assert quarter_range("2026-Q1") == ("2026-01-01", "2026-03-31")
    assert quarter_range("2026-Q2") == ("2026-04-01", "2026-06-30")


# ----------------------------------------------------------------- endpoints
def test_from_loads_import_and_skip_existing(app_client):
    c = app_client.client
    r = c.post("/api/ifta/miles/from-loads", json={"quarter": "2026-Q4"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["imported_loads"] == 2
    assert body["rows_created"] == 3
    assert body["skipped_unknown_state"] == 1
    assert body["skipped_existing"] == 0

    rows = c.get("/api/ifta/miles", params={"quarter": "2026-Q4"}).json()
    assert len(rows) == 3
    by = {row["jurisdiction"]: row for row in rows}
    assert set(by.keys()) == {"GA", "FL", "TX"}
    assert by["GA"]["miles"] == 200
    assert by["FL"]["miles"] == 200
    assert by["TX"]["miles"] == 240
    assert all(row["estimated"] == 1 for row in rows)
    assert all(row["source"] == "load_estimate" for row in rows)

    r2 = c.post("/api/ifta/miles/from-loads", json={"quarter": "2026-Q4"}).json()
    assert r2["imported_loads"] == 0
    assert r2["skipped_existing"] == 2
    assert r2["rows_created"] == 0
    assert len(c.get("/api/ifta/miles", params={"quarter": "2026-Q4"}).json()) == 3


def test_manual_edit_clears_estimated(app_client):
    c = app_client.client
    c.post("/api/ifta/miles/from-loads", json={"quarter": "2026-Q4"})
    rows = c.get("/api/ifta/miles", params={"quarter": "2026-Q4"}).json()
    ga = [r for r in rows if r["jurisdiction"] == "GA"][0]
    assert ga["estimated"] == 1
    r = c.patch(f"/api/ifta/miles/{ga['id']}", json={"miles": 150})
    assert r.status_code == 200
    upd = r.json()
    assert upd["estimated"] == 0
    assert upd["source"] == "manual"
    assert upd["miles"] == 150


def test_fuel_validation_and_quarter_derivation(app_client):
    c = app_client.client
    bad_state = c.post("/api/ifta/fuel", json={
        "truck_unit": "T1", "jurisdiction": "ZZ",
        "purchased_on": "2026-11-15", "gallons": 50,
    })
    assert bad_state.status_code == 422
    zero_gal = c.post("/api/ifta/fuel", json={
        "truck_unit": "T1", "jurisdiction": "GA",
        "purchased_on": "2026-11-15", "gallons": 0,
    })
    assert zero_gal.status_code == 422
    good = c.post("/api/ifta/fuel", json={
        "truck_unit": "T1", "jurisdiction": "GA",
        "purchased_on": "2026-11-15", "gallons": 50.5, "amount": 150, "vendor": "Pilot",
    })
    assert good.status_code == 201
    body = good.json()
    assert body["quarter"] == "2026-Q4"
    assert body["gallons"] == 50.5


def test_csv_import_success_and_all_or_nothing(app_client):
    c = app_client.client
    good_csv = (
        "date,truck,state,gallons,amount,vendor\n"
        "2026-10-05,T1,GA,100,300,Pilot\n"
        "2026-10-06,T1,FL,120,360,Love's\n"
    )
    r = c.post("/api/ifta/fuel/import", files={"file": ("f.csv", good_csv, "text/csv")})
    assert r.status_code == 200
    body = r.json()
    assert body["imported"] == 2
    assert body["errors"] == []

    bad_csv = (
        "date,truck,state,gallons,amount,vendor\n"
        "2026-10-07,T1,GA,100,300,Pilot\n"
        "2026-10-08,T1,ZZ,100,300,Pilot\n"
    )
    r2 = c.post("/api/ifta/fuel/import", files={"file": ("f.csv", bad_csv, "text/csv")})
    assert r2.status_code == 200
    body2 = r2.json()
    assert body2["imported"] == 0
    assert len(body2["errors"]) == 1
    assert body2["errors"][0]["line"] == 3

    rows = c.get("/api/ifta/fuel", params={"quarter": "2026-Q4"}).json()
    assert len(rows) == 2


def test_non_admin_cannot_put_rates(app_client):
    c = app_client.client
    r = c.put(
        "/api/ifta/rates/2026-Q4",
        json={"rates": {"GA": 0.30}},
        headers={"X-Test-User": "alice"},
    )
    assert r.status_code == 403

    ok = c.put(
        "/api/ifta/rates/2026-Q4",
        json={"rates": {"GA": 0.30}},
        headers={"X-Test-User": "admin"},
    )
    assert ok.status_code == 200

    bad = c.put(
        "/api/ifta/rates/2026-Q4",
        json={"rates": {"ZZ": 0.30}},
        headers={"X-Test-User": "admin"},
    )
    assert bad.status_code == 422


def test_report_math_with_credit_and_missing_rates(app_client):
    c = app_client.client
    q = "2025-Q1"

    # Miles: GA 1000, FL 1000 (total 2000)
    c.post("/api/ifta/miles", json={
        "quarter": q, "truck_unit": "T1", "jurisdiction": "GA", "miles": 1000,
    })
    c.post("/api/ifta/miles", json={
        "quarter": q, "truck_unit": "T1", "jurisdiction": "FL", "miles": 1000,
    })

    # Mark the GA row as estimated (simulating load-estimate provenance).
    con = sqlite3.connect(app_client.db_path)
    con.execute(
        "UPDATE ifta_miles SET estimated = 1 WHERE quarter = ? AND jurisdiction = 'GA'",
        (q,),
    )
    con.commit()
    con.close()

    # Fuel: 100 gal in GA
    c.post("/api/ifta/fuel", json={
        "truck_unit": "T1", "jurisdiction": "GA",
        "purchased_on": "2025-02-10", "gallons": 100, "amount": 300,
    })

    # Rate only for GA
    c.put("/api/ifta/rates/2025-Q1", json={"rates": {"GA": 0.30}},
          headers={"X-Test-User": "admin"})

    r = c.get("/api/ifta/report", params={"quarter": q})
    assert r.status_code == 200
    rep = r.json()

    # Hand computation:
    #   fleet_miles   = 1000 + 1000 = 2000
    #   fleet_gallons = 100
    #   fleet_mpg     = 2000 / 100 = 20.0
    #   GA: miles 1000, paid 100, taxable = 1000/20 = 50, net = 50 - 100 = -50,
    #       rate 0.30, tax = -50 * 0.30 = -15.00  (credit)
    #   FL: miles 1000, paid 0,   taxable = 1000/20 = 50, net = 50,
    #       rate missing -> tax None
    #   total_tax = -15.00
    #   missing_rates = ['FL']
    #   estimated_share = 1000 / 2000 = 0.5
    assert rep["fleet_miles"] == 2000
    assert rep["fleet_gallons"] == 100
    assert rep["fleet_mpg"] == 20.0
    ga = [line for line in rep["lines"] if line["jurisdiction"] == "GA"][0]
    fl = [line for line in rep["lines"] if line["jurisdiction"] == "FL"][0]
    assert ga["miles"] == 1000
    assert ga["paid_gallons"] == 100
    assert ga["taxable_gallons"] == 50
    assert ga["net_gallons"] == -50
    assert ga["rate"] == 0.30
    assert ga["tax"] == -15.0
    assert ga["estimated_miles"] == 1000
    assert fl["miles"] == 1000
    assert fl["paid_gallons"] == 0
    assert fl["taxable_gallons"] == 50
    assert fl["net_gallons"] == 50
    assert fl["rate"] is None
    assert fl["tax"] is None
    assert rep["total_tax"] == -15.0
    assert rep["missing_rates"] == ["FL"]
    assert rep["estimated_share"] == 0.5


def test_report_csv_has_header_totals_and_disclaimer(app_client):
    c = app_client.client
    q = "2025-Q2"
    c.post("/api/ifta/miles", json={
        "quarter": q, "truck_unit": "T1", "jurisdiction": "GA", "miles": 100,
    })
    r = c.get("/api/ifta/report.csv", params={"quarter": q})
    assert r.status_code == 200
    cd = r.headers.get("content-disposition", "")
    assert "attachment" in cd
    assert "ifta-report-2025-Q2.csv" in cd
    lines = r.text.splitlines()
    assert lines[0].startswith("Jurisdiction,")
    assert any("Working estimate. Verify miles and current tax rates before filing." in ln
               for ln in lines)
    assert any(ln.startswith("TOTAL,") for ln in lines)


def test_audit_recorded_for_writes(app_client):
    c = app_client.client
    c.post("/api/ifta/miles/from-loads", json={"quarter": "2026-Q4"})
    c.post("/api/ifta/miles", json={
        "quarter": "2026-Q4", "truck_unit": "T1", "jurisdiction": "GA", "miles": 100,
    })
    actions = [a["action"] for a in app_client.audits]
    assert any(a.startswith("ifta.miles") for a in actions)
    # writes are associated with the acting user
    assert all(a["username"] == "alice" for a in app_client.audits)
