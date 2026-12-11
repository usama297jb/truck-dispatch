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
    filtered = fb.filter_brokers(AUTH_ROWS, skip_undeliverable=True)
    dots = {row["dot_number"] for row in filtered}
    assert "00099999" not in dots
    assert len(filtered) == 3

    pure = fb.filter_brokers(AUTH_ROWS, pure_brokers=True, skip_undeliverable=True)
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

    rc = fb.main(["--skip-undeliverable", "--out", str(out_dir), "--db", str(db_path)])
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
    rc = fb.main(["--skip-undeliverable", "--out", str(out_dir), "--db", str(db_path)])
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
    rc = fb.main(["--skip-undeliverable", "--out", str(out_dir), "--pure-brokers"])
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
    rc = fb.main(["--skip-undeliverable", "--out", str(tmp_path / "exports")])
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
