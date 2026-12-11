import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
  Truck, LayoutDashboard, Radar, Target, Mail, ClipboardCheck, Package, Map as MapIcon,
  ShieldAlert, Timer, Send, PhoneCall, Bell, Settings as SettingsIcon, Search, Menu, X,
  Check, AlertTriangle, Play, Copy, Clock, DollarSign, Snowflake, Wind, MapPin, Mic,
  ChevronRight, ChevronLeft, CheckCircle2, Inbox, ShieldCheck, Ban, Zap, ArrowRight,
  Building2, FileText, Plus, Flame, RefreshCw, BarChart3, GitBranch, Plug, Users, History,
  Lock, Globe, Server, Download, TrendingUp, Shield, KeyRound,
} from "lucide-react";
import {
  AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from "recharts";

/* ---------------------------------------------------------- utilities */
const cx = (...c) => c.filter(Boolean).join(" ");
const usd = (n) => "USD " + Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 0 });
const usd2 = (n) => "USD " + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nowTime = () => new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
const inp = "w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 placeholder-zinc-600 focus:border-amber-500 focus:outline-none";

/* ---------------------------------------------------------- primitives */
const Card = ({ className = "", children }) => (
  <div className={cx("rounded-xl border border-zinc-800 bg-zinc-900", className)}>{children}</div>
);
const CardHead = ({ icon: Icon, title, sub, right }) => (
  <div className="flex items-start justify-between gap-3 border-b border-zinc-800 px-4 py-3">
    <div className="flex items-center gap-2">
      {Icon ? <Icon className="h-4 w-4 text-amber-400" /> : null}
      <div>
        <div className="text-sm font-semibold text-zinc-100">{title}</div>
        {sub ? <div className="text-xs text-zinc-500">{sub}</div> : null}
      </div>
    </div>
    {right}
  </div>
);
const Btn = ({ children, onClick, tone = "solid", disabled, className = "", small }) => {
  const tones = {
    solid: "bg-amber-500 text-zinc-950 hover:bg-amber-400 font-semibold",
    ghost: "border border-zinc-700 text-zinc-300 hover:bg-zinc-800",
    danger: "bg-red-500 text-white hover:bg-red-400 font-semibold",
    green: "bg-emerald-500 text-zinc-950 hover:bg-emerald-400 font-semibold",
  };
  return (
    <button onClick={onClick} disabled={disabled}
      className={cx("inline-flex items-center gap-1.5 rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-40",
        small ? "px-2.5 py-1 text-xs" : "px-3.5 py-2 text-sm", tones[tone], className)}>
      {children}
    </button>
  );
};
const PILL_TONES = {
  green: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
  red: "bg-red-500/10 text-red-400 border-red-500/30",
  amber: "bg-amber-500/10 text-amber-400 border-amber-500/30",
  sky: "bg-sky-500/10 text-sky-400 border-sky-500/30",
  violet: "bg-violet-500/10 text-violet-400 border-violet-500/30",
  zinc: "bg-zinc-500/10 text-zinc-400 border-zinc-600/40",
};
const Pill = ({ tone = "zinc", children, className = "" }) => (
  <span className={cx("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap", PILL_TONES[tone], className)}>{children}</span>
);
const Toggle = ({ on, onChange }) => (
  <button onClick={() => onChange(!on)} aria-pressed={on}
    className={cx("relative h-5 w-9 rounded-full transition-colors", on ? "bg-amber-500" : "bg-zinc-700")}>
    <span className={cx("absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all", on ? "left-4" : "left-0.5")} />
  </button>
);
const Modal = ({ open, onClose, title, children, wide }) => {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}
        className={cx("max-h-full w-full overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl", wide ? "max-w-3xl" : "max-w-lg")}>
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="text-sm font-semibold text-zinc-100">{title}</div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200"><X className="h-4 w-4" /></button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
};
const Field = ({ label, children }) => (
  <label className="block">
    <div className="mb-1 text-xs font-medium text-zinc-400">{label}</div>
    {children}
  </label>
);
const Sel = ({ value, onChange, options, className = "" }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} className={cx(inp, className)}>
    {options.map((o) => <option key={o} value={o}>{o}</option>)}
  </select>
);
const Th = ({ children, className = "" }) => (
  <th className={cx("px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-zinc-500", className)}>{children}</th>
);
const Td = ({ children, className = "" }) => (
  <td className={cx("px-3 py-2 text-sm text-zinc-300", className)}>{children}</td>
);
const Bar_ = ({ pct, tone = "bg-amber-500" }) => (
  <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
    <div className={cx("h-full rounded-full transition-all", tone)} style={{ width: Math.min(100, Math.max(0, pct)) + "%" }} />
  </div>
);

/* ---------------------------------------------------------- seed data */
const NAV = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard, group: "Overview" },
  { id: "scraper", label: "FMCSA Scraper", icon: Radar, group: "Lead Engine" },
  { id: "leads", label: "Leads & Scoring", icon: Target, group: "Lead Engine" },
  { id: "outreach", label: "Outreach CRM", icon: Mail, group: "Lead Engine" },
  { id: "intake", label: "Carrier Intake", icon: ClipboardCheck, group: "Operations" },
  { id: "loads", label: "Loads & RateCons", icon: Package, group: "Operations" },
  { id: "trucks", label: "Trucks & Map", icon: MapIcon, group: "Operations" },
  { id: "fraud", label: "Fraud & Compliance", icon: ShieldAlert, group: "Risk" },
  { id: "detention", label: "Detention & Billing", icon: Timer, group: "Risk" },
  { id: "hotsheet", label: "Hot Sheet", icon: Send, group: "Sales" },
  { id: "call", label: "Call Assist", icon: PhoneCall, group: "Sales" },
  { id: "analytics", label: "Analytics & Reports", icon: BarChart3, group: "Enterprise" },
  { id: "integrations", label: "Integrations", icon: Plug, group: "Enterprise" },
  { id: "team", label: "Team & Access", icon: Users, group: "Enterprise" },
  { id: "audit", label: "Audit & Security", icon: History, group: "Enterprise" },
  { id: "notifications", label: "Notifications", icon: Bell, group: "System" },
  { id: "settings", label: "Settings", icon: SettingsIcon, group: "System" },
];

const SEED_LEADS = [
  { id: "L1", type: "broker", dot: "3894521", mc: "1287443", name: "Lone Star Freight Solutions", state: "TX", pu: 0, age: 22, score: 92, insurance: true, bond: "Active USD 75K", addr: true, email: "ops@lonestarfreight.com" },
  { id: "L2", type: "broker", dot: "3901188", mc: "1291002", name: "Peachtree Logistics Group", state: "GA", pu: 0, age: 14, score: 88, insurance: true, bond: "Active USD 75K", addr: true, email: "loads@peachtreelog.com" },
  { id: "L3", type: "broker", dot: "3877410", mc: "1276559", name: "Blue Ridge Brokerage LLC", state: "NC", pu: 0, age: 41, score: 84, insurance: true, bond: "Active USD 75K", addr: true, email: "dispatch@blueridgebrk.com" },
  { id: "L4", type: "carrier", dot: "4102338", mc: "1402118", name: "Prairie Wind Transport", state: "IL", pu: 6, age: 18, score: 61, insurance: false, bond: "n/a", addr: false, email: "pwtransport@gmail.com" },
  { id: "L5", type: "carrier", dot: "4098221", mc: "1399870", name: "Sonoran Haul Carriers", state: "AZ", pu: 3, age: 33, score: 54, insurance: true, bond: "n/a", addr: false, email: "sonoranhaul@outlook.com" },
  { id: "L6", type: "broker", dot: "3865009", mc: "1268331", name: "Gulf Coast Freight Brokers", state: "TX", pu: 0, age: 57, score: 79, insurance: true, bond: "SUSPENSION PENDING", addr: true, email: "book@gulfcoastfb.com" },
  { id: "L7", type: "broker", dot: "3912774", mc: "1301556", name: "Cascade Load Masters", state: "WA", pu: 0, age: 9, score: 95, insurance: true, bond: "Active USD 75K", addr: true, email: "team@cascadeloadmasters.com" },
  { id: "L8", type: "carrier", dot: "4110902", mc: "1408771", name: "Ironhorse Trucking LLC", state: "OH", pu: 12, age: 12, score: 48, insurance: false, bond: "n/a", addr: false, email: "ironhorse2024@yahoo.com" },
  { id: "L9", type: "broker", dot: "3888120", mc: "1284009", name: "Music City Logistics", state: "TN", pu: 0, age: 68, score: 72, insurance: true, bond: "Active USD 75K", addr: true, email: "nashville@musiccitylog.com" },
  { id: "L10", type: "broker", dot: "3899441", mc: "1289773", name: "Sunshine State Freight", state: "FL", pu: 0, age: 27, score: 86, insurance: true, bond: "Active USD 75K", addr: true, email: "miami@sunshinestatefrt.com" },
  { id: "L11", type: "carrier", dot: "4087330", mc: "1391220", name: "Northern Plains Carriers", state: "MN", pu: 22, age: 45, score: 58, insurance: true, bond: "n/a", addr: true, email: "ops@northernplains.co" },
  { id: "L12", type: "broker", dot: "3907655", mc: "1296884", name: "Mile High Dispatch Co", state: "CO", pu: 0, age: 5, score: 97, insurance: true, bond: "Active USD 75K", addr: true, email: "denver@milehighdispatch.com" },
];
const EXTRA_LEADS = [
  { id: "L13", type: "broker", dot: "3919004", mc: "1308221", name: "Bayou Freight Partners", state: "LA", pu: 0, age: 3, score: 96, insurance: true, bond: "Active USD 75K", addr: true, email: "ops@bayoufreight.com" },
  { id: "L14", type: "carrier", dot: "4118772", mc: "1414009", name: "Copper Canyon Express", state: "NM", pu: 4, age: 7, score: 44, insurance: false, bond: "n/a", addr: false, email: "coppercanyon@mail.com" },
];

const SEED_CONTACTS = [
  { id: "C1", name: "Dale Whitmore", company: "Lone Star Freight Solutions", state: "TX", email: "dale@lonestarfreight.com", type: "broker", status: "new", days: 0 },
  { id: "C2", name: "Priya Raman", company: "Peachtree Logistics Group", state: "GA", email: "priya@peachtreelog.com", type: "broker", status: "sent", days: 1 },
  { id: "C3", name: "Ken Ashford", company: "Blue Ridge Brokerage LLC", state: "NC", email: "ken@blueridgebrk.com", type: "broker", status: "followup", days: 3 },
  { id: "C4", name: "Marisol Vega", company: "Gulf Coast Freight Brokers", state: "TX", email: "marisol@gulfcoastfb.com", type: "broker", status: "sent", days: 2 },
  { id: "C5", name: "Trent Boyer", company: "Cascade Load Masters", state: "WA", email: "trent@cascadeloadmasters.com", type: "broker", status: "new", days: 0 },
  { id: "C6", name: "Nadia Cole", company: "Music City Logistics", state: "TN", email: "nadia@musiccitylog.com", type: "broker", status: "replied", days: 4, intent: "interested" },
  { id: "C7", name: "Owen Pike", company: "Sunshine State Freight", state: "FL", email: "owen@sunshinestatefrt.com", type: "broker", status: "sent", days: 1 },
  { id: "C8", name: "Grace Kim", company: "Mile High Dispatch Co", state: "CO", email: "grace@milehighdispatch.com", type: "carrier", status: "replied", days: 2, intent: "interested" },
  { id: "C9", name: "Hector Salas", company: "Prairie Wind Transport", state: "IL", email: "hector@pwtransport.com", type: "carrier", status: "followup", days: 3 },
  { id: "C10", name: "Dana Frisk", company: "Sonoran Haul Carriers", state: "AZ", email: "dana@sonoranhaul.com", type: "carrier", status: "cold", days: 7, intent: "stop" },
  { id: "C11", name: "Bill Renner", company: "Ironhorse Trucking LLC", state: "OH", email: "bill@ironhorse2024.com", type: "carrier", status: "followup", days: 4 },
  { id: "C12", name: "Tessa Lund", company: "Northern Plains Carriers", state: "MN", email: "tessa@northernplains.co", type: "carrier", status: "followup", days: 3 },
  { id: "C13", name: "Ray Okafor", company: "Harborline Freight", state: "CA", email: "ray@harborlinefrt.com", type: "broker", status: "qual", days: 5 },
  { id: "C14", name: "Jill Marsh", company: "Keystone Load Board", state: "PA", email: "jill@keystonelb.com", type: "broker", status: "cold", days: 8 },
  { id: "C15", name: "Ana Ferreira", company: "Bayou Freight Partners", state: "LA", email: "ana@bayoufreight.com", type: "broker", status: "sent", days: 1 },
];
const STATUS_META = {
  new: { label: "New", tone: "sky" }, sent: { label: "Sent", tone: "amber" },
  followup: { label: "Follow-up d3", tone: "violet" }, replied: { label: "Replied", tone: "green" },
  qual: { label: "Qual sent", tone: "green" }, cold: { label: "Cold d7", tone: "zinc" },
};

const SEED_TRUCKS = [
  { unit: "101", driver: "Marcus Webb", status: "loaded", city: "Dallas", state: "TX", emptyDate: "—", dest: "GA", equip: "Van", weather: "clear" },
  { unit: "102", driver: "Ray Delgado", status: "empty", city: "Houston", state: "TX", emptyDate: "Dec 8", dest: "—", equip: "Van", weather: "clear" },
  { unit: "103", driver: "Tanya Brooks", status: "loaded", city: "Atlanta", state: "GA", emptyDate: "—", dest: "FL", equip: "Van", weather: "clear" },
  { unit: "104", driver: "Chris Noland", status: "empty", city: "Dallas", state: "TX", emptyDate: "Dec 10", dest: "—", equip: "Van", weather: "clear" },
  { unit: "105", driver: "Devon Price", status: "empty", city: "Chicago", state: "IL", emptyDate: "Dec 9", dest: "—", equip: "Reefer", weather: "FREEZE" },
  { unit: "106", driver: "Ana Ruiz", status: "loaded", city: "Denver", state: "CO", emptyDate: "—", dest: "TX", equip: "Flatbed", weather: "HIGH WIND" },
];

