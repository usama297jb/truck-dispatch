// Browser-only mock of the Dispatch Desk API, used by the demo build (VITE_DEMO=1).
// It mirrors backend/settlements.py and backend/fleet.py closely enough to click
// through every flow. State lives in memory and in this browser's localStorage only.
const KEY = "dd_demo_state_v1";
const p2 = (v) => String(v).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const today = () => iso(new Date());
const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); return iso(new Date(y, m - 1, d + n)); };
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
const monday = (s) => { const [y, m, d] = s.split("-").map(Number); const x = new Date(y, m - 1, d); return addDays(s, -((x.getDay() + 6) % 7)); };
const now = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const r2 = (n) => Math.round(n * 100) / 100;

function seed() {
  const t = today();
  const lastWk = monday(addDays(t, -7));
  const prevWk = monday(addDays(t, -14));
  const trucks = [
    ["101", "Marcus Webb", "loaded", "Dallas", "TX", null, "Van"],
    ["102", "Ray Delgado", "empty", "Houston", "TX", addDays(t, -4), "Van"],
    ["103", "Tanya Brooks", "loaded", "Atlanta", "GA", null, "Van"],
    ["104", "Chris Noland", "empty", "Dallas", "TX", addDays(t, -1), "Van"],
    ["105", "Devon Price", "empty", "Chicago", "IL", addDays(t, -3), "Reefer"],
    ["106", "Ana Ruiz", "loaded", "Denver", "CO", null, "Flatbed"],
  ].map(([unit, driver, status, city, state, empty_date, equipment]) => ({ unit, driver, status, city, state, empty_date, equipment }));
  const L = (id, unit, origin, dest, miles, deadhead, rate, delivered) => ({ id, truck_unit: unit, origin, dest, miles, deadhead, rate, status: "delivered", delivered_at: delivered });
  const loads = [
    L("LD-8801", "101", "Houston TX", "Atlanta GA", 800, 20, 2000, addDays(prevWk, 2)),
    L("LD-8802", "103", "Atlanta GA", "Orlando FL", 440, 15, 1250, addDays(prevWk, 3)),
    L("LD-8830", "101", "Dallas TX", "Memphis TN", 452, 30, 1380, addDays(lastWk, 1)),
    L("LD-8833", "101", "Memphis TN", "Charlotte NC", 621, 12, 1710, addDays(lastWk, 3)),
    L("LD-8836", "103", "Macon GA", "Jacksonville FL", 285, 18, 890, addDays(lastWk, 2)),
    L("LD-8839", "103", "Jacksonville FL", "Birmingham AL", 492, 0, 1420, addDays(lastWk, 4)),
    L("LD-8845", "106", "Denver CO", "Amarillo TX", 431, 12, 1310, addDays(lastWk, 2)),
    L("LD-8847", "105", "Chicago IL", "Nashville TN", 472, 65, 1490, addDays(lastWk, 4)),
  ];
  const profiles = {
    "101": { unit: "101", driver: "Marcus Webb", pay_type: "per_mile", pay_rate: 0.62, pay_deadhead: true, weekly_deductions: [{ description: "Occ/Acc insurance", amount: 42.5 }, { description: "ELD", amount: 15 }] },
    "103": { unit: "103", driver: "Tanya Brooks", pay_type: "percent", pay_rate: 27, pay_deadhead: false, weekly_deductions: [{ description: "Occ/Acc insurance", amount: 42.5 }] },
    "105": { unit: "105", driver: "Devon Price", pay_type: "per_load", pay_rate: 425, pay_deadhead: false, weekly_deductions: [] },
  };
  const state = {
    seq: 100, trucks, loads, profiles, settlements: [], lines: [],
    odometer: { "101": 412300, "102": 288900, "103": 501750, "104": 97400, "105": 355020, "106": 610400 },
    schedules: [
      { id: 1, unit: "101", service_type: "Oil change", interval_miles: 15000, interval_days: 90, last_odometer: 396000, last_date: addDays(t, -70) },
      { id: 2, unit: "103", service_type: "Brake inspection", interval_miles: 30000, interval_days: 180, last_odometer: 472400, last_date: addDays(t, -150) },
      { id: 3, unit: "105", service_type: "Reefer service", interval_miles: null, interval_days: 120, last_odometer: null, last_date: addDays(t, -112) },
      { id: 4, unit: "106", service_type: "Oil change", interval_miles: 15000, interval_days: 90, last_odometer: 601000, last_date: addDays(t, -25) },
      { id: 5, unit: "102", service_type: "Annual DOT inspection", interval_miles: null, interval_days: 365, last_odometer: null, last_date: addDays(t, -200) },
    ],
    records: [
      { id: 1, unit: "106", service_type: "Oil change", service_date: addDays(t, -25), odometer: 601000, cost: 318.4, vendor: "Speedco Denver", notes: "15W-40, new filters" },
      { id: 2, unit: "103", service_type: "Brake inspection", service_date: addDays(t, -150), odometer: 472400, cost: 145, vendor: "TA Truck Service", notes: "" },
      { id: 3, unit: "102", service_type: "Tires (steers)", service_date: addDays(t, -60), odometer: 280100, cost: 1260, vendor: "Love's Houston", notes: "2 × 295/75R22.5" },
    ],
    creds: [
      { id: 1, subject_type: "driver", unit: "103", holder: "Tanya Brooks", kind: "medical_card", number: "", expires_on: addDays(t, 8) },
      { id: 2, subject_type: "truck", unit: "104", holder: null, kind: "registration", number: "TX-88213", expires_on: addDays(t, -2) },
      { id: 3, subject_type: "driver", unit: "101", holder: "Marcus Webb", kind: "cdl", number: "TX 4410922", expires_on: addDays(t, 410) },
      { id: 4, subject_type: "truck", unit: "106", holder: null, kind: "annual_inspection", number: "", expires_on: addDays(t, 24) },
      { id: 5, subject_type: "driver", unit: "105", holder: "Devon Price", kind: "hazmat", number: "", expires_on: addDays(t, 190) },
    ],
    invoices: [{ id: "INV-2031", broker: "Lone Star Freight Solutions", amount: 2150, bucket: "61+", paid_at: null }],
    detention: [{ id: 1, truck_unit: "103", site: "Publix DC, Jacksonville", started_at: new Date(Date.now() - 5.5 * 3600e3).toISOString().slice(0, 19).replace("T", " "), status: "running" }],
    snoozes: {},
  };
  // a paid settlement from two weeks ago so the history isn't empty
  generate(state, prevWk, "admin");
  for (const s of state.settlements) { s.status = "paid"; s.approved_by = "admin"; s.approved_at = now(); s.paid_at = now(); s.paid_ref = "ACH 20" + s.id; }
  return state;
}

