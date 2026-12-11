"""FMCSA broker authority lead scraper for Dispatch Desk.

Pulls active broker authorities from the FMCSA Broker Authority dataset
(Socrata SODA API), enriches them with phone/email from the FMCSA census
file (batched, 200 DOT numbers per request), scores them, writes CSV
exports and optionally upserts them into the app's SQLite CRM database.

Standard library only.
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

BROKER_URL = "https://data.transportation.gov/resource/6eyk-hxee.json"
CENSUS_URL = "https://data.transportation.gov/resource/az4n-8mr2.json"
USER_AGENT = "DispatchDesk-FMCSA/1.0"
PAGE_SIZE = 1000
MAX_ROWS = 30000
BATCH_SIZE = 200
MAX_RETRIES = 3
TIMEOUT = 30

BROKER_FIELDS = [
    "docket_number",
    "dot_number",
    "legal_name",
    "dba_name",
    "common_stat",
    "contract_stat",
    "broker_stat",
    "bus_street_po",
    "bus_city",
    "bus_state_code",
    "bus_zip_code",
    "bus_ctry_code",
    "bond_req",
    "bond_file",
    "undeliverable_mail",
]

CSV_FIELDS = [
    "mc",
    "dot_number",
    "legal_name",
    "dba_name",
    "city",
    "state",
    "zip",
    "phone",
    "email",
    "carrier_too",
    "bond_on_file",
    "score",
]

STATE_RE = re.compile(r"^[A-Z]{2}$")


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def clean(value) -> str:
    if value is None:
        return ""
    return str(value).strip()


def quote_soql(value) -> str:
    return "'" + str(value).replace("'", "''") + "'"


def normalize_states(states) -> list:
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


def normalize_dot(value) -> str:
    """Unpad a zero-padded DOT number ('00020106' -> '20106')."""
    text = clean(value)
    if not text:
        return ""
    stripped = text.lstrip("0")
    return stripped or "0"


def chunked(items, size):
    for start in range(0, len(items), size):
        yield items[start:start + size]


# ---------------------------------------------------------------------------
# query building
# ---------------------------------------------------------------------------
def build_where(states=None, us_only=True) -> str:
    clauses = ["broker_stat = " + quote_soql("A")]
    if us_only:
        clauses.append("bus_ctry_code = " + quote_soql("US"))
    valid_states = normalize_states(states)
    if valid_states:
        clauses.append(
            "bus_state_code in ("
            + ", ".join(quote_soql(s) for s in valid_states)
            + ")"
        )
    return " AND ".join(clauses)


# ---------------------------------------------------------------------------
# fetching
# ---------------------------------------------------------------------------
def _get_json(url, app_token=None):
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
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


def _fetch_all(url, where, select, order, app_token, max_rows,
               page_size=PAGE_SIZE):
    rows = []
    offset = 0
    while offset < max_rows:
        limit = min(page_size, max_rows - offset)
        params = {
            "$select": select,
            "$where": where,
            "$limit": str(limit),
            "$offset": str(offset),
        }
        if order:
            params["$order"] = order
        page_url = url + "?" + urllib.parse.urlencode(params)
        page = _get_json(page_url, app_token=app_token)
        if not page:
            break
        rows.extend(page)
        if len(page) < limit:
            break
        offset += limit
    return rows[:max_rows]


def fetch_brokers(where, app_token=None, max_rows=MAX_ROWS,
                  page_size=PAGE_SIZE, url=BROKER_URL):
    """Page through the broker authority dataset and return raw rows."""
    return _fetch_all(
        url,
        where,
        ",".join(BROKER_FIELDS),
        "docket_number",
        app_token,
        max_rows,
        page_size=page_size,
    )


def fetch_census_contacts(dots, app_token=None, batch_size=BATCH_SIZE,
                          url=CENSUS_URL):
    """Batch-enrich unpadded DOT numbers with phone/email from the census.

    Returns a dict: {unpadded_dot: {"phone": str, "email": str}}.
    """
    unique = []
    seen = set()
    for raw in dots:
        dot = normalize_dot(raw)
        if dot and dot not in seen:
            seen.add(dot)
            unique.append(dot)

    contacts = {}
    for chunk in chunked(unique, batch_size):
        where = "dot_number in (" + ", ".join(quote_soql(d) for d in chunk) + ")"
        rows = _fetch_all(
            url,
            where,
            "dot_number,phone,email_address",
            None,
            app_token,
            len(chunk),
            page_size=len(chunk),
        )
        for row in rows:
            dot = normalize_dot(row.get("dot_number"))
            if not dot:
                continue
            phone = clean(row.get("phone"))
            email = clean(row.get("email_address"))
            existing = contacts.get(dot)
            if existing is None:
                contacts[dot] = {"phone": phone, "email": email}
            else:
                if phone and not existing["phone"]:
                    existing["phone"] = phone
                if email and not existing["email"]:
                    existing["email"] = email
    return contacts


# ---------------------------------------------------------------------------
# filtering / mapping / scoring
# ---------------------------------------------------------------------------
def filter_brokers(rows, pure_brokers=False, skip_undeliverable=False):
    """Client-side filters: undeliverable mail and pure-broker only."""
    result = []
    for row in rows:
        if skip_undeliverable and clean(row.get("undeliverable_mail")).upper() == "Y":
            continue
        is_carrier = (
            clean(row.get("common_stat")).upper() == "A"
            or clean(row.get("contract_stat")).upper() == "A"
        )
        if pure_brokers and is_carrier:
            continue
        result.append(row)
    return result


def map_broker(raw, contact=None):
    """Map a raw broker authority row to a flat, scored lead record."""
    contact = contact or {}

    email = clean(contact.get("email"))
    phone = clean(contact.get("phone"))

    carrier_too = "Y" if (
        clean(raw.get("common_stat")).upper() == "A"
        or clean(raw.get("contract_stat")).upper() == "A"
    ) else "N"
    bond_on_file = "Y" if clean(raw.get("bond_file")) else "N"

    score = 40
    if email:
        score += 25
    if phone:
        score += 15
    if bond_on_file == "Y":
        score += 10
    if carrier_too == "N":
        score += 10
    score = max(0, min(100, score))

    return {
        "mc": clean(raw.get("docket_number")),
        "dot_number": normalize_dot(raw.get("dot_number")),
        "legal_name": clean(raw.get("legal_name")),
        "dba_name": clean(raw.get("dba_name")),
        "city": clean(raw.get("bus_city")),
        "state": clean(raw.get("bus_state_code")).upper(),
        "zip": clean(raw.get("bus_zip_code")),
        "phone": phone,
        "email": email,
        "carrier_too": carrier_too,
        "bond_on_file": bond_on_file,
        "score": score,
    }


# ---------------------------------------------------------------------------
# CSV export
# ---------------------------------------------------------------------------
def write_csv(rows, out_dir, today=None):
    """Write brokers_YYYY-MM-DD.csv and brokers_latest.csv."""
    if today is None:
        today = dt.date.today()
    os.makedirs(out_dir, exist_ok=True)

    dated_path = os.path.join(out_dir, "brokers_%s.csv" % today.isoformat())
    latest_path = os.path.join(out_dir, "brokers_latest.csv")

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
    (type, dot, mc, name, state, score, email, phone, bond_status)
VALUES
    (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(dot) DO UPDATE SET
    mc = excluded.mc,
    name = excluded.name,
    state = excluded.state,
    score = excluded.score,
    email = excluded.email,
    phone = excluded.phone,
    bond_status = excluded.bond_status
"""