const SEED_LOADS = [
  { id: "LD-8841", broker: "Lone Star Freight Solutions", origin: "Dallas TX", dest: "Atlanta GA", destState: "GA", miles: 781, rate: 1950, dh: 42, days: 2, status: "available", commodity: "Palletized dry goods", weight: 42000 },
  { id: "LD-8842", broker: "Peachtree Logistics Group", origin: "Macon GA", dest: "Orlando FL", destState: "FL", miles: 456, rate: 1240, dh: 18, days: 1, status: "available", commodity: "Produce", weight: 38500 },
  { id: "LD-8843", broker: "Music City Logistics", origin: "Chicago IL", dest: "Nashville TN", destState: "TN", miles: 432, rate: 1180, dh: 65, days: 1, status: "available", commodity: "Auto parts", weight: 41000 },
  { id: "LD-8844", broker: "Cascade Load Masters", origin: "Phoenix AZ", dest: "Ontario CA", destState: "CA", miles: 372, rate: 1020, dh: 30, days: 1, status: "available", commodity: "Building materials", weight: 44000 },
  { id: "LD-8845", broker: "Mile High Dispatch Co", origin: "Denver CO", dest: "Amarillo TX", destState: "TX", miles: 431, rate: 1310, dh: 12, days: 1, status: "booked", truck: "106", commodity: "Steel coils", weight: 45000 },
  { id: "LD-8846", broker: "Gulf Coast Freight Brokers", origin: "Houston TX", dest: "Laredo TX", destState: "TX", miles: 317, rate: 980, dh: 22, days: 1, status: "available", commodity: "Electronics", weight: 36000 },
];

const SEED_CARRIERS = [
  { id: "CR1", name: "Roadrunners Cargo LLC", mc: "1391220", dot: "4087330", equip: "Dry Van", lanes: "TX / OK / LA / GA", contact: "Hector Salas", docs: { insurance: true, w9: true, authority: true, agreement: true, refs: false }, qualified: true },
  { id: "CR2", name: "Delta Van Lines Inc", mc: "1402118", dot: "4102338", equip: "Reefer", lanes: "IL / IN / TN / MS", contact: "Ruth Amaya", docs: { insurance: true, w9: true, authority: false, agreement: false, refs: false }, qualified: true },
  { id: "CR3", name: "Summit Ridge Transport", mc: "1399870", dot: "4098221", equip: "Flatbed", lanes: "CO / NM / AZ / UT", contact: "Ana Ruiz", docs: { insurance: true, w9: false, authority: true, agreement: false, refs: false }, qualified: false },
];
const SEED_PACKETS = [
  { id: "P1", carrier: "CR1", broker: "Lone Star Freight Solutions", status: "approved", updated: "Dec 07" },
  { id: "P2", carrier: "CR1", broker: "Peachtree Logistics Group", status: "sent", updated: "Dec 09" },
  { id: "P3", carrier: "CR1", broker: "Gulf Coast Freight Brokers", status: "not_sent", updated: "—" },
  { id: "P4", carrier: "CR2", broker: "Music City Logistics", status: "sent", updated: "Dec 08" },
  { id: "P5", carrier: "CR2", broker: "Blue Ridge Brokerage LLC", status: "not_sent", updated: "—" },
  { id: "P6", carrier: "CR3", broker: "Mile High Dispatch Co", status: "approved", updated: "Dec 06" },
  { id: "P7", carrier: "CR3", broker: "Cascade Load Masters", status: "not_sent", updated: "—" },
];

const SEED_INVOICES = [
  { id: "INV-2041", broker: "Lone Star Freight Solutions", load: "LD-8822", amount: 2850, age: 12, bucket: "Current", payAvg: 21, reminded: false },
  { id: "INV-2038", broker: "Peachtree Logistics Group", load: "LD-8815", amount: 1975, age: 18, bucket: "Current", payAvg: 24, reminded: false },
  { id: "INV-2029", broker: "Gulf Coast Freight Brokers", load: "LD-8790", amount: 3200, age: 44, bucket: "31-60", payAvg: 45, reminded: true },
  { id: "INV-2025", broker: "Music City Logistics", load: "LD-8781", amount: 2450, age: 52, bucket: "31-60", payAvg: 38, reminded: false },
  { id: "INV-2011", broker: "Blue Ridge Brokerage LLC", load: "LD-8744", amount: 1890, age: 73, bucket: "61+", payAvg: 65, reminded: true },
  { id: "INV-2004", broker: "Sunshine State Freight", load: "LD-8720", amount: 2760, age: 68, bucket: "61+", payAvg: 61, reminded: false },
  { id: "INV-1998", broker: "Cascade Load Masters", load: "LD-8702", amount: 3050, age: 0, bucket: "Paid", payAvg: 19, reminded: false },
  { id: "INV-1992", broker: "Mile High Dispatch Co", load: "LD-8688", amount: 1640, age: 0, bucket: "Paid", payAvg: 22, reminded: false },
];

const SEED_COMPLIANCE = [
  { name: "Roadrunners Cargo LLC", dot: "4087330", authority: "ACTIVE", insDays: 148, bond: "Active USD 75K", flags: 0 },
  { name: "Prairie Wind Transport", dot: "4102338", authority: "ACTIVE", insDays: 5, bond: "n/a", flags: 1 },
  { name: "Delta Van Lines Inc", dot: "4102338", authority: "ACTIVE", insDays: 62, bond: "n/a", flags: 0 },
  { name: "Ironhorse Trucking LLC", dot: "4110902", authority: "OUT OF SERVICE", insDays: -3, bond: "n/a", flags: 3 },
  { name: "Gulf Coast Freight Brokers", dot: "3865009", authority: "ACTIVE", insDays: 96, bond: "SUSPENSION PENDING", flags: 2 },
  { name: "Sonoran Haul Carriers", dot: "4098221", authority: "ACTIVE", insDays: 27, bond: "n/a", flags: 1 },
];

const HOT_BROKERS = [
  { id: "B1", name: "Lone Star Freight Solutions", region: "TX", lanes: "TX→GA / TX→FL" },
  { id: "B2", name: "Gulf Coast Freight Brokers", region: "TX", lanes: "TX→LA / TX→TX" },
  { id: "B3", name: "Peachtree Logistics Group", region: "Southeast", lanes: "GA→FL / GA→NC" },
  { id: "B4", name: "Sunshine State Freight", region: "Southeast", lanes: "FL→GA / FL→TX" },
  { id: "B5", name: "Music City Logistics", region: "Southeast", lanes: "TN→GA / TN→IL" },
  { id: "B6", name: "Blue Ridge Brokerage LLC", region: "Southeast", lanes: "NC→GA / NC→FL" },
  { id: "B7", name: "Bayou Freight Partners", region: "TX", lanes: "LA→TX / LA→MS" },
  { id: "B8", name: "Keystone Load Board", region: "Midwest", lanes: "PA→OH / PA→NY" },
  { id: "B9", name: "Mile High Dispatch Co", region: "West", lanes: "CO→TX / CO→AZ" },
  { id: "B10", name: "Cascade Load Masters", region: "West", lanes: "WA→CA / WA→OR" },
];

const PHRASES = [
  { group: "Rate push", items: [
    "I can cover that lane today, but at 781 miles I need USD 2,200 to make the truck work. Can you meet me there?",
    "That is under my cost per mile with the deadhead. If you can do 2.35 a mile I will sign the ratecon right now.",
    "Trucks are tight in Dallas this week. I have two other offers on this lane. What is your best number?",
    "Give me USD 150 more and I will take the detention risk off your plate.",
  ]},
  { group: "Detention ask", items: [
    "Driver has been on site 2 hours 15 minutes. Per the ratecon, detention starts after 2 free hours at USD 50 an hour. Please confirm.",
    "Can you add detention language before I dispatch? Two hours free, then USD 50 an hour.",
    "I need a signed POD with in and out times so detention can be billed without a dispute.",
  ]},
  { group: "Intro", items: [
    "Good morning, this is dispatch with Dispatch Desk. We run 6 vans out of Texas and the Southeast. Who handles carrier setup on your side?",
    "We are an asset-based carrier, MC active, USD 1M auto liability, USD 100K cargo. Can I send you our packet?",
    "I saw your authority just went active. Congratulations. We cover TX, GA and FL daily if you need capacity.",
  ]},
  { group: "Load details", items: [
    "Confirm for me: pickup number, exact appointment time, commodity, weight, and is it driver assist?",
    "Is delivery a live unload or drop trailer? How many free hours before detention?",
    "Send the ratecon to dispatch@dispatchdesk.co and I will get a driver assigned within the hour.",
  ]},
  { group: "Decline politely", items: [
    "That rate does not work for my truck today, but keep me on your list for Dallas outbound. I will call you tomorrow.",
    "I will pass on this one. If something opens at 2.40 or better on that lane, text me first.",
    "Appreciate you thinking of us. Not a fit this week. Let us talk Tuesday when my truck resets.",
  ]},
];

const DRIVER_TEMPLATES = [
  { title: "Pickup confirmation", text: "Hi {driver}, you are loaded for {broker}. Pickup {city} at {time}. Pickup number {po}. Send me a photo of the BOL before you leave." },
  { title: "Detention reminder", text: "Hi {driver}, write your arrival and departure times on the paperwork. After 2 hours we bill USD 50 per hour. Text me when you check in." },
  { title: "Empty update request", text: "Hi {driver}, what city and state will you be empty, and what day? One short voice note is fine." },
];

const VOICE_NOTES = [
  { id: "V1", driver: "Chris Noland · 104", when: "07:42", transcript: "Empty Dallas Tuesday, can go anywhere south.", parsed: { city: "Dallas", state: "TX", date: "Dec 15", unit: "104" } },
  { id: "V2", driver: "Devon Price · 105", when: "08:15", transcript: "Unloaded Chicago this morning, roads icy, want something going south.", parsed: { city: "Chicago", state: "IL", date: "Dec 10", unit: "105" } },
];

const REVENUE_7D = [
  { day: "Thu", revenue: 2100 }, { day: "Fri", revenue: 3250 }, { day: "Sat", revenue: 1800 },
  { day: "Sun", revenue: 900 }, { day: "Mon", revenue: 3600 }, { day: "Tue", revenue: 3300 },
  { day: "Wed", revenue: 3500 },
];
const NEW_PER_DAY = [
  { day: "Thu", brokers: 112, carriers: 240 }, { day: "Fri", brokers: 98, carriers: 215 },
  { day: "Sat", brokers: 41, carriers: 88 }, { day: "Sun", brokers: 22, carriers: 51 },
  { day: "Mon", brokers: 131, carriers: 262 }, { day: "Tue", brokers: 126, carriers: 248 },
  { day: "Wed", brokers: 142, carriers: 271 },
];
const EMAIL_TEMPLATE = "Hi {name},\n\nI saw {company} just got its broker authority active — congratulations.\n\nWe dispatch {trucks} trucks running {lanes}. USD 1M liability, USD 100K cargo, clean inspections.\n\nCan I send you our carrier packet? If you have anything out of {state} this week I can cover it.\n\nThanks,\nDispatch Desk\nMC 1391220 · USDOT 4087330\nReply STOP to opt out.";
const QUAL_QUESTIONS = [
  "MC / USDOT number?", "Equipment type (van / reefer / flatbed)?",
  "Preferred lanes or states?", "Insurance certificate (attach)?",
  "W9 (attach)?", "Two broker references?",
];
const FRAUD_CHECKS = [
  "MC verified ACTIVE on FMCSA SAFER today",
  "Phone number matches FMCSA registry",
  "Email domain matches company website",
  "Insurance certificate received direct from agent",
  "No recent name / MC / address change (chameleon check)",
  "Verification saved to verification_log",
];

