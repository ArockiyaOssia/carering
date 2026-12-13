// Server-side state in one JSON file: patients and their plans, scheduled calls, call results,
// doses, alerts, doubts and messages. The scheduler places calls even when no browser is open.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLAG_EN, SLOT_TIME, DAY_MS, medsFor, activeSlots } from './public/core.js';
import { sendSms } from './phone.js';

// CARERING_DB lets the tests use a scratch file instead of the real demo data.
const FILE = process.env.CARERING_DB ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'db.json');
export const EXPLAIN_DELAY_MS = 60_000; // explain call one minute after "Save & send"
export const RETRY_MS = 60_000; // "call back in 30 minutes", compressed to one minute for the demo
const SLOT_HOUR = { morning: 8, afternoon: 14, night: 21 };

const empty = () => ({ settings: { pharmacyPhone: '', doctorPhone: '' }, patients: [], calls: [], doses: [], tickets: [], alerts: [], messages: [], jobs: [] });
export let db = (() => {
  if (!existsSync(FILE)) return empty();
  try { return { ...empty(), ...JSON.parse(readFileSync(FILE, 'utf8')) }; } catch (e) {
    // Keep the unreadable file for inspection instead of silently overwriting it on the next save.
    const kept = `${FILE}.corrupt-${Date.now()}`;
    try { renameSync(FILE, kept); } catch { /* nothing to keep */ }
    console.warn(`data/db.json unreadable (${e.message}); kept as ${kept}, starting empty`);
    return empty();
  }
})();
// Write to a temp file, then rename: a crash mid-write never leaves a half-written db.json.
export function save() {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const day = 86_400_000, now = Date.now();
  db.jobs = db.jobs.filter(j => !['done', 'failed'].includes(j.status) || now - j.at < 2 * day); // finished jobs are not kept forever
  writeFileSync(`${FILE}.tmp`, JSON.stringify(db));
  renameSync(`${FILE}.tmp`, FILE);
  push();
}

