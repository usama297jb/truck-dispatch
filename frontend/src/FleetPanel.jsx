import { useState } from "react";
import { CalendarClock, Gauge, Plus, RefreshCw, RotateCw, Trash2, Wrench } from "lucide-react";
import { api, usd, num, isoDate, addDays } from "./lib/api.js";
import { getSession } from "./session.js";
import {
  Banner, Btn, Card, CardHead, Empty, Field, Modal, Page, Pill, SignInGate, Spinner, Stat, Td, Th, inputCls, useLoad,
} from "./lib/ui.jsx";

const TABS = [
  { id: "trucks", label: "Trucks" },
  { id: "due", label: "Maintenance due" },
  { id: "history", label: "Service history" },
  { id: "creds", label: "Credentials & expiries" },
];
const DUE_TONE = { overdue: "red", due_soon: "amber", ok: "green", unknown: "zinc" };
const DUE_LABEL = { overdue: "Overdue", due_soon: "Due soon", ok: "OK", unknown: "No history" };
const CRED_KINDS = [
  ["cdl", "CDL", "driver"], ["medical_card", "DOT medical card", "driver"], ["hazmat", "Hazmat endorsement", "driver"],
  ["twic", "TWIC card", "driver"], ["registration", "Registration", "truck"], ["annual_inspection", "Annual DOT inspection", "truck"],
  ["insurance", "Insurance", "truck"], ["ifta_decal", "IFTA decal", "truck"], ["other", "Other", "truck"],
];
const SERVICE_PRESETS = [
  ["Oil change", 15000, 90], ["Tire rotation", 25000, null], ["Brake inspection", 30000, 180],
  ["DPF cleaning", 200000, 365], ["Annual DOT inspection", null, 365], ["Reefer service", null, 120],
];
const today = () => isoDate(new Date());

export default function FleetPanel() {
  return (
    <SignInGate>
      <Fleet />
    </SignInGate>
  );
}

