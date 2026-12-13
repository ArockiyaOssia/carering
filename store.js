// Server-side state in one JSON file: patients and their plans, scheduled calls, call results,
// doses, alerts, doubts and messages. The scheduler places calls even when no browser is open.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLAG_EN, SLOT_TIME } from './public/core.js';
import { sendSms } from './phone.js';

// CARERING_DB lets the tests use a scratch file instead of the real demo data.
const FILE = process.env.CARERING_DB ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'db.json');
export const EXPLAIN_DELAY_MS = 60_000; // explain call one minute after "Save & send"
export const RETRY_MS = 60_000; // "call back in 30 minutes", compressed to one minute for the demo
const SLOT_HOUR = { morning: 8, afternoon: 14, night: 21 };

const empty = () => ({ settings: { doctorPhone: '' }, patients: [], calls: [], doses: [], tickets: [], alerts: [], messages: [], jobs: [], reports: [] });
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
  if (!Array.isArray(pids)) { db = { ...empty(), settings: db.settings }; return save(); }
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

// Who hears about the patient: the doctor (the Follow-ups board, plus a text for urgent things when the doctor's
// mobile is set) and the family contact the doctor entered (a text). Nobody else gets the patient's details.
const toFamily = (p, text) => message(p.id, 'family', p.family?.phone, text);
async function toDoctor(p, text, urgent = false) {
  if (urgent && db.settings.doctorPhone) await message(p.id, 'doctor', db.settings.doctorPhone, text);
  else db.messages.unshift({ pid: p.id, kind: 'doctor', to: p.doctor, text, at: Date.now(), status: 'listed' });
}

async function message(pid, kind, to, text) {
  const result = to ? await sendSms(`+91${to}`, text) : { status: 'not sent', error: 'no number' };
  db.messages.unshift({ pid, kind, to: to ? `+91 ${to}` : '-', text, at: Date.now(), ...result });
  db.messages.length = Math.min(db.messages.length, 60);
  return result;
}

// "Save & send": store the plan, tell the family contact, schedule the explain call and daily dose calls.
export async function savePrescription(p) {
  const existing = patient(p.phone);
  const record = { ...p, id: p.phone, teach: 'pending', savedAt: Date.now() };
  db.patients = [record, ...db.patients.filter(x => x.id !== record.id)];
  db.jobs = db.jobs.filter(j => j.pid !== record.id || j.status !== 'pending'); // a new prescription replaces old calls
  const sms = await toFamily(record,
    `${record.doctor} prescribed for ${record.name}:\n${record.plan.medicines.map(medLine).join('\n')}${record.plan.warnings.length ? `\nWatch for: ${record.plan.warnings.join(', ')}` : ''}\nCareRing will call ${record.name} to explain and at each tablet time. You will hear from us if a tablet is missed, a doubt comes up or a danger sign is reported.`);
  const at = Date.now() + EXPLAIN_DELAY_MS;
  schedule(record.id, 'explain', at);
  const slots = ['morning', 'afternoon', 'night'].filter(s => record.plan.medicines.some(m => m.times.includes(s)));
  for (const slot of slots) schedule(record.id, 'dose', nextSlot(slot), slot);
  save();
  return { replaced: Boolean(existing), sms: { to: record.family?.phone ?? '', ...sms }, explainAt: at, doses: slots.map(slot => ({ slot, at: nextSlot(slot) })) };
}

// A report the doctor approved. Its id is long and random because it is also the share link (/r/<id>):
// whoever has the link can read the report, so the id must not be guessable.
export async function saveReport(r, base) {
  const p = patient(r.patient.phone);
  const rec = { ...r, id: randomBytes(12).toString('base64url'), pid: p?.id ?? null, at: Date.now() };
  db.reports = [rec, ...(db.reports ?? [])].slice(0, 200);
  const link = `${base}/r/${rec.id}`, who = rec.patient.name || p?.name || 'you';
  const sent = [];
  if (rec.patient.phone) sent.push({ to: rec.patient.phone, ...await message(p?.id ?? null, 'report', rec.patient.phone, `${rec.title} for ${who} from ${rec.doctor} is ready: ${link}`) });
  if (p?.family?.phone && p.family.phone !== rec.patient.phone) sent.push({ to: p.family.phone, ...await toFamily(p, `${rec.title} for ${p.name} from ${rec.doctor} is ready: ${link}`) });
  save();
  return { id: rec.id, link, pid: rec.pid, sms: sent };
}

