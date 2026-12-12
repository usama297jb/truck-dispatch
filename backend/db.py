"""Dispatch Desk — database layer. Paths, init, seed, daily backup (keep 14)."""
import hashlib
import os
import secrets
import sqlite3
from datetime import date, datetime
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent          # dispatch-desk\
DATA = BASE / "data"
DB_PATH = DATA / "crm.db"
DOCS_DIR = DATA / "docs"
BACKUP_DIR = DATA / "backups"
SCHEMA = Path(__file__).resolve().parent / "schema.sql"

for d in (DATA, DOCS_DIR, BACKUP_DIR, DATA / "snapshots", DATA / "exports"):
    d.mkdir(parents=True, exist_ok=True)


def connect() -> sqlite3.Connection:
    # check_same_thread=False: FastAPI may open a connection in one worker thread (a
    # yield-dependency) and run the endpoint in another. Each connection still serves
    # only one request at a time, which is what SQLite actually requires.
    con = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA foreign_keys=ON")
    return con


def hash_password(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 200_000).hex()


def init_db():
    con = connect()
    con.executescript(SCHEMA.read_text(encoding="utf-8"))
    # default admin — CHANGE THIS PASSWORD after first login
    if not con.execute("SELECT 1 FROM users WHERE username='admin'").fetchone():
        salt = secrets.token_hex(16)
        con.execute(
            "INSERT INTO users(username, pass_hash, salt, role) VALUES(?,?,?,?)",
            ("admin", hash_password("admin123", salt), salt, "admin"),
        )
    # small seed so the UI has something real on day one (skips if rows exist)
    if not con.execute("SELECT 1 FROM carriers").fetchone():
        con.executemany(
            "INSERT INTO carriers(name, mc, dot, equipment, lanes, contact, fee_type, fee_value, qualified)"
            " VALUES(?,?,?,?,?,?,?,?,?)",
            [
                ("Roadrunners Cargo LLC", "1391220", "4087330", "Dry Van", "TX/OK/LA/GA", "Hector Salas", "percent", 5.0, 1),
                ("Delta Van Lines Inc", "1402118", "4102338", "Reefer", "IL/IN/TN/MS", "Ruth Amaya", "percent", 6.0, 1),
                ("Summit Ridge Transport", "1399870", "4098221", "Flatbed", "CO/NM/AZ/UT", "Ana Ruiz", "flat", 75.0, 0),
            ],
        )
    if not con.execute("SELECT 1 FROM trucks").fetchone():
        con.executemany(
            "INSERT INTO trucks(unit, driver, status, city, state, empty_date, dest_state, equipment, weather)"
            " VALUES(?,?,?,?,?,?,?,?,?)",
            [
                ("101", "Marcus Webb", "loaded", "Dallas", "TX", None, "GA", "Van", "clear"),
                ("102", "Ray Delgado", "empty", "Houston", "TX", "2026-12-08", None, "Van", "clear"),
                ("103", "Tanya Brooks", "loaded", "Atlanta", "GA", None, "FL", "Van", "clear"),
                ("104", "Chris Noland", "empty", "Dallas", "TX", "2026-12-10", None, "Van", "clear"),
                ("105", "Devon Price", "empty", "Chicago", "IL", "2026-12-09", None, "Reefer", "FREEZE"),
                ("106", "Ana Ruiz", "loaded", "Denver", "CO", None, "TX", "Flatbed", "HIGH WIND"),
            ],
        )
    if not con.execute("SELECT 1 FROM loads").fetchone():
        con.executemany(
            "INSERT INTO loads(id, broker, carrier_id, origin, dest, dest_state, miles, rate, deadhead,"
            " days, status, truck_unit, commodity, weight, booked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                ("LD-8841", "Lone Star Freight Solutions", 1, "Dallas TX", "Atlanta GA", "GA", 781, 1950, 42, 2, "available", None, "Palletized dry goods", 42000, None),
                ("LD-8842", "Peachtree Logistics Group", 1, "Macon GA", "Orlando FL", "FL", 456, 1240, 18, 1, "available", None, "Produce", 38500, None),
                ("LD-8843", "Music City Logistics", 2, "Chicago IL", "Nashville TN", "TN", 432, 1180, 65, 1, "available", None, "Auto parts", 41000, None),
                ("LD-8845", "Mile High Dispatch Co", 3, "Denver CO", "Amarillo TX", "TX", 431, 1310, 12, 1, "booked", "106", "Steel coils", 45000, datetime.now().isoformat(timespec="seconds")),
                ("LD-8830", "Lone Star Freight Solutions", 1, "Houston TX", "Atlanta GA", "GA", 800, 2000, 20, 2, "booked", "101", "Dry goods", 43000, datetime.now().isoformat(timespec="seconds")),
            ],
        )
    con.commit()
    con.close()


def backup_db() -> Path:
    """Consistent snapshot via SQLite backup API; keep newest 14."""
    stamp = date.today().strftime("%Y%m%d")
    dest = BACKUP_DIR / f"crm-{stamp}.db"
    src = connect()
    dst = sqlite3.connect(dest)
    with dst:
        src.backup(dst)
    dst.close()
    src.close()
    backups = sorted(BACKUP_DIR.glob("crm-*.db"))
    for old in backups[:-14]:
        old.unlink(missing_ok=True)
    return dest


def audit(con, username: str, action: str, obj: str, ip: str = ""):
    con.execute(
        "INSERT INTO audit_log(username, action, object, ip) VALUES(?,?,?,?)",
        (username, action, obj, ip),
    )


if __name__ == "__main__":
    init_db()
    print(f"OK — {DB_PATH}")