// Optional Supabase copy (SUPABASE_URL + SUPABASE_SECRET_KEY): hosts like Render lose data/db.json on every restart.
// The server keeps working from memory; the copy is written in the background, so requests never wait on it.
// shortcut: the whole state is one JSON row rewritten on each change; move to real tables if it grows past a few MB.
let sb = null, timer = null, writing = Promise.resolve();
const supabase = (query, init = {}) => fetch(`${sb.url}/rest/v1/carering_state${query}`, {
  ...init, signal: AbortSignal.timeout(10_000),
  headers: { apikey: sb.key, authorization: `Bearer ${sb.key}`, 'content-type': 'application/json', ...init.headers },
});
// Load the saved copy before the server starts. Writing is switched on only after a good load,
// so a failed load can never overwrite the saved data with an empty state.
export async function load() {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, ''), key = process.env.SUPABASE_SECRET_KEY;
  sb = null;
  if (!url || !key) return;
  const row = process.env.RENDER_SERVICE_NAME ?? 'local'; // each Render service its own row: a local run never touches live data
  for (let attempt = 1; ; attempt++) {
    try {
      sb = { url, key, row: null };
      const r = await supabase(`?id=eq.${encodeURIComponent(row)}&select=data`);
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 120)}`), { status: r.status });
      const [saved] = await r.json();
      if (saved) db = { ...empty(), ...saved.data };
      sb.row = row;
      if (!saved) push(0); // first run: keep what we have
      return console.log(`state: Supabase row "${row}" (${db.patients.length} patients)`);
    } catch (e) {
      sb = null;
      if (e.status < 500 || attempt === 3) return console.warn(`Supabase not used, state stays in ${FILE} (${e.message})`);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
}
function push(delay = 1000) { if (sb?.row && !timer) timer = setTimeout(flush, delay).unref(); }
// Write the current state now (also on shutdown). Writes run one at a time; a failed one is retried in 10 s.
export function flush() {
  clearTimeout(timer); timer = null;
  if (!sb?.row) return writing;
  return writing = writing.then(async () => {
    try {
      const r = await supabase('', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ id: sb.row, data: db, updated_at: new Date().toISOString() }) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch (e) { console.warn(`Supabase save failed, retrying in 10 s (${e.message})`); push(10_000); }
  });
}
// pids given: clear only those patients and everything about them (the hosted demo is shared, so one
// visitor's Reset must not wipe another's patients). No pids: clear everything.
export function reset(pids) {
  if (!Array.isArray(pids)) { db = { ...empty(), settings: db.settings, intro: db.intro }; return save(); } // the doctor's voice intro is a setting too
  const gone = new Set(pids.map(String));
  for (const k of ['patients', 'calls', 'doses', 'tickets', 'alerts', 'messages', 'jobs']) db[k] = db[k].filter(x => !gone.has(k === 'patients' ? x.id : x.pid));
  save();
}

const id = () => Math.random().toString(36).slice(2, 10);
export const patient = pid => db.patients.find(p => p.id === pid);

// Next time a slot comes round (today if still ahead, else tomorrow).
export function nextSlot(slot, from = Date.now()) {
  const d = new Date(from);
  d.setHours(SLOT_HOUR[slot], 0, 0, 0);
  if (d.getTime() <= from) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function schedule(pid, type, at, slot = null, retry = false, extra = {}) {
  db.jobs.push({ id: id(), pid, type, slot, retry, at, status: 'pending', ...extra });
}

// Book the next dose call for a slot, but only while a tablet at that slot is still in its course:
// a 5-day antibiotic must not be called about on day 6. Returns the time, or null when the slot is finished.
export function scheduleDose(pid, slot, from = Date.now()) {
  const p = patient(pid), at = nextSlot(slot, from);
  if (!p || !medsFor(p, slot, at).length) return null;
  schedule(pid, 'dose', at, slot);
  return at;
}
// A dose job whose tablets have all finished their course (booked before the course ended): nothing to ask.
export const courseOver = j => j.type === 'dose' && !medsFor(patient(j.pid), j.slot, j.at).length;

export const ANSWER_DELAY_MS = 3_000; // the doctor approved the exact words, so the call-back goes out at once

// The doctor answered a doubt: keep the answer and schedule a call that says it to the patient.
export function answerTicket(ticket, answer) {
  ticket.id ??= id(); // doubts saved before tickets had ids
  ticket.status = 'answered';
  ticket.answer = answer;
  ticket.answeredAt = Date.now();
  schedule(ticket.pid, 'answer', Date.now() + ANSWER_DELAY_MS, null, false, { ticket: ticket.id, answer: { text: answer.text, en: answer.en, lang: answer.lang } });
  save();
}

const medLine = m => `${m.name} ${m.strength} - ${m.times.map(t => SLOT_TIME[t]).join(' & ')}${m.food !== 'any' ? `, ${m.food} food` : ''}, ${m.days} days`;

async function message(pid, kind, to, text) {
  const result = to ? await sendSms(`+91${to}`, text) : { status: 'not sent', error: 'no number' };
  db.messages.unshift({ pid, kind, to: to ? `+91 ${to}` : '-', text, at: Date.now(), ...result });
  db.messages.length = Math.min(db.messages.length, 60);
  return result;
}

// "Save & send": store the plan, text the pharmacy, schedule the explain call and daily dose calls.
export async function savePrescription(p) {
  const existing = patient(p.phone);
  const record = { ...p, id: p.phone, teach: 'pending', savedAt: Date.now() };
  db.patients = [record, ...db.patients.filter(x => x.id !== record.id)];
  db.jobs = db.jobs.filter(j => j.pid !== record.id || j.status !== 'pending'); // a new prescription replaces old calls
  const pharmacy = db.settings.pharmacyPhone;
  const sms = await message(record.id, 'pharmacy', pharmacy,
    `CareRing Rx from ${record.doctor} for ${record.name}${record.age ? ` (${record.age})` : ''}, +91 ${record.phone}:\n${record.plan.medicines.map(medLine).join('\n')}${record.plan.warnings.length ? `\nWarning signs: ${record.plan.warnings.join(', ')}` : ''}`);
  const at = Date.now() + EXPLAIN_DELAY_MS;
  schedule(record.id, 'explain', at);
  const doses = activeSlots(record).map(slot => ({ slot, at: scheduleDose(record.id, slot) })).filter(d => d.at);
  save();
  return { replaced: Boolean(existing), sms: { to: pharmacy, ...sms }, explainAt: at, doses };
}

const streak = pid => { let n = 0; const d = db.doses.filter(x => x.pid === pid); for (let i = d.length - 1; i >= 0 && d[i].status === 'missed'; i--) n++; return n; };

// A finished call (real or simulated): keep the transcript and apply what the call decided.
export async function recordCall({ pid, type, slot, retry, title, lines, outcome, effects, channel, jobId }) {
  const p = patient(pid);
  if (!p) return;
  const at = Date.now();
  db.calls.unshift({ id: id(), pid, type, slot, title, lines, outcome, channel, at });
  db.calls.length = Math.min(db.calls.length, 80);
  if (jobId) { const j = db.jobs.find(x => x.id === jobId); if (j) j.status = 'done'; }
  // An explain call placed by hand makes the scheduled one unnecessary.
  if (type === 'explain') for (const j of db.jobs) if (j.pid === pid && j.type === 'explain' && ['pending', 'due'].includes(j.status)) j.status = 'done';
  let missed = false;
  for (const e of effects) {
    if (e.kind === 'dose') { db.doses.push({ pid, slot, status: e.status, at }); missed ||= e.status === 'missed'; }
    else if (e.kind === 'teach') p.teach = e.status;
    else if (e.kind === 'lang' && ['ta', 'hi'].includes(e.lang)) { p.lang = e.lang; p.langConfirmed = true; }
    else if (e.kind === 'asha') db.messages.unshift({ pid, kind: 'asha', to: 'ASHA worker', text: e.text, at, status: 'listed' });
    else if (e.kind === 'retry') schedule(pid, type, at + RETRY_MS, slot, true);
    else if (e.kind === 'alert') {
      db.alerts.unshift({ pid, flag: e.flag, text: e.text, at });
      db.messages.unshift({ pid, kind: 'asha', to: 'ASHA worker', text: `Urgent: visit ${p.name} today (${FLAG_EN[e.flag]}).`, at, status: 'listed' });
      await message(pid, 'family', p.family?.phone, `CareRing alert: ${p.name} reported ${FLAG_EN[e.flag]} on the ${p.doctor} clinic call. Advised hospital or 108. Please check on them now.`);
    } else if (e.kind === 'ticket') db.tickets.unshift({ id: id(), pid, question: e.question, at, status: 'open' });
  }
  // The doctor's answer reached the patient: the doubt is closed.
  if (type === 'answer' && jobId) {
    const tid = db.jobs.find(j => j.id === jobId)?.ticket, t = tid && db.tickets.find(x => x.id === tid);
    if (t) t.status = /not answered/.test(outcome) ? 'answered' : 'told';
  }
  // A dose call that is not a retry comes back tomorrow at the same time.
  if (type === 'dose' && !retry && jobId) scheduleDose(pid, slot, at + 60_000);
  if (missed && streak(pid) === 2) {
    db.messages.unshift({ pid, kind: 'asha', to: 'ASHA worker', text: `${p.name} missed 2 doses in a row. Please check the pill count on your visit.`, at, status: 'listed' });
    await message(pid, 'family', p.family?.phone, `CareRing: ${p.name} has missed two tablet times in a row (latest: ${slot} dose). Please give them a call. - ${p.doctor} clinic`);
  }
  save();
}

// Outcomes reported by the browser simulator are untrusted: keep only well-formed effects.
// An alert texts the family, so its flag and text are checked and capped too.
const EFFECT_STATUS = { dose: ['taken', 'missed', 'unclear'], teach: ['passed', 'partly', 'no answer'] };
export function cleanEffects(list) {
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  return (Array.isArray(list) ? list : []).slice(0, 10).map(e => {
    switch (e?.kind) {
      case 'dose': case 'teach': return EFFECT_STATUS[e.kind].includes(e.status) ? { kind: e.kind, status: e.status } : null;
      case 'lang': return ['ta', 'hi'].includes(e.lang) ? { kind: 'lang', lang: e.lang } : null;
      case 'retry': return { kind: 'retry', minutes: 30 };
      case 'asha': return str(e.text, 200) ? { kind: 'asha', text: str(e.text, 200) } : null;
      case 'ticket': return str(e.question, 300) ? { kind: 'ticket', question: str(e.question, 300) } : null;
      case 'alert': return { kind: 'alert', flag: e.flag in FLAG_EN ? e.flag : 'other', text: str(e.text, 200) };
      default: return null;
    }
  }).filter(Boolean);
}

// A call that could not be placed (provider or network error). Not the patient's fault, so no missed dose,
// but tomorrow's dose call is still booked: otherwise one failure would stop the daily calls for good.
export function callFailed(j, error) {
  j.status = 'failed';
  j.error = error;
  if (j.type === 'dose' && !j.retry) scheduleDose(j.pid, j.slot, j.at + 60_000);
  save();
}

// Jobs whose time has come, oldest first.
export const dueJobs = (now = Date.now()) => db.jobs.filter(j => j.status === 'pending' && j.at <= now).sort((a, b) => a.at - b.at);

// ---------- the doctor's morning summary ----------

// Who needs the doctor's attention, worst first: red alerts, missed doses, low adherence over the last week,
// a failed explain call, open doubts, and courses ending within a week (renew or stop?).
export function summary(now = Date.now()) {
  const since = now - DAY_MS, week = now - 7 * DAY_MS;
  const patients = db.patients.map(p => {
    const reasons = [];
    let risk = 0;
    const alerts = db.alerts.filter(a => a.pid === p.id && a.at >= since);
    if (alerts.length) { risk += 100; reasons.push(`red alert: ${[...new Set(alerts.map(a => FLAG_EN[a.flag] ?? FLAG_EN.other))].join(', ')}`); }
    const missed = streak(p.id);
    if (missed >= 2) { risk += 20 * missed; reasons.push(`missed ${missed} doses in a row`); }
    const d = db.doses.filter(x => x.pid === p.id && x.at >= week), taken = d.filter(x => x.status === 'taken').length;
    const adherence = d.length ? Math.round((100 * taken) / d.length) : null;
    if (adherence != null && d.length >= 3 && adherence < 70) { risk += (100 - adherence) / 2; reasons.push(`took ${adherence}% of doses this week`); }
    if (p.teach === 'partly') { risk += 15; reasons.push('unsure about some tablets'); }
    if (p.teach === 'no answer') { risk += 15; reasons.push('did not answer the explain call'); }
    const doubts = db.tickets.filter(t => t.pid === p.id && t.status === 'open').length;
    if (doubts) { risk += 10 * doubts; reasons.push(`${doubts} doubt${doubts > 1 ? 's' : ''} waiting`); }
    const ending = p.plan.medicines.map(m => ({ m, left: m.days ? m.days - Math.floor((now - (p.savedAt ?? now)) / DAY_MS) : null })).filter(x => x.m.days > 14 && x.left > 0 && x.left <= 7); // long courses only: a 5-day antibiotic just ends
    if (ending.length) { risk += 5; reasons.push(`course ending: ${ending.map(x => `${x.m.name} (${x.left} day${x.left > 1 ? 's' : ''})`).join(', ')}`); }
    return { pid: p.id, name: p.name, risk: Math.round(risk), adherence, reasons };
  }).filter(r => r.reasons.length).sort((a, b) => b.risk - a.risk);
  const alerts = db.alerts.filter(a => a.at >= since).length, doubts = db.tickets.filter(t => t.status === 'open').length;
  const head = `CareRing ${new Date(now).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}: ${alerts} red alert${alerts === 1 ? '' : 's'}, ${doubts} doubt${doubts === 1 ? '' : 's'} waiting, ${patients.length} patient${patients.length === 1 ? '' : 's'} to look at.`;
  const text = [head, ...patients.slice(0, 5).map((r, i) => `${i + 1}. ${r.name}: ${r.reasons.join('; ')}`), patients.length > 5 ? `+${patients.length - 5} more on the dashboard` : ''].filter(Boolean).join('\n');
  return { at: now, alerts, doubts, patients, text };
}

// Text the summary to the doctor. Sent by the scheduler each morning, or from the dashboard on demand.
export async function sendSummary(now = Date.now()) {
  const to = db.settings.doctorPhone;
  const result = await message(null, 'doctor', to, summary(now).text);
  db.settings.summarySentOn = new Date(now).toDateString();
  save();
  return { to, ...result };
}
// Morning summary is due: 7:30 to noon, once a day, when the doctor's number is set and there are patients.
export function summaryDue(now = Date.now()) {
  const d = new Date(now), mins = d.getHours() * 60 + d.getMinutes();
  return Boolean(db.settings.doctorPhone) && db.patients.length > 0 && mins >= 450 && mins < 720 && db.settings.summarySentOn !== d.toDateString();
}
