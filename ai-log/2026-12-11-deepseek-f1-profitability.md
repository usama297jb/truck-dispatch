=== FILE: backend/profitability.py ===
import math
import sqlite3
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator

import db


# ---------------------------------------------------------------------------
# Pure functions (unit-testable, no DB)
# ---------------------------------------------------------------------------

def calculate(load: dict, profile: dict) -> dict:
    miles = float(load.get("miles") or 0)
    deadhead = float(load.get("deadhead") or 0)
    rate = float(load.get("rate") or 0)
    days = max(1, int(load.get("days") or 1))
    total_miles = miles + deadhead

    fuel_price = float(profile["fuel_price_per_gallon"])
    mpg = float(profile["mpg"])
    var_cpm = float(profile["variable_cost_per_mile"])
    fixed_cpd = float(profile["fixed_cost_per_day"])
    pay_type = profile["driver_pay_type"]
    pay_value = float(profile["driver_pay_value"])
    dispatch_pct = float(profile.get("dispatch_fee_percent") or 0)

    fuel = (total_miles / mpg * fuel_price) if mpg > 0 else 0.0
    variable = total_miles * var_cpm
    if pay_type == "per_mile":
        driver_pay = total_miles * pay_value
    elif pay_type == "percent":
        driver_pay = rate * pay_value / 100.0
    else:  # flat
        driver_pay = pay_value

    fixed = fixed_cpd * days
    dispatch_fee = rate * dispatch_pct / 100.0

    total_cost = fuel + variable + driver_pay + fixed + dispatch_fee
    net = rate - total_cost
    margin_pct = (net / rate * 100.0) if rate != 0 else 0.0
    rpm = (rate / miles) if miles > 0 else 0.0
    true_rpm = (rate / total_miles) if total_miles > 0 else 0.0
    cost_per_mile = (total_cost / total_miles) if total_miles > 0 else 0.0
    net_per_day = net / days

    if margin_pct >= 15:
        flag = "green"
    elif margin_pct >= 5:
        flag = "amber"
    else:
        flag = "red"

    return {
        "rate": round(rate, 2),
        "miles": round(miles, 2),
        "deadhead": round(deadhead, 2),
        "total_miles": round(total_miles, 2),
        "days": days,
        "fuel": round(fuel, 2),
        "variable": round(variable, 2),
        "driver_pay": round(driver_pay, 2),
        "fixed": round(fixed, 2),
        "dispatch_fee": round(dispatch_fee, 2),
        "total_cost": round(total_cost, 2),
        "net": round(net, 2),
        "margin_pct": round(margin_pct, 2),
        "rpm": round(rpm, 2),
        "true_rpm": round(true_rpm, 2),
        "cost_per_mile": round(cost_per_mile, 2),
        "net_per_day": round(net_per_day, 2),
        "flag": flag,
        "profile_id": profile.get("id"),
        "profile_name": profile.get("name"),
    }


def min_rate(miles, deadhead, days, profile, target_margin_pct) -> float:
    miles = float(miles)
    deadhead = float(deadhead)
    days = max(1, int(days))
    total_miles = miles + deadhead

    fuel_price = float(profile["fuel_price_per_gallon"])
    mpg = float(profile["mpg"])
    var_cpm = float(profile["variable_cost_per_mile"])
    fixed_cpd = float(profile["fixed_cost_per_day"])
    pay_type = profile["driver_pay_type"]
    pay_value = float(profile["driver_pay_value"])
    dispatch_pct = float(profile.get("dispatch_fee_percent") or 0)

    fuel = (total_miles / mpg * fuel_price) if mpg > 0 else 0.0
    variable = total_miles * var_cpm
    fixed = fixed_cpd * days

    if pay_type == "per_mile":
        C = fuel + variable + fixed + total_miles * pay_value
        p = dispatch_pct / 100.0
    elif pay_type == "flat":
        C = fuel + variable + fixed + pay_value
        p = dispatch_pct / 100.0
    else:  # percent
        C = fuel + variable + fixed
        p = (dispatch_pct + pay_value) / 100.0

    denom = 1.0 - p - float(target_margin_pct) / 100.0
    if denom <= 0:
        raise HTTPException(status_code=422, detail="Target margin cannot be reached with this profile")
    return float(math.ceil(C / denom))


# ---------------------------------------------------------------------------
# DB init
# ---------------------------------------------------------------------------

