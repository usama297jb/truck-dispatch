=== FILE: backend/panels.py ===
import os
import re
import json
import sqlite3
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Body
from fastapi.responses import JSONResponse

import db


PANEL_ROLES = ['broker', 'carrier', 'dispatcher', 'sales']

_ROLE_TO_PANEL = {
    'admin': 'developer',
    'dispatcher': 'dispatcher',
    'sales': 'sales',
    'broker': 'broker',
    'carrier': 'carrier',
}


def panel_for(user_role: str) -> str:
    return _ROLE_TO_PANEL.get(user_role, 'dispatcher')


WIDGETS = {
    'kpis': {
        'title': 'KPIs',
        'description': 'Available trucks, loads by status, open invoice total, notes due.',
        'roles': ['dispatcher', 'sales'],
        'default_w': 12,
        'default_h': 2,
        'kind': 'stat',
    },
    'available_trucks': {
        'title': 'Available Trucks',
        'description': 'Empty trucks or trucks empty within 3 days.',
        'roles': ['broker', 'dispatcher', 'sales'],
        'default_w': 6,
        'default_h': 3,
        'kind': 'table',
    },
    'load_board': {
        'title': 'Load Board',
        'description': 'Available loads with rate per mile.',
        'roles': ['carrier', 'dispatcher', 'sales'],
        'default_w': 6,
        'default_h': 3,
        'kind': 'table',
    },
    'booked_loads': {
        'title': 'Booked Loads',
        'description': 'Loads currently booked with assigned truck.',
        'roles': ['dispatcher'],
        'default_w': 12,
        'default_h': 3,
        'kind': 'table',
    },
    'lanes_rates': {
        'title': 'Lanes & Rates',
        'description': 'Rate per mile grouped by destination state.',
        'roles': ['broker', 'dispatcher', 'sales'],
        'default_w': 6,
        'default_h': 3,
        'kind': 'table',
    },
    'invoices_aging': {
        'title': 'Invoices Aging',
        'description': 'Invoice count and totals by aging bucket.',
        'roles': ['dispatcher'],
        'default_w': 6,
        'default_h': 3,
        'kind': 'table',
    },
    'broker_leads': {
        'title': 'Broker Leads',
        'description': 'Top broker companies by score.',
        'roles': ['sales'],
        'default_w': 6,
        'default_h': 3,
        'kind': 'table',
    },
    'carrier_leads': {
        'title': 'Carrier Leads',
        'description': 'Top carrier companies by score.',
        'roles': ['sales', 'dispatcher'],
        'default_w': 6,
        'default_h': 3,
        'kind': 'table',
    },
    'outreach_pipeline': {
        'title': 'Outreach Pipeline',
        'description': 'Outreach counts by status.',
        'roles': ['sales'],
        'default_w': 6,
        'default_h': 3,
        'kind': 'list',
    },
    'notes_due': {
        'title': 'Notes Due',
        'description': 'Notes with follow-up due today or overdue.',
        'roles': ['dispatcher', 'sales'],
        'default_w': 6,
        'default_h': 3,
        'kind': 'table',
    },
    'quick_links': {
        'title': 'Quick Links',
        'description': 'Shortcuts relevant to your role.',
        'roles': ['broker', 'carrier', 'dispatcher', 'sales'],
        'default_w': 3,
        'default_h': 2,
        'kind': 'links',
    },
    'contact_us': {
        'title': 'Contact Us',
        'description': 'Company contact information.',
        'roles': ['broker', 'carrier'],
        'default_w': 3,
        'default_h': 2,
        'kind': 'contact',
    },
    'recent_audit': {
        'title': 'Recent Audit',
        'description': 'Recent audit log entries (developer only).',
        'roles': [],
        'default_w': 12,
        'default_h': 4,
        'kind': 'table',
    },
}


def _item(i: str, widget: str, w: Optional[int] = None, h: Optional[int] = None,
          title: Optional[str] = None) -> dict:
    d = {
        'i': i,
        'widget': widget,
        'w': w if w is not None else WIDGETS[widget]['default_w'],
        'h': h if h is not None else WIDGETS[widget]['default_h'],
    }
    if title:
        d['title'] = title
    return d


