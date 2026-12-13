// Server-side state in one JSON file: patients and their plans, scheduled calls, call results,
// doses, alerts, doubts and messages. The scheduler places calls even when no browser is open.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLAG_EN, SLOT_TIME, DAY_MS, medsFor, activeSlots } from './public/core.js';
import { sendSms } from './phone.js';

// CARERING_DB lets the tests use a scratch file instead of the real demo data.
const FILE = process.env.CARERING_DB ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'db.json');
// DEMO_MODE (on unless DEMO_MODE=off) compresses the waits so a demo shows the whole flow in minutes.
const DEMO = process.env.DEMO_MODE !== 'off';
export const EXPLAIN_DELAY_MS = DEMO ? 60_000 : 60 * 60_000; // explain call after "Save & send": 1 min demo, 1 h real
export const RETRY_MS = DEMO ? 60_000 : 30 * 60_000; // "call back in 30 minutes": 1 min in the demo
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
  if (!Array.isArray(pids)) { db = { ...empty(), settings: db.settings, intro: db.intro }; return save(); } // the doctor's voice intro is a setting too
  const gone = new Set(pids.map(String));
  for (const k of ['patients', 'calls', 'doses', 'tickets', 'alerts', 'messages', 'jobs']) db[k] = db[k].filter(x => !gone.has(k === 'patients' ? x.id : x.pid));
  save();
}

const id = () => Math.random().toString(36).slice(2, 10);
const newToken = () => randomBytes(18).toString('base64url'); // 144 bits: unguessable, safe in a URL
export const patient = pid => db.patients.find(p => p.id === pid);

// Clock times are India time whatever the server's zone (Render runs on UTC: an "8 AM" call rang at 1:30 PM).
const IST_MS = 330 * 60_000;
export const ist = t => { const d = new Date(t + IST_MS); return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes() }; };
const istAt = (y, m, d, h = 0) => Date.UTC(y, m, d, h) - IST_MS;
const dayKey = t => { const d = ist(t); return `${d.y}-${String(d.m + 1).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`; }; // India date

// Next time a slot comes round in India time (today if still ahead, else tomorrow).
// A patient's own call time for a slot ("07:30"), or the clinic's default hour.
export const slotHour = (p, slot) => { const m = /^(\d{1,2}):(\d{2})$/.exec(p?.callTimes?.[slot] ?? ''); return m ? Number(m[1]) + Number(m[2]) / 60 : SLOT_HOUR[slot]; };
export function nextSlot(slot, from = Date.now(), p = null) {
  const n = ist(from);
  let at = istAt(n.y, n.m, n.d, 0) + Math.round(slotHour(p, slot) * 3_600_000);
  if (at <= from) at += 86_400_000;
  return at;
}

export function schedule(pid, type, at, slot = null, retry = false, extra = {}) {
  if (patient(pid)?.optedOut) return; // asked not to be called
  db.jobs.push({ id: id(), pid, type, slot, retry, at, status: 'pending', ...extra });
}

