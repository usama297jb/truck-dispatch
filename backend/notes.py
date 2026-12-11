import csv
import io
import re
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator, model_validator

import db

ENTITY_TYPES = ("general", "load", "truck", "broker", "carrier", "outreach", "call")
EntityType = Literal["general", "load", "truck", "broker", "carrier", "outreach", "call"]
TAG_RE = re.compile(r"^[A-Za-z0-9 _-]+$")
NON_NULLABLE = {"title", "body", "entity_type", "tags", "pinned", "done"}


def _normalize_tags(tags: List[str]) -> List[str]:
    if len(tags) > 10:
        raise ValueError("at most 10 tags allowed")
    out: List[str] = []
    seen = set()
    for t in tags:
        s = t.strip()
        if not (1 <= len(s) <= 30):
            raise ValueError("each tag must be 1-30 characters")
        if not TAG_RE.match(s):
            raise ValueError("invalid tag characters")
        low = s.lower()
        if low not in seen:
            seen.add(low)
            out.append(low)
    return out


def _validate_date(v: Optional[str]) -> Optional[str]:
    if v is None or v == "":
        return None
    from datetime import datetime

    try:
        datetime.strptime(v, "%Y-%m-%d")
    except ValueError:
        raise ValueError("follow_up must be YYYY-MM-DD")
    return v


class NoteCreate(BaseModel):
    title: str = Field(default="", max_length=200)
    body: str = Field(default="", max_length=20000)
    entity_type: EntityType = "general"
    entity_id: Optional[str] = Field(default=None, max_length=64)
    tags: List[str] = Field(default_factory=list)
    pinned: bool = False
    follow_up: Optional[str] = None
    done: bool = False

    @field_validator("tags")
    @classmethod
    def _tags(cls, v):
        return _normalize_tags(v)

    @field_validator("follow_up")
    @classmethod
    def _follow_up(cls, v):
        return _validate_date(v)

    @model_validator(mode="after")
    def _nonempty(self):
        if not (self.title.strip() or self.body.strip()):
            raise ValueError("title or body required")
        return self


class NoteUpdate(BaseModel):
    title: Optional[str] = Field(default=None, max_length=200)
    body: Optional[str] = Field(default=None, max_length=20000)
    entity_type: Optional[EntityType] = None
    entity_id: Optional[str] = Field(default=None, max_length=64)
    tags: Optional[List[str]] = None
    pinned: Optional[bool] = None
    follow_up: Optional[str] = None
    done: Optional[bool] = None

    @field_validator("tags")
    @classmethod
    def _tags(cls, v):
        if v is None:
            return v
        return _normalize_tags(v)

    @field_validator("follow_up")
    @classmethod
    def _follow_up(cls, v):
        return _validate_date(v)

    @model_validator(mode="after")
    def _nonempty(self):
        if (
            self.title is not None
            and self.body is not None
            and not self.title.strip()
            and not self.body.strip()
        ):
            raise ValueError("title or body required")
        return self


def _row_to_note(row) -> dict:
    d = dict(row)
    raw = d.get("tags") or ""
    d["tags"] = [t for t in raw.split(",") if t]
    d["pinned"] = bool(d.get("pinned"))
    d["done"] = bool(d.get("done"))
    return d


def _escape_like(s: str) -> str:
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _build_filters(q, entity_type, entity_id, tag, pinned, done, due, author, username):
    clauses: List[str] = []
    params: List = []

    if q:
        like = "%" + _escape_like(q) + "%"
        clauses.append(
            "(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')"
        )
        params.extend([like, like, like])

    if entity_type:
        clauses.append("entity_type = ?")
        params.append(entity_type)

    if entity_id:
        clauses.append("entity_id = ?")
        params.append(entity_id)

    if tag:
        clauses.append("(',' || tags || ',') LIKE ? ESCAPE '\\'")
        params.append("%," + _escape_like(tag.strip().lower()) + ",%")

    if pinned is not None:
        clauses.append("pinned = ?")
        params.append(1 if pinned else 0)

    if done is not None:
        clauses.append("done = ?")
        params.append(1 if done else 0)

    if due == "today":
        clauses.append("(follow_up = date('now') AND done = 0)")
    elif due == "overdue":
        clauses.append("(follow_up < date('now') AND done = 0)")
    elif due == "upcoming":
        clauses.append(
            "(follow_up > date('now') AND follow_up <= date('now','+7 days') AND done = 0)"
        )

    if author:
        clauses.append("author = ?")
        params.append(username if author == "me" else author)

    return clauses, params


