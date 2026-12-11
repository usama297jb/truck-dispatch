import React, { useState, useEffect, useCallback } from "react";
import { getSession, setSession, clearSession } from "./session.js";
import { DollarSign, FileText, Upload, Download, Lock, LogOut, Play, RefreshCw,
         CheckCircle2, AlertTriangle, Clock, ShieldCheck, Truck } from "lucide-react";

/* Dispatch Desk — LIVE pages (talks to backend\main.py at localhost:8000).
   Drop this file in frontend\src\Live.jsx. Self-contained: Login + Commissions +
   Documents + Jobs. Falls back to demo rows when the backend is offline so the
   page still renders in preview. */

const API = import.meta.env.VITE_API_URL ?? "";
const usd = (n) => "USD " + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inp = "w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 placeholder-zinc-600 focus:border-amber-500 focus:outline-none";
const Card = ({ children, className = "" }) => <div className={"rounded-xl border border-zinc-800 bg-zinc-900 " + className}>{children}</div>;
const Head = ({ icon: I, title, sub, right }) => (
  <div className="flex items-start justify-between gap-3 border-b border-zinc-800 px-4 py-3">
    <div className="flex items-center gap-2">
      {I ? <I className="h-4 w-4 text-amber-400" /> : null}
      <div><div className="text-sm font-semibold text-zinc-100">{title}</div>
        {sub ? <div className="text-xs text-zinc-500">{sub}</div> : null}</div>
    </div>{right}
  </div>
);
const Btn = ({ children, onClick, disabled, tone = "solid", small }) => (
  <button onClick={onClick} disabled={disabled}
    className={(small ? "px-2.5 py-1 text-xs " : "px-3.5 py-2 text-sm ") +
      "inline-flex items-center gap-1.5 rounded-lg font-semibold transition-colors disabled:opacity-40 " +
      (tone === "solid" ? "bg-amber-500 text-zinc-950 hover:bg-amber-400"
        : tone === "green" ? "bg-emerald-500 text-zinc-950 hover:bg-emerald-400"
        : "border border-zinc-700 text-zinc-300 hover:bg-zinc-800 font-normal")}>
    {children}
  </button>
);
const Pill = ({ tone = "zinc", children }) => {
  const t = { green: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
    red: "bg-red-500/10 text-red-400 border-red-500/30",
    amber: "bg-amber-500/10 text-amber-400 border-amber-500/30",
    zinc: "bg-zinc-500/10 text-zinc-400 border-zinc-600/40" }[tone];
  return <span className={"inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap " + t}>{children}</span>;
};
const Th = ({ children }) => <th className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-zinc-500">{children}</th>;
const Td = ({ children, className = "" }) => <td className={"px-3 py-2 text-sm text-zinc-300 " + className}>{children}</td>;
const Field = ({ label, children }) => <label className="block"><div className="mb-1 text-xs font-medium text-zinc-400">{label}</div>{children}</label>;

