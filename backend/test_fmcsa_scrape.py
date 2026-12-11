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
