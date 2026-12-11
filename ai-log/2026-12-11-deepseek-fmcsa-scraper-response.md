=== FILE: backend/fmcsa_scrape.py ===
"""FMCSA new-carrier lead scraper for Dispatch Desk.

Standard library only. Pulls newly added, authorized-for-hire carriers from the
FMCSA Company Census File (Socrata SODA API), scores them, writes CSV exports
and optionally upserts them into the app's SQLite CRM database.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

DATASET_URL = "https://data.transportation.gov/resource/az4n-8mr2.json"
USER_AGENT = "DispatchDesk-FMCSA/1.0"
PAGE_SIZE = 1000
MAX_ROWS = 20000
MAX_RETRIES = 3
TIMEOUT = 30

SOURCE_FIELDS = [
    "dot_number",
    "legal_name",
    "dba_name",
    "add_date",
    "status_code",
    "classdef",
    "carrier_operation",
    "power_units",
    "truck_units",
    "total_drivers",
    "phy_street",
    "phy_city",
    "phy_state",
    "phy_zip",
    "carrier_mailing_state",
    "phone",
    "email_address",
    "mcs150_date",
    "hm_ind",
]

CSV_FIELDS = [
    "dot_number",
    "legal_name",
    "dba_name",
    "add_date",
    "auth_age_days",
    "phy_city",
    "phy_state",
    "phy_zip",
    "power_units",
    "total_drivers",
    "phone",
    "email",
    "carrier_operation",
    "score",
]

STATE_RE = re.compile(r"^[A-Z]{2}$")


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def clean(value) -> str:
    """Return a stripped string, never None."""
    if value is None:
        return ""
    return str(value).strip()


def to_int(value) -> int:
    """Best-effort integer conversion for string-typed SODA fields."""
    if value is None:
        return 0
    text = str(value).strip()
    if not text:
        return 0
    try:
        return int(float(text))
    except (TypeError, ValueError):
        return 0


def quote_soql(value) -> str:
    """Quote a SoQL string literal, doubling embedded single quotes."""
    return "'" + str(value).replace("'", "''") + "'"


def normalize_states(states) -> list:
    """Normalize and validate a list of US state codes (2 uppercase letters)."""
    result = []
    for raw in states or []:
        state = clean(raw).upper()
        if not state:
            continue
        if not STATE_RE.match(state):
            raise ValueError("invalid state code: %r" % (raw,))
        if state not in result:
            result.append(state)
    return result


def convert_add_date(value, today=None):
    """Convert FMCSA add_date (YYYYMMDD) to (ISO date, age in days)."""
    if today is None:
        today = dt.date.today()
    text = clean(value)
    if not text:
        return "", 0
    parsed = None
    for fmt in ("%Y%m%d", "%Y-%m-%d"):
        try:
            parsed = dt.datetime.strptime(text, fmt).date()
            break
        except ValueError:
            continue
    if parsed is None:
        return "", 0
    return parsed.isoformat(), (today - parsed).days


# ---------------------------------------------------------------------------
# query building
# ---------------------------------------------------------------------------
def build_where(days=7, states=None, interstate_only=False, today=None) -> str:
    """Build a safe SoQL $where clause for the FMCSA census dataset."""
    if today is None:
        today = dt.date.today()
    cutoff = (today - dt.timedelta(days=int(days))).strftime("%Y%m%d")

    clauses = [
        "status_code = " + quote_soql("A"),
        "classdef like " + quote_soql("%AUTHORIZED FOR HIRE%"),
        "add_date >= " + quote_soql(cutoff),
    ]

    valid_states = normalize_states(states)
    if valid_states:
        clauses.append(
            "phy_state in (" + ", ".join(quote_soql(s) for s in valid_states) + ")"
        )

    if interstate_only:
        clauses.append("carrier_operation = " + quote_soql("A"))

    return " AND ".join(clauses)


# ---------------------------------------------------------------------------
# fetching
# ---------------------------------------------------------------------------
def _get_json(url, app_token=None):
    """GET a JSON document with retry/backoff on 429 and 5xx responses."""
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
    }
    if app_token:
        headers["X-App-Token"] = app_token

    last_error = None
    for attempt in range(MAX_RETRIES):
        request = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                payload = response.read().decode("utf-8")
            return json.loads(payload)
        except urllib.error.HTTPError as exc:
            retryable = exc.code == 429 or 500 <= exc.code < 600
            if not retryable:
                raise
            last_error = exc
            if attempt < MAX_RETRIES - 1:
                time.sleep(2 ** (attempt + 1))
                continue
            raise
        except urllib.error.URLError as exc:
            last_error = exc
            if attempt < MAX_RETRIES - 1:
                time.sleep(2 ** (attempt + 1))
                continue
            raise

    if last_error is not None:  # pragma: no cover - defensive
        raise last_error
    return []


def fetch_carriers(where, app_token=None, page_size=PAGE_SIZE, max_rows=MAX_ROWS,
                   url=DATASET_URL):
    """Page through the SODA API and return raw carrier rows."""
    rows = []
    offset = 0
    while offset < max_rows:
        limit = min(page_size, max_rows - offset)
        params = {
            "$select": ",".join(SOURCE_FIELDS),
            "$where": where,
            "$order": "add_date DESC",
            "$limit": str(limit),
            "$offset": str(offset),
        }
        page_url = url + "?" + urllib.parse.urlencode(params)
        page = _get_json(page_url, app_token=app_token)
        if not page:
            break
        rows.extend(page)
        if len(page) < limit:
            break
        offset += limit
    return rows[:max_rows]


# ---------------------------------------------------------------------------
# mapping / scoring
# ---------------------------------------------------------------------------
def map_and_score(raw, today=None):
    """Map a raw census row to a flat lead record with a 0-100 score."""
    if today is None:
        today = dt.date.today()

    add_iso, auth_age_days = convert_add_date(raw.get("add_date"), today)
    power_units = to_int(raw.get("power_units"))
    total_drivers = to_int(raw.get("total_drivers"))
    email = clean(raw.get("email_address"))
    phone = clean(raw.get("phone"))
    carrier_operation = clean(raw.get("carrier_operation")).upper()
    hm_ind = clean(raw.get("hm_ind")).upper()

    score = 50
    if 1 <= power_units <= 5:
        score += 20
    if email:
        score += 10
    if phone:
        score += 10
    if carrier_operation == "A":
        score += 10
    if hm_ind == "Y":
        score -= 20
    score = max(0, min(100, score))

    return {
        "dot_number": clean(raw.get("dot_number")),
        "legal_name": clean(raw.get("legal_name")),
        "dba_name": clean(raw.get("dba_name")),
        "add_date": add_iso,
        "auth_age_days": auth_age_days,
        "phy_city": clean(raw.get("phy_city")),
        "phy_state": clean(raw.get("phy_state")).upper(),
        "phy_zip": clean(raw.get("phy_zip")),
        "power_units": power_units,
        "total_drivers": total_drivers,
        "phone": phone,
        "email": email,
        "carrier_operation": carrier_operation,
        "score": score,
    }


# ---------------------------------------------------------------------------
# CSV export
# ---------------------------------------------------------------------------
def write_csv(rows, out_dir, today=None):
    """Write the dated CSV and refresh latest.csv. Returns (dated, latest)."""
    if today is None:
        today = dt.date.today()
    os.makedirs(out_dir, exist_ok=True)

    dated_path = os.path.join(out_dir, "new_carriers_%s.csv" % today.isoformat())
    latest_path = os.path.join(out_dir, "latest.csv")

    for path in (dated_path, latest_path):
        with open(path, "w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=CSV_FIELDS,
                                    extrasaction="ignore")
            writer.writeheader()
            for row in rows:
                writer.writerow(row)

    return dated_path, latest_path


# ---------------------------------------------------------------------------
# database upsert
# ---------------------------------------------------------------------------
UPSERT_SQL = """
INSERT INTO companies
    (type, dot, name, state, pu, auth_age_days, score, email, phone)
