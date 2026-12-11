import { useState, useEffect, useMemo, useCallback, useRef, useContext, createContext, forwardRef, useImperativeHandle, Fragment } from 'react';
import { getToken, setToken as setSharedToken } from "./session.js";
import {
  LogOut, RefreshCw, GripVertical, ArrowUp, ArrowDown, Copy, Trash2,
  Save, RotateCcw, Undo2, Redo2, Eye, X, Loader2, AlertTriangle, Check, Plus, Minus,
} from 'lucide-react';

const API = import.meta.env.VITE_API_URL ?? '';

const COL_SPAN = {
  1: 'lg:col-span-1', 2: 'lg:col-span-2', 3: 'lg:col-span-3', 4: 'lg:col-span-4',
  5: 'lg:col-span-5', 6: 'lg:col-span-6', 7: 'lg:col-span-7', 8: 'lg:col-span-8',
  9: 'lg:col-span-9', 10: 'lg:col-span-10', 11: 'lg:col-span-11', 12: 'lg:col-span-12',
};

const HEIGHT = {
  1: 'min-h-[120px]', 2: 'min-h-[220px]', 3: 'min-h-[320px]',
  4: 'min-h-[420px]', 5: 'min-h-[520px]', 6: 'min-h-[620px]',
};

const PANEL_LABEL = {
  broker: 'Broker', carrier: 'Carrier', dispatcher: 'Dispatcher', sales: 'Sales',
};

