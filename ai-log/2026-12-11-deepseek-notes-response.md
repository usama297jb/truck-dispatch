=== FILE: backend/notes.py ===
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

=== FILE: frontend/src/NotesPanel.jsx ===
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Plus,
  Search,
  Pin,
  Trash2,
  Download,
  X,
  Mic,
  Clock,
  AlertTriangle,
  FileText,
  Loader2,
  User,
  Filter,
  Type,
} from 'lucide-react';

const API = import.meta.env.VITE_API_URL ?? '';

const ENTITY_TYPES = ['general', 'load', 'truck', 'broker', 'carrier', 'outreach', 'call'];

function todayISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function relativeTime(iso) {
  if (!iso) return '';
  const then = new Date(iso.replace(' ', 'T') + 'Z').getTime();
  if (isNaN(then)) return iso;
  const diff = Math.floor((Date.now() - then) / 1000);
  if (diff < 45) return 'just now';
  if (diff < 90) return '1m ago';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 7200) return '1h ago';
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 172800) return 'yesterday';
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(then).toLocaleDateString();
}

function entityLabel(note) {
  if (!note.entity_type || note.entity_type === 'general') return null;
  const t = note.entity_type.charAt(0).toUpperCase() + note.entity_type.slice(1);
  return note.entity_id ? `${t} ${note.entity_id}` : t;
}

function snapshot(d) {
  return JSON.stringify({
    title: d.title,
    body: d.body,
    entity_type: d.entity_type,
    entity_id: d.entity_id,
    tags: d.tags,
    pinned: d.pinned,
    follow_up: d.follow_up,
    done: d.done,
  });
}

function saveStateLabel(s) {
  if (s === 'saving') return 'Saving…';
  if (s === 'saved') return 'Saved';
  return '';
}

