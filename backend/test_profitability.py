import sqlite3

import pytest
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

import db as db_module
from profitability import calculate, make_router, min_rate


PER_MILE_PROFILE = {
    "id": 1,
    "name": "Test",
    "fixed_cost_per_day": 180.0,
    "variable_cost_per_mile": 0.35,
    "fuel_price_per_gallon": 3.80,
    "mpg": 6.5,
    "driver_pay_type": "per_mile",
    "driver_pay_value": 0.60,
    "dispatch_fee_percent": 5.0,
    "is_default": 1,
}


@pytest.fixture
def app_client(monkeypatch, tmp_path):
    db_file = tmp_path / "test.db"

    def connect():
        con = sqlite3.connect(str(db_file))
        con.row_factory = sqlite3.Row
        return con

    monkeypatch.setattr(db_module, "connect", connect)

    recorded = []

    def audit(con, username, action, obj, ip=""):
        recorded.append((username, action, obj))

    monkeypatch.setattr(db_module, "audit", audit)

    con = connect()
    con.execute(
        """
        CREATE TABLE loads (
            id TEXT PRIMARY KEY,
            broker TEXT,
            origin TEXT,
            dest TEXT,
            dest_state TEXT,
            miles INTEGER,
            rate REAL,
            deadhead INTEGER DEFAULT 0,
            days INTEGER DEFAULT 1,
            status TEXT,
            truck_unit TEXT,
            commodity TEXT,
            weight REAL
        )
        """
    )
    con.executemany(
        "INSERT INTO loads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            ("L1", "B1", "NYC", "BOS", "MA", 200, 800.0, 20, 1, "available", "T1", "General", 10000.0),
            ("L2", "B2", "LA", "SF", "CA", 400, 1200.0, 30, 1, "available", "T2", "General", 15000.0),
            ("L3", "B3", "CHI", "DET", "MI", 0, 500.0, 10, 1, "available", "T3", "General", 8000.0),
            ("L4", "B4", "DAL", "HOU", "TX", 250, 400.0, 0, 1, "available", "T4", "General", 12000.0),
            ("L5", "B5", "MIA", "ORL", "FL", 240, 900.0, 10, 2, "booked", "T5", "General", 9000.0),
        ],
    )
    con.commit()
    con.close()

    def current_user(x_test_user: str = Header(default="alice")):
        role = "admin" if x_test_user == "admin" else "dispatcher"
        return {"id": 1, "username": x_test_user, "role": role}

    def admin_only(user=Depends(current_user)):
        if user["role"] != "admin":
            raise HTTPException(status_code=403, detail="Admin only")
        return user

    app = FastAPI()
    app.include_router(make_router(current_user, admin_only))
    return TestClient(app), recorded


# ---------------------------------------------------------------------------
# Pure-function tests
# ---------------------------------------------------------------------------

def test_calculate_per_mile_exact():
    load = {"rate": 1000.0, "miles": 500, "deadhead": 50, "days": 1}
    bd = calculate(load, PER_MILE_PROFILE)

    # total_miles = 550
    # fuel = 550 / 6.5 * 3.80 = 321.538461...
    # variable = 550 * 0.35 = 192.5
    # driver_pay = 550 * 0.60 = 330
    # fixed = 180 * 1 = 180
    # dispatch_fee = 1000 * 5 / 100 = 50
    # total_cost = 321.538461 + 192.5 + 330 + 180 + 50 = 1074.038461
    # net = 1000 - 1074.038461 = -74.038461
    # margin_pct = -7.4038461
    assert bd["fuel"] == pytest.approx(321.54, abs=0.01)
    assert bd["variable"] == pytest.approx(192.50, abs=0.01)
    assert bd["driver_pay"] == pytest.approx(330.00, abs=0.01)
    assert bd["fixed"] == pytest.approx(180.00, abs=0.01)
    assert bd["dispatch_fee"] == pytest.approx(50.00, abs=0.01)
    assert bd["total_cost"] == pytest.approx(1074.04, abs=0.02)
    assert bd["net"] == pytest.approx(-74.04, abs=0.02)
    assert bd["margin_pct"] == pytest.approx(-7.40, abs=0.02)
    assert bd["rpm"] == pytest.approx(2.00, abs=0.01)
    assert bd["true_rpm"] == pytest.approx(1000.0 / 550.0, abs=0.01)
    assert bd["flag"] == "red"


