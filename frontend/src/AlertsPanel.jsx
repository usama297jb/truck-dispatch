import { useMemo, useState } from "react";
import { AlertOctagon, AlertTriangle, BellOff, Info, RefreshCw } from "lucide-react";
import { api } from "./lib/api.js";
import { Banner, Btn, Card, Empty, Page, Pill, SignInGate, Spinner, Stat, useLoad } from "./lib/ui.jsx";

const SEV = {
  critical: { Icon: AlertOctagon, color: "text-red-400", tone: "red" },
  warning: { Icon: AlertTriangle, color: "text-amber-400", tone: "amber" },
  info: { Icon: Info, color: "text-sky-400", tone: "blue" },
};
const CATEGORIES = ["all", "maintenance", "compliance", "operations", "billing", "payroll"];

export default function AlertsPanel({ onNavigate }) {
  return (
    <SignInGate>
      <Alerts onNavigate={onNavigate} />
    </SignInGate>
  );
}

function Alerts({ onNavigate }) {
  const feed = useLoad(() => api("/api/alerts"), []);
  const [cat, setCat] = useState("all");
  const [err, setErr] = useState("");

  const items = feed.data?.alerts || [];
  const shown = useMemo(() => (cat === "all" ? items : items.filter((a) => a.category === cat)), [items, cat]);
  const counts = feed.data?.counts || {};

  const snooze = async (key, days) => {
    try {
      await api(`/api/alerts/${encodeURIComponent(key)}/snooze`, { method: "POST", json: { days } });
      feed.reload();
      window.dispatchEvent(new Event("dd:alerts-changed"));
    } catch (e) {
      setErr(e.message);
    }
  };

  return (
    <Page
      title="Alerts"
      subtitle="Everything that needs attention across maintenance, paperwork, billing, payroll and operations."
      actions={
        <>
          <Btn tone="ghost" onClick={() => api("/api/alerts/snoozes", { method: "DELETE" }).then(feed.reload, (e) => setErr(e.message))}>
            Show snoozed again
          </Btn>
          <Btn tone="ghost" onClick={feed.reload}><RefreshCw className="h-4 w-4" /> Refresh</Btn>
        </>
      }
    >
      <Banner onClose={() => setErr("")}>{err || feed.error}</Banner>
      <div className="mb-4 grid grid-cols-3 gap-3">
        <Stat label="Critical" value={counts.critical ?? "—"} tone="red" />
        <Stat label="Warnings" value={counts.warning ?? "—"} tone="amber" />
        <Stat label="Info" value={counts.info ?? "—"} />
      </div>
      <div className="mb-3 flex flex-wrap gap-1">
        {CATEGORIES.map((c) => {
          const n = c === "all" ? items.length : items.filter((a) => a.category === c).length;
          return (
            <button key={c} onClick={() => setCat(c)}
              className={"rounded-full border px-3 py-1 text-xs capitalize " +
                (cat === c ? "border-amber-500 bg-amber-500/10 text-amber-300" : "border-zinc-700 text-zinc-400 hover:text-zinc-200")}>
              {c} {n ? <span className="opacity-70">({n})</span> : null}
            </button>
          );
        })}
      </div>
      <Card>
        {feed.loading && !feed.data ? <Empty><Spinner /></Empty> : shown.length === 0 ? (
          <Empty>Nothing needs attention here. 🎉</Empty>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {shown.map((a) => {
              const s = SEV[a.severity];
              return (
                <li key={a.key} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <s.Icon className={"h-5 w-5 shrink-0 " + s.color} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-zinc-100">{a.title}</div>
                    {a.detail ? <div className="text-xs text-zinc-500">{a.detail}</div> : null}
                  </div>
                  <Pill tone={s.tone}>{a.category}</Pill>
                  {onNavigate && a.view ? <Btn small tone="ghost" onClick={() => onNavigate(a.view)}>Open</Btn> : null}
                  <Btn small tone="ghost" onClick={() => snooze(a.key, 1)} title="Hide for 1 day"><BellOff className="h-3.5 w-3.5" /> 1d</Btn>
                  <Btn small tone="ghost" onClick={() => snooze(a.key, 7)} title="Hide for 7 days">7d</Btn>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </Page>
  );
}
