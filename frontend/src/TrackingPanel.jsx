import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getToken } from './session.js';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Flag,
  Link2,
  MapPin,
  Navigation,
  Package,
  Search,
  ShieldAlert,
  StickyNote,
  Truck,
  X,
} from 'lucide-react';

const API = import.meta.env.VITE_API_URL ?? '';

const EVENT_TYPES = [
  { value: 'dispatched', label: 'Dispatched', Icon: Truck },
  { value: 'at_pickup', label: 'At pickup', Icon: MapPin },
  { value: 'loaded', label: 'Loaded', Icon: Package },
  { value: 'in_transit', label: 'In transit', Icon: Navigation },
  { value: 'at_delivery', label: 'At delivery', Icon: Flag },
  { value: 'delivered', label: 'Delivered', Icon: CheckCircle2 },
  { value: 'delay', label: 'Delay', Icon: AlertTriangle },
  { value: 'note', label: 'Note', Icon: StickyNote },
];

const LABELS = {
  dispatched: 'Dispatched',
  at_pickup: 'Arrived at pickup',
  loaded: 'Loaded',
  in_transit: 'In transit',
  at_delivery: 'Arrived at delivery',
  delivered: 'Delivered',
  delay: 'Delay reported',
  note: 'Update',
};

const EXPIRY_OPTIONS = [
  { label: '24 hours', value: 24 },
  { label: '3 days', value: 72 },
  { label: '7 days', value: 168 },
  { label: '30 days', value: 720 },
];

