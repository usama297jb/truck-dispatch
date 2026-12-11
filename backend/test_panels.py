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