// The doctor approved the spoken summary: a call reads it to the patient, then takes any doubts.
export function callReport(rec, said) {
  rec.call = { ...said, at: Date.now() };
  schedule(rec.pid, 'answer', Date.now() + ANSWER_DELAY_MS, null, false, { report: rec.id, answer: { text: said.text, en: said.en, lang: said.lang, report: true } });
  save();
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
    else if (e.kind === 'lang' && ['ta', 'hi', 'en'].includes(e.lang)) { p.lang = e.lang; p.langConfirmed = true; }
    else if (e.kind === 'family') { await toFamily(p, `CareRing (${p.doctor} clinic): ${e.text}`); await toDoctor(p, e.text); }
    else if (e.kind === 'retry') { const j = jobId && db.jobs.find(x => x.id === jobId); schedule(pid, type, at + RETRY_MS, slot, true, j?.answer ? { ticket: j.ticket, answer: j.answer } : {}); } // an answer call keeps its answer
    else if (e.kind === 'alert') {
      db.alerts.unshift({ pid, flag: e.flag, text: e.text, at });
      await toFamily(p, `CareRing alert: ${p.name} reported ${FLAG_EN[e.flag]} on the ${p.doctor} clinic call. We advised hospital or 108. Please check on them now.`);
      await toDoctor(p, `Urgent: ${p.name} reported ${FLAG_EN[e.flag]} (said "${e.text}"). Advised hospital or 108; family told.`, true);
    } else if (e.kind === 'ticket') {
      db.tickets.unshift({ id: id(), pid, question: e.question, at, status: 'open' });
      await toFamily(p, `CareRing: ${p.name} asked ${p.doctor} a question: "${e.question}". The doctor's answer will reach them by phone.`);
    }
  }
  // The doctor's answer reached the patient: the doubt is closed.
  if (type === 'answer' && jobId) {
    const tid = db.jobs.find(j => j.id === jobId)?.ticket, t = tid && db.tickets.find(x => x.id === tid);
    if (t) t.status = /not answered/.test(outcome) ? 'answered' : 'told';
    const job = db.jobs.find(j => j.id === jobId), r = job?.report && db.reports.find(x => x.id === job.report);
    if (r?.call) r.call.outcome = outcome;
  }
  // A dose call that is not a retry comes back tomorrow at the same time.
  if (type === 'dose' && !retry && jobId) schedule(pid, 'dose', nextSlot(slot, at + 60_000), slot);
  // A missed tablet time: the family hears every time; two in a row is a red alert for the doctor too.
  if (missed) {
    const n = streak(pid);
    await toFamily(p, n >= 2
      ? `CareRing: ${p.name} has missed ${n} tablet times in a row (latest: ${SLOT_TIME[slot] ?? slot}). Please call them now. - ${p.doctor} clinic`
      : `CareRing: ${p.name} has not taken the ${SLOT_TIME[slot] ?? slot} tablets yet, even after our second call. Please remind them. - ${p.doctor} clinic`);
    if (n === 2) {
      db.alerts.unshift({ pid, flag: 'missed', text: `missed ${n} tablet times in a row`, at });
      await toDoctor(p, `${p.name} missed ${n} tablet times in a row; family told.`, true);
    }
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
      case 'lang': return ['ta', 'hi', 'en'].includes(e.lang) ? { kind: 'lang', lang: e.lang } : null;
      case 'retry': return { kind: 'retry', minutes: 30 };
      case 'family': return str(e.text, 200) ? { kind: 'family', text: str(e.text, 200) } : null;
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
  if (j.type === 'dose' && !j.retry) schedule(j.pid, 'dose', nextSlot(j.slot, j.at + 60_000), j.slot);
  save();
}

// Jobs whose time has come, oldest first.
export const dueJobs = (now = Date.now()) => db.jobs.filter(j => j.status === 'pending' && j.at <= now).sort((a, b) => a.at - b.at);
