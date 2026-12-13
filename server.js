// CareRing server: serves public/, the AI and voice endpoints, and Plivo / Twilio webhooks. No framework.
// Run: npm start (reads .env). Every provider is optional; without keys the app runs on offline rules.
import net from 'node:net';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlan, answerDoubt, converse, llmName, translateForPatient, draftReport, cleanReport, REPORT_TYPES } from './llm.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { loadDenoise, setNoiseTuning, noiseTuning, denoiseWanted, cleanRecording } from './denoise.js';
import { tts, speak, stt, dictate, dictationReady, prewarm, voiceReady, voiceName, sttReady, sttName, audioPath, voiceProviders, setVoiceChoice, voiceChoice } from './voice.js';
import { placeCall, webhook, phoneReady, phoneProvider, liveCalls, attachStream, setIntroSource, setStreamMode } from './phone.js';
import { db, save, load, flush, reset, patient, savePrescription, recordCall, dueJobs, cleanEffects, answerTicket, callFailed, courseOver, summary, sendSummary, summaryDue, patientByToken, familyView, familyQuestion, ensureFamilyToken, setVars, sendFamilyLink, setCalls, saveReport, callReport, onPhone, ticketView, alertList, markAlert, savedAnswers, addSavedAnswer, deleteSavedAnswer, callList, callById, setCare, pharmacyList, dispense } from './store.js';
import { SLOTS, medsFor, fixDosing, spokenNumbers } from './public/core.js';
import { checkTerms, dictationTerms } from './public/medterms.js';

setIntroSource(() => db.intro ?? null);
loadDenoise(); // Quail model ready before the first call (downloads once on a fresh server)
await load(); // the saved state (Supabase, when set) must be in memory before the scheduler or any request runs
// A restart or deploy mid-call leaves its job "calling" for ever (the scheduler only picks up pending jobs):
// treat it as failed, which still books tomorrow's dose call.
for (const j of db.jobs.filter(j => j.status === 'calling')) callFailed(j, 'server restarted during the call');
setVoiceChoice(db.settings.voice); // allowed providers only (TTS_PROVIDERS)
setNoiseTuning(db.settings.noise); // Quail strength and the near-talker gate (Settings)
setStreamMode(() => process.env.PHONE_STREAM !== 'off' && db.settings.callMode !== 'turns'); // Settings: live conversation or turn by turn
// Render stops the old instance with SIGTERM on every deploy: write the latest state out first.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => flush().finally(() => process.exit(0)));

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 3000;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const LANGS = ['ta', 'hi', 'en'];

const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': type.startsWith('audio') ? 'public, max-age=86400' : 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
};
const fail = (status, message) => Object.assign(new Error(message), { status });

async function readBytes(req, limit) {
  const chunks = [];
  let n = 0;
  for await (const chunk of req) {
    n += chunk.length;
    if (n > limit) throw fail(413, 'body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw fail(413, 'body too large');
  }
  return raw;
}
const readJson = async req => JSON.parse((await readBody(req)) || '{}');

// The phone provider fetches call instructions from this base, so it must never come from a header a caller can set.
// It is PUBLIC_URL, Render's own address, or the Host that a tunnel agent on this same machine
// (cloudflared, ngrok) forwards: the tunnel's edge routes by Host, so it can't be faked through the tunnel,
// and requests from other machines (X-Forwarded-Host included) are ignored.
const TUNNEL_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(trycloudflare\.com|ngrok-free\.app|ngrok-free\.dev|ngrok\.app|ngrok\.io)$/i;
const allowedHost = h => TUNNEL_HOST.test(h) || String(process.env.ALLOWED_HOSTS ?? '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean).includes(h.toLowerCase());
const fromThisMachine = req => /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress ?? '');
let seenBase = null;
const publicBase = () => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '') || seenBase;

