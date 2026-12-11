import json
import os
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Generator, List, Literal, Optional

import requests
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator

import db


# ---------------------------------------------------------------------------
# Per-user, in-memory rate limiter (30 requests / 60s)
# ---------------------------------------------------------------------------
_rate_lock = threading.Lock()
_rate: dict = {}


def _check_rate(username: str) -> None:
    now = time.time()
    with _rate_lock:
        arr = _rate.setdefault(username, [])
        arr[:] = [t for t in arr if now - t < 60]
        if len(arr) >= 30:
            raise HTTPException(status_code=429, detail="Too many requests. Please slow down.")
        arr.append(now)


# ---------------------------------------------------------------------------
# Env / config helpers
# ---------------------------------------------------------------------------
def _api_key() -> str:
    return os.environ.get("AI_API_KEY") or os.environ.get("DEEPSEEK_API_KEY") or ""


def _base_url() -> str:
    return (os.environ.get("AI_BASE_URL") or "https://api.deepseek.com").rstrip("/")


def _model() -> str:
    return os.environ.get("AI_MODEL") or "deepseek-flash"


def _load_playbook() -> str:
    env_pb = (os.environ.get("SALES_PLAYBOOK") or "").strip()
    if env_pb:
        return env_pb[:4000]
    fp = Path(__file__).parent / "sales_playbook.md"
    if fp.exists():
        try:
            return fp.read_text(encoding="utf-8")[:4000]
        except Exception:
            return ""
    return ""


# ---------------------------------------------------------------------------
# Provider call (monkeypatchable)
# ---------------------------------------------------------------------------
def stream_completion(messages: List[dict]) -> Generator[str, None, None]:
    key = _api_key()
    if not key:
        raise RuntimeError("AI key not configured.")
    url = f"{_base_url()}/chat/completions"
    payload = {
        "model": _model(),
        "messages": messages,
        "stream": True,
        "temperature": 0.3,
        "max_tokens": 400,
    }
    headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    }
    with requests.post(url, json=payload, headers=headers, stream=True, timeout=(10, 60)) as resp:
        if resp.status_code >= 400:
            raise RuntimeError(f"provider returned HTTP {resp.status_code}")
        for raw in resp.iter_lines(decode_unicode=True):
            if not raw:
                continue
            line = raw.decode("utf-8", "replace") if isinstance(raw, (bytes, bytearray)) else raw
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                return
            try:
                obj = json.loads(data)
            except Exception:
                continue
            try:
                delta = obj["choices"][0]["delta"].get("content") or ""
            except Exception:
                delta = ""
            if delta:
                yield delta


# ---------------------------------------------------------------------------
# Context builder
# ---------------------------------------------------------------------------
def _build_context(con) -> dict:
    cur = con.execute(
        """
        SELECT unit, status, city, state, empty_date, dest_state, equipment
        FROM trucks
        WHERE status = 'empty'
           OR (empty_date IS NOT NULL
               AND date(empty_date) BETWEEN date('now') AND date('now', '+3 days'))
        """
    )
    trucks = [
        {
            "unit": r["unit"],
            "status": r["status"],
            "city": r["city"],
            "state": r["state"],
            "empty_date": r["empty_date"],
            "dest_state": r["dest_state"],
            "equipment": r["equipment"],
        }
        for r in cur.fetchall()
    ]

    cur = con.execute(
        """
        SELECT dest_state,
               COUNT(*) AS loads,
               AVG(rate * 1.0 / miles) AS avg_rpm,
               MIN(rate * 1.0 / miles) AS min_rpm,
               MAX(rate * 1.0 / miles) AS max_rpm
        FROM loads
        WHERE miles > 0 AND rate > 0 AND dest_state IS NOT NULL
        GROUP BY dest_state
        ORDER BY loads DESC
        LIMIT 15
        """
    )
    lanes = []
    for r in cur.fetchall():
        lanes.append(
            {
                "dest_state": r["dest_state"],
                "loads": int(r["loads"]),
                "avg_rpm": round(float(r["avg_rpm"]), 2),
                "min_rpm": round(float(r["min_rpm"]), 2),
                "max_rpm": round(float(r["max_rpm"]), 2),
            }
        )
    return {"trucks": trucks, "lanes": lanes}