def upsert_companies(conn, rows):
    """Upsert broker leads into companies. Returns (inserted, updated)."""
    inserted = 0
    updated = 0
    cursor = conn.cursor()
    for row in rows:
        dot = normalize_dot(row.get("dot_number"))
        if not dot:
            continue
        cursor.execute("SELECT 1 FROM companies WHERE dot = ?", (dot,))
        exists = cursor.fetchone() is not None
        bond_status = "on_file" if row.get("bond_on_file") == "Y" else "none"
        cursor.execute(
            UPSERT_SQL,
            (
                "broker",
                dot,
                clean(row.get("mc")),
                clean(row.get("legal_name")),
                clean(row.get("state")),
                int(row.get("score") or 0),
                clean(row.get("email")),
                clean(row.get("phone")),
                bond_status,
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
        description="Scrape active FMCSA broker authorities and enrich contacts."
    )
    parser.add_argument("--states", default="",
                        help="Optional comma separated state codes, e.g. TX,CA")
    parser.add_argument("--pure-brokers", action="store_true",
                        help="Exclude brokers that also hold carrier authority")
    parser.add_argument("--us-only", action=argparse.BooleanOptionalAction,
                        default=True,
                        help="Restrict to bus_ctry_code = 'US' (default on)")
    parser.add_argument("--skip-undeliverable",
                        action=argparse.BooleanOptionalAction, default=False,
                        help="Skip rows with undeliverable_mail = 'Y' (default off: FMCSA marks almost every broker Y)")
    parser.add_argument("--max-rows", type=int, default=MAX_ROWS,
                        help="Maximum broker authority rows to fetch")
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

    where = build_where(states=states, us_only=args.us_only)
    app_token = os.environ.get("SOCRATA_APP_TOKEN") or None

    try:
        raw_rows = fetch_brokers(where, app_token=app_token,
                                 max_rows=args.max_rows)
    except Exception as exc:
        print("ERROR: FMCSA broker fetch failed: %s" % exc, file=sys.stderr)
        return 1

    filtered = filter_brokers(
        raw_rows,
        pure_brokers=args.pure_brokers,
        skip_undeliverable=args.skip_undeliverable,
    )

    dots = [normalize_dot(row.get("dot_number")) for row in filtered]
    try:
        contacts = fetch_census_contacts(dots, app_token=app_token)
    except Exception as exc:
        print("WARNING: census enrichment failed: %s" % exc, file=sys.stderr)
        contacts = {}

    leads = [
        map_broker(row, contacts.get(normalize_dot(row.get("dot_number"))))
        for row in filtered
    ]

    write_csv(leads, args.out)

    inserted = 0
    updated = 0
    if args.db:
        conn = sqlite3.connect(args.db)
        try:
            inserted, updated = upsert_companies(conn, leads)
        finally:
            conn.close()

    enriched = sum(1 for lead in leads if lead["email"] or lead["phone"])
    with_email = sum(1 for lead in leads if lead["email"])

    print(
        "fetched=%d enriched=%d with_email=%d written=%d inserted=%d updated=%d"
        % (len(raw_rows), enriched, with_email, len(leads), inserted, updated)
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