DEFAULT_LAYOUTS = {
    'broker': [
        _item('broker-contact', 'contact_us'),
        _item('broker-trucks', 'available_trucks'),
        _item('broker-lanes', 'lanes_rates'),
    ],
    'carrier': [
        _item('carrier-contact', 'contact_us'),
        _item('carrier-loads', 'load_board'),
    ],
    'dispatcher': [
        _item('disp-kpis', 'kpis'),
        _item('disp-trucks', 'available_trucks'),
        _item('disp-booked', 'booked_loads'),
        _item('disp-loads', 'load_board'),
        _item('disp-aging', 'invoices_aging'),
        _item('disp-notes', 'notes_due'),
        _item('disp-links', 'quick_links'),
    ],
    'sales': [
        _item('sales-kpis', 'kpis'),
        _item('sales-brokers', 'broker_leads'),
        _item('sales-outreach', 'outreach_pipeline'),
        _item('sales-lanes', 'lanes_rates'),
        _item('sales-trucks', 'available_trucks'),
        _item('sales-notes', 'notes_due'),
        _item('sales-links', 'quick_links'),
    ],
}

ITEM_ID_RE = re.compile(r'^[a-zA-Z0-9_-]+$')


def validate_layout(role: str, items) -> list:
    if role not in PANEL_ROLES:
        raise HTTPException(status_code=404, detail=f'Unknown role: {role}')
    if not isinstance(items, list):
        raise HTTPException(status_code=422, detail='items must be a list')
    if len(items) > 24:
        raise HTTPException(status_code=422, detail='Layout may have at most 24 items')
    seen = set()
    for item in items:
        if not isinstance(item, dict):
            raise HTTPException(status_code=422, detail='Each layout item must be an object')
        i = item.get('i')
        if not isinstance(i, str) or not i or len(i) > 40 or not ITEM_ID_RE.match(i):
            raise HTTPException(
                status_code=422,
                detail=f'Invalid item id: {i!r} (must match ^[a-zA-Z0-9_-]+$ and be <= 40 chars)',
            )
        if i in seen:
            raise HTTPException(status_code=422, detail=f'Duplicate item id: {i}')
        seen.add(i)

        widget = item.get('widget')
        if not isinstance(widget, str) or widget not in WIDGETS:
            raise HTTPException(status_code=422, detail=f'Unknown widget: {widget!r}')
        allowed = WIDGETS[widget]['roles']
        if not allowed or role not in allowed:
            raise HTTPException(
                status_code=422,
                detail=f'Widget {widget!r} is not allowed for role {role!r}',
            )

        w = item.get('w')
        h = item.get('h')
        if not isinstance(w, int) or isinstance(w, bool) or w < 1 or w > 12:
            raise HTTPException(status_code=422, detail=f'Invalid width for item {i!r}: {w!r}')
        if not isinstance(h, int) or isinstance(h, bool) or h < 1 or h > 6:
            raise HTTPException(status_code=422, detail=f'Invalid height for item {i!r}: {h!r}')

        title = item.get('title')
        if title is not None:
            if not isinstance(title, str) or len(title) > 60:
                raise HTTPException(
                    status_code=422,
                    detail=f'Invalid title for item {i!r} (max 60 chars)',
                )
    return items


def _catalog_entry(wid: str, w: dict) -> dict:
    return {
        'id': wid,
        'title': w['title'],
        'description': w['description'],
        'roles': list(w['roles']),
        'default_w': w['default_w'],
        'default_h': w['default_h'],
        'kind': w['kind'],
    }


def _rows(con, sql: str, params=()):
    try:
        return con.execute(sql, params).fetchall()
    except sqlite3.OperationalError:
        return []