function Fleet() {
  const [tab, setTab] = useState("trucks");
  const [modal, setModal] = useState(null);
  const [msg, setMsg] = useState("");
  const trucks = useLoad(() => api("/api/fleet/trucks"), []);
  const due = useLoad(() => api("/api/fleet/due"), []);
  const creds = useLoad(() => api("/api/fleet/credentials"), []);
  const history = useLoad(() => api("/api/fleet/records"), []);

  const reload = () => { trucks.reload(); due.reload(); creds.reload(); history.reload(); };
  const units = (trucks.data || []).map((t) => t.unit);
  const dueRows = due.data || [];
  const credRows = creds.data || [];

  return (
    <Page
      title="Fleet maintenance & compliance"
      subtitle="Odometers, preventive-maintenance schedules, service history and expiring paperwork."
      actions={
        <>
          <Btn tone="ghost" onClick={reload}><RefreshCw className="h-4 w-4" /></Btn>
          <Btn tone="ghost" onClick={() => setModal({ type: "cred" })}><CalendarClock className="h-4 w-4" /> Add credential</Btn>
          <Btn tone="ghost" onClick={() => setModal({ type: "schedule" })}><Plus className="h-4 w-4" /> PM schedule</Btn>
          <Btn onClick={() => setModal({ type: "record" })}><Wrench className="h-4 w-4" /> Log service</Btn>
        </>
      }
    >
      <Banner onClose={() => setMsg("")}>{msg || trucks.error}</Banner>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Maintenance overdue" value={dueRows.filter((r) => r.status === "overdue").length} tone="red" />
        <Stat label="Maintenance due soon" value={dueRows.filter((r) => r.status === "due_soon").length} tone="amber" />
        <Stat label="Credentials expired / ≤30 days" value={`${credRows.filter((c) => c.status === "expired").length} / ${credRows.filter((c) => c.status === "expiring").length}`} tone={credRows.some((c) => c.status === "expired") ? "red" : undefined} />
        <Stat label={`Maintenance spend ${new Date().getFullYear()}`} value={usd(history.data?.cost_ytd || 0)} />
      </div>

      <div className="mb-3 flex gap-1 border-b border-zinc-800">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={"-mb-px border-b-2 px-3 py-2 text-sm " + (tab === t.id ? "border-amber-500 text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-300")}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === "trucks" && (
        <Card>
          {!trucks.data ? <Empty><Spinner /></Empty> : (
            <table className="w-full">
              <thead><tr><Th>Truck</Th><Th>Driver</Th><Th>Equipment</Th><Th>Location</Th><Th right>Odometer</Th><Th>Maintenance</Th><Th>Paperwork</Th><Th /></tr></thead>
              <tbody className="divide-y divide-zinc-800">
                {trucks.data.map((t) => (
                  <tr key={t.unit}>
                    <Td className="font-medium text-zinc-100">{t.unit}</Td>
                    <Td>{t.driver || "—"}</Td>
                    <Td>{t.equipment}</Td>
                    <Td>{[t.city, t.state].filter(Boolean).join(", ")}</Td>
                    <Td right>{t.odometer == null ? <span className="text-zinc-600">not set</span> : num(t.odometer)}</Td>
                    <Td>
                      {t.maint_overdue ? <Pill tone="red">{t.maint_overdue} overdue</Pill> : null}{" "}
                      {t.maint_due_soon ? <Pill tone="amber">{t.maint_due_soon} due soon</Pill> : null}
                      {!t.maint_overdue && !t.maint_due_soon ? <Pill tone="green">OK</Pill> : null}
                    </Td>
                    <Td>
                      {t.creds_expired ? <Pill tone="red">{t.creds_expired} expired</Pill> : null}{" "}
                      {t.creds_expiring ? <Pill tone="amber">{t.creds_expiring} expiring</Pill> : null}
                      {!t.creds_expired && !t.creds_expiring ? <Pill tone="green">OK</Pill> : null}
                    </Td>
                    <Td right><Btn small tone="ghost" onClick={() => setModal({ type: "odo", unit: t.unit, current: t.odometer })}><Gauge className="h-3.5 w-3.5" /> Odometer</Btn></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {tab === "due" && (
        <Card>
          <CardHead title="Preventive maintenance" sub="Due soon = within 1,000 miles or 14 days. Logging a service with the same name resets its schedule." />
          {dueRows.length === 0 ? <Empty>No PM schedules yet. Add one with “PM schedule”.</Empty> : (
            <table className="w-full">
              <thead><tr><Th>Truck</Th><Th>Service</Th><Th>Interval</Th><Th>Last done</Th><Th>Next due</Th><Th right>Remaining</Th><Th>Status</Th><Th /></tr></thead>
              <tbody className="divide-y divide-zinc-800">
                {dueRows.map((s) => (
                  <tr key={s.id}>
                    <Td className="font-medium text-zinc-100">{s.unit}</Td>
                    <Td>{s.service_type}</Td>
                    <Td className="text-zinc-500">{[s.interval_miles && `${num(s.interval_miles)} mi`, s.interval_days && `${s.interval_days} days`].filter(Boolean).join(" / ")}</Td>
                    <Td>{[s.last_date, s.last_odometer != null && `${num(s.last_odometer)} mi`].filter(Boolean).join(" · ") || "—"}</Td>
                    <Td>{[s.next_date, s.next_odometer != null && `${num(s.next_odometer)} mi`].filter(Boolean).join(" · ") || "—"}</Td>
                    <Td right>{[s.miles_left != null && `${num(s.miles_left)} mi`, s.days_left != null && `${s.days_left} d`].filter(Boolean).join(" · ") || "—"}</Td>
                    <Td><Pill tone={DUE_TONE[s.status]}>{DUE_LABEL[s.status]}</Pill></Td>
                    <Td right>
                      <div className="flex justify-end gap-1">
                        <Btn small tone="ghost" onClick={() => setModal({ type: "record", unit: s.unit, service_type: s.service_type, odometer: s.odometer })}>Log done</Btn>
                        <button aria-label="Delete schedule" className="px-1 text-zinc-600 hover:text-red-400"
                          onClick={() => confirm(`Delete the ${s.service_type} schedule for ${s.unit}?`) &&
                            api(`/api/fleet/schedules/${s.id}`, { method: "DELETE" }).then(reload, (e) => setMsg(e.message))}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {tab === "history" && (
        <Card>
          {!(history.data?.records?.length) ? <Empty>No service records yet.</Empty> : (
            <table className="w-full">
              <thead><tr><Th>Date</Th><Th>Truck</Th><Th>Service</Th><Th right>Odometer</Th><Th>Vendor</Th><Th>Notes</Th><Th right>Cost</Th><Th /></tr></thead>
              <tbody className="divide-y divide-zinc-800">
                {history.data.records.map((r) => (
                  <tr key={r.id}>
                    <Td>{r.service_date}</Td>
                    <Td className="font-medium text-zinc-100">{r.unit}</Td>
                    <Td>{r.service_type}</Td>
                    <Td right>{r.odometer == null ? "—" : num(r.odometer)}</Td>
                    <Td>{r.vendor || "—"}</Td>
                    <Td className="max-w-xs truncate text-zinc-500">{r.notes}</Td>
                    <Td right>{usd(r.cost)}</Td>
                    <Td right>
                      {getSession()?.role === "admin" ? (
                        <button aria-label="Delete record" className="text-zinc-600 hover:text-red-400"
                          onClick={() => confirm("Delete this service record?") &&
                            api(`/api/fleet/records/${r.id}`, { method: "DELETE" }).then(reload, (e) => setMsg(e.message))}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {tab === "creds" && (
        <Card>
          <CardHead title="Credentials & expiries" sub="Expiring within 30 days shows on the Alerts screen." />
          {credRows.length === 0 ? <Empty>No credentials tracked yet.</Empty> : (
            <table className="w-full">
              <thead><tr><Th>Credential</Th><Th>For</Th><Th>Number</Th><Th>Expires</Th><Th>Status</Th><Th /></tr></thead>
              <tbody className="divide-y divide-zinc-800">
                {credRows.map((c) => (
                  <tr key={c.id}>
                    <Td className="text-zinc-100">{c.label}</Td>
                    <Td>{c.subject_type === "driver" ? `${c.holder || "Driver"} (truck ${c.unit})` : `Truck ${c.unit}`}</Td>
                    <Td className="text-zinc-500">{c.number || "—"}</Td>
                    <Td>{c.expires_on} <span className="text-xs text-zinc-500">({c.days_left < 0 ? `${-c.days_left} d ago` : `in ${c.days_left} d`})</span></Td>
                    <Td><Pill tone={{ expired: "red", expiring: "amber", valid: "green" }[c.status]}>{c.status}</Pill></Td>
                    <Td right>
                      <div className="flex justify-end gap-1">
                        <Btn small tone="ghost" onClick={() => setModal({ type: "renew", cred: c })}><RotateCw className="h-3.5 w-3.5" /> Renew</Btn>
                        <button aria-label="Delete credential" className="px-1 text-zinc-600 hover:text-red-400"
                          onClick={() => confirm(`Stop tracking this ${c.label}?`) &&
                            api(`/api/fleet/credentials/${c.id}`, { method: "DELETE" }).then(reload, (e) => setMsg(e.message))}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {modal ? <FleetModal modal={modal} units={units} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} /> : null}
    </Page>
  );
}

function FleetModal({ modal, units, onClose, onDone }) {
  const first = modal.unit || units[0] || "";
  const init = {
    odo: { odometer: modal.current ?? "" },
    record: { unit: first, service_type: modal.service_type || "", service_date: today(), odometer: modal.odometer ?? "", cost: "", vendor: "", notes: "" },
    schedule: { unit: first, service_type: "", interval_miles: "", interval_days: "", last_odometer: "", last_date: "" },
    cred: { subject_type: "driver", unit: first, kind: "cdl", number: "", expires_on: addDays(today(), 365), notes: "" },
    renew: { expires_on: addDays(modal.cred?.expires_on || today(), 365), number: "" },
  }[modal.type];
  const [f, setF] = useState(init);
  const [err, setErr] = useState("");
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const n = (v) => (v === "" || v == null ? null : Number(v));

  const submit = async (e) => {
    e.preventDefault();
    setErr("");
    try {
      if (modal.type === "odo") await api(`/api/fleet/odometer/${encodeURIComponent(modal.unit)}`, { method: "PUT", json: { odometer: Number(f.odometer) } });
      if (modal.type === "record") await api("/api/fleet/records", { method: "POST", json: { ...f, odometer: n(f.odometer), cost: Number(f.cost || 0), vendor: f.vendor || null, notes: f.notes || null } });
      if (modal.type === "schedule") await api("/api/fleet/schedules", { method: "POST", json: { ...f, interval_miles: n(f.interval_miles), interval_days: n(f.interval_days), last_odometer: n(f.last_odometer), last_date: f.last_date || null } });
      if (modal.type === "cred") await api("/api/fleet/credentials", { method: "POST", json: { ...f, number: f.number || null, notes: f.notes || null } });
      if (modal.type === "renew") await api(`/api/fleet/credentials/${modal.cred.id}/renew`, { method: "POST", json: { expires_on: f.expires_on, number: f.number || null } });
      onDone();
    } catch (e2) {
      setErr(e2.message);
    }
  };

  const unitSelect = (
    <Field label="Truck">
      <select className={inputCls} value={f.unit} onChange={set("unit")}>
        {units.map((u) => <option key={u} value={u}>{u}</option>)}
      </select>
    </Field>
  );
  const title = {
    odo: `Update odometer · truck ${modal.unit}`, record: "Log a service", schedule: "Preventive-maintenance schedule",
    cred: "Track a credential", renew: `Renew ${modal.cred?.label || ""}`,
  }[modal.type];

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <Banner onClose={() => setErr("")}>{err}</Banner>
        {modal.type === "odo" && (
          <Field label="Current odometer (miles)" hint="Readings can only go up.">
            <input className={inputCls} type="number" min="0" autoFocus value={f.odometer} onChange={set("odometer")} />
          </Field>
        )}
        {modal.type === "record" && (
          <>
            <div className="grid grid-cols-2 gap-3">
              {unitSelect}
              <Field label="Date"><input className={inputCls} type="date" value={f.service_date} onChange={set("service_date")} /></Field>
            </div>
            <Field label="Service" hint="Use the same name as the PM schedule to reset it, e.g. “Oil change”.">
              <input className={inputCls} list="svc-presets" value={f.service_type} onChange={set("service_type")} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Odometer"><input className={inputCls} type="number" min="0" value={f.odometer} onChange={set("odometer")} /></Field>
              <Field label="Cost (USD)"><input className={inputCls} type="number" min="0" step="0.01" value={f.cost} onChange={set("cost")} /></Field>
            </div>
            <Field label="Vendor / shop"><input className={inputCls} value={f.vendor} onChange={set("vendor")} /></Field>
            <Field label="Notes"><textarea className={inputCls} rows={2} value={f.notes} onChange={set("notes")} /></Field>
          </>
        )}
        {modal.type === "schedule" && (
          <>
            <div className="grid grid-cols-2 gap-3">
              {unitSelect}
              <Field label="Service">
                <input className={inputCls} list="svc-presets" value={f.service_type}
                  onChange={(e) => {
                    const p = SERVICE_PRESETS.find((x) => x[0] === e.target.value);
                    setF({ ...f, service_type: e.target.value, ...(p ? { interval_miles: p[1] ?? "", interval_days: p[2] ?? "" } : {}) });
                  }} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Every N miles"><input className={inputCls} type="number" min="1" value={f.interval_miles} onChange={set("interval_miles")} /></Field>
              <Field label="Every N days"><input className={inputCls} type="number" min="1" value={f.interval_days} onChange={set("interval_days")} /></Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Last done at (odometer)"><input className={inputCls} type="number" min="0" value={f.last_odometer} onChange={set("last_odometer")} /></Field>
              <Field label="Last done on"><input className={inputCls} type="date" value={f.last_date} onChange={set("last_date")} /></Field>
            </div>
          </>
        )}
        {modal.type === "cred" && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Credential">
                <select className={inputCls} value={f.kind}
                  onChange={(e) => setF({ ...f, kind: e.target.value, subject_type: CRED_KINDS.find((k) => k[0] === e.target.value)[2] })}>
                  {CRED_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Field>
              <Field label="Belongs to">
                <select className={inputCls} value={f.subject_type} onChange={set("subject_type")}>
                  <option value="driver">Driver of the truck</option>
                  <option value="truck">The truck</option>
                </select>
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {unitSelect}
              <Field label="Expires on"><input className={inputCls} type="date" value={f.expires_on} onChange={set("expires_on")} /></Field>
            </div>
            <Field label="Number (optional)"><input className={inputCls} value={f.number} onChange={set("number")} /></Field>
          </>
        )}
        {modal.type === "renew" && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="New expiry date"><input className={inputCls} type="date" value={f.expires_on} onChange={set("expires_on")} /></Field>
            <Field label="New number (optional)"><input className={inputCls} value={f.number} onChange={set("number")} /></Field>
          </div>
        )}
        <datalist id="svc-presets">{SERVICE_PRESETS.map((p) => <option key={p[0]} value={p[0]} />)}</datalist>
        <div className="flex justify-end gap-2 pt-1">
          <Btn tone="ghost" type="button" onClick={onClose}>Cancel</Btn>
          <Btn type="submit">Save</Btn>
        </div>
      </form>
    </Modal>
  );
}
