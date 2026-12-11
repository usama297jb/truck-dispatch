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

    # unknown company -> 400 (foreign key)
    r = client.post("/api/outreach",
                    json={"company_id": 999999, "email": "x" + email},
                    headers=auth)
    assert r.status_code == 400, r.text

    r = client.post("/api/outreach",
                    json={"name": "Bob", "email": email,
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
