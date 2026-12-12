// Small shared UI kit for the newer screens (dark zinc + amber, same look as Live).
import { useEffect, useState } from "react";
import { getSession, setSession } from "../session.js";
import { API } from "./api.js";
import { Lock, Loader2, X } from "lucide-react";

export const inputCls =
  "w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 placeholder-zinc-600 focus:border-amber-500 focus:outline-none";

export function Page({ title, subtitle, actions, children }) {
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-200">
      <div className="mx-auto max-w-7xl px-4 py-6">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-zinc-100">{title}</h1>
            {subtitle ? <p className="mt-0.5 text-sm text-zinc-500">{subtitle}</p> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
        {children}
      </div>
    </div>
  );
}

export const Card = ({ children, className = "" }) => (
  <div className={"rounded-xl border border-zinc-800 bg-zinc-900 " + className}>{children}</div>
);

export const CardHead = ({ title, sub, right }) => (
  <div className="flex items-start justify-between gap-3 border-b border-zinc-800 px-4 py-3">
    <div>
      <div className="text-sm font-semibold text-zinc-100">{title}</div>
      {sub ? <div className="text-xs text-zinc-500">{sub}</div> : null}
    </div>
    {right}
  </div>
);

export function Btn({ children, tone = "solid", small, className = "", ...rest }) {
  const tones = {
    solid: "bg-amber-500 text-zinc-950 hover:bg-amber-400 font-semibold",
    green: "bg-emerald-500 text-zinc-950 hover:bg-emerald-400 font-semibold",
    red: "border border-red-500/40 text-red-300 hover:bg-red-500/10",
    ghost: "border border-zinc-700 text-zinc-300 hover:bg-zinc-800",
  };
  return (
    <button
      {...rest}
      className={
        (small ? "px-2.5 py-1 text-xs " : "px-3.5 py-2 text-sm ") +
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-40 " +
        tones[tone] +
        " " +
        className
      }
    >
      {children}
    </button>
  );
}

const PILL = {
  green: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
  red: "bg-red-500/10 text-red-400 border-red-500/30",
  amber: "bg-amber-500/10 text-amber-400 border-amber-500/30",
  blue: "bg-sky-500/10 text-sky-400 border-sky-500/30",
  zinc: "bg-zinc-500/10 text-zinc-400 border-zinc-600/40",
};
export const Pill = ({ tone = "zinc", children }) => (
  <span
    className={
      "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium " + PILL[tone]
    }
  >
    {children}
  </span>
);

export const Th = ({ children, right }) => (
  <th
    className={
      "px-3 py-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 " + (right ? "text-right" : "text-left")
    }
  >
    {children}
  </th>
);
export const Td = ({ children, right, className = "" }) => (
  <td className={"px-3 py-2 text-sm text-zinc-300 " + (right ? "text-right tabular-nums " : "") + className}>
    {children}
  </td>
);

export const Field = ({ label, hint, children }) => (
  <label className="block">
    <div className="mb-1 text-xs font-medium text-zinc-400">{label}</div>
    {children}
    {hint ? <div className="mt-1 text-[11px] text-zinc-600">{hint}</div> : null}
  </label>
);

export function Stat({ label, value, tone }) {
  const color = { red: "text-red-400", amber: "text-amber-400", green: "text-emerald-400" }[tone] || "text-zinc-100";
  return (
    <Card className="px-4 py-3">
      <div className="text-xs uppercase tracking-wide text-zinc-500">{label}</div>
      <div className={"mt-1 text-xl font-semibold tabular-nums " + color}>{value}</div>
    </Card>
  );
}

export function Banner({ kind = "error", children, onClose }) {
  if (!children) return null;
  const cls =
    kind === "error"
      ? "border-red-500/30 bg-red-500/10 text-red-300"
      : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
  return (
    <div className={"mb-4 flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-sm " + cls}>
      <span>{children}</span>
      {onClose ? (
        <button onClick={onClose} aria-label="Dismiss" className="opacity-70 hover:opacity-100">
          <X className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/70 p-4" onMouseDown={onClose}>
      <div
        className={"mt-10 w-full rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl " + (wide ? "max-w-4xl" : "max-w-lg")}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={title}
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="text-sm font-semibold text-zinc-100">{title}</div>
          <button onClick={onClose} aria-label="Close" className="text-zinc-500 hover:text-zinc-200">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

export const Empty = ({ children }) => <div className="px-4 py-10 text-center text-sm text-zinc-500">{children}</div>;

export const Spinner = () => <Loader2 className="h-4 w-4 animate-spin text-zinc-500" />;

/** Shows a sign-in form until the shared session has a token, then renders children. */
export function SignInGate({ children }) {
  const [session, setLocal] = useState(getSession());
  const [form, setForm] = useState({ username: "", password: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const off = () => setLocal(null);
    window.addEventListener("dd:signed-out", off);
    return () => window.removeEventListener("dd:signed-out", off);
  }, []);

  if (session && session.token) return children;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(API + "/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.detail || "Sign-in failed");
      setSession(j);
      setLocal(getSession());
      window.dispatchEvent(new Event("dd:signed-in"));
    } catch (e2) {
      setErr(e2.message === "Failed to fetch" ? "Cannot reach the server. Is the backend running?" : e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 p-4">
      <Card className="w-full max-w-sm p-6">
        <div className="mb-4 flex items-center gap-2 text-zinc-100">
          <Lock className="h-4 w-4 text-amber-400" />
          <span className="font-semibold">Sign in to Dispatch Desk</span>
        </div>
        <form onSubmit={submit} className="space-y-3">
          <Field label="Username">
            <input className={inputCls} autoFocus value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })} autoComplete="username" />
          </Field>
          <Field label="Password">
            <input className={inputCls} type="password" value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="current-password" />
          </Field>
          {err ? <div className="text-sm text-red-400">{err}</div> : null}
          <Btn type="submit" disabled={busy || !form.username || !form.password} className="w-full justify-center">
            {busy ? "Signing in…" : "Sign in"}
          </Btn>
        </form>
      </Card>
    </div>
  );
}

/** Small hook: load data from a function, with loading/error/reload. */
export function useLoad(fn, deps) {
  const [state, setState] = useState({ data: null, loading: true, error: "" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    fn()
      .then((data) => live && setState({ data, loading: false, error: "" }))
      .catch((e) => live && setState((s) => ({ ...s, loading: false, error: e.message })));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}
