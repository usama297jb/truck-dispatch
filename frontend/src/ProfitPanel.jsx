import { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { getToken } from './session.js';

const API = import.meta.env.VITE_API_URL ?? '';

function fmtMoney(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return `$${Number(n).toFixed(2)}`;
}

function fmtPct(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return `${Number(n).toFixed(1)}%`;
}

function decodeJwt(token) {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64));
  } catch {
    return null;
  }
}

async function apiFetch(path, opts = {}) {
  const token = getToken();
  if (!token) {
    const err = new Error('Please sign in');
    err.code = 'no-token';
    throw err;
  }
  const res = await fetch(`${API}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(opts.headers || {}),
    },
  });
  if (res.status === 401) {
    const err = new Error('Unauthorized');
    err.code = 'unauthorized';
    throw err;
  }
  if (!res.ok) {
    let detail = `Error ${res.status}`;
    try {
      const j = await res.json();
      detail = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail ?? j);
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return res.json();
}

function FlagPill({ flag, children }) {
  const styles = {
    green: 'bg-green-500/15 text-green-400 border-green-500/30',
    amber: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    red: 'bg-red-500/15 text-red-400 border-red-500/30',
  };
  const cls = styles[flag] || styles.red;
  return (
    <span className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${cls}`}>
      {children}
    </span>
  );
}

function BreakdownLines({ bd }) {
  if (!bd) return null;
  const rows = [
    ['Profile', bd.profile_name ?? '—'],
    ['Miles', `${bd.miles} (+${bd.deadhead} deadhead)`],
    ['Total miles', bd.total_miles],
    ['Days', bd.days],
    ['Rate', fmtMoney(bd.rate)],
    ['Fuel', fmtMoney(bd.fuel)],
    ['Variable', fmtMoney(bd.variable)],
    ['Driver pay', fmtMoney(bd.driver_pay)],
    ['Fixed', fmtMoney(bd.fixed)],
    ['Dispatch fee', fmtMoney(bd.dispatch_fee)],
    ['Total cost', fmtMoney(bd.total_cost)],
    ['Net', fmtMoney(bd.net)],
    ['Margin', fmtPct(bd.margin_pct)],
    ['RPM', `$${Number(bd.rpm).toFixed(2)}`],
    ['True RPM', `$${Number(bd.true_rpm).toFixed(2)}`],
    ['Cost / mi', `$${Number(bd.cost_per_mile).toFixed(2)}`],
    ['Net / day', fmtMoney(bd.net_per_day)],
  ];
  return (
    <div className="space-y-2">
      {rows.map(([k, v]) => (
        <div
          key={k}
          className="flex items-center justify-between border-b border-neutral-800 pb-1 text-sm"
        >
          <span className="text-neutral-400">{k}</span>
          <span className="font-medium text-neutral-100">{v}</span>
        </div>
      ))}
    </div>
  );
}

const EMPTY_FORM = {
  name: '',
  fixed_cost_per_day: '180',
  variable_cost_per_mile: '0.35',
  fuel_price_per_gallon: '3.80',
  mpg: '6.5',
  driver_pay_type: 'per_mile',
  driver_pay_value: '0.60',
  dispatch_fee_percent: '5',
  is_default: false,
};

