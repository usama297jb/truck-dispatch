import json
import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import db
import sales_assist


@pytest.fixture
def app_bundle(tmp_path, monkeypatch):
    db_path = tmp_path / "test.db"

    def fake_connect():
        con = sqlite3.connect(str(db_path))
        con.row_factory = sqlite3.Row
        return con

    monkeypatch.setattr(db, "connect", fake_connect)
    monkeypatch.setattr(db, "audit", lambda *a, **k: None)

    con = fake_connect()
    con.executescript(
        """
        CREATE TABLE trucks(
            unit TEXT PRIMARY KEY,
            driver TEXT,
            status TEXT,
            city TEXT,
            state TEXT,
            empty_date TEXT,
            dest_state TEXT,
            equipment TEXT DEFAULT 'Van',
            weather TEXT
        );
        CREATE TABLE loads(
            id TEXT PRIMARY KEY,
            broker TEXT,
            origin TEXT,
            dest TEXT,
            dest_state TEXT,
            miles INTEGER,
            rate REAL,
            status TEXT,
            truck_unit TEXT,
            commodity TEXT,
            weight REAL,
            booked_at TEXT
        );
        """
    )
    con.execute(
        "INSERT INTO trucks(unit, driver, status, city, state, empty_date, dest_state, equipment) "
        "VALUES ('T1', 'SECRET DRIVER', 'empty', 'Atlanta', 'GA', '2099-01-01', 'FL', 'Van')"
    )
    con.execute(
        "INSERT INTO trucks(unit, driver, status, city, state, empty_date, dest_state, equipment) "
        "VALUES ('T2', 'OTHER DRIVER', 'loaded', 'Macon', 'GA', '2099-01-01', 'TX', 'Reefer')"
    )
    con.execute(
        "INSERT INTO loads(id, broker, origin, dest, dest_state, miles, rate, status) "
        "VALUES ('L1', 'B1', 'GA', 'FL', 'FL', 500, 1000, 'booked')"
    )
    con.execute(
        "INSERT INTO loads(id, broker, origin, dest, dest_state, miles, rate, status) "
        "VALUES ('L2', 'B1', 'GA', 'FL', 'FL', 400, 1000, 'booked')"
    )
    con.commit()
    con.close()

    fake_user = {"id": 1, "username": "rep1", "role": "sales"}

    def current_user():
        return fake_user

    app = FastAPI()
    app.include_router(sales_assist.make_router(current_user))

    sales_assist._rate.clear()

    client = TestClient(app)
    return {"client": client, "app": app, "user": fake_user, "db_path": db_path, "connect": fake_connect}


def test_context_excludes_driver_and_computes_avg_rpm(app_bundle):
    client = app_bundle["client"]
    r = client.get("/api/sales/context")
    assert r.status_code == 200
    data = r.json()
    assert "trucks" in data and "lanes" in data
    for t in data["trucks"]:
        assert "driver" not in t
    assert any(t["unit"] == "T1" for t in data["trucks"])
    assert not any(t["unit"] == "T2" for t in data["trucks"])
    fl = [l for l in data["lanes"] if l["dest_state"] == "FL"]
    assert fl, data["lanes"]
    assert abs(fl[0]["avg_rpm"] - 2.25) < 0.01
    assert abs(fl[0]["min_rpm"] - 2.0) < 0.01
    assert abs(fl[0]["max_rpm"] - 2.5) < 0.01
    assert data["ai_configured"] in (True, False)


def test_assist_without_key_returns_503(app_bundle, monkeypatch):
    monkeypatch.delenv("AI_API_KEY", raising=False)
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    sales_assist._rate.clear()
    client = app_bundle["client"]
    r = client.post("/api/sales/assist", json={"transcript": "hi"})
    assert r.status_code == 503
    assert "key not configured" in r.json()["detail"].lower()


def test_assist_streams_deltas_and_done(app_bundle, monkeypatch):
    monkeypatch.setenv("AI_API_KEY", "test-key-123")
    monkeypatch.setenv("AI_BASE_URL", "http://example.invalid")
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    sales_assist._rate.clear()

    captured = {}

    def fake_stream(messages):
        captured["messages"] = messages
        yield "Hello"
        yield " world"

    monkeypatch.setattr(sales_assist, "stream_completion", fake_stream)
    client = app_bundle["client"]
    r = client.post("/api/sales/assist", json={"transcript": "what's the rate?"})
    assert r.status_code == 200
    text = r.text
    assert '"delta": "Hello"' in text
    assert '"delta": " world"' in text
    assert "data: [DONE]" in text
    assert "test-key-123" not in text
    assert "SECRET DRIVER" not in json.dumps(captured["messages"])


