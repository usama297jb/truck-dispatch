=== FILE: backend/fmcsa_brokers.py ===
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
def filter_brokers(rows, pure_brokers=False, skip_undeliverable=True):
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
                        action=argparse.BooleanOptionalAction, default=True,
                        help="Skip rows with undeliverable_mail = 'Y' (default on)")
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
=== FILE: backend/broker_alerts.py ===
"""Broker capacity-alert drafts for Dispatch Desk.

Reads the app's crm.db, finds trucks that will be empty in an area and
drafts (never sends) capacity alerts for matching brokers. Optionally
queues the drafts into the outreach table.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import os
import sqlite3
import sys

ALERT_FIELDS = [
    "truck_unit",
    "area_city",
    "area_state",
    "available",
    "equipment",
    "broker_name",
    "broker_mc",
    "to_email",
    "subject",
    "body",
]


def clean(value) -> str:
    if value is None:
        return ""
    return str(value).strip()


def parse_date(text):
    text = clean(text)
    if not text:
        return None
    for fmt in ("%Y-%m-%d", "%Y%m%d"):
        try:
            return dt.datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


# ---------------------------------------------------------------------------
# data access
# ---------------------------------------------------------------------------
def load_trucks(conn):
    cursor = conn.execute(
        "SELECT unit, driver, status, city, state, empty_date, dest_state, "
        "equipment FROM trucks"
    )
    return cursor.fetchall()


def cold_emails(conn):
    rows = conn.execute(
        "SELECT email FROM outreach WHERE status = 'cold'"
    ).fetchall()
    return {clean(row[0]).lower() for row in rows if clean(row[0])}


def select_brokers(conn, state, limit, exclude_emails=()):
    sql = (
        "SELECT id, name, mc, state, score, email FROM companies "
        "WHERE type = 'broker' AND state = ? "
        "AND email IS NOT NULL AND email != ''"
    )
    params = [state]
    excluded = [e.lower() for e in exclude_emails if e]
    if excluded:
        sql += " AND lower(email) NOT IN (%s)" % ",".join("?" * len(excluded))
        params.extend(excluded)
    sql += " ORDER BY score DESC, id LIMIT ?"
    params.append(limit)
    return conn.execute(sql, params).fetchall()


# ---------------------------------------------------------------------------
# truck / message building
# ---------------------------------------------------------------------------
def truck_area(truck):
    """Return (city, state, available, equipment) for a truck row."""
    status = clean(truck["status"]).lower()
    if status == "empty":
        city = clean(truck["city"])
        state = clean(truck["state"]).upper()
    else:
        city = ""
        state = clean(truck["dest_state"]).upper()
    available = clean(truck["empty_date"]) or "today"
    equipment = clean(truck["equipment"]) or "Van"
    return city, state, available, equipment


def within_days(empty_date, days_ahead, today):
    """True when empty_date is null or within N days from today."""
    parsed = parse_date(empty_date)
    if parsed is None:
        return True
    return parsed <= today + dt.timedelta(days=int(days_ahead))


def build_subject(area_city, area_state, available, equipment):
    area = area_city or area_state
    return "Truck available in %s %s - %s" % (area, available, equipment)


def build_body(broker_name, area_city, area_state, available, equipment,
               company, mc, phone, sender_name):
    area_display = ("%s, %s" % (area_city, area_state)) if area_city else area_state
    lines = [
        "Hi %s," % (broker_name or "there"),
        "",
        "%s (MC %s) will have a %s empty in %s on %s, heading to / open to "
        "loads toward any lane." % (company, mc, equipment, area_display,
                                    available),
        "",
        "Do you have freight out of that area? If so, reply with the lane and "
        "details and we will get back to you.",
        "",
        sender_name,
        company,
        "MC %s" % mc,
        phone,
        "",
        "Reply STOP to opt out.",
    ]
    return "\n".join(lines)


def build_alert(truck, broker, area_city, area_state, available, equipment,
                args):
    broker_name = clean(broker["name"])
    email = clean(broker["email"])
    return {
        "truck_unit": clean(truck["unit"]),
        "area_city": area_city,
        "area_state": area_state,
        "available": available,
        "equipment": equipment,
        "broker_name": broker_name,
        "broker_mc": clean(broker["mc"]),
        "to_email": email,
        "subject": build_subject(area_city, area_state, available, equipment),
        "body": build_body(broker_name, area_city, area_state, available,
                           equipment, args.company, args.mc, args.phone,
                           args.sender_name),
        "company_id": broker["id"],
    }


# ---------------------------------------------------------------------------
# output
# ---------------------------------------------------------------------------
def write_alerts(alerts, out_dir, today=None):
    if today is None:
        today = dt.date.today()
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "alerts_%s.csv" % today.isoformat())
    with open(path, "w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=ALERT_FIELDS,
                                extrasaction="ignore")
        writer.writeheader()
        for alert in alerts:
            writer.writerow(alert)
    return path


def queue_alerts(conn, alerts):
    """Insert drafts into outreach; returns number of newly queued rows."""
    before = conn.execute("SELECT COUNT(*) FROM outreach").fetchone()[0]
    cursor = conn.cursor()
    for alert in alerts:
        cursor.execute(
            "INSERT INTO outreach (company_id, name, email, type, status, "
            "intent) VALUES (?, ?, ?, 'broker', 'new', 'capacity_alert') "
            "ON CONFLICT(email) DO NOTHING",
            (alert["company_id"], alert["broker_name"], alert["to_email"]),
        )
    conn.commit()
    after = conn.execute("SELECT COUNT(*) FROM outreach").fetchone()[0]
    return after - before


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Draft broker capacity alerts from crm.db (never sends)."
    )
    parser.add_argument("--db", required=True, help="Path to the app SQLite crm.db")
    parser.add_argument("--company", required=True, help="Your company name")
    parser.add_argument("--mc", required=True, help="Your MC number")
    parser.add_argument("--phone", required=True, help="Your phone number")
    parser.add_argument("--sender-name", required=True, help="Sign-off name")
    parser.add_argument("--out", default="exports/alerts",
                        help="Output directory for the alerts CSV")
    parser.add_argument("--per-truck", type=int, default=25,
                        help="Max brokers per truck (default 25)")
    parser.add_argument("--days-ahead", type=int, default=3,
                        help="Only trucks empty within N days or unknown (default 3)")
    parser.add_argument("--queue", action="store_true",
                        help="Queue drafts into the outreach table")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    today = dt.date.today()

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    try:
        trucks = load_trucks(conn)
        cold = cold_emails(conn)

        alerts = []
        truck_count = 0
        for truck in trucks:
            city, state, available, equipment = truck_area(truck)
            if not state:
                continue
            if not within_days(truck["empty_date"], args.days_ahead, today):
                continue
            truck_count += 1
            brokers = select_brokers(conn, state, args.per_truck,
                                     exclude_emails=cold)
            for broker in brokers:
                if not clean(broker["email"]):
                    continue
                alerts.append(
                    build_alert(truck, broker, city, state, available,
                                equipment, args)
                )

        write_alerts(alerts, args.out, today=today)

        queued = queue_alerts(conn, alerts) if args.queue else 0
    finally:
        conn.close()

    print("trucks=%d alerts=%d queued=%d"
          % (truck_count, len(alerts), queued))
    return 0


if __name__ == "__main__":
    sys.exit(main())
=== FILE: backend/test_brokers.py ===
"""Offline tests for broker scraping and broker capacity alerts."""

import csv
import datetime as dt
import pathlib
import re
import sqlite3
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import broker_alerts as ba  # noqa: E402
import fmcsa_brokers as fb  # noqa: E402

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

TRUCKS_DDL = """
CREATE TABLE trucks (
    unit TEXT PRIMARY KEY,
    driver TEXT,
    status TEXT,
    city TEXT,
    state TEXT,
    empty_date TEXT,
    dest_state TEXT,
    equipment TEXT DEFAULT 'Van'
)
"""

OUTREACH_DDL = """
CREATE TABLE outreach (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER REFERENCES companies(id),
    name TEXT,
    email TEXT UNIQUE NOT NULL,
    type TEXT,
    status TEXT DEFAULT 'new',
    days INTEGER DEFAULT 0,
    intent TEXT,
    qual_sent INTEGER DEFAULT 0,
    thread_id TEXT,
    last_sent TEXT
)
"""


def _auth_row(docket, dot, name, state, common="N", contract="N",
              bond="", undeliverable="", country="US"):
    return {
        "docket_number": docket,
        "dot_number": dot,
        "legal_name": name,
        "dba_name": "",
        "common_stat": common,
        "contract_stat": contract,
        "broker_stat": "A",
        "bus_street_po": "1 A ST",
        "bus_city": "DALLAS",
        "bus_state_code": state,
        "bus_zip_code": "75201",
        "bus_ctry_code": country,
        "bond_req": "Y",
        "bond_file": bond,
        "undeliverable_mail": undeliverable,
    }


AUTH_ROWS = [
    _auth_row("MC026825", "00020106", "LONE STAR BROKERAGE", "TX", bond="BOND123"),
    _auth_row("MC107714", "00010771", "PEACH FREIGHT", "GA", common="A"),
    _auth_row("MC999999", "00099999", "GHOST BROKERS", "TX", undeliverable="Y"),
    _auth_row("MC888888", "00088888", "BAYOU BROKERS", "TX", bond="B123"),
]

CENSUS_CONTACTS = {
    "20106": {"phone": "2145550101", "email": "hi@lsb.test"},
    "10771": {"phone": "4045550101", "email": ""},
    "88888": {"phone": "", "email": "ops@bayou.test"},
}


# ---------------------------------------------------------------------------
# fmcsa_brokers tests
# ---------------------------------------------------------------------------
def test_normalize_dot_unpads():
    assert fb.normalize_dot("00020106") == "20106"
    assert fb.normalize_dot("20106") == "20106"
    assert fb.normalize_dot("00000000") == "0"
    assert fb.normalize_dot("") == ""
    assert fb.normalize_dot(None) == ""


def test_build_where_defaults_and_escaping():
    where = fb.build_where()
    assert where == "broker_stat = 'A' AND bus_ctry_code = 'US'"

    where = fb.build_where(states=["tx", "CA"])
    assert "bus_state_code in ('TX', 'CA')" in where
    assert where.count(" AND ") == 2

    where = fb.build_where(states=[], us_only=False)
    assert where == "broker_stat = 'A'"


def test_build_where_rejects_bad_state():
    with pytest.raises(ValueError):
        fb.build_where(states=["TEX"])
    with pytest.raises(ValueError):
        fb.build_where(states=["T1"])


def test_filter_brokers_skips_undeliverable_and_impure():
    filtered = fb.filter_brokers(AUTH_ROWS)
    dots = {row["dot_number"] for row in filtered}
    assert "00099999" not in dots
    assert len(filtered) == 3

    pure = fb.filter_brokers(AUTH_ROWS, pure_brokers=True)
    dots = {row["dot_number"] for row in pure}
    assert dots == {"00020106", "00088888"}


def test_map_broker_scoring_and_enrichment():
    full = fb.map_broker(AUTH_ROWS[0], CENSUS_CONTACTS["20106"])
    assert full["dot_number"] == "20106"
    assert full["mc"] == "MC026825"
    assert full["email"] == "hi@lsb.test"
    assert full["phone"] == "2145550101"
    assert full["carrier_too"] == "N"
    assert full["bond_on_file"] == "Y"
    assert full["score"] == 100

    carrier = fb.map_broker(AUTH_ROWS[1], CENSUS_CONTACTS["10771"])
    assert carrier["carrier_too"] == "Y"
    assert carrier["bond_on_file"] == "N"
    assert carrier["score"] == 55  # 40 + phone only

    no_contact = fb.map_broker(AUTH_ROWS[1], None)
    assert no_contact["score"] == 40


def test_fetch_census_contacts_batches(monkeypatch):
    calls = []

    def fake_fetch_all(url, where, select, order, app_token, max_rows,
                       page_size=1000):
        calls.append(where)
        dots = re.findall(r"'([^']*)'", where)
        return [
            {"dot_number": d, "phone": "p" + d, "email_address": "e" + d}
            for d in dots
        ]

    monkeypatch.setattr(fb, "_fetch_all", fake_fetch_all)
    dots = ["00020106", "10771", "88888", "99999", "12345"]
    contacts = fb.fetch_census_contacts(dots, batch_size=2)

    assert len(calls) == 3
    assert len(contacts) == 5
    assert contacts["20106"] == {"phone": "p20106", "email": "e20106"}


def test_main_end_to_end_and_db_upsert(tmp_path, monkeypatch):
    monkeypatch.setattr(
        fb, "fetch_brokers",
        lambda where, app_token=None, max_rows=30000: [dict(r) for r in AUTH_ROWS],
    )
    monkeypatch.setattr(
        fb, "fetch_census_contacts",
        lambda dots, app_token=None, **kwargs: dict(CENSUS_CONTACTS),
    )

    out_dir = tmp_path / "exports"
    db_path = tmp_path / "crm.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(COMPANIES_DDL)
    conn.commit()
    conn.close()

    rc = fb.main(["--out", str(out_dir), "--db", str(db_path)])
    assert rc == 0

    latest = out_dir / "brokers_latest.csv"
    dated = out_dir / ("brokers_%s.csv" % dt.date.today().isoformat())
    assert latest.exists() and dated.exists()

    with open(latest, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        assert reader.fieldnames == fb.CSV_FIELDS
        rows = list(reader)

    assert len(rows) == 3  # undeliverable row skipped
    by_dot = {row["dot_number"]: row for row in rows}
    assert by_dot["20106"]["email"] == "hi@lsb.test"
    assert by_dot["20106"]["score"] == "100"
    assert by_dot["88888"]["score"] == "85"
    assert by_dot["10771"]["carrier_too"] == "Y"

    conn = sqlite3.connect(str(db_path))
    assert conn.execute("SELECT COUNT(*) FROM companies").fetchone()[0] == 3
    row = conn.execute(
        "SELECT type, mc, bond_status, email FROM companies WHERE dot = '20106'"
    ).fetchone()
    assert row == ("broker", "MC026825", "on_file", "hi@lsb.test")
    conn.close()

    # Second run updates rather than inserts, applying changed data.
    monkeypatch.setattr(
        fb, "fetch_census_contacts",
        lambda dots, app_token=None, **kwargs: {
            "20106": {"phone": "2145550101", "email": "new@lsb.test"},
        },
    )
    rc = fb.main(["--out", str(out_dir), "--db", str(db_path)])
    assert rc == 0

    conn = sqlite3.connect(str(db_path))
    assert conn.execute("SELECT COUNT(*) FROM companies").fetchone()[0] == 3
    row = conn.execute(
        "SELECT email, bond_status FROM companies WHERE dot = '20106'"
    ).fetchone()
    assert row == ("new@lsb.test", "on_file")
    conn.close()


def test_main_pure_brokers_writes_fewer(tmp_path, monkeypatch):
    monkeypatch.setattr(
        fb, "fetch_brokers",
        lambda where, app_token=None, max_rows=30000: [dict(r) for r in AUTH_ROWS],
    )
    monkeypatch.setattr(
        fb, "fetch_census_contacts",
        lambda dots, app_token=None, **kwargs: dict(CENSUS_CONTACTS),
    )
    out_dir = tmp_path / "exports"
    rc = fb.main(["--out", str(out_dir), "--pure-brokers"])
    assert rc == 0
    with open(out_dir / "brokers_latest.csv", newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    assert {row["dot_number"] for row in rows} == {"20106", "88888"}


def test_upsert_insert_then_update(tmp_path):
    db_path = tmp_path / "crm.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(COMPANIES_DDL)
    conn.commit()

    leads = [
        fb.map_broker(AUTH_ROWS[0], CENSUS_CONTACTS["20106"]),
        fb.map_broker(AUTH_ROWS[1], CENSUS_CONTACTS["10771"]),
    ]
    inserted, updated = fb.upsert_companies(conn, leads)
    assert (inserted, updated) == (2, 0)

    changed = [dict(lead) for lead in leads]
    changed[0]["score"] = 15
    changed[0]["legal_name"] = "LONE STAR BROKERAGE INC"
    changed[0]["bond_on_file"] = "N"
    inserted2, updated2 = fb.upsert_companies(conn, changed)
    assert (inserted2, updated2) == (0, 2)

    row = conn.execute(
        "SELECT name, score, bond_status FROM companies WHERE dot = '20106'"
    ).fetchone()
    assert row == ("LONE STAR BROKERAGE INC", 15, "none")
    conn.close()


def test_main_returns_1_on_network_failure(tmp_path, monkeypatch):
    def boom(where, app_token=None, max_rows=30000):
        raise OSError("connection reset")

    monkeypatch.setattr(fb, "fetch_brokers", boom)
    rc = fb.main(["--out", str(tmp_path / "exports")])
    assert rc == 1


# ---------------------------------------------------------------------------
# broker_alerts tests
# ---------------------------------------------------------------------------
def _build_alert_db(tmp_path):
    today = dt.date.today()
    db_path = tmp_path / "crm.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(COMPANIES_DDL)
    conn.execute(TRUCKS_DDL)
    conn.execute(OUTREACH_DDL)

    brokers = [
        ("broker", "20106", "MC026825", "LONE STAR BROKERAGE", "TX", 90, "tx1@test"),
        ("broker", "30106", "MC030106", "COLD BROKERS", "TX", 95, "tx2@test"),
        ("broker", "40106", "MC040106", "BAYOU BROKERS", "TX", 70, "tx3@test"),
        ("broker", "50106", "MC050106", "PEACH FREIGHT", "GA", 60, "ga1@test"),
    ]
    for row in brokers:
        conn.execute(
            "INSERT INTO companies (type, dot, mc, name, state, score, email) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            row,
        )

    trucks = [
        ("TRK1", "DANGER_DRIVER_NAME", "empty", "Dallas", "TX",
         (today + dt.timedelta(days=2)).isoformat(), "", "Reefer"),
        ("TRK2", "Bob", "loaded", "Atlanta", "GA",
         (today + dt.timedelta(days=1)).isoformat(), "GA", "Van"),
        ("TRK3", "Al", "loaded", "Nowhere", "", None, "", None),
    ]
    for row in trucks:
        conn.execute(
            "INSERT INTO trucks (unit, driver, status, city, state, empty_date, "
            "dest_state, equipment) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            row,
        )

    conn.execute(
        "INSERT INTO outreach (company_id, name, email, type, status, intent) "
        "VALUES (2, 'COLD BROKERS', 'tx2@test', 'broker', 'cold', '')"
    )
    conn.commit()
    conn.close()
    return db_path


def _alert_args(db_path, out_dir, extra=None):
    args = [
        "--db", str(db_path),
        "--company", "Dispatch Desk Logistics",
        "--mc", "123456",
        "--phone", "2145550000",
        "--sender-name", "Sam",
        "--out", str(out_dir),
    ]
    if extra:
        args.extend(extra)
    return args


def test_alerts_match_state_skip_cold_and_no_driver(tmp_path):
    db_path = _build_alert_db(tmp_path)
    out_dir = tmp_path / "alerts"

    rc = ba.main(_alert_args(db_path, out_dir))
    assert rc == 0

    path = out_dir / ("alerts_%s.csv" % dt.date.today().isoformat())
    with open(path, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        assert reader.fieldnames == ba.ALERT_FIELDS
        rows = list(reader)

    # TRK1 (TX): tx1 + tx3 (tx2 is cold), TRK2 (GA): ga1. TRK3 skipped.
    assert len(rows) == 3
    tx_rows = [r for r in rows if r["truck_unit"] == "TRK1"]
    assert {r["to_email"] for r in tx_rows} == {"tx1@test", "tx3@test"}
    assert all("tx2@test" != r["to_email"] for r in rows)

    ga_row = [r for r in rows if r["truck_unit"] == "TRK2"][0]
    assert ga_row["to_email"] == "ga1@test"
    assert ga_row["area_state"] == "GA"
    assert ga_row["area_city"] == ""
    assert ga_row["subject"].startswith("Truck available in GA ")

    tx_row = tx_rows[0]
    assert tx_row["area_city"] == "Dallas"
    assert tx_row["equipment"] == "Reefer"
    assert "Dispatch Desk Logistics (MC 123456) will have a Reefer empty in Dallas, TX on" in tx_row["body"]
    assert "Reply STOP to opt out." in tx_row["body"]
    assert tx_row["body"].rstrip().splitlines()[-1] == "Reply STOP to opt out."
    assert all("DANGER_DRIVER_NAME" not in r["body"] for r in rows)
    assert all("DANGER_DRIVER_NAME" not in r["subject"] for r in rows)


def test_alerts_per_truck_limit(tmp_path):
    db_path = _build_alert_db(tmp_path)
    out_dir = tmp_path / "alerts"
    rc = ba.main(_alert_args(db_path, out_dir, ["--per-truck", "1"]))
    assert rc == 0

    with open(out_dir / ("alerts_%s.csv" % dt.date.today().isoformat()),
              newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))

    tx_rows = [r for r in rows if r["truck_unit"] == "TRK1"]
    assert len(tx_rows) == 1
    assert tx_rows[0]["to_email"] == "tx1@test"  # 90, cold broker excluded


def test_alerts_days_ahead_filter(tmp_path):
    db_path = _build_alert_db(tmp_path)
    out_dir = tmp_path / "alerts"
    rc = ba.main(_alert_args(db_path, out_dir, ["--days-ahead", "1"]))
    assert rc == 0

    with open(out_dir / ("alerts_%s.csv" % dt.date.today().isoformat()),
              newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))

    assert {r["truck_unit"] for r in rows} == {"TRK2"}
    assert len(rows) == 1


def test_queue_is_idempotent(tmp_path):
    db_path = _build_alert_db(tmp_path)
    out_dir = tmp_path / "alerts"

    rc = ba.main(_alert_args(db_path, out_dir, ["--queue"]))
    assert rc == 0

    conn = sqlite3.connect(str(db_path))
    total_after_first = conn.execute(
        "SELECT COUNT(*) FROM outreach").fetchone()[0]
    assert total_after_first == 4  # 1 cold + 3 queued
    queued = conn.execute(
        "SELECT name, type, status, intent FROM outreach WHERE email = 'tx1@test'"
    ).fetchone()
    assert queued == ("LONE STAR BROKERAGE", "broker", "new", "capacity_alert")
    conn.close()

    rc = ba.main(_alert_args(db_path, out_dir, ["--queue"]))
    assert rc == 0

    conn = sqlite3.connect(str(db_path))
    total_after_second = conn.execute(
        "SELECT COUNT(*) FROM outreach").fetchone()[0]
    assert total_after_second == total_after_first
    conn.close()


def test_truck_area_and_within_days():
    empty = {"unit": "T1", "status": "empty", "city": "Dallas", "state": "TX",
             "empty_date": None, "dest_state": "", "equipment": None}
    city, state, available, equipment = ba.truck_area(empty)
    assert (city, state, available, equipment) == ("Dallas", "TX", "today", "Van")

    loaded = {"unit": "T2", "status": "loaded", "city": "Atlanta",
              "state": "GA", "empty_date": "2026-12-12", "dest_state": "GA",
              "equipment": "Reefer"}
    city, state, available, equipment = ba.truck_area(loaded)
    assert (city, state, available, equipment) == ("", "GA", "2026-12-12", "Reefer")

    today = dt.date(2026, 12, 10)
    assert ba.within_days("2026-12-12", 3, today) is True
    assert ba.within_days("2026-12-20", 3, today) is False
    assert ba.within_days(None, 3, today) is True
    assert ba.within_days("garbage", 3, today) is True
=== FILE: .github/workflows/fmcsa-brokers.yml ===
name: FMCSA broker list refresh

on:
  schedule:
    - cron: '0 2 * * 1'
  workflow_dispatch:
    inputs:
      states:
        description: 'Comma separated state codes (optional, e.g. TX,CA)'
        required: false
        default: ''

permissions:
  contents: write

concurrency:
  group: fmcsa-brokers
  cancel-in-progress: false

jobs:
  refresh:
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

      - name: Run broker tests
        run: pytest backend/test_brokers.py -q

      - name: Refresh FMCSA broker list
        env:
          SOCRATA_APP_TOKEN: ${{ secrets.SOCRATA_APP_TOKEN }}
          STATES_INPUT: ${{ inputs.states || '' }}
        run: |
          set -euo pipefail
          ARGS=(--out exports/fmcsa)
          if [ -n "${STATES_INPUT:-}" ]; then
            ARGS+=(--states "$STATES_INPUT")
          fi
          python backend/fmcsa_brokers.py "${ARGS[@]}"

      - name: Upload broker list artifact
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: fmcsa-brokers
          path: exports/fmcsa/brokers_*.csv
          retention-days: 14
          if-no-files-found: warn

      - name: Commit broker list
        run: |
          set -euo pipefail
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add exports/fmcsa/brokers_latest.csv
          if git diff --cached --quiet; then
            echo "No changes in brokers_latest.csv - nothing to commit."
          else
            git commit -m "data: FMCSA brokers $(date -u +%Y-%m-%d)"
            git pull --rebase --autostash
            git push
          fi