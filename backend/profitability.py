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

    if total_miles <= 0:
        flag = "red"  # no miles = bad data, never show as profitable
    elif margin_pct >= 15:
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

