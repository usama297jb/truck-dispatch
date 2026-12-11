import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Upload, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { getToken } from './session.js';

const API = import.meta.env.VITE_API_URL ?? '';

const JURISDICTIONS = [
  'AL', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'ID', 'IL', 'IN',
  'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT',
  'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA',
  'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
  'AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'ON', 'PE', 'QC', 'SK',
];

const DISCLAIMER = 'Working estimate. Verify miles and current tax rates before filing.';

function authHeaders() {
  const t = getToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
}

function quarterOptions() {
  const out = [];
  const now = new Date();
  let y = now.getFullYear();
  let q = Math.floor(now.getMonth() / 3) + 1;
  for (let i = 0; i < 8; i++) {
    out.push(`${y}-Q${q}`);
    q -= 1;
    if (q < 1) { q = 4; y -= 1; }
  }
  return out;
}

function fmt(n, digits = 2) {
  if (n === null || n === undefined) return '—';
  return Number(n).toFixed(digits);
}

function money(n) {
  if (n === null || n === undefined) return '—';
  return (n < 0 ? '-$' : '$') + Math.abs(Number(n)).toFixed(2);
}

export default function IftaPanel() {
  const quarters = useMemo(quarterOptions, []);
  const [signedOut, setSignedOut] = useState(() => !getToken());
  const [quarter, setQuarter] = useState(quarters[0]);
  const [truckFilter, setTruckFilter] = useState('');
  const [report, setReport] = useState(null);
  const [miles, setMiles] = useState([]);
  const [fuel, setFuel] = useState([]);
  const [ratesDraft, setRatesDraft] = useState({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState('miles');

  const call = useCallback(async (path, options = {}) => {
    const headers = { ...(options.headers || {}), ...authHeaders() };
    let body = options.body;
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch(`${API}${path}`, { ...options, headers, body });
    if (res.status === 401) {
      setSignedOut(true);
      throw new Error('Please sign in');
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        msg = j.detail ? String(j.detail) : JSON.stringify(j);
      } catch { /* ignore */ }
      throw new Error(msg);
    }
    return res;
  }, []);

  const loadAll = useCallback(async () => {
    if (!getToken()) { setSignedOut(true); return; }
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ quarter });
      if (truckFilter) params.append('truck_unit', truckFilter);
      const [rRep, rMil, rFuel, rRates] = await Promise.all([
        call(`/api/ifta/report?${params}`),
        call(`/api/ifta/miles?${params}`),
        call(`/api/ifta/fuel?${params}`),
        call(`/api/ifta/rates/${quarter}`),
      ]);
      setReport(await rRep.json());
      setMiles(await rMil.json());
      setFuel(await rFuel.json());
      const rr = await rRates.json();
      setRatesDraft(rr.rates || {});
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [quarter, truckFilter, call]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const importFromLoads = async () => {
    setBusy(true); setNotice(''); setError('');
    try {
      const body = { quarter };
      if (truckFilter) body.truck_unit = truckFilter;
      const res = await call('/api/ifta/miles/from-loads', { method: 'POST', body });
      const j = await res.json();
      setNotice(
        `Imported ${j.imported_loads} loads (${j.rows_created} rows). ` +
        `Skipped ${j.skipped_existing} existing, ${j.skipped_unknown_state} with unknown state.`
      );
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const downloadCsv = async () => {
    setError('');
    try {
      const params = new URLSearchParams({ quarter });
      if (truckFilter) params.append('truck_unit', truckFilter);
      const res = await call(`/api/ifta/report.csv?${params}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ifta-report-${quarter}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const patchMiles = async (id, patch) => {
    setError('');
    try {
      await call(`/api/ifta/miles/${id}`, { method: 'PATCH', body: patch });
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const deleteMiles = async (id) => {
    setError('');
    try {
      await call(`/api/ifta/miles/${id}`, { method: 'DELETE' });
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const addMiles = async (row) => {
    setError('');
    try {
      await call('/api/ifta/miles', {
        method: 'POST',
        body: { ...row, quarter },
      });
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const addFuel = async (row) => {
    setError('');
    try {
      await call('/api/ifta/fuel', { method: 'POST', body: row });
      await loadAll();
      return true;
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
      return false;
    }
  };

  const deleteFuel = async (id) => {
    setError('');
    try {
      await call(`/api/ifta/fuel/${id}`, { method: 'DELETE' });
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  const saveRates = async () => {
    setError(''); setNotice('');
    try {
      const clean = {};
      for (const [code, v] of Object.entries(ratesDraft)) {
        if (v === '' || v === null || v === undefined) continue;
        const n = Number(v);
        if (Number.isFinite(n)) clean[code] = n;
      }
      await call(`/api/ifta/rates/${quarter}`, { method: 'PUT', body: { rates: clean } });
      setNotice('Rates saved.');
      await loadAll();
    } catch (e) {
      if (e.message !== 'Please sign in') setError(e.message);
    }
  };

  if (signedOut) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-8 text-center max-w-md w-full">
          <h2 className="text-lg font-semibold mb-2">IFTA Panel</h2>
          <p className="text-neutral-400 mb-4">Please sign in on the Panels tab</p>
          <button
            onClick={() => { window.location.hash = '#panels'; }}
            className="bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold px-4 py-2 rounded-lg"
          >
            Go to Panels
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      <div className="max-w-6xl mx-auto p-6 space-y-4">
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex flex-wrap items-center gap-3">
          <select
            value={quarter}
            onChange={(e) => setQuarter(e.target.value)}
            className="bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm"
          >
            {quarters.map((q) => <option key={q} value={q}>{q}</option>)}
          </select>
          <input
            value={truckFilter}
            onChange={(e) => setTruckFilter(e.target.value.trim())}
            placeholder="Truck unit (all)"
            className="bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm w-40"
          />
          <div className="flex-1" />
          <button
            onClick={importFromLoads}
            disabled={busy}
            className="inline-flex items-center gap-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-neutral-950 font-semibold px-3 py-2 rounded-lg text-sm"
          >
            <Upload size={16} /> Import miles from delivered loads
          </button>
          <button
            onClick={downloadCsv}
            className="inline-flex items-center gap-2 border border-amber-500 text-amber-500 hover:bg-amber-500/10 px-3 py-2 rounded-lg text-sm"
          >
            <Download size={16} /> Download CSV
          </button>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 rounded-xl px-4 py-3 text-sm flex items-center gap-2">
            <AlertTriangle size={16} /> {error}
          </div>
        )}
        {notice && (
          <div className="bg-emerald-500/10 border border-emerald-500/40 text-emerald-300 rounded-xl px-4 py-3 text-sm">
            {notice}
          </div>
        )}

        {report && report.estimated_share > 0 && (
          <div className="bg-amber-500/15 border border-amber-500 text-amber-200 rounded-xl px-4 py-3 text-sm">
            {Math.round(report.estimated_share * 100)}% of miles are estimated from load
            origin/destination. Edit them with real state miles before filing.
          </div>
        )}

        {report && <ReportTable report={report} />}

        <div className="flex gap-2 pt-2">
          {[
            { key: 'miles', label: 'Miles' },
            { key: 'fuel', label: 'Fuel' },
            { key: 'rates', label: 'Tax rates' },
          ].map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={
                'px-3 py-2 rounded-lg text-sm font-medium ' +
                (tab === t.key
                  ? 'bg-amber-500 text-neutral-950'
                  : 'bg-neutral-900 border border-neutral-800 text-neutral-300 hover:bg-neutral-800')
              }
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'miles' && (
          <MilesTab
            miles={miles}
            onPatch={patchMiles}
            onDelete={deleteMiles}
            onAdd={addMiles}
            loading={loading}
          />
        )}
        {tab === 'fuel' && (
          <FuelTab
            fuel={fuel}
            call={call}
            onAdd={addFuel}
            onDelete={deleteFuel}
            onRefresh={loadAll}
            loading={loading}
          />
        )}
        {tab === 'rates' && (
          <RatesTab
            ratesDraft={ratesDraft}
            setRatesDraft={setRatesDraft}
            onSave={saveRates}
          />
        )}

        <div className="text-xs text-neutral-500 border-t border-neutral-800 pt-3">
          {DISCLAIMER}
        </div>
      </div>
    </div>
  );
}

function ReportTable({ report }) {
  const lines = report.lines || [];
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-neutral-950 text-neutral-400">
            <tr>
              <th className="text-left px-3 py-2">State</th>
              <th className="text-right px-3 py-2">Miles</th>
              <th className="text-right px-3 py-2">Taxable gal</th>
              <th className="text-right px-3 py-2">Paid gal</th>
              <th className="text-right px-3 py-2">Net gal</th>
              <th className="text-right px-3 py-2">Rate</th>
              <th className="text-right px-3 py-2">Tax / Credit</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.jurisdiction} className="border-t border-neutral-800">
                <td className="px-3 py-2 font-mono">{l.jurisdiction}</td>
                <td className="px-3 py-2 text-right">
                  {fmt(l.miles, 1)}
                  {l.estimated_miles > 0 && (
                    <span className="ml-1 text-amber-500" title="Contains estimated miles">
                      ≈
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 text-right">{fmt(l.taxable_gallons, 1)}</td>
                <td className="px-3 py-2 text-right">{fmt(l.paid_gallons, 1)}</td>
                <td className="px-3 py-2 text-right">{fmt(l.net_gallons, 1)}</td>
                <td className="px-3 py-2 text-right">{l.rate == null ? '—' : Number(l.rate).toFixed(3)}</td>
                <td
                  className={
                    'px-3 py-2 text-right font-mono ' +
                    (l.tax == null ? 'text-neutral-500' : l.tax < 0 ? 'text-emerald-400' : 'text-red-400')
                  }
                >
                  {money(l.tax)}
                </td>
              </tr>
            ))}
            {lines.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-neutral-500">
                  No miles or fuel recorded for this quarter yet.
                </td>
              </tr>
            )}
            <tr className="border-t-2 border-neutral-700 font-semibold bg-neutral-950">
              <td className="px-3 py-2">TOTAL</td>
              <td className="px-3 py-2 text-right">{fmt(report.fleet_miles, 1)}</td>
              <td colSpan={3} />
              <td />
              <td className="px-3 py-2 text-right font-mono">
                {money(report.total_tax)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {report.missing_rates && report.missing_rates.length > 0 && (
        <div className="px-4 py-3 bg-red-500/10 border-t border-red-500/40 text-red-300 text-sm flex items-center gap-2">
          <AlertTriangle size={16} />
          Missing tax rates for: {report.missing_rates.join(', ')}
        </div>
      )}
    </div>
  );
}

function MilesTab({ miles, onPatch, onDelete, onAdd, loading }) {
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 space-y-3">
      <div className="text-sm text-neutral-400">
        Jurisdiction mileage rows. Editing a row marks it as manual (no longer estimated).
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-neutral-400">
            <tr>
              <th className="text-left px-2 py-1">State</th>
              <th className="text-right px-2 py-1 w-28">Miles</th>
              <th className="text-left px-2 py-1">Note</th>
              <th className="text-center px-2 py-1 w-24">Truck</th>
              <th className="px-2 py-1 w-8" />
            </tr>
          </thead>
          <tbody>
            {miles.map((row) => (
              <MilesRow key={row.id} row={row} onPatch={onPatch} onDelete={onDelete} />
            ))}
            <AddMilesRow onAdd={onAdd} disabled={loading} />
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MilesRow({ row, onPatch, onDelete }) {
  const [jur, setJur] = useState(row.jurisdiction);
  const [milesVal, setMilesVal] = useState(String(row.miles));
  const [note, setNote] = useState(row.note || '');

  useEffect(() => {
    setJur(row.jurisdiction);
    setMilesVal(String(row.miles));
    setNote(row.note || '');
  }, [row.id, row.jurisdiction, row.miles, row.note]);

  const commit = (patch) => {
    if (Object.keys(patch).length) onPatch(row.id, patch);
  };

  const handleJur = (v) => {
    setJur(v);
    if (v !== row.jurisdiction) commit({ jurisdiction: v });
  };
  const handleMiles = () => {
    const n = Number(milesVal);
    if (Number.isFinite(n) && n >= 0 && n !== row.miles) commit({ miles: n });
    else if (!Number.isFinite(n)) setMilesVal(String(row.miles));
  };
  const handleNote = () => {
    if (note !== (row.note || '')) commit({ note });
  };

  return (
    <tr className="border-t border-neutral-800">
      <td className="px-2 py-1">
        <select
          value={jur}
          onChange={(e) => handleJur(e.target.value)}
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-20 font-mono"
        >
          {JURISDICTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </td>
      <td className="px-2 py-1 text-right">
        <input
          type="number" step="0.1" min="0"
          value={milesVal}
          onChange={(e) => setMilesVal(e.target.value)}
          onBlur={handleMiles}
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-24 text-right"
        />
      </td>
      <td className="px-2 py-1">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={handleNote}
          placeholder="Note"
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-full"
        />
      </td>
      <td className="px-2 py-1 text-center text-xs text-neutral-400 font-mono">
        {row.truck_unit}
        {row.estimated ? (
          <span className="ml-1 text-amber-500" title="Estimated">≈</span>
        ) : null}
      </td>
      <td className="px-2 py-1 text-center">
        <button
          onClick={() => onDelete(row.id)}
          className="text-neutral-500 hover:text-red-400 p-1"
          title="Delete row"
        >
          <Trash2 size={16} />
        </button>
      </td>
    </tr>
  );
}

function AddMilesRow({ onAdd, disabled }) {
  const [jur, setJur] = useState('GA');
  const [milesVal, setMilesVal] = useState('');
  const [note, setNote] = useState('');
  const [truck, setTruck] = useState('');

  const submit = () => {
    const n = Number(milesVal);
    if (!truck.trim() || !Number.isFinite(n) || n < 0) return;
    onAdd({ truck_unit: truck.trim(), jurisdiction: jur, miles: n, note: note || null });
    setMilesVal('');
    setNote('');
  };

  return (
    <tr className="border-t border-neutral-800 bg-neutral-950/40">
      <td className="px-2 py-1">
        <select
          value={jur}
          onChange={(e) => setJur(e.target.value)}
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-20 font-mono"
        >
          {JURISDICTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </td>
      <td className="px-2 py-1 text-right">
        <input
          type="number" step="0.1" min="0"
          value={milesVal}
          onChange={(e) => setMilesVal(e.target.value)}
          placeholder="miles"
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-24 text-right"
        />
      </td>
      <td className="px-2 py-1">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note"
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-full"
        />
      </td>
      <td className="px-2 py-1">
        <input
          value={truck}
          onChange={(e) => setTruck(e.target.value)}
          placeholder="Truck"
          className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm w-20 text-center"
        />
      </td>
      <td className="px-2 py-1 text-center">
        <button
          onClick={submit}
          disabled={disabled}
          className="text-amber-500 hover:text-amber-400 p-1 disabled:opacity-50"
          title="Add row"
        >
          <Plus size={16} />
        </button>
      </td>
    </tr>
  );
}

function FuelTab({ fuel, call, onAdd, onDelete, onRefresh, loading }) {
  const [form, setForm] = useState({
    truck_unit: '', jurisdiction: 'GA', purchased_on: '', gallons: '', amount: '', vendor: '',
  });
  const [importErrors, setImportErrors] = useState([]);
  const [importInfo, setImportInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (!form.truck_unit.trim()) return;
    setSubmitting(true);
    const body = {
      truck_unit: form.truck_unit.trim(),
      jurisdiction: form.jurisdiction,
      purchased_on: form.purchased_on,
      gallons: Number(form.gallons),
      amount: form.amount === '' ? null : Number(form.amount),
      vendor: form.vendor.trim() || null,
    };
    const ok = await onAdd(body);
    setSubmitting(false);
    if (ok) {
      setForm({ ...form, purchased_on: '', gallons: '', amount: '', vendor: '' });
    }
  };

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportErrors([]);
    setImportInfo('');
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await call('/api/ifta/fuel/import', { method: 'POST', body: fd });
      const j = await res.json();
      setImportInfo(`Imported ${j.imported} rows.`);
      setImportErrors(j.errors || []);
      if (j.imported > 0) await onRefresh();
    } catch (err) {
      setImportErrors([{ line: 0, message: err.message }]);
    }
  };

  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 space-y-4">
      <div>
        <div className="text-sm text-neutral-400 mb-2">Add fuel purchase</div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
          <input
            value={form.truck_unit}
            onChange={(e) => setForm({ ...form, truck_unit: e.target.value })}
            placeholder="Truck"
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
          <select
            value={form.jurisdiction}
            onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })}
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm font-mono"
          >
            {JURISDICTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <input
            type="date"
            value={form.purchased_on}
            onChange={(e) => setForm({ ...form, purchased_on: e.target.value })}
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
          <input
            type="number" step="0.01" min="0"
            value={form.gallons}
            onChange={(e) => setForm({ ...form, gallons: e.target.value })}
            placeholder="Gallons"
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
          <input
            type="number" step="0.01" min="0"
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
            placeholder="Amount $"
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
          <input
            value={form.vendor}
            onChange={(e) => setForm({ ...form, vendor: e.target.value })}
            placeholder="Vendor"
            className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1 text-sm"
          />
        </div>
        <button
          onClick={submit}
          disabled={submitting || loading || !form.truck_unit || !form.purchased_on || !form.gallons}
          className="mt-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-neutral-950 font-semibold px-3 py-1.5 rounded-lg text-sm"
        >
          Add fuel
        </button>
      </div>

      <div className="border-t border-neutral-800 pt-3">
        <div className="text-sm text-neutral-400 mb-1">Import CSV</div>
        <div className="text-xs text-neutral-500 mb-2">
          Format: <code className="text-neutral-300">date,truck,state,gallons,amount,vendor</code>
          <span className="ml-2">Example: 2026-10-05,T1,GA,100.5,310.25,Pilot</span>
        </div>
        <label className="inline-flex items-center gap-2 cursor-pointer border border-amber-500 text-amber-500 hover:bg-amber-500/10 px-3 py-1.5 rounded-lg text-sm">
          <Upload size={16} />
          <span>Import CSV</span>
          <input type="file" accept=".csv,text/csv" onChange={onFile} className="hidden" />
        </label>
        {importInfo && (
          <div className="text-sm text-emerald-300 mt-2">{importInfo}</div>
        )}
        {importErrors.length > 0 && (
          <div className="mt-2 bg-red-500/10 border border-red-500/40 rounded-lg p-2 text-sm text-red-300 space-y-1">
            {importErrors.map((er, i) => (
              <div key={i}>Line {er.line}: {er.message}</div>
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-neutral-800 pt-3">
        <div className="text-sm text-neutral-400 mb-2">Purchases this quarter</div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-neutral-400">
              <tr>
                <th className="text-left px-2 py-1">Date</th>
                <th className="text-left px-2 py-1">Truck</th>
                <th className="text-left px-2 py-1">State</th>
                <th className="text-right px-2 py-1">Gallons</th>
                <th className="text-right px-2 py-1">Amount</th>
                <th className="text-left px-2 py-1">Vendor</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {fuel.map((r) => (
                <tr key={r.id} className="border-t border-neutral-800">
                  <td className="px-2 py-1">{r.purchased_on}</td>
                  <td className="px-2 py-1 font-mono">{r.truck_unit}</td>
                  <td className="px-2 py-1 font-mono">{r.jurisdiction}</td>
                  <td className="px-2 py-1 text-right">{Number(r.gallons).toFixed(2)}</td>
                  <td className="px-2 py-1 text-right">
                    {r.amount == null ? '—' : `$${Number(r.amount).toFixed(2)}`}
                  </td>
                  <td className="px-2 py-1">{r.vendor || '—'}</td>
                  <td className="px-2 py-1 text-center">
                    <button
                      onClick={() => onDelete(r.id)}
                      className="text-neutral-500 hover:text-red-400 p-1"
                      title="Delete"
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
              {fuel.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-2 py-4 text-center text-neutral-500">
                    No fuel purchases recorded.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function RatesTab({ ratesDraft, setRatesDraft, onSave }) {
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 space-y-3">
      <div className="text-sm text-neutral-400">
        Enter the per-gallon tax rate for each jurisdiction from the official IFTA quarterly
        rate matrix. Leave blank for jurisdictions without a rate.
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
        {JURISDICTIONS.map((code) => (
          <label
            key={code}
            className="flex items-center gap-2 bg-neutral-950 border border-neutral-800 rounded-lg px-2 py-1"
          >
            <span className="w-8 text-neutral-300 font-mono text-sm">{code}</span>
            <input
              type="number" step="0.0001" min="0"
              value={ratesDraft[code] ?? ''}
              onChange={(e) => setRatesDraft({ ...ratesDraft, [code]: e.target.value })}
              className="bg-transparent outline-none text-sm w-full text-right"
              placeholder="0.0000"
            />
          </label>
        ))}
      </div>
      <button
        onClick={onSave}
        className="bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold px-3 py-2 rounded-lg text-sm"
      >
        Save rates
      </button>
    </div>
  );
}
