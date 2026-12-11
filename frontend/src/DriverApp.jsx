import { useCallback, useEffect, useRef, useState } from "react";
import { Truck, LogOut, MapPin, Camera, Upload, AlertTriangle } from "lucide-react";

const API = import.meta.env.VITE_API_URL ?? "";
const TOKEN_KEY = "dd_driver";
const QUEUE_KEY = "dd_driver_queue";

const EVENTS = [
  { type: "at_pickup", label: "At pickup" },
  { type: "loaded", label: "Loaded" },
  { type: "in_transit", label: "In transit" },
  { type: "at_delivery", label: "At delivery" },
  { type: "delivered", label: "Delivered" },
  { type: "delay", label: "Delay" },
];

const EVENT_LABEL = EVENTS.reduce((acc, ev) => {
  acc[ev.type] = ev.label;
  return acc;
}, {});

function readQueue() {
  try {
    const raw = sessionStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(items) {
  try {
    sessionStorage.setItem(QUEUE_KEY, JSON.stringify(items));
  } catch {
    /* storage full or unavailable */
  }
}

function newId() {
  try {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
  } catch {
    /* ignore */
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function uploadDocument({ token, loadId, file, docType, note, onProgress }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API}/api/driver/loads/${encodeURIComponent(loadId)}/documents`);
    xhr.setRequestHeader("X-Driver-Token", token);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        let parsed = {};
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {
          parsed = {};
        }
        resolve(parsed);
        return;
      }
      let message = "Upload failed";
      if (xhr.status === 401) message = "Session expired";
      else if (xhr.status === 413) message = "File too large (max 8 MB)";
      else if (xhr.status === 415) message = "File type not allowed";
      const err = new Error(message);
      err.status = xhr.status;
      reject(err);
    };
    xhr.onerror = () => {
      const err = new Error("Network error while uploading");
      err.status = 0;
      reject(err);
    };
    const form = new FormData();
    form.append("file", file);
    form.append("doc_type", docType);
    if (note) form.append("note", note);
    xhr.send(form);
  });
}

function LoadDetail({ load, token, onBack, onSubmitStatus, onUnauthorized }) {
  const [pendingEvent, setPendingEvent] = useState(null);
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [geoBusy, setGeoBusy] = useState(false);
  const [docType, setDocType] = useState("pod");
  const [docNote, setDocNote] = useState("");
  const [progress, setProgress] = useState(null);
  const [docCount, setDocCount] = useState(0);
  const [docMessage, setDocMessage] = useState("");
  const fileRef = useRef(null);

  function pick(type) {
    setPendingEvent(type);
    setConfirming(false);
    setMessage("");
  }

  function useMyLocation() {
    if (!navigator.geolocation) {
      setMessage("Location is not available on this device.");
      return;
    }
    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocation(`${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`);
        setGeoBusy(false);
      },
      () => {
        setMessage("Could not read your location.");
        setGeoBusy(false);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  }

  async function send() {
    if (!pendingEvent || busy) return;
    if (pendingEvent === "delivered" && !confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    const result = await onSubmitStatus(load.id, pendingEvent, location, note);
    setBusy(false);
    setConfirming(false);
    if (result.ok) {
      setPendingEvent(null);
      setLocation("");
      setNote("");
      setMessage("Status sent.");
    } else if (result.queued) {
      setPendingEvent(null);
      setLocation("");
      setNote("");
      setMessage("Queued (offline)");
    } else {
      setMessage("Could not send the update. Try again.");
    }
  }

  async function onFile(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    setProgress(0);
    setDocMessage("");
    try {
      await uploadDocument({
        token,
        loadId: load.id,
        file,
        docType,
        note: docNote,
        onProgress: setProgress,
      });
      setDocCount((count) => count + 1);
      setDocMessage("Uploaded.");
      setDocNote("");
      if (fileRef.current) fileRef.current.value = "";
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized();
        return;
      }
      setDocMessage(err.message || "Upload failed");
    } finally {
      setProgress(null);
    }
  }

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="min-h-[48px] px-4 rounded-xl bg-neutral-900 border border-neutral-800 text-sm font-semibold"
      >
        ← All loads
      </button>

      <div className="bg-neutral-900 rounded-2xl p-4">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs text-neutral-400">{load.id}</span>
          <span className="text-xs font-bold uppercase tracking-wide text-amber-400">
            {load.status}
          </span>
        </div>
        <div className="mt-2 text-xl font-bold leading-tight">
          {load.origin} → {load.dest}
        </div>
        <div className="mt-1 text-sm text-neutral-400">
          {load.commodity || "—"}
          {load.weight ? ` · ${load.weight}` : ""}
        </div>
        <div className="mt-2 text-sm text-neutral-500">
          Latest:{" "}
          {load.latest_event
            ? `${EVENT_LABEL[load.latest_event.event_type] || load.latest_event.event_type}${
                load.latest_event.location_text ? ` · ${load.latest_event.location_text}` : ""
              }`
            : "No updates yet"}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {EVENTS.map((ev) => {
          const active = pendingEvent === ev.type;
          return (
            <button
              key={ev.type}
              type="button"
              onClick={() => pick(ev.type)}
              className={`min-h-[56px] rounded-xl px-3 text-base font-bold ${
                ev.type === "delivered" ? "col-span-2" : ""
              } ${active ? "bg-amber-500 text-neutral-950" : "bg-neutral-800 text-neutral-100"}`}
            >
              {ev.label}
            </button>
          );
        })}
      </div>

      {pendingEvent && (
        <div className="bg-neutral-900 rounded-2xl p-4 space-y-3">
          <div className="text-sm font-bold text-amber-400">
            {EVENT_LABEL[pendingEvent]}
          </div>
          <input
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            maxLength={120}
            placeholder="Location (optional)"
            className="w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-base text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
          />
          <button
            type="button"
            onClick={useMyLocation}
            disabled={geoBusy}
            className="w-full min-h-[56px] rounded-xl bg-neutral-800 text-base font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
          >
            <MapPin className="h-5 w-5 text-amber-500" />
            {geoBusy ? "Locating…" : "Use my location"}
          </button>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={300}
            rows={3}
            placeholder="Note (optional)"
            className="w-full rounded-xl bg-neutral-800 px-4 py-3 text-base text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
          />
          {confirming && (
            <div className="rounded-xl border border-amber-500/60 bg-amber-500/10 p-3 text-sm text-amber-300 flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <span>Confirm delivery? This marks the load delivered and frees your truck.</span>
            </div>
          )}
          <button
            type="button"
            onClick={send}
            disabled={busy}
            className={`w-full min-h-[56px] rounded-xl text-lg font-bold disabled:opacity-60 ${
              confirming ? "bg-red-500 text-white" : "bg-amber-500 text-neutral-950"
            }`}
          >
            {busy ? "Sending…" : confirming ? "Confirm delivered" : "Send update"}
          </button>
          <button
            type="button"
            onClick={() => {
              setPendingEvent(null);
              setConfirming(false);
            }}
            className="w-full min-h-[48px] rounded-xl bg-neutral-800 text-sm font-semibold"
          >
            Cancel
          </button>
        </div>
      )}

      {message && (
        <div className="rounded-xl border border-neutral-700 bg-neutral-900 px-4 py-3 text-sm text-neutral-300">
          {message}
        </div>
      )}

      <div className="bg-neutral-900 rounded-2xl p-4 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-neutral-200">
          <Camera className="h-5 w-5 text-amber-500" />
          Documents ({docCount} uploaded this session)
        </div>
        <select
          value={docType}
          onChange={(e) => setDocType(e.target.value)}
          className="w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-base text-neutral-100 outline-none focus:ring-2 focus:ring-amber-500"
        >
          <option value="pod">POD</option>
          <option value="bol">BOL</option>
          <option value="lumper">Lumper</option>
          <option value="other">Other</option>
        </select>
        <input
          value={docNote}
          onChange={(e) => setDocNote(e.target.value)}
          maxLength={300}
          placeholder="Note (optional)"
          className="w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-base text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
        />
        <label className="block">
          <span className="sr-only">Add POD or BOL</span>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,application/pdf"
            capture="environment"
            onChange={onFile}
            className="hidden"
          />
          <span className="w-full min-h-[56px] rounded-xl bg-neutral-800 text-base font-semibold flex items-center justify-center gap-2 cursor-pointer">
            <Upload className="h-5 w-5 text-amber-500" />
            Add POD / BOL photo
          </span>
        </label>
        {progress !== null && (
          <div className="h-3 w-full rounded-full bg-neutral-800 overflow-hidden">
            <div
              className="h-full bg-amber-500 transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
        )}
        {progress !== null && (
          <div className="text-xs text-neutral-400">Uploading… {progress}%</div>
        )}
        {docMessage && <div className="text-sm text-neutral-300">{docMessage}</div>}
      </div>
    </div>
  );
}

export default function DriverApp() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) || "");
  const [me, setMe] = useState(null);
  const [loads, setLoads] = useState([]);
  const [booting, setBooting] = useState(() => Boolean(sessionStorage.getItem(TOKEN_KEY)));
  const [truckInput, setTruckInput] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [loginError, setLoginError] = useState("");
  const [banner, setBanner] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [queue, setQueue] = useState(readQueue);

  const queueRef = useRef(queue);
  const flushingRef = useRef(false);

  useEffect(() => {
    queueRef.current = queue;
    writeQueue(queue);
  }, [queue]);

  const authFetch = useCallback(
    async (path, options = {}) => {
      const headers = { ...(options.headers || {}) };
      if (token) headers["X-Driver-Token"] = token;
      if (options.body && !(options.body instanceof FormData)) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetch(API + path, { ...options, headers });
      if (res.status === 401) {
        sessionStorage.removeItem(TOKEN_KEY);
        setToken("");
        setMe(null);
        setSelectedId(null);
        throw new Error("unauthorized");
      }
      return res;
    },
    [token]
  );

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const [meRes, loadsRes] = await Promise.all([
        authFetch("/api/driver/me"),
        authFetch("/api/driver/loads"),
      ]);
      if (meRes.ok) setMe(await meRes.json());
      if (loadsRes.ok) setLoads(await loadsRes.json());
    } catch {
      /* unauthorized already handled */
    } finally {
      setBooting(false);
    }
  }, [token, authFetch]);

  useEffect(() => {
    if (!token) {
      setBooting(false);
      return;
    }
    setBooting(true);
    refresh();
  }, [token, refresh]);

  const flushQueue = useCallback(async () => {
    if (!token || flushingRef.current) return;
    const pending = queueRef.current;
    if (!pending.length) return;
    flushingRef.current = true;
    const remaining = [];
    let sent = 0;
    try {
      for (let i = 0; i < pending.length; i += 1) {
        const item = pending[i];
        try {
          const res = await fetch(
            `${API}/api/driver/loads/${encodeURIComponent(item.load_id)}/status`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Driver-Token": token,
              },
              body: JSON.stringify(item.body),
            }
          );
          if (res.status === 401) {
            remaining.push(...pending.slice(i));
            sessionStorage.removeItem(TOKEN_KEY);
            setToken("");
            setMe(null);
            break;
          }
          if (res.ok) sent += 1;
          else remaining.push(item);
        } catch {
          remaining.push(item);
        }
      }
      setQueue(remaining);
      if (sent > 0) {
        setBanner(`Sent ${sent} queued update${sent > 1 ? "s" : ""}.`);
        refresh();
      }
    } finally {
      flushingRef.current = false;
    }
  }, [token, refresh]);

  useEffect(() => {
    if (!token) return undefined;
    const interval = setInterval(() => {
      flushQueue();
    }, 20000);
    const onOnline = () => {
      flushQueue();
    };
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(interval);
      window.removeEventListener("online", onOnline);
    };
  }, [token, flushQueue]);

  useEffect(() => {
    if (!banner) return undefined;
    const timer = setTimeout(() => setBanner(""), 4000);
    return () => clearTimeout(timer);
  }, [banner]);

  async function doLogin(event) {
    event.preventDefault();
    setLoginError("");
    const truck = truckInput.trim();
    const pin = pinInput.trim();
    if (!truck || pin.length !== 6) {
      setLoginError("Enter your truck number and 6-digit PIN.");
      return;
    }
    try {
      const res = await fetch(`${API}/api/driver/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ truck_unit: truck, pin }),
      });
      if (res.status === 423) {
        setLoginError("Too many attempts. Try again in 15 minutes.");
        return;
      }
      if (!res.ok) {
        setLoginError("Invalid truck or PIN.");
        return;
      }
      const data = await res.json();
      sessionStorage.setItem(TOKEN_KEY, data.token);
      setPinInput("");
      setToken(data.token);
      setBooting(true);
    } catch {
      setLoginError("Network error. Check your connection.");
    }
  }

  async function doLogout() {
    try {
      await authFetch("/api/driver/logout", { method: "POST" });
    } catch {
      /* ignore */
    }
    sessionStorage.removeItem(TOKEN_KEY);
    setToken("");
    setMe(null);
    setLoads([]);
    setSelectedId(null);
    setTruckInput("");
    setPinInput("");
  }

  async function submitStatus(loadId, eventType, location, note) {
    const body = { event_type: eventType };
    const loc = (location || "").trim();
    const nte = (note || "").trim();
    if (loc) body.location_text = loc.slice(0, 120);
    if (nte) body.note = nte.slice(0, 300);
    try {
      const res = await fetch(
        `${API}/api/driver/loads/${encodeURIComponent(loadId)}/status`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Driver-Token": token,
          },
          body: JSON.stringify(body),
        }
      );
      if (res.status === 401) {
        sessionStorage.removeItem(TOKEN_KEY);
        setToken("");
        setMe(null);
        setSelectedId(null);
        return { ok: false };
      }
      if (!res.ok) return { ok: false };
      await refresh();
      return { ok: true };
    } catch {
      setQueue((current) => [
        ...current,
        { id: newId(), load_id: loadId, body, queued_at: Date.now() },
      ]);
      return { ok: false, queued: true };
    }
  }

  function handleUnauthorized() {
    sessionStorage.removeItem(TOKEN_KEY);
    setToken("");
    setMe(null);
    setSelectedId(null);
  }

  if (booting) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-300 flex items-center justify-center text-lg">
        Loading…
      </div>
    );
  }

  if (!token || !me) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 px-5 py-10">
        <div className="mx-auto w-full max-w-md">
          <div className="flex items-center gap-3 mb-8">
            <Truck className="h-9 w-9 text-amber-500" />
            <div>
              <div className="text-xl font-bold leading-tight">Dispatch Desk</div>
              <div className="text-sm text-neutral-400 leading-tight">Driver companion</div>
            </div>
          </div>
          <form onSubmit={doLogin} className="bg-neutral-900 rounded-2xl p-5 space-y-4">
            <label className="block">
              <span className="text-sm font-semibold text-neutral-300">Truck number</span>
              <input
                value={truckInput}
                onChange={(e) => setTruckInput(e.target.value)}
                autoCapitalize="characters"
                autoComplete="off"
                placeholder="T1"
                className="mt-1 w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-lg text-neutral-100 placeholder-neutral-500 outline-none focus:ring-2 focus:ring-amber-500"
              />
            </label>
            <label className="block">
              <span className="text-sm font-semibold text-neutral-300">6-digit PIN</span>
              <input
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                autoComplete="one-time-code"
                placeholder="••••••"
                className="mt-1 w-full min-h-[56px] rounded-xl bg-neutral-800 px-4 text-2xl tracking-[0.4em] text-neutral-100 placeholder-neutral-600 outline-none focus:ring-2 focus:ring-amber-500"
              />
            </label>
            {loginError && (
              <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm font-semibold text-red-300">
                {loginError}
              </div>
            )}
            <button
              type="submit"
              className="w-full min-h-[56px] rounded-xl bg-amber-500 text-neutral-950 text-lg font-bold"
            >
              Sign in
            </button>
            <p className="text-xs text-neutral-500">
              Ask your dispatcher for a PIN if you do not have one.
            </p>
          </form>
        </div>
      </div>
    );
  }

  const selected = loads.find((load) => load.id === selectedId) || null;

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 pb-16">
      <header className="sticky top-0 z-10 bg-neutral-900 border-b border-neutral-800 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Truck className="h-6 w-6 text-amber-500" />
          <div>
            <div className="font-bold leading-tight">{me.truck_unit}</div>
            <div className="text-xs text-neutral-400 leading-tight">{me.driver || "Driver"}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={doLogout}
          className="min-h-[48px] px-4 rounded-xl bg-neutral-800 text-sm font-semibold flex items-center gap-2"
        >
          <LogOut className="h-4 w-4" />
          Logout
        </button>
      </header>

      {banner && (
        <div className="mx-4 mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-300">
          {banner}
        </div>
      )}

      {queue.length > 0 && (
        <div className="mx-4 mt-3 rounded-xl border border-neutral-700 bg-neutral-900 px-4 py-3 text-sm text-neutral-300">
          Queued (offline): {queue.length} update{queue.length > 1 ? "s" : ""} waiting to send.
        </div>
      )}

      <main className="px-4 py-4 space-y-3">
        {selected ? (
          <LoadDetail
            load={selected}
            token={token}
            onBack={() => setSelectedId(null)}
            onSubmitStatus={submitStatus}
            onUnauthorized={handleUnauthorized}
          />
        ) : (
          <>
            <h2 className="text-xs uppercase tracking-wide text-neutral-400 font-bold">
              Active loads
            </h2>
            {loads.length === 0 && (
              <div className="rounded-2xl bg-neutral-900 px-4 py-6 text-center text-neutral-500">
                No active loads assigned to your truck.
              </div>
            )}
            {loads.map((load) => (
              <button
                key={load.id}
                type="button"
                onClick={() => setSelectedId(load.id)}
                className="w-full text-left bg-neutral-900 rounded-2xl p-4 active:bg-neutral-800"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-neutral-400">{load.id}</span>
                  <span className="text-xs font-bold uppercase tracking-wide text-amber-400">
                    {load.latest_event
                      ? EVENT_LABEL[load.latest_event.event_type] || load.latest_event.event_type
                      : load.status}
                  </span>
                </div>
                <div className="mt-2 text-lg font-bold leading-tight">
                  {load.origin} → {load.dest}
                </div>
                <div className="mt-1 text-sm text-neutral-400">
                  {load.commodity || "—"}
                  {load.weight ? ` · ${load.weight}` : ""}
                </div>
              </button>
            ))}
          </>
        )}
      </main>
    </div>
  );
}
