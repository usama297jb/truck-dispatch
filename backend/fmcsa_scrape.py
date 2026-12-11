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