def test_calculate_percent_pay():
    prof = {**PER_MILE_PROFILE, "driver_pay_type": "percent", "driver_pay_value": 25.0}
    bd = calculate({"rate": 1000.0, "miles": 100, "deadhead": 0, "days": 1}, prof)
    assert bd["driver_pay"] == pytest.approx(250.0, abs=0.01)


def test_calculate_flat_pay():
    prof = {**PER_MILE_PROFILE, "driver_pay_type": "flat", "driver_pay_value": 500.0}
    bd = calculate({"rate": 1000.0, "miles": 100, "deadhead": 0, "days": 1}, prof)
    assert bd["driver_pay"] == pytest.approx(500.0, abs=0.01)


def test_calculate_zero_miles_safe():
    bd = calculate({"rate": 1000.0, "miles": 0, "deadhead": 0, "days": 1}, PER_MILE_PROFILE)
    assert bd["rpm"] == 0.0
    assert bd["true_rpm"] == 0.0
    assert bd["cost_per_mile"] == 0.0
    assert bd["flag"] == "red"


def test_flag_thresholds():
    base = {
        **PER_MILE_PROFILE,
        "fixed_cost_per_day": 0,
        "variable_cost_per_mile": 0,
        "fuel_price_per_gallon": 0,
        "driver_pay_value": 0,
        "dispatch_fee_percent": 0,
    }
    # margin exactly 15% -> green
    prof = {**base, "variable_cost_per_mile": 8.5}
    bd = calculate({"rate": 1000.0, "miles": 100, "deadhead": 0, "days": 1}, prof)
    assert bd["margin_pct"] == pytest.approx(15.0, abs=0.01)
    assert bd["flag"] == "green"

    # margin exactly 5% -> amber
    prof = {**base, "variable_cost_per_mile": 9.5}
    bd = calculate({"rate": 1000.0, "miles": 100, "deadhead": 0, "days": 1}, prof)
    assert bd["margin_pct"] == pytest.approx(5.0, abs=0.01)
    assert bd["flag"] == "amber"

    # margin under 5% -> red
    prof = {**base, "variable_cost_per_mile": 9.6}
    bd = calculate({"rate": 1000.0, "miles": 100, "deadhead": 0, "days": 1}, prof)
    assert bd["flag"] == "red"


def test_min_rate_reaches_target():
    target = 15.0
    mr = min_rate(500, 50, 1, PER_MILE_PROFILE, target)
    bd = calculate({"rate": mr, "miles": 500, "deadhead": 50, "days": 1}, PER_MILE_PROFILE)
    assert abs(bd["margin_pct"] - target) <= 0.5


def test_min_rate_impossible_raises_422():
    prof = {
        **PER_MILE_PROFILE,
        "driver_pay_type": "percent",
        "driver_pay_value": 60.0,
        "dispatch_fee_percent": 60.0,
    }
    with pytest.raises(HTTPException) as exc:
        min_rate(500, 0, 1, prof, 15)
    assert exc.value.status_code == 422


# ---------------------------------------------------------------------------
# HTTP tests
# ---------------------------------------------------------------------------

def test_default_profile_auto_created(app_client):
    client, _ = app_client
    r = client.get("/api/profitability/profiles")
    assert r.status_code == 200
    profiles = r.json()
    assert len(profiles) == 1
    assert profiles[0]["name"] == "Default Van"
    assert profiles[0]["is_default"] == 1


