import { useEffect, useState } from 'react';

const API = import.meta.env.VITE_API_URL ?? '';

const STEPS = [
  { label: 'Dispatched', pct: 10 },
  { label: 'At pickup', pct: 25 },
  { label: 'Loaded', pct: 40 },
  { label: 'In transit', pct: 60 },
  { label: 'At delivery', pct: 85 },
  { label: 'Delivered', pct: 100 },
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

function parseUtc(value) {
  if (!value) return null;
  const iso = value.includes('T') ? value : value.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function relativeTime(value) {
  const d = parseUtc(value);
  if (!d) return value || '';
  const seconds = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function formatEta(value) {
  const d = parseUtc(value);
  return d ? d.toLocaleString() : value || '';
}

function Shell({ children }) {
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:py-10">{children}</div>
    </div>
  );
}

export default function PublicTracking({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer;

    async function load() {
      try {
        const res = await fetch(
          `${API}/api/tracking/public/${encodeURIComponent(token)}`
        );
        if (cancelled) return;

        if (res.status === 404) {
          setError('404');
          setLoading(false);
          return;
        }
        if (res.status === 429) {
          setError('429');
          setLoading(false);
          return;
        }
        if (!res.ok) {
          setError('network');
          setLoading(false);
          return;
        }

        const body = await res.json();
        if (cancelled) return;
        setData(body);
        setError(null);
        setLastUpdated(Date.now());
        setLoading(false);
      } catch {
        if (!cancelled) {
          setError('network');
          setLoading(false);
        }
      }
    }

    load();
    timer = window.setInterval(load, 60000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [token]);

  if (loading) {
    return (
      <Shell>
        <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center text-neutral-400">
          Loading shipment…
        </div>
      </Shell>
    );
  }

  if (error === '404') {
    return (
      <Shell>
        <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <h1 className="text-lg font-semibold">Shipment tracking</h1>
          <p className="mt-3 text-neutral-300">
            This tracking link is not valid or has expired.
          </p>
        </div>
      </Shell>
    );
  }

  if (error === '429') {
    return (
      <Shell>
        <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <h1 className="text-lg font-semibold">Shipment tracking</h1>
          <p className="mt-3 text-neutral-300">Too many requests, please wait a minute.</p>
        </div>
      </Shell>
    );
  }

  if (error || !data) {
    return (
      <Shell>
        <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <h1 className="text-lg font-semibold">Shipment tracking</h1>
          <p className="mt-3 text-neutral-300">Unable to load tracking right now.</p>
        </div>
      </Shell>
    );
  }

  const { load, eta, progress, events, expires_at: expiresAt } = data;
  const latest = events.length ? events[events.length - 1] : null;
  const statusLabel = latest
    ? LABELS[latest.event_type] || latest.event_type
    : load.status === 'delivered'
      ? 'Delivered'
      : 'Booked';

  const secondsSinceUpdate = lastUpdated
    ? Math.max(0, Math.floor((now - lastUpdated) / 1000))
    : 0;

  return (
    <Shell>
      <header className="mb-5">
        <div className="text-xs font-medium uppercase tracking-widest text-amber-400">
          Shipment tracking
        </div>
        <h1 className="mt-1 text-2xl font-semibold">Load {load.ref}</h1>
        <p className="mt-1 text-neutral-400">
          {load.origin} <span className="text-neutral-600">→</span> {load.dest}
        </p>
      </header>

      <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-4 sm:p-5">
        <div className="text-xs uppercase tracking-wide text-neutral-500">Current status</div>
        <div className="mt-1 text-2xl font-semibold text-amber-300">{statusLabel}</div>

        <div className="mt-2 text-sm text-neutral-400">
          {eta ? (
            <>ETA: <span className="text-neutral-200">{formatEta(eta)}</span></>
          ) : (
            <>ETA: <span className="text-neutral-500">Not provided yet</span></>
          )}
        </div>

        <div className="mt-6">
          <div className="relative h-2 rounded-full bg-neutral-800">
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-amber-500 transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
            />
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {STEPS.map((step) => {
              const reached = progress >= step.pct;
              return (
                <div key={step.label} className="text-center">
                  <div
                    className={`mx-auto h-2 w-2 rounded-full ${
                      reached ? 'bg-amber-500' : 'bg-neutral-700'
                    }`}
                  />
                  <div
                    className={`mt-1 text-[10px] leading-tight sm:text-[11px] ${
                      reached ? 'text-amber-300' : 'text-neutral-500'
                    }`}
                  >
                    {step.label}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="mt-4 rounded-xl border border-neutral-800 bg-neutral-900 p-4 sm:p-5">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-400">
          Timeline
        </h2>

        {events.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-500">No public updates have been posted yet.</p>
        ) : (
          <div className="mt-4 space-y-5">
            {events.map((ev, index) => (
              <div key={`${ev.event_type}-${ev.created_at}-${index}`} className="relative pl-5">
                <span className="absolute left-0 top-1.5 h-2.5 w-2.5 rounded-full border border-neutral-950 bg-amber-500" />
                {index < events.length - 1 && (
                  <span className="absolute left-[4px] top-4 h-[calc(100%+4px)] w-px bg-neutral-800" />
                )}
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="font-medium text-neutral-100">
                    {ev.label || LABELS[ev.event_type] || ev.event_type}
                  </span>
                  <span className="text-xs text-neutral-500">
                    {relativeTime(ev.created_at)}
                  </span>
                </div>
                {ev.location_text && (
                  <div className="mt-0.5 text-sm text-neutral-400">{ev.location_text}</div>
                )}
                {ev.note && <div className="mt-1 text-sm text-neutral-300">{ev.note}</div>}
              </div>
            ))}
          </div>
        )}
      </section>

      <footer className="mt-5 flex flex-col gap-1 px-1 text-xs text-neutral-500 sm:flex-row sm:items-center sm:justify-between">
        <span>Link expires {formatEta(expiresAt)}</span>
        <span>Last updated {secondsSinceUpdate}s ago</span>
      </footer>
    </Shell>
  );
}
