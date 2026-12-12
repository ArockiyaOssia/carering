// Live calls over a Plivo audio stream, offline: a fake Plivo connects to the real WebSocket handler, plays the
// patient's side as audio frames and keypad presses, and checks what the agent sends back. Nothing is dialled.
// Run: npm test
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import WebSocket from 'ws';
import { parsePrescription } from './public/core.js';

for (const k of Object.keys(process.env)) if (/^(TWILIO_|GROQ|CEREBRAS|GOOGLE|GEMINI|OPENROUTER|ANTHROPIC|EMERGENT|ELEVENLABS)/.test(k)) delete process.env[k];
Object.assign(process.env, { PLIVO_AUTH_ID: 'MATESTID', PLIVO_AUTH_TOKEN: 'test-token', PLIVO_FROM: '918012345678', SARVAM_API_KEY: 'test', CARERING_TTS_DIR: mkdtempSync(`${tmpdir()}/carering-stream-`) });

const { pcmToUlaw, ulawToPcm, pcmToWav } = await import('./voice.js');
// Phone audio helpers: speech is a loud tone, silence is mu-law zero.
const tone = ms => { const pcm = Buffer.alloc(ms * 16); for (let i = 0; i < ms * 8; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin(i / 3)), i * 2); return pcmToUlaw(pcm); };
const quiet = ms => Buffer.alloc(ms * 8, 0xff);
// The codec: a round trip keeps the signal (mu-law is lossy, within a few percent).
const back = ulawToPcm(tone(20));
assert.ok(Math.abs(back.readInt16LE(4) - Math.round(8000 * Math.sin(2 / 3))) < 400);
assert.equal(pcmToWav(Buffer.alloc(16)).length, 60);

const calls = [], heardNext = [];
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  calls.push({ url, method: init.method ?? 'GET' });
  if (url === 'https://api.sarvam.ai/text-to-speech') {
    const body = JSON.parse(init.body);
    assert.equal(body.speech_sample_rate, 8000, 'live calls ask for phone-rate audio');
    return Response.json({ audios: [pcmToWav(Buffer.alloc(1600)).toString('base64')] }); // 0.1 s per line
  }
  if (url === 'https://api.sarvam.ai/speech-to-text') return Response.json({ transcript: heardNext.shift() ?? '', language_code: 'ta-IN' });
  if (url.startsWith('https://api.plivo.com/')) return init.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ request_uuid: 'req-1' }, { status: 201 });
  return new Response('offline', { status: 503 });
};

const { placeCall, webhook } = await import('./phone.js');
const { attachStreams, TIMING } = await import('./stream.js');
TIMING.silenceScale = 0.03; // "no answer" after 0.2 s instead of 7 s

const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
attachStreams(server);
await new Promise(r => server.listen(0, r));
const BASE = `http://localhost:${server.address().port}`;
const plan = parsePrescription('Saroja, 62. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months.');
const p = { id: 'p1', name: 'Saroja', lang: 'ta', gender: 'F', doctor: 'Dr. Meena', phone: '9876543210', plan: { medicines: plan.medicines, warnings: [] } };

let nonce = 0;
async function answer(id) {
  const params = { CallUUID: `call-${id.slice(0, 4)}`, RequestUUID: 'req-1', CallStatus: 'in-progress' }, url = `/plivo/voice?id=${id}`, n = String(++nonce);
  const sig = createHmac('sha256', 'test-token').update(`${BASE}${url}.${Object.keys(params).sort().map(k => k + params[k]).join('')}.${n}`).digest('base64');
  return webhook('voice', id, url, new URLSearchParams(params).toString(), { 'x-plivo-signature-v3': sig, 'x-plivo-signature-v3-nonce': n });
}