def _csv_cell(v) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "1" if v else "0"
    s = str(v)
    if s.startswith(("=", "+", "-", "@")):
        return "'" + s
    return s


def make_router(current_user) -> APIRouter:
    router = APIRouter()

    con = db.connect()
    try:
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS notes(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                author TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                body TEXT NOT NULL DEFAULT '',
                entity_type TEXT NOT NULL DEFAULT 'general'
                    CHECK(entity_type IN ('general','load','truck','broker','carrier','outreach','call')),
                entity_id TEXT,
                tags TEXT NOT NULL DEFAULT '',
                pinned INTEGER NOT NULL DEFAULT 0,
                follow_up TEXT,
                done INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
            """
        )
        con.execute(
            "CREATE INDEX IF NOT EXISTS idx_notes_entity ON notes(entity_type, entity_id)"
        )
        con.execute(
            "CREATE INDEX IF NOT EXISTS idx_notes_follow_up ON notes(follow_up)"
        )
        con.execute(
            "CREATE INDEX IF NOT EXISTS idx_notes_updated_at ON notes(updated_at)"
        )
        con.commit()
    finally:
        con.close()

    @router.get("/api/notes")
    def list_notes(
        q: Optional[str] = None,
        entity_type: Optional[str] = None,
        entity_id: Optional[str] = None,
        tag: Optional[str] = None,
        pinned: Optional[bool] = None,
        done: Optional[bool] = None,
        due: Optional[str] = None,
        author: Optional[str] = None,
        limit: int = Query(50, ge=1, le=200),
        offset: int = Query(0, ge=0),
        user=Depends(current_user),
    ):
        con = db.connect()
        try:
            clauses, params = _build_filters(
                q, entity_type, entity_id, tag, pinned, done, due, author, user["username"]
            )
            where_sql = ""
            if clauses:
                where_sql = " WHERE " + " AND ".join(clauses)

            total_row = con.execute(
                "SELECT COUNT(*) AS c FROM notes" + where_sql, params
            ).fetchone()
            total = int(total_row["c"]) if total_row else 0

            rows = con.execute(
                "SELECT * FROM notes"
                + where_sql
                + " ORDER BY pinned DESC, updated_at DESC LIMIT ? OFFSET ?",
                list(params) + [limit, offset],
            ).fetchall()

            return {"items": [_row_to_note(r) for r in rows], "total": total}
        finally:
            con.close()

    @router.get("/api/notes/summary")
    def summary(user=Depends(current_user)):
        con = db.connect()
        try:
            total = con.execute("SELECT COUNT(*) AS c FROM notes").fetchone()["c"]
            pinned = con.execute(
                "SELECT COUNT(*) AS c FROM notes WHERE pinned = 1"
            ).fetchone()["c"]
            due_today = con.execute(
                "SELECT COUNT(*) AS c FROM notes WHERE follow_up = date('now') AND done = 0"
            ).fetchone()["c"]
            overdue = con.execute(
                "SELECT COUNT(*) AS c FROM notes WHERE follow_up < date('now') AND done = 0"
            ).fetchone()["c"]
            upcoming = con.execute(
                "SELECT COUNT(*) AS c FROM notes "
                "WHERE follow_up > date('now') AND follow_up <= date('now','+7 days') AND done = 0"
            ).fetchone()["c"]

            counts = {}
            for r in con.execute("SELECT tags FROM notes WHERE tags != ''").fetchall():
                for t in (r["tags"] or "").split(","):
                    if t:
                        counts[t] = counts.get(t, 0) + 1
            top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:20]

            return {
                "total": int(total),
                "pinned": int(pinned),
                "due_today": int(due_today),
                "overdue": int(overdue),
                "upcoming": int(upcoming),
                "tags": [{"tag": t, "count": c} for t, c in top],
            }
        finally:
            con.close()

    @router.get("/api/notes/export.csv")
    def export_csv(
        q: Optional[str] = None,
        entity_type: Optional[str] = None,
        entity_id: Optional[str] = None,
        tag: Optional[str] = None,
        pinned: Optional[bool] = None,
        done: Optional[bool] = None,
        due: Optional[str] = None,
        author: Optional[str] = None,
        user=Depends(current_user),
    ):
        con = db.connect()
        try:
            clauses, params = _build_filters(
                q, entity_type, entity_id, tag, pinned, done, due, author, user["username"]
            )
            where_sql = ""
            if clauses:
                where_sql = " WHERE " + " AND ".join(clauses)

            rows = con.execute(
                "SELECT id, author, title, body, entity_type, entity_id, tags, pinned, "
                "follow_up, done, created_at, updated_at FROM notes"
                + where_sql
                + " ORDER BY pinned DESC, updated_at DESC LIMIT 5000",
                params,
            ).fetchall()

            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(
                [
                    "id",
                    "author",
                    "title",
                    "body",
                    "entity_type",
                    "entity_id",
                    "tags",
                    "pinned",
                    "follow_up",
                    "done",
                    "created_at",
                    "updated_at",
                ]
            )
            for r in rows:
                writer.writerow(
                    [
                        _csv_cell(r["id"]),
                        _csv_cell(r["author"]),
                        _csv_cell(r["title"]),
                        _csv_cell(r["body"]),
                        _csv_cell(r["entity_type"]),
                        _csv_cell(r["entity_id"]),
                        _csv_cell(r["tags"]),
                        "1" if r["pinned"] else "0",
                        _csv_cell(r["follow_up"]),
                        "1" if r["done"] else "0",
                        _csv_cell(r["created_at"]),
                        _csv_cell(r["updated_at"]),
                    ]
                )

            return Response(
                content=buf.getvalue(),
                media_type="text/csv",
                headers={"Content-Disposition": 'attachment; filename="notes.csv"'},
            )
        finally:
            con.close()

    @router.get("/api/notes/{note_id}")
    def get_note(note_id: int, user=Depends(current_user)):
        con = db.connect()
        try:
            row = con.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="note not found")
            return _row_to_note(row)
        finally:
            con.close()

    @router.post("/api/notes", status_code=201)
    def create_note(payload: NoteCreate, user=Depends(current_user)):
        con = db.connect()
        try:
            cur = con.execute(
                "INSERT INTO notes(author, title, body, entity_type, entity_id, tags, "
                "pinned, follow_up, done) VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    user["username"],
                    payload.title,
                    payload.body,
                    payload.entity_type,
                    payload.entity_id,
                    ",".join(payload.tags),
                    1 if payload.pinned else 0,
                    payload.follow_up,
                    1 if payload.done else 0,
                ),
            )
            con.commit()
            note_id = cur.lastrowid
            db.audit(con, user["username"], "note_create", f"note:{note_id}")
            row = con.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
            return _row_to_note(row)
        finally:
            con.close()

    @router.patch("/api/notes/{note_id}")
    def update_note(note_id: int, payload: NoteUpdate, user=Depends(current_user)):
        con = db.connect()
        try:
            row = con.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="note not found")
            if row["author"] != user["username"] and user["role"] != "admin":
                raise HTTPException(status_code=403, detail="not allowed")

            data = payload.model_dump(exclude_unset=True)
            sets = []
            params = []
            for field, value in data.items():
                if value is None and field in NON_NULLABLE:
                    continue
                if field == "tags":
                    value = ",".join(value) if value is not None else ""
                elif field in ("pinned", "done"):
                    value = 1 if value else 0
                sets.append(f"{field} = ?")
                params.append(value)

            sets.append("updated_at = datetime('now')")
            params.append(note_id)

            con.execute(
                "UPDATE notes SET " + ", ".join(sets) + " WHERE id = ?", params
            )
            con.commit()
            db.audit(con, user["username"], "note_update", f"note:{note_id}")

            row = con.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
            return _row_to_note(row)
        finally:
            con.close()

    @router.delete("/api/notes/{note_id}")
    def delete_note(note_id: int, user=Depends(current_user)):
        con = db.connect()
        try:
            row = con.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="note not found")
            if row["author"] != user["username"] and user["role"] != "admin":
                raise HTTPException(status_code=403, detail="not allowed")

            con.execute("DELETE FROM notes WHERE id = ?", (note_id,))
            con.commit()
            db.audit(con, user["username"], "note_delete", f"note:{note_id}")
            return {"ok": True}
        finally:
            con.close()

    return router

