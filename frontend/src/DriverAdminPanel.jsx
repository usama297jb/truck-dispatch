import { useCallback, useEffect, useState } from "react";
import { Truck, Copy, Eye, CheckCircle2, RefreshCw, KeyRound, Smartphone } from "lucide-react";
import { getToken } from "./session.js";

const API = import.meta.env.VITE_API_URL ?? "";

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(value) {
  if (!value) return "—";
  return String(value).replace("T", " ");
}

function safeToken() {
  try {
    return getToken();
  } catch {
    return null;
  }
}

export default function DriverAdminPanel() {
  const [token] = useState(safeToken);
  const [unauthorized, setUnauthorized] = useState(false);
  const [access, setAccess] = useState([]);
  const [pods, setPods] = useState([]);
  const [loadFilter, setLoadFilter] = useState("");
  const [issued, setIssued] = useState(null);
  const [confirmDisable, setConfirmDisable] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const api = useCallback(
    async (path, options = {}) => {
      const headers = { ...(options.headers || {}) };
      if (token) headers["Authorization"] = `Bearer ${token}`;
      if (options.body && !(options.body instanceof FormData)) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetch(API + path, { ...options, headers });
      if (res.status === 401) {
        setUnauthorized(true);
        throw new Error("unauthorized");
      }
      return res;
    },
    [token]
  );

  const loadAccess = useCallback(async () => {
    try {
      const res = await api("/api/driver-admin/access");
      if (!res.ok) return;
      setAccess(await res.json());
    } catch {
      /* handled by api() */
    }
  }, [api]);

  const loadPods = useCallback(
    async (loadId) => {
      try {
        const qs = loadId ? `?load_id=${encodeURIComponent(loadId)}` : "";
        const res = await api(`/api/driver-admin/pods${qs}`);
        if (!res.ok) return;
        setPods(await res.json());
      } catch {
        /* handled by api() */
      }
    },
    [api]
  );

  useEffect(() => {
    if (!token) return;
    loadAccess();
    loadPods("");
  }, [token, loadAccess, loadPods]);

  async function createPin(unit) {
    setError("");
    setBusy(true);
    try {
      const res = await api(`/api/driver-admin/access/${encodeURIComponent(unit)}`, {
        method: "POST",
      });
      if (!res.ok) {
        setError("Could not create the PIN. Try again.");
        return;
      }
      const data = await res.json();
      setIssued({ unit: data.unit, pin: data.pin });
      setCopied(false);
      await loadAccess();
    } catch {
      setError("Could not create the PIN. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function disableAccess(unit) {
    setError("");
    try {
      const res = await api(
        `/api/driver-admin/access/${encodeURIComponent(unit)}/disable`,
        { method: "POST" }
      );
      if (!res.ok) {
        setError("Could not disable access.");
        return;
      }
      setConfirmDisable(null);
      setIssued((current) => (current && current.unit === unit ? null : current));
      await loadAccess();
    } catch {
      setError("Could not disable access.");
    }
  }

  async function verifyPod(id) {
    try {
      const res = await api(`/api/driver-admin/pods/${id}/verify`, { method: "POST" });
      if (!res.ok) return;
      await loadPods(loadFilter.trim());
    } catch {
      /* ignore */
    }
  }

  async function viewPod(id) {
    try {
      const res = await api(`/api/driver-admin/pods/${id}/file`);
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      setError("Could not open the document.");
    }
  }

  async function copyPin(pin) {
    try {
      await navigator.clipboard.writeText(pin);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Copy failed. Select the PIN manually.");
    }
  }

  if (!token || unauthorized) {
    return (
      <div className="min-h-[60vh] bg-neutral-950 flex items-center justify-center p-6">
        <div className="w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-900 p-8 text-center">
          <Truck className="h-10 w-10 text-amber-500 mx-auto mb-4" />
          <p className="text-neutral-200 font-semibold mb-5">
            Please sign in on the Panels tab
          </p>
          <button
            type="button"
            onClick={() => {
              window.location.hash = "#panels";
            }}
            className="min-h-[44px] px-5 rounded-lg bg-amber-500 text-neutral-950 font-bold"
          >
            Go to Panels
          </button>
        </div>
      </div>
    );
  }

  const driverLink = `${window.location.origin}/#driver`;

  return (
    <div className="bg-neutral-950 text-neutral-100 p-6 space-y-8">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-bold flex items-center gap-2">
          <Truck className="h-5 w-5 text-amber-500" />
          Driver Mobile
        </h1>
        <button
          type="button"
          onClick={() => {
            loadAccess();
            loadPods(loadFilter.trim());
          }}
          className="min-h-[40px] px-3 rounded-lg border border-neutral-800 bg-neutral-900 text-sm font-semibold flex items-center gap-2"
        >
          <RefreshCw className="h-4 w-4" />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm text-red-400">
          {error}
        </div>
      )}

      {issued && (
        <div className="rounded-2xl border border-amber-500/60 bg-amber-500/10 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-300">
            <KeyRound className="h-4 w-4" />
            New PIN for truck {issued.unit}
          </div>
          <div className="mt-3 flex items-center gap-3 flex-wrap">
            <span className="font-mono text-3xl font-bold tracking-[0.35em] text-amber-400">
              {issued.pin}
            </span>
            <button
              type="button"
              onClick={() => copyPin(issued.pin)}
              className="min-h-[40px] px-3 rounded-lg bg-amber-500 text-neutral-950 text-xs font-bold flex items-center gap-2"
            >
              <Copy className="h-4 w-4" />
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <div className="mt-3 flex items-center gap-2 text-xs text-neutral-400 break-all">
            <Smartphone className="h-4 w-4 text-neutral-500 shrink-0" />
            <a className="text-amber-400 underline" href={driverLink}>
              {driverLink}
            </a>
          </div>
          <div className="mt-1 text-xs text-neutral-500">
            This PIN is shown only once. Give it to the driver directly.
          </div>
          <button
            type="button"
            onClick={() => setIssued(null)}
            className="mt-3 text-xs font-semibold text-neutral-400 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <section>
        <h2 className="text-lg font-semibold mb-3">Driver access</h2>
        <div className="overflow-x-auto rounded-2xl border border-neutral-800 bg-neutral-900">
          <table className="min-w-full text-sm">
            <thead className="text-left text-neutral-400">
              <tr>
                <th className="px-4 py-3 font-semibold">Truck</th>
                <th className="px-4 py-3 font-semibold">Driver</th>
                <th className="px-4 py-3 font-semibold">PIN status</th>
                <th className="px-4 py-3 font-semibold">Locked</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800">
              {access.length === 0 && (
                <tr>
                  <td className="px-4 py-6 text-neutral-500" colSpan={5}>
                    No trucks found.
                  </td>
                </tr>
              )}
              {access.map((row) => (
                <tr key={row.unit}>
                  <td className="px-4 py-3 font-mono font-semibold text-neutral-100">
                    {row.unit}
                  </td>
                  <td className="px-4 py-3 text-neutral-300">{row.driver || "—"}</td>
                  <td className="px-4 py-3">
                    {row.has_pin ? (
                      row.active ? (
                        <span className="text-emerald-400 font-semibold">Active</span>
                      ) : (
                        <span className="text-neutral-400">Disabled</span>
                      )
                    ) : (
                      <span className="text-neutral-500">No PIN</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {row.locked_until ? (
                      <span className="rounded bg-red-500/15 px-2 py-0.5 text-xs font-semibold text-red-400">
                        Locked
                      </span>
                    ) : (
                      <span className="text-neutral-600">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => createPin(row.unit)}
                        disabled={busy}
                        className="min-h-[36px] px-3 rounded-lg bg-amber-500 text-neutral-950 text-xs font-bold disabled:opacity-50"
                      >
                        {row.has_pin ? "Reset PIN" : "Create PIN"}
                      </button>
                      {confirmDisable === row.unit ? (
                        <>
                          <button
                            type="button"
                            onClick={() => disableAccess(row.unit)}
                            className="min-h-[36px] px-3 rounded-lg bg-red-600 text-white text-xs font-bold"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDisable(null)}
                            className="min-h-[36px] px-3 rounded-lg bg-neutral-800 text-xs font-semibold"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDisable(row.unit)}
                          disabled={!row.has_pin}
                          className="min-h-[36px] px-3 rounded-lg bg-neutral-800 text-xs font-semibold disabled:opacity-40"
                        >
                          Disable
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold mb-3">Documents from drivers</h2>
        <div className="mb-3 flex items-center gap-2 flex-wrap">
          <input
            value={loadFilter}
            onChange={(e) => setLoadFilter(e.target.value)}
            placeholder="Filter by load id"
            className="min-h-[40px] w-56 rounded-lg border border-neutral-800 bg-neutral-900 px-3 text-sm text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
          />
          <button
            type="button"
            onClick={() => loadPods(loadFilter.trim())}
            className="min-h-[40px] px-3 rounded-lg bg-neutral-800 text-xs font-bold"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => {
              setLoadFilter("");
              loadPods("");
            }}
            className="min-h-[40px] px-3 rounded-lg bg-neutral-900 border border-neutral-800 text-xs font-semibold"
          >
            Clear
          </button>
        </div>
        <div className="overflow-x-auto rounded-2xl border border-neutral-800 bg-neutral-900">
          <table className="min-w-full text-sm">
            <thead className="text-left text-neutral-400">
              <tr>
                <th className="px-4 py-3 font-semibold">Load</th>
                <th className="px-4 py-3 font-semibold">Truck</th>
                <th className="px-4 py-3 font-semibold">Type</th>
                <th className="px-4 py-3 font-semibold">Time</th>
                <th className="px-4 py-3 font-semibold">Size</th>
                <th className="px-4 py-3 font-semibold">Verified</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800">
              {pods.length === 0 && (
                <tr>
                  <td className="px-4 py-6 text-neutral-500" colSpan={7}>
                    No documents uploaded.
                  </td>
                </tr>
              )}
              {pods.map((pod) => (
                <tr key={pod.id}>
                  <td className="px-4 py-3 font-mono text-neutral-200">{pod.load_id}</td>
                  <td className="px-4 py-3 font-mono text-neutral-300">{pod.truck_unit}</td>
                  <td className="px-4 py-3 uppercase text-xs font-bold text-neutral-300">
                    {pod.doc_type}
                  </td>
                  <td className="px-4 py-3 text-neutral-400">{formatTime(pod.uploaded_at)}</td>
                  <td className="px-4 py-3 text-neutral-400">{formatSize(pod.size)}</td>
                  <td className="px-4 py-3">
                    {pod.verified_by ? (
                      <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-400">
                        {pod.verified_by}
                      </span>
                    ) : (
                      <span className="text-neutral-600">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => viewPod(pod.id)}
                        className="min-h-[36px] px-3 rounded-lg bg-neutral-800 text-xs font-semibold flex items-center gap-1"
                      >
                        <Eye className="h-4 w-4" />
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => verifyPod(pod.id)}
                        disabled={Boolean(pod.verified_by)}
                        className="min-h-[36px] px-3 rounded-lg bg-amber-500 text-neutral-950 text-xs font-bold flex items-center gap-1 disabled:opacity-40"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Verify
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