VALUES
    (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(dot) DO UPDATE SET
    name = excluded.name,
    state = excluded.state,
    pu = excluded.pu,
    auth_age_days = excluded.auth_age_days,
    score = excluded.score,
    email = excluded.email,
    phone = excluded.phone
"""


def upsert_companies(conn, rows):
    """Upsert leads into companies. Returns (inserted, updated)."""
    inserted = 0
    updated = 0
    cursor = conn.cursor()
    for row in rows:
        dot = clean(row.get("dot_number"))
        if not dot:
            continue
        cursor.execute("SELECT 1 FROM companies WHERE dot = ?", (dot,))
        exists = cursor.fetchone() is not None
        cursor.execute(
            UPSERT_SQL,
            (
                "carrier",
                dot,
                clean(row.get("legal_name")),
                clean(row.get("phy_state")),
                to_int(row.get("power_units")),
                to_int(row.get("auth_age_days")),
                to_int(row.get("score")),
                clean(row.get("email")),
                clean(row.get("phone")),
            ),
        )
        if exists:
            updated += 1
        else:
            inserted += 1
    conn.commit()
    return inserted, updated


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Scrape newly added FMCSA authorized-for-hire carriers."
    )
    parser.add_argument("--days", type=int, default=7,
                        help="Fetch carriers added in the last N days (default 7)")
    parser.add_argument("--states", default="",
                        help="Optional comma separated state codes, e.g. TX,CA")
    parser.add_argument("--min-units", type=int, default=1,
                        help="Minimum power_units (default 1)")
    parser.add_argument("--max-units", type=int, default=50,
                        help="Maximum power_units (default 50)")
    parser.add_argument("--interstate-only", action="store_true",
                        help="Only carrier_operation = 'A' (interstate)")
    parser.add_argument("--out", default="exports/fmcsa",
                        help="Output directory for CSV exports")
    parser.add_argument("--db", default=None,
                        help="Optional path to the app SQLite crm.db")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)

    try:
        states = normalize_states((args.states or "").split(","))
    except ValueError as exc:
        print("ERROR: %s" % exc, file=sys.stderr)
        return 2

    where = build_where(
        days=args.days,
        states=states,
        interstate_only=args.interstate_only,
    )
    app_token = os.environ.get("SOCRATA_APP_TOKEN") or None

    try:
        raw_rows = fetch_carriers(where, app_token=app_token)
    except Exception as exc:  # network / HTTP failure
        print("ERROR: FMCSA fetch failed: %s" % exc, file=sys.stderr)
        return 1

    leads = []
    for raw in raw_rows:
        units = to_int(raw.get("power_units"))
        if units < args.min_units or units > args.max_units:
            continue
        leads.append(map_and_score(raw))

    write_csv(leads, args.out)

    inserted = 0
    updated = 0
    if args.db:
        conn = sqlite3.connect(args.db)
        try:
            inserted, updated = upsert_companies(conn, leads)
        finally:
            conn.close()

    print(
        "fetched=%d written=%d inserted=%d updated=%d"
        % (len(raw_rows), len(leads), inserted, updated)
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
=== FILE: backend/test_fmcsa_scrape.py ===
"""Offline tests for the FMCSA scraper (no network access)."""

import csv
import datetime as dt
import pathlib
import sqlite3
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import fmcsa_scrape as fm  # noqa: E402

TODAY = dt.date(2026, 12, 10)

FAKE_ROWS = [
    {
        "dot_number": "1111111",
        "legal_name": "ACME TRUCKING LLC",
        "dba_name": "ACME",
        "add_date": "20261205",
        "status_code": "A",
        "classdef": "AUTHORIZED FOR HIRE;EXEMPT FOR HIRE",
        "carrier_operation": "A",
        "power_units": "3",
        "truck_units": "3",
        "total_drivers": "2",
        "phy_street": "1 MAIN ST",
        "phy_city": "DALLAS",
        "phy_state": "TX",
        "phy_zip": "75201",
        "carrier_mailing_state": "TX",
        "phone": "2145550101",
        "email_address": "dispatch@acme.test",
        "mcs150_date": "20261205",
        "hm_ind": "N",
    },
    {
        "dot_number": "2222222",
        "legal_name": "LONE STAR HAULERS",
        "dba_name": "",
        "add_date": "20261207",
        "status_code": "A",
        "classdef": "AUTHORIZED FOR HIRE",
        "carrier_operation": "C",
        "power_units": "40",
        "truck_units": "40",
        "total_drivers": "45",
        "phy_street": "9 DEPOT RD",
        "phy_city": "HOUSTON",
        "phy_state": "TX",
        "phy_zip": "77002",
        "carrier_mailing_state": "TX",
        "phone": "7135550199",
        "email_address": "",
        "mcs150_date": "20261207",
        "hm_ind": "N",
    },
    {
        "dot_number": "3333333",
        "legal_name": "GOLDEN STATE CARTAGE",
        "dba_name": "GSC",
        "add_date": "20261201",
        "status_code": "A",
        "classdef": "AUTHORIZED FOR HIRE;EXEMPT FOR HIRE",
        "carrier_operation": "B",
        "power_units": "1",
        "truck_units": "1",
        "total_drivers": "1",
        "phy_street": "55 PIER AVE",
        "phy_city": "OAKLAND",
        "phy_state": "CA",
        "phy_zip": "94607",
        "carrier_mailing_state": "CA",
        "phone": "",
        "email_address": "ops@gsc.test",
        "mcs150_date": "20261201",
        "hm_ind": "Y",
    },
]

COMPANIES_DDL = """
CREATE TABLE companies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    dot TEXT UNIQUE NOT NULL,
    mc TEXT,
    name TEXT,
    state TEXT,
    pu INTEGER DEFAULT 0,
    auth_age_days INTEGER DEFAULT 0,
    score INTEGER DEFAULT 0,
    insurance_on_file INTEGER DEFAULT 0,
    bond_status TEXT DEFAULT 'n/a',
    addr_match INTEGER DEFAULT 1,
    email TEXT,
    phone TEXT,
    created_at TEXT DEFAULT (date('now'))
)
"""


def test_convert_add_date_iso_and_age():
    assert fm.convert_add_date("20261205", TODAY) == ("2026-12-05", 5)
    assert fm.convert_add_date("2026-12-05", TODAY) == ("2026-12-05", 5)
    assert fm.convert_add_date("", TODAY) == ("", 0)
    assert fm.convert_add_date(None, TODAY) == ("", 0)
    assert fm.convert_add_date("not-a-date", TODAY) == ("", 0)


def test_score_full_house():
    lead = fm.map_and_score(FAKE_ROWS[0], today=TODAY)
    assert lead["score"] == 100
    assert lead["auth_age_days"] == 5
    assert lead["add_date"] == "2026-12-05"
    assert lead["email"] == "dispatch@acme.test"
    assert lead["power_units"] == 3


def test_score_partial_and_penalty():
    big = fm.map_and_score(FAKE_ROWS[1], today=TODAY)
    assert big["score"] == 60  # 50 + phone + nothing else

    hazmat = fm.map_and_score(FAKE_ROWS[2], today=TODAY)
    assert hazmat["score"] == 60  # 50 + 20 (1 unit) + 10 (email) - 20 (hm)


def test_score_is_clamped():
    raw = dict(FAKE_ROWS[0])
    raw["hm_ind"] = "Y"
    raw["power_units"] = "50"
    raw["email_address"] = ""
    raw["phone"] = ""
    raw["carrier_operation"] = "C"
    assert fm.map_and_score(raw, today=TODAY)["score"] == 30


def test_build_where_filters_and_escaping():
    where = fm.build_where(days=7, states=["tx", "CA"], interstate_only=True,
                           today=TODAY)
    assert "status_code = 'A'" in where
    assert "classdef like '%AUTHORIZED FOR HIRE%'" in where
    assert "add_date >= '20261203'" in where
    assert "phy_state in ('TX', 'CA')" in where
    assert "carrier_operation = 'A'" in where
    assert where.count(" AND ") == 4

    assert fm.quote_soql("O'Brien") == "'O''Brien'"
    assert fm.quote_soql("plain") == "'plain'"


def test_build_where_rejects_bad_state():
    with pytest.raises(ValueError):
        fm.build_where(states=["TEX"], today=TODAY)
    with pytest.raises(ValueError):
        fm.build_where(states=["T1"], today=TODAY)


def test_build_where_without_optional_filters():
    where = fm.build_where(days=3, states=[], interstate_only=False, today=TODAY)
    assert "phy_state" not in where
    assert "carrier_operation" not in where
    assert "add_date >= '20261207'" in where


def test_write_csv_output(tmp_path):
    leads = [fm.map_and_score(row, today=TODAY) for row in FAKE_ROWS]
    dated_path, latest_path = fm.write_csv(leads, str(tmp_path), today=TODAY)

    assert pathlib.Path(dated_path).name == "new_carriers_2026-12-10.csv"
    assert pathlib.Path(latest_path).name == "latest.csv"
    assert pathlib.Path(dated_path).exists()
    assert pathlib.Path(latest_path).exists()

    with open(latest_path, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        assert reader.fieldnames == fm.CSV_FIELDS
        rows = list(reader)

    assert len(rows) == 3
    assert rows[0]["dot_number"] == "1111111"
    assert rows[0]["add_date"] == "2026-12-05"
    assert rows[0]["auth_age_days"] == "5"
    assert rows[0]["score"] == "100"
    assert rows[2]["phy_state"] == "CA"


def test_upsert_insert_then_update(tmp_path):
    db_path = tmp_path / "crm.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(COMPANIES_DDL)
    conn.commit()

    leads = [fm.map_and_score(row, today=TODAY) for row in FAKE_ROWS]
    inserted, updated = fm.upsert_companies(conn, leads)
    assert (inserted, updated) == (3, 0)
    assert conn.execute("SELECT COUNT(*) FROM companies").fetchone()[0] == 3

    row = conn.execute(
        "SELECT type, name, state, pu, score FROM companies WHERE dot = '1111111'"
    ).fetchone()
    assert row == ("carrier", "ACME TRUCKING LLC", "TX", 3, 100)

    # Second run: same dots -> updates only, with changed fields applied.
    changed = [dict(lead) for lead in leads]
    changed[0]["score"] = 42
    changed[0]["legal_name"] = "ACME TRUCKING INC"
    changed[0]["power_units"] = 4
    inserted2, updated2 = fm.upsert_companies(conn, changed)
    assert (inserted2, updated2) == (0, 3)
    assert conn.execute("SELECT COUNT(*) FROM companies").fetchone()[0] == 3

    row2 = conn.execute(
        "SELECT name, pu, score FROM companies WHERE dot = '1111111'"
    ).fetchone()
    assert row2 == ("ACME TRUCKING INC", 4, 42)
    conn.close()


def test_main_end_to_end_offline(tmp_path, monkeypatch):
    monkeypatch.setattr(
        fm,
        "fetch_carriers",
        lambda where, app_token=None, **kwargs: [dict(r) for r in FAKE_ROWS],
    )
    out_dir = tmp_path / "exports"
    db_path = tmp_path / "crm.db"

    conn = sqlite3.connect(str(db_path))
    conn.execute(COMPANIES_DDL)
    conn.commit()
    conn.close()

    rc = fm.main([
        "--days", "7",
        "--states", "TX,CA",
        "--min-units", "1",
        "--max-units", "50",
        "--out", str(out_dir),
        "--db", str(db_path),
    ])
    assert rc == 0
    assert (out_dir / "latest.csv").exists()

    conn = sqlite3.connect(str(db_path))
    assert conn.execute("SELECT COUNT(*) FROM companies").fetchone()[0] == 3
    conn.close()


def test_main_returns_1_on_network_failure(tmp_path, monkeypatch):
    def boom(where, app_token=None, **kwargs):
        raise OSError("connection reset")

    monkeypatch.setattr(fm, "fetch_carriers", boom)
    rc = fm.main(["--days", "7", "--out", str(tmp_path / "exports")])
    assert rc == 1
=== FILE: .github/workflows/fmcsa-scrape.yml ===
name: FMCSA new carrier scrape

on:
  schedule:
    - cron: '30 1 * * *'
  workflow_dispatch:
    inputs:
      days:
        description: 'Days back to fetch'
        required: false
        default: '7'
      states:
        description: 'Comma separated state codes (optional, e.g. TX,CA)'
        required: false
        default: ''

permissions:
  contents: write

concurrency:
  group: fmcsa-scrape
  cancel-in-progress: false

jobs:
  scrape:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Set up Python 3.11
        uses: actions/setup-python@v5
        with:
          python-version: '3.11'

      - name: Install pytest
        run: pip install pytest

      - name: Run scraper tests
        run: pytest backend/test_fmcsa_scrape.py -q

      - name: Scrape FMCSA new carriers
        env:
          SOCRATA_APP_TOKEN: ${{ secrets.SOCRATA_APP_TOKEN }}
          DAYS_INPUT: ${{ inputs.days || '7' }}
          STATES_INPUT: ${{ inputs.states || '' }}
        run: |
          set -euo pipefail
          DAYS="${DAYS_INPUT:-7}"
          ARGS=(--days "$DAYS" --out exports/fmcsa)
          if [ -n "${STATES_INPUT:-}" ]; then
            ARGS+=(--states "$STATES_INPUT")
          fi
          python backend/fmcsa_scrape.py "${ARGS[@]}"

      - name: Upload FMCSA leads artifact
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: fmcsa-leads
          path: exports/fmcsa
          retention-days: 14
          if-no-files-found: warn

      - name: Commit exports
        run: |
          set -euo pipefail
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add exports/fmcsa
          if git diff --cached --quiet; then
            echo "No changes in exports/fmcsa - nothing to commit."
          else
            git commit -m "data: FMCSA new carriers $(date -u +%Y-%m-%d)"
            git push
          fi