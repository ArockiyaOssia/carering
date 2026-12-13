// CareRing server: serves public/, the AI and voice endpoints, and Plivo / Twilio webhooks. No framework.
// Run: npm start (reads .env). Every provider is optional; without keys the app runs on offline rules.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlan, answerDoubt, converse, llmName, translateForPatient, draftReport, cleanReport, REPORT_TYPES } from './llm.js';
import { speak, stt, prewarm, voiceReady, voiceProviders, setVoiceChoice, voiceChoice, audioPath } from './voice.js';
import { placeCall, webhook, phoneReady, phoneProvider, liveCalls } from './phone.js';
import { db, save, load, flush, reset, patient, savePrescription, recordCall, dueJobs, cleanEffects, answerTicket, callFailed, saveReport, callReport } from './store.js';
import { SLOTS, fixDosing, spokenNumbers } from './public/core.js';
import { checkTerms, dictationTerms } from './public/medterms.js';
import { attachStreams } from './stream.js';

await load(); // the saved state (Supabase, when set) must be in memory before the scheduler or any request runs
setVoiceChoice(db.settings.voice);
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
function checkPrescription(b) {
  const p = b?.patient ?? {}, meds = b?.plan?.medicines;
  if (!String(p.name ?? '').trim() || !MOBILE.test(String(p.phone)) || !LANGS.includes(p.lang) || !Array.isArray(meds) || !meds.length) throw fail(400, 'Patient name, a 10-digit mobile, the language and at least one medicine are needed.');
  const str = (v, n = 60) => String(v ?? '').trim().slice(0, n);
  return {
    name: str(p.name), age: Number(p.age) || '', phone: String(p.phone), lang: p.lang, gender: p.gender === 'M' ? 'M' : 'F', doctor: db.settings.doctorName || 'Dr. Meena',
    family: { name: str(p.family?.name) || 'Family', relation: str(p.family?.relation, 20), phone: MOBILE.test(String(p.family?.phone)) ? String(p.family.phone) : '' },
    plan: {
      medicines: meds.slice(0, 12).map(m => ({ name: str(m.name, 40), strength: str(m.strength, 20), times: (m.times ?? []).filter(t => SLOTS.includes(t)), food: ['before', 'after', 'any'].includes(m.food) ? m.food : 'any', days: Number(m.days) || 0, colour: str(m.colour, 12), shape: str(m.shape, 12) })),
      warnings: (b.plan.warnings ?? []).slice(0, 8).map(w => str(w, 40)).filter(Boolean),
    },
    transcript: str(b.transcript, 3000),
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
    await placeCall(base, { p, type, slot, retry, answer, live: db.settings.callMode === 'live' }, x => recordCall({ pid, type, slot, retry, title, lines: x.lines, outcome: x.end, effects: x.effects, channel: 'phone', jobId }));
    return null;
  } catch (e) { console.warn(`call failed: ${e.message}`); return e.message; }
}

