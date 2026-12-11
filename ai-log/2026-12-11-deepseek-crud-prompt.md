# Command sent to DeepSeek (chat.deepseek.com, Deep thinking on), 2026-12-11

Why: testing v0.3 showed the API cannot create, edit or delete loads, trucks,
invoices or outreach contacts, and has no change-password endpoint.

Asked for: a new `backend/crud.py` exposing `make_router(current_user, admin_only)`
(avoids a circular import with main.py), reusing `db.connect`, `db.hash_password`
and `db.audit`, against the existing table columns, plus `backend/test_crud.py`.
Requirements: Pydantic validation of status values, PATCH updates only sent fields
from a fixed column whitelist, parameterized SQL only, 404/409 handling,
admin-only deletes, audit log on every write.

Response: `2026-12-11-deepseek-crud-response.md` (raw, unedited).

Review by Claude: 4 of 5 tests passed as delivered. Fixed one bug (foreign-key
errors on outreach create were reported as 409 conflict; now 400) and the test
that referenced a company that does not exist.
