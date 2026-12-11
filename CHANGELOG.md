# Changelog

## v0.4 (2026-12-11): DeepSeek, reviewed by Claude
- New `backend/crud.py`: create / edit / delete for trucks, loads, invoices and
  outreach contacts, plus `POST /api/me/password`. Wired into `main.py` with
  `app.include_router(make_router(current_user, admin_only))`.
  - New routes: `POST /api/trucks`, `PATCH /api/trucks/{unit}/edit`, `DELETE /api/trucks/{unit}`,
    `POST|PATCH|DELETE /api/loads/...`, `POST|PATCH|DELETE /api/invoices/...`,
    `POST /api/outreach`, `DELETE /api/outreach/{oid}`, `POST /api/me/password`.
  - IDs auto-generated (`LD-####`, `INV-####`) when not given; deletes are admin-only;
    every write goes to the audit log.
- New `backend/test_crud.py` (pytest): 5 tests, all passing.
- Fix on review: foreign-key errors on outreach create now return 400, not 409.
- Prompt and raw DeepSeek answer saved in `ai-log/`.
- Run tests: `cd backend; pip install pytest httpx; python -m pytest -q test_crud.py`


## v0.3.1 (2026-12-11)
- Added Vite/React/Tailwind project files so `frontend/` runs with `npm install && npm run dev`.
- `main.jsx` now serves both UIs: `/` = App.jsx, `/#live` = Live.jsx (no import swapping needed).
- Added `.gitignore` (keeps `data/`, venv, node_modules and secrets out of git), `start-dispatch.bat`, README.

### Test results (run in a clean Linux environment)
- Backend installs, `python db.py` creates the database, `uvicorn main:app` starts.
- All 37 routes respond after login; none returns a 500 error.
- `App.jsx` and `Live.jsx` both build with Vite.

### Known gaps found in testing
- ~~No create/update/delete for loads, trucks, invoices, outreach; no change-password~~ (fixed in v0.4)
- `App.jsx` still runs on built-in sample data; only `Live.jsx` talks to the backend.

## v0.3 (2026-12-10): Merlin, Qwen 4 Max
- `backend/main.py`, `db.py`, `schema.sql`, `requirements.txt`, `frontend/src/Live.jsx`.

## v0.2: Merlin, Qwen 4 Max
- Enterprise v2.0 UI (`frontend/src/App.jsx`).
