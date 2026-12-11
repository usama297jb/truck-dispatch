=== FILE: backend/ifta.py ===
import csv
import io
import re
from datetime import date, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel

import db


JURISDICTIONS = {
    "AL", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "ID", "IL", "IN",
    "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT",
    "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA",
    "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
    "AB", "BC", "MB", "NB", "NL", "NS", "ON", "PE", "QC", "SK",
}

DISCLAIMER = "Working estimate. Verify miles and current tax rates before filing."

_QUARTER_RE = re.compile(r"^(\d{4})-Q([1-4])$")


# ---------------------------------------------------------------- pure helpers
def parse_state(text: Optional[str]) -> Optional[str]:
    if not text:
        return None
    parts = str(text).replace(",", " ").split()
    if not parts:
        return None
    last = parts[-1].upper()
    return last if last in JURISDICTIONS else None


def estimate_split(origin_state: Optional[str], dest_state: Optional[str], miles) -> List[Any]:
    if origin_state not in JURISDICTIONS or dest_state not in JURISDICTIONS:
        return []
    try:
        m = float(miles)
    except (TypeError, ValueError):
        return []
    if m < 0:
        return []
    if origin_state == dest_state:
        return [(origin_state, round(m, 1))]
    half = round(m / 2.0, 1)
    other = round(m - half, 1)
    return [(origin_state, half), (dest_state, other)]


def quarter_of(d) -> str:
    if isinstance(d, str):
        d = date.fromisoformat(d[:10])
    return f"{d.year}-Q{(d.month - 1) // 3 + 1}"


def is_valid_quarter(q) -> bool:
    return isinstance(q, str) and bool(_QUARTER_RE.match(q))


def quarter_range(quarter: str):
    m = _QUARTER_RE.match(quarter)
    if not m:
        raise ValueError("Invalid quarter")
    year = int(m.group(1))
    qn = int(m.group(2))
    start_month = (qn - 1) * 3 + 1
    start = date(year, start_month, 1)
    if qn == 4:
        end = date(year, 12, 31)
    else:
        end = date(year, start_month + 3, 1) - timedelta(days=1)
    return start.isoformat(), end.isoformat()


def build_report(miles_rows, fuel_rows, rates) -> Dict[str, Any]:
    fleet_miles = 0.0
    fleet_gallons = 0.0
    estimated_total = 0.0
    per: Dict[str, Dict[str, float]] = {}

    def bucket(code: str) -> Dict[str, float]:
        if code not in per:
            per[code] = {"miles": 0.0, "paid": 0.0, "est": 0.0}
        return per[code]

    for r in miles_rows or []:
        code = r["jurisdiction"]
        m = float(r["miles"] or 0)
        est = int(r["estimated"] or 0)
        fleet_miles += m
        b = bucket(code)
        b["miles"] += m
        if est:
            b["est"] += m
            estimated_total += m

    for r in fuel_rows or []:
        code = r["jurisdiction"]
        g = float(r["gallons"] or 0)
        fleet_gallons += g
        bucket(code)["paid"] += g

    fleet_mpg = (fleet_miles / fleet_gallons) if fleet_gallons > 0 else 0.0
    rate_map = {str(k).upper(): float(v) for k, v in (rates or {}).items()}

    lines = []
    total_tax = 0.0
    missing: List[str] = []
    for code in sorted(per.keys()):
        d = per[code]
        miles = round(d["miles"], 2)
        paid = round(d["paid"], 2)
        taxable = round(miles / fleet_mpg, 2) if fleet_mpg > 0 else 0.0
        net = round(taxable - paid, 2)
        rate = rate_map.get(code)
        if rate is not None:
            rate_out = round(rate, 2)
            tax = round(net * rate, 2)
            total_tax += tax
        else:
            rate_out = None
            tax = None
            if miles > 0 or paid > 0:
                missing.append(code)
        lines.append({
            "jurisdiction": code,
            "miles": miles,
            "taxable_gallons": taxable,
            "paid_gallons": paid,
            "net_gallons": net,
            "rate": rate_out,
            "tax": tax,
            "estimated_miles": round(d["est"], 2),
        })

    est_share = round(estimated_total / fleet_miles, 2) if fleet_miles > 0 else 0.0

    return {
        "fleet_miles": round(fleet_miles, 2),
        "fleet_gallons": round(fleet_gallons, 2),
        "fleet_mpg": round(fleet_mpg, 2),
        "lines": lines,
        "total_tax": round(total_tax, 2),
        "missing_rates": missing,
        "estimated_share": est_share,
    }


# ---------------------------------------------------------------- schema
def _ensure_tables(con) -> None:
    con.executescript(
        """
        CREATE TABLE IF NOT EXISTS ifta_miles(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            quarter TEXT NOT NULL,
            truck_unit TEXT NOT NULL,
            jurisdiction TEXT NOT NULL,
            miles REAL NOT NULL CHECK(miles >= 0),
            source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual','load_estimate')),
            load_id TEXT,
            estimated INTEGER NOT NULL DEFAULT 0,
            note TEXT,
            created_by TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS ifta_fuel(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            quarter TEXT NOT NULL,
            truck_unit TEXT NOT NULL,
            jurisdiction TEXT NOT NULL,
            purchased_on TEXT NOT NULL,
            gallons REAL NOT NULL CHECK(gallons > 0),
            amount REAL,
            vendor TEXT,
            created_by TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS ifta_rates(
            quarter TEXT NOT NULL,
            jurisdiction TEXT NOT NULL,
            rate_per_gallon REAL NOT NULL CHECK(rate_per_gallon >= 0),
            PRIMARY KEY(quarter, jurisdiction)
        );
        """
    )


class FromLoadsIn(BaseModel):
    quarter: str
    truck_unit: Optional[str] = None


class MilesCreate(BaseModel):
    quarter: str
    truck_unit: str
    jurisdiction: str
    miles: float
    note: Optional[str] = None


class MilesPatch(BaseModel):
    miles: Optional[float] = None
    jurisdiction: Optional[str] = None
    note: Optional[str] = None


class FuelCreate(BaseModel):
    truck_unit: str
    jurisdiction: str
    purchased_on: str
    gallons: float
    amount: Optional[float] = None
    vendor: Optional[str] = None


class RatesPut(BaseModel):
    rates: Dict[str, float]


def _require_quarter(q: str) -> str:
    if not is_valid_quarter(q):
        raise HTTPException(422, "Invalid quarter; expected YYYY-Q1..Q4")
    return q


def _require_jurisdiction(code: str) -> str:
    if not isinstance(code, str) or code.strip().upper() not in JURISDICTIONS:
        raise HTTPException(422, f"Invalid jurisdiction: {code}")
    return code.strip().upper()


def _connect():
    con = db.connect()
    _ensure_tables(con)
    con.commit()
    return con


