"""CRUD write endpoints for Dispatch Desk.

Exposes ``make_router(current_user, admin_only)`` so ``main.py`` can attach the
router without creating a circular import:

    from crud import make_router
    app.include_router(make_router(current_user, admin_only))
"""

from __future__ import annotations

import random
import secrets
import sqlite3
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from db import audit, connect, hash_password

# ---------------------------------------------------------------------------
# allowed enum values (mirrors the SQLite CHECK-less columns)
# ---------------------------------------------------------------------------
TruckStatus = Literal["empty", "loaded"]
LoadStatus = Literal["available", "booked", "delivered"]
InvoiceBucket = Literal["Current", "31-60", "61+", "Paid"]
OutreachStatus = Literal["new", "sent", "followup", "replied", "qual", "cold"]

# fixed whitelists used to build PATCH statements (never user supplied)
TRUCK_FIELDS = ("driver", "status", "city", "state", "empty_date",
                "dest_state", "equipment", "weather")
LOAD_FIELDS = ("broker", "carrier_id", "origin", "dest", "dest_state", "miles",
               "rate", "deadhead", "days", "status", "truck_unit", "commodity",
               "weight", "booked_at")
INVOICE_FIELDS = ("broker", "load_ref", "amount", "issued_at", "bucket",
                  "pay_avg", "reminded", "paid_at")


# ---------------------------------------------------------------------------
# request bodies
# ---------------------------------------------------------------------------
class TruckCreate(BaseModel):
    unit: str = Field(min_length=1, max_length=32)
    driver: Optional[str] = None
    status: TruckStatus = "empty"
    city: Optional[str] = None
    state: Optional[str] = None
    empty_date: Optional[str] = None
    dest_state: Optional[str] = None
    equipment: str = "Van"
    weather: str = "clear"


class TruckPatch(BaseModel):
    driver: Optional[str] = None
    status: Optional[TruckStatus] = None
    city: Optional[str] = None
    state: Optional[str] = None
    empty_date: Optional[str] = None
    dest_state: Optional[str] = None
    equipment: Optional[str] = None
    weather: Optional[str] = None


class LoadCreate(BaseModel):
    id: Optional[str] = None
    broker: str = Field(min_length=1)
    carrier_id: Optional[int] = None
    origin: Optional[str] = None
    dest: Optional[str] = None
    dest_state: Optional[str] = None
    miles: Optional[int] = Field(default=None, ge=0)
    rate: Optional[float] = Field(default=None, ge=0)
    deadhead: int = Field(default=0, ge=0)
    days: int = 1
    status: LoadStatus = "available"
    truck_unit: Optional[str] = None
    commodity: Optional[str] = None
    weight: Optional[int] = Field(default=None, ge=0)
    booked_at: Optional[str] = None


class LoadPatch(BaseModel):
    broker: Optional[str] = Field(default=None, min_length=1)
    carrier_id: Optional[int] = None
    origin: Optional[str] = None
    dest: Optional[str] = None
    dest_state: Optional[str] = None
    miles: Optional[int] = Field(default=None, ge=0)
    rate: Optional[float] = Field(default=None, ge=0)
    deadhead: Optional[int] = Field(default=None, ge=0)
    days: Optional[int] = None
    status: Optional[LoadStatus] = None
    truck_unit: Optional[str] = None
    commodity: Optional[str] = None
    weight: Optional[int] = Field(default=None, ge=0)
    booked_at: Optional[str] = None


class InvoiceCreate(BaseModel):
    id: Optional[str] = None
    broker: Optional[str] = None
    load_ref: Optional[str] = None
    amount: float = Field(ge=0)
    issued_at: Optional[str] = None
    bucket: InvoiceBucket = "Current"
    pay_avg: int = Field(default=30, ge=0)
    reminded: int = Field(default=0, ge=0)
    paid_at: Optional[str] = None


class InvoicePatch(BaseModel):
    broker: Optional[str] = None
    load_ref: Optional[str] = None
    amount: Optional[float] = Field(default=None, ge=0)
    issued_at: Optional[str] = None
    bucket: Optional[InvoiceBucket] = None
    pay_avg: Optional[int] = Field(default=None, ge=0)
    reminded: Optional[int] = Field(default=None, ge=0)
    paid_at: Optional[str] = None


class OutreachCreate(BaseModel):
    company_id: Optional[int] = None
    name: Optional[str] = None
    email: str = Field(min_length=3, max_length=254)
    type: Optional[str] = None
    status: OutreachStatus = "new"
    days: int = Field(default=0, ge=0)
    intent: Optional[str] = None
    qual_sent: int = Field(default=0, ge=0)
    thread_id: Optional[str] = None
    last_sent: Optional[str] = None


class PasswordChange(BaseModel):
    old_password: str
    new_password: str = Field(min_length=8, max_length=200)


# ---------------------------------------------------------------------------
# SQL helpers (table / column names always come from constants or whitelists)
# ---------------------------------------------------------------------------
def _fetch(con: sqlite3.Connection, sql: str, params=()) -> Optional[dict]:
    row = con.execute(sql, params).fetchone()
    return dict(row) if row is not None else None