let TOKEN = null;
async function api(path, opts = {}) {
  const headers = {};
  if (TOKEN) headers.Authorization = "Bearer " + TOKEN;
  let body;
  if (opts.form) body = opts.form;                       // FormData (upload)
  else if (opts.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opts.json); }
  const res = await fetch(API + path, { method: opts.method || "GET", headers, body });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch (e) {}
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return res.json();
}
async function downloadDoc(id, filename) {
  const res = await fetch(API + "/api/documents/" + id + "/download", { headers: { Authorization: "Bearer " + TOKEN } });
  if (!res.ok) throw new Error("Download failed");
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

const DEMO = {
  commissions: {
    per_load: [
      { load_id: "L-1042", carrier: "Roadrunner Express LLC", broker: "TQL", rate: 2450, fee: "5%", commission: 122.5, week: "2026-12-07" },
      { load_id: "L-1043", carrier: "Blue Ridge Freight", broker: "C.H. Robinson", rate: 1800, fee: "75 flat", commission: 75, week: "2026-12-07" },
      { load_id: "L-1039", carrier: "Roadrunner Express LLC", broker: "Echo", rate: 2100, fee: "5%", commission: 105, week: "2026-11-30" }],
    weekly: [
      { carrier_id: 1, carrier: "Roadrunner Express LLC", week_start: "2026-12-07", amount: 122.5, load_count: 1, status: "unpaid" },
      { carrier_id: 2, carrier: "Blue Ridge Freight", week_start: "2026-12-07", amount: 75, load_count: 1, status: "unpaid" },
      { carrier_id: 1, carrier: "Roadrunner Express LLC", week_start: "2026-11-30", amount: 105, load_count: 1, status: "paid" }],
    total_unpaid: 197.5, total_paid: 105, total: 302.5 },
  carriers: [
    { id: 1, name: "Roadrunner Express LLC", fee_type: "percent", fee_value: 5 },
    { id: 2, name: "Blue Ridge Freight", fee_type: "flat", fee_value: 75 }],
  documents: [
    { id: 1, kind: "ratecon", filename: "ratecon_L1042.pdf", load_id: "L-1042", carrier_id: null, size: 182000, uploaded_at: "2026-12-08 09:14", expiry_date: null },
    { id: 2, kind: "coi", filename: "coi_roadrunner.pdf", load_id: null, carrier_id: 1, size: 96000, uploaded_at: "2026-12-01 11:02", expiry_date: "2026-12-20", expiry_days_left: 10, expired: false },
    { id: 3, kind: "w9", filename: "w9_blueridge.pdf", load_id: null, carrier_id: 2, size: 44000, uploaded_at: "2026-11-28 15:40", expiry_date: null }],
  expiring: [{ id: 2, kind: "coi", filename: "coi_roadrunner.pdf", carrier_name: "Roadrunner Express LLC", expiry_date: "2026-12-20", days_left: 10 }],
  jobs: [
    { id: 3, script: "scraper", status: "done", started_at: "2026-12-10 03:00", finished_at: "2026-12-10 03:06" },
    { id: 2, script: "scheduler", status: "done", started_at: "2026-12-09 08:30", finished_at: "2026-12-09 08:31" },
    { id: 1, script: "profiles", status: "error", started_at: "2026-12-08 10:00", finished_at: "2026-12-08 10:00" }],
};

function Login({ onLogin, onDemo }) {
  const [u, setU] = useState("admin");
  const [p, setP] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setErr("");
    try {
      const r = await api("/api/login", { method: "POST", json: { username: u, password: p } });
      TOKEN = r.token; onLogin(r);
    } catch (e) {
      setErr(e.message === "Failed to fetch"
        ? "Backend offline. Start uvicorn (port 8000), or continue in demo mode."
        : e.message);
    } finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 p-6">
      <Card className="w-full max-w-sm p-6">
        <div className="mb-4 flex items-center gap-2">
          <Lock className="h-5 w-5 text-amber-400" />
          <div className="text-lg font-bold text-zinc-100">Dispatch Desk — Live</div>
        </div>
        <div className="space-y-3">
          <Field label="Username"><input className={inp} value={u} onChange={(e) => setU(e.target.value)} /></Field>
          <Field label="Password"><input className={inp} type="password" value={p} onChange={(e) => setP(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()} placeholder="admin123 on first run" /></Field>
          {err ? <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">{err}</div> : null}
          <Btn onClick={submit} disabled={busy || !p}>{busy ? "Signing in…" : "Sign in"}</Btn>
          <button onClick={onDemo} className="block text-xs text-zinc-500 underline hover:text-zinc-300">Continue in demo mode (sample data)</button>
        </div>
      </Card>
    </div>
  );
}

function Commissions({ demo }) {
  const [data, setData] = useState(demo ? DEMO.commissions : null);
  const [carriers, setCarriers] = useState(demo ? DEMO.carriers : []);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (demo) return;
    try {
      const [c, cs] = await Promise.all([api("/api/commissions"), api("/api/carriers")]);
      setData(c); setCarriers(cs);
    } catch (e) { setMsg(e.message); }
  }, [demo]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn, okMsg) => {
    setBusy(true); setMsg("");
    try {
      if (demo) { setMsg("Demo mode — connect the backend to save changes."); }
      else { await fn(); setMsg(okMsg); await load(); }
    } catch (e) { setMsg(e.message); } finally { setBusy(false); }
  };
  const invoice = (w) => act(() => api(`/api/commissions/invoice?carrier_id=${w.carrier_id}&week_start=${w.week_start}`, { method: "POST" }),
    `Invoice created for ${w.carrier} — week ${w.week_start}`);
  const paid = (w) => act(() => api(`/api/commissions/paid?carrier_id=${w.carrier_id}&week_start=${w.week_start}`, { method: "POST" }),
    `${w.carrier} week ${w.week_start} marked paid`);
  const setFee = async (c, ft, fv) => {
    if (demo) { setMsg("Demo mode — fee edits save only with the backend running."); return; }
    try {
      await api(`/api/carriers/${c.id}/fee?fee_type=${ft}&fee_value=${fv}`, { method: "PATCH" });
      setMsg(`${c.name} fee updated`); await load();
    } catch (e) { setMsg(e.message); }
  };

  if (!data) return <Card className="p-6 text-sm text-zinc-400">Loading commissions… {msg}</Card>;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[["Total earned", data.total, "text-zinc-100"], ["Unpaid", data.total_unpaid, "text-amber-400"], ["Paid", data.total_paid, "text-emerald-400"]].map(([label, v, cls]) => (
          <Card key={label} className="p-4">
            <div className="text-xs text-zinc-500">{label}</div>
            <div className={"text-xl font-bold " + cls}>{usd(v)}</div>
          </Card>
        ))}
      </div>

      <Card>
        <Head icon={Truck} title="Carrier dispatch fees" sub="Percent of load rate, or flat USD per load" />
        <div className="divide-y divide-zinc-800">
          {carriers.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
              <div className="min-w-40 flex-1 text-sm text-zinc-200">{c.name}</div>
              <select className={inp + " w-28"} defaultValue={c.fee_type} id={"ft-" + c.id}>
                <option value="percent">percent</option><option value="flat">flat</option>
              </select>
              <input className={inp + " w-24"} type="number" step="0.5" defaultValue={c.fee_value} id={"fv-" + c.id} />
              <Btn small tone="ghost" onClick={() => setFee(c,
                document.getElementById("ft-" + c.id).value,
                parseFloat(document.getElementById("fv-" + c.id).value) || 0)}>Save fee</Btn>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <Head icon={DollarSign} title="Weekly commission invoices" sub="One invoice per carrier per week (Monday start)" />
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-zinc-800"><tr>
              <Th>Carrier</Th><Th>Week</Th><Th>Loads</Th><Th>Amount</Th><Th>Status</Th><Th>Action</Th>
            </tr></thead>
            <tbody className="divide-y divide-zinc-800">
              {data.weekly.map((w) => (
                <tr key={w.carrier_id + w.week_start}>
                  <Td>{w.carrier}</Td><Td>{w.week_start}</Td><Td>{w.load_count}</Td>
                  <Td className="font-semibold text-zinc-100">{usd(w.amount)}</Td>
                  <Td>{w.status === "paid" ? <Pill tone="green"><CheckCircle2 className="h-3 w-3" />paid</Pill> : <Pill tone="amber"><Clock className="h-3 w-3" />unpaid</Pill>}</Td>
                  <Td>{w.status === "paid" ? <span className="text-xs text-zinc-600">{w.paid_at || "—"}</span>
                    : <div className="flex gap-1.5">
                        <Btn small tone="ghost" disabled={busy} onClick={() => invoice(w)}>Create invoice</Btn>
                        <Btn small tone="green" disabled={busy} onClick={() => paid(w)}>Mark paid</Btn>
                      </div>}</Td>
                </tr>
              ))}
              {data.weekly.length === 0 ? <tr><Td className="py-4 text-zinc-500">No booked loads yet — commissions appear once loads are booked.</Td></tr> : null}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <Head icon={DollarSign} title="Per-load commission" sub="Auto-calculated from each carrier's fee" />
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-zinc-800"><tr>
              <Th>Load</Th><Th>Carrier</Th><Th>Broker</Th><Th>Rate</Th><Th>Fee</Th><Th>My commission</Th>
            </tr></thead>
            <tbody className="divide-y divide-zinc-800">
              {data.per_load.map((l) => (
                <tr key={l.load_id}>
                  <Td>{l.load_id}</Td><Td>{l.carrier}</Td><Td>{l.broker}</Td>
                  <Td>{usd(l.rate)}</Td><Td>{l.fee}</Td>
                  <Td className="font-semibold text-emerald-400">{usd(l.commission)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {msg ? <div className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-300">{msg}</div> : null}
    </div>
  );
}

const KIND_LABEL = { ratecon: "RateCon", bol: "BOL", pod: "POD", w9: "W-9", coi: "COI", authority: "MC Authority" };

function Documents({ demo }) {
  const [docs, setDocs] = useState(demo ? DEMO.documents : []);
  const [expiring, setExpiring] = useState(demo ? DEMO.expiring : []);
  const [carriers, setCarriers] = useState(demo ? DEMO.carriers : []);
  const [kind, setKind] = useState("ratecon");
  const [loadId, setLoadId] = useState("");
  const [carrierId, setCarrierId] = useState("");
  const [expiry, setExpiry] = useState("");
  const [file, setFile] = useState(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (demo) return;
    try {
      const [d, e, c] = await Promise.all([api("/api/documents"), api("/api/documents/expiring"), api("/api/carriers")]);
      setDocs(d); setExpiring(e); setCarriers(c);
    } catch (err) { setMsg(err.message); }
  }, [demo]);
  useEffect(() => { load(); }, [load]);

  const upload = async () => {
    if (!file) { setMsg("Choose a file first."); return; }
    if (demo) { setMsg("Demo mode — uploads need the backend running."); return; }
    setBusy(true); setMsg("");
    try {
      const form = new FormData();
      form.append("file", file); form.append("kind", kind);
      form.append("load_id", loadId.trim()); form.append("carrier_id", carrierId || "0");
      form.append("expiry_date", kind === "coi" ? expiry : "");
      await api("/api/documents", { method: "POST", form });
      setMsg(`Uploaded ${file.name} → data\\docs`); setFile(null); setExpiry("");
      await load();
    } catch (e) { setMsg(e.message); } finally { setBusy(false); }
  };
  const grab = async (d) => {
    if (demo) { setMsg("Demo mode — download needs the backend running."); return; }
    try { await downloadDoc(d.id, d.filename); } catch (e) { setMsg(e.message); }
  };

  return (
    <div className="space-y-4">
      {expiring.length > 0 ? (
        <Card className="border-amber-500/40">
          <Head icon={AlertTriangle} title="COI expiring within 14 days" sub="Request a fresh certificate before it lapses" />
          <div className="divide-y divide-zinc-800">
            {expiring.map((e) => (
              <div key={e.id} className="flex items-center justify-between px-4 py-2 text-sm">
                <span className="text-zinc-200">{e.carrier_name || e.filename}</span>
                <Pill tone={e.days_left < 0 ? "red" : "amber"}>
                  {e.days_left < 0 ? "EXPIRED" : e.days_left + " days left"} · {e.expiry_date}
                </Pill>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      <Card>
        <Head icon={Upload} title="Upload document" sub="RateCon / BOL / POD / W-9 / COI / MC authority — saved under data\docs, max 20 MB" />
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Type">
            <select className={inp} value={kind} onChange={(e) => setKind(e.target.value)}>
              {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Load ID (or leave blank for carrier file)">
            <input className={inp} value={loadId} onChange={(e) => setLoadId(e.target.value)} placeholder="L-1042" />
          </Field>
          <Field label="Carrier (if no load ID)">
            <select className={inp} value={carrierId} onChange={(e) => setCarrierId(e.target.value)}>
              <option value="">— none —</option>
              {carriers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          {kind === "coi" ? (
            <Field label="COI expiry date (required)">
              <input className={inp} type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
            </Field>
          ) : null}
          <Field label="File (pdf, png, jpg, txt, eml, docx, xlsx)">
            <input className={inp} type="file" onChange={(e) => setFile(e.target.files[0] || null)} />
          </Field>
          <div className="flex items-end"><Btn onClick={upload} disabled={busy}><Upload className="h-4 w-4" />{busy ? "Uploading…" : "Upload"}</Btn></div>
        </div>
      </Card>

      <Card>
        <Head icon={FileText} title="Stored documents" sub={docs.length + " files"} right={
          <Btn small tone="ghost" onClick={load}><RefreshCw className="h-3.5 w-3.5" />Refresh</Btn>} />
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-zinc-800"><tr>
              <Th>Type</Th><Th>File</Th><Th>Attached to</Th><Th>Expiry</Th><Th>Uploaded</Th><Th></Th>
            </tr></thead>
            <tbody className="divide-y divide-zinc-800">
              {docs.map((d) => (
                <tr key={d.id}>
                  <Td><Pill tone={d.kind === "coi" ? "amber" : "zinc"}>{KIND_LABEL[d.kind] || d.kind}</Pill></Td>
                  <Td>{d.filename}</Td>
                  <Td>{d.load_id ? "Load " + d.load_id : d.carrier_id ? "Carrier #" + d.carrier_id : "—"}</Td>
                  <Td>{d.expiry_date
                    ? <Pill tone={d.expired ? "red" : (d.expiry_days_left <= 14 ? "amber" : "green")}>{d.expiry_date}</Pill>
                    : <span className="text-zinc-600">—</span>}</Td>
                  <Td className="text-xs text-zinc-500">{d.uploaded_at}</Td>
                  <Td><Btn small tone="ghost" onClick={() => grab(d)}><Download className="h-3.5 w-3.5" />Get</Btn></Td>
                </tr>
              ))}
              {docs.length === 0 ? <tr><Td className="py-4 text-zinc-500">No documents yet — upload the first RateCon above.</Td></tr> : null}
            </tbody>
          </table>
        </div>
      </Card>
      {msg ? <div className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-300">{msg}</div> : null}
    </div>
  );
}

const SCRIPTS = [
  ["scraper", "FMCSA scraper", "Full registry snapshot + diff → new leads"],
  ["scheduler", "Follow-up scheduler", "Send new emails, day-3 bumps, mark replies/cold, auto-qualify"],
  ["profiles", "Profile manager", "Sync carrier profiles from reply emails"],
];

function Jobs({ demo }) {
  const [jobs, setJobs] = useState(demo ? DEMO.jobs : []);
  const [open, setOpen] = useState(null);   // {id, log, status}
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    if (demo) return;
    try { setJobs(await api("/api/jobs")); } catch (e) { setMsg(e.message); }
  }, [demo]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (demo) return;
    const t = setInterval(async () => {
      await load();
      if (open) { try { setOpen(await api("/api/jobs/" + open.id)); } catch (e) {} }
    }, 4000);
    return () => clearInterval(t);
  }, [demo, load, open]);

  const run = async (s) => {
    if (demo) { setMsg("Demo mode — scripts run only with the backend."); return; }
    try {
      const r = await api("/api/jobs/" + s, { method: "POST" });
      setMsg(`Started ${s} — job #${r.job_id}. Log updates every 4 s.`);
      setOpen(await api("/api/jobs/" + r.job_id)); await load();
    } catch (e) { setMsg(e.message); }
  };
  const show = async (j) => {
    if (demo) { setOpen({ id: j.id, script: j.script, status: j.status, log: "Demo log — connect the backend to see real script output." }); return; }
    try { setOpen(await api("/api/jobs/" + j.id)); } catch (e) { setMsg(e.message); }
  };
  const tone = (s) => s === "done" ? "green" : s === "error" ? "red" : "amber";

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {SCRIPTS.map(([key, name, sub]) => (
          <Card key={key} className="p-4">
            <div className="text-sm font-semibold text-zinc-100">{name}</div>
            <div className="mb-3 mt-1 text-xs text-zinc-500">{sub}</div>
            <Btn small onClick={() => run(key)}><Play className="h-3.5 w-3.5" />Run now</Btn>
          </Card>
        ))}
      </div>
      <Card>
        <Head icon={Clock} title="Job history" sub="Last 50 runs — click a row for its full log" />
        <div className="divide-y divide-zinc-800">
          {jobs.map((j) => (
            <button key={j.id} onClick={() => show(j)} className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-zinc-800/50">
              <div className="text-sm text-zinc-200">#{j.id} · {j.script}</div>
              <div className="flex items-center gap-3">
                <span className="text-xs text-zinc-500">{j.started_at}</span>
                <Pill tone={tone(j.status)}>{j.status}</Pill>
              </div>
            </button>
          ))}
          {jobs.length === 0 ? <div className="px-4 py-4 text-sm text-zinc-500">No jobs yet.</div> : null}
        </div>
      </Card>
      {open ? (
        <Card>
          <Head icon={ShieldCheck} title={"Job #" + open.id + " log — " + (open.script || "")} sub={"status: " + open.status}
            right={<Btn small tone="ghost" onClick={() => setOpen(null)}>Close</Btn>} />
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap px-4 py-3 text-xs leading-relaxed text-zinc-300">{open.log || "(running… output appears when the script finishes)"}</pre>
        </Card>
      ) : null}
      {msg ? <div className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-300">{msg}</div> : null}
    </div>
  );
}

export default function Live() {
  const [user, setUser] = useState(() => {
    const sess = getSession();
    if (!sess) return null;
    TOKEN = sess.token;
    return { token: sess.token, username: sess.username || "", role: sess.role || "" };
  });
  const [demo, setDemo] = useState(false);
  const [tab, setTab] = useState("commissions");
  const logout = async () => {
    if (!demo && TOKEN) { try { await api("/api/logout", { method: "POST" }); } catch (e) {} }
    TOKEN = null; clearSession(); setUser(null); setDemo(false);
  };
  if (!user && !demo) return <Login onLogin={(r) => { setSession(r); setUser(r); }} onDemo={() => setDemo(true)} />;
  const tabs = [["commissions", "Commissions", DollarSign], ["documents", "Documents", FileText], ["jobs", "Jobs", Play]];
  return (
    <div className="min-h-screen bg-zinc-950 p-4 text-zinc-200 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Truck className="h-5 w-5 text-amber-400" />
            <span className="text-lg font-bold text-zinc-100">Dispatch Desk — Live</span>
            {demo ? <Pill tone="amber">DEMO — sample data</Pill>
              : <Pill tone="green"><CheckCircle2 className="h-3 w-3" />{user.username} · {user.role}</Pill>}
          </div>
          <Btn small tone="ghost" onClick={logout}><LogOut className="h-3.5 w-3.5" />Sign out</Btn>
        </div>
        <div className="flex gap-1.5 border-b border-zinc-800 pb-2">
          {tabs.map(([key, label, I]) => (
            <button key={key} onClick={() => setTab(key)}
              className={"inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium " +
                (tab === key ? "bg-amber-500/15 text-amber-400" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200")}>
              <I className="h-4 w-4" />{label}
            </button>
          ))}
        </div>
        {tab === "commissions" ? <Commissions demo={demo} /> : tab === "documents" ? <Documents demo={demo} /> : <Jobs demo={demo} />}
      </div>
    </div>
  );
}