def _w_kpis(con, role: str) -> dict:
    result = {}
    rows = _rows(
        con,
        "SELECT COUNT(*) AS c FROM trucks "
        "WHERE status='empty' OR (empty_date IS NOT NULL AND empty_date <= date('now','+3 day'))",
    )
    result['available_trucks'] = rows[0]['c'] if rows else 0

    rows = _rows(con, "SELECT status, COUNT(*) AS c FROM loads GROUP BY status")
    result['loads_by_status'] = {r['status']: r['c'] for r in rows}

    rows = _rows(con, "SELECT COALESCE(SUM(amount),0) AS s FROM invoices WHERE bucket != 'Paid'")
    result['open_invoices_total'] = rows[0]['s'] if rows else 0

    rows = _rows(
        con,
        "SELECT COUNT(*) AS c FROM notes "
        "WHERE done=0 AND follow_up IS NOT NULL AND follow_up <= date('now')",
    )
    result['notes_due'] = rows[0]['c'] if rows else 0
    return result


def _w_available_trucks(con, role: str) -> list:
    rows = _rows(
        con,
        "SELECT unit, city, state, empty_date, dest_state, equipment, driver FROM trucks "
        "WHERE status='empty' OR (empty_date IS NOT NULL AND empty_date <= date('now','+3 day')) "
        "ORDER BY unit",
    )
    out = []
    for r in rows:
        d = {
            'unit': r['unit'],
            'city': r['city'],
            'state': r['state'],
            'empty_date': r['empty_date'],
            'dest_state': r['dest_state'],
            'equipment': r['equipment'],
        }
        if role == 'dispatcher':
            d['driver'] = r['driver']
        out.append(d)
    return out


def _w_load_board(con, role: str) -> list:
    rows = _rows(
        con,
        "SELECT id, broker, origin, dest, miles, rate, commodity, weight FROM loads "
        "WHERE status='available' ORDER BY id DESC",
    )
    out = []
    for r in rows:
        miles = r['miles']
        rate = r['rate']
        rpm = round(rate / miles, 2) if miles else 0.0
        d = {
            'id': r['id'],
            'origin': r['origin'],
            'dest': r['dest'],
            'miles': miles,
            'rate': rate,
            'rpm': rpm,
            'commodity': r['commodity'],
            'weight': r['weight'],
        }
        if role in ('dispatcher', 'sales'):
            d['broker'] = r['broker']
        out.append(d)
    return out


def _w_booked_loads(con, role: str) -> list:
    rows = _rows(
        con,
        "SELECT id, truck_unit, booked_at FROM loads WHERE status='booked' "
        "ORDER BY booked_at DESC",
    )
    return [dict(r) for r in rows]


def _w_lanes_rates(con, role: str) -> list:
    rows = _rows(
        con,
        "SELECT dest_state, COUNT(*) AS loads, "
        "AVG(rate/miles) AS avg_rpm, MIN(rate/miles) AS min_rpm, MAX(rate/miles) AS max_rpm "
        "FROM loads WHERE miles > 0 AND rate > 0 AND dest_state IS NOT NULL "
        "GROUP BY dest_state ORDER BY loads DESC LIMIT 15",
    )
    out = []
    for r in rows:
        out.append({
            'dest_state': r['dest_state'],
            'loads': r['loads'],
            'avg_rpm': round(r['avg_rpm'], 2) if r['avg_rpm'] is not None else 0.0,
            'min_rpm': round(r['min_rpm'], 2) if r['min_rpm'] is not None else 0.0,
            'max_rpm': round(r['max_rpm'], 2) if r['max_rpm'] is not None else 0.0,
        })
    return out


def _w_invoices_aging(con, role: str) -> list:
    rows = _rows(
        con,
        "SELECT bucket, COUNT(*) AS count, COALESCE(SUM(amount),0) AS total "
        "FROM invoices GROUP BY bucket",
    )
    return [{'bucket': r['bucket'], 'count': r['count'], 'total': r['total']} for r in rows]


def _w_leads(con, company_type: str) -> list:
    rows = _rows(
        con,
        "SELECT name, mc, state, score, email, phone FROM companies "
        "WHERE type=? ORDER BY score DESC LIMIT 20",
        (company_type,),
    )
    return [dict(r) for r in rows]