def _exists(con: sqlite3.Connection, table: str, key_col: str, key) -> bool:
    sql = "SELECT 1 FROM " + table + " WHERE " + key_col + " = ?"
    return con.execute(sql, (key,)).fetchone() is not None


def _insert(con: sqlite3.Connection, table: str, data: dict) -> None:
    cols = list(data.keys())
    sql = ("INSERT INTO " + table + " (" + ", ".join(cols) + ") VALUES ("
           + ", ".join("?" for _ in cols) + ")")
    con.execute(sql, [data[c] for c in cols])


def _apply_patch(con: sqlite3.Connection, table: str, key_col: str, key,
                 payload: BaseModel, allowed: tuple) -> None:
    data = payload.model_dump(exclude_unset=True)
    cols = [c for c in allowed if c in data and data[c] is not None]
    if not cols:
        return
    sql = ("UPDATE " + table + " SET "
           + ", ".join(c + " = ?" for c in cols)
           + " WHERE " + key_col + " = ?")
    con.execute(sql, [data[c] for c in cols] + [key])


def _gen_id(con: sqlite3.Connection, table: str, prefix: str,
            low: int, high: int, attempts: int = 500) -> str:
    for _ in range(attempts):
        candidate = prefix + format(random.randint(low, high), "04d")
        if not _exists(con, table, "id", candidate):
            return candidate
    raise HTTPException(status_code=500, detail="could not allocate an id")


