import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.jsx";
import Live from "./Live.jsx";
import SalesPanel from "./SalesPanel.jsx";
import NotesPanel from "./NotesPanel.jsx";
import PanelsApp from "./PanelsApp.jsx";
import ProfitPanel from "./ProfitPanel.jsx";

const VIEWS = [
  { id: "panels", label: "Panels" },
  { id: "live", label: "Live" },
  { id: "sales", label: "Sales Assist" },
  { id: "notes", label: "Notes" },
  { id: "demo", label: "Full UI (demo)" },
];

function Root() {
  const hashView = location.hash.slice(1).split("?")[0];
  const initial = VIEWS.some((v) => v.id === hashView) ? hashView : "live";
  const [view, setView] = useState(initial);
  const go = (id) => {
    location.hash = id;
    setView(id);
  };
  return (
    <>
      <div style={{ position: "fixed", bottom: 8, right: 8, zIndex: 9999, display: "flex", gap: 4 }}>
        {VIEWS.map((v) => (
          <button key={v.id} onClick={() => go(v.id)} style={{ padding: "6px 10px", borderRadius: 6, fontSize: 12, background: view === v.id ? "#f59e0b" : "#111", color: view === v.id ? "#111" : "#fff" }}>
            {v.label}
          </button>
        ))}
      </div>
      {view === "live" && <Live />}
      {view === "sales" && <SalesPanel />}
      {view === "panels" && <PanelsApp />}
      {view === "notes" && <NotesPanel />}
      {view === "profit" && <ProfitPanel />}
      {view === "demo" && <App />}
    </>
  );
}

createRoot(document.getElementById("root")).render(<Root />);