# ---------------------------------------------------------------- router
def make_router(current_user, admin_only):
    router = APIRouter(prefix="/api/ifta", tags=["ifta"])

    # ------------------------------------------------------ miles
    @router.post("/miles/from-loads")
    def miles_from_loads(payload: FromLoadsIn, user: dict = Depends(current_user)):
        _require_quarter(payload.quarter)
        con = _connect()
        try:
            start, end = quarter_range(payload.quarter)
            sql = (
                "SELECT id, origin, dest, miles, truck_unit FROM loads "
                "WHERE status='delivered' AND miles > 0 AND truck_unit IS NOT NULL "
                "AND date(booked_at) >= date(?) AND date(booked_at) <= date(?)"
            )
            params = [start, end]
            if payload.truck_unit:
                sql += " AND truck_unit = ?"
                params.append(payload.truck_unit)
            loads = con.execute(sql, params).fetchall()

            imported = 0
            skipped_existing = 0
            skipped_unknown = 0
            rows_created = 0

            for l in loads:
                exists = con.execute(
                    "SELECT 1 FROM ifta_miles WHERE load_id = ? LIMIT 1", (l["id"],)
                ).fetchone()
                if exists:
                    skipped_existing += 1
                    continue
                o = parse_state(l["origin"])
                d = parse_state(l["dest"])
                if not o or not d:
                    skipped_unknown += 1
                    continue
                split = estimate_split(o, d, l["miles"])
                if not split:
                    skipped_unknown += 1
                    continue
                for code, m in split:
                    con.execute(
                        "INSERT INTO ifta_miles(quarter, truck_unit, jurisdiction, miles, "
                        "source, load_id, estimated, note, created_by) "
                        "VALUES(?,?,?,?,?,?,?,?,?)",
                        (payload.quarter, l["truck_unit"], code, m, "load_estimate",
                         l["id"], 1, None, user["username"]),
                    )
                    rows_created += 1
                imported += 1

            db.audit(con, user["username"], "ifta.miles.from_loads", payload.quarter)
            con.commit()
            return {
                "imported_loads": imported,
                "skipped_existing": skipped_existing,
                "skipped_unknown_state": skipped_unknown,
                "rows_created": rows_created,
            }
        finally:
            con.close()

    @router.get("/miles")
    def list_miles(
        quarter: str = Query(...),
        truck_unit: Optional[str] = Query(None),
        user: dict = Depends(current_user),
    ):
        _require_quarter(quarter)
        con = _connect()
        try:
            sql = "SELECT * FROM ifta_miles WHERE quarter = ?"
            params: List[Any] = [quarter]
            if truck_unit:
                sql += " AND truck_unit = ?"
                params.append(truck_unit)
            sql += " ORDER BY jurisdiction, id"
            rows = con.execute(sql, params).fetchall()
            return [dict(r) for r in rows]
        finally:
            con.close()

    @router.post("/miles", status_code=201)
    def create_miles(payload: MilesCreate, user: dict = Depends(current_user)):
        _require_quarter(payload.quarter)
        code = _require_jurisdiction(payload.jurisdiction)
        if payload.miles < 0:
            raise HTTPException(422, "miles must be >= 0")
        con = _connect()
        try:
            cur = con.execute(
                "INSERT INTO ifta_miles(quarter, truck_unit, jurisdiction, miles, "
                "source, load_id, estimated, note, created_by) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (payload.quarter, payload.truck_unit, code, float(payload.miles),
                 "manual", None, 0, payload.note, user["username"]),
            )
            new_id = cur.lastrowid
            db.audit(con, user["username"], "ifta.miles.create", str(new_id))
            con.commit()
            row = con.execute("SELECT * FROM ifta_miles WHERE id = ?", (new_id,)).fetchone()
            return dict(row)
        finally:
            con.close()

    @router.patch("/miles/{row_id}")
    def patch_miles(row_id: int, payload: MilesPatch, user: dict = Depends(current_user)):
        con = _connect()
        try:
            row = con.execute("SELECT * FROM ifta_miles WHERE id = ?", (row_id,)).fetchone()
            if not row:
                raise HTTPException(404, "Not found")
            sets: List[str] = []
            params: List[Any] = []
            reset_estimated = False
            if payload.miles is not None:
                if payload.miles < 0:
                    raise HTTPException(422, "miles must be >= 0")
                sets.append("miles = ?")
                params.append(float(payload.miles))
                reset_estimated = True
            if payload.jurisdiction is not None:
                code = _require_jurisdiction(payload.jurisdiction)
                sets.append("jurisdiction = ?")
                params.append(code)
                reset_estimated = True
            if payload.note is not None:
                sets.append("note = ?")
                params.append(payload.note)
            if reset_estimated:
                sets.append("estimated = 0")
                sets.append("source = 'manual'")
            if sets:
                params.append(row_id)
                con.execute(
                    f"UPDATE ifta_miles SET {', '.join(sets)} WHERE id = ?", params
                )
                db.audit(con, user["username"], "ifta.miles.update", str(row_id))
                con.commit()
            row = con.execute("SELECT * FROM ifta_miles WHERE id = ?", (row_id,)).fetchone()
            return dict(row)
        finally:
            con.close()

    @router.delete("/miles/{row_id}")
    def delete_miles(row_id: int, user: dict = Depends(current_user)):
        con = _connect()
        try:
            row = con.execute("SELECT id FROM ifta_miles WHERE id = ?", (row_id,)).fetchone()
            if not row:
                raise HTTPException(404, "Not found")
            con.execute("DELETE FROM ifta_miles WHERE id = ?", (row_id,))
            db.audit(con, user["username"], "ifta.miles.delete", str(row_id))
            con.commit()
            return {"deleted": row_id}
        finally:
            con.close()

    # ------------------------------------------------------ fuel
    @router.get("/fuel")
    def list_fuel(
        quarter: str = Query(...),
        truck_unit: Optional[str] = Query(None),
        user: dict = Depends(current_user),
    ):
        _require_quarter(quarter)
        con = _connect()
        try:
            sql = "SELECT * FROM ifta_fuel WHERE quarter = ?"
            params: List[Any] = [quarter]
            if truck_unit:
                sql += " AND truck_unit = ?"
                params.append(truck_unit)
            sql += " ORDER BY purchased_on, id"
            rows = con.execute(sql, params).fetchall()
            return [dict(r) for r in rows]
        finally:
            con.close()

    @router.post("/fuel", status_code=201)
    def create_fuel(payload: FuelCreate, user: dict = Depends(current_user)):
        code = _require_jurisdiction(payload.jurisdiction)
        try:
            d = date.fromisoformat(payload.purchased_on[:10])
        except (TypeError, ValueError):
            raise HTTPException(422, "purchased_on must be YYYY-MM-DD")
        if payload.gallons <= 0:
            raise HTTPException(422, "gallons must be > 0")
        if payload.amount is not None and payload.amount < 0:
            raise HTTPException(422, "amount must be >= 0")
        q = quarter_of(d)
        con = _connect()
        try:
            cur = con.execute(
                "INSERT INTO ifta_fuel(quarter, truck_unit, jurisdiction, purchased_on, "
                "gallons, amount, vendor, created_by) VALUES(?,?,?,?,?,?,?,?)",
                (q, payload.truck_unit, code, d.isoformat(), float(payload.gallons),
                 None if payload.amount is None else float(payload.amount),
                 payload.vendor, user["username"]),
            )
            new_id = cur.lastrowid
            db.audit(con, user["username"], "ifta.fuel.create", str(new_id))
            con.commit()
            row = con.execute("SELECT * FROM ifta_fuel WHERE id = ?", (new_id,)).fetchone()
            return dict(row)
        finally:
            con.close()

    @router.delete("/fuel/{row_id}")
    def delete_fuel(row_id: int, user: dict = Depends(current_user)):
        con = _connect()
        try:
            row = con.execute("SELECT id FROM ifta_fuel WHERE id = ?", (row_id,)).fetchone()
            if not row:
                raise HTTPException(404, "Not found")
            con.execute("DELETE FROM ifta_fuel WHERE id = ?", (row_id,))
            db.audit(con, user["username"], "ifta.fuel.delete", str(row_id))
            con.commit()
            return {"deleted": row_id}
        finally:
            con.close()

    @router.post("/fuel/import")
    async def import_fuel(
        file: UploadFile = File(...),
        user: dict = Depends(current_user),
    ):
        raw = await file.read()
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            raise HTTPException(422, "File must be UTF-8 text")
        rows = list(csv.reader(io.StringIO(text)))
        if not rows:
            raise HTTPException(422, "Empty CSV")
        header = [h.strip().lower() for h in rows[0]]
        required = ["date", "truck", "state", "gallons", "amount", "vendor"]
        for col in required:
            if col not in header:
                raise HTTPException(422, f"Missing column: {col}")
        idx = {col: header.index(col) for col in required}
        data = rows[1:]
        if len(data) > 5000:
            raise HTTPException(422, "Too many rows (max 5000)")

        parsed: List[Any] = []
        errors: List[Dict[str, Any]] = []
        for i, r in enumerate(data, start=2):
            if not any((c or "").strip() for c in r):
                continue
            try:
                if len(r) < len(header):
                    r = r + [""] * (len(header) - len(r))
                date_s = (r[idx["date"]] or "").strip()
                truck = (r[idx["truck"]] or "").strip()
                state = (r[idx["state"]] or "").strip().upper()
                gallons_s = (r[idx["gallons"]] or "").strip()
                amount_s = (r[idx["amount"]] or "").strip()
                vendor = (r[idx["vendor"]] or "").strip() or None

                if not truck:
                    raise ValueError("empty truck")
                if state not in JURISDICTIONS:
                    raise ValueError(f"invalid state: {state or '(blank)'}")
                try:
                    d = date.fromisoformat(date_s)
                except (TypeError, ValueError):
                    raise ValueError(f"invalid date: {date_s or '(blank)'}")
                try:
                    gallons = float(gallons_s)
                except (TypeError, ValueError):
                    raise ValueError(f"invalid gallons: {gallons_s or '(blank)'}")
                if gallons <= 0:
                    raise ValueError("gallons must be > 0")
                amount: Optional[float] = None
                if amount_s:
                    try:
                        amount = float(amount_s)
                    except ValueError:
                        raise ValueError(f"invalid amount: {amount_s}")
                    if amount < 0:
                        raise ValueError("amount must be >= 0")
                parsed.append((d.isoformat(), quarter_of(d), truck, state, gallons, amount, vendor))
            except ValueError as exc:
                errors.append({"line": i, "message": str(exc)})

        if errors:
            return {"imported": 0, "errors": errors}

        con = _connect()
        try:
            for ds, q, truck, state, gallons, amount, vendor in parsed:
                con.execute(
                    "INSERT INTO ifta_fuel(quarter, truck_unit, jurisdiction, purchased_on, "
                    "gallons, amount, vendor, created_by) VALUES(?,?,?,?,?,?,?,?)",
                    (q, truck, state, ds, gallons, amount, vendor, user["username"]),
                )
            db.audit(con, user["username"], "ifta.fuel.import", str(len(parsed)))
            con.commit()
            return {"imported": len(parsed), "errors": []}
        finally:
            con.close()

    # ------------------------------------------------------ rates
    @router.get("/rates/{quarter}")
    def get_rates(quarter: str, user: dict = Depends(current_user)):
        _require_quarter(quarter)
        con = _connect()
        try:
            rows = con.execute(
                "SELECT jurisdiction, rate_per_gallon FROM ifta_rates WHERE quarter = ?",
                (quarter,),
            ).fetchall()
            return {
                "quarter": quarter,
                "rates": {r["jurisdiction"]: r["rate_per_gallon"] for r in rows},
            }
        finally:
            con.close()

    @router.put("/rates/{quarter}")
    def put_rates(
        quarter: str,
        payload: RatesPut,
        user: dict = Depends(current_user),
        _admin=Depends(admin_only),
    ):
        _require_quarter(quarter)
        con = _connect()
        try:
            for raw_code, rate in payload.rates.items():
                code = _require_jurisdiction(raw_code)
                try:
                    r = float(rate)
                except (TypeError, ValueError):
                    raise HTTPException(422, f"Invalid rate for {raw_code}")
                if r < 0:
                    raise HTTPException(422, f"Rate must be >= 0 for {raw_code}")
                con.execute(
                    "INSERT INTO ifta_rates(quarter, jurisdiction, rate_per_gallon) "
                    "VALUES(?,?,?) ON CONFLICT(quarter, jurisdiction) "
                    "DO UPDATE SET rate_per_gallon = excluded.rate_per_gallon",
                    (quarter, code, r),
                )
            db.audit(con, user["username"], "ifta.rates.put", quarter)
            con.commit()
            return {"quarter": quarter, "count": len(payload.rates)}
        finally:
            con.close()

    # ------------------------------------------------------ report
    def _collect(con, quarter, truck_unit):
        msql = "SELECT * FROM ifta_miles WHERE quarter = ?"
        mparams: List[Any] = [quarter]
        if truck_unit:
            msql += " AND truck_unit = ?"
            mparams.append(truck_unit)
        miles_rows = con.execute(msql, mparams).fetchall()

        fsql = "SELECT * FROM ifta_fuel WHERE quarter = ?"
        fparams: List[Any] = [quarter]
        if truck_unit:
            fsql += " AND truck_unit = ?"
            fparams.append(truck_unit)
        fuel_rows = con.execute(fsql, fparams).fetchall()

        rate_rows = con.execute(
            "SELECT jurisdiction, rate_per_gallon FROM ifta_rates WHERE quarter = ?",
            (quarter,),
        ).fetchall()
        rates = {r["jurisdiction"]: r["rate_per_gallon"] for r in rate_rows}
        return miles_rows, fuel_rows, rates

    @router.get("/report")
    def get_report(
        quarter: str = Query(...),
        truck_unit: Optional[str] = Query(None),
        user: dict = Depends(current_user),
    ):
        _require_quarter(quarter)
        con = _connect()
        try:
            miles_rows, fuel_rows, rates = _collect(con, quarter, truck_unit)
            report = build_report(miles_rows, fuel_rows, rates)
            report["quarter"] = quarter
            report["disclaimer"] = DISCLAIMER
            return report
        finally:
            con.close()

    @router.get("/report.csv")
    def get_report_csv(
        quarter: str = Query(...),
        truck_unit: Optional[str] = Query(None),
        user: dict = Depends(current_user),
    ):
        _require_quarter(quarter)
        con = _connect()
        try:
            miles_rows, fuel_rows, rates = _collect(con, quarter, truck_unit)
            report = build_report(miles_rows, fuel_rows, rates)
        finally:
            con.close()

        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow([
            "Jurisdiction", "Miles", "Taxable Gallons", "Paid Gallons",
            "Net Gallons", "Rate", "Tax", "Estimated Miles",
        ])
        for line in report["lines"]:
            w.writerow([
                line["jurisdiction"],
                line["miles"],
                line["taxable_gallons"],
                line["paid_gallons"],
                line["net_gallons"],
                "" if line["rate"] is None else line["rate"],
                "" if line["tax"] is None else line["tax"],
                line["estimated_miles"],
            ])
        w.writerow([
            "TOTAL", report["fleet_miles"], "", "", "", "", report["total_tax"], "",
        ])
        w.writerow([])
        w.writerow([DISCLAIMER])

        filename = f"ifta-report-{quarter}.csv"
        return Response(
            content=buf.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    return router
=== FILE: backend/test_ifta.py ===
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

import db
from ifta import (
    build_report,
    estimate_split,
    make_router,
    parse_state,
    quarter_of,
    quarter_range,
)


@pytest.fixture
def app_client(tmp_path, monkeypatch):
    db_path = str(tmp_path / "ifta_test.db")

    def fake_connect():
        con = sqlite3.connect(db_path)
        con.row_factory = sqlite3.Row
        return con

    monkeypatch.setattr(db, "connect", fake_connect)

    audits = []

    def fake_audit(con, username, action, obj, ip=""):
        audits.append({"username": username, "action": action, "obj": obj})

    monkeypatch.setattr(db, "audit", fake_audit)

    con = fake_connect()
    con.executescript(
        """
        CREATE TABLE trucks(unit TEXT PRIMARY KEY, make TEXT, model TEXT);
        CREATE TABLE loads(
            id TEXT PRIMARY KEY,
            origin TEXT,
            dest TEXT,
            dest_state TEXT,
            miles INTEGER,
            status TEXT,
            truck_unit TEXT,
            booked_at TEXT
        );
        """
    )
    con.execute("INSERT INTO trucks(unit) VALUES('T1')")
    con.execute(
        "INSERT INTO loads(id, origin, dest, miles, status, truck_unit, booked_at) "
        "VALUES(?,?,?,?,?,?,?)",
        ("L1", "Macon GA", "Orlando, FL", 400, "delivered", "T1", "2026-11-01T10:00:00"),
    )
    con.execute(
        "INSERT INTO loads(id, origin, dest, miles, status, truck_unit, booked_at) "
        "VALUES(?,?,?,?,?,?,?)",
        ("L2", "Dallas TX", "Houston TX", 240, "delivered", "T1", "2026-10-15T08:00:00"),
    )
    con.execute(
        "INSERT INTO loads(id, origin, dest, miles, status, truck_unit, booked_at) "
        "VALUES(?,?,?,?,?,?,?)",
        ("L3", "Atlanta GA", "Somewhere", 100, "delivered", "T1", "2026-10-20T12:00:00"),
    )
    con.commit()
    con.close()

    app = FastAPI()

    def current_user(x_test_user: str = Header(None)):
        if x_test_user == "admin":
            return {"id": 1, "username": "admin", "role": "admin"}
        return {"id": 2, "username": x_test_user or "alice", "role": "dispatcher"}

    def admin_only(user=Depends(current_user)):
        if user.get("role") != "admin":
            raise HTTPException(403, "Admin only")
        return user

    app.include_router(make_router(current_user, admin_only))
    client = TestClient(app)
    return SimpleNamespace(client=client, audits=audits, db_path=db_path)


# ----------------------------------------------------------------- pure
def test_parse_state_variants():
    assert parse_state("Macon GA") == "GA"
    assert parse_state("Macon, GA") == "GA"
    assert parse_state("Macon,GA") == "GA"
    assert parse_state("Dallas TX") == "TX"
    assert parse_state("Toronto ON") == "ON"
    assert parse_state("Somewhere") is None
    assert parse_state("") is None
    assert parse_state(None) is None
    assert parse_state("Anchorage AK") is None
    assert parse_state("Honolulu HI") is None
    assert parse_state("Washington DC") is None


def test_estimate_split_same_diff_unknown_and_exact_sum():
    assert estimate_split("GA", "GA", 100) == [("GA", 100.0)]
    sp = estimate_split("GA", "FL", 400)
    assert sp == [("GA", 200.0), ("FL", 200.0)]
    assert sum(m for _, m in sp) == 400
    odd = estimate_split("GA", "FL", 101)
    assert len(odd) == 2
    assert abs(sum(m for _, m in odd) - 101) < 1e-9
    assert odd[0][0] == "GA" and odd[1][0] == "FL"
    assert estimate_split("GA", "XX", 100) == []
    assert estimate_split("XX", "GA", 100) == []
    assert estimate_split("GA", "FL", 0) == [("GA", 0.0), ("FL", 0.0)]


def test_quarter_validation():
    assert quarter_of("2026-10-15") == "2026-Q4"
    assert quarter_of("2026-01-01") == "2026-Q1"
    assert quarter_of("2026-03-31") == "2026-Q1"
    assert quarter_of("2026-04-01") == "2026-Q2"
    assert quarter_range("2026-Q4") == ("2026-10-01", "2026-12-31")
    assert quarter_range("2026-Q1") == ("2026-01-01", "2026-03-31")
    assert quarter_range("2026-Q2") == ("2026-04-01", "2026-06-30")


# ----------------------------------------------------------------- endpoints
def test_from_loads_import_and_skip_existing(app_client):
    c = app_client.client
    r = c.post("/api/ifta/miles/from-loads", json={"quarter": "2026-Q4"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["imported_loads"] == 2
    assert body["rows_created"] == 3
    assert body["skipped_unknown_state"] == 1
    assert body["skipped_existing"] == 0

    rows = c.get("/api/ifta/miles", params={"quarter": "2026-Q4"}).json()
    assert len(rows) == 3
    by = {row["jurisdiction"]: row for row in rows}
    assert set(by.keys()) == {"GA", "FL", "TX"}
    assert by["GA"]["miles"] == 200
    assert by["FL"]["miles"] == 200
    assert by["TX"]["miles"] == 240
    assert all(row["estimated"] == 1 for row in rows)
    assert all(row["source"] == "load_estimate" for row in rows)

    r2 = c.post("/api/ifta/miles/from-loads", json={"quarter": "2026-Q4"}).json()
    assert r2["imported_loads"] == 0
    assert r2["skipped_existing"] == 2
    assert r2["rows_created"] == 0
    assert len(c.get("/api/ifta/miles", params={"quarter": "2026-Q4"}).json()) == 3


def test_manual_edit_clears_estimated(app_client):
    c = app_client.client
    c.post("/api/ifta/miles/from-loads", json={"quarter": "2026-Q4"})
    rows = c.get("/api/ifta/miles", params={"quarter": "2026-Q4"}).json()
    ga = [r for r in rows if r["jurisdiction"] == "GA"][0]
    assert ga["estimated"] == 1
    r = c.patch(f"/api/ifta/miles/{ga['id']}", json={"miles": 150})
    assert r.status_code == 200
    upd = r.json()
    assert upd["estimated"] == 0
    assert upd["source"] == "manual"
    assert upd["miles"] == 150


def test_fuel_validation_and_quarter_derivation(app_client):
    c = app_client.client
    bad_state = c.post("/api/ifta/fuel", json={
        "truck_unit": "T1", "jurisdiction": "ZZ",
        "purchased_on": "2026-11-15", "gallons": 50,
    })
    assert bad_state.status_code == 422
    zero_gal = c.post("/api/ifta/fuel", json={
        "truck_unit": "T1", "jurisdiction": "GA",
        "purchased_on": "2026-11-15", "gallons": 0,
    })
    assert zero_gal.status_code == 422
    good = c.post("/api/ifta/fuel", json={
        "truck_unit": "T1", "jurisdiction": "GA",
        "purchased_on": "2026-11-15", "gallons": 50.5, "amount": 150, "vendor": "Pilot",
    })
    assert good.status_code == 201
    body = good.json()
    assert body["quarter"] == "2026-Q4"
    assert body["gallons"] == 50.5


def test_csv_import_success_and_all_or_nothing(app_client):
    c = app_client.client
    good_csv = (
        "date,truck,state,gallons,amount,vendor\n"
        "2026-10-05,T1,GA,100,300,Pilot\n"
        "2026-10-06,T1,FL,120,360,Love's\n"
    )
    r = c.post("/api/ifta/fuel/import", files={"file": ("f.csv", good_csv, "text/csv")})
    assert r.status_code == 200
    body = r.json()
    assert body["imported"] == 2
    assert body["errors"] == []

    bad_csv = (
        "date,truck,state,gallons,amount,vendor\n"
        "2026-10-07,T1,GA,100,300,Pilot\n"
        "2026-10-08,T1,ZZ,100,300,Pilot\n"
    )
    r2 = c.post("/api/ifta/fuel/import", files={"file": ("f.csv", bad_csv, "text/csv")})
    assert r2.status_code == 200
    body2 = r2.json()
    assert body2["imported"] == 0
    assert len(body2["errors"]) == 1
    assert body2["errors"][0]["line"] == 3

    rows = c.get("/api/ifta/fuel", params={"quarter": "2026-Q4"}).json()
    assert len(rows) == 2


def test_non_admin_cannot_put_rates(app_client):
    c = app_client.client
    r = c.put(
        "/api/ifta/rates/2026-Q4",
        json={"rates": {"GA": 0.30}},
        headers={"X-Test-User": "alice"},
    )
    assert r.status_code == 403

    ok = c.put(
        "/api/ifta/rates/2026-Q4",
        json={"rates": {"GA": 0.30}},
        headers={"X-Test-User": "admin"},
    )
    assert ok.status_code == 200

    bad = c.put(
        "/api/ifta/rates/2026-Q4",
        json={"rates": {"ZZ": 0.30}},
        headers={"X-Test-User": "admin"},
    )
    assert bad.status_code == 422


def test_report_math_with_credit_and_missing_rates(app_client):
    c = app_client.client
    q = "2025-Q1"

    # Miles: GA 1000, FL 1000 (total 2000)
    c.post("/api/ifta/miles", json={
        "quarter": q, "truck_unit": "T1", "jurisdiction": "GA", "miles": 1000,
    })
    c.post("/api/ifta/miles", json={
        "quarter": q, "truck_unit": "T1", "jurisdiction": "FL", "miles": 1000,
    })

    # Mark the GA row as estimated (simulating load-estimate provenance).
    con = sqlite3.connect(app_client.db_path)
    con.execute(
        "UPDATE ifta_miles SET estimated = 1 WHERE quarter = ? AND jurisdiction = 'GA'",
        (q,),
    )
    con.commit()
    con.close()

    # Fuel: 100 gal in GA
    c.post("/api/ifta/fuel", json={
        "truck_unit": "T1", "jurisdiction": "GA",
        "purchased_on": "2025-02-10", "gallons": 100, "amount": 300,
    })

    # Rate only for GA
    c.put("/api/ifta/rates/2025-Q1", json={"rates": {"GA": 0.30}},
          headers={"X-Test-User": "admin"})

    r = c.get("/api/ifta/report", params={"quarter": q})
    assert r.status_code == 200
    rep = r.json()

    # Hand computation:
    #   fleet_miles   = 1000 + 1000 = 2000
    #   fleet_gallons = 100
    #   fleet_mpg     = 2000 / 100 = 20.0
    #   GA: miles 1000, paid 100, taxable = 1000/20 = 50, net = 50 - 100 = -50,
    #       rate 0.30, tax = -50 * 0.30 = -15.00  (credit)
    #   FL: miles 1000, paid 0,   taxable = 1000/20 = 50, net = 50,
    #       rate missing -> tax None
    #   total_tax = -15.00
    #   missing_rates = ['FL']
    #   estimated_share = 1000 / 2000 = 0.5
    assert rep["fleet_miles"] == 2000
    assert rep["fleet_gallons"] == 100
    assert rep["fleet_mpg"] == 20.0
    ga = [line for line in rep["lines"] if line["jurisdiction"] == "GA"][0]
    fl = [line for line in rep["lines"] if line["jurisdiction"] == "FL"][0]
    assert ga["miles"] == 1000
    assert ga["paid_gallons"] == 100
    assert ga["taxable_gallons"] == 50
    assert ga["net_gallons"] == -50
    assert ga["rate"] == 0.30
    assert ga["tax"] == -15.0
    assert ga["estimated_miles"] == 1000
    assert fl["miles"] == 1000
    assert fl["paid_gallons"] == 0
    assert fl["taxable_gallons"] == 50
    assert fl["net_gallons"] == 50
    assert fl["rate"] is None
    assert fl["tax"] is None
    assert rep["total_tax"] == -15.0
    assert rep["missing_rates"] == ["FL"]
    assert rep["estimated_share"] == 0.5


def test_report_csv_has_header_totals_and_disclaimer(app_client):
    c = app_client.client
    q = "2025-Q2"
    c.post("/api/ifta/miles", json={
        "quarter": q, "truck_unit": "T1", "jurisdiction": "GA", "miles": 100,
    })
    r = c.get("/api/ifta/report.csv", params={"quarter": q})
    assert r.status_code == 200
    cd = r.headers.get("content-disposition", "")
    assert "attachment" in cd
    assert "ifta-report-2025-Q2.csv" in cd
    lines = r.text.splitlines()
    assert lines[0].startswith("Jurisdiction,")
    assert any("Working estimate. Verify miles and current tax rates before filing." in ln
               for ln in lines)
    assert any(ln.startswith("TOTAL,") for ln in lines)


def test_audit_recorded_for_writes(app_client):
    c = app_client.client
    c.post("/api/ifta/miles/from-loads", json={"quarter": "2026-Q4"})
    c.post("/api/ifta/miles", json={
        "quarter": "2026-Q4", "truck_unit": "T1", "jurisdiction": "GA", "miles": 100,
    })
    actions = [a["action"] for a in app_client.audits]
    assert any(a.startswith("ifta.miles") for a in actions)
    # writes are associated with the acting user
    assert all(a["username"] == "alice" for a in app_client.audits)
=== FILE: frontend/src/IftaPanel.jsx ===
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Upload, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { getToken } from './session.js';

const API = import.meta.env.VITE_API_URL ?? '';

const JURISDICTIONS = [
  'AL', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'ID', 'IL', 'IN',
  'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT',
  'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA',
  'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
  'AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'ON', 'PE', 'QC', 'SK',
];

const DISCLAIMER = 'Working estimate. Verify miles and current tax rates before filing.';

function authHeaders() {
  const t = getToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
}

function quarterOptions() {
  const out = [];
  const now = new Date();
  let y = now.getFullYear();
  let q = Math.floor(now.getMonth() / 3) + 1;
  for (let i = 0; i < 8; i++) {
    out.push(`${y}-Q${q}`);
    q -= 1;
    if (q < 1) { q = 4; y -= 1; }
  }
  return out;
}

function fmt(n, digits = 2) {
  if (n === null || n === undefined) return '—';
  return Number(n).toFixed(digits);
}

function money(n) {
  if (n === null || n === undefined) return '—';
  return (n < 0 ? '-$' : '$') + Math.abs(Number(n)).toFixed(2);
}

export default function IftaPanel() {
  const quarters = useMemo(quarterOptions, []);
  const [signedOut, setSignedOut] = useState(() => !getToken());
  const [quarter, setQuarter] = useState(quarters[0]);
  const [truckFilter, setTruckFilter] = useState('');
  const [report, setReport] = useState(null);
  const [miles, setMiles] = useState([]);
  const [fuel, setFuel] = useState([]);
  const [ratesDraft, setRatesDraft] = useState({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState('miles');

  const call = useCallback(async (path, options = {}) => {
    const headers = { ...(options.headers || {}), ...authHeaders() };
    let body = options.body;
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch(`${API}${path}`, { ...options, headers, body });
    if (res.status === 401) {
      setSignedOut(true);
      throw new Error('Please sign in');
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        msg = j.detail ? String(j.detail) : JSON.stringify(j);
      } catch { /* ignore */ }
      throw new Error(msg);
    }
    return res;
  }, []);

  const loadAll = useCallback(async () => {
    if (!getToken()) { setSignedOut(true); return; }
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ quarter });
      if (truckFilter) params.append('truck_unit', truckFilter);
      const [rRep, rMil, rFuel, rRates] = await Promise.all([
        call(`/api/ifta/report?${params}`),
        call(`/api/ifta/miles?${params}`),
        call(`/api/ifta/fuel?${params}`),
        call(`/api/ifta/rates/${quarter}`),
      ]);
      setReport(await rRep.json());
      setMiles(await rMil.json());
      setFuel(await rFuel.json());
      const rr = await rRates.json();
      setRatesDraft(rr.rates || {});
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [quarter, truckFilter, call]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const importFromLoads = async () => {
    setBusy(true); setNotice(''); setError('');
    try {
      const body = { quarter };
      if (truckFilter) body.truck_unit = truckFilter;
      const res = await call('/api/ifta/miles/from-loads', { method: 'POST', body });
      const j = await res.json();
      setNotice(
        `Imported ${j.imported_loads} loads (${j.rows_created} rows). ` +
        `Skipped ${j.skipped_existing} existing, ${j.skipped_unknown_state} with unknown state.`
      );
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const downloadCsv = async () => {
    setError('');
    try {
      const params = new URLSearchParams({ quarter });
      if (truckFilter) params.append('truck_unit', truckFilter);
      const res = await call(`/api/ifta/report.csv?${params}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ifta-report-${quarter}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const patchMiles = async (id, patch) => {
    setError('');
    try {
      await call(`/api/ifta/miles/${id}`, { method: 'PATCH', body: patch });
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const deleteMiles = async (id) => {
    setError('');
    try {
      await call(`/api/ifta/miles/${id}`, { method: 'DELETE' });
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const addMiles = async (row) => {
    setError('');
    try {
      await call('/api/ifta/miles', {
        method: 'POST',
        body: { ...row, quarter },
      });
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const addFuel = async (row) => {
    setError('');
    try {
      await call('/api/ifta/fuel', { method: 'POST', body: row });
      await loadAll();
      return true;
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
      return false;
    }
  };

  const deleteFuel = async (id) => {
    setError('');
    try {
      await call(`/api/ifta/fuel/${id}`, { method: 'DELETE' });
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const saveRates = async () => {
    setError(''); setNotice('');
    try {
      const clean = {};
      for (const [code, v] of Object.entries(ratesDraft)) {
        if (v === '' || v === null || v === undefined) continue;
        const n = Number(v);
        if (Number.isFinite(n)) clean[code] = n;
      }
      await call(`/api/ifta/rates/${quarter}`, { method: 'PUT', body: { rates: clean } });
      setNotice('Rates saved.');
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  if (signedOut) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-8 text-center max-w-md w-full">
          <h2 className="text-lg font-semibold mb-2">IFTA Panel</h2>
          <p className="text-neutral-400 mb-4">Please sign in on the Panels tab</p>
          <button
            onClick={() => { window.location.hash = '#panels'; }}
            className="bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold px-4 py-2 rounded-lg"
          >
            Go to Panels
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      <div className="max-w-6xl mx-auto p-6 space-y-4">
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex flex-wrap items-center gap-3">
          <select
            value={quarter}
            onChange={(e) => setQuarter(e.target.value)}
            className="bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm"
          >
            {quarters.map((q) => <option key={q} value={q}>{q}</option>)}
          </select>
          <input
            value={truckFilter}
            onChange={(e) => setTruckFilter(e.target.value.trim())}
            placeholder="Truck unit (all)"
            className="bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm w-40"
          />
          <div className="flex-1" />
          <button
            onClick={importFromLoads}
            disabled={busy}
            className="inline-flex items-center gap-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-neutral-950 font-semibold px-3 py-2 rounded-lg text-sm"
          >
            <Upload size={16} /> Import miles from delivered loads
          </button>
          <button
            onClick={downloadCsv}
            className="inline-flex items-center gap-2 border border-amber-500 text-amber-500 hover:bg-amber-500/10 px-3 py-2 rounded-lg text-sm"
          >
            <Download size={16} /> Download CSV
          </button>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 rounded-xl px-4 py-3 text-sm flex items-center gap-2">
            <AlertTriangle size={16} /> {error}
          </div>
        )}
        {notice && (
          <div className="bg-emerald-500/10 border border-emerald-500/40 text-emerald-300 rounded-xl px-4 py-3 text-sm">
            {notice}
          </div>
        )}

        {report && report.estimated_share > 0 && (
          <div className="bg-amber-500/15 border border-amber-500 text-amber-200 rounded-xl px-4 py-3 text-sm">
            {Math.round(report.estimated_share * 100)}% of miles are estimated from load
            origin/destination. Edit them with real state miles before filing.
          </div>
        )}

        {report && <ReportTable report={report} />}

        <div className="flex gap-2 pt-2">
          {[
            { key: 'miles', label: 'Miles' },
            { key: 'fuel', label: 'Fuel' },
            { key: 'rates', label: 'Tax rates' },
          ].map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={
                'px-3 py-2 rounded-lg text-sm font-medium ' +
                (tab === t.key
                  ? 'bg-amber-500 text-neutral-950'
                  : 'bg-neutral-900 border border-neutral-800 text-neutral-300 hover:bg-neutral-800')
              }
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'miles' && (
          <MilesTab
            miles={miles}
            onPatch={patchMiles}
            onDelete={deleteMiles}
            onAdd={addMiles}
            loading={loading}
          />
        )}
        {tab === 'fuel' && (
          <FuelTab
            fuel={fuel}
            call={call}
            onAdd={addFuel}
            onDelete={deleteFuel}
            onRefresh={loadAll}
            loading={loading}
          />
        )}
        {tab === 'rates' && (
          <RatesTab
            ratesDraft={ratesDraft}
            setRatesDraft={setRatesDraft}
            onSave={saveRates}
          />
        )}

        <div className="text-xs text-neutral-500 border-t border-neutral-800 pt-3">
          {DISCLAIMER}
        </div>
      </div>
    </div>
  );
}

function ReportTable({ report }) {
  const lines = report.lines || [];
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-neutral-950 text-neutral-400">
            <tr>
              <th className="text-left px-3 py-2">State</th>
              <th className="text-right px-3 py-2">Miles</th>
              <th className="text-right px-3 py-2">Taxable gal</th>
              <th className="text-right px-3 py-2">Paid gal</th>
              <th className="text-right px-3 py-2">Net gal</th>
              <th className="text-right px-3 py-2">Rate</th>
              <th className="text-right px-3 py-2">Tax / Credit</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.jurisdiction} className="border-t border-neutral-800">
                <td className="px-3 py-2 font-mono">{l.jurisdiction}</td>
                <td className="px-3 py-2 text-right">
                  {fmt(l.miles, 1)}
                  {l.estimated_miles > 0 && (
                    <span className="ml-1 text-amber-500" title="Contains estimated miles">
                      ≈
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 text-right">{fmt(l.taxable_gallons, 1)}</td>
                <td className="px-3 py-2 text-right">{fmt(l.paid_gallons, 1)}</td>
                <td className="px-3 py-2 text-right">{fmt(l.net_gallons, 1)}</td>
                <td className="px-3 py-2 text-right">{l.rate == null ? '—' : Number(l.rate).toFixed(3)}</td>
                <td
                  className={
                    'px-3 py-2 text-right font-mono ' +
                    (l.tax == null ? 'text-neutral-500' : l.tax < 0 ? 'text-emerald-400' : 'text-red-400')
                  }
                >
                  {money(l.tax)}
                </td>
              </tr>
            ))}
            {lines.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-neutral-500">
                  No miles or fuel recorded for this quarter yet.
                </td>
              </tr>
            )}
            <tr className="border-t-2 border-neutral-700 font-semibold bg-neutral-950">
              <td className="px-3 py-2">TOTAL</td>
              <td className="px-3 py-2 text-right">{fmt(report.fleet_miles, 1)}</td>
              <td colSpan={3} />
              <td />
              <td className="px-3 py-2 text-right font-mono">
                {money(report.total_tax)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {report.missing_rates && report.missing_rates.length > 0 && (
        <div className="px-4 py-3 bg-red-500/10 border-t border-red-500/40 text-red-300 text-sm flex items-center gap-2">
          <AlertTriangle size={16} />
          Missing tax rates for: {report.missing_rates.join(', ')}
        </div>
      )}
    </div>
  );
}

function MilesTab({ miles, onPatch, onDelete, onAdd, loading }) {
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 space-y-3">
      <div className="text-sm text-neutral-400">
        Jurisdiction mileage rows. Editing a row marks it as manual (no longer estimated).
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-neutral-400">
            <tr>
              <th className="text-left px-2 py-1">State</th>
              <th className="text-right px-2 py-1 w-28">Miles</th>
              <th className="text-left px-2 py-1">Note</th>
              <th className="text-center px-2 py-1 w-24">Truck</th>
              <th className="px-2 py-1 w-8" />
            </tr>
          </thead>
          <tbody>
            {miles.map((row) => (
              <MilesRow key={row.id} row={row} onPatch={onPatch} onDelete={onDelete} />
            ))}
            <AddMilesRow onAdd={onAdd} disabled={loading} />
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MilesRow({ row, onPatch, onDelete }) {
  const [jur, setJur] = useState(row.jurisdiction);
  const [milesVal, setMilesVal] = useState(String(row.miles));
  const [note, setNote] = useState(row.note || '');

  useEffect(() => {
    setJur(row.jurisdiction);
    setMilesVal(String(row.miles));
    setNote(row.note || '');
  }, [row.id, row.jurisdiction, row.miles, row.note]);

  const commit = (patch) => {
    if (Object.keys(patch).length) onPatch(row.id, patch);
  };

  const handleJur = (v) => {
    setJur(v);
    if (v !== row.jurisdiction) commit({ jurisdiction: v });
  };
  const handleMiles = () => {
    const n = Number(milesVal);
    if (Number.isFinite(n) && n >= 0 && n !== row.miles) commit({ miles: n });
    else if (!Number.isFinite(n)) setMilesVal(String(row.miles));
  };
  const handleNote = () => {
    if (note !== (row.note || '')) commit({ note });
  };

  return (
    <tr className="border-t border-neutral-800">
      <td className="px-2 py-1">
        <select
          value={jur}
          onChange={(e) => handleJur(e.target.value)}
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-20 font-mono"
        >
          {JURISDICTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </td>
      <td className="px-2 py-1 text-right">
        <input
          type="number" step="0.1" min="0"
          value={milesVal}
          onChange={(e) => setMilesVal(e.target.value)}
          onBlur={handleMiles}
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-24 text-right"
        />
      </td>
      <td className="px-2 py-1">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={handleNote}
          placeholder="Note"
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-full"
        />
      </td>
      <td className="px-2 py-1 text-center text-xs text-neutral-400 font-mono">
        {row.truck_unit}
        {row.estimated ? (
          <span className="ml-1 text-amber-500" title="Estimated">≈</span>
        ) : null}
      </td>
      <td className="px-2 py-1 text-center">
        <button
          onClick={() => onDelete(row.id)}
          className="text-neutral-500 hover:text-red-400 p-1"
          title="Delete row"
        >
          <Trash2 size={16} />
        </button>
      </td>
    </tr>
  );
}

function AddMilesRow({ onAdd, disabled }) {
  const [jur, setJur] = useState('GA');
  const [milesVal, setMilesVal] = useState('');
  const [note, setNote] = useState('');
  const [truck, setTruck] = useState('');

  const submit = () => {
    const n = Number(milesVal);
    if (!truck.trim() || !Number.isFinite(n) || n < 0) return;
    onAdd({ truck_unit: truck.trim(), jurisdiction: jur, miles: n, note: note || null });
    setMilesVal('');
    setNote('');
  };

  return (
    <tr className="border-t border-neutral-800 bg-neutral-950/40">
      <td className="px-2 py-1">
        <select
          value={jur}
          onChange={(e) => setJur(e.target.value)}
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-20 font-mono"
        >
          {JURISDICTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </td>
      <td className="px-2 py-1 text-right">
        <input
          type="number" step="0.1" min="0"
          value={milesVal}
          onChange={(e) => setMilesVal(e.target.value)}
          placeholder="miles"
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-24 text-right"
        />
      </td>
      <td className="px-2 py-1">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note"
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-full"
        />
      </td>
      <td className="px-2 py-1">
        <input
          value={truck}
          onChange={(e) => setTruck(e.target.value)}
          placeholder="Truck"
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-20 text-center"
        />
      </td>
      <td className="px-2 py-1 text-center">
        <button
          onClick={submit}
          disabled={disabled}
          className="text-amber-500 hover:text-amber-400 p-1 disabled:opacity-50"
          title="Add row"
        >
          <Plus size={16} />
        </button>
      </td>
    </tr>
  );
}

function FuelTab({ fuel, call, onAdd, onDelete, onRefresh, loading }) {
  const [form, setForm] = useState({
    truck_unit: '', jurisdiction: 'GA', purchased_on: '', gallons: '', amount: '', vendor: '',
  });
  const [importErrors, setImportErrors] = useState([]);
  const [importInfo, setImportInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (!form.truck_unit.trim()) return;
    setSubmitting(true);
    const body = {
      truck_unit: form.truck_unit.trim(),
      jurisdiction: form.jurisdiction,
      purchased_on: form.purchased_on,
      gallons: Number(form.gallons),
      amount: form.amount === '' ? null : Number(form.amount),
      vendor: form.vendor.trim() || null,
    };
    const ok = await onAdd(body);
    setSubmitting(false);
    if (ok) {
      setForm({ ...form, purchased_on: '', gallons: '', amount: '', vendor: '' });
    }
  };

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportErrors([]);
    setImportInfo('');
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await call('/api/ifta/fuel/import', { method: 'POST', body: fd });
      const j = await res.json();
      setImportInfo(`Imported ${j.imported} rows.`);
      setImportErrors(j.errors || []);
      if (j.imported > 0) await onRefresh();
    } catch (err) {
      setImportErrors([{ line: 0, message: err.message }]);
    }
  };

  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 space-y-4">
      <div>
        <div className="text-sm text-neutral-400 mb-2">Add fuel purchase</div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
          <input
            value={form.truck_unit}
            onChange={(e) => setForm({ ...form, truck_unit: e.target.value })}
            placeholder="Truck"
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
          <select
            value={form.jurisdiction}
            onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })}
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm font-mono"
          >
            {JURISDICTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <input
            type="date"
            value={form.purchased_on}
            onChange={(e) => setForm({ ...form, purchased_on: e.target.value })}
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
          <input
            type="number" step="0.01" min="0"
            value={form.gallons}
            onChange={(e) => setForm({ ...form, gallons: e.target.value })}
            placeholder="Gallons"
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
          <input
            type="number" step="0.01" min="0"
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
            placeholder="Amount $"
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
          <input
            value={form.vendor}
            onChange={(e) => setForm({ ...form, vendor: e.target.value })}
            placeholder="Vendor"
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
        </div>
        <button
          onClick={submit}
          disabled={submitting || loading || !form.truck_unit || !form.purchased_on || !form.gallons}
          className="mt-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-neutral-950 font-semibold px-3 py-1.5 rounded-lg text-sm"
        >
          Add fuel
        </button>
      </div>

      <div className="border-t border-neutral-800 pt-3">
        <div className="text-sm text-neutral-400 mb-1">Import CSV</div>
        <div className="text-xs text-neutral-500 mb-2">
          Format: <code className="text-neutral-300">date,truck,state,gallons,amount,vendor</code>
          <span className="ml-2">Example: 2026-10-05,T1,GA,100.5,310.25,Pilot</span>
        </div>
        <label className="inline-flex items-center gap-2 cursor-pointer border border-amber-500 text-amber-500 hover:bg-amber-500/10 px-3 py-1.5 rounded-lg text-sm">
          <Upload size={16} />
          <span>Import CSV</span>
          <input type="file" accept=".csv,text/csv" onChange={onFile} className="hidden" />
        </label>
        {importInfo && (
          <div className="text-sm text-emerald-300 mt-2">{importInfo}</div>
        )}
        {importErrors.length > 0 && (
          <div className="mt-2 bg-red-500/10 border border-red-500/40 rounded-lg p-2 text-sm text-red-300 space-y-1">
            {importErrors.map((er, i) => (
              <div key={i}>Line {er.line}: {er.message}</div>
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-neutral-800 pt-3">
        <div className="text-sm text-neutral-400 mb-2">Purchases this quarter</div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-neutral-400">
              <tr>
                <th className="text-left px-2 py-1">Date</th>
                <th className="text-left px-2 py-1">Truck</th>
                <th className="text-left px-2 py-1">State</th>
                <th className="text-right px-2 py-1">Gallons</th>
                <th className="text-right px-2 py-1">Amount</th>
                <th className="text-left px-2 py-1">Vendor</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {fuel.map((r) => (
                <tr key={r.id} className="border-t border-neutral-800">
                  <td className="px-2 py-1">{r.purchased_on}</td>
                  <td className="px-2 py-1 font-mono">{r.truck_unit}</td>
                  <td className="px-2 py-1 font-mono">{r.jurisdiction}</td>
                  <td className="px-2 py-1 text-right">{Number(r.gallons).toFixed(2)}</td>
                  <td className="px-2 py-1 text-right">
                    {r.amount == null ? '—' : `$${Number(r.amount).toFixed(2)}`}
                  </td>
                  <td className="px-2 py-1">{r.vendor || '—'}</td>
                  <td className="px-2 py-1 text-center">
                    <button
                      onClick={() => onDelete(r.id)}
                      className="text-neutral-500 hover:text-red-400 p-1"
                      title="Delete"
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
              {fuel.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-2 py-4 text-center text-neutral-500">
                    No fuel purchases recorded.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function RatesTab({ ratesDraft, setRatesDraft, onSave }) {
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 space-y-3">
      <div className="text-sm text-neutral-400">
        Enter the per-gallon tax rate for each jurisdiction from the official IFTA quarterly
        rate matrix. Leave blank for jurisdictions without a rate.
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
        {JURISDICTIONS.map((code) => (
          <label
            key={code}
            className="flex items-center gap-2 bg-neutral-950 border border-neutral-800 rounded-lg px-2 py-1"
          >
            <span className="w-8 text-neutral-300 font-mono text-sm">{code}</span>
            <input
              type="number" step="0.0001" min="0"
              value={ratesDraft[code] ?? ''}
              onChange={(e) => setRatesDraft({ ...ratesDraft, [code]: e.target.value })}
              className="bg-transparent outline-none text-sm w-full text-right"
              placeholder="0.0000"
            />
          </label>
        ))}
      </div>
      <button
        onClick={onSave}
        className="bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold px-3 py-2 rounded-lg text-sm"
      >
        Save rates
      </button>
    </div>
  );
}