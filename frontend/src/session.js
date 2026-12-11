// Shared sign-in for every screen (Panels, Live, Sales Assist, Notes).
// Kept in sessionStorage: survives switching screens and reloads in this browser tab,
// and is cleared when the tab is closed or the user signs out.
const API = import.meta.env.VITE_API_URL ?? "";
const KEY = "dd_session";
let current = null;
try {
  current = JSON.parse(sessionStorage.getItem(KEY) || "null");
} catch (e) {
  current = null;
}

function persist() {
  try {
    if (current) sessionStorage.setItem(KEY, JSON.stringify(current));
    else sessionStorage.removeItem(KEY);
  } catch (e) {
    /* storage unavailable: keep the session in memory only */
  }
}

export function getSession() {
  return current;
}

export function getToken() {
  return current ? current.token : null;
}

export function setSession(s) {
  current = s && s.token ? { token: s.token, username: s.username || null, role: s.role || null } : null;
  persist();
  if (current && (!current.username || !current.role)) fillUser(current.token);
}

export function setToken(token) {
  if (!token) return setSession(null);
  if (current && current.token === token) return;
  setSession({ token });
}

export function clearSession() {
  setSession(null);
}

async function fillUser(token) {
  try {
    const res = await fetch(API + "/api/me", { headers: { Authorization: "Bearer " + token } });
    if (!res.ok) return;
    const me = await res.json();
    if (current && current.token === token) {
      current = { ...current, username: me.username || current.username, role: me.role || current.role };
      persist();
    }
  } catch (e) {
    /* offline: username fills in on the next sign-in */
  }
}