def _w_outreach_pipeline(con, role: str) -> list:
    rows = _rows(con, "SELECT status, COUNT(*) AS count FROM outreach GROUP BY status")
    return [{'status': r['status'], 'count': r['count']} for r in rows]


def _w_notes_due(con, role: str) -> list:
    rows = _rows(
        con,
        "SELECT id, title, entity_type, entity_id, follow_up, author FROM notes "
        "WHERE done=0 AND follow_up IS NOT NULL AND follow_up <= date('now') "
        "ORDER BY follow_up LIMIT 20",
    )
    return [dict(r) for r in rows]


def _w_quick_links(con, role: str) -> list:
    if role == 'dispatcher':
        return [
            {'label': 'Live', 'href': '#live'},
            {'label': 'Notes', 'href': '#notes'},
        ]
    if role == 'sales':
        return [
            {'label': 'Live', 'href': '#live'},
            {'label': 'Notes', 'href': '#notes'},
            {'label': 'Sales', 'href': '#sales'},
        ]
    if role in ('broker', 'carrier'):
        return [{'label': 'Contact Us', 'href': '#contact'}]
    return []


def _w_contact_us(con, role: str) -> dict:
    return {
        'company_name': os.environ.get('COMPANY_NAME', 'Dispatch Desk'),
        'company_phone': os.environ.get('COMPANY_PHONE', ''),
        'company_email': os.environ.get('COMPANY_EMAIL', ''),
        'company_mc': os.environ.get('COMPANY_MC', ''),
    }


def _w_recent_audit(con, role: str) -> list:
    rows = _rows(
        con,
        "SELECT id, ts, username, action, object, ip FROM audit_log ORDER BY id DESC LIMIT 25",
    )
    return [dict(r) for r in rows]


def _widget_data(con, widget_id: str, role: str):
    if widget_id == 'kpis':
        return _w_kpis(con, role)
    if widget_id == 'available_trucks':
        return _w_available_trucks(con, role)
    if widget_id == 'load_board':
        return _w_load_board(con, role)
    if widget_id == 'booked_loads':
        return _w_booked_loads(con, role)
    if widget_id == 'lanes_rates':
        return _w_lanes_rates(con, role)
    if widget_id == 'invoices_aging':
        return _w_invoices_aging(con, role)
    if widget_id == 'broker_leads':
        return _w_leads(con, 'broker')
    if widget_id == 'carrier_leads':
        return _w_leads(con, 'carrier')
    if widget_id == 'outreach_pipeline':
        return _w_outreach_pipeline(con, role)
    if widget_id == 'notes_due':
        return _w_notes_due(con, role)
    if widget_id == 'quick_links':
        return _w_quick_links(con, role)
    if widget_id == 'contact_us':
        return _w_contact_us(con, role)
    if widget_id == 'recent_audit':
        return _w_recent_audit(con, role)
    return []


def _ensure_table() -> None:
    try:
        con = db.connect()
    except Exception:
        return
    try:
        con.execute(
            """CREATE TABLE IF NOT EXISTS panel_layouts (
                role TEXT PRIMARY KEY,
                layout_json TEXT NOT NULL,
                updated_by TEXT,
                updated_at TEXT DEFAULT (datetime('now'))
            )"""
        )
        con.commit()
    except sqlite3.OperationalError:
        pass
    finally:
        con.close()


