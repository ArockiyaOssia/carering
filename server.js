// CareRing server: serves public/, the AI and voice endpoints, and Twilio webhooks. No framework.
// Run: npm start (reads .env). Every provider is optional; without keys the app runs on offline rules.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlan, answerDoubt, llmName } from './llm.js';
import { tts, stt, prewarm, voiceReady, audioPath } from './voice.js';
import { placeCall, callState, webhook, phoneReady } from './phone.js';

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

// Twilio must reach this server: PUBLIC_URL, or the tunnel host the app was opened on.
function publicBase(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
  if (!host || /^(localhost|127\.|\[::1\])/.test(host)) throw fail(400, 'Open CareRing through your public tunnel URL (or set PUBLIC_URL) so Twilio can reach it.');
  return `https://${host}`;
}

function checkPatient(p) {
  if (!p || !/^[6-9]\d{9}$/.test(String(p.phone)) || !['ta', 'hi'].includes(p.lang) || !Array.isArray(p.plan?.medicines)) throw fail(400, 'bad patient');
  return p;
}

const AI = { '/api/parse': b => parsePlan(String(b.text ?? '').slice(0, 5000)), '/api/doubt': b => answerDoubt({ patient: b.patient ?? {}, plan: b.plan ?? {}, question: String(b.question ?? '').slice(0, 1000) }) };

async function route(req, res, url) {
  const { pathname } = url;
  if (req.method === 'GET' && pathname === '/api/config') return send(res, 200, { voice: voiceReady(), stt: voiceReady(), llm: llmName(), phone: phoneReady() });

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
    const { text, lang } = await readJson(req);
    if (!voiceReady() || typeof text !== 'string' || !text || text.length > 800 || !LANGS.includes(lang)) return send(res, 400, { error: 'bad tts request' });
    try { return send(res, 200, { id: await tts(text, lang) }); } catch (e) { console.warn(e.message); return send(res, 502, { error: 'tts_failed' }); }
  }
  if (req.method === 'POST' && pathname === '/api/stt') {
    const lang = url.searchParams.get('lang');
    if (!voiceReady() || !LANGS.includes(lang)) return send(res, 400, { error: 'speech-to-text key not set' });
    const audio = await readBytes(req, 2_000_000); // ~60 s of 16 kHz WAV
    try { return send(res, 200, await stt(audio, lang)); } catch (e) { console.warn(e.message); return send(res, 400, { error: 'stt_failed' }); }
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

  if (req.method === 'POST' && pathname === '/api/realcall') {
    if (!phoneReady()) return send(res, 400, { error: 'Twilio and Sarvam keys are not set' });
    const b = await readJson(req);
    if (!['explain', 'dose'].includes(b.type) || (b.type === 'dose' && !['morning', 'afternoon', 'night'].includes(b.slot))) return send(res, 400, { error: 'bad call type' });
    try {
      return send(res, 200, { id: await placeCall(publicBase(req), { p: checkPatient(b.patient), type: b.type, slot: b.slot, retry: Boolean(b.retry) }) });
    } catch (e) {
      console.warn(`real call failed: ${e.message}`);
      return send(res, e.status ?? 500, { error: e.message });
    }
  }
  if (req.method === 'GET' && pathname.startsWith('/api/realcall/')) {
    const st = callState(pathname.split('/').pop());
    return st ? send(res, 200, st) : send(res, 404, { error: 'unknown call' });
  }
  const hook = pathname.match(/^\/twilio\/(voice|gather|status)$/);
  if (req.method === 'POST' && hook) {
    const raw = await readBody(req);
    const params = Object.fromEntries(new URLSearchParams(raw));
    const [status, type, body] = await webhook(hook[1], url.searchParams.get('id'), req.url, raw, req.headers['x-twilio-signature']);
    console.log(`twilio ${hook[1]} -> ${status}`, [params.CallStatus, params.Digits && `digits ${params.Digits}`, params.SpeechResult && `heard "${params.SpeechResult}"`].filter(Boolean).join(', '));
    return send(res, status, body, type);
  }

  if (req.method !== 'GET') return send(res, 405, { error: 'method' });
  const file = path.join(ROOT, path.normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname)));
  if (!file.startsWith(ROOT + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
  send(res, 200, await readFile(file), TYPES[path.extname(file)] ?? 'application/octet-stream');
}

http.createServer(async (req, res) => {
  try {
    await route(req, res, new URL(req.url, 'http://localhost'));
  } catch (e) {
    if (e.code === 'ENOENT') return send(res, 404, 'not found', 'text/plain');
    if (!e.status) console.warn(`${req.method} ${req.url}: ${e.stack}`);
    send(res, e.status ?? 400, { error: e.status ? e.message : 'bad request' });
  }
}).listen(PORT, () => {
  console.log(`CareRing on http://localhost:${PORT}`);
  console.log(`  voice: ${voiceReady() ? 'Sarvam Bulbul' : 'browser'} | LLM: ${llmName() ?? 'offline rules'} | real calls: ${phoneReady() ? 'Twilio' : 'off'}`);
});
