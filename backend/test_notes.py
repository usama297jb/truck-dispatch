import sqlite3
import time
from datetime import date, timedelta

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import db
import notes as notes_module


class Ctx:
    def __init__(self, client, audit_calls):
        self.client = client
        self.audit_calls = audit_calls


@pytest.fixture()
def ctx(tmp_path, monkeypatch):
    db_path = tmp_path / "test.db"
    audit_calls = []

    def _connect():
        con = sqlite3.connect(str(db_path))
        con.row_factory = sqlite3.Row
        return con

    def _audit(con, username, action, obj, ip=""):
        audit_calls.append((username, action, obj))

    monkeypatch.setattr(db, "connect", _connect)
    monkeypatch.setattr(db, "audit", _audit)

    def fake_user(request: Request):
        name = request.headers.get("X-Test-User", "alice")
        if name == "admin":
            role = "admin"
        else:
            role = "user"
        ids = {"alice": 1, "bob": 2, "admin": 3}
        return {"id": ids.get(name, 99), "username": name, "role": role}

    app = FastAPI()
    app.include_router(notes_module.make_router(fake_user))
    return Ctx(TestClient(app), audit_calls)


def _create(ctx, user="alice", **kw):
    payload = {"title": "Hello", "body": "World"}
    payload.update(kw)
    return ctx.client.post("/api/notes", json=payload, headers={"X-Test-User": user})


def test_create_and_get(ctx):
    r = _create(ctx)
    assert r.status_code == 201, r.text
    n = r.json()
    assert n["title"] == "Hello"
    assert n["author"] == "alice"
    assert n["tags"] == []
    assert n["pinned"] is False
    assert n["done"] is False
    assert n["entity_type"] == "general"

    r2 = ctx.client.get(f"/api/notes/{n['id']}", headers={"X-Test-User": "bob"})
    assert r2.status_code == 200
    assert r2.json()["id"] == n["id"]


def test_validation_empty(ctx):
    r = ctx.client.post(
        "/api/notes",
        json={"title": "", "body": ""},
        headers={"X-Test-User": "alice"},
    )
    assert r.status_code == 422


def test_validation_bad_tag(ctx):
    r = ctx.client.post(
        "/api/notes",
        json={"title": "x", "tags": ["bad!"]},
        headers={"X-Test-User": "alice"},
    )
    assert r.status_code == 422


def test_validation_bad_date(ctx):
    r = ctx.client.post(
        "/api/notes",
        json={"title": "x", "follow_up": "2024/01/01"},
        headers={"X-Test-User": "alice"},
    )
    assert r.status_code == 422


def test_tags_normalized(ctx):
    r = ctx.client.post(
        "/api/notes",
        json={"title": "x", "tags": ["  Foo ", "foo", "BAR"]},
        headers={"X-Test-User": "alice"},
    )
    assert r.status_code == 201, r.text
    assert r.json()["tags"] == ["foo", "bar"]


def test_patch_partial(ctx):
    n = _create(ctx, title="orig", body="keep me").json()
    time.sleep(1.05)
    r = ctx.client.patch(
        f"/api/notes/{n['id']}",
        json={"title": "new title"},
        headers={"X-Test-User": "alice"},
    )
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["title"] == "new title"
    assert d["body"] == "keep me"
    assert d["updated_at"] > n["updated_at"]


def test_bob_cannot_edit_or_delete(ctx):
    n = _create(ctx, user="alice").json()

    r = ctx.client.patch(
        f"/api/notes/{n['id']}", json={"title": "hack"}, headers={"X-Test-User": "bob"}
    )
    assert r.status_code == 403

    r = ctx.client.delete(f"/api/notes/{n['id']}", headers={"X-Test-User": "bob"})
    assert r.status_code == 403

    r = ctx.client.patch(
        f"/api/notes/{n['id']}", json={"title": "ok"}, headers={"X-Test-User": "admin"}
    )
    assert r.status_code == 200

    r = ctx.client.delete(f"/api/notes/{n['id']}", headers={"X-Test-User": "admin"})
    assert r.status_code == 200
    assert r.json() == {"ok": True}


def test_search_percent_literal(ctx):
    _create(ctx, title="abc", body="nothing here")
    _create(ctx, title="a%b", body="x")

    r = ctx.client.get("/api/notes", params={"q": "%"}, headers={"X-Test-User": "alice"})
    assert r.status_code == 200
    items = r.json()["items"]
    assert len(items) == 1
    assert items[0]["title"] == "a%b"