// A fake Plivo: connects, sends "start", streams audio, answers checkpoints when asked to.
async function plivo(id) {
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/plivo/stream?id=${id}`);
  const got = [];
  let wake = () => {};
  ws.on('message', m => { got.push(JSON.parse(m)); wake(); });
  await new Promise((ok, bad) => { ws.on('open', ok); ws.on('error', bad); });
  const closed = new Promise(r => ws.on('close', r));
  const until = async (test, ms = 3000) => { const t = Date.now(); while (!test()) { if (Date.now() - t > ms) throw new Error(`timed out; got ${got.map(x => x.event).join(',')}`); await new Promise(r => { wake = r; setTimeout(r, 20); }); } };
  const send = m => ws.send(JSON.stringify(m));
  const audio = async buf => { for (let i = 0; i < buf.length; i += 160) { send({ event: 'media', media: { track: 'inbound', payload: buf.subarray(i, i + 160).toString('base64') } }); } await new Promise(r => setTimeout(r, 30)); };
  const played = () => { const c = got.filter(x => x.event === 'checkpoint').at(-1); send({ event: 'playedStream', name: c.name, streamId: 'st-1' }); };
  return { ws, got, until, send, audio, played, closed, checkpoints: () => got.filter(x => x.event === 'checkpoint').length };
}

// 1. A live call answers with a Stream to our WebSocket, audio made at phone rate before dialling.
const done = [];
let id = await placeCall(BASE, { p, type: 'dose', slot: 'morning', live: true }, s => done.push(s));
const [st, type, xml] = await answer(id);
assert.equal(st, 200);
assert.match(type, /xml/);
assert.equal(xml, `<Response><Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">ws://localhost:${server.address().port}/plivo/stream?id=${id}</Stream></Response>`);
// Only that call, only once: an unknown id or a second connection is refused.
await assert.rejects(new Promise((ok, bad) => { const w = new WebSocket(`${BASE.replace('http', 'ws')}/plivo/stream?id=nope`); w.on('open', ok); w.on('error', bad); }));

// 2. The conversation: greeting audio, the patient answers by voice, thanks and goodbye, then we hang up.
let f = await plivo(id);
await assert.rejects(new Promise((ok, bad) => { const w = new WebSocket(`${BASE.replace('http', 'ws')}/plivo/stream?id=${id}`); w.on('open', ok); w.on('error', bad); }), 'a second stream for the same call is refused');
f.send({ event: 'start', start: { callId: 'call-uuid-1', streamId: 'st-1' }, streamId: 'st-1' });
await f.until(() => f.checkpoints() === 1);
assert.ok(f.got.some(x => x.event === 'playAudio' && x.media.contentType === 'audio/x-mulaw' && x.media.sampleRate === 8000));
f.played();
heardNext.push('எடுத்துட்டேன்');
await f.audio(Buffer.concat([quiet(200), tone(500), quiet(800)]));
await f.until(() => f.checkpoints() === 2);
f.played();
await f.closed;
await new Promise(r => setTimeout(r, 50));
assert.equal(done.length, 1);
assert.match(done[0].end, /taken/);
assert.deepEqual(done[0].effects.filter(e => e.kind === 'dose'), [{ kind: 'dose', status: 'taken' }]);
assert.ok(done[0].lines.some(l => l.who === 'patient' && l.text === 'எடுத்துட்டேன்'));
assert.ok(calls.some(c => c.method === 'DELETE' && c.url === `https://api.plivo.com/v1/Account/MATESTID/Call/call-${id.slice(0, 4)}/`), 'we hang up the stream call (the CallUUID from the answer webhook)');

// 3. Barge-in: the patient talks over the question; the agent's audio is cleared and the answer is used.
id = await placeCall(BASE, { p, type: 'dose', slot: 'morning', live: true }, s => done.push(s));
await answer(id);
f = await plivo(id);
f.send({ event: 'start', start: { callId: 'call-uuid-2', streamId: 'st-2' } });
await f.until(() => f.checkpoints() === 1);
heardNext.push('இன்னும் இல்ல');
await f.audio(Buffer.concat([tone(400), quiet(800)])); // no playedStream: the agent is still talking
await f.until(() => f.got.some(x => x.event === 'clearAudio'));
await f.until(() => f.checkpoints() === 2);
f.played();
await f.closed;
await new Promise(r => setTimeout(r, 50));
assert.ok(done[1].lines.some(l => l.text === 'Patient interrupted'));
assert.ok(done[1].lines.some(l => l.who === 'patient' && l.text === 'இன்னும் இல்ல'));
assert.doesNotMatch(done[1].end, /taken/);

// 4. Keypad over the stream: 1 = taken, even while the question is still playing.
id = await placeCall(BASE, { p, type: 'dose', slot: 'morning', live: true }, s => done.push(s));
await answer(id);
f = await plivo(id);
f.send({ event: 'start', start: { callId: 'call-uuid-4', streamId: 'st-4' } });
await f.until(() => f.checkpoints() === 1);
f.send({ event: 'dtmf', dtmf: { digit: '1' } });
await f.until(() => f.checkpoints() === 2);
f.played();
await f.closed;
await new Promise(r => setTimeout(r, 50));
assert.ok(done[2].lines.some(l => l.text === 'Pressed 1'));
assert.deepEqual(done[2].effects.filter(e => e.kind === 'dose'), [{ kind: 'dose', status: 'taken' }]);

// 5. A cough is not an answer; real silence moves the call on ("are you there?"), and hanging up ends it.
id = await placeCall(BASE, { p, type: 'dose', slot: 'morning', live: true }, s => done.push(s));
await answer(id);
f = await plivo(id);
f.send({ event: 'start', start: { callId: 'call-uuid-3', streamId: 'st-3' } });
await f.until(() => f.checkpoints() === 1);
f.played();
const before = calls.filter(c => c.url.includes('speech-to-text')).length;
await f.audio(Buffer.concat([tone(120), quiet(800)])); // 120 ms: too short to be speech
assert.equal(calls.filter(c => c.url.includes('speech-to-text')).length, before, 'a short noise is not sent to speech-to-text');
await f.until(() => f.checkpoints() === 2, 2000); // the silence prompt
f.ws.close();
await new Promise(r => setTimeout(r, 100));
assert.equal(done[3].end, 'patient hung up');
assert.ok(done[3].lines.some(l => l.text === 'Silence'));

server.close();
console.log('live stream checks passed');
process.exit(0);
