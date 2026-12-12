import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { getToken, setSession } from "./session.js";
import { api, DEMO } from "./lib/api.js";

// Each screen loads on demand, so opening one screen doesn't download all of them.
const App = lazy(() => import("./App.jsx"));
const Live = lazy(() => import("./Live.jsx"));
const SalesPanel = lazy(() => import("./SalesPanel.jsx"));
const NotesPanel = lazy(() => import("./NotesPanel.jsx"));
const PanelsApp = lazy(() => import("./PanelsApp.jsx"));
const IftaPanel = lazy(() => import("./IftaPanel.jsx"));
const DriverAdminPanel = lazy(() => import("./DriverAdminPanel.jsx"));
const TrackingPanel = lazy(() => import("./TrackingPanel.jsx"));
const PublicTracking = lazy(() => import("./PublicTracking.jsx"));
const DriverApp = lazy(() => import("./DriverApp.jsx"));
const ProfitPanel = lazy(() => import("./ProfitPanel.jsx"));
const SettlementsPanel = lazy(() => import("./SettlementsPanel.jsx"));
const FleetPanel = lazy(() => import("./FleetPanel.jsx"));
const AlertsPanel = lazy(() => import("./AlertsPanel.jsx"));

// Every staff screen, grouped for the top navigation bar.
const VIEWS = [
  { id: "alerts", label: "Alerts", group: "Overview", C: AlertsPanel },
  { id: "panels", label: "Panels", group: "Overview", C: PanelsApp },
  { id: "live", label: "Live", group: "Overview", C: Live },
  { id: "tracking", label: "Tracking", group: "Operations", C: TrackingPanel },
  { id: "drivers", label: "Drivers", group: "Operations", C: DriverAdminPanel },
  { id: "fleet", label: "Fleet", group: "Operations", C: FleetPanel },
  { id: "profit", label: "Profit", group: "Money", C: ProfitPanel },
  { id: "settlements", label: "Settlements", group: "Money", C: SettlementsPanel },
  { id: "ifta", label: "IFTA", group: "Money", C: IftaPanel },
  { id: "sales", label: "Sales Assist", group: "Team", C: SalesPanel },
  { id: "notes", label: "Notes", group: "Team", C: NotesPanel },
  { id: "demo", label: "Full UI (demo)", group: "Team", C: App },
];
// The demo build only shows screens that work without the real server.
const DEMO_VIEWS = ["alerts", "fleet", "settlements", "demo"];
if (DEMO) VIEWS.splice(0, VIEWS.length, ...VIEWS.filter((v) => DEMO_VIEWS.includes(v.id)));
const GROUPS = [...new Set(VIEWS.map((v) => v.group))];

const Loading = () => (
  <div className="flex min-h-[50vh] items-center justify-center bg-zinc-950 text-sm text-zinc-500">Loading…</div>
);

function viewFromHash() {
  const id = location.hash.slice(1).split("?")[0];
  return VIEWS.some((v) => v.id === id) ? id : DEMO ? "alerts" : "live";
}

function useAlertCount() {
  const [count, setCount] = useState(null);
  const refresh = useCallback(() => {
    if (!getToken()) return setCount(null);
    api("/api/alerts")
      .then((r) => setCount({ total: r.total, critical: r.counts.critical }))
      .catch(() => setCount(null));
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 120000);
    const events = ["dd:signed-in", "dd:signed-out", "dd:alerts-changed", "focus"];
    events.forEach((e) => window.addEventListener(e, refresh));
    return () => {
      clearInterval(t);
      events.forEach((e) => window.removeEventListener(e, refresh));
    };
  }, [refresh]);
  return [count, refresh];
}

function NavBar({ view, go, alerts }) {
  const [open, setOpen] = useState(false);
  const current = VIEWS.find((v) => v.id === view);
  return (
    <nav className="sticky top-0 z-50 border-b border-zinc-800 bg-zinc-950/95 backdrop-blur print:hidden">
      <div className="mx-auto flex max-w-[1600px] items-center gap-4 px-3 py-1.5">
        <button onClick={() => go(DEMO ? "alerts" : "live")} className="shrink-0 text-sm font-bold tracking-tight text-amber-400">
          Dispatch Desk
        </button>
        {DEMO ? (
          <span className="hidden shrink-0 items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-300 sm:flex">
            Demo · sample data, kept only in this browser
            <button className="underline hover:text-amber-100" onClick={async () => {
              const m = await import("./demo/mockServer.js");
              m.resetDemo();
              location.reload();
            }}>Reset</button>
          </span>
        ) : null}
        <button className="ml-auto rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-300 md:hidden"
          onClick={() => setOpen(!open)} aria-expanded={open}>
          {current?.label || "Menu"} ▾
        </button>
        <div className={(open ? "flex" : "hidden") + " absolute left-0 right-0 top-full flex-col gap-2 border-b border-zinc-800 bg-zinc-950 p-3 md:static md:flex md:flex-1 md:flex-row md:items-center md:gap-4 md:border-0 md:p-0"}>
          {GROUPS.map((g) => (
            <div key={g} className="flex flex-wrap items-center gap-0.5">
              <span className="mr-1 hidden text-[10px] uppercase tracking-wider text-zinc-600 lg:inline">{g}</span>
              {VIEWS.filter((v) => v.group === g).map((v) => (
                <button key={v.id} onClick={() => { go(v.id); setOpen(false); }}
                  aria-current={view === v.id ? "page" : undefined}
                  className={"relative rounded-md px-2.5 py-1 text-xs transition-colors " +
                    (view === v.id ? "bg-amber-500 font-semibold text-zinc-950" : "text-zinc-300 hover:bg-zinc-800")}>
                  {v.label}
                  {v.id === "alerts" && alerts?.total ? (
                    <span className={"ml-1.5 rounded-full px-1.5 text-[10px] font-bold " +
                      (alerts.critical ? "bg-red-500 text-white" : "bg-zinc-700 text-zinc-100")}>
                      {alerts.total}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </nav>
  );
}

function Root() {
  const hash = location.hash.split("?")[0];
  if (hash === "#driver") return <Suspense fallback={<Loading />}><DriverApp /></Suspense>;
  if (hash.startsWith("#track/")) {
    return <Suspense fallback={<Loading />}><PublicTracking token={decodeURIComponent(location.hash.slice(7))} /></Suspense>;
  }
  return <Shell />;
}

function Shell() {
  const [view, setView] = useState(viewFromHash);
  const [alerts] = useAlertCount();
  const go = (id) => {
    if (location.hash.slice(1) !== id) location.hash = id;
    setView(id);
    window.scrollTo(0, 0);
  };
  useEffect(() => {
    const onHash = () => setView(viewFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const V = VIEWS.find((v) => v.id === view).C;
  return (
    <>
      <NavBar view={view} go={go} alerts={alerts} />
      <Suspense fallback={<Loading />}>
        {view === "alerts" ? <AlertsPanel onNavigate={go} /> : <V />}
      </Suspense>
    </>
  );
}

// A different tracking link (or the driver page) opened in the same tab must load fresh.
window.addEventListener("hashchange", (e) => {
  const special = (h) => h.startsWith("#track/") || h.split("?")[0] === "#driver";
  if (special(location.hash) || special(new URL(e.oldURL).hash)) location.reload();
});

function start() {
  createRoot(document.getElementById("root")).render(<Root />);
}

if (DEMO) {
  import("./demo/mockServer.js").then((m) => {
    m.installMockServer();
    setSession({ token: "demo", username: "admin", role: "admin" });
    window.confirm = () => true; // the hosted demo frame blocks confirm dialogs
    start();
  });
} else {
  start();
}