// Book the next dose call for a slot, but only while a tablet at that slot is still in its course:
// a 5-day antibiotic must not be called about on day 6. Returns the time, or null when the slot is finished.
export function scheduleDose(pid, slot, from = Date.now()) {
  const p = patient(pid);
  if (!p) return null;
  if (p.pausedUntil && from < p.pausedUntil) from = p.pausedUntil; // the family paused calls (a hospital stay, a trip)
  const at = nextSlot(slot, from, p);
  if (!medsFor(p, slot, at).length) return null;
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

// Who hears about the patient: the doctor (the Follow-ups board, plus a text for urgent things when the doctor's
// mobile is set) and the family contact the doctor entered (a text). Nobody else gets the patient's details.
// consent.limits "no_family_updates": the patient asked that the family not be told; danger alerts still go.
const familyAllowed = (p, danger) => danger || !p.consent?.limits?.includes('no_family_updates');
const toFamily = async (p, text, danger = false) => {
  if (!familyAllowed(p, danger)) return { status: 'not sent', error: 'patient asked: no family updates' };
  const list = (p.guardians?.length ? p.guardians : [p.family]).filter(g => g?.phone && (g.channel ?? 'sms') !== 'email');
  if (!list.length) return message(p.id, 'family', '', text);
  const sent = [];
  for (const g of list.slice(0, 3)) sent.push(await message(p.id, 'family', g.phone, text));
  return sent[0];
};
async function toDoctor(p, text, urgent = false) {
  if (urgent && db.settings.doctorPhone) await message(p.id, 'doctor', db.settings.doctorPhone, text);
  else db.messages.unshift({ pid: p.id, kind: 'doctor', to: p.doctor, text, at: Date.now(), status: 'listed' });
}

async function message(pid, kind, to, text) {
  const e164 = !to ? '' : String(to).startsWith('+') ? String(to) : `+91${to}`; // family abroad keep their own country code
  const result = to ? await sendSms(e164, text) : { status: 'not sent', error: 'no number' };
  db.messages.unshift({ pid, kind, to: to ? e164 : '-', text, at: Date.now(), ...result });
  db.messages.length = Math.min(db.messages.length, 60);
  return result;
}

// "Save & send": store the plan, tell the family contact, schedule the explain call and daily dose calls.
// Several patients can share one mobile (an elderly couple, a family phone). The first keeps the phone number as
// its id (older links and routes use it); the next ones get "<phone>-2", "-3". A re-saved prescription keeps its
// patient: the id sent with it, or the patient on that number with the same name.
const sameName = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
export const onPhone = phone => db.patients.filter(x => (x.phone ?? x.id) === phone);
function patientIdFor(p) {
  const mine = p.pid && patient(p.pid);
  if (mine && mine.phone === p.phone) return mine.id;
  const same = onPhone(p.phone).find(x => sameName(x.name, p.name));
  if (same) return same.id;
  if (!patient(p.phone)) return p.phone;
  for (let n = 2; n < 100; n++) if (!patient(`${p.phone}-${n}`)) return `${p.phone}-${n}`;
  throw Object.assign(new Error('Too many patients on this number'), { status: 400 });
}
export async function savePrescription(p) {
  const pid = patientIdFor(p), existing = patient(pid);
  // familyToken: the private link for the family dashboard. It survives a re-saved prescription, so a link
  // already sent to a son abroad keeps working.
  const { pid: _ignored, ...fields } = p;
  const record = { ...fields, id: pid, teach: 'pending', savedAt: Date.now(), familyToken: existing?.familyToken ?? newToken(), ...(existing?.optedOut && { optedOut: existing.optedOut }), ...(existing?.vars && { vars: existing.vars }), ...(existing?.callTimes && { callTimes: existing.callTimes }), ...(existing?.pausedUntil > Date.now() && { pausedUntil: existing.pausedUntil }) }; // care settings survive a renewed prescription
  if (existing?.consent?.voice && existing.consent.voice !== 'pending') record.consent = { ...record.consent, voice: existing.consent.voice }; // what the patient said on a call stands
  record.plan.medicines.forEach((m, i) => { m.id ||= `m${i + 1}`; });
  if (record.askLang && existing?.langConfirmed) Object.assign(record, { lang: existing.lang, langConfirmed: true, askLang: false }); // the patient already chose on a call
  db.patients = [record, ...db.patients.filter(x => x.id !== record.id)];
  db.jobs = db.jobs.filter(j => j.pid !== record.id || j.status !== 'pending'); // a new prescription replaces old calls
  const sms = await toFamily(record,
    `${record.doctor} prescribed for ${record.name}:\n${record.plan.medicines.map(medLine).join('\n')}${record.plan.warnings.length ? `\nWatch for: ${record.plan.warnings.join(', ')}` : ''}\nCareRing will call ${record.name} to explain and at each tablet time. You will hear from us if a tablet is missed, a doubt comes up or a danger sign is reported.`);
  const at = record.explainCall === false ? null : Date.now() + EXPLAIN_DELAY_MS; // explainCall false: explained in the clinic
  if (at) schedule(record.id, 'explain', at);
  const doses = activeSlots(record).map(slot => ({ slot, at: scheduleDose(record.id, slot) })).filter(d => d.at); // only while a course runs
  save();
  return { pid: record.id, replaced: Boolean(existing), sms: { to: record.family?.phone ?? '', ...sms }, explainAt: at, doses, sharedPhoneWith: onPhone(record.phone).filter(x => x.id !== record.id).map(x => ({ id: x.id, name: x.name })) };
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
export async function recordCall({ pid, type, slot, retry, title, lines, outcome, effects, channel, jobId, stats, durationS = null, identity = null, lang = null }) {
  const p = patient(pid);
  if (!p) return;
  const at = Date.now();
  // stats.turns: ms from the end of the patient's speech to the agent's first audio, per turn (streamed calls)
  const turns = (stats?.turns ?? []).filter(Number.isFinite).slice(0, 40);
  const callId = id();
  const attempt = 1 + (retry ? 1 : 0);
  const who = identity ?? (/someone else/.test(outcome ?? '') ? 'someone_else' : /not answered|no answer|busy|failed/i.test(outcome ?? '') ? 'not_confirmed' : 'patient');
  db.calls.unshift({ id: callId, pid, type, slot, title, lines, outcome, channel, at, attempt, identity: who, lang: lang ?? p.lang, ...(Number.isFinite(durationS) && { durationS }), ...(turns.length && { replyMs: turns }) });
  db.calls.length = Math.min(db.calls.length, 1000); // GET /api/calls pages through them; /api/state shows the latest 30
  if (jobId) { const j = db.jobs.find(x => x.id === jobId); if (j) j.status = 'done'; }
  // An explain call placed by hand makes the scheduled one unnecessary.
  if (type === 'explain') for (const j of db.jobs) if (j.pid === pid && j.type === 'explain' && ['pending', 'due'].includes(j.status)) j.status = 'done';
  let missed = false;
  for (const e of effects) {
    if (e.kind === 'dose') {
      // Per tablet: which ones were taken, taken after help during the call, or not taken. Calls from before
      // per-tablet records (and the simulator's old reports) only have the slot status: every tablet gets it.
      const due = medsFor(p, slot, at).map(m => m.name);
      const meds = Array.isArray(e.meds) && e.meds.length ? e.meds.filter(m => due.includes(m.name)) : due.map(name => ({ name, status: e.status === 'partial' ? 'unclear' : e.status === 'taken' ? 'taken' : e.status }));
      db.doses.push({ pid, slot, status: e.status, at, meds, ...(e.said?.length && { said: e.said.slice(-4) }), ...(e.by === 'family' && { by: 'family' }), callId });
      missed ||= e.status === 'missed';
      const critical = meds.filter(m => ['missed', 'not_taken'].includes(m.status) && p.plan.medicines.find(x => x.name === m.name)?.critical);
      if (critical.length && e.status === 'missed') { // a critical tablet (insulin, an anticoagulant...): one miss is enough
        db.alerts.unshift({ id: id(), pid, flag: 'missed', text: `missed ${critical.map(m => m.name).join(', ')} (critical)`, at, status: 'new', callId });
        await toDoctor(p, `${p.name} missed a critical tablet: ${critical.map(m => m.name).join(', ')} (${SLOT_TIME[slot] ?? slot}).`, true);
      }
    }
    else if (e.kind === 'teach') p.teach = e.status;
    else if (e.kind === 'lang' && ['ta', 'hi', 'en'].includes(e.lang)) { p.lang = e.lang; p.langConfirmed = true; }
    else if (e.kind === 'family') { await toFamily(p, `CareRing (${p.doctor} clinic): ${e.text}`); await toDoctor(p, e.text); }
    else if (e.kind === 'retry') { const j = jobId && db.jobs.find(x => x.id === jobId); schedule(pid, type, at + RETRY_MS, slot, true, j?.answer ? { ticket: j.ticket, answer: j.answer } : {}); } // an answer call keeps its answer
    else if (e.kind === 'alert') {
      db.alerts.unshift({ id: id(), pid, flag: e.flag, text: e.text, at, status: 'new', callId });
      await toFamily(p, `CareRing alert: ${p.name} reported ${FLAG_EN[e.flag]} on the ${p.doctor} clinic call. We advised hospital or 108. Please check on them now.`, true);
      await toDoctor(p, `Urgent: ${p.name} reported ${FLAG_EN[e.flag]} (said "${e.text}"). Advised hospital or 108; family told.`, true);
    } else if (e.kind === 'ticket') {
      db.tickets.unshift({ id: id(), pid, question: e.question, at, status: 'open', replyBy: replyBy(at), callId });
      await toFamily(p, `CareRing: ${p.name} asked ${p.doctor} a question: "${e.question}". The doctor's answer will reach them by phone.`);
    }
    else if (e.kind === 'optout') { // consent withdrawn: no more calls or texts until the clinic turns them back on
      p.optedOut = { at, how: 'said on a call', words: String(e.text ?? '').slice(0, 200) };
      for (const j of db.jobs) if (j.pid === pid && ['pending', 'due'].includes(j.status)) { j.status = 'done'; j.error = 'patient asked not to be called'; }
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
  if (type === 'dose' && !retry && jobId) scheduleDose(pid, slot, at + 60_000); // tomorrow, while the course runs
  // A missed tablet time: the family hears every time; two in a row is a red alert for the doctor too.
  if (missed) {
    const n = streak(pid);
    await toFamily(p, n >= 2
      ? `CareRing: ${p.name} has missed ${n} tablet times in a row (latest: ${SLOT_TIME[slot] ?? slot}). Please call them now. - ${p.doctor} clinic`
      : `CareRing: ${p.name} has not taken the ${SLOT_TIME[slot] ?? slot} tablets yet, even after our second call. Please remind them. - ${p.doctor} clinic`);
    if (n === 2) {
      db.alerts.unshift({ id: id(), pid, flag: 'missed', text: `missed ${n} tablet times in a row`, at, status: 'new', callId });
      await toDoctor(p, `${p.name} missed ${n} tablet times in a row; family told.`, true);
    }
  }
  save();
}

// Outcomes reported by the browser simulator are untrusted: keep only well-formed effects.
// An alert texts the family, so its flag and text are checked and capped too.
const EFFECT_STATUS = { dose: ['taken', 'partial', 'missed', 'unclear', 'double'], teach: ['passed', 'partly', 'no answer'] };
export const MED_STATUS = ['taken', 'helped', 'not_taken', 'missed', 'unclear', 'double', 'out']; // out: ran out of the tablet
export function cleanEffects(list) {
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  return (Array.isArray(list) ? list : []).slice(0, 10).map(e => {
    switch (e?.kind) {
      case 'teach': return EFFECT_STATUS.teach.includes(e.status) ? { kind: e.kind, status: e.status } : null;
      case 'dose': {
        if (!EFFECT_STATUS.dose.includes(e.status)) return null;
        const meds = (Array.isArray(e.meds) ? e.meds : []).slice(0, 12).filter(m => MED_STATUS.includes(m?.status) && str(m?.name, 40)).map(m => ({ name: str(m.name, 40), status: m.status }));
        const said = (Array.isArray(e.said) ? e.said : []).slice(-4).map(t => str(t, 200)).filter(Boolean);
        return { kind: 'dose', status: e.status, ...(meds.length && { meds }), ...(said.length && { said }), ...(e.by === 'family' && { by: 'family' }) };
      }
      case 'lang': return ['ta', 'hi', 'en'].includes(e.lang) ? { kind: 'lang', lang: e.lang } : null;
      case 'retry': return { kind: 'retry', minutes: 30 };
      case 'optout': return { kind: 'optout', text: str(e.text, 200) };
      case 'asha': return str(e.text, 200) ? { kind: 'asha', text: str(e.text, 200) } : null;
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
  db.settings.summarySentOn = dayKey(now);
  save();
  return { to, ...result };
}
// Morning summary is due: 7:30 to noon, once a day, when the doctor's number is set and there are patients.
export function summaryDue(now = Date.now()) {
  const d = ist(now), mins = d.h * 60 + d.min; // 7:30 to noon, India time
  return Boolean(db.settings.doctorPhone) && db.patients.length > 0 && mins >= 450 && mins < 720 && db.settings.summarySentOn !== dayKey(now);
}

// ---------- the family dashboard ----------
// A son or daughter (often abroad) opens a private link and sees how their parent is doing with the tablets:
// today slot by slot and tablet by tablet, the last 7 days, alerts, and questions sent to the doctor.
// Read-only except "ask the doctor". The link token is the only key, so nothing here exposes other patients,
// phone numbers or the clinic's settings.
export const patientByToken = token => (typeof token === 'string' && token.length >= 20 ? db.patients.find(p => p.familyToken === token) : undefined);

const SLOT_ORDER = ['morning', 'afternoon', 'night'];

export function familyView(p, now = Date.now()) {
  if (!familyAllowed(p, false)) { // the patient asked: no family updates. Danger alerts only.
    return { limited: true, patient: { name: p.name, doctor: p.doctor, lang: p.lang }, today: null, week: [], adherence: null, questions: [], plan: [],
      alerts: db.alerts.filter(a => a.pid === p.id && a.flag !== 'missed' && a.at >= now - 7 * DAY_MS).map(a => ({ flag: a.flag, text: FLAG_EN[a.flag] ?? FLAG_EN.other, at: a.at })) };
  }
  const today = dayKey(now), doses = db.doses.filter(d => d.pid === p.id);
  const slotOn = (day, slot) => doses.filter(d => d.slot === slot && dayKey(d.at) === day).at(-1); // the latest call that day decides
  const jobFor = slot => db.jobs.filter(j => j.pid === p.id && j.type === 'dose' && j.slot === slot && ['pending', 'due', 'calling'].includes(j.status) && dayKey(j.at) === today).sort((a, b) => a.at - b.at)[0];
  const today0 = ist(now), startOfDay = istAt(today0.y, today0.m, today0.d);
  const slots = SLOT_ORDER.filter(slot => medsFor(p, slot, now).length).map(slot => {
    const meds = medsFor(p, slot, now), d = slotOn(today, slot), job = jobFor(slot);
    const at = new Date(startOfDay + Math.round(slotHour(p, slot) * 3600_000));
    // before_start: the prescription began after this time today. no_call: the time passed and no call was made.
    const state = d ? d.status : job?.status === 'calling' ? 'calling' : at.getTime() > now || job ? 'due' : at.getTime() < (p.savedAt ?? 0) ? 'before_start' : 'no_call';
    return {
      slot, time: SLOT_TIME[slot], state, at: d?.at ?? null, nextCallAt: d ? null : job?.at ?? null,
      meds: meds.map(m => ({ name: m.name, strength: m.strength, colour: m.colour || null, shape: m.shape || null, food: m.food, status: d?.meds?.find(x => x.name === m.name)?.status ?? (d ? d.status : null) })),
      said: d?.said ?? [],
      by: d?.by ?? (d ? 'patient' : null), // 'family': a son or daughter confirmed it on the call
    };
  });
  const week = Array.from({ length: 7 }, (_, i) => {
    const day = dayKey(now - (6 - i) * DAY_MS);
    return { date: day, slots: Object.fromEntries(SLOT_ORDER.filter(s => medsFor(p, s, now - (6 - i) * DAY_MS).length).map(s => [s, slotOn(day, s)?.status ?? null])) };
  });
  const recent = doses.filter(d => d.at >= now - 7 * DAY_MS);
  const allTaken = recent.filter(d => d.status === 'taken').length;
  const longest = Math.max(0, ...p.plan.medicines.map(m => m.days || 0));
  return {
    patient: { name: p.name, doctor: p.doctor, lang: p.lang, relation: p.family?.relation || '', day: Math.floor((now - (p.savedAt ?? now)) / DAY_MS) + 1, days: longest || null, explained: p.teach },
    today: { date: today, slots },
    week,
    adherence: recent.length ? Math.round((100 * allTaken) / recent.length) : null,
    alerts: db.alerts.filter(a => a.pid === p.id && a.at >= now - 7 * DAY_MS).map(a => ({ flag: a.flag, text: FLAG_EN[a.flag] ?? FLAG_EN.other, at: a.at })),
    questions: db.tickets.filter(t => t.pid === p.id).slice(0, 10).map(t => ({ question: t.question, from: t.from ?? 'patient', status: t.status, answer: t.answer?.en ?? t.answer?.text ?? null, at: t.at })),
    plan: p.plan.medicines.map(m => ({ name: m.name, strength: m.strength, colour: m.colour || null, shape: m.shape || null, times: m.times, food: m.food, days: m.days })),
  };
}

// The family asks the doctor something: it joins the doctor's questions, marked as from the family.
export function familyQuestion(p, text) {
  const q = String(text ?? '').trim().slice(0, 300);
  if (q.length < 3) throw Object.assign(new Error('Write your question first'), { status: 400 });
  if (db.tickets.filter(t => t.pid === p.id && t.from === 'family' && t.status === 'open').length >= 5) throw Object.assign(new Error('5 questions are already waiting for the doctor'), { status: 429 });
  const t = { id: id(), pid: p.id, question: q, from: 'family', at: Date.now(), status: 'open', replyBy: replyBy(Date.now()) };
  db.tickets.unshift(t);
  save();
  return { id: t.id, status: t.status };
}

// Patients saved before family links existed get one the first time it is needed.
export function ensureFamilyToken(p) { if (!p.familyToken) { p.familyToken = newToken(); save(); } return p.familyToken; }

// ---------- the doctor's notes for a patient's calls ----------
// Short key/value notes the doctor sets from the dashboard ("call_name": "Paati", "next_visit": "20 Dec",
// "note": "keep Glycomet even when sugar is normal"). They fill the notes slot of the call prompt, so the agent
// can use them, but the prompt says they never change the tablets. Up to 8, capped, plain text only.
export function setVars(p, vars) {
  const out = {};
  for (const [k, v] of Object.entries(vars && typeof vars === 'object' ? vars : {}).slice(0, 8)) {
    const key = String(k).trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 30), val = String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
    if (key && val) out[key] = val;
  }
  p.vars = out;
  save();
  return out;
}

// Text the family their private dashboard link (on "Save & send" when a family number is given).
export async function sendFamilyLink(p, url) {
  const to = (p.guardians?.length ? p.guardians : [p.family]).filter(g => g?.phone).slice(0, 3);
  if (!to.length || !url) return { status: 'not sent', error: to.length ? 'no public address' : 'no number' };
  const text = familyAllowed(p, false) ? `CareRing: ${p.doctor} has started ${p.name}'s tablet calls. See each day's tablets here: ${url}` : `CareRing: ${p.doctor} has started ${p.name}'s tablet calls. ${p.name} asked that only urgent alerts reach the family; they will show here: ${url}`;
  const sent = [];
  for (const g of to) sent.push(await message(p.id, 'family', g.phone, text));
  save();
  return sent[0];
}

// The clinic turns calls back on (the patient agreed again, in person or on the phone).
export function setCalls(p, enabled, by = 'clinic') {
  // Turning calls back on records who did it; the consent record (the doctor's tick, the spoken consent, "no family updates") stays.
  if (enabled) { delete p.optedOut; p.consent = { ...(p.consent ?? {}), callsOn: { at: Date.now(), by } }; activeSlots(p).forEach(slot => scheduleDose(p.id, slot)); }
  else { p.optedOut = { at: Date.now(), how: `turned off by ${by}` }; for (const j of db.jobs) if (j.pid === p.id && ['pending', 'due'].includes(j.status)) { j.status = 'done'; j.error = 'calls turned off'; } }
  save();
  return { optedOut: Boolean(p.optedOut) };
}


// ---------- the doctor's queue: red flags, promised reply times, saved answers ----------

// A question to the doctor gets a promised reply time (Settings: replyWithinHours, 8 by default).
export const replyBy = at => at + (Number(db.settings.replyWithinHours) || 8) * 3_600_000;
export const ticketView = (t, now = Date.now()) => ({ ...t, replyBy: t.replyBy ?? replyBy(t.at), overdue: t.status === 'open' && now > (t.replyBy ?? replyBy(t.at)), assignedTo: t.assignedTo ?? 'doctor' });

// Red flags: new -> seen -> handled (a note of what the clinic did is required to close one).
export function alertList() {
  let changed = false;
  for (const a of db.alerts) { if (!a.id) { a.id = id(); changed = true; } a.status ??= 'new'; }
  if (changed) save();
  return db.alerts;
}
export function markAlert(aid, status, note) {
  const a = alertList().find(x => x.id === aid);
  if (!a) throw Object.assign(new Error('This alert is not on the list any more'), { status: 404 });
  if (status === 'handled') {
    const n = String(note ?? '').trim().slice(0, 300);
    if (n.length < 2) throw Object.assign(new Error('Write what was done before marking it handled'), { status: 400 });
    Object.assign(a, { status: 'handled', note: n, handledAt: Date.now() });
  } else if (a.status === 'new') { a.status = 'seen'; a.seenAt = Date.now(); }
  save();
  return a;
}

// The doctor's saved answers ("Keep taking it even when sugar is normal"), shared by everyone at the clinic.
export const savedAnswers = () => db.savedAnswers ?? [];
export function addSavedAnswer(b) {
  const title = String(b?.title ?? '').trim().slice(0, 60), text = String(b?.text ?? '').trim().slice(0, 600);
  if (!title || !text) throw Object.assign(new Error('A title and the answer are needed'), { status: 400 });
  db.savedAnswers = [{ id: id(), title, text, at: Date.now() }, ...savedAnswers().filter(x => x.title !== title)].slice(0, 50);
  save();
  return db.savedAnswers[0];
}
export function deleteSavedAnswer(aid) { db.savedAnswers = savedAnswers().filter(x => x.id !== aid); save(); return { ok: true }; }

// ---------- calls: the full history, one page at a time ----------
const callSummary = c => { const { lines, ...rest } = c; return { ...rest, patientName: patient(c.pid)?.name ?? '' }; };
export function callList({ pid, q, type, before, limit } = {}) {
  const n = Math.min(100, Math.max(1, Number(limit) || 30)), text = String(q ?? '').trim().toLowerCase();
  let list = db.calls.filter(c => (!pid || c.pid === pid) && (!type || c.type === type)
    && (!text || `${patient(c.pid)?.name ?? ''} ${c.title} ${c.outcome}`.toLowerCase().includes(text)));
  // before: the `next` of the previous page (a call id), so calls made in the same millisecond are never skipped.
  if (before) { const i = list.findIndex(c => c.id === before); list = i >= 0 ? list.slice(i + 1) : list.filter(c => c.at < Number(before)); }
  return { calls: list.slice(0, n).map(callSummary), more: list.length > n, next: list.length > n ? list[n - 1].id : null };
}
export const callById = cid => { const c = db.calls.find(x => x.id === cid); return c ? { ...c, patientName: patient(c.pid)?.name ?? '' } : null; };

// ---------- care settings: call times, a pause, hearing mode ----------
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
export function setCare(p, b = {}) {
  if (b.callTimes && typeof b.callTimes === 'object') {
    const times = {};
    for (const slot of ['morning', 'afternoon', 'night']) if (HHMM.test(String(b.callTimes[slot] ?? ''))) times[slot] = String(b.callTimes[slot]).padStart(5, '0');
    p.callTimes = { ...(p.callTimes ?? {}), ...times };
  }
  if ('hearingMode' in b) p.hearingMode = Boolean(b.hearingMode);
  if ('pausedUntil' in b) { const t = Date.parse(b.pausedUntil); if (Number.isFinite(t) && t > Date.now()) p.pausedUntil = t; else delete p.pausedUntil; }
  // Re-book the dose calls at the new times (and after any pause). A call-back inside the pause goes too;
  // one after it stays. "due" is a call waiting for the browser simulation (no phone keys).
  db.jobs = db.jobs.filter(j => !(j.pid === p.id && j.type === 'dose' && ['pending', 'due'].includes(j.status) && (!j.retry || (p.pausedUntil && j.at < p.pausedUntil))));
  if (!p.optedOut) activeSlots(p).forEach(slot => scheduleDose(p.id, slot));
  save();
  return { callTimes: p.callTimes ?? {}, hearingMode: Boolean(p.hearingMode), pausedUntil: p.pausedUntil ?? null };
}

// ---------- pharmacy: what was dispensed. A substitute changes how the calls describe the tablet ----------
export function pharmacyList(q) {
  const text = String(q ?? '').trim().toLowerCase();
  return db.patients.filter(p => !text || p.name.toLowerCase().includes(text) || String(p.phone).includes(text)).slice(0, 50)
    .map(p => ({ pid: p.id, name: p.name, phone: p.phone, doctor: p.doctor, savedAt: p.savedAt, medicines: p.plan.medicines.map(m => ({ id: m.id, name: m.name, strength: m.strength, qty: m.qty ?? 1, times: m.times, food: m.food, days: m.days, colour: m.colour, shape: m.shape, dispense: m.dispense ?? 'pending', ...(m.prescribedBrand && { prescribedBrand: m.prescribedBrand }) })) }));
}
export async function dispense(p, mid, b = {}) {
  const m = p.plan.medicines.find(x => x.id === mid) ?? p.plan.medicines[Number(String(mid).replace(/^m/, '')) - 1];
  if (!m) throw Object.assign(new Error('Unknown medicine'), { status: 404 });
  const state = ['given', 'substitute', 'not_available', 'pending'].includes(b.state) ? b.state : null;
  if (!state) throw Object.assign(new Error('state must be given, substitute, not_available or pending'), { status: 400 });
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  if (state === 'substitute') {
    const brand = str(b.brand, 40);
    if (!brand) throw Object.assign(new Error('Name the brand that was given'), { status: 400 });
    m.prescribedBrand ??= m.name;
    m.name = brand;
    if (b.colour) m.colour = str(b.colour, 12);
    if (b.shape) m.shape = str(b.shape, 12);
    await toFamily(p, `CareRing: the pharmacy gave ${brand}${m.colour ? ` (${m.colour}${m.shape ? ` ${m.shape}` : ''})` : ''} in place of ${m.prescribedBrand} for ${p.name}. Calls will describe the new tablet.`);
  }
  if (state === 'not_available') await toFamily(p, `CareRing: ${m.name} for ${p.name} was not available at the pharmacy${b.backInStock ? ` (back on ${str(b.backInStock, 20)})` : ''}. Please get it from another shop.`);
  m.dispense = state;
  save();
  return m;
}