const ROLE_OPTIONS = ['dispatcher', 'sales', 'broker', 'carrier', 'admin'];

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function makeFetcher(token, onUnauthorized) {
  return async (path, opts = {}) => {
    const headers = { ...(opts.headers || {}) };
    if (opts.body !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(API + path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    if (res.status === 401) {
      onUnauthorized();
      throw new Error('Unauthorized');
    }
    return res;
  };
}

async function requestJson(fetcher, path, opts) {
  const res = await fetcher(path, opts);
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const detail = data && data.detail;
    let msg;
    if (typeof detail === 'string') msg = detail;
    else if (Array.isArray(detail)) msg = detail.map(d => d.msg || JSON.stringify(d)).join('; ');
    else if (detail) msg = JSON.stringify(detail);
    else msg = res.statusText || `Request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

function humanize(key) {
  return String(key).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function isMoneyKey(key) {
  return /(rate|rpm|amount|total)/i.test(String(key));
}

function formatCell(key, val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') {
    if (isMoneyKey(key)) return `$${val.toFixed(2)}`;
    return String(val);
  }
  return String(val);
}

function shortRandom() {
  return Math.random().toString(36).slice(2, 8);
}

function makeId(widget, items) {
  for (let i = 0; i < 20; i++) {
    const id = `${widget}-${shortRandom()}`.slice(0, 40);
    if (!items.some(it => it.i === id)) return id;
  }
  return `${widget}-${Date.now().toString(36)}`.slice(0, 40);
}

// ---------------------------------------------------------------------------
// Auth context
// ---------------------------------------------------------------------------

const AuthCtx = createContext(null);

function useAuth() {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error('AuthContext missing');
  return ctx;
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

function Login({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(API + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) throw new Error((data && data.detail) || 'Login failed');
      if (!data || !data.token) throw new Error('Login response missing token');
      onLogin(data.token);
    } catch (err) {
      setError(err.message || 'Login failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm bg-neutral-900 border border-neutral-800 rounded-xl p-6 space-y-4">
        <div>
          <h1 className="text-xl font-semibold">Dispatch Desk</h1>
          <p className="text-sm text-neutral-400">Sign in to your panel</p>
        </div>
        <label className="block">
          <span className="text-xs uppercase tracking-wide text-neutral-400">Username</span>
          <input
            value={username}
            onChange={e => setUsername(e.target.value)}
            required
            autoComplete="username"
            className="mt-1 w-full bg-neutral-950 border border-neutral-800 rounded-md px-3 py-2 text-sm focus:outline-none focus:border-amber-500"
          />
        </label>
        <label className="block">
          <span className="text-xs uppercase tracking-wide text-neutral-400">Password</span>
          <input
            type="password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
            autoComplete="current-password"
            className="mt-1 w-full bg-neutral-950 border border-neutral-800 rounded-md px-3 py-2 text-sm focus:outline-none focus:border-amber-500"
          />
        </label>
        {error && (
          <div className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
            {error}
          </div>
        )}
        <button
          type="submit"
          disabled={busy}
          className="w-full inline-flex items-center justify-center gap-2 bg-amber-500 hover:bg-amber-400 text-neutral-950 font-medium rounded-md px-3 py-2 disabled:opacity-60"
        >
          {busy ? <Loader2 size={16} className="animate-spin" /> : null}
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel grid (shared by real role panels and developer preview)
// ---------------------------------------------------------------------------

function PanelGrid({ items, asRole }) {
  const list = Array.isArray(items) ? items : [];
  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {list.map(item => (
        <div
          key={item.i}
          className={`${COL_SPAN[item.w] || 'lg:col-span-12'} ${HEIGHT[item.h] || 'min-h-[220px]'}`}
        >
          <WidgetCard
            widgetId={item.widget}
            asRole={asRole}
            titleOverride={item.title}
          />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Role panel
// ---------------------------------------------------------------------------

function RolePanel({ me }) {
  const { logout } = useAuth();
  const label = PANEL_LABEL[me.panel] || me.panel;
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      <header className="border-b border-neutral-800 px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold">Dispatch Desk - {label} panel</h1>
          <p className="text-sm text-neutral-400">@{me.username}</p>
        </div>
        <button
          onClick={logout}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 text-sm"
        >
          <LogOut size={16} /> Logout
        </button>
      </header>
      <main className="p-4 sm:p-6">
        <PanelGrid items={me.layout || []} />
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Widget card
// ---------------------------------------------------------------------------

const widgetCache = new Map();

function WidgetCard({ widgetId, asRole, titleOverride, compact = false }) {
  const { fetcher } = useAuth();
  const cacheKey = `${widgetId}|${asRole || 'self'}`;
  const [state, setState] = useState(() => {
    const c = widgetCache.get(cacheKey);
    if (c && Date.now() - c.at < 30000) {
      return { data: c.data, error: null, loading: false, updatedAt: c.at };
    }
    return { data: null, error: null, loading: true, updatedAt: null };
  });
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async (force = false) => {
    const c = widgetCache.get(cacheKey);
    if (!force && c && Date.now() - c.at < 30000) {
      setState({ data: c.data, error: null, loading: false, updatedAt: c.at });
      return;
    }
    setState(s => ({ ...s, loading: true, error: null }));
    try {
      const path = `/api/widgets/${encodeURIComponent(widgetId)}${asRole ? `?as_role=${encodeURIComponent(asRole)}` : ''}`;
      const data = await requestJson(fetcher, path);
      const at = Date.now();
      widgetCache.set(cacheKey, { data, at });
      setState({ data, error: null, loading: false, updatedAt: at });
    } catch (err) {
      setState({ data: null, error: err, loading: false, updatedAt: Date.now() });
    }
  }, [widgetId, asRole, cacheKey, fetcher]);

  useEffect(() => {
    load();
    if (compact) return;
    const id = setInterval(() => load(true), 60000);
    return () => clearInterval(id);
  }, [load, compact]);

  useEffect(() => {
    if (compact) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [compact]);

  const title = titleOverride || (state.data && state.data.title) || widgetId;
  const kind = state.data && state.data.kind;
  const seconds = state.updatedAt ? Math.max(0, Math.floor((now - state.updatedAt) / 1000)) : null;

  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl flex flex-col h-full overflow-hidden">
      <div className="px-4 py-2 flex items-center justify-between gap-2 border-b border-neutral-800">
        <h3 className="font-medium text-sm text-neutral-200 truncate">{title}</h3>
        <div className="flex items-center gap-2 shrink-0">
          {!compact && seconds !== null && (
            <span className="text-[11px] text-neutral-500">updated {seconds}s ago</span>
          )}
          <button
            onClick={() => load(true)}
            title="Refresh"
            className="p-1 rounded hover:bg-neutral-800 text-neutral-400 hover:text-neutral-200"
          >
            <RefreshCw size={14} className={state.loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>
      <div className="p-3 overflow-auto flex-1 min-h-0">
        {state.error ? (
          <div className="text-sm text-red-400">
            {state.error.status === 403 ? 'Not available for this role' : state.error.message}
          </div>
        ) : state.data ? (
          <WidgetRenderer kind={kind} data={state.data.data} />
        ) : (
          <div className="text-sm text-neutral-500 flex items-center gap-2">
            <Loader2 size={14} className="animate-spin" /> Loading…
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

function WidgetRenderer({ kind, data }) {
  if (kind === 'table') return <TableRenderer data={data} />;
  if (kind === 'stat') return <StatRenderer data={data} />;
  if (kind === 'list') return <ListRenderer data={data} />;
  if (kind === 'links') return <LinksRenderer data={data} />;
  if (kind === 'contact') return <ContactRenderer data={data} />;
  return (
    <pre className="text-xs text-neutral-400 whitespace-pre-wrap break-words">
      {JSON.stringify(data, null, 2)}
    </pre>
  );
}

function TableRenderer({ data }) {
  const rows = Array.isArray(data) ? data : [];
  const [sortKey, setSortKey] = useState(null);
  const [sortDir, setSortDir] = useState('asc');

  const columns = useMemo(() => {
    if (rows.length === 0) return [];
    const keys = new Set();
    for (const r of rows) if (r && typeof r === 'object') for (const k of Object.keys(r)) keys.add(k);
    return Array.from(keys);
  }, [rows]);

  const sorted = useMemo(() => {
    if (!sortKey) return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = a ? a[sortKey] : null;
      const bv = b ? b[sortKey] : null;
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDir === 'asc' ? av - bv : bv - av;
      }
      const as = String(av).toLowerCase();
      const bs = String(bv).toLowerCase();
      return sortDir === 'asc' ? as.localeCompare(bs) : bs.localeCompare(as);
    });
    return copy;
  }, [rows, sortKey, sortDir]);

  if (rows.length === 0) {
    return <div className="text-sm text-neutral-500">Nothing here yet</div>;
  }

  return (
    <div className="overflow-auto max-h-[420px] -mx-1">
      <table className="min-w-full text-sm">
        <thead className="sticky top-0 bg-neutral-900 z-10">
          <tr>
            {columns.map(c => (
              <th
                key={c}
                onClick={() => {
                  if (sortKey === c) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
                  else { setSortKey(c); setSortDir('asc'); }
                }}
                className="text-left px-2 py-1 text-[11px] uppercase tracking-wide font-semibold text-neutral-400 cursor-pointer hover:text-neutral-200 whitespace-nowrap select-none"
              >
                {humanize(c)} {sortKey === c ? (sortDir === 'asc' ? '↑' : '↓') : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r, i) => (
            <tr key={i} className="border-t border-neutral-800">
              {columns.map(c => {
                const v = r ? r[c] : null;
                return (
                  <td
                    key={c}
                    className={`px-2 py-1 ${typeof v === 'number' ? 'text-right tabular-nums' : ''}`}
                  >
                    {formatCell(c, v)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StatRenderer({ data }) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return <pre className="text-xs text-neutral-400">{JSON.stringify(data, null, 2)}</pre>;
  }
  return (
    <div className="grid grid-cols-2 gap-2">
      {Object.entries(data).map(([k, v]) => (
        <div key={k} className="bg-neutral-950/60 border border-neutral-800 rounded-lg p-2 min-w-0">
          <div className="text-[11px] uppercase tracking-wide text-neutral-500 truncate">{humanize(k)}</div>
          {v && typeof v === 'object' && !Array.isArray(v) ? (
            <div className="mt-1 space-y-0.5">
              {Object.entries(v).map(([k2, v2]) => (
                <div key={k2} className="flex justify-between gap-2 text-sm">
                  <span className="text-neutral-400 truncate">{humanize(k2)}</span>
                  <span className="tabular-nums">{formatCell(k2, v2)}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-2xl font-semibold text-amber-500 tabular-nums truncate">
              {formatCell(k, v)}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function ListRenderer({ data }) {
  const rows = Array.isArray(data) ? data : [];
  if (rows.length === 0) {
    return <div className="text-sm text-neutral-500">Nothing here yet</div>;
  }
  return (
    <div className="divide-y divide-neutral-800">
      {rows.map((r, i) => {
        const keys = r && typeof r === 'object' ? Object.keys(r) : [];
        const primary = keys[0];
        return (
          <div key={i} className="py-1.5 flex items-center justify-between gap-3 text-sm">
            <span className="text-neutral-200 truncate">
              {primary ? humanize(r[primary]) : JSON.stringify(r)}
            </span>
            <span className="text-neutral-500 text-xs tabular-nums shrink-0">
              {keys.slice(1).map(k => `${humanize(k)}: ${formatCell(k, r[k])}`).join('  ·  ')}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function LinksRenderer({ data }) {
  const links = Array.isArray(data) ? data : [];
  if (links.length === 0) return <div className="text-sm text-neutral-500">Nothing here yet</div>;
  return (
    <div className="flex flex-wrap gap-2">
      {links.map((l, i) => (
        <a
          key={i}
          href={l.href || '#'}
          onClick={e => {
            e.preventDefault();
            try { window.location.hash = l.href || ''; } catch { /* ignore */ }
          }}
          className="px-3 py-1.5 rounded-md bg-amber-500/10 text-amber-400 border border-amber-500/30 text-sm hover:bg-amber-500/20"
        >
          {l.label}
        </a>
      ))}
    </div>
  );
}

function ContactRenderer({ data }) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return <pre className="text-xs text-neutral-400">{JSON.stringify(data, null, 2)}</pre>;
  }
  const fields = [
    { label: 'Company', value: data.name || data.company_name },
    { label: 'Phone', value: data.phone || data.company_phone, link: 'tel' },
    { label: 'Email', value: data.email || data.company_email, link: 'mailto' },
    { label: 'MC', value: data.mc || data.company_mc },
  ].filter(f => f.value);
  return (
    <div className="space-y-1 text-sm">
      {fields.map(f => (
        <div key={f.label} className="flex justify-between gap-3">
          <span className="text-neutral-500">{f.label}</span>
          {f.link === 'tel' ? (
            <a href={`tel:${f.value}`} className="text-amber-400 hover:underline">{f.value}</a>
          ) : f.link === 'mailto' ? (
            <a href={`mailto:${f.value}`} className="text-amber-400 hover:underline break-all text-right">{f.value}</a>
          ) : (
            <span className="text-neutral-200 truncate text-right">{f.value}</span>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Item card (edit mode)
// ---------------------------------------------------------------------------

function ItemCard({
  item, index, total, catalogEntry, role,
  onChange, onMoveUp, onMoveDown, onDuplicate, onRemove,
  onDragStart, onDragEnd, isDragging,
}) {
  const [titleDraft, setTitleDraft] = useState(item.title || '');

  useEffect(() => {
    setTitleDraft(item.title || '');
  }, [item.title]);

  function commitTitle() {
    const v = titleDraft.trim().slice(0, 60);
    onChange({ ...item, title: v || undefined });
  }

  return (
    <div
      className={`bg-neutral-900 border rounded-xl overflow-hidden flex flex-col h-full transition ${
        isDragging ? 'border-amber-500/60 opacity-60' : 'border-neutral-800'
      }`}
    >
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-neutral-800 bg-neutral-900/80">
        <div
          draggable
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          className="cursor-grab active:cursor-grabbing p-1 rounded hover:bg-neutral-800 text-neutral-400"
          title="Drag to reorder"
        >
          <GripVertical size={16} />
        </div>

        <input
          value={titleDraft}
          placeholder={catalogEntry ? catalogEntry.title : item.widget}
          onChange={e => setTitleDraft(e.target.value.slice(0, 60))}
          onBlur={commitTitle}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.currentTarget.blur(); }
            if (e.key === 'Escape') { setTitleDraft(item.title || ''); e.currentTarget.blur(); }
          }}
          maxLength={60}
          className="flex-1 min-w-0 bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm focus:outline-none focus:border-amber-500"
        />

        <div className="flex items-center gap-0.5">
          <button
            onClick={onMoveUp}
            disabled={index === 0}
            title="Move up"
            className="p-1 rounded hover:bg-neutral-800 text-neutral-400 disabled:opacity-30"
          >
            <ArrowUp size={14} />
          </button>
          <button
            onClick={onMoveDown}
            disabled={index === total - 1}
            title="Move down"
            className="p-1 rounded hover:bg-neutral-800 text-neutral-400 disabled:opacity-30"
          >
            <ArrowDown size={14} />
          </button>
          <button
            onClick={onDuplicate}
            title="Duplicate"
            className="p-1 rounded hover:bg-neutral-800 text-neutral-400"
          >
            <Copy size={14} />
          </button>
          <button
            onClick={onRemove}
            title="Remove"
            className="p-1 rounded hover:bg-neutral-800 text-red-400"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2 px-2 py-1 text-xs border-b border-neutral-800 bg-neutral-950/50 flex-wrap">
        <span className="text-neutral-500">W</span>
        <button
          onClick={() => onChange({ ...item, w: Math.max(1, item.w - 1) })}
          className="p-0.5 rounded bg-neutral-800 hover:bg-neutral-700"
          title="Decrease width"
        >
          <Minus size={12} />
        </button>
        <select
          value={item.w}
          onChange={e => onChange({ ...item, w: parseInt(e.target.value, 10) })}
          className="bg-neutral-800 rounded px-1 py-0.5 focus:outline-none"
        >
          {Array.from({ length: 12 }, (_, i) => i + 1).map(n => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
        <button
          onClick={() => onChange({ ...item, w: Math.min(12, item.w + 1) })}
          className="p-0.5 rounded bg-neutral-800 hover:bg-neutral-700"
          title="Increase width"
        >
          <Plus size={12} />
        </button>

        <span className="text-neutral-500 ml-2">H</span>
        <select
          value={item.h}
          onChange={e => onChange({ ...item, h: parseInt(e.target.value, 10) })}
          className="bg-neutral-800 rounded px-1 py-0.5 focus:outline-none"
        >
          {Array.from({ length: 6 }, (_, i) => i + 1).map(n => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>

        <span className="ml-auto text-neutral-600 truncate">{item.widget}</span>
      </div>

      <div className="flex-1 min-h-0 p-2">
        <WidgetCard widgetId={item.widget} asRole={role} titleOverride={item.title} compact />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel builder (developer)
// ---------------------------------------------------------------------------

const PanelBuilder = forwardRef(function PanelBuilder({ role, onDirtyChange, onRegisterSave }, ref) {
  const { fetcher } = useAuth();
  const [catalog, setCatalog] = useState([]);
  const [items, setItems] = useState([]);
  const [savedItems, setSavedItems] = useState([]);
  const [past, setPast] = useState([]);
  const [future, setFuture] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [dragState, setDragState] = useState(null);
  const [dropIndex, setDropIndex] = useState(null);

  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);

  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => { onDirtyChangeRef.current = onDirtyChange; }, [onDirtyChange]);

  // Load catalog + layout
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      requestJson(fetcher, '/api/panels/catalog'),
      requestJson(fetcher, `/api/panels/${encodeURIComponent(role)}/layout`),
    ]).then(([cat, lay]) => {
      if (cancelled) return;
      const widgets = (cat && (cat.widgets || cat)) || [];
      setCatalog(Array.isArray(widgets) ? widgets : []);
      const its = (lay && (lay.items || lay)) || [];
      setItems(Array.isArray(its) ? its : []);
      setSavedItems(Array.isArray(its) ? its : []);
      setPast([]);
      setFuture([]);
    }).catch(err => {
      if (!cancelled) setError(err);
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [role, fetcher]);

  const dirty = useMemo(
    () => JSON.stringify(items) !== JSON.stringify(savedItems),
    [items, savedItems]
  );

  useEffect(() => {
    onDirtyChangeRef.current?.(dirty);
  }, [dirty]);

  useEffect(() => {
    return () => { onDirtyChangeRef.current?.(false); };
  }, []);

  // beforeunload
  useEffect(() => {
    if (!dirty) return;
    function handler(e) {
      e.preventDefault();
      e.returnValue = '';
    }
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const applyItems = useCallback((next) => {
    const prev = itemsRef.current;
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    setPast(p => {
      const np = [...p, prev];
      return np.length > 50 ? np.slice(np.length - 50) : np;
    });
    setFuture([]);
    setItems(next);
  }, []);

  const undo = useCallback(() => {
    setPast(p => {
      if (p.length === 0) return p;
      const prev = p[p.length - 1];
      setFuture(f => [itemsRef.current, ...f].slice(0, 50));
      setItems(prev);
      return p.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setFuture(f => {
      if (f.length === 0) return f;
      const next = f[0];
      setPast(p => {
        const np = [...p, itemsRef.current];
        return np.length > 50 ? np.slice(np.length - 50) : np;
      });
      setItems(next);
      return f.slice(1);
    });
  }, []);

  // Keyboard undo/redo
  useEffect(() => {
    function onKey(e) {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (k === 'y') {
        e.preventDefault();
        redo();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  const save = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await requestJson(fetcher, `/api/panels/${encodeURIComponent(role)}/layout`, {
        method: 'PUT',
        body: { items: itemsRef.current },
      });
      const saved = (res && (res.items || res)) || itemsRef.current;
      setSavedItems(saved);
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setSaving(false);
    }
  }, [role, fetcher]);

  const reset = useCallback(async () => {
    setError(null);
    try {
      const res = await requestJson(fetcher, `/api/panels/${encodeURIComponent(role)}/reset`, {
        method: 'POST',
      });
      const its = (res && (res.items || res)) || [];
      applyItems(its);
      setSavedItems(its);
      setConfirmReset(false);
      return true;
    } catch (err) {
      setError(err);
      return false;
    }
  }, [role, fetcher, applyItems]);

  useImperativeHandle(ref, () => ({ save, undo, redo, reset, isDirty: () => dirty }), [save, undo, redo, reset, dirty]);

  useEffect(() => {
    onRegisterSave?.(save);
  }, [onRegisterSave, save]);

  const catalogMap = useMemo(() => {
    const m = {};
    for (const w of catalog) m[w.id] = w;
    return m;
  }, [catalog]);

  const paletteWidgets = useMemo(
    () => catalog.filter(w => Array.isArray(w.roles) && w.roles.includes(role)),
    [catalog, role]
  );

  const limitReached = items.length >= 24;

  function addWidget(widgetId, atIndex) {
    if (itemsRef.current.length >= 24) return;
    const cat = catalogMap[widgetId];
    if (!cat) return;
    const item = {
      i: makeId(widgetId, itemsRef.current),
      widget: widgetId,
      w: cat.default_w,
      h: cat.default_h,
    };
    const next = [...itemsRef.current];
    const at = atIndex == null ? next.length : Math.max(0, Math.min(atIndex, next.length));
    next.splice(at, 0, item);
    applyItems(next);
  }

  function updateItem(idx, next) {
    const arr = [...itemsRef.current];
    arr[idx] = next;
    applyItems(arr);
  }

  function moveItem(idx, dir) {
    const target = idx + dir;
    if (target < 0 || target >= itemsRef.current.length) return;
    const arr = [...itemsRef.current];
    [arr[idx], arr[target]] = [arr[target], arr[idx]];
    applyItems(arr);
  }

  function duplicateItem(idx) {
    const src = itemsRef.current[idx];
    if (!src) return;
    const copy = { ...src, i: makeId(src.widget, itemsRef.current) };
    const arr = [...itemsRef.current];
    arr.splice(idx + 1, 0, copy);
    applyItems(arr);
  }

  function removeItem(idx) {
    const arr = itemsRef.current.filter((_, i) => i !== idx);
    applyItems(arr);
  }

  function onPaletteDragStart(e, widgetId) {
    if (limitReached) { e.preventDefault(); return; }
    e.dataTransfer.setData('text/plain', `widget:${widgetId}`);
    e.dataTransfer.effectAllowed = 'copy';
    setDragState({ from: 'palette', widget: widgetId });
  }

  function onItemDragStart(e, index) {
    e.dataTransfer.setData('text/plain', `item:${index}`);
    e.dataTransfer.effectAllowed = 'move';
    setDragState({ from: 'canvas', index });
  }

  function onAnyDragEnd() {
    setDragState(null);
    setDropIndex(null);
  }

  function handleDrop(e) {
    e.preventDefault();
    const raw = e.dataTransfer.getData('text/plain') || '';
    const at = dropIndex == null ? itemsRef.current.length : dropIndex;
    if (raw.startsWith('widget:')) {
      addWidget(raw.slice(7), at);
    } else if (raw.startsWith('item:')) {
      const srcIdx = parseInt(raw.slice(5), 10);
      if (!Number.isNaN(srcIdx) && srcIdx >= 0 && srcIdx < itemsRef.current.length) {
        if (srcIdx !== at && srcIdx !== at - 1) {
          const arr = [...itemsRef.current];
          const [moved] = arr.splice(srcIdx, 1);
          const insertAt = srcIdx < at ? at - 1 : at;
          arr.splice(insertAt, 0, moved);
          applyItems(arr);
        }
      }
    }
    setDragState(null);
    setDropIndex(null);
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-neutral-400 text-sm">
        <Loader2 size={16} className="animate-spin" /> Loading {PANEL_LABEL[role] || role}…
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center flex-wrap gap-2 bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2">
        <button
          onClick={() => save()}
          disabled={saving || !dirty}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-neutral-950 text-sm font-medium disabled:opacity-50"
        >
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          Save
        </button>

        <div className="w-px h-6 bg-neutral-800 mx-1" />

        {confirmReset ? (
          <div className="flex items-center gap-1.5 text-sm">
            <span className="text-neutral-300">Reset to default?</span>
            <button
              onClick={() => reset()}
              className="px-2 py-1 rounded bg-red-500/20 text-red-300 hover:bg-red-500/30"
            >
              <Check size={14} className="inline" /> Reset
            </button>
            <button
              onClick={() => setConfirmReset(false)}
              className="px-2 py-1 rounded bg-neutral-800 hover:bg-neutral-700"
            >
              <X size={14} className="inline" /> Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={() => setConfirmReset(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 text-sm"
          >
            <RotateCcw size={14} /> Reset
          </button>
        )}

        <div className="w-px h-6 bg-neutral-800 mx-1" />

        <button
          onClick={undo}
          disabled={past.length === 0}
          title="Undo (Ctrl+Z)"
          className="p-1.5 rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
        >
          <Undo2 size={14} />
        </button>
        <button
          onClick={redo}
          disabled={future.length === 0}
          title="Redo (Ctrl+Shift+Z)"
          className="p-1.5 rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
        >
          <Redo2 size={14} />
        </button>

        <div className="ml-auto flex items-center gap-2">
          {dirty && (
            <span className="text-xs text-amber-500 inline-flex items-center gap-1">
              <AlertTriangle size={12} /> Unsaved changes
            </span>
          )}
          <button
            onClick={() => setPreview(p => !p)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm ${
              preview ? 'bg-amber-500 text-neutral-950 hover:bg-amber-400' : 'bg-neutral-800 hover:bg-neutral-700'
            }`}
          >
            <Eye size={14} /> {preview ? 'Exit preview' : `Preview as ${PANEL_LABEL[role] || role}`}
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-xl px-3 py-2 text-sm text-red-300 flex items-start gap-2">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span className="break-words">{error.message}</span>
        </div>
      )}

      {preview ? (
        <div className="bg-neutral-950">
          <div className="mb-2 text-xs text-neutral-500">
            Preview: as {PANEL_LABEL[role] || role} — edit chrome hidden
          </div>
          <PanelGrid items={items} asRole={role} />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Palette */}
          <aside className="lg:col-span-3">
            <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-3 space-y-2 lg:sticky lg:top-4">
              <h3 className="font-medium text-sm">Widgets</h3>
              {limitReached && (
                <div className="text-xs text-amber-500">Limit of 24 items reached. Remove an item to add more.</div>
              )}
              <div className="space-y-2 max-h-[70vh] overflow-auto pr-1">
                {paletteWidgets.map(w => (
                  <div
                    key={w.id}
                    draggable={!limitReached}
                    onDragStart={e => onPaletteDragStart(e, w.id)}
                    onDragEnd={onAnyDragEnd}
                    onMouseDown={e => e.stopPropagation()}
                    className={`bg-neutral-950 border border-neutral-800 rounded-lg p-2 ${
                      limitReached ? 'opacity-50' : 'cursor-grab active:cursor-grabbing hover:border-amber-500/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">{w.title}</div>
                        <div className="text-xs text-neutral-500 line-clamp-2">{w.description}</div>
                      </div>
                      <button
                        onClick={() => addWidget(w.id, itemsRef.current.length)}
                        disabled={limitReached}
                        className="shrink-0 px-2 py-1 rounded bg-amber-500/20 text-amber-300 text-xs hover:bg-amber-500/30 disabled:opacity-50"
                      >
                        Add
                      </button>
                    </div>
                  </div>
                ))}
                {paletteWidgets.length === 0 && (
                  <div className="text-xs text-neutral-500">No widgets available for this role.</div>
                )}
              </div>
            </div>
          </aside>

          {/* Canvas */}
          <section className="lg:col-span-9">
            <div
              className="grid grid-cols-1 lg:grid-cols-12 gap-3"
              onDragOver={e => {
                if (!dragState) return;
                e.preventDefault();
              }}
              onDrop={handleDrop}
            >
              {items.map((item, idx) => (
                <div
                  key={item.i}
                  className={`relative ${COL_SPAN[item.w] || 'lg:col-span-12'} ${HEIGHT[item.h] || 'min-h-[220px]'}`}
                  onDragOver={e => {
                    if (!dragState) return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (dropIndex !== idx) setDropIndex(idx);
                  }}
                  onDrop={handleDrop}
                >
                  {dragState && dropIndex === idx && (
                    <div className="absolute -top-1.5 left-0 right-0 h-1 bg-amber-500 rounded pointer-events-none z-10" />
                  )}
                  <ItemCard
                    item={item}
                    index={idx}
                    total={items.length}
                    catalogEntry={catalogMap[item.widget]}
                    role={role}
                    onChange={next => updateItem(idx, next)}
                    onMoveUp={() => moveItem(idx, -1)}
                    onMoveDown={() => moveItem(idx, 1)}
                    onDuplicate={() => duplicateItem(idx)}
                    onRemove={() => removeItem(idx)}
                    onDragStart={e => onItemDragStart(e, idx)}
                    onDragEnd={onAnyDragEnd}
                    isDragging={dragState && dragState.from === 'canvas' && dragState.index === idx}
                  />
                </div>
              ))}

              <div
                className="col-span-full min-h-[120px] border-2 border-dashed border-neutral-800 rounded-xl flex items-center justify-center text-sm text-neutral-600"
                onDragOver={e => {
                  if (!dragState) return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (dropIndex !== items.length) setDropIndex(items.length);
                }}
                onDrop={handleDrop}
              >
                {dragState && dropIndex === items.length ? (
                  <div className="w-full h-1 bg-amber-500 rounded self-start" />
                ) : items.length === 0 ? (
                  'Drag widgets here to build the panel'
                ) : (
                  'Drop here to add to the end'
                )}
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Users admin
// ---------------------------------------------------------------------------

const ROLE_BADGE = {
  admin: 'bg-red-500/20 text-red-300',
  dispatcher: 'bg-blue-500/20 text-blue-300',
  sales: 'bg-emerald-500/20 text-emerald-300',
  broker: 'bg-amber-500/20 text-amber-300',
  carrier: 'bg-purple-500/20 text-purple-300',
};

function UsersAdmin() {
  const { fetcher } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('dispatcher');
  const [busy, setBusy] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const data = await requestJson(fetcher, '/api/users');
      const arr = Array.isArray(data) ? data : (data && data.items) || [];
      setUsers(arr);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [fetcher]);

  useEffect(() => { loadUsers(); }, [loadUsers]);

  async function submit(e) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (password.length < 8) {
      setError(new Error('Password must be at least 8 characters'));
      return;
    }
    setBusy(true);
    try {
      await requestJson(fetcher, '/api/users', {
        method: 'POST',
        body: { username, password, role },
      });
      setNotice(`Created user "${username}".`);
      setUsername('');
      setPassword('');
      setRole('dispatcher');
      await loadUsers();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <div className="lg:col-span-7">
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-medium">Users</h3>
            <button
              onClick={loadUsers}
              className="inline-flex items-center gap-1 text-xs text-neutral-400 hover:text-neutral-200"
            >
              <RefreshCw size={12} /> Refresh
            </button>
          </div>
          {loading ? (
            <div className="text-sm text-neutral-500 flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" /> Loading…
            </div>
          ) : users.length === 0 ? (
            <div className="text-sm text-neutral-500">No users yet.</div>
          ) : (
            <div className="divide-y divide-neutral-800">
              {users.map(u => (
                <div key={u.id ?? u.username} className="py-2 flex items-center justify-between gap-3">
                  <div className="truncate">
                    <div className="text-sm text-neutral-200">{u.username}</div>
                    {u.id !== undefined && (
                      <div className="text-[11px] text-neutral-500">id {u.id}</div>
                    )}
                  </div>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${ROLE_BADGE[u.role] || 'bg-neutral-800 text-neutral-300'}`}>
                    {u.role}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="lg:col-span-5">
        <form onSubmit={submit} className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 space-y-3">
          <h3 className="font-medium">Add user</h3>

          <label className="block">
            <span className="text-xs uppercase tracking-wide text-neutral-400">Username</span>
            <input
              value={username}
              onChange={e => setUsername(e.target.value)}
              required
              minLength={1}
              className="mt-1 w-full bg-neutral-950 border border-neutral-800 rounded-md px-3 py-2 text-sm focus:outline-none focus:border-amber-500"
            />
          </label>

          <label className="block">
            <span className="text-xs uppercase tracking-wide text-neutral-400">Password</span>
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
              minLength={8}
              className="mt-1 w-full bg-neutral-950 border border-neutral-800 rounded-md px-3 py-2 text-sm focus:outline-none focus:border-amber-500"
            />
          </label>

          <label className="block">
            <span className="text-xs uppercase tracking-wide text-neutral-400">Role</span>
            <select
              value={role}
              onChange={e => setRole(e.target.value)}
              className="mt-1 w-full bg-neutral-950 border border-neutral-800 rounded-md px-3 py-2 text-sm focus:outline-none focus:border-amber-500"
            >
              {ROLE_OPTIONS.map(r => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </label>

          <button
            type="submit"
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-2 bg-amber-500 hover:bg-amber-400 text-neutral-950 font-medium rounded-md px-3 py-2 text-sm disabled:opacity-60"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            Create user
          </button>

          {notice && (
            <div className="text-sm text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 rounded-md px-3 py-2">
              {notice}
            </div>
          )}
          {error && (
            <div className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
              {error.message}
            </div>
          )}

          <p className="text-xs text-neutral-500 leading-relaxed">
            Note: <span className="text-neutral-400">broker</span> and{' '}
            <span className="text-neutral-400">carrier</span> accounts are external. They can only
            see their own panel and are blocked from internal endpoints (invoices, catalog, layouts,
            audit, etc.).
          </p>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Developer panel
// ---------------------------------------------------------------------------

function DeveloperPanel({ me }) {
  const { logout } = useAuth();
  const [tab, setTab] = useState('broker');
  const [pendingTab, setPendingTab] = useState(null);
  const [dirtyByRole, setDirtyByRole] = useState({
    broker: false, carrier: false, dispatcher: false, sales: false,
  });
  const builderRef = useRef(null);

  const tabs = [
    { id: 'broker', label: 'Broker' },
    { id: 'carrier', label: 'Carrier' },
    { id: 'dispatcher', label: 'Dispatcher' },
    { id: 'sales', label: 'Sales' },
    { id: 'users', label: 'Users' },
  ];

  const setDirtyFor = useCallback((role, v) => {
    setDirtyByRole(d => (d[role] === v ? d : { ...d, [role]: v }));
  }, []);

  function requestSwitch(id) {
    if (id === tab) return;
    if (tab !== 'users' && dirtyByRole[tab]) {
      setPendingTab(id);
    } else {
      setTab(id);
    }
  }

  async function saveAndSwitch() {
    const target = pendingTab;
    const builder = builderRef.current;
    if (!builder) { setPendingTab(null); return; }
    const ok = await builder.save();
    if (ok) {
      setDirtyByRole(d => ({ ...d, [tab]: false }));
      setTab(target);
      setPendingTab(null);
    }
  }

  function discardAndSwitch() {
    const target = pendingTab;
    setDirtyByRole(d => ({ ...d, [tab]: false }));
    setTab(target);
    setPendingTab(null);
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      <header className="border-b border-neutral-800 px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold">Dispatch Desk - Developer</h1>
          <p className="text-sm text-neutral-400">@{me.username}</p>
        </div>
        <button
          onClick={logout}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 text-sm"
        >
          <LogOut size={16} /> Logout
        </button>
      </header>

      <div className="border-b border-neutral-800 px-4 sm:px-6 flex gap-1 overflow-x-auto">
        {tabs.map(t => (
          <button
            key={t.id}
            onClick={() => requestSwitch(t.id)}
            className={`px-3 py-2 text-sm border-b-2 whitespace-nowrap ${
              tab === t.id
                ? 'border-amber-500 text-amber-400'
                : 'border-transparent text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {t.label}
            {t.id !== 'users' && dirtyByRole[t.id] ? <span className="ml-1 text-amber-500">•</span> : null}
          </button>
        ))}
      </div>

      {pendingTab && (
        <div className="px-4 sm:px-6 py-3 bg-amber-500/10 border-b border-amber-500/30 flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-amber-200">
            You have unsaved changes in {PANEL_LABEL[tab] || tab}. Save before switching?
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={saveAndSwitch}
              className="px-3 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-neutral-950 text-sm font-medium"
            >
              Save
            </button>
            <button
              onClick={discardAndSwitch}
              className="px-3 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 text-sm"
            >
              Discard
            </button>
            <button
              onClick={() => setPendingTab(null)}
              className="px-3 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 text-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <main className="p-4 sm:p-6">
        {tab === 'users' ? (
          <UsersAdmin />
        ) : (
          <PanelBuilder
            key={tab}
            ref={builderRef}
            role={tab}
            onDirtyChange={v => setDirtyFor(tab, v)}
          />
        )}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export default function PanelsApp() {
  const [token, setTokenState] = useState(() => getToken());
  const setToken = (t) => {
    setSharedToken(t);
    setTokenState(t);
  };
  const [me, setMe] = useState(null);
  const [loadingMe, setLoadingMe] = useState(false);

  const handleUnauthorized = useCallback(() => {
    setToken(null);
    setMe(null);
  }, []);

  const logout = useCallback(async () => {
    if (token) {
      try {
        await fetch(API + '/api/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch { /* ignore */ }
    }
    handleUnauthorized();
  }, [token, handleUnauthorized]);

  const fetcher = useMemo(
    () => makeFetcher(token, handleUnauthorized),
    [token, handleUnauthorized]
  );

  useEffect(() => {
    if (!token) { setMe(null); return; }
    let cancelled = false;
    setLoadingMe(true);
    requestJson(fetcher, '/api/panels/me')
      .then(data => { if (!cancelled) setMe(data); })
      .catch(err => { if (!cancelled) console.error('panels/me', err); })
      .finally(() => { if (!cancelled) setLoadingMe(false); });
    return () => { cancelled = true; };
  }, [token, fetcher]);

  if (!token) {
    return <Login onLogin={t => setToken(t)} />;
  }

  if (loadingMe || !me) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center">
        <div className="inline-flex items-center gap-2 text-sm text-neutral-400">
          <Loader2 size={18} className="animate-spin" /> Loading panel…
        </div>
      </div>
    );
  }

  return (
    <AuthCtx.Provider value={{ token, logout, fetcher }}>
      {me.panel === 'developer' ? <DeveloperPanel me={me} /> : <RolePanel me={me} />}
    </AuthCtx.Provider>
  );
}