def make_router(current_user, admin_only):
    _ensure_table()
    router = APIRouter()

    def _get_saved_layout(con, role: str):
        try:
            row = con.execute(
                'SELECT layout_json FROM panel_layouts WHERE role=?', (role,)
            ).fetchone()
            if row:
                return json.loads(row['layout_json'])
        except (sqlite3.OperationalError, json.JSONDecodeError, TypeError):
            return None
        return None

    def _get_layout(con, role: str) -> list:
        saved = _get_saved_layout(con, role)
        if saved is not None:
            return saved
        return DEFAULT_LAYOUTS.get(role, [])

    @router.get('/api/panels/me')
    def panels_me(user=Depends(current_user)):
        panel = panel_for(user['role'])
        if panel == 'developer':
            widgets = [_catalog_entry(k, v) for k, v in WIDGETS.items()]
            layout = None
        else:
            widgets = [
                _catalog_entry(k, v)
                for k, v in WIDGETS.items()
                if v['roles'] and panel in v['roles']
            ]
            con = db.connect()
            try:
                layout = _get_layout(con, panel)
            finally:
                con.close()
        return {
            'username': user['username'],
            'user_role': user['role'],
            'panel': panel,
            'layout': layout,
            'widgets': widgets,
        }

    @router.get('/api/panels/catalog')
    def panels_catalog(user=Depends(admin_only)):
        return {'widgets': [_catalog_entry(k, v) for k, v in WIDGETS.items()]}

    @router.get('/api/panels/{role}/layout')
    def get_panel_layout(role: str, user=Depends(current_user)):
        if role not in PANEL_ROLES:
            raise HTTPException(status_code=404, detail=f'Unknown role: {role}')
        if user['role'] != 'admin' and panel_for(user['role']) != role:
            raise HTTPException(status_code=403, detail='Not allowed')
        con = db.connect()
        try:
            items = _get_layout(con, role)
        finally:
            con.close()
        return {'role': role, 'items': items}

    @router.put('/api/panels/{role}/layout')
    def put_panel_layout(
        role: str,
        body: dict = Body(...),
        user=Depends(admin_only),
    ):
        if role not in PANEL_ROLES:
            raise HTTPException(status_code=404, detail=f'Unknown role: {role}')
        if not isinstance(body, dict):
            raise HTTPException(status_code=422, detail='Body must be an object')
        items = body.get('items')
        if items is None:
            raise HTTPException(status_code=422, detail='items is required')
        validate_layout(role, items)
        con = db.connect()
        try:
            con.execute(
                """INSERT INTO panel_layouts (role, layout_json, updated_by, updated_at)
                   VALUES (?, ?, ?, datetime('now'))
                   ON CONFLICT(role) DO UPDATE SET
                       layout_json=excluded.layout_json,
                       updated_by=excluded.updated_by,
                       updated_at=excluded.updated_at""",
                (role, json.dumps(items), user['username']),
            )
            db.audit(con, user['username'], 'panel_layout_save', 'panel:' + role)
            con.commit()
        finally:
            con.close()
        return {'role': role, 'items': items}

    @router.post('/api/panels/{role}/reset')
    def reset_panel_layout(role: str, user=Depends(admin_only)):
        if role not in PANEL_ROLES:
            raise HTTPException(status_code=404, detail=f'Unknown role: {role}')
        con = db.connect()
        try:
            con.execute('DELETE FROM panel_layouts WHERE role=?', (role,))
            db.audit(con, user['username'], 'panel_layout_reset', 'panel:' + role)
            con.commit()
        finally:
            con.close()
        return {'role': role, 'items': DEFAULT_LAYOUTS[role]}

    @router.get('/api/widgets/{widget_id}')
    def get_widget(
        widget_id: str,
        as_role: Optional[str] = Query(None),
        user=Depends(current_user),
    ):
        if widget_id not in WIDGETS:
            raise HTTPException(status_code=404, detail=f'Unknown widget: {widget_id}')
        w = WIDGETS[widget_id]
        if user['role'] == 'admin':
            effective = as_role if as_role else 'developer'
            if effective not in (['developer'] + PANEL_ROLES):
                raise HTTPException(status_code=400, detail=f'Invalid as_role: {effective}')
        else:
            effective = panel_for(user['role'])
            if not w['roles'] or effective not in w['roles']:
                raise HTTPException(status_code=403, detail='Not allowed')
        con = db.connect()
        try:
            data = _widget_data(con, widget_id, effective)
        finally:
            con.close()
        return {
            'widget': widget_id,
            'title': w['title'],
            'kind': w['kind'],
            'data': data,
        }

    return router


_ALLOW_EXACT = {'/api/login', '/api/logout', '/api/me'}
_ALLOW_PREFIX = (
    '/api/panels/me',
    '/api/panels/broker/layout',
    '/api/panels/carrier/layout',
    '/api/widgets/',
)