export default function ProfitPanel() {
  const [authError, setAuthError] = useState(false);

  const [profiles, setProfiles] = useState([]);
  const [profileId, setProfileId] = useState(null);
  const [sort, setSort] = useState('net_per_day');
  const [isAdmin, setIsAdmin] = useState(false);

  const [loads, setLoads] = useState([]);
  const [loadsLoading, setLoadsLoading] = useState(false);
  const [selected, setSelected] = useState(null);

  const [calcRate, setCalcRate] = useState('');
  const [calcMiles, setCalcMiles] = useState('');
  const [calcDeadhead, setCalcDeadhead] = useState('0');
  const [calcDays, setCalcDays] = useState('1');
  const [calcTarget, setCalcTarget] = useState('15');
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState('');
  const [calcBreakdown, setCalcBreakdown] = useState(null);

  const [showProfileForm, setShowProfileForm] = useState(false);
  const [editingProfile, setEditingProfile] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [profileError, setProfileError] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState(null);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthError(true);
      return;
    }
    const claims = decodeJwt(token);
    if (claims) {
      setIsAdmin(claims.role === 'admin' || claims.is_admin === true);
    }
    setAuthError(false);
  }, []);

  const handleAuth = (e) => {
    if (e && (e.code === 'no-token' || e.code === 'unauthorized')) {
      setAuthError(true);
    }
  };

  const loadProfiles = useCallback(async () => {
    try {
      const data = await apiFetch('/api/profitability/profiles');
      setProfiles(data);
      setProfileId((prev) => {
        if (prev != null) return prev;
        if (!data.length) return null;
        const def = data.find((p) => p.is_default) || data[0];
        return def.id;
      });
    } catch (e) {
      handleAuth(e);
    }
  }, []);

  const loadLoads = useCallback(async () => {
    if (profileId == null) return;
    setLoadsLoading(true);
    try {
      const data = await apiFetch(
        `/api/profitability/loads?status=available&profile_id=${profileId}&sort=${sort}`,
      );
      setLoads(data);
    } catch (e) {
      handleAuth(e);
      setLoads([]);
    } finally {
      setLoadsLoading(false);
    }
  }, [profileId, sort]);

  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    loadLoads();
  }, [loadLoads]);

  // Debounced quote
  useEffect(() => {
    if (profileId == null) {
      setQuote(null);
      return;
    }
    const miles = parseFloat(calcMiles);
    if (!miles || miles <= 0) {
      setQuote(null);
      setQuoteError('');
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          miles: String(miles),
          deadhead: calcDeadhead || '0',
          days: calcDays || '1',
          target_margin: calcTarget || '15',
          profile_id: String(profileId),
        });
        const q = await apiFetch(`/api/profitability/quote?${params.toString()}`);
        setQuote(q);
        setQuoteError('');
      } catch (e) {
        handleAuth(e);
        setQuote(null);
        setQuoteError(e.message || 'Unable to compute minimum rate');
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [calcMiles, calcDeadhead, calcDays, calcTarget, profileId]);

  // Debounced breakdown when rate given
  useEffect(() => {
    const rate = parseFloat(calcRate);
    const miles = parseFloat(calcMiles);
    if (profileId == null || !rate || !miles || miles <= 0) {
      setCalcBreakdown(null);
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const bd = await apiFetch('/api/profitability/calculate', {
          method: 'POST',
          body: JSON.stringify({
            rate,
            miles,
            deadhead: parseFloat(calcDeadhead) || 0,
            days: parseInt(calcDays, 10) || 1,
            profile_id: profileId,
          }),
        });
        setCalcBreakdown(bd);
      } catch (e) {
        handleAuth(e);
        setCalcBreakdown(null);
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [calcRate, calcMiles, calcDeadhead, calcDays, profileId]);

  const startAdd = () => {
    setEditingProfile(null);
    setForm(EMPTY_FORM);
    setProfileError('');
    setShowProfileForm(true);
  };

  const startEdit = (p) => {
    setEditingProfile(p);
    setForm({
      name: p.name,
      fixed_cost_per_day: String(p.fixed_cost_per_day),
      variable_cost_per_mile: String(p.variable_cost_per_mile),
      fuel_price_per_gallon: String(p.fuel_price_per_gallon),
      mpg: String(p.mpg),
      driver_pay_type: p.driver_pay_type,
      driver_pay_value: String(p.driver_pay_value),
      dispatch_fee_percent: String(p.dispatch_fee_percent),
      is_default: !!p.is_default,
    });
    setProfileError('');
    setShowProfileForm(true);
  };

  const submitProfile = async (e) => {
    e.preventDefault();
    setProfileError('');
    const body = {
      name: form.name.trim(),
      fixed_cost_per_day: parseFloat(form.fixed_cost_per_day),
      variable_cost_per_mile: parseFloat(form.variable_cost_per_mile),
      fuel_price_per_gallon: parseFloat(form.fuel_price_per_gallon),
      mpg: parseFloat(form.mpg),
      driver_pay_type: form.driver_pay_type,
      driver_pay_value: parseFloat(form.driver_pay_value),
      dispatch_fee_percent: parseFloat(form.dispatch_fee_percent),
      is_default: !!form.is_default,
    };
    try {
      if (editingProfile) {
        await apiFetch(`/api/profitability/profiles/${editingProfile.id}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
      } else {
        await apiFetch('/api/profitability/profiles', {
          method: 'POST',
          body: JSON.stringify(body),
        });
      }
      setShowProfileForm(false);
      setEditingProfile(null);
      await loadProfiles();
    } catch (err) {
      handleAuth(err);
      setProfileError(err.message || 'Failed to save profile');
    }
  };

  const setDefaultProfile = async (p) => {
    try {
      await apiFetch(`/api/profitability/profiles/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_default: true }),
      });
      await loadProfiles();
    } catch (err) {
      handleAuth(err);
      setProfileError(err.message || 'Failed to set default');
    }
  };

  const doDeleteProfile = async (p) => {
    try {
      await apiFetch(`/api/profitability/profiles/${p.id}`, { method: 'DELETE' });
      setDeleteConfirm(null);
      await loadProfiles();
    } catch (err) {
      handleAuth(err);
      setProfileError(err.message || 'Failed to delete');
    }
  };

  if (authError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-950 p-6 text-neutral-100">
        <div className="w-full max-w-sm rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <h2 className="mb-4 text-lg font-semibold">Please sign in on the Panels tab</h2>
          <button
            type="button"
            onClick={() => {
              window.location.hash = '#panels';
            }}
            className="rounded-lg bg-amber-500 px-4 py-2 font-semibold text-neutral-950 hover:bg-amber-400"
          >
            Go to Panels
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-950 p-4 text-neutral-100 md:p-6">
      <div className="mx-auto max-w-7xl space-y-6">
        {/* Top bar */}
        <div className="flex flex-col gap-3 rounded-xl border border-neutral-800 bg-neutral-900 p-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-lg font-semibold">Load Profitability</h1>
            <p className="text-xs text-neutral-400">True RPM and net-per-day analysis</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm">
              <span className="text-neutral-400">Profile</span>
              <select
                value={profileId ?? ''}
                onChange={(e) => setProfileId(Number(e.target.value))}
                className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.is_default ? ' (default)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-neutral-400">Sort</span>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value)}
                className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
              >
                <option value="net_per_day">Net / day</option>
                <option value="margin_pct">Margin %</option>
                <option value="true_rpm">True RPM</option>
              </select>
            </label>
            <button
              type="button"
              onClick={loadLoads}
              className="flex items-center gap-1 rounded-lg border border-neutral-800 px-3 py-1.5 text-sm text-neutral-300 hover:bg-neutral-800"
            >
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
        </div>

        {/* Load board */}
        <div className="rounded-xl border border-neutral-800 bg-neutral-900">
          <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
            <h2 className="text-sm font-semibold">Load board by profit</h2>
            {loadsLoading && <span className="text-xs text-neutral-500">Loading…</span>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="border-b border-neutral-800 text-left text-xs uppercase tracking-wide text-neutral-400">
                  <th className="px-3 py-2">Load</th>
                  <th className="px-3 py-2">Route</th>
                  <th className="px-3 py-2">Miles</th>
                  <th className="px-3 py-2">Rate</th>
                  <th className="px-3 py-2">RPM</th>
                  <th className="px-3 py-2">True RPM</th>
                  <th className="px-3 py-2">Total cost</th>
                  <th className="px-3 py-2">Net</th>
                  <th className="px-3 py-2">Margin %</th>
                  <th className="px-3 py-2">Net / day</th>
                </tr>
              </thead>
              <tbody>
                {loads.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-3 py-8 text-center text-neutral-500">
                      No loads available
                    </td>
                  </tr>
                )}
                {loads.map((row) => {
                  const bd = row.breakdown;
                  return (
                    <tr
                      key={row.id}
                      onClick={() => setSelected(row)}
                      className="cursor-pointer border-b border-neutral-800/70 hover:bg-neutral-800/40"
                    >
                      <td className="px-3 py-2 font-mono text-xs text-neutral-300">{row.id}</td>
                      <td className="px-3 py-2">
                        {row.origin} → {row.dest}
                      </td>
                      <td className="px-3 py-2">
                        {row.miles} <span className="text-neutral-500">(+{row.deadhead})</span>
                      </td>
                      <td className="px-3 py-2">{fmtMoney(row.rate)}</td>
                      <td className="px-3 py-2">${Number(bd.rpm).toFixed(2)}</td>
                      <td className="px-3 py-2">${Number(bd.true_rpm).toFixed(2)}</td>
                      <td className="px-3 py-2">{fmtMoney(bd.total_cost)}</td>
                      <td
                        className={`px-3 py-2 font-medium ${
                          bd.net >= 0 ? 'text-green-400' : 'text-red-400'
                        }`}
                      >
                        {fmtMoney(bd.net)}
                      </td>
                      <td className="px-3 py-2">
                        <FlagPill flag={bd.flag}>{fmtPct(bd.margin_pct)}</FlagPill>
                      </td>
                      <td className="px-3 py-2">{fmtMoney(bd.net_per_day)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Rate check + Profiles */}
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Rate check */}
          <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
            <h2 className="mb-3 text-sm font-semibold">Rate check</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Rate (optional)
                <input
                  type="number"
                  step="0.01"
                  value={calcRate}
                  onChange={(e) => setCalcRate(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                  placeholder="1000.00"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Miles
                <input
                  type="number"
                  step="1"
                  value={calcMiles}
                  onChange={(e) => setCalcMiles(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                  placeholder="500"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Deadhead
                <input
                  type="number"
                  step="1"
                  value={calcDeadhead}
                  onChange={(e) => setCalcDeadhead(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Days
                <input
                  type="number"
                  step="1"
                  value={calcDays}
                  onChange={(e) => setCalcDays(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-neutral-400">
                Target margin %
                <input
                  type="number"
                  step="0.1"
                  value={calcTarget}
                  onChange={(e) => setCalcTarget(e.target.value)}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                />
              </label>
            </div>

            <div className="mt-4 space-y-3">
              {quote && (
                <div className="rounded-lg border border-neutral-800 bg-neutral-950 p-3">
                  <div className="text-xs uppercase tracking-wide text-neutral-400">
                    Minimum rate to hit target
                  </div>
                  <div className="text-2xl font-semibold text-amber-400">
                    {fmtMoney(quote.min_rate)}
                    <span className="ml-2 text-sm font-normal text-neutral-400">
                      (${Number(quote.rpm_needed).toFixed(2)}/mi)
                    </span>
                  </div>
                </div>
              )}
              {quoteError && <div className="text-xs text-red-400">{quoteError}</div>}

              {calcBreakdown ? (
                <div className="rounded-lg border border-neutral-800 bg-neutral-950 p-3">
                  <div className="mb-2 flex items-center justify-between text-xs uppercase tracking-wide text-neutral-400">
                    <span>Breakdown</span>
                    <FlagPill flag={calcBreakdown.flag}>
                      {fmtPct(calcBreakdown.margin_pct)}
                    </FlagPill>
                  </div>
                  <BreakdownLines bd={calcBreakdown} />
                </div>
              ) : (
                <div className="text-xs text-neutral-500">
                  Enter a rate to see the profitability breakdown.
                </div>
              )}
            </div>
          </div>

          {/* Cost profiles */}
          <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Cost profiles</h2>
              <button
                type="button"
                onClick={startAdd}
                className="flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-amber-400"
              >
                <Plus size={14} /> Add profile
              </button>
            </div>

            {profileError && (
              <div className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {profileError}
              </div>
            )}

            <ul className="space-y-2">
              {profiles.map((p) => (
                <li
                  key={p.id}
                  className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">
                        {p.name}
                        {p.is_default ? (
                          <span className="ml-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-400">
                            default
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 text-xs text-neutral-400">
                        ${Number(p.fixed_cost_per_day).toFixed(2)}/day · $
                        {Number(p.variable_cost_per_mile).toFixed(2)}/mi · fuel $
                        {Number(p.fuel_price_per_gallon).toFixed(2)} / {Number(p.mpg).toFixed(1)} mpg ·{' '}
                        {p.driver_pay_type} ${Number(p.driver_pay_value).toFixed(2)} · dispatch{' '}
                        {Number(p.dispatch_fee_percent).toFixed(1)}%
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!p.is_default && (
                        <button
                          type="button"
                          onClick={() => setDefaultProfile(p)}
                          className="rounded border border-neutral-800 px-2 py-1 text-xs text-neutral-300 hover:bg-neutral-800"
                        >
                          Set default
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startEdit(p)}
                        className="rounded border border-neutral-800 px-2 py-1 text-xs text-neutral-300 hover:bg-neutral-800"
                      >
                        Edit
                      </button>
                      {!p.is_default && (
                        <button
                          type="button"
                          onClick={() => setDeleteConfirm(p)}
                          className="rounded border border-neutral-800 px-2 py-1 text-xs text-red-400 hover:bg-neutral-800"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                  {deleteConfirm && deleteConfirm.id === p.id && (
                    <div className="mt-2 flex items-center gap-2 text-xs">
                      <span className="text-neutral-400">Delete this profile?</span>
                      <button
                        type="button"
                        onClick={() => doDeleteProfile(p)}
                        className="rounded bg-red-500 px-2 py-1 font-semibold text-white hover:bg-red-400"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteConfirm(null)}
                        className="rounded border border-neutral-800 px-2 py-1 text-neutral-300 hover:bg-neutral-800"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </li>
              ))}
              {profiles.length === 0 && (
                <li className="text-xs text-neutral-500">No profiles</li>
              )}
            </ul>

            {showProfileForm && (
              <form
                onSubmit={submitProfile}
                className="mt-4 space-y-3 rounded-lg border border-neutral-800 bg-neutral-950 p-3"
              >
                <div className="flex items-center justify-between">
                  <div className="text-xs uppercase tracking-wide text-neutral-400">
                    {editingProfile ? 'Edit profile' : 'New profile'}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowProfileForm(false);
                      setEditingProfile(null);
                    }}
                    className="text-neutral-500 hover:text-neutral-300"
                  >
                    <X size={16} />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="col-span-2 flex flex-col gap-1 text-xs text-neutral-400">
                    Name
                    <input
                      required
                      maxLength={60}
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Fixed $/day
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={form.fixed_cost_per_day}
                      onChange={(e) => setForm({ ...form, fixed_cost_per_day: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Variable $/mi
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={form.variable_cost_per_mile}
                      onChange={(e) => setForm({ ...form, variable_cost_per_mile: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Fuel $/gal
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={form.fuel_price_per_gallon}
                      onChange={(e) => setForm({ ...form, fuel_price_per_gallon: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    MPG
                    <input
                      type="number"
                      step="0.1"
                      min="0.01"
                      required
                      value={form.mpg}
                      onChange={(e) => setForm({ ...form, mpg: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Driver pay type
                    <select
                      value={form.driver_pay_type}
                      onChange={(e) => setForm({ ...form, driver_pay_type: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    >
                      <option value="per_mile">Per mile</option>
                      <option value="percent">Percent</option>
                      <option value="flat">Flat</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Driver pay value
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={form.driver_pay_value}
                      onChange={(e) => setForm({ ...form, driver_pay_value: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-neutral-400">
                    Dispatch fee %
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      max="100"
                      required
                      value={form.dispatch_fee_percent}
                      onChange={(e) => setForm({ ...form, dispatch_fee_percent: e.target.value })}
                      className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="col-span-2 flex items-center gap-2 text-xs text-neutral-400">
                    <input
                      type="checkbox"
                      checked={!!form.is_default}
                      onChange={(e) => setForm({ ...form, is_default: e.target.checked })}
                      className="h-4 w-4 rounded border-neutral-700 bg-neutral-900 accent-amber-500"
                    />
                    Make this the default profile
                  </label>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowProfileForm(false);
                      setEditingProfile(null);
                    }}
                    className="rounded-lg border border-neutral-800 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-amber-400"
                  >
                    {editingProfile ? 'Save changes' : 'Create profile'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>

      {/* Breakdown drawer */}
      {selected && (
        <div className="fixed inset-0 z-40" onClick={() => setSelected(null)}>
          <div className="absolute inset-0 bg-black/60" />
          <div
            className="absolute right-0 top-0 h-full w-full max-w-md overflow-y-auto border-l border-neutral-800 bg-neutral-900 p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold">
                  {selected.id} · {selected.origin} → {selected.dest}
                </h3>
                <p className="mt-1 text-xs text-neutral-400">
                  {selected.broker} · {selected.commodity ?? '—'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="text-neutral-500 hover:text-neutral-300"
              >
                <X size={18} />
              </button>
            </div>
            <BreakdownLines bd={selected.breakdown} />
          </div>
        </div>
      )}
    </div>
  );
}