// The doctor's approved prescription, from the browser: validate everything before it is stored.
const MOBILE = /^[6-9]\d{9}$/;
// A family member can live abroad: an Indian mobile, or any number in E.164 (+1..., +44...).
const ANY_PHONE = v => MOBILE.test(v) || /^\+[1-9]\d{7,14}$/.test(v);
const cleanPhone = v => String(v ?? '').replace(/[\s()-]/g, '');
const IANA = z => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;
// Up to 3 family members (a son in Dubai, a daughter in Chennai): each with how they want updates and their time zone.
function cleanGuardians(list, str) {
  return (Array.isArray(list) ? list : []).slice(0, 3).map((g, i) => {
    const phone = cleanPhone(g?.phone), channel = ['sms', 'whatsapp', 'email'].includes(g?.channel) ? g.channel : 'sms';
    const email = EMAIL.test(String(g?.email ?? '').trim()) ? String(g.email).trim() : '';
    return { id: str(g?.id, 20) || `g${i + 1}`, name: str(g?.name) || 'Family', relation: str(g?.relation, 20), phone: ANY_PHONE(phone) ? phone : '', channel: channel === 'email' && !email ? 'sms' : channel, ...(email && { email }), timeZone: IANA(g?.timeZone) ? g.timeZone : 'Asia/Kolkata', status: 'invited' };
  }).filter(g => g.phone || g.email);
}
function cleanMedicine(m, i, str) {
  const sos = m.sos && typeof m.sos === 'object' ? { maxPerDay: Math.min(12, Math.max(1, Math.round(Number(m.sos.maxPerDay) || 1))), reason: str(m.sos.reason, 60) } : null;
  const qty = Number(m.qty);
  return {
    id: /^[A-Za-z0-9_-]{1,20}$/.test(String(m.id ?? '')) ? String(m.id) : `m${i + 1}`,
    name: str(m.name, 40), strength: str(m.strength, 20),
    times: sos ? [] : (m.times ?? []).filter(t => SLOTS.includes(t)), // "only when needed" has no call time
    food: ['before', 'after', 'any'].includes(m.food) ? m.food : 'any', days: Number(m.days) || 0, colour: str(m.colour, 12), shape: str(m.shape, 12),
    qty: Number.isFinite(qty) && qty >= 0.5 && qty <= 10 ? Math.round(qty * 2) / 2 : 1, // tablets per dose, halves allowed
    sos, critical: m.critical === true, dispense: 'pending',
  };
}
function checkPrescription(b) {
  const p = b?.patient ?? {}, meds = b?.plan?.medicines;
  const askLang = !['ta', 'hi', 'en'].includes(p.lang); // no language chosen in the form: the first call asks which one
  if (!String(p.name ?? '').trim() || !MOBILE.test(String(p.phone)) || !Array.isArray(meds) || !meds.length) throw fail(400, 'Patient name, a 10-digit mobile and at least one medicine are needed.');
  const str = (v, n = 60) => String(v ?? '').trim().slice(0, n);
  // guardians[] (the new form) or the single family contact (the old form): both are kept in step.
  const old = { name: str(p.family?.name) || 'Family', relation: str(p.family?.relation, 20), phone: ANY_PHONE(cleanPhone(p.family?.phone)) ? cleanPhone(p.family?.phone) : '' };
  const guardians = cleanGuardians(p.guardians, str);
  if (!guardians.length && old.phone) guardians.push({ id: 'g1', ...old, channel: 'sms', timeZone: 'Asia/Kolkata', status: 'invited' });
  const family = guardians[0] ? { name: guardians[0].name, relation: guardians[0].relation, phone: guardians[0].phone } : old;
  return {
    ...(p.id && { pid: str(p.id, 20) }), // re-saving a patient who shares a phone with someone else
    name: str(p.name), age: Number(p.age) || '', phone: String(p.phone), lang: askLang ? 'ta' : p.lang, langConfirmed: !askLang, askLang, gender: p.gender === 'M' ? 'M' : 'F', doctor: db.settings.doctorName || 'Dr. Meena',
    family, guardians,
    town: str(p.town, 40), conditions: str(p.conditions, 120), diagnosis: str(p.diagnosis, 120), advice: str(p.advice, 300), followUp: str(p.followUp, 40),
    hearingMode: p.hearingMode === true,
    consent: { visit: p.consent?.visit ? { at: Date.now(), by: db.settings.doctorName || 'Dr. Meena' } : null, voice: 'pending', limits: (p.consent?.limits ?? []).filter(x => x === 'no_family_updates') },
    plan: {
      medicines: meds.slice(0, 12).map((m, i) => cleanMedicine(m, i, str)),
      warnings: (b.plan.warnings ?? []).slice(0, 8).map(w => str(w, 40)).filter(Boolean),
    },
    transcript: str(b.transcript, 3000),
    explainCall: b.explainCall !== false, // false: the doctor already explained in the clinic, only dose calls
  };
}

// Place a real call for a scheduled job or a "call now". Returns an error message or null.
const CALL_TITLE = { explain: 'Explain call', answer: "Doctor's answer call", report: 'Report call' };
async function callNow(pid, type, slot, retry, jobId, answer = null) {
  const p = patient(pid);
  if (!p) return 'unknown patient';
  if (!phoneReady()) return 'Phone keys not set (Plivo or Twilio): use the browser simulation';
  const base = publicBase();
  if (!base) return 'The phone provider cannot reach this laptop: set PUBLIC_URL to your tunnel address';
  const title = `${CALL_TITLE[answer?.report ? 'report' : type] ?? `${slot} dose call`}${retry ? ' (retry)' : ''}`;
  try {
    const who = { ...p, doctor: db.settings.doctorName || p.doctor, clinic: db.settings.clinicName || '' }; // the names in Settings now, not at the time of the prescription
    await placeCall(base, { p: who, type, slot, retry, answer, intro: db.settings.introAt ?? null }, x => recordCall({ pid, type, slot, retry, title, lines: x.lines, outcome: x.end, effects: x.effects, channel: x.stream ? 'phone (streamed)' : 'phone', jobId, stats: x.stats, durationS: x.durationS, identity: x.identity, lang: x.s?.p?.lang }));
    return null;
  } catch (e) { console.warn(`call failed: ${e.message}`); return e.message; }
}

