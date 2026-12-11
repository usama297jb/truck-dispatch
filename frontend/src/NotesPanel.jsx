import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { getToken, setToken as setSharedToken } from "./session.js";
import {
  Plus,
  Search,
  Pin,
  Trash2,
  Download,
  X,
  Mic,
  Clock,
  AlertTriangle,
  FileText,
  Loader2,
  User,
  Filter,
  Type,
} from 'lucide-react';

const API = import.meta.env.VITE_API_URL ?? '';

const ENTITY_TYPES = ['general', 'load', 'truck', 'broker', 'carrier', 'outreach', 'call'];

function todayISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function relativeTime(iso) {
  if (!iso) return '';
  const then = new Date(iso.replace(' ', 'T') + 'Z').getTime();
  if (isNaN(then)) return iso;
  const diff = Math.floor((Date.now() - then) / 1000);
  if (diff < 45) return 'just now';
  if (diff < 90) return '1m ago';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 7200) return '1h ago';
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 172800) return 'yesterday';
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(then).toLocaleDateString();
}

function entityLabel(note) {
  if (!note.entity_type || note.entity_type === 'general') return null;
  const t = note.entity_type.charAt(0).toUpperCase() + note.entity_type.slice(1);
  return note.entity_id ? `${t} ${note.entity_id}` : t;
}

function snapshot(d) {
  return JSON.stringify({
    title: d.title,
    body: d.body,
    entity_type: d.entity_type,
    entity_id: d.entity_id,
    tags: d.tags,
    pinned: d.pinned,
    follow_up: d.follow_up,
    done: d.done,
  });
}

function saveStateLabel(s) {
  if (s === 'saving') return 'Saving…';
  if (s === 'saved') return 'Saved';
  return '';
}

