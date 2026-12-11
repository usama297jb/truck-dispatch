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