def _init_db():
    con = db.connect()
    try:
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS cost_profiles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                fixed_cost_per_day REAL NOT NULL,
                variable_cost_per_mile REAL NOT NULL,
                fuel_price_per_gallon REAL NOT NULL,
                mpg REAL NOT NULL,
                driver_pay_type TEXT NOT NULL CHECK(driver_pay_type IN ('per_mile','percent','flat')),
                driver_pay_value REAL NOT NULL,
                dispatch_fee_percent REAL NOT NULL DEFAULT 0,
                is_default INTEGER NOT NULL DEFAULT 0,
                created_at TEXT DEFAULT (datetime('now'))
            )
            """
        )
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS load_profitability (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                load_id TEXT,
                profile_id INTEGER,
                net REAL,
                margin_pct REAL,
                calculated_at TEXT DEFAULT (datetime('now'))
            )
            """
        )
        row = con.execute("SELECT COUNT(*) AS c FROM cost_profiles").fetchone()
        if row["c"] == 0:
            con.execute(
                """
                INSERT INTO cost_profiles
                    (name, fixed_cost_per_day, variable_cost_per_mile,
                     fuel_price_per_gallon, mpg, driver_pay_type,
                     driver_pay_value, dispatch_fee_percent, is_default)
                VALUES ('Default Van', 180, 0.35, 3.80, 6.5, 'per_mile', 0.60, 5, 1)
                """
            )
        con.commit()
    finally:
        con.close()


# ---------------------------------------------------------------------------
# Pydantic models
# ---------------------------------------------------------------------------

class ProfileCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    fixed_cost_per_day: float = Field(ge=0)
    variable_cost_per_mile: float = Field(ge=0)
    fuel_price_per_gallon: float = Field(ge=0)
    mpg: float = Field(gt=0)
    driver_pay_type: Literal["per_mile", "percent", "flat"]
    driver_pay_value: float = Field(ge=0)
    dispatch_fee_percent: float = Field(default=0, ge=0, le=100)
    is_default: bool = False

    @model_validator(mode="after")
    def _check_percent(self):
        if self.driver_pay_type == "percent" and self.driver_pay_value > 100:
            raise ValueError("driver_pay_value percent must be between 0 and 100")
        return self


class ProfilePatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=60)
    fixed_cost_per_day: Optional[float] = Field(default=None, ge=0)
    variable_cost_per_mile: Optional[float] = Field(default=None, ge=0)
    fuel_price_per_gallon: Optional[float] = Field(default=None, ge=0)
    mpg: Optional[float] = Field(default=None, gt=0)
    driver_pay_type: Optional[Literal["per_mile", "percent", "flat"]] = None
    driver_pay_value: Optional[float] = Field(default=None, ge=0)
    dispatch_fee_percent: Optional[float] = Field(default=None, ge=0, le=100)
    is_default: Optional[bool] = None


class CalculateRequest(BaseModel):
    load_id: Optional[str] = None
    rate: Optional[float] = Field(default=None, ge=0)
    miles: Optional[float] = Field(default=None, ge=0)
    deadhead: float = Field(default=0, ge=0)
    days: int = Field(default=1, ge=1)
    profile_id: Optional[int] = None


class CompareRequest(BaseModel):
    load_ids: List[str] = Field(min_length=1, max_length=50)
    profile_id: Optional[int] = None


# ---------------------------------------------------------------------------
# Router factory
# ---------------------------------------------------------------------------