function NoteRow({ note, active, onClick }) {
  const title = note.title || (note.body || '').split('\n')[0] || '(untitled)';
  const today = todayISO();
  const isOverdue = note.follow_up && !note.done && note.follow_up < today;
  const isToday = note.follow_up && !note.done && note.follow_up === today;
  const entity = entityLabel(note);
  return (
    <button
      onClick={() => onClick(note)}
      className={`w-full text-left px-3 py-2.5 border-b border-neutral-800/60 ${
        active ? 'bg-amber-500/10' : 'hover:bg-neutral-900'
      }`}
    >
      <div className="flex items-center gap-1">
        {note.pinned && <Pin className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
        <span className="font-medium truncate text-sm">{title}</span>
      </div>
      {entity && <div className="text-xs text-neutral-400 mt-0.5">{entity}</div>}
      {note.tags.length > 0 && (
        <div className="flex items-center gap-1 mt-1 flex-wrap">
          {note.tags.slice(0, 4).map((t) => (
            <span
              key={t}
              className="text-[10px] px-1.5 py-0.5 rounded-full bg-neutral-800 text-neutral-300"
            >
              {t}
            </span>
          ))}
        </div>
      )}
      <div className="flex items-center justify-between mt-1 text-[11px] text-neutral-500 gap-2">
        <span className="truncate">{note.author}</span>
        <span className="flex items-center gap-2 shrink-0">
          {note.follow_up && (
            <span className={isOverdue ? 'text-red-400' : isToday ? 'text-amber-400' : ''}>
              {note.follow_up}
            </span>
          )}
          <span>{relativeTime(note.updated_at)}</span>
        </span>
      </div>
    </button>
  );
}

export default function NotesPanel() {
  const [token, setToken] = useState(null);
  const [me, setMe] = useState(null);

  const [loginUser, setLoginUser] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginErr, setLoginErr] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [entityType, setEntityType] = useState('');
  const [entityId, setEntityId] = useState('');
  const [tag, setTag] = useState('');
  const [quick, setQuick] = useState('all');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [summary, setSummary] = useState(null);
  const [mineCount, setMineCount] = useState(null);

  const [selectedId, setSelectedId] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saveState, setSaveState] = useState('idle');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [mono, setMono] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [interim, setInterim] = useState('');
  const [listening, setListening] = useState(false);

  const lastSavedRef = useRef(null);
  const autosaveTimer = useRef(null);
  const recogRef = useRef(null);
  const PAGE = 50;

  const SR =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  const doLogout = useCallback(() => {
    setToken(null);
    setMe(null);
    setItems([]);
    setSelectedId(null);
    setDraft(null);
  }, []);

  const authFetch = useCallback(
    async (path, opts = {}) => {
      const headers = { ...(opts.headers || {}) };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      const res = await fetch(API + path, { ...opts, headers });
      if (res.status === 401) {
        doLogout();
        throw new Error('unauthorized');
      }
      return res;
    },
    [token, doLogout]
  );

  useEffect(() => {
    const t = setTimeout(() => setQ(qInput), 300);
    return () => clearTimeout(t);
  }, [qInput]);

  useEffect(() => {
    if (!token) {
      setMe(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(API + '/api/me', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          if (!cancelled) doLogout();
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setMe(data);
      } catch (e) {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, doLogout]);

  useEffect(() => {
    const h = window.location.hash;
    if (!h.startsWith('#notes')) return;
    const qi = h.indexOf('?');
    if (qi === -1) return;
    const params = new URLSearchParams(h.slice(qi + 1));
    const et = params.get('entity_type') || '';
    const eid = params.get('entity_id') || '';
    if (et) setEntityType(et);
    if (eid) setEntityId(eid);
  }, []);

  const listQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (entityType) p.set('entity_type', entityType);
    if (entityId) p.set('entity_id', entityId);
    if (tag) p.set('tag', tag);
    if (quick === 'pinned') p.set('pinned', 'true');
    if (quick === 'today') p.set('due', 'today');
    if (quick === 'overdue') p.set('due', 'overdue');
    if (quick === 'upcoming') p.set('due', 'upcoming');
    if (quick === 'mine') p.set('author', 'me');
    p.set('limit', String(PAGE));
    return p;
  }, [q, entityType, entityId, tag, quick]);

  const loadSummary = useCallback(async () => {
    if (!token) return;
    try {
      const res = await authFetch('/api/notes/summary');
      if (res.ok) setSummary(await res.json());
      const p = new URLSearchParams({ author: 'me', limit: '1' });
      const r2 = await authFetch('/api/notes?' + p.toString());
      if (r2.ok) {
        const d = await r2.json();
        setMineCount(d.total);
      }
    } catch (e) {
      /* ignore */
    }
  }, [token, authFetch]);

  const loadFirst = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const p = new URLSearchParams(listQuery);
      p.set('offset', '0');
      const res = await authFetch('/api/notes?' + p.toString());
      if (!res.ok) throw new Error('list failed');
      const data = await res.json();
      setItems(data.items);
      setTotal(data.total);
    } catch (e) {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [token, authFetch, listQuery]);

  useEffect(() => {
    loadFirst();
  }, [loadFirst]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  const loadMore = useCallback(async () => {
    if (!token || loadingMore || items.length >= total) return;
    setLoadingMore(true);
    try {
      const p = new URLSearchParams(listQuery);
      p.set('offset', String(items.length));
      const res = await authFetch('/api/notes?' + p.toString());
      if (!res.ok) return;
      const data = await res.json();
      setItems((prev) => [...prev, ...data.items]);
    } finally {
      setLoadingMore(false);
    }
  }, [token, loadingMore, items.length, total, listQuery, authFetch]);

  const selectNote = useCallback((note) => {
    const d = {
      title: note.title || '',
      body: note.body || '',
      entity_type: note.entity_type || 'general',
      entity_id: note.entity_id || '',
      tags: note.tags || [],
      pinned: !!note.pinned,
      follow_up: note.follow_up || '',
      done: !!note.done,
      author: note.author,
      created_at: note.created_at,
      updated_at: note.updated_at,
    };
    setSelectedId(note.id);
    setDraft(d);
    lastSavedRef.current = snapshot(d);
    setSaveState('idle');
    setTagInput('');
    setConfirmDelete(false);
  }, []);

  const newNote = useCallback(() => {
    const d = {
      title: '',
      body: '',
      entity_type: entityType || 'general',
      entity_id: entityId || '',
      tags: [],
      pinned: false,
      follow_up: '',
      done: false,
    };
    setSelectedId('new');
    setDraft(d);
    lastSavedRef.current = null;
    setSaveState('idle');
    setTagInput('');
    setConfirmDelete(false);
  }, [entityType, entityId]);

  const editable = useMemo(() => {
    if (!draft) return false;
    if (selectedId === 'new') return true;
    if (!me) return false;
    return draft.author === me.username || me.role === 'admin';
  }, [draft, selectedId, me]);

  const savePatch = useCallback(async () => {
    if (!draft || selectedId === 'new' || selectedId == null) return;
    setSaveState('saving');
    const body = {
      title: draft.title,
      body: draft.body,
      entity_type: draft.entity_type,
      entity_id: draft.entity_id || null,
      tags: draft.tags,
      pinned: !!draft.pinned,
      follow_up: draft.follow_up || null,
      done: !!draft.done,
    };
    try {
      const res = await authFetch('/api/notes/' + selectedId, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setSaveState('idle');
        return;
      }
      const note = await res.json();
      lastSavedRef.current = snapshot(draft);
      setDraft((d) =>
        d ? { ...d, updated_at: note.updated_at, author: note.author, created_at: note.created_at } : d
      );
      setSaveState('saved');
      setItems((prev) => prev.map((it) => (it.id === note.id ? note : it)));
      loadSummary();
    } catch (e) {
      setSaveState('idle');
    }
  }, [draft, selectedId, authFetch, loadSummary]);

  const saveNew = useCallback(async () => {
    if (!draft || selectedId !== 'new') return;
    setSaveState('saving');
    const body = {
      title: draft.title,
      body: draft.body,
      entity_type: draft.entity_type,
      entity_id: draft.entity_id || null,
      tags: draft.tags,
      pinned: !!draft.pinned,
      follow_up: draft.follow_up || null,
      done: !!draft.done,
    };
    try {
      const res = await authFetch('/api/notes', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setSaveState('idle');
        return;
      }
      const note = await res.json();
      const nd = {
        ...note,
        entity_id: note.entity_id || '',
        follow_up: note.follow_up || '',
      };
      setSelectedId(note.id);
      setDraft(nd);
      lastSavedRef.current = snapshot(nd);
      setSaveState('saved');
      setItems((prev) => [note, ...prev]);
      setTotal((t) => t + 1);
      loadSummary();
    } catch (e) {
      setSaveState('idle');
    }
  }, [draft, selectedId, authFetch, loadSummary]);

  useEffect(() => {
    if (selectedId === 'new' || selectedId == null || !draft || !editable) return;
    const snap = snapshot(draft);
    if (snap === lastSavedRef.current) return;
    clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      savePatch();
    }, 800);
    return () => clearTimeout(autosaveTimer.current);
  }, [draft, selectedId, editable]);

  useEffect(() => {
    function onKey(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (selectedId === 'new') saveNew();
        else if (selectedId != null) savePatch();
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        newNote();
      } else if (e.key === 'Escape') {
        if (typeof window !== 'undefined' && window.innerWidth < 1024) {
          setSelectedId(null);
          setDraft(null);
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, saveNew, savePatch, newNote]);

  useEffect(() => {
    return () => {
      if (recogRef.current) {
        try {
          recogRef.current.stop();
        } catch (e) {
          /* ignore */
        }
      }
    };
  }, []);

  async function submitLogin(e) {
    e.preventDefault();
    setLoginBusy(true);
    setLoginErr('');
    try {
      const res = await fetch(API + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUser, password: loginPass }),
      });
      if (!res.ok) {
        setLoginErr('Invalid credentials');
        return;
      }
      const data = await res.json();
      setToken(data.token);
      setLoginPass('');
    } catch (e) {
      setLoginErr('Network error');
    } finally {
      setLoginBusy(false);
    }
  }

  async function doDelete() {
    if (selectedId == null || selectedId === 'new') return;
    try {
      const res = await authFetch('/api/notes/' + selectedId, { method: 'DELETE' });
      if (res.ok) {
        setItems((prev) => prev.filter((it) => it.id !== selectedId));
        setTotal((t) => Math.max(0, t - 1));
        setSelectedId(null);
        setDraft(null);
        setConfirmDelete(false);
        loadSummary();
      }
    } catch (e) {
      /* ignore */
    }
  }

  async function exportCsv() {
    try {
      const p = new URLSearchParams(listQuery);
      p.delete('limit');
      const res = await authFetch('/api/notes/export.csv?' + p.toString());
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'notes.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      /* ignore */
    }
  }

  function addTag(raw) {
    const t = raw.trim().toLowerCase();
    if (!t) return;
    if (!/^[A-Za-z0-9 _-]+$/.test(t)) return;
    if (t.length > 30) return;
    setDraft((d) => {
      if (!d) return d;
      if (d.tags.includes(t)) return d;
      if (d.tags.length >= 10) return d;
      return { ...d, tags: [...d.tags, t] };
    });
    setTagInput('');
  }

  function onTagKey(e) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag(tagInput);
    } else if (e.key === 'Backspace' && !tagInput) {
      setDraft((d) => (d && d.tags.length ? { ...d, tags: d.tags.slice(0, -1) } : d));
    }
  }

  function toggleDictate() {
    if (!SR) return;
    if (listening) {
      try {
        recogRef.current && recogRef.current.stop();
      } catch (e) {
        /* ignore */
      }
      return;
    }
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    rec.onresult = (ev) => {
      let finalText = '';
      let interimText = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interimText += r[0].transcript;
      }
      if (finalText) {
        setDraft((d) =>
          d ? { ...d, body: (d.body ? d.body + ' ' : '') + finalText.trim() } : d
        );
      }
      setInterim(interimText);
    };
    rec.onerror = () => {
      setListening(false);
      setInterim('');
    };
    rec.onend = () => {
      setListening(false);
      setInterim('');
    };
    try {
      rec.start();
      recogRef.current = rec;
      setListening(true);
    } catch (e) {
      setListening(false);
    }
  }

  if (!token) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-4">
        <form
          onSubmit={submitLogin}
          className="w-full max-w-sm bg-neutral-900 border border-neutral-800 rounded-2xl p-6 space-y-4"
        >
          <div className="flex items-center gap-2">
            <FileText className="w-6 h-6 text-amber-500" />
            <h1 className="text-lg font-semibold">Dispatch Desk — Team Notes</h1>
          </div>
          <div>
            <label className="block text-sm text-neutral-400 mb-1">Username</label>
            <input
              value={loginUser}
              onChange={(e) => setLoginUser(e.target.value)}
              autoFocus
              className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 outline-none focus:border-amber-500"
            />
          </div>
          <div>
            <label className="block text-sm text-neutral-400 mb-1">Password</label>
            <input
              type="password"
              value={loginPass}
              onChange={(e) => setLoginPass(e.target.value)}
              className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 outline-none focus:border-amber-500"
            />
          </div>
          {loginErr && <div className="text-red-400 text-sm">{loginErr}</div>}
          <button
            type="submit"
            disabled={loginBusy}
            className="w-full bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold rounded-lg py-2 disabled:opacity-50"
          >
            {loginBusy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    );
  }

  const quickFilters = [
    { key: 'all', label: 'All', icon: <FileText className="w-4 h-4" />, count: summary?.total ?? '—' },
    { key: 'pinned', label: 'Pinned', icon: <Pin className="w-4 h-4" />, count: summary?.pinned ?? '—' },
    { key: 'today', label: 'Due today', icon: <Clock className="w-4 h-4" />, count: summary?.due_today ?? '—' },
    { key: 'overdue', label: 'Overdue', icon: <AlertTriangle className="w-4 h-4" />, count: summary?.overdue ?? '—' },
    { key: 'upcoming', label: 'Upcoming', icon: <Clock className="w-4 h-4" />, count: summary?.upcoming ?? '—' },
    { key: 'mine', label: 'Mine', icon: <User className="w-4 h-4" />, count: mineCount ?? '—' },
  ];

  const today = todayISO();
  const draftOverdue = draft?.follow_up && draft.follow_up < today && !draft.done;
  const draftToday = draft?.follow_up && draft.follow_up === today && !draft.done;

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col">
      <header className="flex items-center justify-between px-3 py-2 border-b border-neutral-800 shrink-0">
        <div className="flex items-center gap-2">
          <button
            className="lg:hidden p-1 text-neutral-400"
            onClick={() => setSidebarOpen(true)}
            aria-label="Filters"
          >
            <Filter className="w-5 h-5" />
          </button>
          <FileText className="w-5 h-5 text-amber-500" />
          <span className="font-semibold">Team Notes</span>
        </div>
        <div className="text-xs text-neutral-400 truncate max-w-[40vw]">
          {me ? `${me.username} · ${me.role}` : ''}
        </div>
      </header>

      <div className="flex flex-1 min-h-0 relative">
        {sidebarOpen && (
          <div
            className="lg:hidden fixed inset-0 z-30 bg-black/60"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        <aside
          className={`${
            sidebarOpen ? 'translate-x-0' : '-translate-x-full'
          } lg:translate-x-0 fixed lg:static z-40 lg:z-auto top-0 left-0 h-full lg:h-auto w-72 lg:w-64 shrink-0 bg-neutral-950 border-r border-neutral-800 transition-transform overflow-y-auto`}
        >
          <div className="p-3 space-y-3">
            <button
              onClick={() => {
                newNote();
                setSidebarOpen(false);
              }}
              className="w-full flex items-center justify-center gap-2 bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold rounded-lg py-2"
            >
              <Plus className="w-4 h-4" /> New note
            </button>

            <div className="relative">
              <Search className="w-4 h-4 absolute left-2 top-2.5 text-neutral-500" />
              <input
                value={qInput}
                onChange={(e) => setQInput(e.target.value)}
                placeholder="Search…"
                className="w-full bg-neutral-900 border border-neutral-800 rounded-lg pl-8 pr-2 py-2 text-sm outline-none focus:border-amber-500"
              />
            </div>

            <div className="space-y-0.5">
              {quickFilters.map((f) => (
                <button
                  key={f.key}
                  onClick={() => {
                    setQuick(f.key);
                    setSidebarOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-sm ${
                    quick === f.key
                      ? 'bg-amber-500/15 text-amber-400'
                      : 'hover:bg-neutral-900 text-neutral-300'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {f.icon}
                    {f.label}
                  </span>
                  <span className="text-xs text-neutral-500">{f.count}</span>
                </button>
              ))}
            </div>

            <div>
              <label className="block text-xs uppercase text-neutral-500 mb-1">Entity type</label>
              <select
                value={entityType}
                onChange={(e) => setEntityType(e.target.value)}
                className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500"
              >
                <option value="">All</option>
                {ENTITY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              {entityId && (
                <div className="mt-1 text-xs text-neutral-400 flex items-center justify-between">
                  <span className="truncate">ID: {entityId}</span>
                  <button onClick={() => setEntityId('')} className="p-0.5">
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>

            {summary?.tags?.length > 0 && (
              <div>
                <label className="block text-xs uppercase text-neutral-500 mb-1">Tags</label>
                <div className="flex flex-wrap gap-1">
                  {summary.tags.map(({ tag: t, count }) => (
                    <button
                      key={t}
                      onClick={() => setTag(tag === t ? '' : t)}
                      className={`px-2 py-0.5 rounded-full text-xs ${
                        tag === t
                          ? 'bg-amber-500 text-neutral-950'
                          : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
                      }`}
                    >
                      {t} <span className="opacity-60">{count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <button
              onClick={exportCsv}
              className="w-full flex items-center justify-center gap-2 border border-neutral-800 hover:border-amber-500 rounded-lg py-2 text-sm"
            >
              <Download className="w-4 h-4" /> Export CSV
            </button>
          </div>
        </aside>

        <div
          className={`w-full lg:w-80 xl:w-96 shrink-0 border-r border-neutral-800 flex-col min-h-0 ${
            selectedId != null ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="px-3 py-2 border-b border-neutral-800 flex items-center justify-between text-sm text-neutral-400 shrink-0">
            <span>
              {total} note{total === 1 ? '' : 's'}
            </span>
            {loading && <Loader2 className="w-4 h-4 animate-spin text-amber-500" />}
          </div>
          <div className="flex-1 overflow-y-auto">
            {items.map((n) => (
              <NoteRow
                key={n.id}
                note={n}
                active={selectedId === n.id}
                onClick={selectNote}
              />
            ))}
            {items.length === 0 && !loading && (
              <div className="p-6 text-neutral-500 text-sm">No notes yet.</div>
            )}
            {items.length < total && (
              <button
                onClick={loadMore}
                disabled={loadingMore}
                className="w-full py-3 text-amber-500 text-sm hover:bg-neutral-900 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />} Load more
              </button>
            )}
          </div>
        </div>

        <div
          className={`flex-1 flex-col min-w-0 min-h-0 ${
            selectedId == null ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {!draft && (
            <div className="flex-1 flex items-center justify-center text-neutral-500 text-sm px-6 text-center">
              Select a note or create a new one.
            </div>
          )}

          {draft && (
            <div className="flex flex-col h-full min-h-0">
              <div className="flex items-center justify-between px-3 py-2 border-b border-neutral-800 gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    className="lg:hidden p-1 text-neutral-400"
                    onClick={() => {
                      setSelectedId(null);
                      setDraft(null);
                    }}
                  >
                    <X className="w-5 h-5" />
                  </button>
                  <span className="text-sm text-neutral-400 truncate">
                    {selectedId === 'new' ? 'New note' : `By ${draft.author || '—'}`}
                  </span>
                  {selectedId !== 'new' && (
                    <span className="text-xs text-amber-500">{saveStateLabel(saveState)}</span>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {SR && editable && (
                    <button
                      onClick={toggleDictate}
                      title="Dictate"
                      className={`p-1.5 rounded-lg ${
                        listening ? 'text-red-400 bg-red-500/10' : 'text-neutral-400 hover:text-amber-400'
                      }`}
                    >
                      <Mic className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    onClick={() => setMono((m) => !m)}
                    title="Monospace"
                    className={`p-1.5 rounded-lg ${
                      mono ? 'text-amber-400 bg-amber-500/10' : 'text-neutral-400 hover:text-amber-400'
                    }`}
                  >
                    <Type className="w-4 h-4" />
                  </button>
                  {selectedId !== 'new' && editable && (
                    <>
                      {confirmDelete ? (
                        <span className="flex items-center gap-1">
                          <button
                            onClick={doDelete}
                            className="text-red-400 text-xs px-2 py-1 rounded border border-red-500/40"
                          >
                            Confirm
                          </button>
                          <button
                            onClick={() => setConfirmDelete(false)}
                            className="text-neutral-400 text-xs px-2 py-1"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          onClick={() => setConfirmDelete(true)}
                          className="p-1.5 text-neutral-400 hover:text-red-400"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </>
                  )}
                  {selectedId === 'new' ? (
                    <button
                      onClick={saveNew}
                      className="bg-amber-500 hover:bg-amber-400 text-neutral-950 text-sm font-semibold px-3 py-1 rounded-lg"
                    >
                      Save
                    </button>
                  ) : (
                    editable && (
                      <button
                        onClick={savePatch}
                        className="bg-amber-500 hover:bg-amber-400 text-neutral-950 text-sm font-semibold px-3 py-1 rounded-lg"
                      >
                        Save
                      </button>
                    )
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                {!editable && (
                  <div className="text-xs text-amber-500 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                    Only the author or an admin can edit
                  </div>
                )}

                <input
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  placeholder="Title"
                  maxLength={200}
                  disabled={!editable}
                  className="w-full bg-transparent text-lg font-semibold outline-none placeholder-neutral-600 border-b border-neutral-800 pb-2 disabled:opacity-70"
                />

                <div className="flex flex-wrap gap-2">
                  <select
                    value={draft.entity_type}
                    onChange={(e) => setDraft({ ...draft, entity_type: e.target.value })}
                    disabled={!editable}
                    className="bg-neutral-900 border border-neutral-800 rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500 disabled:opacity-70"
                  >
                    {ENTITY_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <input
                    value={draft.entity_id}
                    onChange={(e) => setDraft({ ...draft, entity_id: e.target.value })}
                    placeholder="Entity ID (e.g. LD-8841)"
                    maxLength={64}
                    disabled={!editable}
                    className="bg-neutral-900 border border-neutral-800 rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500 disabled:opacity-70 flex-1 min-w-[10rem]"
                  />
                  <input
                    type="date"
                    value={draft.follow_up}
                    onChange={(e) => setDraft({ ...draft, follow_up: e.target.value })}
                    disabled={!editable}
                    className={`bg-neutral-900 border rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500 disabled:opacity-70 ${
                      draftOverdue
                        ? 'border-red-500/50 text-red-400'
                        : draftToday
                        ? 'border-amber-500/50 text-amber-400'
                        : 'border-neutral-800'
                    }`}
                  />
                </div>

                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!draft.pinned}
                      onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })}
                      disabled={!editable}
                      className="accent-amber-500"
                    />
                    <Pin className="w-4 h-4" /> Pin
                  </label>
                  <label className="flex items-center gap-1.5 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!draft.done}
                      onChange={(e) => setDraft({ ...draft, done: e.target.checked })}
                      disabled={!editable}
                      className="accent-amber-500"
                    />
                    Done
                  </label>
                </div>

                <textarea
                  value={draft.body}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  readOnly={!editable}
                  placeholder="Write your note…"
                  className={`w-full min-h-[300px] bg-neutral-900 border border-neutral-800 rounded-lg p-3 outline-none focus:border-amber-500 resize-y ${
                    mono ? 'font-mono text-sm' : ''
                  }`}
                />
                {interim && (
                  <div className="text-neutral-500 italic text-sm -mt-2 px-1">{interim}</div>
                )}

                <div>
                  <div className="flex flex-wrap gap-1 mb-1">
                    {draft.tags.map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-neutral-800 text-neutral-200"
                      >
                        {t}
                        {editable && (
                          <button
                            onClick={() =>
                              setDraft({ ...draft, tags: draft.tags.filter((x) => x !== t) })
                            }
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  {editable && (
                    <input
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={onTagKey}
                      placeholder="Add tag and press Enter"
                      className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500"
                    />
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

=== FILE: backend/test_notes.py ===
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