-- Dispatch Desk schema — executed by db.init_db()
-- Lives at backend\schema.sql · database at data\crm.db

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'dispatcher',      -- admin | dispatcher
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS companies (            -- leads from FMCSA diff
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,                             -- broker | carrier
  dot TEXT UNIQUE NOT NULL,
  mc TEXT, name TEXT, state TEXT,
  pu INTEGER DEFAULT 0,
  auth_age_days INTEGER DEFAULT 0,
  score INTEGER DEFAULT 0,
  insurance_on_file INTEGER DEFAULT 0,
  bond_status TEXT DEFAULT 'n/a',
  addr_match INTEGER DEFAULT 1,
  email TEXT, phone TEXT,
  created_at TEXT DEFAULT (date('now'))
);

CREATE TABLE IF NOT EXISTS outreach (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id),
  name TEXT, email TEXT UNIQUE NOT NULL, type TEXT,
  status TEXT DEFAULT 'new',                      -- new|sent|followup|replied|qual|cold
  days INTEGER DEFAULT 0,
  intent TEXT,                                    -- interested | stop | NULL
  qual_sent INTEGER DEFAULT 0,
  thread_id TEXT,                                 -- Gmail thread for same-thread follow-up
  last_sent TEXT
);

CREATE TABLE IF NOT EXISTS carriers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, mc TEXT, dot TEXT,
  equipment TEXT, lanes TEXT, contact TEXT, phone TEXT,
  fee_type TEXT DEFAULT 'percent',                -- percent | flat
  fee_value REAL DEFAULT 5.0,                     -- 5% of linehaul, or USD flat per load
  qualified INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS carrier_broker_setup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  carrier_id INTEGER NOT NULL REFERENCES carriers(id),
  broker TEXT NOT NULL,
  status TEXT DEFAULT 'not_sent',                 -- not_sent | sent | approved
  updated_at TEXT DEFAULT (date('now'))
);

CREATE TABLE IF NOT EXISTS trucks (
  unit TEXT PRIMARY KEY,
  driver TEXT, status TEXT DEFAULT 'empty',       -- empty | loaded
  city TEXT, state TEXT,
  empty_date TEXT, dest_state TEXT,
  equipment TEXT DEFAULT 'Van', weather TEXT DEFAULT 'clear'
);

CREATE TABLE IF NOT EXISTS loads (
  id TEXT PRIMARY KEY,                            -- LD-8841
  broker TEXT NOT NULL,
  carrier_id INTEGER REFERENCES carriers(id),
  origin TEXT, dest TEXT, dest_state TEXT,
  miles INTEGER, rate REAL, deadhead INTEGER DEFAULT 0,
  days INTEGER DEFAULT 1,
  status TEXT DEFAULT 'available',                -- available | booked | delivered
  truck_unit TEXT REFERENCES trucks(unit),
  commodity TEXT, weight INTEGER,
  booked_at TEXT
);

CREATE TABLE IF NOT EXISTS detention (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  broker TEXT, truck_unit TEXT, site TEXT,
  started_at TEXT DEFAULT (datetime('now')),
  stopped_at TEXT,
  billable_hours REAL DEFAULT 0,
  charge REAL DEFAULT 0,
  status TEXT DEFAULT 'running'                   -- running | billed
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,                            -- INV-2041 / INV-D01
  broker TEXT, load_ref TEXT,
  amount REAL NOT NULL,
  issued_at TEXT DEFAULT (date('now')),
  bucket TEXT DEFAULT 'Current',                  -- Current | 31-60 | 61+ | Paid
  pay_avg INTEGER DEFAULT 30,
  reminded INTEGER DEFAULT 0,
  paid_at TEXT
);

CREATE TABLE IF NOT EXISTS commission_invoices (  -- weekly, per carrier = YOUR income
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  carrier_id INTEGER NOT NULL REFERENCES carriers(id),
  week_start TEXT NOT NULL,                       -- Monday date
  amount REAL NOT NULL,
  load_count INTEGER DEFAULT 0,
  status TEXT DEFAULT 'unpaid',                   -- unpaid | paid
  created_at TEXT DEFAULT (datetime('now')),
  paid_at TEXT,
  UNIQUE(carrier_id, week_start)
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                             -- ratecon|bol|pod|w9|coi|authority
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,                      -- relative to data\docs
  load_id TEXT, carrier_id INTEGER,
  expiry_date TEXT,                               -- COI / authority expiry
  size INTEGER DEFAULT 0,
  uploaded_by TEXT,
  uploaded_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS verification_log (     -- append-only, never UPDATE/DELETE
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT DEFAULT (datetime('now')),
  dot TEXT NOT NULL,
  checks TEXT NOT NULL,                           -- '6/6'
  result TEXT NOT NULL,
  username TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (            -- append-only
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT DEFAULT (datetime('now')),
  username TEXT, action TEXT, object TEXT, ip TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  script TEXT NOT NULL,                           -- scraper | scheduler | profiles | qualify
  status TEXT DEFAULT 'running',                  -- running | done | error
  started_at TEXT DEFAULT (datetime('now')),
  finished_at TEXT,
  log TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_loads_carrier ON loads(carrier_id, status, booked_at);
CREATE INDEX IF NOT EXISTS idx_docs_kind ON documents(kind, carrier_id, load_id);
CREATE INDEX IF NOT EXISTS idx_outreach_status ON outreach(status);
