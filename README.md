# Dispatch Desk

A truck dispatching console for a one-person dispatch business: FMCSA lead engine, outreach CRM, carrier intake, loads and trucks, detention, invoices, commissions, documents and compliance. Built web-first, to be wrapped in Tauri as a Windows desktop app later.

**Stack:** React + Vite + Tailwind (frontend), FastAPI + SQLite (backend).

## Project layout

```
dispatch-desk/
├── backend/
│   ├── main.py            FastAPI app: all module routes, script jobs, nightly backup
│   ├── db.py              SQLite connection, password hashing, backups (keeps last 14)
│   ├── schema.sql         All tables
│   ├── requirements.txt
│   └── scripts/           your existing scraper.py, followup_scheduler.py, profile_manager.py (not committed yet)
├── frontend/
│   ├── src/App.jsx        Full Dispatch Desk UI (sample data, 17 modules)
│   ├── src/Live.jsx       Login, Commissions, Documents, Jobs pages wired to the API
│   └── src/main.jsx       "/" shows App, "/#live" shows Live
├── data/                  created at runtime: crm.db, docs/, backups/ (never committed)
└── start-dispatch.bat     double-click launcher on Windows
```

## Run it on Windows (VS Code, PowerShell)

```powershell
# one time: backend
cd $HOME\Desktop\dispatch-desk\backend
python -m venv venv
.\venv\Scripts\Activate.ps1      # if blocked: Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
pip install -r requirements.txt
python db.py                     # creates data\crm.db and the default admin

# one time: frontend
cd ..\frontend
npm install

# every day: double-click start-dispatch.bat, or run in two terminals
uvicorn main:app --reload --port 8000    # in backend\ (API docs: http://localhost:8000/docs)
npm run dev                              # in frontend\ (UI: http://localhost:5173)
```

Default login: `admin` / `admin123`. Change it after first login.

## Version history

| Version | What changed | Source |
|---|---|---|
| v0.1 | 13-module web prototype | Merlin (Qwen 4 Max) |
| v0.2 | Enterprise UI: Analytics, Integrations, Team & Access, Audit & Security | Merlin (Qwen 4 Max) |
| v0.3 | Backend: FastAPI + SQLite, commissions, documents, daily backups, login | Merlin (Qwen 4 Max) |
| v0.3.1 | Repo scaffolding (Vite config, README, launcher); backend smoke-tested: 37 routes start, no 500s | Claude |
| v0.4 | Create/edit/delete for trucks, loads, invoices, outreach; change password; 5 passing tests | DeepSeek, reviewed by Claude |

AI prompts and raw answers are kept in `ai-log/`.

See `CHANGELOG.md` for details and known gaps.