// Scheduler: every 5 s, place calls whose time has come. Without phone keys they wait as "due" for the browser simulation.
setInterval(async () => {
  for (const j of dueJobs()) {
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
const PAID = new Set(['/api/converse', '/api/parse', '/api/doubt', '/api/tts', '/api/stt', '/api/prewarm', '/api/calls/now', '/api/calls/report', '/api/tickets/answer']);
const BUDGET = 300, WINDOW_MS = 10 * 60_000, hits = new Map();
function overBudget(req, now = Date.now()) {
  // The proxy in front (Render, Cloudflare) appends the real client address last.
  const ip = String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim() || req.socket.remoteAddress;
  if (hits.size > 10_000) hits.clear();
  const h = hits.get(ip);
  if (!h || now - h.since > WINDOW_MS) { hits.set(ip, { since: now, n: 1 }); return false; }
  return ++h.n > BUDGET;
}

async function route(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && (PAID.has(pathname) || pathname.startsWith('/api/reports')) && overBudget(req)) return send(res, 429, { error: 'Too many requests. Please wait a few minutes.' });
  const host = String(req.headers.host ?? '');
  if (fromThisMachine(req) && allowedHost(host)) seenBase = `https://${host}`;
  const config = () => ({ voice: voiceReady(), stt: voiceReady(), voices: voiceProviders(), voiceFirst: voiceChoice(), llm: llmName(), phone: phoneReady(), provider: phoneReady() ? phoneProvider() : null, sms: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM) });
  if (req.method === 'GET' && pathname === '/api/config') return send(res, 200, config());
  if (req.method === 'GET' && pathname === '/api/state') {
    return send(res, 200, { config: config(), settings: db.settings, reports: (db.reports ?? []).slice(0, 50).map(r => ({ id: r.id, title: r.title, type: r.type, patient: r.patient.name, department: r.department, doctor: r.doctor, at: r.at, call: r.call ? true : undefined })), patients: db.patients, calls: db.calls.slice(0, 30), doses: db.doses, tickets: db.tickets, alerts: db.alerts, messages: db.messages.slice(0, 20), jobs: db.jobs.filter(j => j.status !== 'done').sort((a, b) => a.at - b.at).slice(0, 30), live: liveCalls() });
  }
  if (req.method === 'POST' && pathname === '/api/prescriptions') return send(res, 200, await savePrescription(checkPrescription(await readJson(req))));
  if (req.method === 'POST' && pathname === '/api/settings') {
    const b = await readJson(req);
    if ('doctorPhone' in b) {
      if (b.doctorPhone && !MOBILE.test(String(b.doctorPhone))) return send(res, 400, { error: "The doctor's number must be a 10-digit mobile" });
      db.settings.doctorPhone = String(b.doctorPhone ?? '');
    }
    if (['sarvam', 'elevenlabs'].includes(b.voice)) { db.settings.voice = b.voice; setVoiceChoice(b.voice); }
    if ('doctorName' in b) db.settings.doctorName = String(b.doctorName ?? '').trim().slice(0, 40);
    if (['turns', 'live'].includes(b.callMode)) db.settings.callMode = b.callMode;
    save();
    return send(res, 200, db.settings);
  }
  if (req.method === 'POST' && pathname === '/api/calls/now') {
    const b = await readJson(req);
    if (!['explain', 'dose'].includes(b.type) || (b.type === 'dose' && !SLOTS.includes(b.slot))) return send(res, 400, { error: 'bad call type' });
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
      const said = spoken && ['ta', 'hi'].includes(b.said.lang) ? { text: spoken, en: String(b.said.en ?? '').trim().slice(0, 600) || text, lang: b.said.lang } : { text, en: text, lang: 'en' };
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
  if (req.method === 'GET' && /^\/r\/[\w-]{16}$/.test(pathname)) return send(res, 200, await readFile(path.join(ROOT, 'report.html')), TYPES['.html']);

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
    if (!voiceReady() || ![...LANGS, 'auto'].includes(lang) || (only && !voiceProviders()[only])) return send(res, 400, { error: 'speech-to-text key not set' });
    const audio = await readBytes(req, 2_000_000); // ~60 s of 16 kHz WAV
    // Domain words to expect: a dictation's medical terms (ctx = rx or a report kind), or a call's tablet names (terms).
    const ctx = url.searchParams.get('ctx'), terms = String(url.searchParams.get('terms') ?? '').split('|').map(t => t.trim()).filter(Boolean).slice(0, 50);
    try {
      const out = await stt(audio, lang, 'audio/wav', { only, keyterms: ctx ? dictationTerms(ctx) : terms });
      if (!ctx) return send(res, 200, out);
      const text = fixDosing(spokenNumbers(out.transcript)); // numbers and dose shorthand as a doctor writes them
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
  const file = path.join(ROOT, path.normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname)));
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
attachStreams(server); // live calls: Plivo's audio stream WebSocket at /plivo/stream
server.listen(PORT, () => {
  console.log(`CareRing on http://localhost:${PORT}`);
  console.log(`  voice: ${Object.entries(voiceProviders()).filter(([, on]) => on).map(([p]) => p).join(' + ') || 'browser'} (${voiceChoice()} first) | LLM: ${llmName() ?? 'offline rules'} | real calls: ${phoneReady() ? `${phoneProvider()}${db.settings.callMode === 'live' ? ' (live conversation)' : ''}` : 'off'}`);
});
