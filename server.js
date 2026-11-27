// Tiny local server: serves public/ and two Claude endpoints. No framework needed.
// Run: npm start  (reads ANTHROPIC_API_KEY from .env; without it the app runs on offline rules)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWithClaude, doubtWithClaude } from './llm.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 3000;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
};

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 50_000) throw Object.assign(new Error('body too large'), { status: 413 });
  }
  return JSON.parse(raw || '{}');
}

const API = {
  '/api/parse': body => parseWithClaude(String(body.text ?? '').slice(0, 5000)),
  '/api/doubt': body => doubtWithClaude({ patient: body.patient ?? {}, plan: body.plan ?? {}, question: String(body.question ?? '').slice(0, 1000) }),
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'POST' && API[url.pathname]) {
      const body = await readJson(req);
      try {
        return send(res, 200, await API[url.pathname](body));
      } catch (e) {
        console.warn(`${url.pathname}: Claude unavailable, browser falls back to rules (${e.message})`);
        return send(res, 503, { error: 'ai_unavailable' });
      }
    }
    if (req.method !== 'GET') return send(res, 405, { error: 'method' });
    const file = path.join(ROOT, path.normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
    if (!file.startsWith(ROOT + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
    send(res, 200, await readFile(file), TYPES[path.extname(file)] ?? 'application/octet-stream');
  } catch (e) {
    if (e.code === 'ENOENT') return send(res, 404, 'not found', 'text/plain');
    send(res, e.status ?? 400, { error: e.status ? e.message : 'bad request' });
  }
}).listen(PORT, () => console.log(`CareRing on http://localhost:${PORT}`));
