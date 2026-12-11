# Changelog

## v0.3.1 (2026-12-11)
- Added Vite/React/Tailwind project files so `frontend/` runs with `npm install && npm run dev`.
- `main.jsx` now serves both UIs: `/` = App.jsx, `/#live` = Live.jsx (no import swapping needed).
- Added `.gitignore` (keeps `data/`, venv, node_modules and secrets out of git), `start-dispatch.bat`, README.

### Test results (run in a clean Linux environment)
- Backend installs, `python db.py` creates the database, `uvicorn main:app` starts.
- All 37 routes respond after login; none returns a 500 error.
- `App.jsx` and `Live.jsx` both build with Vite.

### Known gaps found in testing
- No API to **create** loads, trucks, invoices or outreach contacts, so those tables can only be filled by scripts.
- No update or delete endpoints for most records.
- No change-password endpoint.
- `App.jsx` still runs on built-in sample data; only `Live.jsx` talks to the backend.

## v0.3 (2026-12-10): Merlin, Qwen 4 Max
- `backend/main.py`, `db.py`, `schema.sql`, `requirements.txt`, `frontend/src/Live.jsx`.

## v0.2: Merlin, Qwen 4 Max
- Enterprise v2.0 UI (`frontend/src/App.jsx`).