# ---------------------------------------------------------------------------
# router factory
# ---------------------------------------------------------------------------
def make_router(current_user, admin_only) -> APIRouter:
    router = APIRouter()

    # ------------------------------------------------------------------ trucks
    @router.post("/api/trucks")
    def create_truck(payload: TruckCreate, user: dict = Depends(current_user)):
        con = connect()
        try:
            unit = payload.unit.strip()
            if not unit:
                raise HTTPException(status_code=422, detail="unit must not be blank")
            if _exists(con, "trucks", "unit", unit):
                raise HTTPException(status_code=409,
                                    detail="truck " + unit + " already exists")
            data = payload.model_dump(exclude_none=True)
            data["unit"] = unit
            try:
                _insert(con, "trucks", data)
            except sqlite3.IntegrityError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            row = _fetch(con, "SELECT * FROM trucks WHERE unit = ?", (unit,))
            audit(con, user["username"], "create", "truck " + unit)
            con.commit()
            return row
        finally:
            con.close()

    @router.patch("/api/trucks/{unit}/edit")
    def edit_truck(unit: str, payload: TruckPatch,
                   user: dict = Depends(current_user)):
        con = connect()
        try:
            if not _exists(con, "trucks", "unit", unit):
                raise HTTPException(status_code=404,
                                    detail="truck " + unit + " not found")
            _apply_patch(con, "trucks", "unit", unit, payload, TRUCK_FIELDS)
            row = _fetch(con, "SELECT * FROM trucks WHERE unit = ?", (unit,))
            audit(con, user["username"], "update", "truck " + unit)
            con.commit()
            return row
        finally:
            con.close()

    @router.delete("/api/trucks/{unit}")
    def delete_truck(unit: str, admin: dict = Depends(admin_only)):
        con = connect()
        try:
            if not _exists(con, "trucks", "unit", unit):
                raise HTTPException(status_code=404,
                                    detail="truck " + unit + " not found")
            try:
                con.execute("DELETE FROM trucks WHERE unit = ?", (unit,))
            except sqlite3.IntegrityError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            audit(con, admin["username"], "delete", "truck " + unit)
            con.commit()
            return {"deleted": True, "unit": unit}
        finally:
            con.close()

    # ------------------------------------------------------------------- loads
    @router.post("/api/loads")
    def create_load(payload: LoadCreate, user: dict = Depends(current_user)):
        con = connect()
        try:
            data = payload.model_dump(exclude_none=True)
            wanted = (data.get("id") or "").strip()
            if wanted:
                if _exists(con, "loads", "id", wanted):
                    raise HTTPException(status_code=409,
                                        detail="load " + wanted + " already exists")
                data["id"] = wanted
            else:
                data.pop("id", None)
                data["id"] = _gen_id(con, "loads", "LD-", 0, 9999)
            load_id = data["id"]
            try:
                _insert(con, "loads", data)
            except sqlite3.IntegrityError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            row = _fetch(con, "SELECT * FROM loads WHERE id = ?", (load_id,))
            audit(con, user["username"], "create", "load " + load_id)
            con.commit()
            return row
        finally:
            con.close()

    @router.patch("/api/loads/{load_id}")
    def edit_load(load_id: str, payload: LoadPatch,
                  user: dict = Depends(current_user)):
        con = connect()
        try:
            if not _exists(con, "loads", "id", load_id):
                raise HTTPException(status_code=404,
                                    detail="load " + load_id + " not found")
            _apply_patch(con, "loads", "id", load_id, payload, LOAD_FIELDS)
            row = _fetch(con, "SELECT * FROM loads WHERE id = ?", (load_id,))
            audit(con, user["username"], "update", "load " + load_id)
            con.commit()
            return row
        finally:
            con.close()

    @router.delete("/api/loads/{load_id}")
    def delete_load(load_id: str, admin: dict = Depends(admin_only)):
        con = connect()
        try:
            if not _exists(con, "loads", "id", load_id):
                raise HTTPException(status_code=404,
                                    detail="load " + load_id + " not found")
            con.execute("DELETE FROM loads WHERE id = ?", (load_id,))
            audit(con, admin["username"], "delete", "load " + load_id)
            con.commit()
            return {"deleted": True, "id": load_id}
        finally:
            con.close()

    # ---------------------------------------------------------------- invoices
    @router.post("/api/invoices")
    def create_invoice(payload: InvoiceCreate,
                       user: dict = Depends(current_user)):
        con = connect()
        try:
            data = payload.model_dump(exclude_none=True)
            wanted = (data.get("id") or "").strip()
            if wanted:
                if _exists(con, "invoices", "id", wanted):
                    raise HTTPException(status_code=409,
                                        detail="invoice " + wanted + " already exists")
                data["id"] = wanted
            else:
                data.pop("id", None)
                data["id"] = _gen_id(con, "invoices", "INV-", 0, 9999)
            iid = data["id"]
            try:
                _insert(con, "invoices", data)
            except sqlite3.IntegrityError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            row = _fetch(con, "SELECT * FROM invoices WHERE id = ?", (iid,))
            audit(con, user["username"], "create", "invoice " + iid)
            con.commit()
            return row
        finally:
            con.close()

    @router.patch("/api/invoices/{iid}")
    def edit_invoice(iid: str, payload: InvoicePatch,
                     user: dict = Depends(current_user)):
        con = connect()
        try:
            if not _exists(con, "invoices", "id", iid):
                raise HTTPException(status_code=404,
                                    detail="invoice " + iid + " not found")
            _apply_patch(con, "invoices", "id", iid, payload, INVOICE_FIELDS)
            row = _fetch(con, "SELECT * FROM invoices WHERE id = ?", (iid,))
            audit(con, user["username"], "update", "invoice " + iid)
            con.commit()
            return row
        finally:
            con.close()

    @router.delete("/api/invoices/{iid}")
    def delete_invoice(iid: str, admin: dict = Depends(admin_only)):
        con = connect()
        try:
            if not _exists(con, "invoices", "id", iid):
                raise HTTPException(status_code=404,
                                    detail="invoice " + iid + " not found")
            con.execute("DELETE FROM invoices WHERE id = ?", (iid,))
            audit(con, admin["username"], "delete", "invoice " + iid)
            con.commit()
            return {"deleted": True, "id": iid}
        finally:
            con.close()

    # ---------------------------------------------------------------- outreach
    @router.post("/api/outreach")
    def create_outreach(payload: OutreachCreate,
                        user: dict = Depends(current_user)):
        con = connect()
        try:
            email = payload.email.strip()
            if not email:
                raise HTTPException(status_code=422, detail="email must not be blank")
            if _exists(con, "outreach", "email", email):
                raise HTTPException(status_code=409,
                                    detail="email " + email + " already exists")
            data = payload.model_dump(exclude_none=True)
            data["email"] = email
            try:
                _insert(con, "outreach", data)
            except sqlite3.IntegrityError as exc:
                if "FOREIGN KEY" in str(exc):
                    raise HTTPException(status_code=400,
                                        detail="company_id does not exist") from exc
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            row = _fetch(con, "SELECT * FROM outreach WHERE email = ?", (email,))
            audit(con, user["username"], "create", "outreach " + email)
            con.commit()
            return row
        finally:
            con.close()

    @router.delete("/api/outreach/{oid}")
    def delete_outreach(oid: int, admin: dict = Depends(admin_only)):
        con = connect()
        try:
            if not _exists(con, "outreach", "id", oid):
                raise HTTPException(status_code=404,
                                    detail="outreach " + str(oid) + " not found")
            con.execute("DELETE FROM outreach WHERE id = ?", (oid,))
            audit(con, admin["username"], "delete", "outreach " + str(oid))
            con.commit()
            return {"deleted": True, "id": oid}
        finally:
            con.close()

    # ---------------------------------------------------------------- password
    @router.post("/api/me/password")
    def change_password(payload: PasswordChange,
                        user: dict = Depends(current_user)):
        con = connect()
        try:
            row = con.execute(
                "SELECT id, username, pass_hash, salt FROM users WHERE id = ?",
                (user["id"],),
            ).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="user not found")
            if hash_password(payload.old_password, row["salt"]) != row["pass_hash"]:
                raise HTTPException(status_code=400,
                                    detail="old password is incorrect")
            new_salt = secrets.token_hex(16)
            new_hash = hash_password(payload.new_password, new_salt)
            con.execute(
                "UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?",
                (new_hash, new_salt, row["id"]),
            )
            audit(con, row["username"], "password_change",
                  "user " + row["username"])
            con.commit()
            return {"ok": True, "username": row["username"]}
        finally:
            con.close()

    return router