let S;
function load() {
  try { S = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { S = null; }
  if (!S || S.seededOn !== today()) { S = seed(); S.seededOn = today(); save(); }
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* storage off: memory only */ } }
export function resetDemo() { S = seed(); S.seededOn = today(); save(); }

// ---------------------------------------------------------------- settlements
const describe = (p) => p.pay_type === "per_mile" ? `$${p.pay_rate.toFixed(2)}/mi${p.pay_deadhead ? " incl. deadhead" : ""}`
  : p.pay_type === "percent" ? `${p.pay_rate}% of linehaul` : `$${p.pay_rate.toFixed(2)} per load`;
const loadPay = (p, l) => r2(p.pay_type === "per_mile" ? (l.miles + (p.pay_deadhead ? l.deadhead : 0)) * p.pay_rate
  : p.pay_type === "percent" ? l.rate * p.pay_rate / 100 : p.pay_rate);
const weekLoads = (st, wk) => st.loads.filter((l) => l.status === "delivered" && l.delivered_at >= wk && l.delivered_at < addDays(wk, 7));

function totals(st, sid) {
  const ls = st.lines.filter((l) => l.settlement_id === sid);
  const sum = (f) => r2(ls.filter(f).reduce((a, l) => a + l.amount, 0));
  return {
    gross: sum((l) => l.kind === "load"), reimbursements: sum((l) => l.kind === "reimbursement"),
    deductions: -sum((l) => l.kind === "deduction" || l.kind === "advance"), net: sum(() => true),
    load_count: ls.filter((l) => l.kind === "load").length, miles: ls.filter((l) => l.kind === "load").reduce((a, l) => a + l.miles, 0),
  };
}
const full = (st, s) => ({ ...s, ...totals(st, s.id), lines: st.lines.filter((l) => l.settlement_id === s.id)
  .sort((a, b) => ({ load: 0, reimbursement: 1 }[a.kind] ?? 2) - ({ load: 0, reimbursement: 1 }[b.kind] ?? 2) || a.id - b.id) });