function NoteRow({ note, active, onClick }) {
  const title = note.title || (note.body || '').split('\n')[0] || '(untitled)';
  const today = todayISO();
  const isOverdue = note.follow_up && !note.done && note.follow_up < today;
  const isToday = note.follow_up && !note.done && note.follow_up === today;
  const entity = entityLabel(note);
  return (
    <button
      onClick={() => onClick(note)}
      className={`w-full text-left px-3 py-2.5 border-b border-neutral-800/60 ${
        active ? 'bg-amber-500/10' : 'hover:bg-neutral-900'
      }`}
    >
      <div className="flex items-center gap-1">
        {note.pinned && <Pin className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
        <span className="font-medium truncate text-sm">{title}</span>
      </div>
      {entity && <div className="text-xs text-neutral-400 mt-0.5">{entity}</div>}
      {note.tags.length > 0 && (
        <div className="flex items-center gap-1 mt-1 flex-wrap">
          {note.tags.slice(0, 4).map((t) => (
            <span
              key={t}
              className="text-[10px] px-1.5 py-0.5 rounded-full bg-neutral-800 text-neutral-300"
            >
              {t}
            </span>
          ))}
        </div>
      )}
      <div className="flex items-center justify-between mt-1 text-[11px] text-neutral-500 gap-2">
        <span className="truncate">{note.author}</span>
        <span className="flex items-center gap-2 shrink-0">
          {note.follow_up && (
            <span className={isOverdue ? 'text-red-400' : isToday ? 'text-amber-400' : ''}>
              {note.follow_up}
            </span>
          )}
          <span>{relativeTime(note.updated_at)}</span>
        </span>
      </div>
    </button>
  );
}

export default function NotesPanel() {
  const [token, setTokenState] = useState(() => getToken());
  const setToken = (t) => {
    setSharedToken(t);
    setTokenState(t);
  };
  const [me, setMe] = useState(null);

  const [loginUser, setLoginUser] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginErr, setLoginErr] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [entityType, setEntityType] = useState('');
  const [entityId, setEntityId] = useState('');
  const [tag, setTag] = useState('');
  const [quick, setQuick] = useState('all');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [summary, setSummary] = useState(null);
  const [mineCount, setMineCount] = useState(null);

  const [selectedId, setSelectedId] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saveState, setSaveState] = useState('idle');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [mono, setMono] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [interim, setInterim] = useState('');
  const [listening, setListening] = useState(false);

  const lastSavedRef = useRef(null);
  const autosaveTimer = useRef(null);
  const recogRef = useRef(null);
  const PAGE = 50;

  const SR =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  const doLogout = useCallback(() => {
    setToken(null);
    setMe(null);
    setItems([]);
    setSelectedId(null);
    setDraft(null);
  }, []);

  const authFetch = useCallback(
    async (path, opts = {}) => {
      const headers = { ...(opts.headers || {}) };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      const res = await fetch(API + path, { ...opts, headers });
      if (res.status === 401) {
        doLogout();
        throw new Error('unauthorized');
      }
      return res;
    },
    [token, doLogout]
  );

  useEffect(() => {
    const t = setTimeout(() => setQ(qInput), 300);
    return () => clearTimeout(t);
  }, [qInput]);

  useEffect(() => {
    if (!token) {
      setMe(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(API + '/api/me', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          if (!cancelled) doLogout();
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setMe(data);
      } catch (e) {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, doLogout]);

  useEffect(() => {
    const h = window.location.hash;
    if (!h.startsWith('#notes')) return;
    const qi = h.indexOf('?');
    if (qi === -1) return;
    const params = new URLSearchParams(h.slice(qi + 1));
    const et = params.get('entity_type') || '';
    const eid = params.get('entity_id') || '';
    if (et) setEntityType(et);
    if (eid) setEntityId(eid);
  }, []);

  const listQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (entityType) p.set('entity_type', entityType);
    if (entityId) p.set('entity_id', entityId);
    if (tag) p.set('tag', tag);
    if (quick === 'pinned') p.set('pinned', 'true');
    if (quick === 'today') p.set('due', 'today');
    if (quick === 'overdue') p.set('due', 'overdue');
    if (quick === 'upcoming') p.set('due', 'upcoming');
    if (quick === 'mine') p.set('author', 'me');
    p.set('limit', String(PAGE));
    return p;
  }, [q, entityType, entityId, tag, quick]);

  const loadSummary = useCallback(async () => {
    if (!token) return;
    try {
      const res = await authFetch('/api/notes/summary');
      if (res.ok) setSummary(await res.json());
      const p = new URLSearchParams({ author: 'me', limit: '1' });
      const r2 = await authFetch('/api/notes?' + p.toString());
      if (r2.ok) {
        const d = await r2.json();
        setMineCount(d.total);
      }
    } catch (e) {
      /* ignore */
    }
  }, [token, authFetch]);

  const loadFirst = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const p = new URLSearchParams(listQuery);
      p.set('offset', '0');
      const res = await authFetch('/api/notes?' + p.toString());
      if (!res.ok) throw new Error('list failed');
      const data = await res.json();
      setItems(data.items);
      setTotal(data.total);
    } catch (e) {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [token, authFetch, listQuery]);

  useEffect(() => {
    loadFirst();
  }, [loadFirst]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  const loadMore = useCallback(async () => {
    if (!token || loadingMore || items.length >= total) return;
    setLoadingMore(true);
    try {
      const p = new URLSearchParams(listQuery);
      p.set('offset', String(items.length));
      const res = await authFetch('/api/notes?' + p.toString());
      if (!res.ok) return;
      const data = await res.json();
      setItems((prev) => [...prev, ...data.items]);
    } finally {
      setLoadingMore(false);
    }
  }, [token, loadingMore, items.length, total, listQuery, authFetch]);

  const selectNote = useCallback((note) => {
    const d = {
      title: note.title || '',
      body: note.body || '',
      entity_type: note.entity_type || 'general',
      entity_id: note.entity_id || '',
      tags: note.tags || [],
      pinned: !!note.pinned,
      follow_up: note.follow_up || '',
      done: !!note.done,
      author: note.author,
      created_at: note.created_at,
      updated_at: note.updated_at,
    };
    setSelectedId(note.id);
    setDraft(d);
    lastSavedRef.current = snapshot(d);
    setSaveState('idle');
    setTagInput('');
    setConfirmDelete(false);
  }, []);

  const newNote = useCallback(() => {
    const d = {
      title: '',
      body: '',
      entity_type: entityType || 'general',
      entity_id: entityId || '',
      tags: [],
      pinned: false,
      follow_up: '',
      done: false,
    };
    setSelectedId('new');
    setDraft(d);
    lastSavedRef.current = null;
    setSaveState('idle');
    setTagInput('');
    setConfirmDelete(false);
  }, [entityType, entityId]);

  const editable = useMemo(() => {
    if (!draft) return false;
    if (selectedId === 'new') return true;
    if (!me) return false;
    return draft.author === me.username || me.role === 'admin';
  }, [draft, selectedId, me]);

  const savePatch = useCallback(async () => {
    if (!draft || selectedId === 'new' || selectedId == null) return;
    setSaveState('saving');
    const body = {
      title: draft.title,
      body: draft.body,
      entity_type: draft.entity_type,
      entity_id: draft.entity_id || null,
      tags: draft.tags,
      pinned: !!draft.pinned,
      follow_up: draft.follow_up || null,
      done: !!draft.done,
    };
    try {
      const res = await authFetch('/api/notes/' + selectedId, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setSaveState('idle');
        return;
      }
      const note = await res.json();
      lastSavedRef.current = snapshot(draft);
      setDraft((d) =>
        d ? { ...d, updated_at: note.updated_at, author: note.author, created_at: note.created_at } : d
      );
      setSaveState('saved');
      setItems((prev) => prev.map((it) => (it.id === note.id ? note : it)));
      loadSummary();
    } catch (e) {
      setSaveState('idle');
    }
  }, [draft, selectedId, authFetch, loadSummary]);

  const saveNew = useCallback(async () => {
    if (!draft || selectedId !== 'new') return;
    setSaveState('saving');
    const body = {
      title: draft.title,
      body: draft.body,
      entity_type: draft.entity_type,
      entity_id: draft.entity_id || null,
      tags: draft.tags,
      pinned: !!draft.pinned,
      follow_up: draft.follow_up || null,
      done: !!draft.done,
    };
    try {
      const res = await authFetch('/api/notes', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setSaveState('idle');
        return;
      }
      const note = await res.json();
      const nd = {
        ...note,
        entity_id: note.entity_id || '',
        follow_up: note.follow_up || '',
      };
      setSelectedId(note.id);
      setDraft(nd);
      lastSavedRef.current = snapshot(nd);
      setSaveState('saved');
      setItems((prev) => [note, ...prev]);
      setTotal((t) => t + 1);
      loadSummary();
    } catch (e) {
      setSaveState('idle');
    }
  }, [draft, selectedId, authFetch, loadSummary]);

  useEffect(() => {
    if (selectedId === 'new' || selectedId == null || !draft || !editable) return;
    const snap = snapshot(draft);
    if (snap === lastSavedRef.current) return;
    clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      savePatch();
    }, 800);
    return () => clearTimeout(autosaveTimer.current);
  }, [draft, selectedId, editable]);

  useEffect(() => {
    function onKey(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (selectedId === 'new') saveNew();
        else if (selectedId != null) savePatch();
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        newNote();
      } else if (e.key === 'Escape') {
        if (typeof window !== 'undefined' && window.innerWidth < 1024) {
          setSelectedId(null);
          setDraft(null);
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, saveNew, savePatch, newNote]);

  useEffect(() => {
    return () => {
      if (recogRef.current) {
        try {
          recogRef.current.stop();
        } catch (e) {
          /* ignore */
        }
      }
    };
  }, []);

  async function submitLogin(e) {
    e.preventDefault();
    setLoginBusy(true);
    setLoginErr('');
    try {
      const res = await fetch(API + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUser, password: loginPass }),
      });
      if (!res.ok) {
        setLoginErr('Invalid credentials');
        return;
      }
      const data = await res.json();
      setToken(data.token);
      setLoginPass('');
    } catch (e) {
      setLoginErr('Network error');
    } finally {
      setLoginBusy(false);
    }
  }

  async function doDelete() {
    if (selectedId == null || selectedId === 'new') return;
    try {
      const res = await authFetch('/api/notes/' + selectedId, { method: 'DELETE' });
      if (res.ok) {
        setItems((prev) => prev.filter((it) => it.id !== selectedId));
        setTotal((t) => Math.max(0, t - 1));
        setSelectedId(null);
        setDraft(null);
        setConfirmDelete(false);
        loadSummary();
      }
    } catch (e) {
      /* ignore */
    }
  }

  async function exportCsv() {
    try {
      const p = new URLSearchParams(listQuery);
      p.delete('limit');
      const res = await authFetch('/api/notes/export.csv?' + p.toString());
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'notes.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      /* ignore */
    }
  }

  function addTag(raw) {
    const t = raw.trim().toLowerCase();
    if (!t) return;
    if (!/^[A-Za-z0-9 _-]+$/.test(t)) return;
    if (t.length > 30) return;
    setDraft((d) => {
      if (!d) return d;
      if (d.tags.includes(t)) return d;
      if (d.tags.length >= 10) return d;
      return { ...d, tags: [...d.tags, t] };
    });
    setTagInput('');
  }

  function onTagKey(e) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag(tagInput);
    } else if (e.key === 'Backspace' && !tagInput) {
      setDraft((d) => (d && d.tags.length ? { ...d, tags: d.tags.slice(0, -1) } : d));
    }
  }

  function toggleDictate() {
    if (!SR) return;
    if (listening) {
      try {
        recogRef.current && recogRef.current.stop();
      } catch (e) {
        /* ignore */
      }
      return;
    }
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    rec.onresult = (ev) => {
      let finalText = '';
      let interimText = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interimText += r[0].transcript;
      }
      if (finalText) {
        setDraft((d) =>
          d ? { ...d, body: (d.body ? d.body + ' ' : '') + finalText.trim() } : d
        );
      }
      setInterim(interimText);
    };
    rec.onerror = () => {
      setListening(false);
      setInterim('');
    };
    rec.onend = () => {
      setListening(false);
      setInterim('');
    };
    try {
      rec.start();
      recogRef.current = rec;
      setListening(true);
    } catch (e) {
      setListening(false);
    }
  }

  if (!token) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-4">
        <form
          onSubmit={submitLogin}
          className="w-full max-w-sm bg-neutral-900 border border-neutral-800 rounded-2xl p-6 space-y-4"
        >
          <div className="flex items-center gap-2">
            <FileText className="w-6 h-6 text-amber-500" />
            <h1 className="text-lg font-semibold">Dispatch Desk — Team Notes</h1>
          </div>
          <div>
            <label className="block text-sm text-neutral-400 mb-1">Username</label>
            <input
              value={loginUser}
              onChange={(e) => setLoginUser(e.target.value)}
              autoFocus
              className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 outline-none focus:border-amber-500"
            />
          </div>
          <div>
            <label className="block text-sm text-neutral-400 mb-1">Password</label>
            <input
              type="password"
              value={loginPass}
              onChange={(e) => setLoginPass(e.target.value)}
              className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 outline-none focus:border-amber-500"
            />
          </div>
          {loginErr && <div className="text-red-400 text-sm">{loginErr}</div>}
          <button
            type="submit"
            disabled={loginBusy}
            className="w-full bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold rounded-lg py-2 disabled:opacity-50"
          >
            {loginBusy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    );
  }

  const quickFilters = [
    { key: 'all', label: 'All', icon: <FileText className="w-4 h-4" />, count: summary?.total ?? '—' },
    { key: 'pinned', label: 'Pinned', icon: <Pin className="w-4 h-4" />, count: summary?.pinned ?? '—' },
    { key: 'today', label: 'Due today', icon: <Clock className="w-4 h-4" />, count: summary?.due_today ?? '—' },
    { key: 'overdue', label: 'Overdue', icon: <AlertTriangle className="w-4 h-4" />, count: summary?.overdue ?? '—' },
    { key: 'upcoming', label: 'Upcoming', icon: <Clock className="w-4 h-4" />, count: summary?.upcoming ?? '—' },
    { key: 'mine', label: 'Mine', icon: <User className="w-4 h-4" />, count: mineCount ?? '—' },
  ];

  const today = todayISO();
  const draftOverdue = draft?.follow_up && draft.follow_up < today && !draft.done;
  const draftToday = draft?.follow_up && draft.follow_up === today && !draft.done;

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col">
      <header className="flex items-center justify-between px-3 py-2 border-b border-neutral-800 shrink-0">
        <div className="flex items-center gap-2">
          <button
            className="lg:hidden p-1 text-neutral-400"
            onClick={() => setSidebarOpen(true)}
            aria-label="Filters"
          >
            <Filter className="w-5 h-5" />
          </button>
          <FileText className="w-5 h-5 text-amber-500" />
          <span className="font-semibold">Team Notes</span>
        </div>
        <div className="text-xs text-neutral-400 truncate max-w-[40vw]">
          {me ? `${me.username} · ${me.role}` : ''}
        </div>
      </header>

      <div className="flex flex-1 min-h-0 relative">
        {sidebarOpen && (
          <div
            className="lg:hidden fixed inset-0 z-30 bg-black/60"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        <aside
          className={`${
            sidebarOpen ? 'translate-x-0' : '-translate-x-full'
          } lg:translate-x-0 fixed lg:static z-40 lg:z-auto top-0 left-0 h-full lg:h-auto w-72 lg:w-64 shrink-0 bg-neutral-950 border-r border-neutral-800 transition-transform overflow-y-auto`}
        >
          <div className="p-3 space-y-3">
            <button
              onClick={() => {
                newNote();
                setSidebarOpen(false);
              }}
              className="w-full flex items-center justify-center gap-2 bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold rounded-lg py-2"
            >
              <Plus className="w-4 h-4" /> New note
            </button>

            <div className="relative">
              <Search className="w-4 h-4 absolute left-2 top-2.5 text-neutral-500" />
              <input
                value={qInput}
                onChange={(e) => setQInput(e.target.value)}
                placeholder="Search…"
                className="w-full bg-neutral-900 border border-neutral-800 rounded-lg pl-8 pr-2 py-2 text-sm outline-none focus:border-amber-500"
              />
            </div>

            <div className="space-y-0.5">
              {quickFilters.map((f) => (
                <button
                  key={f.key}
                  onClick={() => {
                    setQuick(f.key);
                    setSidebarOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-sm ${
                    quick === f.key
                      ? 'bg-amber-500/15 text-amber-400'
                      : 'hover:bg-neutral-900 text-neutral-300'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {f.icon}
                    {f.label}
                  </span>
                  <span className="text-xs text-neutral-500">{f.count}</span>
                </button>
              ))}
            </div>

            <div>
              <label className="block text-xs uppercase text-neutral-500 mb-1">Entity type</label>
              <select
                value={entityType}
                onChange={(e) => setEntityType(e.target.value)}
                className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500"
              >
                <option value="">All</option>
                {ENTITY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              {entityId && (
                <div className="mt-1 text-xs text-neutral-400 flex items-center justify-between">
                  <span className="truncate">ID: {entityId}</span>
                  <button onClick={() => setEntityId('')} className="p-0.5">
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>

            {summary?.tags?.length > 0 && (
              <div>
                <label className="block text-xs uppercase text-neutral-500 mb-1">Tags</label>
                <div className="flex flex-wrap gap-1">
                  {summary.tags.map(({ tag: t, count }) => (
                    <button
                      key={t}
                      onClick={() => setTag(tag === t ? '' : t)}
                      className={`px-2 py-0.5 rounded-full text-xs ${
                        tag === t
                          ? 'bg-amber-500 text-neutral-950'
                          : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
                      }`}
                    >
                      {t} <span className="opacity-60">{count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <button
              onClick={exportCsv}
              className="w-full flex items-center justify-center gap-2 border border-neutral-800 hover:border-amber-500 rounded-lg py-2 text-sm"
            >
              <Download className="w-4 h-4" /> Export CSV
            </button>
          </div>
        </aside>

        <div
          className={`w-full lg:w-80 xl:w-96 shrink-0 border-r border-neutral-800 flex-col min-h-0 ${
            selectedId != null ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="px-3 py-2 border-b border-neutral-800 flex items-center justify-between text-sm text-neutral-400 shrink-0">
            <span>
              {total} note{total === 1 ? '' : 's'}
            </span>
            {loading && <Loader2 className="w-4 h-4 animate-spin text-amber-500" />}
          </div>
          <div className="flex-1 overflow-y-auto">
            {items.map((n) => (
              <NoteRow
                key={n.id}
                note={n}
                active={selectedId === n.id}
                onClick={selectNote}
              />
            ))}
            {items.length === 0 && !loading && (
              <div className="p-6 text-neutral-500 text-sm">No notes yet.</div>
            )}
            {items.length < total && (
              <button
                onClick={loadMore}
                disabled={loadingMore}
                className="w-full py-3 text-amber-500 text-sm hover:bg-neutral-900 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />} Load more
              </button>
            )}
          </div>
        </div>

        <div
          className={`flex-1 flex-col min-w-0 min-h-0 ${
            selectedId == null ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {!draft && (
            <div className="flex-1 flex items-center justify-center text-neutral-500 text-sm px-6 text-center">
              Select a note or create a new one.
            </div>
          )}

          {draft && (
            <div className="flex flex-col h-full min-h-0">
              <div className="flex items-center justify-between px-3 py-2 border-b border-neutral-800 gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    className="lg:hidden p-1 text-neutral-400"
                    onClick={() => {
                      setSelectedId(null);
                      setDraft(null);
                    }}
                  >
                    <X className="w-5 h-5" />
                  </button>
                  <span className="text-sm text-neutral-400 truncate">
                    {selectedId === 'new' ? 'New note' : `By ${draft.author || '—'}`}
                  </span>
                  {selectedId !== 'new' && (
                    <span className="text-xs text-amber-500">{saveStateLabel(saveState)}</span>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {SR && editable && (
                    <button
                      onClick={toggleDictate}
                      title="Dictate"
                      className={`p-1.5 rounded-lg ${
                        listening ? 'text-red-400 bg-red-500/10' : 'text-neutral-400 hover:text-amber-400'
                      }`}
                    >
                      <Mic className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    onClick={() => setMono((m) => !m)}
                    title="Monospace"
                    className={`p-1.5 rounded-lg ${
                      mono ? 'text-amber-400 bg-amber-500/10' : 'text-neutral-400 hover:text-amber-400'
                    }`}
                  >
                    <Type className="w-4 h-4" />
                  </button>
                  {selectedId !== 'new' && editable && (
                    <>
                      {confirmDelete ? (
                        <span className="flex items-center gap-1">
                          <button
                            onClick={doDelete}
                            className="text-red-400 text-xs px-2 py-1 rounded border border-red-500/40"
                          >
                            Confirm
                          </button>
                          <button
                            onClick={() => setConfirmDelete(false)}
                            className="text-neutral-400 text-xs px-2 py-1"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          onClick={() => setConfirmDelete(true)}
                          className="p-1.5 text-neutral-400 hover:text-red-400"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </>
                  )}
                  {selectedId === 'new' ? (
                    <button
                      onClick={saveNew}
                      className="bg-amber-500 hover:bg-amber-400 text-neutral-950 text-sm font-semibold px-3 py-1 rounded-lg"
                    >
                      Save
                    </button>
                  ) : (
                    editable && (
                      <button
                        onClick={savePatch}
                        className="bg-amber-500 hover:bg-amber-400 text-neutral-950 text-sm font-semibold px-3 py-1 rounded-lg"
                      >
                        Save
                      </button>
                    )
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                {!editable && (
                  <div className="text-xs text-amber-500 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                    Only the author or an admin can edit
                  </div>
                )}

                <input
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  placeholder="Title"
                  maxLength={200}
                  disabled={!editable}
                  className="w-full bg-transparent text-lg font-semibold outline-none placeholder-neutral-600 border-b border-neutral-800 pb-2 disabled:opacity-70"
                />

                <div className="flex flex-wrap gap-2">
                  <select
                    value={draft.entity_type}
                    onChange={(e) => setDraft({ ...draft, entity_type: e.target.value })}
                    disabled={!editable}
                    className="bg-neutral-900 border border-neutral-800 rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500 disabled:opacity-70"
                  >
                    {ENTITY_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <input
                    value={draft.entity_id}
                    onChange={(e) => setDraft({ ...draft, entity_id: e.target.value })}
                    placeholder="Entity ID (e.g. LD-8841)"
                    maxLength={64}
                    disabled={!editable}
                    className="bg-neutral-900 border border-neutral-800 rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500 disabled:opacity-70 flex-1 min-w-[10rem]"
                  />
                  <input
                    type="date"
                    value={draft.follow_up}
                    onChange={(e) => setDraft({ ...draft, follow_up: e.target.value })}
                    disabled={!editable}
                    className={`bg-neutral-900 border rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500 disabled:opacity-70 ${
                      draftOverdue
                        ? 'border-red-500/50 text-red-400'
                        : draftToday
                        ? 'border-amber-500/50 text-amber-400'
                        : 'border-neutral-800'
                    }`}
                  />
                </div>

                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!draft.pinned}
                      onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })}
                      disabled={!editable}
                      className="accent-amber-500"
                    />
                    <Pin className="w-4 h-4" /> Pin
                  </label>
                  <label className="flex items-center gap-1.5 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!draft.done}
                      onChange={(e) => setDraft({ ...draft, done: e.target.checked })}
                      disabled={!editable}
                      className="accent-amber-500"
                    />
                    Done
                  </label>
                </div>

                <textarea
                  value={draft.body}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  readOnly={!editable}
                  placeholder="Write your note…"
                  className={`w-full min-h-[300px] bg-neutral-900 border border-neutral-800 rounded-lg p-3 outline-none focus:border-amber-500 resize-y ${
                    mono ? 'font-mono text-sm' : ''
                  }`}
                />
                {interim && (
                  <div className="text-neutral-500 italic text-sm -mt-2 px-1">{interim}</div>
                )}

                <div>
                  <div className="flex flex-wrap gap-1 mb-1">
                    {draft.tags.map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-neutral-800 text-neutral-200"
                      >
                        {t}
                        {editable && (
                          <button
                            onClick={() =>
                              setDraft({ ...draft, tags: draft.tags.filter((x) => x !== t) })
                            }
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  {editable && (
                    <input
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={onTagKey}
                      placeholder="Add tag and press Enter"
                      className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-2 py-1.5 text-sm outline-none focus:border-amber-500"
                    />
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

