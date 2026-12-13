// Who is signed in on this browser: { role: 'doctor' } or { role: 'patient', key, name }.
// key: the sample patient id, or the private family-link token on the real server.
// The real server's own check is the clinic PIN cookie (doctor) or the token (patient); this only remembers the choice.
const KEY = 'carering.v2.session';
let memo = null; // storage can be blocked (private window): fall back to this visit only

export function session() {
  try { return JSON.parse(localStorage.getItem(KEY)) ?? memo; } catch { return memo; }
}
export function signIn(s) {
  memo = { ...s, at: Date.now() };
  try { localStorage.setItem(KEY, JSON.stringify(memo)); } catch { /* this visit only */ }
}
export function signOut() {
  memo = null;
  try { localStorage.removeItem(KEY); } catch { /* nothing kept */ }
}