function generate(st, wk, who) {
  const byUnit = {};
  for (const l of weekLoads(st, wk)) (byUnit[l.truck_unit] ||= []).push(l);
  const out = { week_start: wk, created: [], updated: [], skipped: [] };
  for (const unit of Object.keys(byUnit).sort()) {
    const p = st.profiles[unit];
    if (!p) { out.skipped.push({ unit, reason: "no pay profile" }); continue; }
    let s = st.settlements.find((x) => x.unit === unit && x.week_start === wk);
    if (s && s.status !== "draft") { out.skipped.push({ unit, reason: `already ${s.status}` }); continue; }
    const isNew = !s;
    if (s) { st.lines = st.lines.filter((l) => !(l.settlement_id === s.id && l.auto)); s.driver = p.driver; s.pay_basis = describe(p); out.updated.push(s.id); }
    else { s = { id: ++st.seq, unit, driver: p.driver, week_start: wk, pay_basis: describe(p), status: "draft", created_by: who }; st.settlements.push(s); out.created.push(s.id); }
    let n = 0;
    for (const l of byUnit[unit]) {
      if (st.lines.some((x) => x.load_id === l.id && x.kind === "load" && x.settlement_id !== s.id)) continue;
      st.lines.push({ id: ++st.seq, settlement_id: s.id, kind: "load", load_id: l.id, description: `${l.origin} → ${l.dest}`,
        miles: l.miles + (p.pay_type === "per_mile" && p.pay_deadhead ? l.deadhead : 0), amount: loadPay(p, l), auto: 1 });
      n++;
    }
    for (const d of p.weekly_deductions) st.lines.push({ id: ++st.seq, settlement_id: s.id, kind: "deduction", load_id: null, description: d.description, miles: 0, amount: -Math.abs(d.amount), auto: 1 });
    if (!n && isNew) {
      st.settlements = st.settlements.filter((x) => x.id !== s.id); st.lines = st.lines.filter((x) => x.settlement_id !== s.id);
      out.created.pop(); out.skipped.push({ unit, reason: "loads already settled" });
    }
  }
  return out;
}

// ---------------------------------------------------------------- fleet
const CRED_LABELS = { cdl: "CDL", medical_card: "DOT medical card", registration: "Registration", annual_inspection: "Annual DOT inspection",
  insurance: "Insurance", ifta_decal: "IFTA decal", hazmat: "Hazmat endorsement", twic: "TWIC card", other: "Credential" };
function schedStatus(s, odo) {
  let miles_left = null, days_left = null, next_odometer = null, next_date = null;
  if (s.interval_miles && s.last_odometer != null) { next_odometer = s.last_odometer + s.interval_miles; if (odo != null) miles_left = next_odometer - odo; }
  if (s.interval_days && s.last_date) { next_date = addDays(s.last_date, s.interval_days); days_left = daysBetween(today(), next_date); }
  let status = "ok";
  if ((miles_left != null && miles_left <= 0) || (days_left != null && days_left <= 0)) status = "overdue";
  else if ((miles_left != null && miles_left <= 1000) || (days_left != null && days_left <= 14)) status = "due_soon";
  else if (s.last_odometer == null && s.last_date == null) status = "unknown";
  return { next_odometer, next_date, miles_left, days_left, status };
}