def _is_allowed(path: str) -> bool:
    if path in _ALLOW_EXACT:
        return True
    for p in _ALLOW_PREFIX:
        if path.startswith(p):
            return True
    return False


def install_external_guard(app) -> None:
    @app.middleware('http')
    async def _external_guard(request, call_next):
        path = request.url.path
        if not path.startswith('/api/') or _is_allowed(path):
            return await call_next(request)

        auth = request.headers.get('authorization', '') or ''
        token = None
        if auth.lower().startswith('bearer '):
            token = auth[7:].strip()
        if not token:
            return await call_next(request)

        role = None
        try:
            con = db.connect()
        except Exception:
            return await call_next(request)
        try:
            row = con.execute(
                'SELECT u.role FROM sessions s JOIN users u ON u.id=s.user_id '
                'WHERE s.token=?',
                (token,),
            ).fetchone()
            if row is not None:
                role = row['role']
        except sqlite3.OperationalError:
            role = None
        finally:
            con.close()

        if role in ('broker', 'carrier'):
            return JSONResponse(
                status_code=403,
                content={'detail': 'Not available for external accounts'},
            )
        return await call_next(request)


=== FILE: backend/test_panels.py ===
import os
import sqlite3
import tempfile

import pytest
from fastapi import FastAPI, Depends, HTTPException, Request
from fastapi.testclient import TestClient

import db
import panels


def _h(token: str) -> dict:
    return {'Authorization': f'Bearer {token}'}


@pytest.fixture
def env(monkeypatch):
    tmpdir = tempfile.mkdtemp(prefix='panels_test_')
    dbfile = os.path.join(tmpdir, 'test.db')

    def _connect():
        con = sqlite3.connect(dbfile)
        con.row_factory = sqlite3.Row
        return con

    monkeypatch.setattr(db, 'connect', _connect)

    con = _connect()
    con.executescript(
        """
        CREATE TABLE users (
            id INTEGER PRIMARY KEY,
            username TEXT UNIQUE,
            role TEXT
        );
        CREATE TABLE sessions (
            token TEXT PRIMARY KEY,
            user_id INTEGER
        );
        CREATE TABLE trucks (
            unit TEXT PRIMARY KEY,
            driver TEXT,
            status TEXT,
            city TEXT,
            state TEXT,
            empty_date TEXT,
            dest_state TEXT,
            equipment TEXT
        );
        CREATE TABLE loads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            broker TEXT,
            origin TEXT,
            dest TEXT,
            dest_state TEXT,
            miles INTEGER,
            rate REAL,
            status TEXT,
            truck_unit TEXT,
            commodity TEXT,
            weight REAL,
            booked_at TEXT
        );
        CREATE TABLE invoices (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            broker TEXT,
            load_ref TEXT,
            amount REAL,
            issued_at TEXT,
            bucket TEXT,
            paid_at TEXT
        );
        CREATE TABLE companies (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            type TEXT,
            dot TEXT,
            mc TEXT,
            name TEXT,
            state TEXT,
            score REAL,
            email TEXT,
            phone TEXT
        );
        CREATE TABLE outreach (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER,
            name TEXT,
            email TEXT,
            type TEXT,
            status TEXT,
            intent TEXT
        );
        CREATE TABLE audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts TEXT DEFAULT (datetime('now')),
            username TEXT,
            action TEXT,
            object TEXT,
            ip TEXT
        );
        """
    )
    con.executemany(
        'INSERT INTO users (id, username, role) VALUES (?,?,?)',
        [
            (1, 'admin', 'admin'),
            (2, 'disp', 'dispatcher'),
            (3, 'sam', 'sales'),
            (4, 'bob', 'broker'),
            (5, 'cat', 'carrier'),
        ],
    )
    con.executemany(
        'INSERT INTO sessions (token, user_id) VALUES (?,?)',
        [
            ('t-admin', 1),
            ('t-disp', 2),
            ('t-sales', 3),
            ('t-broker', 4),
            ('t-carrier', 5),
        ],
    )
    con.execute(
        "INSERT INTO trucks (unit, driver, status, city, state, empty_date, dest_state, equipment) "
        "VALUES (?,?,?,?,?,?,?,?)",
        ('T1', 'SECRET DRIVER', 'empty', 'Dallas', 'TX', '2026-12-15', 'CA', 'Van'),
    )
    con.execute(
        "INSERT INTO loads (broker, origin, dest, dest_state, miles, rate, status, commodity, weight) "
        "VALUES (?,?,?,?,?,?,?,?,?)",
        ('ACME BROKER', 'Dallas, TX', 'Los Angeles, CA', 'CA', 1400, 2800.0, 'available', 'Widgets', 20000.0),
    )
    con.commit()
    con.close()

    audit_records = []

    def _audit(con, username, action, obj, ip=''):
        audit_records.append({'username': username, 'action': action, 'object': obj, 'ip': ip})

    monkeypatch.setattr(db, 'audit', _audit)

    def current_user(request: Request):
        auth = request.headers.get('authorization', '') or ''
        if not auth.lower().startswith('bearer '):
            raise HTTPException(status_code=401, detail='Not authenticated')
        token = auth[7:].strip()
        con = db.connect()
        try:
            row = con.execute(
                'SELECT u.id, u.username, u.role FROM sessions s '
                'JOIN users u ON u.id=s.user_id WHERE s.token=?',
                (token,),
            ).fetchone()
        finally:
            con.close()
        if row is None:
            raise HTTPException(status_code=401, detail='Invalid token')
        return {'id': row['id'], 'username': row['username'], 'role': row['role']}

    def admin_only(user=Depends(current_user)):
        if user['role'] != 'admin':
            raise HTTPException(status_code=403, detail='Admin only')
        return user

    app = FastAPI()
    app.include_router(panels.make_router(current_user, admin_only))

    @app.get('/api/invoices')
    def _invoices(user=Depends(current_user)):
        return {'ok': True}

    panels.install_external_guard(app)

    client = TestClient(app)
    yield client, audit_records