def test_tag_filter_exact(ctx):
    _create(ctx, title="one", tags=["foo"])
    _create(ctx, title="two", tags=["foobar"])

    r = ctx.client.get("/api/notes", params={"tag": "foo"}, headers={"X-Test-User": "alice"})
    assert r.status_code == 200
    data = r.json()
    assert data["total"] == 1
    assert data["items"][0]["title"] == "one"


def test_entity_filter(ctx):
    _create(ctx, title="load note", entity_type="load", entity_id="LD-1")
    _create(ctx, title="truck note", entity_type="truck", entity_id="T-1")

    r = ctx.client.get(
        "/api/notes",
        params={"entity_type": "load", "entity_id": "LD-1"},
        headers={"X-Test-User": "alice"},
    )
    assert r.status_code == 200
    data = r.json()
    assert data["total"] == 1
    assert data["items"][0]["title"] == "load note"


def test_due_filters(ctx):
    today = date.today().isoformat()
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    in_three = (date.today() + timedelta(days=3)).isoformat()

    _create(ctx, title="today", follow_up=today)
    _create(ctx, title="overdue", follow_up=yesterday)
    _create(ctx, title="upcoming", follow_up=in_three)

    r = ctx.client.get("/api/notes", params={"due": "today"}, headers={"X-Test-User": "alice"})
    assert [i["title"] for i in r.json()["items"]] == ["today"]

    r = ctx.client.get("/api/notes", params={"due": "overdue"}, headers={"X-Test-User": "alice"})
    assert [i["title"] for i in r.json()["items"]] == ["overdue"]

    r = ctx.client.get("/api/notes", params={"due": "upcoming"}, headers={"X-Test-User": "alice"})
    assert [i["title"] for i in r.json()["items"]] == ["upcoming"]


def test_pinned_sorted_first(ctx):
    _create(ctx, title="normal")
    _create(ctx, title="pinned", pinned=True)

    r = ctx.client.get("/api/notes", headers={"X-Test-User": "alice"})
    assert r.status_code == 200
    items = r.json()["items"]
    assert items[0]["title"] == "pinned"
    assert items[0]["pinned"] is True


def test_summary(ctx):
    today = date.today().isoformat()
    _create(ctx, title="a", pinned=True, tags=["alpha"])
    _create(ctx, title="b", follow_up=today, tags=["alpha", "beta"])
    _create(ctx, title="c", follow_up=(date.today() - timedelta(days=2)).isoformat())
    _create(ctx, title="d", follow_up=(date.today() + timedelta(days=2)).isoformat())

    r = ctx.client.get("/api/notes/summary", headers={"X-Test-User": "alice"})
    assert r.status_code == 200
    s = r.json()
    assert s["total"] == 4
    assert s["pinned"] == 1
    assert s["due_today"] == 1
    assert s["overdue"] == 1
    assert s["upcoming"] == 1
    tagmap = {t["tag"]: t["count"] for t in s["tags"]}
    assert tagmap.get("alpha") == 2


def test_export_csv(ctx):
    r = _create(ctx, title="=SUM(A1)", body="hello")
    assert r.status_code == 201

    r = ctx.client.get("/api/notes/export.csv", headers={"X-Test-User": "alice"})
    assert r.status_code == 200
    assert "text/csv" in r.headers["content-type"]
    assert "attachment" in r.headers["content-disposition"]
    lines = r.text.strip().splitlines()
    assert lines[0].startswith("id,author,title")
    assert "'=SUM(A1)" in lines[1]


def test_audit_called(ctx):
    n = _create(ctx).json()
    ctx.client.patch(
        f"/api/notes/{n['id']}", json={"title": "z"}, headers={"X-Test-User": "alice"}
    )
    ctx.client.delete(f"/api/notes/{n['id']}", headers={"X-Test-User": "alice"})
    actions = [a[1] for a in ctx.audit_calls]
    assert "note_create" in actions
    assert "note_update" in actions
    assert "note_delete" in actions


def test_404_missing(ctx):
    h = {"X-Test-User": "alice"}
    assert ctx.client.get("/api/notes/9999", headers=h).status_code == 404
    assert (
        ctx.client.patch("/api/notes/9999", json={"title": "x"}, headers=h).status_code == 404
    )
    assert ctx.client.delete("/api/notes/9999", headers=h).status_code == 404