/* ---------------------------------------------------------- dashboard */
function Dashboard({ s, go }) {
  const empty = s.trucks.filter((t) => t.status === "empty").length;
  const followups = s.contacts.filter((c) => c.status === "followup").length;
  const kpis = [
    { label: "Weekly Revenue", value: usd(18450), icon: DollarSign, tone: "text-emerald-400" },
    { label: "Loads Booked", value: "12", icon: Package, tone: "text-amber-400" },
    { label: "Avg RPM", value: "2.42", icon: Zap, tone: "text-sky-400" },
    { label: "Empty Trucks", value: String(empty), icon: Truck, tone: "text-amber-400" },
    { label: "Follow-ups Due", value: String(followups), icon: Mail, tone: "text-violet-400" },
    { label: "Fraud Alerts", value: "2", icon: ShieldAlert, tone: "text-red-400" },
  ];
  const pipeline = [
    { t: "03:00 — FMCSA scrape + diff finished (142 new brokers, 271 new carriers)", done: true },
    { t: "03:05 — New authorities scored, 14 brokers above 80", done: true },
    { t: "08:10 — 8 outreach emails sent via Gmail (quota 47/500)", done: true },
    { t: "11:32 — 2 replies detected (1 broker interested, 1 carrier interested)", done: true },
    { t: "14:05 — Load LD-8845 booked, truck 106 → TX", done: true },
    { t: "Next: day-3 follow-ups run at 17:00 (4 contacts queued)", done: false },
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {kpis.map((k) => (
          <Card key={k.label} className="p-4">
            <div className="flex items-center justify-between">
              <div className="text-xs text-zinc-500">{k.label}</div>
              <k.icon className={cx("h-4 w-4", k.tone)} />
            </div>
            <div className="mt-1 text-xl font-bold text-zinc-100">{k.value}</div>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHead icon={DollarSign} title="Revenue — last 7 days" sub="Booked load revenue, USD" />
          <div className="h-56 p-3">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={REVENUE_7D}>
                <defs>
                  <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.5} />
                    <stop offset="100%" stopColor="#f59e0b" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#27272a" vertical={false} />
                <XAxis dataKey="day" stroke="#71717a" fontSize={12} />
                <YAxis stroke="#71717a" fontSize={12} />
                <Tooltip contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, color: "#e4e4e7" }} />
                <Area type="monotone" dataKey="revenue" stroke="#f59e0b" fill="url(#rev)" strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card>
          <CardHead icon={Radar} title="New authorities per day" sub="From daily FMCSA census diff" />
          <div className="h-56 p-3">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={NEW_PER_DAY}>
                <CartesianGrid stroke="#27272a" vertical={false} />
                <XAxis dataKey="day" stroke="#71717a" fontSize={12} />
                <YAxis stroke="#71717a" fontSize={12} />
                <Tooltip contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, color: "#e4e4e7" }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="brokers" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                <Bar dataKey="carriers" fill="#38bdf8" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHead icon={CheckCircle2} title="Today's pipeline" sub="Thu, Dec 10, 2026" />
          <div className="space-y-2 p-4">
            {pipeline.map((p, i) => (
              <div key={i} className="flex items-start gap-2 text-sm">
                {p.done
                  ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  : <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />}
                <span className={p.done ? "text-zinc-300" : "text-amber-300"}>{p.t}</span>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <CardHead icon={Bell} title="Live alerts" right={<Btn small tone="ghost" onClick={() => go("fraud")}>Open Risk <ArrowRight className="h-3 w-3" /></Btn>} />
          <div className="space-y-3 p-4">
            <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-sm">
              <div className="flex items-center gap-2 font-medium text-red-400"><Ban className="h-4 w-4" /> Broker bond suspension pending</div>
              <div className="mt-1 text-zinc-400">Gulf Coast Freight Brokers (DOT 3865009) — USD 75K bond flagged. Do not book unpaid loads until cleared.</div>
            </div>
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
              <div className="flex items-center gap-2 font-medium text-amber-400"><AlertTriangle className="h-4 w-4" /> Insurance expires in 5 days</div>
              <div className="mt-1 text-zinc-400">Prairie Wind Transport (DOT 4102338) — request updated certificate before next dispatch.</div>
            </div>
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3 text-sm">
              <div className="flex items-center gap-2 font-medium text-sky-400"><Timer className="h-4 w-4" /> Detention running — Atlanta GA</div>
              <div className="mt-1 text-zinc-400">Truck 101 at Lone Star receiver, 2h 15m elapsed. Billable at USD 50/hr after 2 free hours.</div>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- scraper */
const SCRAPE_STEPS = [
  "Downloading Company Census File snapshot…",
  "Downloading Carrier All-With-History (authority + insurance)…",
  "Diffing against yesterday's snapshot (crm.db)…",
  "Scoring new authorities (broker opportunity / carrier risk)…",
  "Writing new_leads.csv…",
  "Posting to Discord #new-brokers / #new-carriers…",
  "Done — leads added to Leads & Scoring.",
];
function Scraper({ s, set }) {
  const [running, setRunning] = useState(false);
  const [step, setStep] = useState(-1);
  const timer = useRef(null);
  const run = () => {
    if (running) return;
    setRunning(true); setStep(0);
    let i = 0;
    timer.current = setInterval(() => {
      i += 1;
      if (i >= SCRAPE_STEPS.length) {
        clearInterval(timer.current);
        setRunning(false);
        set((p) => ({ ...p, scraped: true, leads: p.leads.some((l) => l.id === "L13") ? p.leads : [...p.leads, ...EXTRA_LEADS] }));
      }
      setStep(i);
    }, 700);
  };
  useEffect(() => () => clearInterval(timer.current), []);
  const diffRows = s.scraped ? EXTRA_LEADS : SEED_LEADS.slice(0, 4);
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHead icon={Radar} title="FMCSA daily scrape" sub="Company Census + Carrier All-With-History"
          right={<Btn onClick={run} disabled={running}>{running ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} {running ? "Running…" : "Run Scrape"}</Btn>} />
        <div className="space-y-3 p-4">
          <Bar_ pct={running || step >= SCRAPE_STEPS.length ? ((step + (running ? 0 : 1)) / SCRAPE_STEPS.length) * 100 : step >= 0 ? 100 : 0} />
          <div className="rounded-lg bg-zinc-950 p-3 font-mono text-xs">
            {step < 0 && !s.scraped ? <div className="text-zinc-600">Last run 03:00 · 142 new brokers · 271 new carriers · posted to Discord ✓</div> : null}
            {s.scraped && step < 0 ? <div className="text-emerald-400">Manual run finished · 2 new leads added · Discord notified ✓</div> : null}
            {SCRAPE_STEPS.slice(0, step + 1).map((t, i) => (
              <div key={i} className={cx("py-0.5", i === step && running ? "text-amber-400" : "text-emerald-400")}>
                {i < step || !running ? "✓ " : "→ "}{t}
              </div>
            ))}
          </div>
        </div>
        <div className="border-t border-zinc-800 px-4 py-3">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">{s.scraped ? "Today's diff (manual run)" : "Latest diff — 03:00 run"}</div>
          <table className="w-full">
            <thead><tr><Th>Type</Th><Th>DOT</Th><Th>Name</Th><Th>State</Th><Th>Auth age</Th></tr></thead>
            <tbody>
              {diffRows.map((l) => (
                <tr key={l.id} className="border-t border-zinc-800">
                  <Td><Pill tone={l.type === "broker" ? "amber" : "sky"}>{l.type}</Pill></Td>
                  <Td className="font-mono text-xs">{l.dot}</Td><Td>{l.name}</Td><Td>{l.state}</Td>
                  <Td>{l.age}d</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="space-y-4">
        <Card>
          <CardHead icon={Clock} title="Schedule" />
          <div className="space-y-3 p-4 text-sm">
            <div className="flex items-center justify-between"><span className="text-zinc-300">Daily scrape at 3:00 AM</span><Toggle on={s.scheduleOn} onChange={(v) => set((p) => ({ ...p, scheduleOn: v }))} /></div>
            <div className="flex items-center justify-between"><span className="text-zinc-300">Attach CSV to Discord post</span><Toggle on={s.csvAttach} onChange={(v) => set((p) => ({ ...p, csvAttach: v }))} /></div>
            <div className="text-xs text-zinc-500">Runs even when the app is closed once the backend service is installed (Phase 3).</div>
          </div>
        </Card>
        <Card>
          <CardHead icon={FileText} title="Last snapshot" />
          <div className="space-y-2 p-4 text-sm text-zinc-400">
            <div className="flex justify-between"><span>Company Census</span><span className="text-zinc-200">Dec 04, 2026</span></div>
            <div className="flex justify-between"><span>Carrier All-With-History</span><span className="text-zinc-200">Dec 09, 2026</span></div>
            <div className="flex justify-between"><span>Registry rows</span><span className="text-zinc-200">2.9M</span></div>
            <div className="flex justify-between"><span>New brokers today</span><span className="text-amber-400">142</span></div>
            <div className="flex justify-between"><span>New carriers today</span><span className="text-sky-400">271</span></div>
          </div>
        </Card>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- leads */
function Leads({ s, set, draftFor }) {
  const [type, setType] = useState("all");
  const [state, setState] = useState("all");
  const [minScore, setMinScore] = useState("0");
  const [sortDesc, setSortDesc] = useState(true);
  const [sel, setSel] = useState(null);
  const states = useMemo(() => ["all", ...Array.from(new Set(s.leads.map((l) => l.state))).sort()], [s.leads]);
  const rows = useMemo(() => s.leads
    .filter((l) => (type === "all" || l.type === type) && (state === "all" || l.state === state) && l.score >= Number(minScore))
    .sort((a, b) => sortDesc ? b.score - a.score : a.score - b.score), [s.leads, type, state, minScore, sortDesc]);
  const breakdown = (l) => [
    { k: "Authority age", v: l.age <= 60 ? (l.type === "broker" ? "+30 fresh broker opportunity" : "+10 (risk: new carrier)") : "+15 established", ok: true },
    { k: "Insurance on file", v: l.insurance ? "+25" : "−20 missing", ok: l.insurance },
    { k: "Bond / trust status", v: l.bond === "n/a" ? "n/a (carrier)" : l.bond.startsWith("Active") ? "+25 active USD 75K" : "−25 SUSPENSION PENDING", ok: !l.bond.includes("SUSPENSION") },
    { k: "Address / phone match", v: l.addr ? "+20 registry match" : "−15 mismatch (chameleon flag)", ok: l.addr },
  ];
  return (
    <div className="space-y-4">
      <Card className="p-3">
        <div className="flex flex-wrap items-center gap-3">
          <Sel value={type} onChange={setType} options={["all", "broker", "carrier"]} className="w-32" />
          <Sel value={state} onChange={setState} options={states} className="w-28" />
          <Sel value={minScore} onChange={setMinScore} options={["0", "50", "70", "80", "90"]} className="w-32" />
          <span className="text-xs text-zinc-500">min score</span>
          <Btn small tone="ghost" onClick={() => setSortDesc(!sortDesc)}>Score {sortDesc ? "↓" : "↑"}</Btn>
          <span className="ml-auto text-xs text-zinc-500">{rows.length} leads</span>
        </div>
      </Card>
      <Card>
        <table className="w-full">
          <thead><tr><Th>Type</Th><Th>DOT / MC</Th><Th>Company</Th><Th>ST</Th><Th>PU</Th><Th>Auth</Th><Th>Score</Th><Th>Flag</Th></tr></thead>
          <tbody>
            {rows.map((l) => (
              <tr key={l.id} onClick={() => setSel(l)} className="cursor-pointer border-t border-zinc-800 hover:bg-zinc-800/50">
                <Td><Pill tone={l.type === "broker" ? "amber" : "sky"}>{l.type}</Pill></Td>
                <Td className="font-mono text-xs">{l.dot}<div className="text-zinc-600">MC {l.mc}</div></Td>
                <Td className="font-medium text-zinc-100">{l.name}</Td>
                <Td>{l.state}</Td><Td>{l.pu || "—"}</Td><Td>{l.age}d</Td>
                <Td><span className={cx("font-bold", l.score >= 80 ? "text-emerald-400" : l.score >= 60 ? "text-amber-400" : "text-red-400")}>{l.score}</span></Td>
                <Td>{l.age < 60 ? (l.type === "broker"
                  ? <Pill tone="green">NEW AUTH — outreach</Pill>
                  : <Pill tone="red">NEW CARRIER — fraud risk</Pill>) : <Pill tone="zinc">established</Pill>}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Modal open={!!sel} onClose={() => setSel(null)} title={sel ? sel.name : ""} wide>
        {sel ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Pill tone={sel.type === "broker" ? "amber" : "sky"}>{sel.type}</Pill>
              <Pill tone="zinc">DOT {sel.dot}</Pill><Pill tone="zinc">MC {sel.mc}</Pill>
              <Pill tone={sel.score >= 80 ? "green" : sel.score >= 60 ? "amber" : "red"}>score {sel.score}/100</Pill>
            </div>
            <div className="grid gap-2 text-sm text-zinc-400 sm:grid-cols-2">
              <div>State: <span className="text-zinc-200">{sel.state}</span></div>
              <div>Authority age: <span className="text-zinc-200">{sel.age} days</span></div>
              <div>Email: <span className="text-zinc-200">{sel.email}</span></div>
              <div>Power units: <span className="text-zinc-200">{sel.pu || "broker"}</span></div>
            </div>
            <div className="rounded-lg border border-zinc-800">
              <div className="border-b border-zinc-800 px-3 py-2 text-xs font-semibold uppercase text-zinc-500">Score breakdown</div>
              {breakdown(sel).map((b) => (
                <div key={b.k} className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-sm last:border-0">
                  <span className="text-zinc-300">{b.k}</span>
                  <span className={b.ok ? "text-emerald-400" : "text-red-400"}>{b.v}</span>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <Btn tone="ghost" onClick={() => setSel(null)}>Close</Btn>
              <Btn onClick={() => { draftFor(sel); setSel(null); }}><Mail className="h-4 w-4" /> Draft outreach</Btn>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------- outreach */
function Outreach({ s, set, draft, setDraft }) {
  const [selId, setSelId] = useState(null);
  const [maxNew, setMaxNew] = useState("40");
  const [fDay, setFDay] = useState("3");
  const [cDay, setCDay] = useState("7");
  const sel = s.contacts.find((c) => c.id === selId) || null;
  const sentToday = s.sentToday;
  const setStatus = (id, status) => set((p) => ({ ...p, contacts: p.contacts.map((c) => c.id === id ? { ...c, status } : c) }));
  const send = () => {
    if (!sel || sentToday >= 500) return;
    setStatus(sel.id, sel.status === "new" ? "sent" : "followup");
    set((p) => ({
      ...p, sentToday: p.sentToday + 1,
      timeline: [{ t: nowTime(), msg: `Email ${sel.status === "new" ? "sent" : "day-3 follow-up sent (same thread)"} → ${sel.email}` }, ...p.timeline],
    }));
  };
  const sendQual = (c) => {
    if (c.intent === "stop") return;
    setStatus(c.id, "qual");
    set((p) => ({ ...p, timeline: [{ t: nowTime(), msg: `6-question qualification email → ${c.email} (replied carrier, no stop words)` }, ...p.timeline] }));
  };
  const counts = useMemo(() => {
    const o = {}; Object.keys(STATUS_META).forEach((k) => o[k] = s.contacts.filter((c) => c.status === k).length); return o;
  }, [s.contacts]);
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="space-y-4 xl:col-span-2">
        <Card className="p-4">
          <div className="mb-1 flex items-center justify-between text-sm">
            <span className="text-zinc-300">Gmail quota today</span>
            <span className={sentToday > 450 ? "text-red-400" : "text-amber-400"}>{sentToday}/500</span>
          </div>
          <Bar_ pct={(sentToday / 500) * 100} tone={sentToday > 450 ? "bg-red-500" : "bg-amber-500"} />
          <div className="mt-3 flex flex-wrap gap-2">
            {Object.entries(STATUS_META).map(([k, m]) => <Pill key={k} tone={m.tone}>{m.label}: {counts[k]}</Pill>)}
          </div>
        </Card>
        <Card>
          <table className="w-full">
            <thead><tr><Th>Contact</Th><Th>Company</Th><Th>Type</Th><Th>Status</Th><Th>Day</Th></tr></thead>
            <tbody>
              {s.contacts.map((c) => (
                <tr key={c.id} onClick={() => { setSelId(c.id); if (!draft) setDraft(EMAIL_TEMPLATE.replaceAll("{name}", c.name.split(" ")[0]).replaceAll("{company}", c.company).replaceAll("{state}", c.state).replaceAll("{trucks}", "6").replaceAll("{lanes}", "TX, GA, FL")); }}
                  className={cx("cursor-pointer border-t border-zinc-800 hover:bg-zinc-800/50", selId === c.id && "bg-zinc-800/60")}>
                  <Td className="font-medium text-zinc-100">{c.name}<div className="text-xs text-zinc-500">{c.email}</div></Td>
                  <Td>{c.company}</Td>
                  <Td><Pill tone={c.type === "broker" ? "amber" : "sky"}>{c.type}</Pill></Td>
                  <Td><Pill tone={STATUS_META[c.status].tone}>{STATUS_META[c.status].label}</Pill></Td>
                  <Td>{c.days}d</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <div className="space-y-4">
        <Card>
          <CardHead icon={Mail} title={sel ? "Draft → " + sel.name : "Email draft"} sub="Variables: {name} {company} {state} {trucks} {lanes}" />
          <div className="space-y-3 p-4">
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={10} className={cx(inp, "font-mono text-xs")} placeholder="Select a contact to load the template…" />
            <Btn onClick={send} disabled={!sel || sel.status === "cold" || sel.status === "qual"} className="w-full justify-center">
              <Send className="h-4 w-4" /> {sel && sel.status === "new" ? "Send first email" : "Send"} {sel && sel.status === "cold" ? "(cold — blocked)" : ""}
            </Btn>
          </div>
        </Card>
        <Card>
          <CardHead icon={Inbox} title="Reply inbox" sub="Auto-detected intents" />
          <div className="space-y-3 p-4 text-sm">
            {s.contacts.filter((c) => c.status === "replied" || c.intent).map((c) => (
              <div key={c.id} className="rounded-lg border border-zinc-800 p-3">
                <div className="font-medium text-zinc-100">{c.name} · {c.company}</div>
                <div className="mt-1 text-xs italic text-zinc-500">
                  {c.intent === "stop" ? "\"Please remove me from your list.\"" : c.type === "carrier" ? "\"Yes, find me loads. I run reefer CO to TX.\"" : "\"Interested — send your packet and MC. We have TX outbound weekly.\""}
                </div>
                <div className="mt-2 flex items-center justify-between">
                  {c.intent === "stop"
                    ? <Pill tone="red">stop word → cold, no qual email</Pill>
                    : <Pill tone="green">interested</Pill>}
                  {c.status === "replied" && c.type === "carrier" && c.intent !== "stop"
                    ? <Btn small tone="green" onClick={() => sendQual(c)}>Send 6-Q qual</Btn>
                    : c.status === "qual" ? <Pill tone="green">qual sent ✓</Pill> : null}
                </div>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <CardHead icon={Clock} title="Follow-up scheduler" sub="followup_scheduler.py" />
          <div className="grid grid-cols-3 gap-2 p-4">
            <Field label="MAX_NEW_PER_DAY"><input className={inp} value={maxNew} onChange={(e) => setMaxNew(e.target.value)} /></Field>
            <Field label="FOLLOWUP_DAY"><input className={inp} value={fDay} onChange={(e) => setFDay(e.target.value)} /></Field>
            <Field label="COLD_DAY"><input className={inp} value={cDay} onChange={(e) => setCDay(e.target.value)} /></Field>
            <div className="col-span-3 text-xs text-zinc-500">Next run 17:00 · day-3 same-thread follow-ups, day-7 → cold. Replies stop all outreach.</div>
          </div>
        </Card>
        <Card>
          <CardHead icon={FileText} title="Send log" />
          <div className="max-h-40 space-y-1 overflow-y-auto p-4 font-mono text-xs text-zinc-400">
            {s.timeline.length === 0 ? <div className="text-zinc-600">No sends this session yet.</div> : null}
            {s.timeline.map((l, i) => <div key={i}><span className="text-zinc-600">{l.t}</span> {l.msg}</div>)}
          </div>
        </Card>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- carrier intake */
function Intake({ s, set }) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState(["", "", "", "", "", ""]);
  const [saved, setSaved] = useState(false);
  const setAns = (i, v) => setAnswers((a) => a.map((x, j) => j === i ? v : x));
  const advance = (id) => set((p) => ({
    ...p, packets: p.packets.map((pk) => pk.id === id
      ? { ...pk, status: pk.status === "not_sent" ? "sent" : "approved", updated: "Dec 10" } : pk),
  }));
  const pktTone = { not_sent: "zinc", sent: "amber", approved: "green" };
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="space-y-4">
        <Card>
          <CardHead icon={ClipboardCheck} title="6-question qualification wizard" sub="Sent automatically to carriers who reply (no stop words)" />
          <div className="p-4">
            <div className="mb-4 flex items-center gap-1">
              {QUAL_QUESTIONS.map((_, i) => (
                <React.Fragment key={i}>
                  <div className={cx("flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold",
                    i < step ? "bg-emerald-500 text-zinc-950" : i === step ? "bg-amber-500 text-zinc-950" : "bg-zinc-800 text-zinc-500")}>
                    {i < step ? <Check className="h-4 w-4" /> : i + 1}
                  </div>
                  {i < 5 ? <div className={cx("h-0.5 flex-1", i < step ? "bg-emerald-500" : "bg-zinc-800")} /> : null}
                </React.Fragment>
              ))}
            </div>
            <div className="mb-1 text-sm font-semibold text-zinc-100">Q{step + 1}. {QUAL_QUESTIONS[step]}</div>
            {step === 3 || step === 4 ? (
              <button onClick={() => setAns(step, "certificate_uploaded.pdf")}
                className="mt-2 w-full rounded-lg border border-dashed border-zinc-600 p-4 text-sm text-zinc-400 hover:border-amber-500 hover:text-amber-400">
                {answers[step] ? <span className="text-emerald-400">✓ {answers[step]}</span> : "Click to attach file (simulated)"}
              </button>
            ) : (
              <input className={cx(inp, "mt-2")} value={answers[step]} onChange={(e) => setAns(step, e.target.value)} placeholder="Type answer…" />
            )}
            <div className="mt-4 flex justify-between">
              <Btn tone="ghost" onClick={() => setStep(Math.max(0, step - 1))} disabled={step === 0}><ChevronLeft className="h-4 w-4" /> Back</Btn>
              {step < 5
                ? <Btn onClick={() => setStep(step + 1)}>Next <ChevronRight className="h-4 w-4" /></Btn>
                : <Btn tone="green" onClick={() => setSaved(true)}><Check className="h-4 w-4" /> Save carrier profile</Btn>}
            </div>
            {saved ? (
              <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
                <div className="text-sm font-semibold text-emerald-400">Carrier profile created ✓</div>
                <div className="mt-1 text-xs text-zinc-400">MC {answers[0] || "—"} · {answers[1] || "—"} · lanes {answers[2] || "—"} · docs attached · refs {answers[5] || "—"}. Broker matching can now use this profile instead of hand-typed fields.</div>
              </div>
            ) : null}
          </div>
        </Card>
        <Card>
          <CardHead icon={Building2} title="Qualified carriers" />
          <div className="space-y-3 p-4">
            {s.carriers.map((c) => {
              const done = Object.values(c.docs).filter(Boolean).length;
              return (
                <div key={c.id} className="rounded-lg border border-zinc-800 p-3">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-semibold text-zinc-100">{c.name}</div>
                    <Pill tone={c.qualified ? "green" : "amber"}>{c.qualified ? "qualified" : "docs pending"}</Pill>
                  </div>
                  <div className="mt-1 text-xs text-zinc-500">MC {c.mc} · {c.equip} · {c.lanes}</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {Object.entries(c.docs).map(([k, v]) => (
                      <Pill key={k} tone={v ? "green" : "zinc"}>{v ? <Check className="h-3 w-3" /> : <Clock className="h-3 w-3" />} {k}</Pill>
                    ))}
                  </div>
                  <div className="mt-2"><Bar_ pct={(done / 5) * 100} tone="bg-emerald-500" /></div>
                </div>
              );
            })}
          </div>
        </Card>
      </div>
      <Card>
        <CardHead icon={FileText} title="Broker setup tracker" sub="carrier_broker_setup · not_sent → sent → approved" />
        <table className="w-full">
          <thead><tr><Th>Carrier</Th><Th>Broker</Th><Th>Status</Th><Th>Updated</Th><Th></Th></tr></thead>
          <tbody>
            {s.packets.map((p) => {
              const carrier = s.carriers.find((c) => c.id === p.carrier);
              return (
                <tr key={p.id} className="border-t border-zinc-800">
                  <Td className="text-xs">{carrier ? carrier.name : p.carrier}</Td>
                  <Td>{p.broker}</Td>
                  <Td><Pill tone={pktTone[p.status]}>{p.status}</Pill></Td>
                  <Td className="text-xs text-zinc-500">{p.updated}</Td>
                  <Td>{p.status !== "approved"
                    ? <Btn small tone="ghost" onClick={() => advance(p.id)}>{p.status === "not_sent" ? "Send packet" : "Mark approved"}</Btn>
                    : <CheckCircle2 className="h-4 w-4 text-emerald-400" />}</Td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="border-t border-zinc-800 p-4 text-xs text-zinc-500">
          Once approved, the carrier can be booked on that broker's loads the same day. The app auto-generates the packet (insurance cert + W9 + authority letter + agreement) from the intake answers.
        </div>
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------- loads & ratecons */
const SAMPLE_RATECON = `RATE CONFIRMATION — LD-8850
Broker: Peachtree Logistics Group  MC 1291002
Pickup: Macon GA, Dec 11 08:00-10:00, PU# 55821
Delivery: Orlando FL, Dec 12 09:00, live unload
Commodity: Produce  Weight: 38,500 lbs  Miles: 456
Rate: USD 1,240 all-in
Detention: no detention until 3 hours, then USD 40/hr
Driver assist required. Temperature 34F continuous.`;
function Loads({ s, set, cpm }) {
  const [rc, setRc] = useState("");
  const [parsed, setParsed] = useState(null);
  const [calc, setCalc] = useState({ miles: "781", rate: "1950", dh: "42" });
  const parse = () => {
    const txt = rc || SAMPLE_RATECON;
    if (!rc) setRc(SAMPLE_RATECON);
    const grab = (re) => { const m = txt.match(re); return m ? m[1].trim() : "—"; };
    const detention = grab(/Detention:\s*(.+)/i);
    setParsed({
      pickup: grab(/Pickup:\s*(.+)/i), delivery: grab(/Delivery:\s*(.+)/i),
      commodity: grab(/Commodity:\s*([^\n]+?)\s{2}/i), weight: grab(/Weight:\s*([\d,]+)/i),
      rate: grab(/Rate:\s*USD\s*([\d,]+)/i), detention,
      buried: /no detention until [3-9]/i.test(detention) || /driver assist/i.test(txt),
    });
  };
  const miles = Number(calc.miles) || 0, rate = Number(calc.rate) || 0, dh = Number(calc.dh) || 0;
  const rpm = miles ? rate / miles : 0;
  const allIn = miles + dh ? rate / (miles + dh) : 0;
  const profit = rate - (miles + dh) * Number(cpm);
  const book = (load) => {
    const truck = s.trucks.find((t) => t.status === "empty");
    set((p) => ({
      ...p,
      loads: p.loads.map((l) => l.id === load.id ? { ...l, status: "booked", truck: truck ? truck.unit : "—" } : l),
      trucks: truck ? p.trucks.map((t) => t.unit === truck.unit ? { ...t, status: "loaded", dest: load.destState, emptyDate: "—" } : t) : p.trucks,
      timeline: [{ t: nowTime(), msg: `${load.id} booked → truck ${truck ? truck.unit : "—"}, dest ${load.destState} (tomorrow's pickup state)` }, ...p.timeline],
    }));
  };
  return (
    <div className="space-y-4">
      <Card>
        <CardHead icon={Package} title="Available loads" sub={`Profit at ${cpm}/mi cost · booking sets truck loaded + dest state`} />
        <table className="w-full">
          <thead><tr><Th>Load</Th><Th>Broker</Th><Th>Lane</Th><Th>Miles</Th><Th>Rate</Th><Th>RPM</Th><Th>DH</Th><Th>Profit</Th><Th></Th></tr></thead>
          <tbody>
            {s.loads.map((l) => {
              const r = l.rate / l.miles, pr = l.rate - (l.miles + l.dh) * Number(cpm);
              return (
                <tr key={l.id} className="border-t border-zinc-800">
                  <Td className="font-mono text-xs">{l.id}</Td>
                  <Td className="text-xs">{l.broker}</Td>
                  <Td className="whitespace-nowrap">{l.origin} → {l.dest}</Td>
                  <Td>{l.miles}</Td><Td>{usd(l.rate)}</Td>
                  <Td><span className={r >= 2.4 ? "text-emerald-400" : r >= 2.0 ? "text-amber-400" : "text-red-400"}>{r.toFixed(2)}</span></Td>
                  <Td>{l.dh}mi</Td>
                  <Td className={pr > 0 ? "text-emerald-400" : "text-red-400"}>{usd(pr)}</Td>
                  <Td>{l.status === "booked"
                    ? <Pill tone="green">booked · {l.truck}</Pill>
                    : <Btn small onClick={() => book(l)}>Book</Btn>}</Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHead icon={FileText} title="RateCon parser" sub="Paste text — extracts fields, flags buried clauses"
            right={<Btn small onClick={parse}><Zap className="h-3 w-3" /> Parse</Btn>} />
          <div className="space-y-3 p-4">
            <textarea rows={6} className={cx(inp, "font-mono text-xs")} value={rc} onChange={(e) => setRc(e.target.value)} placeholder="Paste rate confirmation text here (or click Parse for sample)…" />
            {parsed ? (
              <div className="space-y-2 text-sm">
                <div className="grid gap-1 text-zinc-400">
                  <div>Pickup: <span className="text-zinc-200">{parsed.pickup}</span></div>
                  <div>Delivery: <span className="text-zinc-200">{parsed.delivery}</span></div>
                  <div>Commodity / weight: <span className="text-zinc-200">{parsed.commodity} · {parsed.weight} lbs</span></div>
                  <div>Rate: <span className="text-zinc-200">USD {parsed.rate}</span></div>
                </div>
                {parsed.buried ? (
                  <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-2 text-xs text-red-400">
                    <AlertTriangle className="mr-1 inline h-3 w-3" /> Buried clauses: "{parsed.detention}" + driver assist required. Negotiate before signing.
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </Card>
        <Card>
          <CardHead icon={DollarSign} title="RPM & profit calculator" />
          <div className="p-4">
            <div className="grid grid-cols-3 gap-2">
              <Field label="Miles"><input className={inp} value={calc.miles} onChange={(e) => setCalc({ ...calc, miles: e.target.value })} /></Field>
              <Field label="Rate (USD)"><input className={inp} value={calc.rate} onChange={(e) => setCalc({ ...calc, rate: e.target.value })} /></Field>
              <Field label="Deadhead mi"><input className={inp} value={calc.dh} onChange={(e) => setCalc({ ...calc, dh: e.target.value })} /></Field>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-3 text-center">
              <div className="rounded-lg bg-zinc-950 p-3"><div className="text-xs text-zinc-500">RPM</div><div className="text-lg font-bold text-amber-400">{rpm.toFixed(2)}</div></div>
              <div className="rounded-lg bg-zinc-950 p-3"><div className="text-xs text-zinc-500">All-in RPM</div><div className="text-lg font-bold text-sky-400">{allIn.toFixed(2)}</div></div>
              <div className="rounded-lg bg-zinc-950 p-3"><div className="text-xs text-zinc-500">Profit</div><div className={cx("text-lg font-bold", profit > 0 ? "text-emerald-400" : "text-red-400")}>{usd(profit)}</div></div>
            </div>
            <div className="mt-2 text-xs text-zinc-500">Cost per mile {cpm} (editable in Settings) × {miles + dh} total miles.</div>
          </div>
        </Card>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- trucks & map */
const STATE_POS = {
  WA: [8, 8], OR: [6, 20], CA: [5, 38], AZ: [18, 55], NM: [28, 55], CO: [32, 38],
  TX: [40, 68], OK: [42, 50], LA: [52, 72], MN: [50, 12], IL: [58, 32], OH: [68, 30],
  TN: [64, 48], GA: [72, 60], FL: [78, 76], NC: [78, 46], PA: [78, 24],
};
const WEATHER_META = {
  FREEZE: { icon: Snowflake, tone: "sky" }, "HIGH WIND": { icon: Wind, tone: "amber" },
  SNOW: { icon: Snowflake, tone: "violet" }, clear: { icon: CheckCircle2, tone: "green" },
};
function Trucks({ s, set }) {
  const [edit, setEdit] = useState(null);
  const [form, setForm] = useState({ status: "empty", city: "", state: "TX" });
  const openEdit = (t) => { setEdit(t); setForm({ status: t.status, city: t.city, state: t.state }); };
  const save = () => {
    set((p) => ({ ...p, trucks: p.trucks.map((t) => t.unit === edit.unit ? { ...t, ...form } : t) }));
    setEdit(null);
  };
  const applyNote = (v) => {
    set((p) => ({
      ...p,
      trucks: p.trucks.map((t) => t.unit === v.parsed.unit ? { ...t, status: "empty", city: v.parsed.city, state: v.parsed.state, emptyDate: v.parsed.date } : t),
      voiceApplied: [...p.voiceApplied, v.id],
    }));
  };
  const suggestions = [
    { t: "104 empty Dallas → deadhead 190mi to Houston", why: "Houston outbound RPM +0.35 vs Dallas today", gain: "+USD 210 est." },
    { t: "102 empty Houston → stay, work Laredo lane", why: "LD-8846 pays 3.09 RPM, only 22mi deadhead", gain: "book now" },
    { t: "105 empty Chicago (FREEZE) → reposition to Nashville", why: "Escape freeze zone; TN→GA freight is hot this week", gain: "+0.22 RPM" },
  ];
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHead icon={MapIcon} title="Fleet map" sub="Live positions · amber = empty, emerald = loaded" />
          <div className="relative m-4 h-72 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
            <svg viewBox="0 0 100 90" className="absolute inset-0 h-full w-full">
              <path d="M5,15 Q10,5 25,6 L80,10 Q92,14 90,30 L88,55 Q85,70 78,80 L70,72 Q55,82 40,78 L30,70 Q10,60 5,38 Z"
                fill="#18181b" stroke="#3f3f46" strokeWidth="0.5" />
              {Object.entries(STATE_POS).map(([st, [x, y]]) => (
                <g key={st}>
                  <circle cx={x} cy={y} r="0.6" fill="#3f3f46" />
                  <text x={x + 1.5} y={y + 1} fontSize="2.6" fill="#52525b">{st}</text>
                </g>
              ))}
              {s.trucks.filter((t) => t.status === "loaded" && STATE_POS[t.dest]).map((t) => {
                const a = STATE_POS[t.state], b = STATE_POS[t.dest];
                return <line key={"ln" + t.unit} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#10b981" strokeWidth="0.5" strokeDasharray="1.5 1" />;
              })}
              {s.trucks.filter((t) => STATE_POS[t.state]).map((t) => {
                const [x, y] = STATE_POS[t.state];
                return (
                  <g key={t.unit}>
                    <circle cx={x} cy={y} r="2.2" fill={t.status === "empty" ? "#f59e0b" : "#10b981"} opacity="0.25" />
                    <circle cx={x} cy={y} r="1.2" fill={t.status === "empty" ? "#f59e0b" : "#10b981"} />
                    <text x={x - 1.8} y={y - 2.6} fontSize="2.8" fill="#e4e4e7" fontWeight="bold">{t.unit}</text>
                  </g>
                );
              })}
            </svg>
          </div>
        </Card>
        <Card>
          <CardHead icon={Zap} title="Reposition suggestions" />
          <div className="space-y-3 p-4">
            {suggestions.map((g, i) => (
              <div key={i} className="rounded-lg border border-zinc-800 p-3 text-sm">
                <div className="font-medium text-zinc-100">{g.t}</div>
                <div className="mt-1 text-xs text-zinc-500">{g.why}</div>
                <div className="mt-1"><Pill tone="green">{g.gain}</Pill></div>
              </div>
            ))}
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-300">
              Rule: delivery state = tomorrow's pickup state. Booking a load into GA auto-watches GA outbound for the next morning.
            </div>
          </div>
        </Card>
      </div>
      <Card>
        <CardHead icon={Truck} title="Fleet board" sub="Click a row to update status" />
        <table className="w-full">
          <thead><tr><Th>Unit</Th><Th>Driver</Th><Th>Equip</Th><Th>Status</Th><Th>Location</Th><Th>Empty date</Th><Th>Dest</Th><Th>Weather</Th></tr></thead>
          <tbody>
            {s.trucks.map((t) => {
              const w = WEATHER_META[t.weather] || WEATHER_META.clear;
              return (
                <tr key={t.unit} onClick={() => openEdit(t)} className="cursor-pointer border-t border-zinc-800 hover:bg-zinc-800/50">
                  <Td className="font-bold text-zinc-100">{t.unit}</Td>
                  <Td>{t.driver}</Td><Td>{t.equip}</Td>
                  <Td><Pill tone={t.status === "empty" ? "amber" : "green"}>{t.status}</Pill></Td>
                  <Td><MapPin className="mr-1 inline h-3 w-3 text-zinc-500" />{t.city}, {t.state}</Td>
                  <Td>{t.emptyDate}</Td><Td>{t.dest}</Td>
                  <Td><Pill tone={w.tone}><w.icon className="h-3 w-3" /> {t.weather}</Pill></Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit ? "Update truck " + edit.unit + " · " + edit.driver : ""}>
        {edit ? (
          <div className="space-y-3">
            <Field label="Status"><Sel value={form.status} onChange={(v) => setForm({ ...form, status: v })} options={["empty", "loaded"]} /></Field>
            <Field label="City"><input className={inp} value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
            <Field label="State"><Sel value={form.state} onChange={(v) => setForm({ ...form, state: v })} options={Object.keys(STATE_POS)} /></Field>
            <div className="flex justify-end gap-2">
              <Btn tone="ghost" onClick={() => setEdit(null)}>Cancel</Btn>
              <Btn onClick={save}><Check className="h-4 w-4" /> Save</Btn>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------- fraud & compliance */
function Fraud({ s, set }) {
  const [dot, setDot] = useState("");
  const [checks, setChecks] = useState(FRAUD_CHECKS.map(() => false));
  const allDone = checks.every(Boolean);
  const logIt = () => {
    if (!dot || !allDone) return;
    set((p) => ({
      ...p,
      verLog: [{ t: nowTime(), dot, checks: "6/6", result: "PASS — safe to book" }, ...p.verLog],
    }));
    setChecks(FRAUD_CHECKS.map(() => false)); setDot("");
  };
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="space-y-4">
        <Card>
          <CardHead icon={ShieldCheck} title="Pre-booking fraud checklist" sub="Every check logged to verification_log (crm.db) — legal protection" />
          <div className="space-y-3 p-4">
            <Field label="DOT number being verified"><input className={inp} value={dot} onChange={(e) => setDot(e.target.value)} placeholder="e.g. 4102338" /></Field>
            {FRAUD_CHECKS.map((c, i) => (
              <button key={i} onClick={() => setChecks((k) => k.map((v, j) => j === i ? !v : v))}
                className="flex w-full items-start gap-2 rounded-lg border border-zinc-800 p-2.5 text-left text-sm hover:border-zinc-600">
                <span className={cx("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                  checks[i] ? "border-emerald-500 bg-emerald-500 text-zinc-950" : "border-zinc-600")}>
                  {checks[i] ? <Check className="h-3 w-3" /> : null}
                </span>
                <span className={checks[i] ? "text-zinc-500 line-through" : "text-zinc-300"}>{c}</span>
              </button>
            ))}
            <Btn tone="green" className="w-full justify-center" disabled={!allDone || !dot} onClick={logIt}>
              <ShieldCheck className="h-4 w-4" /> Log verification ({checks.filter(Boolean).length}/6)
            </Btn>
          </div>
        </Card>
        <Card>
          <CardHead icon={FileText} title="verification_log" />
          <table className="w-full">
            <thead><tr><Th>Time</Th><Th>DOT</Th><Th>Checks</Th><Th>Result</Th></tr></thead>
            <tbody>
              <tr className="border-t border-zinc-800"><Td className="text-xs text-zinc-500">08:44</Td><Td className="font-mono text-xs">4087330</Td><Td>6/6</Td><Td><Pill tone="green">PASS</Pill></Td></tr>
              {s.verLog.map((v, i) => (
                <tr key={i} className="border-t border-zinc-800"><Td className="text-xs text-zinc-500">{v.t}</Td><Td className="font-mono text-xs">{v.dot}</Td><Td>{v.checks}</Td><Td><Pill tone="green">{v.result}</Pill></Td></tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <div className="space-y-4">
        <div className="rounded-xl border border-red-500/30 bg-red-500/5 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-red-400"><Ban className="h-4 w-4" /> Broker bond early warning</div>
          <div className="mt-1 text-sm text-zinc-300">Gulf Coast Freight Brokers — USD 75K bond <b>suspension pending</b>. FMCSA gives ~30 days notice. Move outstanding invoices to priority collection and stop new bookings until cleared.</div>
        </div>
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-400"><AlertTriangle className="h-4 w-4" /> Chameleon carrier flagged</div>
          <div className="mt-1 text-sm text-zinc-300">Ironhorse Trucking LLC (DOT 4110902): address / phone changed <b>3 times in 90 days</b>, authority OUT OF SERVICE, insurance lapsed 3 days ago, free-mail email domain. Do not double-broker or co-load.</div>
        </div>
        <Card>
          <CardHead icon={ShieldAlert} title="Compliance monitor" sub="From daily FMCSA snapshot diff" />
          <table className="w-full">
            <thead><tr><Th>Company</Th><Th>Authority</Th><Th>Insurance</Th><Th>Bond</Th></tr></thead>
            <tbody>
              {SEED_COMPLIANCE.map((c) => (
                <tr key={c.name} className="border-t border-zinc-800">
                  <Td className="text-xs">{c.name}<div className="font-mono text-zinc-600">{c.dot}</div></Td>
                  <Td><Pill tone={c.authority === "ACTIVE" ? "green" : "red"}>{c.authority}</Pill></Td>
                  <Td><span className={c.insDays < 0 ? "text-red-400" : c.insDays <= 7 ? "text-amber-400" : "text-zinc-300"}>
                    {c.insDays < 0 ? "lapsed " + Math.abs(c.insDays) + "d" : c.insDays + "d left"}</span></Td>
                  <Td className="text-xs">{c.bond.includes("SUSPENSION") ? <Pill tone="red">{c.bond}</Pill> : c.bond}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- detention & invoicing */
function Detention({ s, set }) {
  const [now, setNow] = useState(Date.now());
  const [tab, setTab] = useState("Current");
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const fmt = (ms) => {
    const sec = Math.floor(ms / 1000);
    return Math.floor(sec / 3600) + "h " + String(Math.floor((sec % 3600) / 60)).padStart(2, "0") + "m " + String(sec % 60).padStart(2, "0") + "s";
  };
  const billable = (ms) => Math.max(0, ms / 3600000 - 2);
  const stopBill = (d) => {
    const hrs = billable(now - d.start);
    const charge = Math.round(hrs * 50);
    set((p) => ({
      ...p,
      detention: p.detention.filter((x) => x.id !== d.id),
      invoices: [{ id: "INV-D" + String(p.detSeq).padStart(2, "0"), broker: d.broker, load: d.unit + " detention", amount: charge, age: 0, bucket: "Current", payAvg: 21, reminded: false }, ...p.invoices],
      detSeq: p.detSeq + 1,
      timeline: [{ t: nowTime(), msg: `Detention billed: ${d.broker}, ${hrs.toFixed(2)} billable hrs × USD 50 = USD ${charge}` }, ...p.timeline],
    }));
  };
  const remind = (inv) => set((p) => ({
    ...p, invoices: p.invoices.map((x) => x.id === inv.id ? { ...x, reminded: true } : x),
    timeline: [{ t: nowTime(), msg: `Payment reminder sent → ${inv.broker} (${inv.id}, ${inv.age}d old)` }, ...p.timeline],
  }));
  const buckets = ["Current", "31-60", "61+", "Paid"];
  const rows = s.invoices.filter((i) => i.bucket === tab);
  const sum = rows.reduce((a, b) => a + b.amount, 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        {s.detention.map((d) => {
          const elapsed = now - d.start, hrs = billable(elapsed);
          return (
            <Card key={d.id}>
              <CardHead icon={Timer} title={d.broker} sub={"Truck " + d.unit + " · " + d.site}
                right={<Pill tone={hrs > 0 ? "red" : "amber"}>{hrs > 0 ? "BILLABLE" : "free hours"}</Pill>} />
              <div className="p-4">
                <div className="text-3xl font-bold tabular-nums text-zinc-100">{fmt(elapsed)}</div>
                <div className="mt-1 text-xs text-zinc-500">2 free hours, then USD 50/hr · billable {hrs.toFixed(2)}h</div>
                <div className="mt-3 flex items-center justify-between">
                  <div className="text-lg font-bold text-emerald-400">{usd(Math.round(hrs * 50))}</div>
                  <Btn tone="green" onClick={() => stopBill(d)}><DollarSign className="h-4 w-4" /> Stop & Bill</Btn>
                </div>
              </div>
            </Card>
          );
        })}
        {s.detention.length === 0 ? (
          <Card className="p-6 text-center text-sm text-zinc-500 lg:col-span-2">No active detention timers. Start one from the truck board when a driver checks in.</Card>
        ) : null}
      </div>
      <Card>
        <CardHead icon={DollarSign} title="Invoices & aging" sub="Broker payment speed learned from history" />
        <div className="flex gap-1 border-b border-zinc-800 px-4 pt-3">
          {buckets.map((b) => (
            <button key={b} onClick={() => setTab(b)}
              className={cx("rounded-t-lg px-3 py-2 text-sm font-medium", tab === b ? "bg-zinc-800 text-amber-400" : "text-zinc-500 hover:text-zinc-300")}>
              {b} <span className="text-xs">({s.invoices.filter((i) => i.bucket === b).length})</span>
            </button>
          ))}
          <div className="ml-auto py-2 text-sm font-semibold text-zinc-200">{usd(sum)}</div>
        </div>
        <table className="w-full">
          <thead><tr><Th>Invoice</Th><Th>Broker</Th><Th>Load</Th><Th>Amount</Th><Th>Age</Th><Th>Pays avg</Th><Th></Th></tr></thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.id} className="border-t border-zinc-800">
                <Td className="font-mono text-xs">{i.id}</Td>
                <Td className="text-xs">{i.broker}</Td><Td className="text-xs">{i.load}</Td>
                <Td className="font-semibold">{usd(i.amount)}</Td>
                <Td>{i.bucket === "Paid" ? "—" : i.age + "d"}</Td>
                <Td><Pill tone={i.payAvg <= 30 ? "green" : i.payAvg <= 50 ? "amber" : "red"}>{i.payAvg}d avg {i.payAvg > 50 ? "· slow" : ""}</Pill></Td>
                <Td>{i.bucket === "Paid" ? <Pill tone="green">paid ✓</Pill>
                  : i.reminded ? <Pill tone="zinc">reminded ✓</Pill>
                  : <Btn small tone="ghost" onClick={() => remind(i)}><Mail className="h-3 w-3" /> Remind</Btn>}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------- hot sheet */
function HotSheet({ s, set }) {
  const empties = s.trucks.filter((t) => t.status === "empty");
  const [picked, setPicked] = useState(() => empties.map((t) => t.unit));
  const [region, setRegion] = useState("all");
  const [blasted, setBlasted] = useState(null);
  const recipients = HOT_BROKERS.filter((b) => region === "all" || b.region === region);
  const chosen = s.trucks.filter((t) => picked.includes(t.unit) && t.status === "empty");
  const message = chosen.length === 0 ? "Select at least one empty truck."
    : `AVAILABLE — ${chosen.map((t) => `${t.equip} ${t.unit} empty ${t.city} ${t.state} ${t.emptyDate}`).join(" · ")}\n\nClean inspections, USD 1M liability / USD 100K cargo. Can pick up today or tomorrow. Reply with lanes and rates.\n\nDispatch Desk · MC 1391220 · dispatch@dispatchdesk.co`;
  const blast = () => {
    if (chosen.length === 0 || recipients.length === 0) return;
    setBlasted({ time: nowTime(), count: recipients.length, names: recipients.map((r) => r.name) });
    set((p) => ({ ...p, sentToday: p.sentToday + recipients.length, timeline: [{ t: nowTime(), msg: `Hot sheet blasted to ${recipients.length} brokers (${chosen.length} trucks)` }, ...p.timeline] }));
  };
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="space-y-4">
        <Card>
          <CardHead icon={Truck} title="1 · Select empty trucks" />
          <div className="space-y-2 p-4">
            {empties.map((t) => (
              <button key={t.unit} onClick={() => setPicked((p) => p.includes(t.unit) ? p.filter((x) => x !== t.unit) : [...p, t.unit])}
                className="flex w-full items-center gap-3 rounded-lg border border-zinc-800 p-3 text-left hover:border-zinc-600">
                <span className={cx("flex h-4 w-4 items-center justify-center rounded border", picked.includes(t.unit) ? "border-amber-500 bg-amber-500 text-zinc-950" : "border-zinc-600")}>
                  {picked.includes(t.unit) ? <Check className="h-3 w-3" /> : null}
                </span>
                <span className="text-sm text-zinc-200">{t.equip} <b>{t.unit}</b> — {t.driver}, empty {t.city} {t.state} {t.emptyDate}</span>
                {t.weather !== "clear" ? <Pill tone="sky">{t.weather}</Pill> : null}
              </button>
            ))}
            {empties.length === 0 ? <div className="text-sm text-zinc-500">No empty trucks right now — fleet fully loaded. 🎉</div> : null}
          </div>
        </Card>
        <Card>
          <CardHead icon={Building2} title="2 · Broker recipients" sub="Filtered by lane preference"
            right={<Sel value={region} onChange={setRegion} options={["all", "TX", "Southeast", "Midwest", "West"]} className="w-32" />} />
          <div className="flex flex-wrap gap-2 p-4">
            {recipients.map((b) => <Pill key={b.id} tone="amber" className="py-1">{b.name} <span className="text-zinc-500">· {b.lanes}</span></Pill>)}
          </div>
        </Card>
      </div>
      <div className="space-y-4">
        <Card>
          <CardHead icon={Send} title="3 · Message preview" />
          <div className="p-4">
            <pre className="whitespace-pre-wrap rounded-lg bg-zinc-950 p-3 font-mono text-xs text-zinc-300">{message}</pre>
            <Btn className="mt-3 w-full justify-center" onClick={blast} disabled={chosen.length === 0}>
              <Send className="h-4 w-4" /> Blast to {recipients.length} brokers
            </Btn>
            <div className="mt-2 text-xs text-zinc-500">Counts against Gmail quota ({s.sentToday}/500). Sent as individual emails, not one BCC blast.</div>
          </div>
        </Card>
        {blasted ? (
          <Card>
            <CardHead icon={CheckCircle2} title={"Blast sent " + blasted.time} sub={blasted.count + " delivered"} />
            <div className="max-h-56 space-y-1 overflow-y-auto p-4 text-xs">
              {blasted.names.map((n) => (
                <div key={n} className="flex items-center justify-between text-zinc-300">
                  <span>{n}</span><Pill tone="green">delivered ✓</Pill>
                </div>
              ))}
            </div>
          </Card>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- call assist */
function CallAssist({ s, set }) {
  const [q, setQ] = useState("");
  const [copied, setCopied] = useState(null);
  const groups = PHRASES.map((g) => ({ ...g, items: g.items.filter((t) => t.toLowerCase().includes(q.toLowerCase())) })).filter((g) => g.items.length);
  const copy = (text, id) => {
    try { navigator.clipboard.writeText(text); } catch (e) { /* clipboard unavailable in sandbox */ }
    setCopied(id); setTimeout(() => setCopied(null), 1500);
  };
  const applyNote = (v) => {
    set((p) => ({
      ...p,
      trucks: p.trucks.map((t) => t.unit === v.parsed.unit ? { ...t, status: "empty", city: v.parsed.city, state: v.parsed.state, emptyDate: v.parsed.date } : t),
      voiceApplied: [...p.voiceApplied, v.id],
    }));
  };
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="space-y-4 xl:col-span-2">
        <Card className="p-3">
          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
            <input className={cx(inp, "pl-9")} placeholder="Search phrases… (rate, detention, intro…)" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </Card>
        {groups.map((g) => (
          <Card key={g.group}>
            <CardHead icon={PhoneCall} title={g.group} sub="Simple English — read it word for word on the call" />
            <div className="space-y-2 p-4">
              {g.items.map((t, i) => {
                const id = g.group + i;
                return (
                  <div key={i} className="flex items-start gap-2 rounded-lg border border-zinc-800 p-3">
                    <div className="flex-1 text-sm text-zinc-300">"{t}"</div>
                    <Btn small tone={copied === id ? "green" : "ghost"} onClick={() => copy(t, id)}>
                      {copied === id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {copied === id ? "Copied" : "Copy"}
                    </Btn>
                  </div>
                );
              })}
            </div>
          </Card>
        ))}
      </div>
      <div className="space-y-4">
        <Card>
          <CardHead icon={Mic} title="Driver voice notes" sub="Transcribed → parsed → one-click truck update" />
          <div className="space-y-3 p-4">
            {VOICE_NOTES.map((v) => (
              <div key={v.id} className="rounded-lg border border-zinc-800 p-3">
                <div className="flex items-center justify-between text-xs text-zinc-500">
                  <span>{v.driver}</span><span>{v.when}</span>
                </div>
                <div className="mt-1 text-sm italic text-zinc-300">"{v.transcript}"</div>
                <div className="mt-2 flex items-center justify-between">
                  <Pill tone="sky">{v.parsed.city} {v.parsed.state} · {v.parsed.date}</Pill>
                  {s.voiceApplied.includes(v.id)
                    ? <Pill tone="green">truck {v.parsed.unit} updated ✓</Pill>
                    : <Btn small onClick={() => applyNote(v)}>Apply update</Btn>}
                </div>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <CardHead icon={Mail} title="Driver message templates" />
          <div className="space-y-3 p-4">
            {DRIVER_TEMPLATES.map((d, i) => (
              <div key={i} className="rounded-lg border border-zinc-800 p-3">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium text-zinc-100">{d.title}</div>
                  <Btn small tone={copied === "dt" + i ? "green" : "ghost"} onClick={() => copy(d.text, "dt" + i)}>
                    {copied === "dt" + i ? "Copied ✓" : "Copy"}
                  </Btn>
                </div>
                <div className="mt-1 text-xs text-zinc-400">{d.text}</div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- notifications */
function Notifications({ s, set }) {
  const [hooks, setHooks] = useState({ brokers: "https://discord.com/api/webhooks/1305…/xK9…", carriers: "https://discord.com/api/webhooks/1305…/pQ2…", errors: "https://discord.com/api/webhooks/1305…/zR7…" });
  const [log, setLog] = useState([{ t: "03:05", msg: "Daily leads posted: 142 new brokers, 271 new carriers + new_leads.csv", tone: "green" }]);
  const test = () => setLog((l) => [{ t: nowTime(), msg: "Test alert delivered to #new-brokers ✓ (simulated — wire webhook in backend)", tone: "sky" }, ...l]);
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="space-y-4">
        <Card>
          <CardHead icon={Bell} title="Delivery channel" />
          <div className="space-y-3 p-4">
            <div className="flex gap-2">
              {["Discord", "Slack"].map((c) => (
                <button key={c} onClick={() => set((p) => ({ ...p, channel: c }))}
                  className={cx("flex-1 rounded-lg border px-3 py-2 text-sm font-medium",
                    s.channel === c ? "border-amber-500 bg-amber-500/10 text-amber-400" : "border-zinc-700 text-zinc-400 hover:border-zinc-500")}>
                  {c}{c === "Discord" ? " · recommended" : ""}
                </button>
              ))}
            </div>
            <Field label="#new-brokers webhook URL"><input className={cx(inp, "font-mono text-xs")} value={hooks.brokers} onChange={(e) => setHooks({ ...hooks, brokers: e.target.value })} /></Field>
            <Field label="#new-carriers webhook URL"><input className={cx(inp, "font-mono text-xs")} value={hooks.carriers} onChange={(e) => setHooks({ ...hooks, carriers: e.target.value })} /></Field>
            <Field label="#errors webhook URL"><input className={cx(inp, "font-mono text-xs")} value={hooks.errors} onChange={(e) => setHooks({ ...hooks, errors: e.target.value })} /></Field>
            <div className="flex items-center justify-between text-sm"><span className="text-zinc-300">Attach new_leads.csv</span><Toggle on={s.csvAttach} onChange={(v) => set((p) => ({ ...p, csvAttach: v }))} /></div>
            <div className="flex items-center justify-between text-sm"><span className="text-zinc-300">3 AM digest</span><Toggle on={s.scheduleOn} onChange={(v) => set((p) => ({ ...p, scheduleOn: v }))} /></div>
            <div className="flex items-center justify-between text-sm"><span className="text-zinc-300">Failure alerts to #errors</span><Toggle on={s.failAlerts} onChange={(v) => set((p) => ({ ...p, failAlerts: v }))} /></div>
            <Btn onClick={test} className="w-full justify-center"><Zap className="h-4 w-4" /> Send test alert</Btn>
          </div>
        </Card>
      </div>
      <div className="space-y-4">
        <Card>
          <CardHead icon={Hash_} title="Discord preview" sub="Exactly what your phone sees at 3 AM" />
          <div className="p-4">
            <div className="rounded-lg bg-zinc-950 p-4">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-amber-500 text-xs font-bold text-zinc-950">DD</div>
                <div><div className="text-sm font-semibold text-zinc-100">Dispatch Desk <span className="rounded bg-zinc-700 px-1 text-xs text-zinc-300">APP</span></div>
                <div className="text-xs text-zinc-600">Today at 3:05 AM · #new-brokers</div></div>
              </div>
              <div className="mt-3 text-sm text-zinc-300"><b>FMCSA daily leads</b> — 142 new brokers, 271 new carriers</div>
              <div className="mt-1 text-sm text-zinc-400">14 brokers scored 80+ (new authority &lt; 60 days). Top: Mile High Dispatch Co (CO, 97), Bayou Freight Partners (LA, 96).</div>
              {s.csvAttach ? (
                <div className="mt-3 flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 p-2">
                  <FileText className="h-5 w-5 text-emerald-400" />
                  <div><div className="text-sm text-sky-400">new_leads.csv</div><div className="text-xs text-zinc-600">413 rows · 38 KB</div></div>
                </div>
              ) : null}
            </div>
          </div>
        </Card>
        <Card>
          <CardHead icon={FileText} title="Alert log" />
          <div className="max-h-64 space-y-1 overflow-y-auto p-4 font-mono text-xs">
            {log.map((l, i) => (
              <div key={i} className={l.tone === "green" ? "text-emerald-400" : "text-sky-400"}>
                <span className="text-zinc-600">{l.t}</span> {l.msg}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
const Hash_ = (props) => <Bell {...props} />;

/* ---------------------------------------------------------- settings */
function SettingsView({ s, set }) {
  const [saved, setSaved] = useState(false);
  const [cfg, setCfg] = useState({
    smtp: "smtp.gmail.com:465", imap: "imap.gmail.com:993", user: "dispatch@dispatchdesk.co", pass: "app-password-xxxx",
    cpm: s.cpm, maxNew: "40", fDay: "3", cDay: "7", ollama: "http://localhost:11434", dataDir: "C:\\dispatch-desk\\data",
  });
  const save = () => { set((p) => ({ ...p, cpm: cfg.cpm })); setSaved(true); setTimeout(() => setSaved(false), 2000); };
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-300">
        <AlertTriangle className="mr-1 inline h-4 w-4" /> <b>Sample-data mode.</b> This web app runs on a consistent demo dataset. Production step: FastAPI + SQLite backend calling your existing scripts (followup_scheduler.py, scraper, profile_manager.py), then wrap in Tauri for the desktop .exe.
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHead icon={Mail} title="Gmail (SMTP / IMAP)" sub="500 emails/day limit · use an app password" />
          <div className="grid gap-3 p-4">
            <Field label="SMTP"><input className={inp} value={cfg.smtp} onChange={(e) => setCfg({ ...cfg, smtp: e.target.value })} /></Field>
            <Field label="IMAP"><input className={inp} value={cfg.imap} onChange={(e) => setCfg({ ...cfg, imap: e.target.value })} /></Field>
            <Field label="Account"><input className={inp} value={cfg.user} onChange={(e) => setCfg({ ...cfg, user: e.target.value })} /></Field>
            <Field label="App password"><input type="password" className={inp} value={cfg.pass} onChange={(e) => setCfg({ ...cfg, pass: e.target.value })} /></Field>
          </div>
        </Card>
        <Card>
          <CardHead icon={SettingsIcon} title="Dispatch parameters" />
          <div className="grid grid-cols-2 gap-3 p-4">
            <Field label="Cost per mile (USD)"><input className={inp} value={cfg.cpm} onChange={(e) => setCfg({ ...cfg, cpm: e.target.value })} /></Field>
            <Field label="MAX_NEW_PER_DAY"><input className={inp} value={cfg.maxNew} onChange={(e) => setCfg({ ...cfg, maxNew: e.target.value })} /></Field>
            <Field label="FOLLOWUP_DAY"><input className={inp} value={cfg.fDay} onChange={(e) => setCfg({ ...cfg, fDay: e.target.value })} /></Field>
            <Field label="COLD_DAY"><input className={inp} value={cfg.cDay} onChange={(e) => setCfg({ ...cfg, cDay: e.target.value })} /></Field>
            <Field label="Ollama endpoint"><input className={inp} value={cfg.ollama} onChange={(e) => setCfg({ ...cfg, ollama: e.target.value })} /></Field>
            <Field label="Data folder"><input className={inp} value={cfg.dataDir} onChange={(e) => setCfg({ ...cfg, dataDir: e.target.value })} /></Field>
          </div>
        </Card>
      </div>
      <div className="flex items-center gap-3">
        <Btn onClick={save}><Check className="h-4 w-4" /> Save settings</Btn>
        {saved ? <span className="text-sm text-emerald-400">Saved ✓ (cost per mile now {cfg.cpm} across Loads & calculator)</span> : null}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- enterprise: analytics */
const REVENUE_12W = [
  { w: "W38", revenue: 12400, margin: 3100, loads: 9 }, { w: "W39", revenue: 13900, margin: 3600, loads: 10 },
  { w: "W40", revenue: 13100, margin: 3200, loads: 10 }, { w: "W41", revenue: 15200, margin: 4100, loads: 11 },
  { w: "W42", revenue: 14600, margin: 3800, loads: 11 }, { w: "W43", revenue: 16100, margin: 4400, loads: 12 },
  { w: "W44", revenue: 15800, margin: 4200, loads: 12 }, { w: "W45", revenue: 17300, margin: 4900, loads: 12 },
  { w: "W46", revenue: 16900, margin: 4700, loads: 13 }, { w: "W47", revenue: 18100, margin: 5300, loads: 13 },
  { w: "W48", revenue: 17600, margin: 5100, loads: 12 }, { w: "W49", revenue: 18450, margin: 5600, loads: 12 },
];
const LANE_PNL = [
  { lane: "TX → GA", loads: 14, avgRpm: 2.51, dhPct: 6, profit: 6120, trend: "+0.08" },
  { lane: "TX → FL", loads: 9, avgRpm: 2.62, dhPct: 8, profit: 4890, trend: "+0.11" },
  { lane: "IL → TN", loads: 11, avgRpm: 2.73, dhPct: 14, profit: 3410, trend: "-0.04" },
  { lane: "GA → FL", loads: 12, avgRpm: 2.72, dhPct: 4, profit: 3980, trend: "+0.02" },
  { lane: "CO → TX", loads: 7, avgRpm: 3.04, dhPct: 3, profit: 3260, trend: "+0.15" },
  { lane: "AZ → CA", loads: 8, avgRpm: 2.74, dhPct: 9, profit: 2140, trend: "-0.09" },
];
const BROKER_SCORECARD = [
  { name: "Lone Star Freight Solutions", loads: 21, revenue: 41200, payAvg: 21, disputes: 0, detentionPaid: "100%", grade: "A" },
  { name: "Mile High Dispatch Co", loads: 9, revenue: 15800, payAvg: 22, disputes: 0, detentionPaid: "100%", grade: "A" },
  { name: "Peachtree Logistics Group", loads: 14, revenue: 22400, payAvg: 24, disputes: 1, detentionPaid: "80%", grade: "A-" },
  { name: "Cascade Load Masters", loads: 8, revenue: 14100, payAvg: 19, disputes: 0, detentionPaid: "100%", grade: "A" },
  { name: "Music City Logistics", loads: 11, revenue: 16900, payAvg: 38, disputes: 1, detentionPaid: "60%", grade: "B" },
  { name: "Gulf Coast Freight Brokers", loads: 10, revenue: 18700, payAvg: 45, disputes: 2, detentionPaid: "40%", grade: "C" },
  { name: "Blue Ridge Brokerage LLC", loads: 6, revenue: 9400, payAvg: 65, disputes: 2, detentionPaid: "25%", grade: "D" },
];
function Analytics({ s }) {
  const [report, setReport] = useState(false);
  const gradeTone = { A: "green", "A-": "green", B: "amber", C: "amber", D: "red" };
  const emptyMi = 486, loadedMi = 5230;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { l: "Revenue / week (avg 12w)", v: usd(15788), d: "+18.4% vs prior 12w", up: true },
          { l: "Operating margin", v: "30.4%", d: "+2.1 pts", up: true },
          { l: "Deadhead ratio", v: (emptyMi / (emptyMi + loadedMi) * 100).toFixed(1) + "%", d: "target < 10%", up: false },
          { l: "Revenue / truck / week", v: usd(3075), d: "6 trucks active", up: true },
        ].map((k) => (
          <Card key={k.l} className="p-4">
            <div className="text-xs text-zinc-500">{k.l}</div>
            <div className="mt-1 text-xl font-bold text-zinc-100">{k.v}</div>
            <div className={cx("mt-0.5 flex items-center gap-1 text-xs", k.up ? "text-emerald-400" : "text-amber-400")}>
              <TrendingUp className="h-3 w-3" />{k.d}
            </div>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHead icon={TrendingUp} title="Revenue & margin — 12 weeks" sub="Weekly booked revenue vs operating margin, USD" />
          <div className="h-64 p-3">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={REVENUE_12W}>
                <CartesianGrid stroke="#27272a" vertical={false} />
                <XAxis dataKey="w" stroke="#71717a" fontSize={11} />
                <YAxis stroke="#71717a" fontSize={11} />
                <Tooltip contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, color: "#e4e4e7" }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="revenue" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                <Bar dataKey="margin" fill="#10b981" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card>
          <CardHead icon={GitBranch} title="Lane profitability" sub="Learned from booked loads — drives tomorrow's pitching order" />
          <table className="w-full">
            <thead><tr><Th>Lane</Th><Th>Loads</Th><Th>Avg RPM</Th><Th>DH %</Th><Th>Profit</Th><Th>Trend</Th></tr></thead>
            <tbody>
              {LANE_PNL.map((l) => (
                <tr key={l.lane} className="border-t border-zinc-800">
                  <Td className="font-medium text-zinc-100">{l.lane}</Td>
                  <Td>{l.loads}</Td><Td>{l.avgRpm.toFixed(2)}</Td><Td>{l.dhPct}%</Td>
                  <Td className="text-emerald-400">{usd(l.profit)}</Td>
                  <Td><span className={l.trend.startsWith("+") ? "text-emerald-400" : "text-red-400"}>{l.trend}</span></Td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <Card>
        <CardHead icon={Shield} title="Broker scorecard" sub="Payment speed + disputes + detention behavior → booking priority" />
        <table className="w-full">
          <thead><tr><Th>Broker</Th><Th>Loads</Th><Th>Revenue</Th><Th>Pays avg</Th><Th>Disputes</Th><Th>Detention paid</Th><Th>Grade</Th></tr></thead>
          <tbody>
            {BROKER_SCORECARD.map((b) => (
              <tr key={b.name} className="border-t border-zinc-800">
                <Td className="text-xs font-medium text-zinc-100">{b.name}</Td>
                <Td>{b.loads}</Td><Td>{usd(b.revenue)}</Td>
                <Td><span className={b.payAvg <= 30 ? "text-emerald-400" : b.payAvg <= 50 ? "text-amber-400" : "text-red-400"}>{b.payAvg}d</span></Td>
                <Td>{b.disputes}</Td><Td>{b.detentionPaid}</Td>
                <Td><Pill tone={gradeTone[b.grade]}>{b.grade}</Pill></Td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="border-t border-zinc-800 p-3 text-xs text-zinc-500">Grade D brokers require prepayment or factoring before booking. Grades recompute nightly from invoice history.</div>
      </Card>
      <Card>
        <CardHead icon={FileText} title="Weekly performance report" sub="Auto-generated every Monday 06:00 → Discord + email"
          right={<Btn small onClick={() => setReport(!report)}><Download className="h-3 w-3" /> {report ? "Hide" : "Generate"} report</Btn>} />
        {report ? (
          <div className="p-4">
            <pre className="whitespace-pre-wrap rounded-lg bg-zinc-950 p-4 font-mono text-xs text-zinc-300">{`DISPATCH DESK — WEEKLY REPORT · W49 (Dec 01–07, 2026)
Revenue USD 18,450 · 12 loads · margin USD 5,600 (30.4%)
Avg RPM 2.42 · deadhead 8.5% · detention billed USD 375 (collected USD 300)
Best lane: CO→TX (3.04 RPM) · worst: AZ→CA (2.74, trend -0.09)
Outreach: 47 sent · 2 replies · 1 qual sent · 0 booked from cold outreach (yet)
AR aging: Current USD 4,825 · 31-60 USD 5,650 · 61+ USD 4,650 ⚠ chase Blue Ridge
Risk: Gulf Coast bond suspension pending · Ironhorse OOS · Prairie Wind insurance 5d
Next week: pitch GA/FL outbound ahead of trucks 101/103 · renew Prairie Wind cert`}</pre>
          </div>
        ) : <div className="p-4 text-sm text-zinc-500">Click Generate to preview this week's report — the same text posts to Discord automatically in production.</div>}
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------- enterprise: integrations */
function Integrations({ s }) {
  const [items, setItems] = useState([
    { id: "fmcsa", name: "FMCSA SAFER / Census", cat: "Data", status: "connected", detail: "Daily snapshots · 2.9M rows · last sync 03:00", icon: Globe },
    { id: "gmail", name: "Gmail SMTP / IMAP", cat: "Email", status: "connected", detail: "47/500 today · app password · replies via IMAP", icon: Mail },
    { id: "ollama", name: "Ollama (local LLM)", cat: "AI", status: "connected", detail: "localhost:11434 · extraction temp 0.2 · JSON mode", icon: Server },
    { id: "discord", name: "Discord webhooks", cat: "Alerts", status: "connected", detail: "#new-brokers · #new-carriers · #errors", icon: Bell },
    { id: "dat", name: "DAT One API", cat: "Load board", status: "pending", detail: "REST access requested — activation takes days", icon: Package },
    { id: "tql", name: "TQL Carrier Dashboard", cat: "Load board", status: "manual", detail: "No public carrier API — saved searches + rep call", icon: Truck },
    { id: "qbo", name: "QuickBooks Online", cat: "Accounting", status: "disconnected", detail: "Sync invoices & payments → real pay-speed scores", icon: DollarSign },
    { id: "whisper", name: "Whisper (voice notes)", cat: "AI", status: "pending", detail: "Driver voice → text → truck update pipeline", icon: Mic },
    { id: "factoring", name: "Factoring portal", cat: "Finance", status: "disconnected", detail: "Submit PODs + invoices for same-day cash", icon: KeyRound },
  ]);
  const [testing, setTesting] = useState(null);
  const [results, setResults] = useState({});
  const test = (it) => {
    setTesting(it.id);
    setTimeout(() => {
      setTesting(null);
      setResults((r) => ({ ...r, [it.id]: it.status === "connected" ? "ok" : "unavailable" }));
    }, 900);
  };
  const stMeta = {
    connected: { tone: "green", label: "connected" }, pending: { tone: "amber", label: "pending approval" },
    manual: { tone: "sky", label: "manual workflow" }, disconnected: { tone: "zinc", label: "not connected" },
  };
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 text-sm text-sky-300">
        <Plug className="mr-1 inline h-4 w-4" /> Integration hub — every external system the platform talks to, with health checks. Connection tests are simulated in this web preview; production runs them through the FastAPI backend.
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {items.map((it) => {
          const m = stMeta[it.status];
          return (
            <Card key={it.id} className="p-4">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-800"><it.icon className="h-4 w-4 text-amber-400" /></div>
                  <div>
                    <div className="text-sm font-semibold text-zinc-100">{it.name}</div>
                    <div className="text-xs text-zinc-500">{it.cat}</div>
                  </div>
                </div>
                <Pill tone={m.tone}>{m.label}</Pill>
              </div>
              <div className="mt-2 text-xs text-zinc-400">{it.detail}</div>
              <div className="mt-3 flex items-center gap-2">
                <Btn small tone="ghost" onClick={() => test(it)} disabled={testing === it.id}>
                  {testing === it.id ? <RefreshCw className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />} Test
                </Btn>
                {results[it.id] === "ok" ? <span className="text-xs text-emerald-400">✓ healthy · 142ms</span> : null}
                {results[it.id] === "unavailable" ? <span className="text-xs text-amber-400">not wired yet — backend phase</span> : null}
                {it.status === "disconnected" ? <Btn small onClick={() => setItems((arr) => arr.map((x) => x.id === it.id ? { ...x, status: "pending" } : x))}>Request access</Btn> : null}
              </div>
            </Card>
          );
        })}
      </div>
      <Card>
        <CardHead icon={GitBranch} title="Data flow" sub="How a lead becomes money without manual typing" />
        <div className="flex flex-wrap items-center gap-2 p-4 text-xs">
          {["FMCSA snapshot 03:00", "diff + score", "Ollama email draft", "Gmail send (≤40/day)", "IMAP reply detect", "6-Q qualify / extract", "broker match by lane", "book → truck dest_state", "invoice → aging → score"].map((step, i, arr) => (
            <React.Fragment key={step}>
              <span className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-zinc-300">{step}</span>
              {i < arr.length - 1 ? <ArrowRight className="h-3 w-3 text-amber-500" /> : null}
            </React.Fragment>
          ))}
        </div>
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------- enterprise: team & access */
const ROLE_MATRIX = [
  { perm: "View dashboard & trucks", owner: true, dispatcher: true, accounting: false, driver: false },
  { perm: "Book loads / update trucks", owner: true, dispatcher: true, accounting: false, driver: false },
  { perm: "Send outreach / hot sheets", owner: true, dispatcher: true, accounting: false, driver: false },
  { perm: "Fraud verification log", owner: true, dispatcher: true, accounting: false, driver: false },
  { perm: "Invoices & payment aging", owner: true, dispatcher: false, accounting: true, driver: false },
  { perm: "Broker scorecards & reports", owner: true, dispatcher: true, accounting: true, driver: false },
  { perm: "Settings / integrations / API keys", owner: true, dispatcher: false, accounting: false, driver: false },
  { perm: "Own truck status via voice note", owner: true, dispatcher: true, accounting: false, driver: true },
];
const TEAM_SEED = [
  { name: "You (Owner)", email: "dispatch@dispatchdesk.co", role: "Owner", mfa: true, last: "now", status: "active" },
  { name: "Sam Ortiz", email: "sam@dispatchdesk.co", role: "Dispatcher", mfa: true, last: "2h ago", status: "active" },
  { name: "Lena Fox", email: "lena@books-example.com", role: "Accounting", mfa: false, last: "1d ago", status: "active" },
];
function Team({ s }) {
  const [team, setTeam] = useState(TEAM_SEED);
  const [invite, setInvite] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", role: "Dispatcher" });
  const sendInvite = () => {
    if (!form.name || !form.email) return;
    setTeam((t) => [...t, { ...form, mfa: false, last: "—", status: "invited" }]);
    setInvite(false); setForm({ name: "", email: "", role: "Dispatcher" });
  };
  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHead icon={Users} title="Team members" sub="Multi-seat ready — roles enforced by the backend in production"
            right={<Btn small onClick={() => setInvite(true)}><Plus className="h-3 w-3" /> Invite</Btn>} />
          <table className="w-full">
            <thead><tr><Th>Name</Th><Th>Role</Th><Th>MFA</Th><Th>Last active</Th><Th>Status</Th></tr></thead>
            <tbody>
              {team.map((t) => (
                <tr key={t.email} className="border-t border-zinc-800">
                  <Td className="font-medium text-zinc-100">{t.name}<div className="text-xs text-zinc-500">{t.email}</div></Td>
                  <Td><Pill tone={t.role === "Owner" ? "amber" : t.role === "Accounting" ? "sky" : "violet"}>{t.role}</Pill></Td>
                  <Td>{t.mfa ? <Pill tone="green"><Lock className="h-3 w-3" /> on</Pill> : <Pill tone="red">off</Pill>}</Td>
                  <Td className="text-xs">{t.last}</Td>
                  <Td><Pill tone={t.status === "active" ? "green" : "amber"}>{t.status}</Pill></Td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="border-t border-zinc-800 p-3 text-xs text-zinc-500">Lena has MFA off — accounting sees invoices and payment data. Enforce MFA before granting AR access.</div>
        </Card>
        <Card>
          <CardHead icon={KeyRound} title="Role permissions matrix" />
          <table className="w-full">
            <thead><tr><Th>Permission</Th><Th>Owner</Th><Th>Dispatch</Th><Th>Accounting</Th><Th>Driver</Th></tr></thead>
            <tbody>
              {ROLE_MATRIX.map((r) => (
                <tr key={r.perm} className="border-t border-zinc-800">
                  <Td className="text-xs">{r.perm}</Td>
                  {[r.owner, r.dispatcher, r.accounting, r.driver].map((v, i) => (
                    <Td key={i}>{v ? <Check className="h-4 w-4 text-emerald-400" /> : <X className="h-4 w-4 text-zinc-700" />}</Td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <Modal open={invite} onClose={() => setInvite(false)} title="Invite team member">
        <div className="space-y-3">
          <Field label="Name"><input className={inp} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Email"><input className={inp} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Role"><Sel value={form.role} onChange={(v) => setForm({ ...form, role: v })} options={["Dispatcher", "Accounting", "Driver"]} /></Field>
          <div className="flex justify-end gap-2">
            <Btn tone="ghost" onClick={() => setInvite(false)}>Cancel</Btn>
            <Btn onClick={sendInvite} disabled={!form.name || !form.email}><Send className="h-4 w-4" /> Send invite</Btn>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------- enterprise: audit & security */
const AUDIT_SEED = [
  { t: "03:00", user: "system", action: "SCRAPE_RUN", obj: "FMCSA census diff · 413 new rows", ip: "local" },
  { t: "03:05", user: "system", action: "DISCORD_POST", obj: "#new-brokers · new_leads.csv attached", ip: "local" },
  { t: "08:10", user: "you", action: "EMAIL_BATCH", obj: "8 outreach emails · quota 47/500", ip: "192.168.1.10" },
  { t: "08:44", user: "you", action: "FRAUD_VERIFY", obj: "DOT 4087330 · 6/6 checks · PASS", ip: "192.168.1.10" },
  { t: "11:32", user: "system", action: "REPLY_DETECTED", obj: "2 replies · intents: interested ×2", ip: "imap" },
  { t: "14:05", user: "you", action: "LOAD_BOOKED", obj: "LD-8845 → truck 106 · dest TX", ip: "192.168.1.10" },
  { t: "14:06", user: "system", action: "TRUCK_UPDATED", obj: "106 loaded · dest_state TX (tomorrow's pickup)", ip: "auto" },
];
function Audit({ s }) {
  const [filter, setFilter] = useState("all");
  const events = [
    ...s.timeline.map((l) => ({ t: l.t, user: "you", action: "SESSION_EVENT", obj: l.msg, ip: "this session" })).reverse(),
    ...AUDIT_SEED.slice().reverse(),
  ].filter((e) => filter === "all" || e.user === filter);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-4">
        {[
          { l: "Security posture", v: "3 / 4", d: "MFA gap: Lena (Accounting)", tone: "text-amber-400", icon: Shield },
          { l: "Verifications logged", v: String(1 + s.verLog.length), d: "verification_log · legal record", tone: "text-emerald-400", icon: ShieldCheck },
          { l: "Data residency", v: "Local", d: "SQLite + Ollama on your machine", tone: "text-sky-400", icon: Server },
          { l: "Backups", v: "Nightly", d: "crm.db → encrypted copy 02:30", tone: "text-emerald-400", icon: Database_ },
        ].map((k) => (
          <Card key={k.l} className="p-4">
            <div className="flex items-center justify-between"><span className="text-xs text-zinc-500">{k.l}</span><k.icon className={cx("h-4 w-4", k.tone)} /></div>
            <div className="mt-1 text-xl font-bold text-zinc-100">{k.v}</div>
            <div className="mt-0.5 text-xs text-zinc-500">{k.d}</div>
          </Card>
        ))}
      </div>
      <Card>
        <CardHead icon={History} title="Immutable audit trail" sub="Every action that touches money, freight or outreach — append-only"
          right={<Sel value={filter} onChange={setFilter} options={["all", "you", "system"]} className="w-28" />} />
        <table className="w-full">
          <thead><tr><Th>Time</Th><Th>Actor</Th><Th>Action</Th><Th>Object</Th><Th>Source</Th></tr></thead>
          <tbody>
            {events.map((e, i) => (
              <tr key={i} className="border-t border-zinc-800">
                <Td className="font-mono text-xs text-zinc-500">{e.t}</Td>
                <Td><Pill tone={e.user === "system" ? "sky" : "amber"}>{e.user}</Pill></Td>
                <Td className="font-mono text-xs">{e.action}</Td>
                <Td className="text-xs">{e.obj}</Td>
                <Td className="font-mono text-xs text-zinc-600">{e.ip}</Td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="border-t border-zinc-800 p-3 text-xs text-zinc-500">Session actions from other modules (sends, bookings, verifications) appear here live. Production writes to an append-only audit table — records cannot be edited or deleted, which is your protection in a double-brokering dispute.</div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHead icon={Lock} title="Security checklist" />
          <div className="space-y-2 p-4 text-sm">
            {[
              { t: "Gmail app password (not account password)", ok: true },
              { t: "MFA for all seats with financial access", ok: false },
              { t: "Nightly encrypted crm.db backup", ok: true },
              { t: "Webhook URLs stored outside source code", ok: true },
              { t: "Driver PII excluded from Discord posts", ok: true },
            ].map((c) => (
              <div key={c.t} className="flex items-center gap-2">
                {c.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" /> : <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />}
                <span className={c.ok ? "text-zinc-300" : "text-amber-300"}>{c.t}</span>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <CardHead icon={FileText} title="48-hour transaction records" sub="Broker transparency rule — request records electronically" />
          <div className="space-y-2 p-4">
            {[
              { broker: "Blue Ridge Brokerage LLC", load: "LD-8744", sent: false },
              { broker: "Gulf Coast Freight Brokers", load: "LD-8790", sent: true },
            ].map((r) => <RecordRow key={r.load} r={r} />)}
            <div className="text-xs text-zinc-500">One click drafts the records request email citing the transaction, sends via Gmail, and logs it — evidence if a rate dispute escalates.</div>
          </div>
        </Card>
      </div>
    </div>
  );
}
function RecordRow({ r }) {
  const [sent, setSent] = useState(r.sent);
  return (
    <div className="flex items-center justify-between rounded-lg border border-zinc-800 p-3 text-sm">
      <div><div className="font-medium text-zinc-100">{r.broker}</div><div className="text-xs text-zinc-500">{r.load} · rate dispute backup</div></div>
      {sent ? <Pill tone="green">requested ✓ · logged</Pill> : <Btn small onClick={() => setSent(true)}><Mail className="h-3 w-3" /> Request records</Btn>}
    </div>
  );
}
const Database_ = (props) => <Server {...props} />;

/* ---------------------------------------------------------- app shell */
const VIEWS = {
  dashboard: Dashboard, scraper: Scraper, leads: Leads, outreach: Outreach,
  intake: Intake, loads: Loads, trucks: Trucks, fraud: Fraud,
  detention: Detention, hotsheet: HotSheet, call: CallAssist,
  analytics: Analytics, integrations: Integrations, team: Team, audit: Audit,
  notifications: Notifications, settings: SettingsView,
};
const TITLES = {
  dashboard: ["Dashboard", "One screen for the whole operation"],
  scraper: ["FMCSA Scraper", "Daily census diff → scored leads → Discord"],
  leads: ["Leads & Scoring", "New broker authority = opportunity · new carrier = risk"],
  outreach: ["Outreach CRM", "first email → day-3 follow-up → day-7 cold · replies stop everything"],
  intake: ["Carrier Intake", "6 questions → profile → broker packets"],
  loads: ["Loads & RateCons", "RPM, deadhead, profit — and buried-clause detection"],
  trucks: ["Trucks & Map", "Live fleet · weather flags · repositioning"],
  fraud: ["Fraud & Compliance", "Verify before booking · log every check"],
  detention: ["Detention & Billing", "Live timers at USD 50/hr · invoice aging"],
  hotsheet: ["Hot Sheet", "Blast empty trucks to lane-matched brokers"],
  call: ["Call Assist", "Pre-written phrases · driver voice notes"],
  analytics: ["Analytics & Reports", "12-week P&L · lane profitability · broker scorecards"],
  integrations: ["Integrations", "Every external system, one health-checked hub"],
  team: ["Team & Access", "Seats, roles, MFA — multi-user ready"],
  audit: ["Audit & Security", "Append-only trail · verifications · 48h records requests"],
  notifications: ["Notifications", "Discord webhooks · daily digest"],
  settings: ["Settings", "Gmail, Ollama, scheduler, costs"],
};

export default function DispatchDesk() {
  const [view, setView] = useState("dashboard");
  const [navOpen, setNavOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const bootRef = useRef(Date.now());
  const [s, set] = useState({
    leads: SEED_LEADS, contacts: SEED_CONTACTS, trucks: SEED_TRUCKS, loads: SEED_LOADS,
    carriers: SEED_CARRIERS, packets: SEED_PACKETS, invoices: SEED_INVOICES,
    detention: [
      { id: "D1", broker: "Lone Star Freight Solutions", unit: "101", site: "Atlanta GA receiver", start: bootRef.current - (2 * 3600 + 15 * 60) * 1000 },
      { id: "D2", broker: "Peachtree Logistics Group", unit: "103", site: "Macon GA warehouse", start: bootRef.current - 45 * 60 * 1000 },
    ],
    detSeq: 1, verLog: [], voiceApplied: [], timeline: [],
    sentToday: 47, scraped: false, scheduleOn: true, csvAttach: true, failAlerts: true,
    channel: "Discord", cpm: "1.65",
  });
  const go = (v) => { setView(v); setNavOpen(false); };
  const draftFor = (lead) => {
    setDraft(EMAIL_TEMPLATE
      .replaceAll("{name}", "team")
      .replaceAll("{company}", lead.name)
      .replaceAll("{state}", lead.state)
      .replaceAll("{trucks}", "6")
      .replaceAll("{lanes}", "TX, GA, FL"));
    setView("outreach");
  };
  const groups = useMemo(() => {
    const g = {};
    NAV.forEach((n) => { (g[n.group] = g[n.group] || []).push(n); });
    return g;
  }, []);
  const matches = query.trim().length > 1
    ? s.leads.filter((l) => (l.name + l.dot + l.mc + l.state).toLowerCase().includes(query.toLowerCase())).slice(0, 6)
    : [];
  const alertCount = 3;
  const View = VIEWS[view];
  const [title, sub] = TITLES[view];
  const props = { s, set, go, draftFor, draft, setDraft, cpm: s.cpm };
  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 font-sans text-zinc-200">
      {/* sidebar */}
      <aside className={cx("fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-zinc-800 bg-zinc-900 transition-transform lg:static lg:translate-x-0",
        navOpen ? "translate-x-0" : "-translate-x-full")}>
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-500"><Truck className="h-5 w-5 text-zinc-950" /></div>
          <div>
            <div className="text-sm font-bold text-zinc-100">Dispatch Desk</div>
            <div className="text-xs text-zinc-500">Enterprise · v2.0</div>
          </div>
          <button className="ml-auto text-zinc-500 lg:hidden" onClick={() => setNavOpen(false)}><X className="h-4 w-4" /></button>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-3">
          {Object.entries(groups).map(([group, items]) => (
            <div key={group} className="mb-3">
              <div className="px-2 pb-1 text-xs font-semibold uppercase tracking-wider text-zinc-600">{group}</div>
              {items.map((n) => (
                <button key={n.id} onClick={() => go(n.id)}
                  className={cx("mb-0.5 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors",
                    view === n.id ? "bg-amber-500/10 font-semibold text-amber-400" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200")}>
                  <n.icon className="h-4 w-4 shrink-0" />{n.label}
                  {n.id === "fraud" ? <span className="ml-auto rounded-full bg-red-500/20 px-1.5 text-xs font-bold text-red-400">2</span> : null}
                  {n.id === "outreach" ? <span className="ml-auto rounded-full bg-emerald-500/20 px-1.5 text-xs font-bold text-emerald-400">2</span> : null}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="border-t border-zinc-800 p-3 text-xs text-zinc-600">
          <div className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-amber-500" /> Sample data mode</div>
          <div className="mt-0.5">Backend: FastAPI + SQLite (next)</div>
        </div>
      </aside>
      {navOpen ? <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setNavOpen(false)} /> : null}
      {/* main */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-zinc-800 bg-zinc-900 px-4 py-3">
          <button className="text-zinc-400 lg:hidden" onClick={() => setNavOpen(true)}><Menu className="h-5 w-5" /></button>
          <div className="min-w-0">
            <div className="truncate text-sm font-bold text-zinc-100">{title}</div>
            <div className="hidden truncate text-xs text-zinc-500 sm:block">{sub}</div>
          </div>
          <div className="relative ml-auto hidden w-64 md:block">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
            <input className={cx(inp, "pl-9")} placeholder="Search DOT, MC, company…" value={query} onChange={(e) => setQuery(e.target.value)} />
            {matches.length > 0 ? (
              <div className="absolute top-11 z-30 w-full overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl">
                {matches.map((m) => (
                  <button key={m.id} onClick={() => { setQuery(""); go("leads"); }}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-zinc-800">
                    <span className="truncate text-zinc-200">{m.name}</span>
                    <span className="ml-2 font-mono text-xs text-zinc-500">{m.dot}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div className="hidden items-center gap-1.5 rounded-lg border border-zinc-800 px-2.5 py-1.5 text-xs sm:flex">
            <Mail className="h-3.5 w-3.5 text-amber-400" />
            <span className={s.sentToday > 450 ? "text-red-400" : "text-zinc-300"}>{s.sentToday}/500</span>
          </div>
          <div className="hidden text-xs text-zinc-500 xl:block">Thu, Dec 10, 2026</div>
          <button onClick={() => go("fraud")} className="relative text-zinc-400 hover:text-zinc-200">
            <Bell className="h-5 w-5" />
            <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-red-500 text-xs font-bold text-white">{alertCount}</span>
          </button>
        </header>
        <main className="flex-1 overflow-y-auto p-4">
          <View {...props} />
        </main>
      </div>
    </div>
  );
}