def test_panels_me_roles(env):
    client, _ = env
    cases = [
        ('t-admin', 'developer', None),
        ('t-disp', 'dispatcher', panels.DEFAULT_LAYOUTS['dispatcher']),
        ('t-sales', 'sales', panels.DEFAULT_LAYOUTS['sales']),
        ('t-broker', 'broker', panels.DEFAULT_LAYOUTS['broker']),
        ('t-carrier', 'carrier', panels.DEFAULT_LAYOUTS['carrier']),
    ]
    for token, panel, layout in cases:
        r = client.get('/api/panels/me', headers=_h(token))
        assert r.status_code == 200, (token, r.text)
        j = r.json()
        assert j['panel'] == panel, (token, j)
        assert j['layout'] == layout, (token, j['layout'], layout)


def test_broker_cannot_get_carrier_layout(env):
    client, _ = env
    r = client.get('/api/panels/carrier/layout', headers=_h('t-broker'))
    assert r.status_code == 403


def test_non_admin_put_forbidden(env):
    client, _ = env
    r = client.put(
        '/api/panels/broker/layout',
        json={'items': []},
        headers=_h('t-disp'),
    )
    assert r.status_code == 403


def test_admin_put_then_get(env):
    client, _ = env
    layout = [{'i': 'x1', 'widget': 'available_trucks', 'w': 6, 'h': 3}]
    r = client.put(
        '/api/panels/broker/layout',
        json={'items': layout},
        headers=_h('t-admin'),
    )
    assert r.status_code == 200, r.text
    r = client.get('/api/panels/broker/layout', headers=_h('t-admin'))
    assert r.status_code == 200
    assert r.json()['items'] == layout


def test_put_widget_not_allowed_for_role(env):
    client, _ = env
    layout = [{'i': 'x1', 'widget': 'booked_loads', 'w': 6, 'h': 3}]
    r = client.put(
        '/api/panels/broker/layout',
        json={'items': layout},
        headers=_h('t-admin'),
    )
    assert r.status_code == 422