// Scheduler: every 5 s, place calls whose time has come. Without phone keys they wait as "due" for the browser simulation.
setInterval(async () => {
  if (summaryDue()) await sendSummary().catch(e => console.warn(`summary not sent: ${e.message}`));
  for (const j of dueJobs()) {
    if (courseOver(j)) { j.status = 'done'; j.error = 'course finished'; save(); continue; }
    if (patient(j.pid)?.optedOut) { j.status = 'done'; j.error = 'patient asked not to be called'; save(); continue; } // booked before the tablets ran out
    if (j.type === 'dose' && (patient(j.pid)?.pausedUntil ?? 0) > j.at) { j.status = 'done'; j.error = 'calls paused'; save(); continue; } // booked before the pause
    if (!phoneReady()) { if (j.status !== 'due') { j.status = 'due'; save(); } continue; }
    j.status = 'calling'; save();
    const err = await callNow(j.pid, j.type, j.slot, j.retry, j.id, j.answer);
    if (err) callFailed(j, err);
  }
}, 5000).unref();

const AI = {
  '/api/converse': b => converse({ patient: b.patient ?? {}, plan: b.plan ?? {}, goal: String(b.goal ?? '').slice(0, 600), history: (Array.isArray(b.history) ? b.history : []).slice(-8).map(h => ({ who: h.who === 'agent' ? 'agent' : 'patient', text: String(h.text ?? '').slice(0, 300) })), utterance: String(b.utterance ?? '').slice(0, 500) }),
  '/api/parse': b => parsePlan(String(b.text ?? '').slice(0, 5000)), '/api/doubt': b => answerDoubt({ patient: b.patient ?? {}, plan: b.plan ?? {}, question: String(b.question ?? '').slice(0, 1000) }) };

// Routes that spend API credits get a per-visitor budget, so a public demo link can't be drained.
// shortcut: in-memory and per instance; move to a shared store if this ever runs on several servers.
const PAID = new Set(['/api/summary/send', '/api/converse', '/api/parse', '/api/doubt', '/api/tts', '/api/stt', '/api/prewarm', '/api/calls/now', '/api/calls/report', '/api/tickets/answer']);
const BUDGET = 300, WINDOW_MS = 10 * 60_000, hits = new Map();
function overBudget(req, now = Date.now()) {
  // The proxy in front (Render, Cloudflare) appends the real client address last.
  const ip = String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim() || req.socket.remoteAddress;
  if (hits.size > 10_000) hits.clear();
  const h = hits.get(ip);
  if (!h || now - h.since > WINDOW_MS) { hits.set(ip, { since: now, n: 1 }); return false; }
  return ++h.n > BUDGET;
}