function alerts(st) {
  const a = [];
  const add = (key, severity, category, title, detail, view) => a.push({ key, severity, category, title, detail, view });
  const t = today();
  for (const s of st.schedules) {
    const x = schedStatus(s, st.odometer[s.unit]);
    if (x.status !== "overdue" && x.status !== "due_soon") continue;
    const parts = [];
    if (x.miles_left != null) parts.push(`${Math.abs(x.miles_left).toLocaleString()} mi ${x.miles_left <= 0 ? "over" : "left"}`);
    if (x.days_left != null) parts.push(`${Math.abs(x.days_left)} days ${x.days_left <= 0 ? "over" : "left"}`);
    add(`maint:${s.id}:${s.last_odometer}:${s.last_date}`, x.status === "overdue" ? "critical" : "warning", "maintenance",
      `Truck ${s.unit}: ${s.service_type} ${x.status === "overdue" ? "overdue" : "due soon"}`, parts.join(", "), "fleet");
  }
  for (const c of st.creds) {
    const d = daysBetween(t, c.expires_on);
    if (d > 30) continue;
    const when = d === 0 ? "today" : d < 0 ? `${-d} days ago` : `in ${d} days`;
    add(`cred:${c.id}:${c.expires_on}`, d <= 7 ? "critical" : "warning", "compliance",
      `${CRED_LABELS[c.kind]} for ${c.holder || "truck " + c.unit} ${d < 0 ? "expired" : "expires"} ${when}`,
      `Expires ${c.expires_on}${c.number ? " · #" + c.number : ""}`, "fleet");
  }
  for (const i of st.invoices) if (i.bucket === "61+" && !i.paid_at) add(`inv:${i.id}`, "warning", "billing", `Invoice ${i.id} is 61+ days old`, `${i.broker} · $${i.amount.toLocaleString("en-US", { minimumFractionDigits: 2 })}`, "demo");
  for (const d of st.detention) {
    const h = (Date.now() - Date.parse(d.started_at.replace(" ", "T") + "Z")) / 3600e3;
    if (d.status === "running" && h >= 4) add(`det:${d.id}`, "warning", "operations", `Detention running ${h.toFixed(1)} h on truck ${d.truck_unit}`, d.site, "demo");
  }
  for (const tr of st.trucks) {
    if (tr.status !== "empty" || !tr.empty_date) continue;
    const idle = daysBetween(tr.empty_date, t);
    if (idle >= 2) add(`idle:${tr.unit}:${tr.empty_date}`, idle < 4 ? "info" : "warning", "operations", `Truck ${tr.unit} empty ${idle} days`, `${tr.driver} · ${tr.city} ${tr.state}`, "fleet");
  }
  const drafts = st.settlements.filter((s) => s.status === "draft").length;
  if (drafts) add("settle:drafts", "info", "payroll", `${drafts} driver settlement${drafts > 1 ? "s" : ""} awaiting approval`, "Review and approve in Settlements", "settlements");
  const appr = st.settlements.filter((s) => s.status === "approved").length;
  if (appr) add("settle:approved", "info", "payroll", `${appr} approved settlement${appr > 1 ? "s" : ""} not yet paid`, "Mark paid once the driver is paid", "settlements");
  const live = a.filter((x) => !(st.snoozes[x.key] && st.snoozes[x.key] > Date.now()));
  const rank = { critical: 0, warning: 1, info: 2 };
  live.sort((x, y) => rank[x.severity] - rank[y.severity] || x.category.localeCompare(y.category) || x.title.localeCompare(y.title));
  const counts = { critical: 0, warning: 0, info: 0 };
  live.forEach((x) => counts[x.severity]++);
  return { alerts: live, counts, total: live.length };
}