def test_put_duplicate_ids(env):
    client, _ = env
    layout = [
        {'i': 'x1', 'widget': 'available_trucks', 'w': 6, 'h': 3},
        {'i': 'x1', 'widget': 'lanes_rates', 'w': 6, 'h': 3},
    ]
    r = client.put(
        '/api/panels/broker/layout',
        json={'items': layout},
        headers=_h('t-admin'),
    )
    assert r.status_code == 422


def test_put_too_many_items(env):
    client, _ = env
    layout = [
        {'i': f'x{i}', 'widget': 'available_trucks', 'w': 6, 'h': 3}
        for i in range(25)
    ]
    r = client.put(
        '/api/panels/broker/layout',
        json={'items': layout},
        headers=_h('t-admin'),
    )
    assert r.status_code == 422


def test_reset_returns_default(env):
    client, _ = env
    layout = [{'i': 'x1', 'widget': 'available_trucks', 'w': 6, 'h': 3}]
    client.put(
        '/api/panels/broker/layout',
        json={'items': layout},
        headers=_h('t-admin'),
    )
    r = client.post('/api/panels/broker/reset', headers=_h('t-admin'))
    assert r.status_code == 200
    assert r.json()['items'] == panels.DEFAULT_LAYOUTS['broker']
    r = client.get('/api/panels/broker/layout', headers=_h('t-admin'))
    assert r.json()['items'] == panels.DEFAULT_LAYOUTS['broker']


def test_available_trucks_driver_visibility(env):
    client, _ = env
    r = client.get('/api/widgets/available_trucks', headers=_h('t-broker'))
    assert r.status_code == 200
    data = r.json()['data']
    assert len(data) == 1
    assert 'driver' not in data[0]

    r = client.get('/api/widgets/available_trucks', headers=_h('t-disp'))
    assert r.status_code == 200
    data = r.json()['data']
    assert data[0].get('driver') == 'SECRET DRIVER'


def test_load_board_broker_visibility(env):
    client, _ = env
    r = client.get('/api/widgets/load_board', headers=_h('t-carrier'))
    assert r.status_code == 200
    data = r.json()['data']
    assert len(data) == 1
    assert 'broker' not in data[0]

    r = client.get('/api/widgets/load_board', headers=_h('t-sales'))
    assert r.status_code == 200
    data = r.json()['data']
    assert data[0].get('broker') == 'ACME BROKER'


def test_carrier_cannot_request_broker_leads(env):
    client, _ = env
    r = client.get('/api/widgets/broker_leads', headers=_h('t-carrier'))
    assert r.status_code == 403


def test_admin_preview_broker_hides_driver(env):
    client, _ = env
    r = client.get('/api/widgets/available_trucks?as_role=broker', headers=_h('t-admin'))
    assert r.status_code == 200
    data = r.json()['data']
    assert len(data) == 1
    assert 'driver' not in data[0]


def test_notes_due_without_notes_table(env):
    client, _ = env
    r = client.get('/api/widgets/notes_due', headers=_h('t-disp'))
    assert r.status_code == 200
    assert r.json()['data'] == []


def test_external_guard(env):
    client, _ = env
    r = client.get('/api/invoices', headers=_h('t-broker'))
    assert r.status_code == 403
    assert r.json()['detail'] == 'Not available for external accounts'

    r = client.get('/api/invoices', headers=_h('t-carrier'))
    assert r.status_code == 403

    r = client.get('/api/invoices', headers=_h('t-disp'))
    assert r.status_code == 200


def test_audit_recorded_for_save_and_reset(env):
    client, audit = env
    layout = [{'i': 'x1', 'widget': 'available_trucks', 'w': 6, 'h': 3}]
    r = client.put(
        '/api/panels/sales/layout',
        json={'items': layout},
        headers=_h('t-admin'),
    )
    assert r.status_code == 200
    assert any(
        a['action'] == 'panel_layout_save' and a['object'] == 'panel:sales'
        for a in audit
    )

    r = client.post('/api/panels/sales/reset', headers=_h('t-admin'))
    assert r.status_code == 200
    assert any(
        a['action'] == 'panel_layout_reset' and a['object'] == 'panel:sales'
        for a in audit
    )