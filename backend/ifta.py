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