def make_router(current_user, admin_only):
    _init_db()
    router = APIRouter(prefix="/api/profitability", tags=["profitability"])

    def _get_profile(con, profile_id):
        if profile_id is None:
            row = con.execute(
                "SELECT * FROM cost_profiles WHERE is_default = 1 ORDER BY id LIMIT 1"
            ).fetchone()
            if row is None:
                row = con.execute("SELECT * FROM cost_profiles ORDER BY id LIMIT 1").fetchone()
        else:
            row = con.execute("SELECT * FROM cost_profiles WHERE id = ?", (profile_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Profile not found")
        return dict(row)

    # ----- Profiles -----

    @router.get("/profiles")
    def list_profiles(user=Depends(current_user)):
        con = db.connect()
        try:
            rows = con.execute(
                "SELECT * FROM cost_profiles ORDER BY is_default DESC, name ASC"
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            con.close()

    @router.post("/profiles", status_code=201)
    def create_profile(body: ProfileCreate, user=Depends(admin_only)):
        con = db.connect()
        try:
            is_default = 1 if body.is_default else 0
            if is_default:
                con.execute("UPDATE cost_profiles SET is_default = 0")
            try:
                cur = con.execute(
                    """
                    INSERT INTO cost_profiles
                        (name, fixed_cost_per_day, variable_cost_per_mile,
                         fuel_price_per_gallon, mpg, driver_pay_type,
                         driver_pay_value, dispatch_fee_percent, is_default)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        body.name,
                        body.fixed_cost_per_day,
                        body.variable_cost_per_mile,
                        body.fuel_price_per_gallon,
                        body.mpg,
                        body.driver_pay_type,
                        body.driver_pay_value,
                        body.dispatch_fee_percent,
                        is_default,
                    ),
                )
            except sqlite3.IntegrityError:
                con.rollback()
                raise HTTPException(status_code=409, detail="Profile name already exists")
            pid = cur.lastrowid
            db.audit(con, user["username"], "profit_profile_create", f"cost_profiles:{pid}")
            con.commit()
            row = con.execute("SELECT * FROM cost_profiles WHERE id = ?", (pid,)).fetchone()
            return dict(row)
        finally:
            con.close()

    @router.patch("/profiles/{pid}")
    def update_profile(pid: int, body: ProfilePatch, user=Depends(admin_only)):
        con = db.connect()
        try:
            row = con.execute("SELECT * FROM cost_profiles WHERE id = ?", (pid,)).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Profile not found")
            updates = {k: v for k, v in body.model_dump(exclude_unset=True).items() if v is not None}

            is_default_flag = updates.pop("is_default", None)
            if is_default_flag:
                con.execute("UPDATE cost_profiles SET is_default = 0")
                updates["is_default"] = 1

            if "name" in updates:
                existing = con.execute(
                    "SELECT id FROM cost_profiles WHERE name = ? AND id != ?",
                    (updates["name"], pid),
                ).fetchone()
                if existing is not None:
                    raise HTTPException(status_code=409, detail="Profile name already exists")

            eff_type = updates.get("driver_pay_type", row["driver_pay_type"])
            eff_val = updates.get("driver_pay_value", row["driver_pay_value"])
            if eff_type == "percent" and float(eff_val) > 100:
                raise HTTPException(status_code=422, detail="driver_pay_value percent must be between 0 and 100")

            if updates:
                sets = ", ".join(f"{k} = ?" for k in updates.keys())
                vals = list(updates.values()) + [pid]
                try:
                    con.execute(f"UPDATE cost_profiles SET {sets} WHERE id = ?", vals)
                except sqlite3.IntegrityError:
                    con.rollback()
                    raise HTTPException(status_code=409, detail="Profile name already exists")

            db.audit(con, user["username"], "profit_profile_update", f"cost_profiles:{pid}")
            con.commit()
            row = con.execute("SELECT * FROM cost_profiles WHERE id = ?", (pid,)).fetchone()
            return dict(row)
        finally:
            con.close()

    @router.delete("/profiles/{pid}")
    def delete_profile(pid: int, user=Depends(admin_only)):
        con = db.connect()
        try:
            row = con.execute("SELECT * FROM cost_profiles WHERE id = ?", (pid,)).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Profile not found")
            if row["is_default"]:
                raise HTTPException(status_code=400, detail="Cannot delete the default profile")
            con.execute("DELETE FROM cost_profiles WHERE id = ?", (pid,))
            db.audit(con, user["username"], "profit_profile_delete", f"cost_profiles:{pid}")
            con.commit()
            return {"ok": True}
        finally:
            con.close()

    # ----- Calculate / load board / compare / quote -----

    @router.post("/calculate")
    def calculate_endpoint(body: CalculateRequest, user=Depends(current_user)):
        con = db.connect()
        try:
            profile = _get_profile(con, body.profile_id)
            if body.load_id:
                row = con.execute("SELECT * FROM loads WHERE id = ?", (body.load_id,)).fetchone()
                if row is None:
                    raise HTTPException(status_code=404, detail="Load not found")
                load = dict(row)
            else:
                if body.rate is None or body.miles is None:
                    raise HTTPException(
                        status_code=422,
                        detail="Provide load_id or both rate and miles",
                    )
                load = {
                    "rate": body.rate,
                    "miles": body.miles,
                    "deadhead": body.deadhead,
                    "days": body.days,
                }
            bd = calculate(load, profile)
            if body.load_id:
                con.execute(
                    "INSERT INTO load_profitability (load_id, profile_id, net, margin_pct) VALUES (?, ?, ?, ?)",
                    (body.load_id, profile["id"], bd["net"], bd["margin_pct"]),
                )
                con.commit()
            return bd
        finally:
            con.close()

    @router.get("/loads")
    def profit_loads(
        status: str = "available",
        profile_id: Optional[int] = None,
        sort: str = "net_per_day",
        user=Depends(current_user),
    ):
        con = db.connect()
        try:
            profile = _get_profile(con, profile_id)
            rows = con.execute("SELECT * FROM loads WHERE status = ?", (status,)).fetchall()
            sort_key = sort if sort in ("net_per_day", "margin_pct", "true_rpm") else "net_per_day"
            results = []
            for row in rows:
                load = dict(row)
                if not load.get("miles") or load["miles"] <= 0:
                    continue
                if not load.get("rate") or load["rate"] <= 0:
                    continue
                bd = calculate(load, profile)
                item = dict(load)
                item["breakdown"] = bd
                results.append(item)
            results.sort(key=lambda x: x["breakdown"][sort_key], reverse=True)
            return results
        finally:
            con.close()

    @router.post("/compare")
    def compare(body: CompareRequest, user=Depends(current_user)):
        con = db.connect()
        try:
            profile = _get_profile(con, body.profile_id)
            results = []
            for lid in body.load_ids:
                row = con.execute("SELECT * FROM loads WHERE id = ?", (lid,)).fetchone()
                if row is None:
                    continue
                load = dict(row)
                bd = calculate(load, profile)
                item = dict(load)
                item["breakdown"] = bd
                results.append(item)
            results.sort(key=lambda x: x["breakdown"]["net_per_day"], reverse=True)
            for i, item in enumerate(results):
                item["rank"] = i + 1
            return results
        finally:
            con.close()

    @router.get("/quote")
    def quote(
        miles: float,
        deadhead: float = 0,
        days: int = 1,
        target_margin: float = 15,
        profile_id: Optional[int] = None,
        user=Depends(current_user),
    ):
        con = db.connect()
        try:
            profile = _get_profile(con, profile_id)
            mr = min_rate(miles, deadhead, days, profile, target_margin)
            rpm_needed = round(mr / miles, 2) if miles > 0 else 0.0
            bd = calculate(
                {"rate": mr, "miles": miles, "deadhead": deadhead, "days": days},
                profile,
            )
            return {"min_rate": mr, "rpm_needed": rpm_needed, "breakdown_at_min_rate": bd}
        finally:
            con.close()

    return router

=== FILE: backend/test_profitability.py ===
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

=== FILE: frontend/src/ProfitPanel.jsx ===
import { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { getToken } from './session.js';

const API = import.meta.env.VITE_API_URL ?? '';

function fmtMoney(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return `$${Number(n).toFixed(2)}`;
}

function fmtPct(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return `${Number(n).toFixed(1)}%`;
}

function decodeJwt(token) {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64));
  } catch {
    return null;
  }
}

async function apiFetch(path, opts = {}) {
  const token = getToken();
  if (!token) {
    const err = new Error('Please sign in');
    err.code = 'no-token';
    throw err;
  }
  const res = await fetch(`${API}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(opts.headers || {}),
    },
  });
  if (res.status === 401) {
    const err = new Error('Unauthorized');
    err.code = 'unauthorized';
    throw err;
  }
  if (!res.ok) {
    let detail = `Error ${res.status}`;
    try {
      const j = await res.json();
      detail = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail ?? j);
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return res.json();
}

function FlagPill({ flag, children }) {
  const styles = {
    green: 'bg-green-500/15 text-green-400 border-green-500/30',
    amber: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    red: 'bg-red-500/15 text-red-400 border-red-500/30',
  };
  const cls = styles[flag] || styles.red;
  return (
    <span className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${cls}`}>
      {children}
    </span>
  );
}

function BreakdownLines({ bd }) {
  if (!bd) return null;
  const rows = [
    ['Profile', bd.profile_name ?? '—'],
    ['Miles', `${bd.miles} (+${bd.deadhead} deadhead)`],
    ['Total miles', bd.total_miles],
    ['Days', bd.days],
    ['Rate', fmtMoney(bd.rate)],
    ['Fuel', fmtMoney(bd.fuel)],
    ['Variable', fmtMoney(bd.variable)],
    ['Driver pay', fmtMoney(bd.driver_pay)],
    ['Fixed', fmtMoney(bd.fixed)],
    ['Dispatch fee', fmtMoney(bd.dispatch_fee)],
    ['Total cost', fmtMoney(bd.total_cost)],
    ['Net', fmtMoney(bd.net)],
    ['Margin', fmtPct(bd.margin_pct)],
    ['RPM', `$${Number(bd.rpm).toFixed(2)}`],
    ['True RPM', `$${Number(bd.true_rpm).toFixed(2)}`],
    ['Cost / mi', `$${Number(bd.cost_per_mile).toFixed(2)}`],
    ['Net / day', fmtMoney(bd.net_per_day)],
  ];
  return (
    <div className="space-y-2">
      {rows.map(([k, v]) => (
        <div
          key={k}
          className="flex items-center justify-between border-b border-neutral-800 pb-1 text-sm"
        >
          <span className="text-neutral-400">{k}</span>
          <span className="font-medium text-neutral-100">{v}</span>
        </div>
      ))}
    </div>
  );
}

const EMPTY_FORM = {
  name: '',
  fixed_cost_per_day: '180',
  variable_cost_per_mile: '0.35',
  fuel_price_per_gallon: '3.80',
  mpg: '6.5',
  driver_pay_type: 'per_mile',
  driver_pay_value: '0.60',
  dispatch_fee_percent: '5',
  is_default: false,
};

export default function ProfitPanel() {
  const [authError, setAuthError] = useState(false);

  const [profiles, setProfiles] = useState([]);
  const [profileId, setProfileId] = useState(null);
  const [sort, setSort] = useState('net_per_day');
  const [isAdmin, setIsAdmin] = useState(false);

  const [loads, setLoads] = useState([]);
  const [loadsLoading, setLoadsLoading] = useState(false);
  const [selected, setSelected] = useState(null);

  const [calcRate, setCalcRate] = useState('');
  const [calcMiles, setCalcMiles] = useState('');
  const [calcDeadhead, setCalcDeadhead] = useState('0');
  const [calcDays, setCalcDays] = useState('1');
  const [calcTarget, setCalcTarget] = useState('15');
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState('');
  const [calcBreakdown, setCalcBreakdown] = useState(null);

  const [showProfileForm, setShowProfileForm] = useState(false);
  const [editingProfile, setEditingProfile] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [profileError, setProfileError] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState(null);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthError(true);
      return;
    }
    const claims = decodeJwt(token);
    if (claims) {
      setIsAdmin(claims.role === 'admin' || claims.is_admin === true);
    }
    setAuthError(false);
  }, []);

  const handleAuth = (e) => {
    if (e && (e.code === 'no-token' || e.code === 'unauthorized')) {
      setAuthError(true);
    }
  };

  const loadProfiles = useCallback(async () => {
    try {
      const data = await apiFetch('/api/profitability/profiles');
      setProfiles(data);
      setProfileId((prev) => {
        if (prev != null) return prev;
        if (!data.length) return null;
        const def = data.find((p) => p.is_default) || data[0];
        return def.id;
      });
    } catch (e) {
      handleAuth(e);
    }
  }, []);

  const loadLoads = useCallback(async () => {
    if (profileId == null) return;
    setLoadsLoading(true);
    try {
      const data = await apiFetch(
        `/api/profitability/loads?status=available&profile_id=${profileId}&sort=${sort}`,
      );
      setLoads(data);
    } catch (e) {
      handleAuth(e);
      setLoads([]);
    } finally {
      setLoadsLoading(false);
    }
  }, [profileId, sort]);

  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    loadLoads();
  }, [loadLoads]);

  // Debounced quote
  useEffect(() => {
    if (profileId == null) {
      setQuote(null);
      return;
    }
    const miles = parseFloat(calcMiles);
    if (!miles || miles <= 0) {
      setQuote(null);
      setQuoteError('');
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          miles: String(miles),
          deadhead: calcDeadhead || '0',
          days: calcDays || '1',
          target_margin: calcTarget || '15',
          profile_id: String(profileId),
        });
        const q = await apiFetch(`/api/profitability/quote?${params.toString()}`);
        setQuote(q);
        setQuoteError('');
      } catch (e) {
        handleAuth(e);
        setQuote(null);
        setQuoteError(e.message || 'Unable to compute minimum rate');
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [calcMiles, calcDeadhead, calcDays, calcTarget, profileId]);

  // Debounced breakdown when rate given
  useEffect(() => {
    const rate = parseFloat(calcRate);
    const miles = parseFloat(calcMiles);
    if (profileId == null || !rate || !miles || miles <= 0) {
      setCalcBreakdown(null);
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const bd = await apiFetch('/api/profitability/calculate', {
          method: 'POST',
          body: JSON.stringify({
            rate,
            miles,
            deadhead: parseFloat(calcDeadhead) || 0,
            days: parseInt(calcDays, 10) || 1,
            profile_id: profileId,
          }),
        });
        setCalcBreakdown(bd);
      } catch (e) {
        handleAuth(e);
        setCalcBreakdown(null);
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [calcRate, calcMiles, calcDeadhead, calcDays, profileId]);

  const startAdd = () => {
    setEditingProfile(null);
    setForm(EMPTY_FORM);
    setProfileError('');
    setShowProfileForm(true);
  };

  const startEdit = (p) => {
    setEditingProfile(p);
    setForm({
      name: p.name,
      fixed_cost_per_day: String(p.fixed_cost_per_day),
      variable_cost_per_mile: String(p.variable_cost_per_mile),
      fuel_price_per_gallon: String(p.fuel_price_per_gallon),
      mpg: String(p.mpg),
      driver_pay_type: p.driver_pay_type,
      driver_pay_value: String(p.driver_pay_value),
      dispatch_fee_percent: String(p.dispatch_fee_percent),
      is_default: !!p.is_default,
    });
    setProfileError('');
    setShowProfileForm(true);
  };

  const submitProfile = async (e) => {
    e.preventDefault();
    setProfileError('');
    const body = {
      name: form.name.trim(),
      fixed_cost_per_day: parseFloat(form.fixed_cost_per_day),
      variable_cost_per_mile: parseFloat(form.variable_cost_per_mile),
      fuel_price_per_gallon: parseFloat(form.fuel_price_per_gallon),
      mpg: parseFloat(form.mpg),
      driver_pay_type: form.driver_pay_type,
      driver_pay_value: parseFloat(form.driver_pay_value),
      dispatch_fee_percent: parseFloat(form.dispatch_fee_percent),
      is_default: !!form.is_default,
    };
    try {
      if (editingProfile) {
        await apiFetch(`/api/profitability/profiles/${editingProfile.id}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
      } else {
        await apiFetch('/api/profitability/profiles', {
          method: 'POST',
          body: JSON.stringify(body),
        });
      }
      setShowProfileForm(false);
      setEditingProfile(null);
      await loadProfiles();
    } catch (err) {
      handleAuth(err);
      setProfileError(err.message || 'Failed to save profile');
    }
  };

  const setDefaultProfile = async (p) => {
    try {
      await apiFetch(`/api/profitability/profiles/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_default: true }),
      });
      await loadProfiles();
    } catch (err) {
      handleAuth(err);
      setProfileError(err.message || 'Failed to set default');
    }
  };

  const doDeleteProfile = async (p) => {
    try {
      await apiFetch(`/api/profitability/profiles/${p.id}`, { method: 'DELETE' });
      setDeleteConfirm(null);
      await loadProfiles();
    } catch (err) {
      handleAuth(err);
      setProfileError(err.message || 'Failed to delete');
    }
  };

  if (authError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-950 p-6 text-neutral-100">
        <div className="w-full max-w-sm rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <h2 className="mb-4 text-lg font-semibold">Please sign in on the Panels tab</h2>
          <button
            type="button"
            onClick={() => {
              window.location.hash = '#panels';
            }}
            className="rounded-lg bg-amber-500 px-4 py-2 font-semibold text-neutral-950 hover:bg-amber-400"
          >
            Go to Panels
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-950 p-4 text-neutral-100 md:p-6">
      <div className="mx-auto max-w-7xl space-y-6">
        {/* Top bar */}
        <div className="flex flex-col gap-3 rounded-xl border border-neutral-800 bg-neutral-900 p-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-lg font-semibold">Load Profitability</h1>
            <p className="text-xs text-neutral-400">True RPM and net-per-day analysis</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm">
              <span className="text-neutral-400">Profile</span>
              <select
                value={profileId ?? ''}
                onChange={(e) => setProfileId(Number(e.target.value))}
                className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.is_default ? ' (default)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-neutral-400">Sort</span>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value)}
                className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
              >
                <option value="net_per_day">Net / day</option>
                <option value="margin_pct">Margin %</option>
                <option value="true_rpm">True RPM</option>
              </select>
            </label>
            <button
              type="button"
              onClick={loadLoads}
              className="flex items-center gap-1 rounded-lg border border-neutral-800 px-3 py-1.5 text-sm text-neutral-300 hover:bg-neutral-800"
            >
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
        </div>

        {/* Load board */}
        <div className="rounded-xl border border-neutral-800 bg-neutral-900">
          <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
            <h2 className="text-sm font-semibold">Load board by profit</h2>
            {loadsLoading && <span className="text-xs text-neutral-500">Loading…</span>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="border-b border-neutral-800 text-left text-xs uppercase tracking-wide text-neutral-400">
                  <th className="px-3 py-2">Load</th>
                  <th className="px-3 py-2">Route</th>
                  <th className="px-3 py-2">Miles</th>
                  <th className="px-3 py-2">Rate</th>
                  <th className="px-3 py-2">RPM</th>
                  <th className="px-3 py-2">True RPM</th>
                  <th className="px-3 py-2">Total cost</th>
                  <th className="px-3 py-2">Net</th>
                  <th className="px-3 py-2">Margin %</th>
                  <th className="px-3 py-2">Net / day</th>
                </tr>
              </thead>
              <tbody>
                {loads.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-3 py-8 text-center text-neutral-500">
                      No loads available
                    </td>
                  </tr>
                )}
                {loads.map((row) => {
                  const bd = row.breakdown;
                  return (
                    <tr
                      key={row.id}
                      onClick={() => setSelected(row)}
                      className="cursor-pointer border-b border-neutral-800/70 hover:bg-neutral-800/40"
                    >
                      <td className="px-3 py-2 font-mono text-xs text-neutral-300">{row.id}</td>
                      <td className="px-3 py-2">
                        {row.origin} → {row.dest}
                      </td>
                      <td className="px-3 py-2">
                        {row.miles} <span className="text-neutral-500">(+{row.deadhead})</span>
                      </td>
                      <td className="px-3 py-2">{fmtMoney(row.rate)}</td>
                      <td className="px-3 py-2">${Number(bd.rpm).toFixed(2)}</td>
                      <td className="px-3 py-2">${Number(bd.true_rpm).toFixed(2)}</td>
                      <td className="px-3 py-2">{fmtMoney(bd.total_cost)}</td>
                      <td
                        className={`px-3 py-2 font-medium ${
                          bd.net >= 0 ? 'text-green-400' : 'text-red-400'
                        }`}
                      >
                        {fmtMoney(bd.net)}
                      </td>
                      <td className="px-3 py-2">
                        <FlagPill flag={bd.flag}>{fmtPct(bd.margin_pct)}</FlagPill>
                      </td>
                      <td className="px-3 py-2">{fmtMoney(bd.net_per_day)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Rate check + Profiles */}
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Rate check */}
          <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
            <h2 className="mb-3 text-sm font-semibold">Rate check</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Rate (optional)
                <input
                  type="number"
                  step="0.01"
                  value={calcRate}
                  onChange={(e) => setCalcRate(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                  placeholder="1000.00"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Miles
                <input
                  type="number"
                  step="1"
                  value={calcMiles}
                  onChange={(e) => setCalcMiles(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                  placeholder="500"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Deadhead
                <input
                  type="number"
                  step="1"
                  value={calcDeadhead}
                  onChange={(e) => setCalcDeadhead(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Days
                <input
                  type="number"
                  step="1"
                  value={calcDays}
                  onChange={(e) => setCalcDays(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Target margin %
                <input
                  type="number"
                  step="0.1"
                  value={calcTarget}
                  onChange={(e) => setCalcTarget(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                />
              </label>
            </div>

            <div className="mt-4 space-y-3">
              {quote && (
                <div className="rounded-lg border border-neutral-800 bg-neutral-950 p-3">
                  <div className="text-xs uppercase tracking-wide text-neutral-400">
                    Minimum rate to hit target
                  </div>
                  <div className="text-2xl font-semibold text-amber-400">
                    {fmtMoney(quote.min_rate)}
                    <span className="ml-2 text-sm font-normal text-neutral-400">
                      (${Number(quote.rpm_needed).toFixed(2)}/mi)
                    </span>
                  </div>
                </div>
              )}
              {quoteError && <div className="text-xs text-red-400">{quoteError}</div>}

              {calcBreakdown ? (
                <div className="rounded-lg border border-neutral-800 bg-neutral-950 p-3">
                  <div className="mb-2 flex items-center justify-between text-xs uppercase tracking-wide text-neutral-400">
                    <span>Breakdown</span>
                    <FlagPill flag={calcBreakdown.flag}>
                      {fmtPct(calcBreakdown.margin_pct)}
                    </FlagPill>
                  </div>
                  <BreakdownLines bd={calcBreakdown} />
                </div>
              ) : (
                <div className="text-xs text-neutral-500">
                  Enter a rate to see the profitability breakdown.
                </div>
              )}
            </div>
          </div>

          {/* Cost profiles */}
          <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Cost profiles</h2>
              <button
                type="button"
                onClick={startAdd}
                className="flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-amber-400"
              >
                <Plus size={14} /> Add profile
              </button>
            </div>

            {profileError && (
              <div className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {profileError}
              </div>
            )}

            <ul className="space-y-2">
              {profiles.map((p) => (
                <li
                  key={p.id}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">
                        {p.name}
                        {p.is_default ? (
                          <span className="ml-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-400">
                            default
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 text-xs text-neutral-400">
                        ${Number(p.fixed_cost_per_day).toFixed(2)}/day · $
                        {Number(p.variable_cost_per_mile).toFixed(2)}/mi · fuel $
                        {Number(p.fuel_price_per_gallon).toFixed(2)} / {Number(p.mpg).toFixed(1)} mpg ·{' '}
                        {p.driver_pay_type} ${Number(p.driver_pay_value).toFixed(2)} · dispatch{' '}
                        {Number(p.dispatch_fee_percent).toFixed(1)}%
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!p.is_default && (
                        <button
                          type="button"
                          onClick={() => setDefaultProfile(p)}
                          className="rounded border border-neutral-800 px-2 py-1 text-xs text-neutral-300 hover:bg-neutral-800"
                        >
                          Set default
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startEdit(p)}
                        className="rounded border border-neutral-800 px-2 py-1 text-xs text-neutral-300 hover:bg-neutral-800"
                      >
                        Edit
                      </button>
                      {!p.is_default && (
                        <button
                          type="button"
                          onClick={() => setDeleteConfirm(p)}
                          className="rounded border border-neutral-800 px-2 py-1 text-xs text-red-400 hover:bg-neutral-800"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                  {deleteConfirm && deleteConfirm.id === p.id && (
                    <div className="mt-2 flex items-center gap-2 text-xs">
                      <span className="text-neutral-400">Delete this profile?</span>
                      <button
                        type="button"
                        onClick={() => doDeleteProfile(p)}
                        className="rounded bg-red-500 px-2 py-1 font-semibold text-white hover:bg-red-400"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteConfirm(null)}
                        className="rounded border border-neutral-800 px-2 py-1 text-neutral-300 hover:bg-neutral-800"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </li>
              ))}
              {profiles.length === 0 && (
                <li className="text-xs text-neutral-500">No profiles</li>
              )}
            </ul>

            {showProfileForm && (
              <form
                onSubmit={submitProfile}
                className="mt-4 space-y-3 rounded-lg border border-neutral-800 bg-neutral-950 p-3"
              >
                <div className="flex items-center justify-between">
                  <div className="text-xs uppercase tracking-wide text-neutral-400">
                    {editingProfile ? 'Edit profile' : 'New profile'}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowProfileForm(false);
                      setEditingProfile(null);
                    }}
                    className="text-neutral-500 hover:text-neutral-300"
                  >
                    <X size={16} />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="col-span-2 flex flex-col gap-1 text-xs text-neutral-400">
                    Name
                    <input
                      required
                      maxLength={60}
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Fixed $/day
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={form.fixed_cost_per_day}
                      onChange={(e) => setForm({ ...form, fixed_cost_per_day: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Variable $/mi
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={form.variable_cost_per_mile}
                      onChange={(e) => setForm({ ...form, variable_cost_per_mile: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Fuel $/gal
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={form.fuel_price_per_gallon}
                      onChange={(e) => setForm({ ...form, fuel_price_per_gallon: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    MPG
                    <input
                      type="number"
                      step="0.1"
                      min="0.01"
                      required
                      value={form.mpg}
                      onChange={(e) => setForm({ ...form, mpg: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Driver pay type
                    <select
                      value={form.driver_pay_type}
                      onChange={(e) => setForm({ ...form, driver_pay_type: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    >
                      <option value="per_mile">Per mile</option>
                      <option value="percent">Percent</option>
                      <option value="flat">Flat</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Driver pay value
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={form.driver_pay_value}
                      onChange={(e) => setForm({ ...form, driver_pay_value: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Dispatch fee %
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      max="100"
                      required
                      value={form.dispatch_fee_percent}
                      onChange={(e) => setForm({ ...form, dispatch_fee_percent: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="col-span-2 flex items-center gap-2 text-xs text-neutral-400">
                    <input
                      type="checkbox"
                      checked={!!form.is_default}
                      onChange={(e) => setForm({ ...form, is_default: e.target.checked })}
                      className="h-4 w-4 rounded border-neutral-700 bg-neutral-900 accent-amber-500"
                    />
                    Make this the default profile
                  </label>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowProfileForm(false);
                      setEditingProfile(null);
                    }}
                    className="rounded-lg border border-neutral-800 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-amber-400"
                  >
                    {editingProfile ? 'Save changes' : 'Create profile'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>

      {/* Breakdown drawer */}
      {selected && (
        <div className="fixed inset-0 z-40" onClick={() => setSelected(null)}>
          <div className="absolute inset-0 bg-black/60" />
          <div
            className="absolute right-0 top-0 h-full w-full max-w-md overflow-y-auto border-l border-neutral-800 bg-neutral-900 p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold">
                  {selected.id} · {selected.origin} → {selected.dest}
                </h3>
                <p className="mt-1 text-xs text-neutral-400">
                  {selected.broker} · {selected.commodity ?? '—'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="text-neutral-500 hover:text-neutral-300"
              >
                <X size={18} />
              </button>
            </div>
            <BreakdownLines bd={selected.breakdown} />
          </div>
        </div>
      )}
    </div>
  );
}