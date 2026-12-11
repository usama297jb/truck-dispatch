=== FILE: backend/test_crud.py ===
"""Tests for the write endpoints in backend/crud.py.

The tests run against an isolated temporary SQLite database so the real
crm.db is never touched.  A module-scoped ``TestClient`` entered as a context
manager is used so the app's startup hook (which calls ``db.init_db()``) fires.
If the admin user is still missing afterwards, ``db.init_db()`` is called
again explicitly.
"""

import atexit
import os
import pathlib
import shutil
import tempfile
import uuid

import pytest

# ---------------------------------------------------------------------------
# 1) Isolate the database BEFORE importing main (and therefore db consumers).
# ---------------------------------------------------------------------------
_TEST_DATA = pathlib.Path(tempfile.mkdtemp(prefix="dispatch-desk-test-"))
atexit.register(shutil.rmtree, _TEST_DATA, True)

# Set every plausible environment variable a db.py might consult.
os.environ["DISPATCH_DB_DIR"] = str(_TEST_DATA)
os.environ["DISPATCH_DATA_DIR"] = str(_TEST_DATA)
os.environ["DATA_DIR"] = str(_TEST_DATA)
os.environ["CRM_DB_DIR"] = str(_TEST_DATA)
os.environ["CRM_DATA_DIR"] = str(_TEST_DATA)
os.environ["DISPATCH_DB"] = str(_TEST_DATA / "crm.db")
os.environ["CRM_DB"] = str(_TEST_DATA / "crm.db")

import db  # noqa: E402

# Patch the module-level path constants if db.py exposes them.
for _attr in ("DATA", "DATA_DIR", "DATA_PATH", "DB_DIR"):
    if hasattr(db, _attr):
        try:
            setattr(db, _attr, _TEST_DATA)
        except Exception:
            pass
for _attr in ("DB_PATH", "DB_FILE", "DB"):
    if hasattr(db, _attr):
        try:
            setattr(db, _attr, _TEST_DATA / "crm.db")
        except Exception:
            pass

from fastapi.testclient import TestClient  # noqa: E402
from main import app  # noqa: E402


# ---------------------------------------------------------------------------
# 2) Module-scoped TestClient so @app.on_event("startup") -> init_db() runs.
# ---------------------------------------------------------------------------
@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        # Defensive: if startup did not create the admin, create it now.
        con = None
        try:
            con = db.connect()
            has_admin = False
            try:
                has_admin = (
                    con.execute(
                        "SELECT 1 FROM users WHERE username = 'admin' LIMIT 1"
                    ).fetchone()
                    is not None
                )
            except Exception:
                has_admin = False
            if not has_admin:
                db.init_db()
        except Exception:
            try:
                db.init_db()
            except Exception:
                pass
        finally:
            if con is not None:
                try:
                    con.close()
                except Exception:
                    pass
        yield c


def _login(c: TestClient, username: str = "admin",
           password: str = "admin123") -> str:
    r = c.post("/api/login",
               json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["token"]


@pytest.fixture(scope="module")
def auth(client):
    return {"Authorization": "Bearer " + _login(client)}


def _tag(prefix: str) -> str:
    return prefix + "-" + uuid.uuid4().hex[:8]


# --------------------------------------------------------------------- trucks
def test_create_patch_delete_truck(client, auth):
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
def test_create_patch_delete_load(client, auth):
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
    r = client.post("/api/loads", json={"id": lid, "broker": "Other"},
                    headers=auth)
    assert r.status_code == 409

    r = client.patch("/api/loads/" + lid,
                     json={"status": "booked", "rate": 2500.0}, headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    assert row["status"] == "booked"
    assert row["rate"] == 2500.0
    assert row["broker"] == "Acme Logistics"

    # invalid enum -> 422
    r = client.patch("/api/loads/" + lid, json={"status": "lost"},
                     headers=auth)
    assert r.status_code == 422

    # missing -> 404
    r = client.patch("/api/loads/LD-0000-missing",
                     json={"rate": 1.0}, headers=auth)
    assert r.status_code == 404

    r = client.delete("/api/loads/" + lid, headers=auth)
    assert r.status_code == 200, r.text
    r = client.delete("/api/loads/" + lid, headers=auth)
    assert r.status_code == 404


# ------------------------------------------------------------------- invoices
def test_create_patch_delete_invoice(client, auth):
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
    r = client.post("/api/invoices", json={"id": iid, "amount": 1.0},
                    headers=auth)
    assert r.status_code == 409

    r = client.patch("/api/invoices/" + iid,
                     json={"bucket": "31-60", "reminded": 1}, headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    assert row["bucket"] == "31-60"
    assert row["reminded"] == 1
    assert row["amount"] == 2400.0

    # invalid enum -> 422
    r = client.patch("/api/invoices/" + iid, json={"bucket": "nope"},
                     headers=auth)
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
def test_create_delete_outreach(client, auth):
    # Seed a company row so the outreach FK has a valid target.
    con = db.connect()
    try:
        dot = "TEST" + uuid.uuid4().hex[:10].upper()
        cur = con.execute(
            "INSERT INTO companies (type, dot) VALUES (?, ?)",
            ("broker", dot),
        )
        company_id = cur.lastrowid
        con.commit()
    finally:
        con.close()

    email = uuid.uuid4().hex[:10] + "@example.com"

    r = client.post("/api/outreach",
                    json={"company_id": company_id, "name": "Bob",
                          "email": email, "type": "broker",
                          "intent": "intro"},
                    headers=auth)
    assert r.status_code == 200, r.text
    row = r.json()
    oid = row["id"]
    assert row["email"] == email
    assert row["status"] == "new"
    assert row["qual_sent"] == 0
    assert row["company_id"] == company_id

    # duplicate email -> 409
    r = client.post("/api/outreach", json={"email": email}, headers=auth)
    assert r.status_code == 409

    r = client.delete("/api/outreach/" + str(oid), headers=auth)
    assert r.status_code == 200, r.text
    r = client.delete("/api/outreach/" + str(oid), headers=auth)
    assert r.status_code == 404

    # Clean up the seeded company.
    con = db.connect()
    try:
        con.execute("DELETE FROM companies WHERE id = ?", (company_id,))
        con.commit()
    finally:
        con.close()


# ------------------------------------------------------------------- password
def test_password_change(client, auth):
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
                    json={"old_password": "admin123",
                          "new_password": "brandnew123"},
                    headers=auth)
    assert r.status_code == 200, r.text

    # new password works
    token = _login(client, password="brandnew123")
    headers = {"Authorization": "Bearer " + token}

    # restore admin123 so the fixture / other runs keep working
    r = client.post("/api/me/password",
                    json={"old_password": "brandnew123",
                          "new_password": "admin123"},
                    headers=headers)
    assert r.status_code == 200, r.text
    assert _login(client)  # admin/admin123 works again