function parseUtc(value) {
  if (!value) return null;
  const iso = value.includes('T') ? value : value.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtDate(value) {
  const d = parseUtc(value);
  return d ? d.toLocaleString() : value || '';
}

function statusPill(status) {
  const styles = {
    active: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    expired: 'border-neutral-700 bg-neutral-800/40 text-neutral-400',
    revoked: 'border-red-500/30 bg-red-500/10 text-red-300',
  };
  return (
    <span
      className={`rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${
        styles[status] || styles.expired
      }`}
    >
      {status}
    </span>
  );
}

export default function TrackingPanel() {
  const [token] = useState(() => getToken());
  const [authError, setAuthError] = useState(false);
  const [loads, setLoads] = useState([]);
  const [links, setLinks] = useState([]);
  const [events, setEvents] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expiryHours, setExpiryHours] = useState(168);
  const [createdUrl, setCreatedUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(null);
  const [eventForm, setEventForm] = useState({
    event_type: 'dispatched',
    location_text: '',
    note: '',
    eta: '',
    is_public: true,
  });
  const urlRef = useRef(null);

  const request = useCallback(
    async (path, options = {}) => {
      const res = await fetch(`${API}${path}`, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(options.headers || {}),
        },
      });

      if (res.status === 401) {
        setAuthError(true);
        throw new Error('unauthorized');
      }

      if (!res.ok) {
        let detail = 'Request failed';
        try {
          const body = await res.json();
          detail = body.detail || detail;
        } catch {
          /* ignore */
        }
        throw new Error(typeof detail === 'string' ? detail : 'Request failed');
      }

      if (res.status === 204) return null;
      return res.json();
    },
    [token]
  );

  const loadLoads = useCallback(async () => {
    try {
      const data = await request('/api/tracking/loads');
      setLoads(Array.isArray(data) ? data : data?.loads || []);
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    }
  }, [request]);

  const refreshLinks = useCallback(async () => {
    if (!selectedId) return;
    try {
      const data = await request(
        `/api/tracking/links?load_id=${encodeURIComponent(selectedId)}`
      );
      setLinks(Array.isArray(data) ? data : []);
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    }
  }, [request, selectedId]);

  const refreshEvents = useCallback(async () => {
    if (!selectedId) return;
    try {
      const data = await request(
        `/api/tracking/events?load_id=${encodeURIComponent(selectedId)}`
      );
      setEvents(Array.isArray(data) ? data : []);
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    }
  }, [request, selectedId]);

  useEffect(() => {
    if (token) loadLoads();
  }, [token, loadLoads]);

  useEffect(() => {
    setCreatedUrl('');
    setConfirmRevoke(null);
    if (!selectedId) {
      setLinks([]);
      setEvents([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [linkData, eventData] = await Promise.all([
          request(`/api/tracking/links?load_id=${encodeURIComponent(selectedId)}`),
          request(`/api/tracking/events?load_id=${encodeURIComponent(selectedId)}`),
        ]);
        if (!cancelled) {
          setLinks(Array.isArray(linkData) ? linkData : []);
          setEvents(Array.isArray(eventData) ? eventData : []);
        }
      } catch (err) {
        if (!cancelled && err.message !== 'unauthorized') setError(err.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId, request]);

  const filteredLoads = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return loads;
    return loads.filter((load) => {
      const haystack = [
        load.id,
        load.origin,
        load.dest,
        load.truck_unit,
        load.status,
        load.latest_event_type,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [loads, search]);

  const selectedLoad = useMemo(
    () => loads.find((load) => load.id === selectedId) || null,
    [loads, selectedId]
  );

  const createLink = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError('');
    setCopied(false);
    try {
      const data = await request('/api/tracking/links', {
        method: 'POST',
        body: JSON.stringify({
          load_id: selectedId,
          expires_in_hours: Number(expiryHours),
        }),
      });
      setCreatedUrl(`${window.location.origin}${data.path}`);
      await refreshLinks();
      await loadLoads();
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const copyUrl = async () => {
    if (!createdUrl) return;
    try {
      await navigator.clipboard.writeText(createdUrl);
    } catch {
      const el = urlRef.current;
      if (el) {
        el.focus();
        el.select();
        try {
          document.execCommand('copy');
        } catch {
          /* ignore */
        }
      }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const revokeLink = async (id) => {
    setBusy(true);
    setError('');
    try {
      await request(`/api/tracking/links/${id}/revoke`, { method: 'POST' });
      setConfirmRevoke(null);
      await refreshLinks();
      await loadLoads();
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const postEvent = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError('');
    try {
      const body = {
        load_id: selectedId,
        event_type: eventForm.event_type,
        is_public: eventForm.is_public,
      };
      if (eventForm.location_text.trim()) body.location_text = eventForm.location_text.trim();
      if (eventForm.note.trim()) body.note = eventForm.note.trim();
      if (eventForm.eta) body.eta = eventForm.eta;

      await request('/api/tracking/events', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setEventForm((prev) => ({
        ...prev,
        location_text: '',
        note: '',
        eta: '',
      }));
      await refreshEvents();
      await loadLoads();
    } catch (err) {
      if (err.message !== 'unauthorized') setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!token || authError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-950 px-4 text-neutral-100">
        <div className="w-full max-w-sm rounded-xl border border-neutral-800 bg-neutral-900 p-6 text-center shadow-xl">
          <ShieldAlert className="mx-auto h-10 w-10 text-amber-400" />
          <h1 className="mt-3 text-lg font-semibold">Please sign in on the Panels tab</h1>
          <p className="mt-1 text-sm text-neutral-400">
            Tracking links require an internal dispatch session.
          </p>
          <button
            type="button"
            onClick={() => {
              window.location.hash = '#panels';
            }}
            className="mt-5 w-full rounded-lg bg-amber-500 px-4 py-2 font-medium text-neutral-950 transition hover:bg-amber-400"
          >
            Go to Panels
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      <div className="mx-auto max-w-7xl px-3 py-5 sm:px-6 sm:py-6">
        <header className="mb-5 flex items-center gap-3">
          <div className="rounded-xl bg-amber-500/10 p-2 text-amber-400">
            <Link2 className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight">Shipper tracking links</h1>
            <p className="text-sm text-neutral-400">
              Share live shipment status without giving the customer a login.
            </p>
          </div>
        </header>

        {error && (
          <div className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError('')}
              className="rounded p-0.5 text-red-300 hover:bg-red-500/20"
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
          <aside className="rounded-xl border border-neutral-800 bg-neutral-900 p-3 lg:sticky lg:top-4 lg:flex lg:h-[calc(100vh-2rem)] lg:flex-col">
            <div className="relative mb-3">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search loads, cities, trucks"
                className="w-full rounded-lg border border-neutral-800 bg-neutral-950 py-2 pl-9 pr-3 text-sm text-neutral-100 outline-none placeholder:text-neutral-600 focus:border-amber-500"
              />
            </div>

            <div className="max-h-[45vh] space-y-1 overflow-y-auto pr-1 lg:max-h-none lg:flex-1">
              {filteredLoads.map((load) => {
                const active = load.id === selectedId;
                return (
                  <button
                    key={load.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(load.id);
                      setError('');
                    }}
                    className={`w-full rounded-lg border p-3 text-left transition ${
                      active
                        ? 'border-amber-500/60 bg-amber-500/10'
                        : 'border-neutral-800 bg-neutral-950 hover:border-neutral-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{load.id}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                          load.status === 'delivered'
                            ? 'bg-emerald-500/10 text-emerald-300'
                            : 'bg-amber-500/10 text-amber-300'
                        }`}
                      >
                        {load.status}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-sm text-neutral-400">
                      {load.origin} → {load.dest}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-neutral-500">
                      {load.truck_unit && <span>{load.truck_unit}</span>}
                      {load.latest_event_type && (
                        <span>· {LABELS[load.latest_event_type] || load.latest_event_type}</span>
                      )}
                      {Number(load.active_link_count) > 0 && (
                        <span>· {load.active_link_count} active link(s)</span>
                      )}
                    </div>
                  </button>
                );
              })}
              {filteredLoads.length === 0 && (
                <p className="px-2 py-6 text-center text-sm text-neutral-500">No loads found.</p>
              )}
            </div>
          </aside>

          <main className="min-w-0 space-y-4">
            {!selectedLoad ? (
              <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center text-neutral-400">
                Select a load to create tracking links and post customer updates.
              </div>
            ) : (
              <>
                <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Link2 className="h-5 w-5 text-amber-400" />
                      <h2 className="font-medium">Share link</h2>
                    </div>
                    <div className="text-xs text-neutral-500">
                      {selectedLoad.id} · {selectedLoad.origin} → {selectedLoad.dest}
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <select
                      value={expiryHours}
                      onChange={(e) => setExpiryHours(Number(e.target.value))}
                      className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 outline-none focus:border-amber-500"
                    >
                      {EXPIRY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={createLink}
                      disabled={busy}
                      className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-neutral-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Create link
                    </button>
                  </div>

                  {createdUrl && (
                    <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                      <div className="mb-1 text-xs font-medium text-amber-300">
                        New link ready — share this URL
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          ref={urlRef}
                          readOnly
                          value={createdUrl}
                          onFocus={(e) => e.target.select()}
                          className="min-w-0 flex-1 rounded-lg border border-neutral-800 bg-neutral-950 px-2 py-1.5 text-xs text-neutral-200 outline-none"
                        />
                        <button
                          type="button"
                          onClick={copyUrl}
                          className="inline-flex items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-xs text-neutral-200 hover:border-amber-500/50 hover:text-amber-300"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          {copied ? 'Copied' : 'Copy'}
                        </button>
                        <a
                          href={createdUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-xs text-neutral-200 hover:border-amber-500/50 hover:text-amber-300"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Open
                        </a>
                      </div>
                    </div>
                  )}

                  <div className="mt-4 space-y-2">
                    {links.length === 0 && (
                      <p className="text-sm text-neutral-500">No links created for this load yet.</p>
                    )}
                    {links.map((link) => (
                      <div
                        key={link.id}
                        className="flex flex-col gap-2 rounded-lg border border-neutral-800 bg-neutral-950 p-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            {statusPill(link.status)}
                            <span className="truncate font-mono text-xs text-neutral-400">
                              …{String(link.token).slice(-10)}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-neutral-500">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" /> {link.view_count} view(s)
                            </span>
                            <span>Last viewed: {link.last_viewed_at || 'never'}</span>
                            <span>Expires: {link.expires_at}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {confirmRevoke === link.id ? (
                            <>
                              <button
                                type="button"
                                onClick={() => revokeLink(link.id)}
                                disabled={busy}
                                className="rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-xs font-medium text-red-200 hover:bg-red-500/20 disabled:opacity-60"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRevoke(null)}
                                className="rounded-lg border border-neutral-700 px-2.5 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevoke(link.id)}
                              disabled={link.status === 'revoked'}
                              className="rounded-lg border border-neutral-700 px-2.5 py-1.5 text-xs text-neutral-300 hover:border-red-500/40 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <Navigation className="h-5 w-5 text-amber-400" />
                    <h2 className="font-medium">Post update</h2>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {EVENT_TYPES.map(({ value, label, Icon }) => {
                      const active = eventForm.event_type === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          onClick={() =>
                            setEventForm((prev) => ({ ...prev, event_type: value }))
                          }
                          className={`flex flex-col items-center gap-1 rounded-lg border p-3 text-xs transition ${
                            active
                              ? 'border-amber-500/60 bg-amber-500/10 text-amber-300'
                              : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:border-neutral-700'
                          }`}
                        >
                          <Icon className="h-5 w-5" />
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <input
                      value={eventForm.location_text}
                      onChange={(e) =>
                        setEventForm((prev) => ({ ...prev, location_text: e.target.value }))
                      }
                      placeholder="Location (optional)"
                      maxLength={120}
                      className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none placeholder:text-neutral-600 focus:border-amber-500"
                    />
                    <input
                      type="datetime-local"
                      value={eventForm.eta}
                      onChange={(e) => setEventForm((prev) => ({ ...prev, eta: e.target.value }))}
                      className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm text-neutral-200 outline-none focus:border-amber-500"
                    />
                  </div>

                  <textarea
                    value={eventForm.note}
                    onChange={(e) => setEventForm((prev) => ({ ...prev, note: e.target.value }))}
                    placeholder="Note for the customer (optional)"
                    maxLength={500}
                    rows={2}
                    className="mt-2 w-full resize-none rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none placeholder:text-neutral-600 focus:border-amber-500"
                  />

                  <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-neutral-300">
                      <input
                        type="checkbox"
                        checked={eventForm.is_public}
                        onChange={(e) =>
                          setEventForm((prev) => ({ ...prev, is_public: e.target.checked }))
                        }
                        className="h-4 w-4 rounded border-neutral-700 bg-neutral-950 accent-amber-500"
                      />
                      Visible to customer
                    </label>
                    <button
                      type="button"
                      onClick={postEvent}
                      disabled={busy}
                      className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-neutral-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Post update
                    </button>
                  </div>
                </section>

                <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <Clock className="h-5 w-5 text-amber-400" />
                    <h2 className="font-medium">Timeline</h2>
                  </div>

                  {events.length === 0 ? (
                    <p className="text-sm text-neutral-500">No updates posted yet.</p>
                  ) : (
                    <div className="space-y-4">
                      {events.map((ev) => {
                        const isInternal = Number(ev.is_public) === 0;
                        return (
                          <div
                            key={ev.id}
                            className="relative border-l border-neutral-800 pl-4"
                          >
                            <span
                              className={`absolute -left-[5px] top-1.5 h-2 w-2 rounded-full ${
                                isInternal ? 'bg-neutral-500' : 'bg-amber-500'
                              }`}
                            />
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">
                                {LABELS[ev.event_type] || ev.event_type}
                              </span>
                              {isInternal && (
                                <span className="rounded border border-neutral-700 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-neutral-400">
                                  internal
                                </span>
                              )}
                              <span className="text-xs text-neutral-500">
                                {fmtDate(ev.created_at)}
                              </span>
                            </div>
                            {ev.location_text && (
                              <div className="mt-0.5 text-sm text-neutral-400">
                                {ev.location_text}
                              </div>
                            )}
                            {ev.eta && (
                              <div className="mt-0.5 text-xs text-neutral-500">ETA {ev.eta}</div>
                            )}
                            {ev.note && (
                              <div className="mt-1 text-sm text-neutral-300">{ev.note}</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