def test_non_admin_cannot_create_profile(app_client):
    client, _ = app_client
    body = {
        "name": "Nope",
        "fixed_cost_per_day": 100,
        "variable_cost_per_mile": 0.3,
        "fuel_price_per_gallon": 4,
        "mpg": 6,
        "driver_pay_type": "per_mile",
        "driver_pay_value": 0.5,
    }
    r = client.post("/api/profitability/profiles", json=body, headers={"X-Test-User": "alice"})
    assert r.status_code == 403


def test_duplicate_name_returns_409(app_client):
    client, _ = app_client
    body = {
        "name": "Default Van",
        "fixed_cost_per_day": 100,
        "variable_cost_per_mile": 0.3,
        "fuel_price_per_gallon": 4,
        "mpg": 6,
        "driver_pay_type": "per_mile",
        "driver_pay_value": 0.5,
    }
    r = client.post("/api/profitability/profiles", json=body, headers={"X-Test-User": "admin"})
    assert r.status_code == 409


def test_cannot_delete_default(app_client):
    client, _ = app_client
    profiles = client.get("/api/profitability/profiles").json()
    pid = profiles[0]["id"]
    r = client.delete(f"/api/profitability/profiles/{pid}", headers={"X-Test-User": "admin"})
    assert r.status_code == 400


def test_set_new_default_clears_old(app_client):
    client, _ = app_client
    body = {
        "name": "Van 2",
        "fixed_cost_per_day": 150,
        "variable_cost_per_mile": 0.4,
        "fuel_price_per_gallon": 4,
        "mpg": 7,
        "driver_pay_type": "per_mile",
        "driver_pay_value": 0.55,
    }
    r = client.post("/api/profitability/profiles", json=body, headers={"X-Test-User": "admin"})
    assert r.status_code == 201
    new_id = r.json()["id"]
    r = client.patch(
        f"/api/profitability/profiles/{new_id}",
        json={"is_default": True},
        headers={"X-Test-User": "admin"},
    )
    assert r.status_code == 200
    profiles = client.get("/api/profitability/profiles").json()
    defaults = [p for p in profiles if p["is_default"] == 1]
    assert len(defaults) == 1
    assert defaults[0]["id"] == new_id


def test_loads_sorted_and_skips_zero_miles(app_client):
    client, _ = app_client
    r = client.get("/api/profitability/loads")
    assert r.status_code == 200
    data = r.json()
    ids = [d["id"] for d in data]
    assert "L3" not in ids
    assert "L5" not in ids
    nets = [d["breakdown"]["net_per_day"] for d in data]
    assert nets == sorted(nets, reverse=True)


def test_compare_ranks(app_client):
    client, _ = app_client
    r = client.post("/api/profitability/compare", json={"load_ids": ["L1", "L2", "L4"]})
    assert r.status_code == 200
    data = r.json()
    assert [d["rank"] for d in data] == [1, 2, 3]
    nets = [d["breakdown"]["net_per_day"] for d in data]
    assert nets == sorted(nets, reverse=True)


def test_calculate_with_load_id_stores_snapshot(app_client):
    client, _ = app_client
    r = client.post("/api/profitability/calculate", json={"load_id": "L1"})
    assert r.status_code == 200
    con = db_module.connect()
    try:
        rows = con.execute("SELECT * FROM load_profitability WHERE load_id = 'L1'").fetchall()
    finally:
        con.close()
    assert len(rows) == 1
    assert rows[0]["net"] is not None
    assert rows[0]["margin_pct"] is not None


def test_audit_recorded(app_client):
    client, recorded = app_client
    body = {
        "name": "Audited",
        "fixed_cost_per_day": 100,
        "variable_cost_per_mile": 0.3,
        "fuel_price_per_gallon": 4,
        "mpg": 6,
        "driver_pay_type": "per_mile",
        "driver_pay_value": 0.5,
    }
    r = client.post("/api/profitability/profiles", json=body, headers={"X-Test-User": "admin"})
    assert r.status_code == 201
    assert any(action == "profit_profile_create" for (_, action, _) in recorded)