def test_messages_include_context_json(app_bundle, monkeypatch):
    monkeypatch.setenv("AI_API_KEY", "test-key-123")
    monkeypatch.setenv("AI_BASE_URL", "http://example.invalid")
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    sales_assist._rate.clear()

    captured = {}

    def fake_stream(messages):
        captured["messages"] = messages
        yield "ok"

    monkeypatch.setattr(sales_assist, "stream_completion", fake_stream)
    client = app_bundle["client"]
    r = client.post("/api/sales/assist", json={"transcript": "hello"})
    assert r.status_code == 200
    blob = " ".join(m["content"] for m in captured["messages"])
    assert '"dest_state": "FL"' in blob
    assert "SECRET DRIVER" not in blob
    assert "test-key-123" not in blob


def test_long_transcript_trimmed_to_last_6000(app_bundle, monkeypatch):
    monkeypatch.setenv("AI_API_KEY", "k")
    monkeypatch.setenv("AI_BASE_URL", "http://example.invalid")
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    sales_assist._rate.clear()

    captured = {}

    def fake_stream(messages):
        captured["messages"] = messages
        yield "ok"

    monkeypatch.setattr(sales_assist, "stream_completion", fake_stream)

    long_text = "BEGIN_MARKER" + ("A" * 7000) + "TAIL_MARKER"
    client = app_bundle["client"]
    r = client.post("/api/sales/assist", json={"transcript": long_text})
    assert r.status_code == 200
    blob = " ".join(m["content"] for m in captured["messages"])
    assert "TAIL_MARKER" in blob
    assert "BEGIN_MARKER" not in blob


def test_rate_limit_30_per_minute(app_bundle, monkeypatch):
    monkeypatch.setenv("AI_API_KEY", "k")
    monkeypatch.setenv("AI_BASE_URL", "http://example.invalid")
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    sales_assist._rate.clear()

    def fake_stream(messages):
        yield "x"

    monkeypatch.setattr(sales_assist, "stream_completion", fake_stream)
    client = app_bundle["client"]
    for i in range(30):
        r = client.post("/api/sales/assist", json={"transcript": "hi"})
        assert r.status_code == 200, f"call {i} failed: {r.status_code}"
    r = client.post("/api/sales/assist", json={"transcript": "hi"})
    assert r.status_code == 429


def test_provider_error_redacts_key(app_bundle, monkeypatch):
    secret = "SUPER-SECRET-KEY-VALUE"
    monkeypatch.setenv("AI_API_KEY", secret)
    monkeypatch.setenv("AI_BASE_URL", "http://example.invalid")
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    sales_assist._rate.clear()

    def boom(messages):
        raise RuntimeError(f"upstream exploded with key {secret}")
        yield  # pragma: no cover

    monkeypatch.setattr(sales_assist, "stream_completion", boom)
    client = app_bundle["client"]
    r = client.post("/api/sales/assist", json={"transcript": "hi"})
    assert r.status_code == 200
    assert secret not in r.text
    assert "error" in r.text
    assert "data: [DONE]" in r.text


def test_notes_create_and_list_only_own(app_bundle):
    client = app_bundle["client"]
    r = client.post(
        "/api/sales/notes",
        json={
            "company": "Acme",
            "caller_type": "broker",
            "transcript": "hello",
            "summary": "caller wants FL",
        },
    )
    assert r.status_code == 200
    row = r.json()
    assert row["summary"] == "caller wants FL"
    assert row["username"] == "rep1"

    # Insert a row for a different user directly, then confirm list filters.
    con = app_bundle["connect"]()
    con.execute(
        "INSERT INTO sales_calls(username, company, caller_type, transcript, summary) "
        "VALUES (?, ?, ?, ?, ?)",
        ("other", "X", "shipper", "t", "not yours"),
    )
    con.commit()
    con.close()

    r = client.get("/api/sales/notes")
    assert r.status_code == 200
    data = r.json()
    assert isinstance(data, list)
    assert len(data) == 1
    assert data[0]["summary"] == "caller wants FL"
    assert data[0]["username"] == "rep1"
    assert all(n["username"] == "rep1" for n in data)