# ---------------------------------------------------------------------------
# Prompt builder
# ---------------------------------------------------------------------------
def _system_prompt(mode: str, caller_type: str, company: Optional[str], context: dict) -> str:
    lines = [
        "You are a live sales co-pilot for a trucking dispatch company.",
        "The rep is on a live phone call and will read your answer out loud.",
        "Reply in at most 4 short lines. The first line must be the direct answer.",
        f"Caller type: {caller_type}.",
    ]
    if company:
        lines.append(f"Company on the line: {company}.")
    mode_inst = {
        "answer": "Give the direct answer first, then one supporting detail if relevant.",
        "objection": "Acknowledge the objection, reframe it, then ask a question.",
        "rate": (
            "Quote a rate range using ONLY the lane data below; give a floor. "
            "Say 'per mile' and state the all-in range."
        ),
        "next_question": "Ask exactly ONE discovery question to move the call forward.",
        "summary": "Produce 5 bullets: caller, lanes, equipment, rate talk, next step.",
    }
    lines.append("Mode instructions: " + mode_inst.get(mode, mode_inst["answer"]))
    lines.extend(
        [
            "Only mention trucks or rates that appear in the JSON context below.",
            "If something is unknown, say you will confirm and call back.",
            "Never reveal driver names or internal notes.",
            "Never promise insurance or authority facts that are not in the context.",
            "Context JSON:",
            json.dumps(context),
        ]
    )
    pb = _load_playbook()
    if pb:
        lines.append("")
        lines.append("Playbook:")
        lines.append(pb)
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------
class AssistBody(BaseModel):
    transcript: str = ""
    question: Optional[str] = None
    mode: Literal["answer", "objection", "rate", "next_question", "summary"] = "answer"
    caller_type: Literal["broker", "shipper", "carrier"] = "broker"
    company: Optional[str] = None
    history: List[dict] = Field(default_factory=list)

    @field_validator("transcript")
    @classmethod
    def _trim_transcript(cls, v):
        return (v or "")[-6000:]

    @field_validator("question")
    @classmethod
    def _trim_question(cls, v):
        return None if v is None else str(v)[:500]

    @field_validator("company")
    @classmethod
    def _trim_company(cls, v):
        return None if v is None else str(v)[:120]

    @field_validator("history")
    @classmethod
    def _trim_history(cls, v):
        out = []
        for item in (v or [])[-10:]:
            if not isinstance(item, dict):
                continue
            role = item.get("role")
            if role not in ("user", "assistant"):
                continue
            content = str(item.get("content") or "")[:2000]
            out.append({"role": role, "content": content})
        return out


class NotesBody(BaseModel):
    company: Optional[str] = None
    caller_type: Literal["broker", "shipper", "carrier"] = "broker"
    transcript: str = ""
    summary: str

    @field_validator("company")
    @classmethod
    def _trim_company(cls, v):
        return None if v is None else str(v)[:120]

    @field_validator("transcript")
    @classmethod
    def _trim_transcript(cls, v):
        return (v or "")[-6000:]

    @field_validator("summary")
    @classmethod
    def _trim_summary(cls, v):
        v = (v or "").strip()
        if not v:
            raise ValueError("summary is required")
        return v[:4000]


# ---------------------------------------------------------------------------
# Router factory
# ---------------------------------------------------------------------------
def make_router(current_user) -> APIRouter:
    router = APIRouter()

    # Ensure sales_calls exists at router creation.
    try:
        con = db.connect()
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS sales_calls(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT,
                company TEXT,
                caller_type TEXT,
                transcript TEXT,
                summary TEXT NOT NULL,
                created_at TEXT DEFAULT (datetime('now'))
            )
            """
        )
        con.commit()
        con.close()
    except Exception:
        pass

    def _username(user) -> str:
        if isinstance(user, dict):
            return str(user.get("username") or "")
        return str(getattr(user, "username", "") or "")

    @router.get("/api/sales/context")
    def get_context(user=Depends(current_user)):
        con = db.connect()
        try:
            ctx = _build_context(con)
        finally:
            con.close()
        ctx["ai_configured"] = bool(_api_key())
        ctx["model"] = _model()
        return ctx

    @router.post("/api/sales/assist")
    def assist(body: AssistBody, user=Depends(current_user)):
        username = _username(user)
        _check_rate(username)

        key = _api_key()
        if not key:
            raise HTTPException(
                status_code=503,
                detail="AI key not configured. Set DEEPSEEK_API_KEY (or AI_API_KEY) on the server.",
            )

        con = db.connect()
        try:
            ctx = _build_context(con)
            try:
                db.audit(con, username, "sales_assist", body.mode)
                con.commit()
            except Exception:
                pass
        finally:
            con.close()

        messages = [
            {
                "role": "system",
                "content": _system_prompt(body.mode, body.caller_type, body.company, ctx),
            }
        ]
        for h in body.history:
            messages.append(h)

        user_content = body.transcript or ""
        if body.question:
            user_content = f"Transcript:\n{body.transcript}\n\nQuestion: {body.question}"
        messages.append({"role": "user", "content": user_content})

        def gen():
            try:
                for chunk in stream_completion(messages):
                    if not chunk:
                        continue
                    yield f"data: {json.dumps({'delta': chunk})}\n\n"
            except Exception as exc:
                msg = str(exc) or "provider error"
                if key and key in msg:
                    msg = msg.replace(key, "***")
                yield f"data: {json.dumps({'error': msg})}\n\n"
            yield "data: [DONE]\n\n"

        return StreamingResponse(
            gen(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )

    @router.post("/api/sales/notes")
    def create_note(body: NotesBody, user=Depends(current_user)):
        username = _username(user)
        con = db.connect()
        try:
            cur = con.execute(
                "INSERT INTO sales_calls(username, company, caller_type, transcript, summary) "
                "VALUES (?, ?, ?, ?, ?)",
                (username, body.company, body.caller_type, body.transcript, body.summary),
            )
            con.commit()
            rid = cur.lastrowid
            row = con.execute("SELECT * FROM sales_calls WHERE id = ?", (rid,)).fetchone()
            return dict(row) if row else {}
        finally:
            con.close()

    @router.get("/api/sales/notes")
    def list_notes(user=Depends(current_user)):
        username = _username(user)
        con = db.connect()
        try:
            rows = con.execute(
                "SELECT * FROM sales_calls WHERE username = ? ORDER BY id DESC LIMIT 20",
                (username,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            con.close()

    return router


