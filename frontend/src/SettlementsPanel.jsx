import { useState } from "react";
import { ChevronLeft, ChevronRight, Download, Plus, Printer, RefreshCw, Settings2, Trash2, Wand2 } from "lucide-react";
import { api, download, usd, num, mondayOf, addDays, DEMO } from "./lib/api.js";
import { getSession } from "./session.js";
import {
  Banner, Btn, Card, CardHead, Empty, Field, Modal, Page, Pill, SignInGate, Spinner, Stat, Td, Th, inputCls, useLoad,
} from "./lib/ui.jsx";

const STATUS_TONE = { draft: "amber", approved: "blue", paid: "green" };
const KIND_LABEL = { load: "Load", deduction: "Deduction", advance: "Advance", reimbursement: "Reimbursement" };

function weekLabel(ws) {
  const end = addDays(ws, 6);
  const f = (iso) => new Date(iso + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${f(ws)} – ${f(end)}`;
}

export default function SettlementsPanel() {
  return (
    <SignInGate>
      <Settlements />
    </SignInGate>
  );
}

function Settlements() {
  const isAdmin = getSession()?.role === "admin";
  const [week, setWeek] = useState(mondayOf(addDaysDate(new Date(), -7)));
  const [msg, setMsg] = useState({ kind: "", text: "" });
  const [openId, setOpenId] = useState(null);
  const [showProfiles, setShowProfiles] = useState(false);
  const [busy, setBusy] = useState(false);

  const list = useLoad(() => api(`/api/settlements?week_start=${week}`), [week]);
  const unsettled = useLoad(() => api(`/api/settlements/unsettled?week_start=${week}`), [week]);

  const reloadAll = () => {
    list.reload();
    unsettled.reload();
  };

  const generate = async () => {
    setBusy(true);
    try {
      const r = await api("/api/settlements/generate", { method: "POST", json: { week_start: week } });
      const parts = [`${r.created.length} created`, `${r.updated.length} refreshed`];
      if (r.skipped.length) parts.push("skipped: " + r.skipped.map((s) => `${s.unit} (${s.reason})`).join(", "));
      setMsg({ kind: "ok", text: "Settlements generated — " + parts.join(" · ") });
      reloadAll();
    } catch (e) {
      setMsg({ kind: "error", text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const rows = list.data?.settlements || [];
  const summary = list.data?.summary || {};

  return (
    <Page
      title="Driver settlements"
      subtitle="Weekly driver pay built from delivered loads, with deductions, advances and reimbursements."
      actions={
        <>
          <div className="flex items-center rounded-lg border border-zinc-700">
            <button className="px-2 py-2 text-zinc-400 hover:text-zinc-100" onClick={() => setWeek(addDays(week, -7))} aria-label="Previous week">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <input type="date" value={week} onChange={(e) => e.target.value && setWeek(mondayOf(new Date(e.target.value + "T00:00:00")))}
              className="bg-transparent px-1 text-sm text-zinc-200 focus:outline-none" aria-label="Week" />
            <button className="px-2 py-2 text-zinc-400 hover:text-zinc-100" onClick={() => setWeek(addDays(week, 7))} aria-label="Next week">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          <Btn tone="ghost" onClick={() => setShowProfiles(true)}><Settings2 className="h-4 w-4" /> Pay profiles</Btn>
          <Btn onClick={generate} disabled={busy}><Wand2 className="h-4 w-4" /> {busy ? "Generating…" : "Generate week"}</Btn>
        </>
      }
    >
      <Banner kind={msg.kind === "ok" ? "ok" : "error"} onClose={() => setMsg({ kind: "", text: "" })}>{msg.text}</Banner>
      <Banner>{list.error}</Banner>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label={"Week of " + weekLabel(week)} value={`${rows.length} driver${rows.length === 1 ? "" : "s"}`} />
        <Stat label="Draft (to review)" value={usd(summary.draft)} tone="amber" />
        <Stat label="Approved (to pay)" value={usd(summary.approved)} />
        <Stat label="Paid" value={usd(summary.paid)} tone="green" />
      </div>

      {unsettled.data?.length ? (
        <div className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-amber-300">
          {unsettled.data.length} delivered load{unsettled.data.length === 1 ? "" : "s"} this week not on a settlement yet
          ({unsettled.data.map((l) => `${l.id} · truck ${l.truck_unit}`).join(", ")}). Click <b>Generate week</b>; trucks
          without a pay profile are skipped.
        </div>
      ) : null}

      <Card>
        <CardHead title="Settlements" sub="Open one to add advances, fuel or lumper reimbursements before approval."
          right={<Btn small tone="ghost" onClick={reloadAll}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Btn>} />
        {list.loading && !list.data ? <Empty><Spinner /></Empty> : rows.length === 0 ? (
          <Empty>No settlements for this week yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr><Th>Truck</Th><Th>Driver</Th><Th>Pay basis</Th><Th right>Loads</Th><Th right>Miles</Th>
                <Th right>Gross</Th><Th right>Deductions</Th><Th right>Net pay</Th><Th>Status</Th></tr></thead>
              <tbody className="divide-y divide-zinc-800">
                {rows.map((s) => (
                  <tr key={s.id} className="cursor-pointer hover:bg-zinc-800/40" onClick={() => setOpenId(s.id)}>
                    <Td className="font-medium text-zinc-100">{s.unit}</Td>
                    <Td>{s.driver || "—"}</Td>
                    <Td className="text-zinc-500">{s.pay_basis}</Td>
                    <Td right>{s.load_count}</Td>
                    <Td right>{num(s.miles)}</Td>
                    <Td right>{usd(s.gross + s.reimbursements)}</Td>
                    <Td right className="text-red-300">{s.deductions ? "−" + usd(s.deductions) : "—"}</Td>
                    <Td right className="font-semibold text-zinc-100">{usd(s.net)}</Td>
                    <Td><Pill tone={STATUS_TONE[s.status]}>{s.status}</Pill></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {openId ? <SettlementDetail id={openId} isAdmin={isAdmin} onClose={() => setOpenId(null)} onChanged={reloadAll} /> : null}
      {showProfiles ? <ProfilesModal isAdmin={isAdmin} onClose={() => setShowProfiles(false)} /> : null}
    </Page>
  );
}

function addDaysDate(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

function SettlementDetail({ id, isAdmin, onClose, onChanged }) {
  const s = useLoad(() => api(`/api/settlements/${id}`), [id]);
  const [line, setLine] = useState({ kind: "advance", description: "", amount: "" });
  const [err, setErr] = useState("");
  const [payRef, setPayRef] = useState("");

  const act = async (fn) => {
    setErr("");
    try {
      await fn();
      s.reload();
      onChanged();
    } catch (e) {
      setErr(e.message);
    }
  };

  const d = s.data;
  const draft = d?.status === "draft";

  return (
    <Modal wide title={d ? `Settlement #${d.id} · truck ${d.unit} · week of ${d.week_start}` : "Settlement"} onClose={onClose}>
      {!d ? <Empty>{s.error || <Spinner />}</Empty> : (
        <div className="print-area">
          <Banner onClose={() => setErr("")}>{err}</Banner>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-zinc-100">{d.driver || "No driver name"}</span>
            <span className="text-zinc-600">·</span>
            <span className="text-zinc-400">{d.pay_basis}</span>
            <Pill tone={STATUS_TONE[d.status]}>{d.status}</Pill>
            {d.approved_by ? <span className="text-xs text-zinc-500">approved by {d.approved_by}</span> : null}
            {d.paid_ref ? <span className="text-xs text-zinc-500">· paid ref {d.paid_ref}</span> : null}
          </div>

          <table className="w-full">
            <thead><tr><Th>Type</Th><Th>Load</Th><Th>Description</Th><Th right>Paid miles</Th><Th right>Amount</Th><Th /></tr></thead>
            <tbody className="divide-y divide-zinc-800">
              {d.lines.map((l) => (
                <tr key={l.id}>
                  <Td>{KIND_LABEL[l.kind]}{l.auto ? "" : <span className="ml-1 text-[10px] text-zinc-600">manual</span>}</Td>
                  <Td>{l.load_id || ""}</Td>
                  <Td>{l.description}</Td>
                  <Td right>{l.kind === "load" ? num(l.miles) : ""}</Td>
                  <Td right className={l.amount < 0 ? "text-red-300" : "text-zinc-100"}>{usd(l.amount)}</Td>
                  <Td right>
                    {draft ? (
                      <button aria-label="Remove line" className="text-zinc-600 hover:text-red-400"
                        onClick={() => act(() => api(`/api/settlements/${id}/lines/${l.id}`, { method: "DELETE" }))}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-zinc-700">
              <tr><Td /><Td /><Td className="text-zinc-500">Gross (loads)</Td><Td right>{num(d.miles)}</Td><Td right>{usd(d.gross)}</Td><Td /></tr>
              <tr><Td /><Td /><Td className="text-zinc-500">Reimbursements</Td><Td /><Td right>{usd(d.reimbursements)}</Td><Td /></tr>
              <tr><Td /><Td /><Td className="text-zinc-500">Deductions & advances</Td><Td /><Td right className="text-red-300">−{usd(d.deductions)}</Td><Td /></tr>
              <tr><Td /><Td /><Td className="font-semibold text-zinc-100">Net pay</Td><Td /><Td right className="text-base font-semibold text-emerald-400">{usd(d.net)}</Td><Td /></tr>
            </tfoot>
          </table>

          {draft ? (
            <form className="no-print mt-4 grid grid-cols-1 gap-2 rounded-lg border border-zinc-800 p-3 md:grid-cols-[150px_1fr_120px_auto]"
              onSubmit={(e) => {
                e.preventDefault();
                act(async () => {
                  await api(`/api/settlements/${id}/lines`, { method: "POST", json: { ...line, amount: Number(line.amount) } });
                  setLine({ ...line, description: "", amount: "" });
                });
              }}>
              <select className={inputCls} value={line.kind} onChange={(e) => setLine({ ...line, kind: e.target.value })}>
                <option value="advance">Advance (−)</option>
                <option value="deduction">Deduction (−)</option>
                <option value="reimbursement">Reimbursement (+)</option>
              </select>
              <input className={inputCls} placeholder="Description, e.g. Fuel advance 12/09" value={line.description}
                onChange={(e) => setLine({ ...line, description: e.target.value })} />
              <input className={inputCls} type="number" min="0.01" step="0.01" placeholder="Amount" value={line.amount}
                onChange={(e) => setLine({ ...line, amount: e.target.value })} />
              <Btn type="submit" disabled={!line.description || !(Number(line.amount) > 0)}><Plus className="h-4 w-4" /> Add</Btn>
            </form>
          ) : null}

          <div className="no-print mt-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2">
{DEMO ? null : (<>
              <Btn tone="ghost" small onClick={() => download(`/api/settlements/${id}/statement.csv`, `settlement_${d.unit}_${d.week_start}.csv`).catch((e) => setErr(e.message))}>
                <Download className="h-3.5 w-3.5" /> CSV
              </Btn>
              <Btn tone="ghost" small onClick={() => window.print()}><Printer className="h-3.5 w-3.5" /> Print statement</Btn>
              </>)}
              {draft ? (
                <Btn tone="red" small onClick={() => confirm("Delete this draft settlement?") &&
                  act(async () => { await api(`/api/settlements/${id}`, { method: "DELETE" }); onClose(); })}>
                  <Trash2 className="h-3.5 w-3.5" /> Delete draft
                </Btn>
              ) : null}
            </div>
            {isAdmin ? (
              <div className="flex items-center gap-2">
                {draft ? <Btn onClick={() => act(() => api(`/api/settlements/${id}/approve`, { method: "POST" }))}>Approve</Btn> : null}
                {d.status === "approved" ? (
                  <>
                    <Btn tone="ghost" onClick={() => act(() => api(`/api/settlements/${id}/reopen`, { method: "POST" }))}>Reopen</Btn>
                    <input className={inputCls + " w-40"} placeholder="Payment ref (ACH #)" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
                    <Btn tone="green" onClick={() => act(() => api(`/api/settlements/${id}/pay`, { method: "POST", json: { reference: payRef || null } }))}>Mark paid</Btn>
                  </>
                ) : null}
              </div>
            ) : (
              <span className="text-xs text-zinc-500">An admin approves and pays settlements.</span>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function ProfilesModal({ isAdmin, onClose }) {
  const p = useLoad(() => api("/api/settlements/profiles"), []);
  const [editing, setEditing] = useState(null);
  const [err, setErr] = useState("");

  const save = async () => {
    setErr("");
    try {
      await api(`/api/settlements/profiles/${encodeURIComponent(editing.unit)}`, {
        method: "PUT",
        json: {
          driver: editing.driver || null,
          pay_type: editing.pay_type,
          pay_rate: Number(editing.pay_rate),
          pay_deadhead: !!editing.pay_deadhead,
          weekly_deductions: editing.weekly_deductions
            .filter((x) => x.description && Number(x.amount) > 0)
            .map((x) => ({ description: x.description, amount: Number(x.amount) })),
        },
      });
      setEditing(null);
      p.reload();
    } catch (e) {
      setErr(e.message);
    }
  };

  const startEdit = (row) =>
    setEditing({
      unit: row.unit,
      driver: row.profile?.driver || row.truck_driver || "",
      pay_type: row.profile?.pay_type || "per_mile",
      pay_rate: row.profile?.pay_rate ?? 0.6,
      pay_deadhead: row.profile?.pay_deadhead || false,
      weekly_deductions: row.profile?.weekly_deductions?.map((x) => ({ ...x })) || [],
    });

  return (
    <Modal wide title="Driver pay profiles" onClose={onClose}>
      <Banner onClose={() => setErr("")}>{err || p.error}</Banner>
      {!isAdmin ? <div className="mb-3 text-xs text-zinc-500">Only an admin can change pay profiles.</div> : null}
      {editing ? (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <Field label="Truck"><input className={inputCls} value={editing.unit} disabled /></Field>
            <Field label="Driver name"><input className={inputCls} value={editing.driver} onChange={(e) => setEditing({ ...editing, driver: e.target.value })} /></Field>
            <Field label="Pay type">
              <select className={inputCls} value={editing.pay_type} onChange={(e) => setEditing({ ...editing, pay_type: e.target.value })}>
                <option value="per_mile">Per mile</option>
                <option value="percent">% of linehaul</option>
                <option value="per_load">Flat per load</option>
              </select>
            </Field>
            <Field label={editing.pay_type === "per_mile" ? "$ per mile" : editing.pay_type === "percent" ? "Percent" : "$ per load"}>
              <input className={inputCls} type="number" step="0.01" min="0" value={editing.pay_rate} onChange={(e) => setEditing({ ...editing, pay_rate: e.target.value })} />
            </Field>
          </div>
          {editing.pay_type === "per_mile" ? (
            <label className="flex items-center gap-2 text-sm text-zinc-300">
              <input type="checkbox" checked={editing.pay_deadhead} onChange={(e) => setEditing({ ...editing, pay_deadhead: e.target.checked })} />
              Pay deadhead miles too
            </label>
          ) : null}
          <div>
            <div className="mb-1 text-xs font-medium text-zinc-400">Recurring weekly deductions (insurance, ELD, truck lease, escrow…)</div>
            {editing.weekly_deductions.map((x, i) => (
              <div key={i} className="mb-2 flex gap-2">
                <input className={inputCls} placeholder="Description" value={x.description}
                  onChange={(e) => { const w = [...editing.weekly_deductions]; w[i] = { ...x, description: e.target.value }; setEditing({ ...editing, weekly_deductions: w }); }} />
                <input className={inputCls + " w-32"} type="number" min="0" step="0.01" placeholder="Amount" value={x.amount}
                  onChange={(e) => { const w = [...editing.weekly_deductions]; w[i] = { ...x, amount: e.target.value }; setEditing({ ...editing, weekly_deductions: w }); }} />
                <Btn tone="ghost" small type="button" aria-label="Remove deduction"
                  onClick={() => setEditing({ ...editing, weekly_deductions: editing.weekly_deductions.filter((_, j) => j !== i) })}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Btn>
              </div>
            ))}
            <Btn tone="ghost" small type="button" onClick={() => setEditing({ ...editing, weekly_deductions: [...editing.weekly_deductions, { description: "", amount: "" }] })}>
              <Plus className="h-3.5 w-3.5" /> Add deduction
            </Btn>
          </div>
          <div className="flex justify-end gap-2">
            <Btn tone="ghost" onClick={() => setEditing(null)}>Cancel</Btn>
            <Btn onClick={save} disabled={!(Number(editing.pay_rate) > 0)}>Save profile</Btn>
          </div>
        </div>
      ) : (
        <table className="w-full">
          <thead><tr><Th>Truck</Th><Th>Driver</Th><Th>Pay</Th><Th>Weekly deductions</Th><Th /></tr></thead>
          <tbody className="divide-y divide-zinc-800">
            {(p.data || []).map((row) => (
              <tr key={row.unit}>
                <Td className="font-medium text-zinc-100">{row.unit}</Td>
                <Td>{row.profile?.driver || row.truck_driver || "—"}</Td>
                <Td>{row.profile ? row.profile.pay_basis : <Pill tone="amber">not set</Pill>}</Td>
                <Td className="text-zinc-500">
                  {row.profile?.weekly_deductions?.length
                    ? row.profile.weekly_deductions.map((x) => `${x.description} ${usd(x.amount)}`).join(", ")
                    : "—"}
                </Td>
                <Td right>{isAdmin ? <Btn small tone="ghost" onClick={() => startEdit(row)}>Edit</Btn> : null}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}
