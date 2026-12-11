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