// Optional clinic PIN (CLINIC_PIN): patient data stays behind it. The phone provider's webhooks and the
// audio it fetches are outside it (they are checked by signature and unguessable ids instead).
const PIN = process.env.CLINIC_PIN ? String(process.env.CLINIC_PIN) : '';
const pinToken = () => createHmac('sha256', PIN).update('carering-clinic').digest('hex');
const OPEN = /^\/(?:|api\/config|api\/login|login(?:\.html)?|tts\/.*|(?:twilio|plivo)\/.*|api\/family\/[A-Za-z0-9_-]+(?:\/question)?|family\/[A-Za-z0-9_-]{20,40}\/?|v2\/?|v2\/index\.html|v2\/[\w/-]+\.(?:js|css)|core\.js)$/; // family links carry their own token; the v2 landing page, sign-in and family page need the v2 files (code only, no data)
function signedIn(req) {
  if (!PIN) return true;
  const got = /(?:^|;\s*)cr_pin=([0-9a-f]{64})/.exec(String(req.headers.cookie ?? ''))?.[1] ?? '';
  const want = pinToken();
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
const LOGIN_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CareRing clinic sign-in</title>
<style>body{font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f4f7f6;color:#10221f}form{background:#fff;padding:28px;border-radius:12px;box-shadow:0 2px 12px #0001;display:grid;gap:12px;width:min(320px,90vw)}input,button{font:inherit;padding:10px 12px;border-radius:8px;border:1px solid #b9c7c3}button{background:#0f766e;color:#fff;border:0;font-weight:600}p{margin:0;color:#b42318;min-height:1.2em}</style>
<form method="post" action="/api/login"><input type="hidden" name="next" value="__NEXT__"><b>CareRing clinic</b><label>Clinic PIN <input name="pin" type="password" inputmode="numeric" autocomplete="current-password" required autofocus style="width:100%"></label><p>__ERR__</p><button>Sign in</button></form>`;

const htmlAttr = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const loginPage = (err, next) => LOGIN_PAGE.replace('__ERR__', err).replace('__NEXT__', htmlAttr(/^\/(?![\/\\])/.test(next) ? next : '/'));

async function route(req, res, url) {
  const { pathname } = url;
  if (pathname === '/api/login' && req.method === 'POST') {
    const form = new URLSearchParams(await readBody(req)), pin = form.get('pin') ?? '';
    const next = /^\/(?![\/\\])[\w\-./?=&%]*$/.test(form.get('next') ?? '') ? form.get('next') : '/'; // same site only (never //evil.com)
    const ok = PIN && pin.length === PIN.length && timingSafeEqual(Buffer.from(pin), Buffer.from(PIN));
    if (!ok) { res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' }); return res.end(loginPage('Wrong PIN', next)); }
    res.writeHead(303, { location: next, 'set-cookie': `cr_pin=${pinToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${process.env.RENDER ? '; Secure' : ''}` });
    return res.end();
  }
  // A shared report link (/r/<id>) and its data are readable by anyone holding the link; calling the patient is not.
  const reportLink = req.method === 'GET' && /^\/(?:r|api\/reports)\/[\w-]{16}$/.test(pathname);
  if (!signedIn(req) && !OPEN.test(pathname) && !reportLink) {
    if (pathname.startsWith('/api/')) return send(res, 401, { error: 'sign_in' });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(loginPage('', `${pathname}${url.search}`));
  }
  if (req.method === 'POST' && (PAID.has(pathname) || pathname.startsWith('/api/reports')) && overBudget(req)) return send(res, 429, { error: 'Too many requests. Please wait a few minutes.' });
  const host = String(req.headers.host ?? '');
  if (fromThisMachine(req) && allowedHost(host)) seenBase = `https://${host}`;
  const config = () => ({ voice: voiceReady(), voiceName: voiceName(), voices: voiceProviders(), voiceFirst: voiceChoice(), stt: sttReady(), sttName: sttName(), stream: phoneProvider() === 'Plivo' && process.env.PHONE_STREAM !== 'off', noiseFilter: denoiseWanted(), noise: noiseTuning(), dictation: dictationReady() ? 'Deepgram Nova-3 Medical' : null, llm: llmName(), phone: phoneReady(), provider: phoneReady() ? phoneProvider() : null, sms: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM) });
  if (req.method === 'GET' && pathname === '/api/config') return send(res, 200, config());
  if (req.method === 'GET' && pathname === '/api/state') {
    return send(res, 200, { config: config(), settings: db.settings, reports: (db.reports ?? []).slice(0, 50).map(r => ({ id: r.id, title: r.title, type: r.type, patient: r.patient.name, department: r.department, doctor: r.doctor, at: r.at, call: r.call ? true : undefined })), patients: db.patients, calls: db.calls.slice(0, 30), doses: db.doses, tickets: db.tickets.map(t => ticketView(t)), alerts: alertList(), savedAnswers: savedAnswers(), messages: db.messages.slice(0, 20), jobs: db.jobs.filter(j => j.status !== 'done').sort((a, b) => a.at - b.at).slice(0, 30), live: liveCalls(), summary: summary() });
  }
  if (req.method === 'POST' && pathname === '/api/prescriptions') {
    const result = await savePrescription(checkPrescription(await readJson(req)));
    const p = patient(result.pid), base = publicBase();
    const family = p && !result.replaced ? await sendFamilyLink(p, base && `${base}/family/${p.familyToken}`) : null; // once, not on every edit
    return send(res, 200, { ...result, family });
  }

  // ----- family dashboard: private link per patient, no login (the token is the key) -----
  const fam = pathname.match(/^\/api\/family\/([A-Za-z0-9_-]{20,40})(\/question)?$/);
  if (fam) {
    const p = patientByToken(fam[1]);
    if (!p) return send(res, 404, { error: 'This link is not valid any more. Ask the clinic for a new one.' });
    if (req.method === 'GET' && !fam[2]) return send(res, 200, familyView(p));
    if (req.method === 'POST' && fam[2]) { if (overBudget(req)) return send(res, 429, { error: 'Too many requests. Please wait a few minutes.' }); return send(res, 200, familyQuestion(p, (await readJson(req)).question)); }
    return send(res, 405, { error: 'method' });
  }
  // The clinic gets (or creates) a patient's family link to share.
  const link = pathname.match(/^\/api\/patients\/(\d{10}(?:-\d{1,2})?)\/family-link$/);
  if (link && req.method === 'POST') {
    const p = patient(link[1]);
    if (!p) return send(res, 404, { error: 'unknown patient' });
    const token = ensureFamilyToken(p), base = publicBase();
    return send(res, 200, { token, api: `/api/family/${token}`, url: base ? `${base}/family/${token}` : `/family/${token}` });
  }
  // The doctor's own notes for a patient's calls (next visit, how to address them, a reminder): fill the prompt's slot.
  const vars = pathname.match(/^\/api\/patients\/(\d{10}(?:-\d{1,2})?)\/vars$/);
  if (vars && req.method === 'POST') {
    const p = patient(vars[1]);
    if (!p) return send(res, 404, { error: 'unknown patient' });
    return send(res, 200, { vars: setVars(p, (await readJson(req)).vars) });
  }
  // On a hosted server without CLINIC_PIN, anyone with the link could change the doctor's number or the voice patients
  // hear: those stay read-only until a PIN is set.
  if (process.env.RENDER && !PIN && ((req.method === 'POST' && ['/api/settings', '/api/intro'].includes(pathname)) || (req.method === 'DELETE' && pathname === '/api/intro') || /^\/api\/patients\/\d{10}(?:-\d{1,2})?\/calls$/.test(pathname))) return send(res, 403, { error: 'Set CLINIC_PIN on the server to change settings' });
  const callsRoute = pathname.match(/^\/api\/patients\/(\d{10}(?:-\d{1,2})?)\/calls$/);
  if (callsRoute && req.method === 'POST') { const p = patient(callsRoute[1]); if (!p) return send(res, 404, { error: 'unknown patient' }); return send(res, 200, setCalls(p, (await readJson(req)).enabled === true)); }
  // ----- the doctor's queue and records (api-contract.md) -----
  const alertRoute = pathname.match(/^\/api\/alerts\/([a-z0-9]{4,12})\/(seen|handle)$/);
  if (alertRoute && req.method === 'POST') { const b = await readJson(req); return send(res, 200, markAlert(alertRoute[1], alertRoute[2] === 'handle' ? 'handled' : 'seen', b.note)); }
  if (pathname === '/api/saved-answers') {
    if (req.method === 'GET') return send(res, 200, savedAnswers());
    if (req.method === 'POST') return send(res, 200, addSavedAnswer(await readJson(req)));
  }
  const savedRoute = pathname.match(/^\/api\/saved-answers\/([a-z0-9]{4,12})$/);
  if (savedRoute && req.method === 'DELETE') return send(res, 200, deleteSavedAnswer(savedRoute[1]));
  if (req.method === 'GET' && pathname === '/api/calls') { const q = url.searchParams; return send(res, 200, callList({ pid: q.get('pid'), q: q.get('q'), type: q.get('type'), before: q.get('before'), limit: q.get('limit') })); }
  const callRoute = pathname.match(/^\/api\/calls\/([a-z0-9]{4,12})$/);
  if (callRoute && req.method === 'GET') { const c = callById(callRoute[1]); return c ? send(res, 200, c) : send(res, 404, { error: 'unknown call' }); }
  if (req.method === 'GET' && pathname === '/api/patients/lookup') { // every patient on one mobile (shared phones)
    const phone = String(url.searchParams.get('phone') ?? '');
    if (!MOBILE.test(phone)) return send(res, 400, { error: 'A 10-digit mobile is needed' });
    return send(res, 200, { patients: onPhone(phone).map(p => ({ id: p.id, name: p.name, age: p.age, lastPrescription: { medicines: p.plan.medicines, approvedAt: p.savedAt } })) });
  }
  const careRoute = pathname.match(/^\/api\/patients\/(\d{10}(?:-\d{1,2})?)\/care$/);
  if (careRoute && req.method === 'POST') { const p = patient(careRoute[1]); if (!p) return send(res, 404, { error: 'unknown patient' }); return send(res, 200, setCare(p, await readJson(req))); }
  if (req.method === 'GET' && pathname === '/api/pharmacy') return send(res, 200, { prescriptions: pharmacyList(url.searchParams.get('q')) });
  const dispRoute = pathname.match(/^\/api\/patients\/(\d{10}(?:-\d{1,2})?)\/medicines\/([A-Za-z0-9_-]{1,20})\/dispense$/);
  if (dispRoute && req.method === 'POST') { const p = patient(dispRoute[1]); if (!p) return send(res, 404, { error: 'unknown patient' }); return send(res, 200, await dispense(p, dispRoute[2], await readJson(req))); }
  if (req.method === 'POST' && pathname === '/api/settings') {
    const b = await readJson(req); // only the numbers that were sent change
    for (const [key, who] of [['pharmacyPhone', 'Pharmacy'], ['doctorPhone', 'Doctor']]) {
      if (!(key in b)) continue;
      const v = String(b[key] ?? '').trim();
      if (v && !MOBILE.test(v)) return send(res, 400, { error: `${who} number must be a 10-digit mobile` });
      db.settings[key] = v;
    }
    if ('doctorName' in b) db.settings.doctorName = String(b.doctorName ?? '').trim().slice(0, 40);
    if ('clinicName' in b) db.settings.clinicName = String(b.clinicName ?? '').trim().slice(0, 60);
    if (['cartesia', 'sarvam', 'elevenlabs'].includes(b.voice)) { db.settings.voice = b.voice; setVoiceChoice(b.voice); }
    if (b.noise && typeof b.noise === 'object') db.settings.noise = setNoiseTuning({ ...noiseTuning(), ...b.noise }); // next call uses it
    if (['turns', 'live'].includes(b.callMode)) db.settings.callMode = b.callMode;
    if ('replyWithinHours' in b) db.settings.replyWithinHours = Math.min(72, Math.max(1, Number(b.replyWithinHours) || 8));
    if ('covering' in b) { const c = b.covering; if (c && (c.phone ? !MOBILE.test(String(c.phone)) : false)) return send(res, 400, { error: 'Covering doctor number must be a 10-digit mobile' }); db.settings.covering = c?.name ? { name: String(c.name).trim().slice(0, 40), phone: String(c.phone ?? '') } : null; }
    save();
    return send(res, 200, db.settings);
  }
  if (req.method === 'POST' && pathname === '/api/summary/send') {
    if (!db.settings.doctorPhone) return send(res, 400, { error: 'Add your mobile number first' });
    return send(res, 200, await sendSummary());
  }
  // The doctor's recorded voice intro (16 kHz WAV from the browser), played at the start of every explain call.
  // Kept in the state, not on disk, so it survives restarts on hosts with Supabase.
  if (pathname === '/api/intro' && req.method === 'POST') {
    const wav = await readBytes(req, 600_000); // about 18 s
    if (wav.length < 8_000 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return send(res, 400, { error: 'Recording too short or not a WAV file' });
    db.intro = wav.toString('base64');
    db.settings.introAt = Date.now(); save();
    return send(res, 200, { introAt: db.settings.introAt });
  }
  if (pathname === '/api/intro' && req.method === 'DELETE') { delete db.intro; delete db.settings.introAt; save(); return send(res, 200, { ok: true }); }
  if (req.method === 'GET' && pathname === '/intro.wav') return db.intro ? send(res, 200, Buffer.from(db.intro, 'base64'), 'audio/wav') : send(res, 404, 'not found', 'text/plain');
  if (req.method === 'POST' && pathname === '/api/calls/now') {
    const b = await readJson(req);
    if (!['explain', 'dose'].includes(b.type) || (b.type === 'dose' && !SLOTS.includes(b.slot))) return send(res, 400, { error: 'bad call type' });
    if (b.type === 'dose' && !medsFor(patient(String(b.pid)), b.slot).length) return send(res, 400, { error: 'Every tablet at this time has finished its course' });
    const err = await callNow(String(b.pid), b.type, b.slot ?? null, false, null);
    return err ? send(res, 400, { error: err }) : send(res, 200, { ok: true });
  }
  if (req.method === 'POST' && pathname === '/api/calls/report') { // a call played in the browser simulation
    const b = await readJson(req);
    if (!patient(String(b.pid))) return send(res, 400, { error: 'unknown patient' });
    const effects = cleanEffects(b.effects);
    const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 80).map(l => ({ who: String(l.who), text: String(l.text).slice(0, 400), en: l.en ? String(l.en).slice(0, 400) : undefined, intent: l.intent ? String(l.intent) : undefined }));
    await recordCall({ pid: String(b.pid), type: ['explain', 'doubt', 'answer'].includes(b.type) ? b.type : 'dose', slot: SLOTS.includes(b.slot) ? b.slot : null, retry: Boolean(b.retry), title: String(b.title ?? '').slice(0, 80), lines, outcome: String(b.outcome ?? '').slice(0, 120), effects, channel: 'simulator', jobId: b.jobId ? String(b.jobId) : null });
    return send(res, 200, { ok: true });
  }
  if (req.method === 'POST' && pathname === '/api/tickets/answer') {
    // No answer: just mark the doubt answered (handled in clinic).
    // An answer, step 1: put it into the patient's language and show the doctor what the patient will hear.
    // Step 2 (approved): the doctor accepted exactly that text, so it is phoned back.
    const b = await readJson(req);
    const t = b.id ? db.tickets.find(x => x.id === String(b.id)) : db.tickets[Number(b.index)];
    if (!t) return send(res, 404, { error: 'unknown doubt' });
    const text = String(b.answer ?? '').trim().slice(0, 600);
    if (!text) { t.status = 'answered'; save(); return send(res, 200, { ok: true }); }
    const p = patient(t.pid);
    if (!p) return send(res, 400, { error: 'unknown patient' });
    if (b.approved) {
      const spoken = String(b.said?.text ?? '').trim().slice(0, 600);
      const said = spoken && ['ta', 'hi', 'en'].includes(b.said.lang) ? { text: spoken, en: String(b.said.en ?? '').trim().slice(0, 600) || text, lang: b.said.lang } : { text, en: text, lang: 'en' };
      answerTicket(t, { ...said, doctorText: text });
      return send(res, 200, { ok: true });
    }
    let said;
    try { said = await translateForPatient({ patient: p, text }); } catch (e) {
      console.warn(`answer translation unavailable, the call speaks English (${e.message})`);
      said = { text, en: text, lang: 'en', source: 'doctor (not translated)' };
    }
    return send(res, 200, { said });
  }
  // ----- medical reports: the doctor dictates, checks the draft, approves; the patient gets a link and a call -----
  if (req.method === 'POST' && pathname === '/api/reports/draft') {
    const b = await readJson(req);
    const text = String(b.text ?? '').trim().slice(0, 12_000);
    if (!text) return send(res, 400, { error: 'Nothing dictated yet' });
    const type = b.type in REPORT_TYPES ? b.type : 'auto';
    const { text: fixed, suggestions } = checkTerms(text); // spine levels written properly; close matches as hints
    const sure = suggestions.filter(x => x.sure).map(x => ({ heard: x.heard, corrected: x.suggestion, why: 'spine level' }));
    let report;
    try { report = await draftReport({ text: fixed, type, suggestions: suggestions.filter(x => !x.sure) }); } catch (e) {
      console.warn(`report draft: AI unavailable, offline layout (${e.message})`);
      const [findings, impression = ''] = fixed.split(/\bimpression\s*[:\-]?\s*/i);
      report = { ...cleanReport({ type, sections: [{ heading: 'Findings', body: findings.trim() }], impression: impression.trim() }, type), source: 'offline rules' };
    }
    report.corrections = [...sure, ...report.corrections];
    return send(res, 200, { report, suggestions: suggestions.filter(x => !x.sure), dictation: text });
  }
  if (req.method === 'POST' && pathname === '/api/reports') {
    const b = await readJson(req);
    const r = cleanReport({ ...b, patient_name: b.patient?.name, age: Number(b.patient?.age), sex: b.patient?.sex, patient_summary: b.patientSummary }, b.type);
    if (!r.sections.length && !r.results.length && !r.impression) return send(res, 400, { error: 'The report is empty' });
    const phone = String(b.patient?.phone ?? '');
    if (phone && !MOBILE.test(phone)) return send(res, 400, { error: "The patient's number must be a 10-digit mobile" });
    const rec = { ...r, patient: { ...r.patient, phone }, doctor: String(b.doctor ?? '').trim().slice(0, 60) || 'The doctor', department: String(b.department ?? '').trim().slice(0, 40), dictation: String(b.dictation ?? '').slice(0, 12_000), source: String(b.source ?? '').slice(0, 60) };
    return send(res, 200, await saveReport(rec, publicBase() || `http://${host}`));
  }
  const rep = pathname.match(/^\/api\/reports\/([\w-]{16})(\/call)?$/);
  if (rep) {
    const rec = db.reports.find(x => x.id === rep[1]);
    if (!rec) return send(res, 404, { error: 'No such report' });
    // Anyone with the link reads this: the report, not the patient's number or the raw dictation.
    if (req.method === 'GET' && !rep[2]) return send(res, 200, { ...rec, patient: { name: rec.patient.name, age: rec.patient.age, sex: rec.patient.sex }, dictation: undefined, linked: Boolean(rec.pid) });
    if (req.method !== 'POST' || !rep[2]) return send(res, 405, { error: 'method' });
    // Phone the patient the plain-language summary: step 1 shows the doctor the translation, step 2 (approved) calls.
    const p = rec.pid && patient(rec.pid), b = await readJson(req);
    if (!p) return send(res, 400, { error: 'Calls go only to patients already in CareRing (same mobile number)' });
    const summary = String(b.summary ?? rec.patientSummary).trim().slice(0, 600);
    if (!summary) return send(res, 400, { error: 'Write the summary for the patient first' });
    if (b.approved) {
      const spoken = String(b.said?.text ?? '').trim().slice(0, 600);
      rec.patientSummary = summary;
      callReport(rec, spoken && ['ta', 'hi'].includes(b.said.lang) ? { text: spoken, en: String(b.said.en ?? '').slice(0, 600) || summary, lang: b.said.lang } : { text: summary, en: summary, lang: 'en' });
      return send(res, 200, { ok: true });
    }
    try { return send(res, 200, { said: await translateForPatient({ patient: p, text: summary }) }); } catch (e) {
      console.warn(`report summary translation unavailable, the call speaks English (${e.message})`);
      return send(res, 200, { said: { text: summary, en: summary, lang: 'en', source: 'doctor (not translated)' } });
    }
  }
  if (req.method === 'GET' && /^\/r\/[\w-]{16}$/.test(pathname)) return send(res, 200, await readFile(path.join(ROOT, 'v2', 'index.html')), TYPES['.html']); // the v2 public report view

  if (req.method === 'POST' && pathname === '/api/reset') {
    // On the shared hosted demo (Render sets RENDER), Reset clears only the patients this browser added.
    const { pids } = await readJson(req);
    reset(process.env.RENDER ? (Array.isArray(pids) ? pids.slice(0, 200) : []) : undefined);
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST' && AI[pathname]) {
    const body = await readJson(req);
    try {
      return send(res, 200, await AI[pathname](body));
    } catch (e) {
      console.warn(`${pathname}: AI unavailable, browser falls back to rules (${e.message})`);
      return send(res, 503, { error: 'ai_unavailable' });
    }
  }

  if (req.method === 'POST' && pathname === '/api/tts') {
    const { text, lang, provider } = await readJson(req); // provider: only for the compare button, no fallback then
    if (!voiceReady() || typeof text !== 'string' || !text || text.length > 800 || !LANGS.includes(lang) || (provider && !voiceProviders()[provider])) return send(res, 400, { error: 'bad tts request' });
    try { return send(res, 200, await speak(text, lang, provider)); } catch (e) { console.warn(e.message); return send(res, 502, { error: 'tts_failed' }); }
  }
  if (req.method === 'POST' && pathname === '/api/stt') {
    const lang = url.searchParams.get('lang'), only = url.searchParams.get('provider') || undefined;
    const ctx = url.searchParams.get('ctx'), terms = String(url.searchParams.get('terms') ?? '').split('|').map(t => t.trim()).filter(Boolean).slice(0, 50);
    const nova = Boolean(ctx) && dictationReady() && !only; // a doctor's dictation: Deepgram Nova (batch, most accurate)
    if ((!voiceReady() && !nova) || ![...LANGS, 'auto'].includes(lang) || (only && !voiceProviders()[only])) return send(res, 400, { error: 'speech-to-text key not set' });
    const audio = await readBytes(req, ctx ? 8_000_000 : 2_000_000); // a dictation can run ~4 minutes of 16 kHz WAV; a call turn ~60 s
    // Domain words to expect: a dictation's medical terms (ctx = rx or a report kind), or a call's tablet names (terms).
    try {
      let out = null;
      // Quail before Nova is off by default: measured on spoken prescriptions it lowered Nova's accuracy (10/10 -> 9/10
      // medicine names with a second voice and a fan; 9/10 -> 8/10 when very noisy). DICTATION_NOISE_FILTER=on turns it on.
      if (nova) try { const clean = process.env.DICTATION_NOISE_FILTER === 'on' ? await cleanRecording(audio) : { audio, cleaned: false }; out = { ...await dictate(clean.audio, [...dictationTerms(ctx), ...terms, 'son', 'daughter', 'mobile']), noiseFilter: clean.cleaned }; } catch (e) { console.warn(`${e.message}; falling back`); }
      out ??= await stt(audio, lang, 'audio/wav', { only, keyterms: ctx ? dictationTerms(ctx) : terms });
      if (!ctx) return send(res, 200, out);
      const plain = String(out.transcript ?? '').replace(/\((\d{3})\)\s?(\d{3})-(\d{4})/g, '$1$2$3').replace(/\bSun (?=[A-Z][a-z]+)/g, 'Son '); // Indian mobiles, not US format; "son Karthik"
      const text = fixDosing(spokenNumbers(plain)); // numbers and dose shorthand as a doctor writes them
      return send(res, 200, { ...out, transcript: ctx === 'rx' ? text : checkTerms(text).text }); // reports: spine levels too (L4-L5)
    } catch (e) { console.warn(e.message); return send(res, 400, { error: 'stt_failed' }); }
  }
  if (req.method === 'POST' && pathname === '/api/prewarm') {
    const { texts, lang } = await readJson(req);
    if (voiceReady() && Array.isArray(texts) && LANGS.includes(lang)) {
      prewarm(texts.filter(t => typeof t === 'string' && t && t.length <= 800).slice(0, 60), lang).catch(e => console.warn(e.message));
    }
    return send(res, 202, { ok: true });
  }
  if (req.method === 'GET' && pathname.startsWith('/tts/')) {
    const file = audioPath(pathname.slice(5).replace(/\.mp3$/, ''));
    if (!file) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, await readFile(file), 'audio/mpeg');
  }

  const hook = pathname.match(/^\/(twilio|plivo)\/(voice|gather|status)$/);
  if (req.method === 'POST' && hook) {
    const raw = await readBody(req);
    const params = Object.fromEntries(new URLSearchParams(raw));
    const [status, type, body] = await webhook(hook[2], url.searchParams.get('id'), req.url, raw, req.headers);
    const heard = params.SpeechResult || params.Speech;
    console.log(`${hook[1]} ${hook[2]} -> ${status}`, [params.CallStatus, params.HangupCauseName, params.Digits && `digits ${params.Digits}`, heard && `heard "${heard}"`].filter(Boolean).join(', '));
    return send(res, status, body, type);
  }

  if (req.method !== 'GET') return send(res, 405, { error: 'method' });
  // A guardian's private link (texted by sendFamilyLink) opens the v2 family view; its data comes from /api/family/:token.
  if (/^\/family\/[A-Za-z0-9_-]{20,40}\/?$/.test(pathname)) return send(res, 200, await readFile(path.join(ROOT, 'v2', 'index.html')), TYPES['.html']);
  // The app is public/v2: '/' and '/v2/' both open it. A folder serves its index.html.
  const file = path.join(ROOT, path.normalize(decodeURIComponent(pathname === '/' ? '/v2/index.html' : pathname.endsWith('/') ? `${pathname}index.html` : pathname)));
  if (!file.startsWith(ROOT + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
  send(res, 200, await readFile(file), TYPES[path.extname(file)] ?? 'application/octet-stream');
}

const server = http.createServer(async (req, res) => {
  try {
    await route(req, res, new URL(req.url, 'http://localhost'));
  } catch (e) {
    if (e.code === 'ENOENT') return send(res, 404, 'not found', 'text/plain');
    if (!e.status) console.warn(`${req.method} ${req.url}: ${e.stack}`);
    send(res, e.status ?? 400, { error: e.status ? e.message : 'bad request' });
  }
});

// Plivo's bidirectional audio stream for a call we placed (phone.js attachStream). The per-call id is an
// unguessable UUID that only Plivo received in the answer XML; anything else is refused before the upgrade.
const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
function proxyUpgrade(req, socket, head, target) {
  const t = new URL(target);
  const up = net.connect(Number(t.port) || 80, t.hostname, () => {
    up.setNoDelay(true); socket.setNoDelay(true);
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    if (head?.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  const end = () => { up.destroy(); socket.destroy(); };
  up.on('error', end); socket.on('error', end);
}
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  const id = url.searchParams.get('id') ?? '';
  // QUAIL_PROXY (testing only): /quail is passed on to a Quail service on this machine, so it can be reached
  // through the app's own tunnel. The Quail service checks its own token.
  if (url.pathname === '/quail' && process.env.QUAIL_PROXY) return proxyUpgrade(req, socket, head, process.env.QUAIL_PROXY);
  if (url.pathname !== '/plivo/stream' || !/^[0-9a-f-]{36}$/.test(id)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => { if (!attachStream(id, ws)) ws.close(1008, 'unknown call'); });
});

server.listen(PORT, () => {
  console.log(`CareRing on http://localhost:${PORT}`);
  console.log(`  voice: ${voiceName() ?? 'browser'} | speech-to-text: ${sttName() ?? 'browser'} | LLM: ${llmName() ?? 'offline rules'} | real calls: ${phoneReady() ? `${phoneProvider()}${phoneProvider() === 'Plivo' && process.env.PHONE_STREAM !== 'off' ? ' (streamed audio)' : ''}` : 'off'}${PIN ? ' | clinic PIN on' : ''}`);
});
