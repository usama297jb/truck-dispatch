=== FILE: backend/crud.py ===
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

=== FILE: backend/test_crud.py ===
"""Tests for the write endpoints in backend/crud.py.

Run from the repo root with:

    pytest backend/test_crud.py -q

The tests use the real SQLite database and clean up every record they create.
The password test runs last and restores admin/admin123.
"""

import uuid

import pytest
from fastapi.testclient import TestClient

from main import app

client = TestClient(app)


def _login(username: str = "admin", password: str = "admin123") -> str:
    resp = client.post("/api/login",
                       json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()["token"]


@pytest.fixture(scope="module")
def auth():
    return {"Authorization": "Bearer " + _login()}


def _tag(prefix: str) -> str:
    return prefix + "-" + uuid.uuid4().hex[:8]


# --------------------------------------------------------------------- trucks
def test_create_patch_delete_truck(auth):
    unit = _tag("TRK")

    r = client.post("/api/trucks",
                    json={"unit": unit, "driver": "Alice", "status": "empty",
                          "city": "Dallas", "state": "TX"},
                    headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    assert row["unit"] == unit
    assert row["driver"] == "Alice"
    assert row["status"] == "empty"
    assert row["equipment"] == "Van"
    assert row["weather"] == "clear"

    # duplicate primary key -> 409
    r = client.post("/api/trucks", json={"unit": unit}, headers=auth)
    assert r.status_code == 409

    # patch only the fields sent
    r = client.patch("/api/trucks/" + unit + "/edit",
                     json={"status": "loaded", "city": "Houston"},
                     headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    assert row["status"] == "loaded"
    assert row["city"] == "Houston"
    assert row["driver"] == "Alice"

    # invalid enum -> 422
    r = client.patch("/api/trucks/" + unit + "/edit",
                     json={"status": "flying"}, headers=auth)
    assert r.status_code == 422

    # missing -> 404
    r = client.patch("/api/trucks/" + _tag("MISS") + "/edit",
                     json={"status": "loaded"}, headers=auth)
    assert r.status_code == 404

    r = client.delete("/api/trucks/" + unit, headers=auth)
    assert r.status_code == 200, r.text
    r = client.delete("/api/trucks/" + unit, headers=auth)
    assert r.status_code == 404


# ---------------------------------------------------------------------- loads
def test_create_patch_delete_load(auth):
    r = client.post("/api/loads",
                    json={"broker": "Acme Logistics", "origin": "Dallas, TX",
                          "dest": "Atlanta, GA", "dest_state": "GA",
                          "miles": 795, "rate": 2400.0},
                    headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    lid = row["id"]
    assert lid.startswith("LD-")
    assert len(lid) == 7
    assert lid[3:].isdigit()
    assert row["status"] == "available"
    assert row["deadhead"] == 0
    assert row["days"] == 1

    # duplicate id -> 409
    r = client.post("/api/loads", json={"id": lid, "broker": "Other"}, headers=auth)
    assert r.status_code == 409

    r = client.patch("/api/loads/" + lid,
                     json={"status": "booked", "rate": 2500.0}, headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    assert row["status"] == "booked"
    assert row["rate"] == 2500.0
    assert row["broker"] == "Acme Logistics"

    # invalid enum -> 422
    r = client.patch("/api/loads/" + lid, json={"status": "lost"}, headers=auth)
    assert r.status_code == 422

    # missing -> 404
    r = client.patch("/api/loads/LD-0000-missing", json={"rate": 1.0}, headers=auth)
    assert r.status_code == 404

    r = client.delete("/api/loads/" + lid, headers=auth)
    assert r.status_code == 200, r.text
    r = client.delete("/api/loads/" + lid, headers=auth)
    assert r.status_code == 404


# ------------------------------------------------------------------- invoices
def test_create_patch_delete_invoice(auth):
    r = client.post("/api/invoices",
                    json={"broker": "Acme Logistics", "load_ref": "LD-1234",
                          "amount": 2400.0},
                    headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    iid = row["id"]
    assert iid.startswith("INV-")
    assert len(iid) == 8
    assert iid[4:].isdigit()
    assert row["bucket"] == "Current"
    assert row["pay_avg"] == 30
    assert row["reminded"] == 0

    # duplicate id -> 409
    r = client.post("/api/invoices", json={"id": iid, "amount": 1.0}, headers=auth)
    assert r.status_code == 409

    r = client.patch("/api/invoices/" + iid,
                     json={"bucket": "31-60", "reminded": 1}, headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    assert row["bucket"] == "31-60"
    assert row["reminded"] == 1
    assert row["amount"] == 2400.0

    # invalid enum -> 422
    r = client.patch("/api/invoices/" + iid, json={"bucket": "nope"}, headers=auth)
    assert r.status_code == 422

    # missing -> 404
    r = client.patch("/api/invoices/INV-0000-missing",
                     json={"bucket": "Paid"}, headers=auth)
    assert r.status_code == 404

    r = client.delete("/api/invoices/" + iid, headers=auth)
    assert r.status_code == 200, r.text
    r = client.delete("/api/invoices/" + iid, headers=auth)
    assert r.status_code == 404


# ------------------------------------------------------------------- outreach
def test_create_delete_outreach(auth):
    email = uuid.uuid4().hex[:10] + "@example.com"

    r = client.post("/api/outreach",
                    json={"company_id": 1, "name": "Bob", "email": email,
                          "type": "broker", "intent": "intro"},
                    headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    oid = row["id"]
    assert row["email"] == email
    assert row["status"] == "new"
    assert row["qual_sent"] == 0

    # duplicate email -> 409
    r = client.post("/api/outreach", json={"email": email}, headers=auth)
    assert r.status_code == 409

    r = client.delete("/api/outreach/" + str(oid), headers=auth)
    assert r.status_code == 200, r.text
    r = client.delete("/api/outreach/" + str(oid), headers=auth)
    assert r.status_code == 404


# ------------------------------------------------------------------- password
def test_password_change(auth):
    # wrong old password -> 400
    r = client.post("/api/me/password",
                    json={"old_password": "not-the-password",
                          "new_password": "brandnew123"},
                    headers=auth)
    assert r.status_code == 400

    # too short -> 422
    r = client.post("/api/me/password",
                    json={"old_password": "admin123", "new_password": "short"},
                    headers=auth)
    assert r.status_code == 422

    # valid change
    r = client.post("/api/me/password",
                    json={"old_password": "admin123", "new_password": "brandnew123"},
                    headers=auth)
    assert r.status_code == 200, r.text

    # new password works
    token = _login(password="brandnew123")
    headers = {"Authorization": "Bearer " + token}

    # restore admin123 so the fixture/other runs keep working
    r = client.post("/api/me/password",
                    json={"old_password": "brandnew123", "new_password": "admin123"},
                    headers=headers)
    assert r.status_code == 200, r.text
    assert _login()  # admin/admin123 works again
