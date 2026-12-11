import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.jsx";
import Live from "./Live.jsx";

function Root() {
  const [view, setView] = useState(location.hash === "#demo" ? "demo" : "live");
  const toggle = () => {
    const next = view === "live" ? "demo" : "live";
    location.hash = next;
    setView(next);
  };
  return (
    <>
      <button onClick={toggle} style={{ position: "fixed", bottom: 8, right: 8, zIndex: 9999, padding: "6px 10px", borderRadius: 6, background: "#111", color: "#fff", fontSize: 12 }}>
        {view === "live" ? "Open full UI (demo)" : "Open live backend UI"}
      </button>
      {view === "live" ? <Live /> : <App />}
    </>
  );
}

createRoot(document.getElementById("root")).render(<Root />);