// ---------------------------------------------------------------- router
class HttpError extends Error { constructor(status, detail) { super(detail); this.status = status; } }
const need = (c, status, msg) => { if (!c) throw new HttpError(status, msg); };
const truck = (u) => { const t = S.trucks.find((x) => x.unit === u); need(t, 404, "Unknown truck"); return t; };
const sett = (id) => { const s = S.settlements.find((x) => x.id === Number(id)); need(s, 404, "Settlement not found"); return s; };

const routes = [
  ["POST", /^\/api\/login$/, () => ({ token: "demo", username: "admin", role: "admin" })],
  ["GET", /^\/api\/me$/, () => ({ id: 1, username: "admin", role: "admin" })],
  ["GET", /^\/api\/alerts$/, () => alerts(S)],
  ["POST", /^\/api\/alerts\/(.+)\/snooze$/, (m, b) => { S.snoozes[decodeURIComponent(m[1])] = Date.now() + (b?.days || 7) * 864e5; return { ok: true }; }],
  ["DELETE", /^\/api\/alerts\/snoozes$/, () => { const n = Object.keys(S.snoozes).length; S.snoozes = {}; return { cleared: n }; }],
  // settlements
  ["GET", /^\/api\/settlements\/profiles$/, () => S.trucks.map((t) => ({ unit: t.unit, truck_driver: t.driver,
    profile: S.profiles[t.unit] ? { ...S.profiles[t.unit], pay_basis: describe(S.profiles[t.unit]) } : null }))],
  ["PUT", /^\/api\/settlements\/profiles\/([^/]+)$/, (m, b) => {
    const t = truck(decodeURIComponent(m[1]));
    need(b.pay_rate > 0 && !(b.pay_type === "percent" && b.pay_rate > 100), 422, "Invalid pay rate");
    S.profiles[t.unit] = { unit: t.unit, driver: b.driver || t.driver, pay_type: b.pay_type, pay_rate: b.pay_rate, pay_deadhead: !!b.pay_deadhead, weekly_deductions: b.weekly_deductions || [] };
    return { ...S.profiles[t.unit], pay_basis: describe(S.profiles[t.unit]) };
  }],
  ["POST", /^\/api\/settlements\/generate$/, (m, b) => generate(S, monday(b.week_start), "admin")],
  ["GET", /^\/api\/settlements\/unsettled$/, (m, b, q) => weekLoads(S, monday(q.get("week_start")))
    .filter((l) => !S.lines.some((x) => x.load_id === l.id && x.kind === "load"))],
  ["GET", /^\/api\/settlements$/, (m, b, q) => {
    const wk = q.get("week_start") && monday(q.get("week_start"));
    const rows = S.settlements.filter((s) => (!wk || s.week_start === wk) && (!q.get("status") || s.status === q.get("status")))
      .map((s) => ({ ...s, ...totals(S, s.id) })).sort((a, b2) => b2.week_start.localeCompare(a.week_start) || a.unit.localeCompare(b2.unit));
    const summary = Object.fromEntries(["draft", "approved", "paid"].map((k) => [k, r2(rows.filter((r) => r.status === k).reduce((a, r) => a + r.net, 0))]));
    return { settlements: rows, summary };
  }],
  ["GET", /^\/api\/settlements\/(\d+)$/, (m) => full(S, sett(m[1]))],
  ["DELETE", /^\/api\/settlements\/(\d+)$/, (m) => {
    const s = sett(m[1]); need(s.status === "draft", 409, "Only draft settlements can be deleted");
    S.settlements = S.settlements.filter((x) => x !== s); S.lines = S.lines.filter((l) => l.settlement_id !== s.id); return { ok: true };
  }],
  ["POST", /^\/api\/settlements\/(\d+)\/lines$/, (m, b) => {
    const s = sett(m[1]); need(s.status === "draft", 409, "Only draft settlements can be edited");
    need(b.amount > 0 && b.description, 422, "Description and a positive amount are required");
    S.lines.push({ id: ++S.seq, settlement_id: s.id, kind: b.kind, load_id: null, description: b.description, miles: 0,
      amount: r2(b.kind === "reimbursement" ? b.amount : -b.amount), auto: 0 });
    return full(S, s);
  }],
  ["DELETE", /^\/api\/settlements\/(\d+)\/lines\/(\d+)$/, (m) => {
    const s = sett(m[1]); need(s.status === "draft", 409, "Only draft settlements can be edited");
    S.lines = S.lines.filter((l) => !(l.id === Number(m[2]) && l.settlement_id === s.id)); return full(S, s);
  }],
  ["POST", /^\/api\/settlements\/(\d+)\/approve$/, (m) => {
    const s = sett(m[1]); need(s.status === "draft", 409, `Settlement is already ${s.status}`);
    need(totals(S, s.id).load_count > 0, 409, "Settlement has no loads");
    Object.assign(s, { status: "approved", approved_by: "admin", approved_at: now() }); return full(S, s);
  }],
  ["POST", /^\/api\/settlements\/(\d+)\/reopen$/, (m) => {
    const s = sett(m[1]); need(s.status === "approved", 409, "Only approved (unpaid) settlements can be reopened");
    Object.assign(s, { status: "draft", approved_by: null, approved_at: null }); return full(S, s);
  }],
  ["POST", /^\/api\/settlements\/(\d+)\/pay$/, (m, b) => {
    const s = sett(m[1]); need(s.status === "approved", 409, "Approve the settlement before marking it paid");
    Object.assign(s, { status: "paid", paid_at: now(), paid_ref: b?.reference || null }); return full(S, s);
  }],
  // fleet
  ["GET", /^\/api\/fleet\/trucks$/, () => S.trucks.map((t) => {
    const sts = S.schedules.filter((s) => s.unit === t.unit).map((s) => schedStatus(s, S.odometer[t.unit]).status);
    const cd = S.creds.filter((c) => c.unit === t.unit).map((c) => daysBetween(today(), c.expires_on));
    return { ...t, odometer: S.odometer[t.unit] ?? null, maint_overdue: sts.filter((x) => x === "overdue").length,
      maint_due_soon: sts.filter((x) => x === "due_soon").length, creds_expired: cd.filter((d) => d < 0).length,
      creds_expiring: cd.filter((d) => d >= 0 && d <= 30).length };
  })],
  ["PUT", /^\/api\/fleet\/odometer\/([^/]+)$/, (m, b) => {
    const t = truck(decodeURIComponent(m[1])); const prev = S.odometer[t.unit];
    need(!(prev != null && b.odometer < prev), 409, `Odometer cannot go backwards (currently ${prev?.toLocaleString()})`);
    S.odometer[t.unit] = b.odometer; return { unit: t.unit, odometer: b.odometer };
  }],
  ["GET", /^\/api\/fleet\/due$/, () => {
    const order = { overdue: 0, due_soon: 1, unknown: 2, ok: 3 };
    return S.schedules.map((s) => ({ ...s, odometer: S.odometer[s.unit] ?? null, ...schedStatus(s, S.odometer[s.unit]) }))
      .sort((a, b) => order[a.status] - order[b.status] || a.unit.localeCompare(b.unit));
  }],
  ["POST", /^\/api\/fleet\/schedules$/, (m, b) => {
    truck(b.unit); need(b.interval_miles || b.interval_days, 422, "Give an interval in miles, days, or both");
    need(b.service_type?.trim(), 422, "Service is required");
    let s = S.schedules.find((x) => x.unit === b.unit && x.service_type === b.service_type.trim());
    if (!s) { s = { id: ++S.seq, unit: b.unit, service_type: b.service_type.trim(), last_odometer: null, last_date: null }; S.schedules.push(s); }
    Object.assign(s, { interval_miles: b.interval_miles, interval_days: b.interval_days,
      last_odometer: b.last_odometer ?? s.last_odometer, last_date: b.last_date ?? s.last_date });
    return s;
  }],
  ["DELETE", /^\/api\/fleet\/schedules\/(\d+)$/, (m) => { S.schedules = S.schedules.filter((s) => s.id !== Number(m[1])); return { ok: true }; }],
  ["GET", /^\/api\/fleet\/records$/, () => {
    const recs = [...S.records].sort((a, b) => b.service_date.localeCompare(a.service_date) || b.id - a.id);
    const yr = String(new Date().getFullYear());
    return { records: recs, cost_ytd: r2(recs.filter((r) => r.service_date.startsWith(yr)).reduce((a, r) => a + (r.cost || 0), 0)) };
  }],
  ["POST", /^\/api\/fleet\/records$/, (m, b) => {
    truck(b.unit); need(b.service_type?.trim() && b.service_date, 422, "Service and date are required");
    S.records.push({ id: ++S.seq, ...b, service_type: b.service_type.trim() });
    const s = S.schedules.find((x) => x.unit === b.unit && x.service_type.toLowerCase() === b.service_type.trim().toLowerCase());
    if (s && (!s.last_date || b.service_date >= s.last_date)) { s.last_date = b.service_date; if (b.odometer != null) s.last_odometer = b.odometer; }
    if (b.odometer != null) S.odometer[b.unit] = Math.max(S.odometer[b.unit] || 0, b.odometer);
    return { id: S.seq, schedule_reset: !!s };
  }],
  ["DELETE", /^\/api\/fleet\/records\/(\d+)$/, (m) => { S.records = S.records.filter((r) => r.id !== Number(m[1])); return { ok: true }; }],
  ["GET", /^\/api\/fleet\/credentials$/, () => [...S.creds].sort((a, b) => a.expires_on.localeCompare(b.expires_on)).map((c) => {
    const d = daysBetween(today(), c.expires_on);
    return { ...c, days_left: d, label: CRED_LABELS[c.kind], status: d < 0 ? "expired" : d <= 30 ? "expiring" : "valid" };
  })],
  ["POST", /^\/api\/fleet\/credentials$/, (m, b) => {
    const t = truck(b.unit); need(b.expires_on, 422, "Expiry date is required");
    S.creds.push({ id: ++S.seq, ...b, holder: b.holder || (b.subject_type === "driver" ? t.driver : null) }); return { id: S.seq };
  }],
  ["POST", /^\/api\/fleet\/credentials\/(\d+)\/renew$/, (m, b) => {
    const c = S.creds.find((x) => x.id === Number(m[1])); need(c, 404, "Credential not found");
    c.expires_on = b.expires_on; if (b.number) c.number = b.number; return { ok: true };
  }],
  ["DELETE", /^\/api\/fleet\/credentials\/(\d+)$/, (m) => { S.creds = S.creds.filter((c) => c.id !== Number(m[1])); return { ok: true }; }],
];

export function installMockServer() {
  load();
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (!url.pathname.startsWith("/api/") && !url.pathname.includes("/api/")) return realFetch(input, init);
    const path = url.pathname.slice(url.pathname.indexOf("/api/"));
    const method = (init.method || "GET").toUpperCase();
    let body = null;
    try { body = init.body ? JSON.parse(init.body) : null; } catch { body = null; }
    await new Promise((r) => setTimeout(r, 120)); // feel like a network call
    const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    for (const [m, re, fn] of routes) {
      const match = method === m && path.match(re);
      if (!match) continue;
      try {
        const data = fn(match, body, url.searchParams);
        save();
        return reply(200, data);
      } catch (e) {
        return reply(e.status || 500, { detail: e.message });
      }
    }
    return reply(404, { detail: "This part of the app needs the real server; it isn't in the demo." });
  };
}
