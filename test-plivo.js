// Plivo phone calls end to end, offline: Plivo's API and Sarvam's voice are stubbed, nothing is dialled.
// Covers placing the call, the signed webhooks, the call XML Plivo runs, keypad, speech, silence, hang-ups and missed calls.
// Run: npm test
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parsePrescription } from './public/core.js';

// Fake keys, a scratch audio folder, and no Twilio or LLM keys from the shell.
for (const k of Object.keys(process.env)) if (/^(TWILIO_|GROQ|CEREBRAS|GEMINI|OPENROUTER|ANTHROPIC)/.test(k)) delete process.env[k];
Object.assign(process.env, { PLIVO_AUTH_ID: 'MATESTID', PLIVO_AUTH_TOKEN: 'test-token', PLIVO_FROM: '+91 80 1234 5678', SARVAM_API_KEY: 'test', CARERING_TTS_DIR: mkdtempSync(`${tmpdir()}/carering-tts-`) });

const calls = []; // every request sent out
let plivoReply = { status: 201, body: { api_id: 'a1', message: 'call fired', request_uuid: 'req-1' } };
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  calls.push({ url, init });
  if (url === 'https://api.sarvam.ai/text-to-speech') return Response.json({ audios: [Buffer.from('fake mp3').toString('base64')] });
  if (url.startsWith('https://api.plivo.com/')) return Response.json(plivoReply.body, { status: plivoReply.status });
  return new Response('offline', { status: 503 }); // LLMs: the call engine falls back to its rules
};

const { placeCall, webhook, liveCalls, phoneProvider, phoneReady } = await import('./phone.js');
const BASE = 'https://demo.trycloudflare.com';
const plan = parsePrescription('Saroja, 62. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months.');
const p = { id: 'p1', name: 'Saroja', lang: 'ta', gender: 'F', doctor: 'Dr. Meena', phone: '9876543210', plan: { medicines: plan.medicines, warnings: [] } };

// Plivo signs every webhook: X-Plivo-Signature-V3 = base64 HMAC-SHA256("<url>.<params sorted, name+value>.<nonce>").
let nonce = 0;
function signed(params, url, token = 'test-token') {
  const n = String(++nonce);
  const data = `${BASE}${url}.${Object.keys(params).sort().map(k => k + params[k]).join('')}.${n}`;
  return { 'x-plivo-signature-v3': createHmac('sha256', token).update(data).digest('base64'), 'x-plivo-signature-v3-nonce': n };
}
const hook = (route, id, params, headers) => {
  const url = `/plivo/${route}?id=${id}`;
  return webhook(route, id, url, new URLSearchParams(params).toString(), headers ?? signed(params, url));
};
const CALL = { CallUUID: 'call-1', RequestUUID: 'req-1', From: '918012345678', To: '919876543210', Direction: 'outbound' };

// 1. Plivo is chosen over Twilio, and only with the voice key as well.
assert.equal(phoneProvider(), 'Plivo');
assert.ok(phoneReady());
process.env.TWILIO_ACCOUNT_SID = 'AC1'; process.env.TWILIO_AUTH_TOKEN = 't'; process.env.TWILIO_FROM = '+1555';
assert.equal(phoneProvider(), 'Plivo');
for (const k of ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM']) delete process.env[k];

// 2. Placing a morning dose call: every line's audio is made first, then one Plivo API request.
const done = [];
const id = await placeCall(BASE, { p, type: 'dose', slot: 'morning' }, s => done.push({ end: s.end, effects: [...s.effects], lines: s.lines.length }));
const sarvam = calls.filter(c => c.url.includes('sarvam'));
const dial = calls.filter(c => c.url.includes('plivo'));
assert.ok(sarvam.length >= 10, `audio made before dialling: ${sarvam.length}`);
assert.ok(calls.indexOf(dial[0]) > calls.indexOf(sarvam.at(-1)), 'dials only after the audio is ready');
assert.equal(dial.length, 1);
assert.equal(dial[0].url, 'https://api.plivo.com/v1/Account/MATESTID/Call/');
assert.equal(dial[0].init.headers.authorization, `Basic ${Buffer.from('MATESTID:test-token').toString('base64')}`);
assert.deepEqual(JSON.parse(dial[0].init.body), {
  from: '918012345678', to: '919876543210', ring_timeout: 45,
  answer_url: `${BASE}/plivo/voice?id=${id}`, answer_method: 'POST',
  hangup_url: `${BASE}/plivo/status?id=${id}`, hangup_method: 'POST',
});
assert.equal(liveCalls()[0].status, 'dialing');

// 3. Webhooks that are not Plivo's are refused: unknown call, wrong signature, wrong token.
assert.equal((await hook('voice', 'nope', CALL))[0], 404);
assert.equal((await hook('voice', id, { ...CALL, RequestUUID: 'someone-else', CallUUID: 'x' }, { 'x-plivo-signature-v3': 'bad', 'x-plivo-signature-v3-nonce': '1' }))[0], 403);
assert.equal((await hook('voice', id, { ...CALL, RequestUUID: 'r', CallUUID: 'x' }, signed(CALL, `/plivo/voice?id=${id}`, 'wrong-token')))[0], 403);
assert.deepEqual(done, [], 'a refused webhook changes nothing');

// 4. Answered: Plivo gets a GetInput in Tamil that plays our Sarvam audio, keypad and speech both open.
let [status, type, xml] = await hook('voice', id, { ...CALL, CallStatus: 'in-progress' });
assert.deepEqual([status, type], [200, 'text/xml']);
assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?><Response><GetInput '), xml);
const getInput = xml.match(/<GetInput ([^>]*)>/)[1];
const attr = name => getInput.match(new RegExp(`${name}="([^"]*)"`))?.[1];
assert.equal(attr('action'), `${BASE}/plivo/gather?id=${id}`);
assert.deepEqual([attr('method'), attr('inputType'), attr('language'), attr('numDigits'), attr('speechEndTimeout'), attr('redirect')], ['POST', 'dtmf speech', 'ta-IN', '1', 'auto', 'true']);
assert.ok(Number(attr('executionTimeout')) >= 5 && Number(attr('executionTimeout')) <= 60);
assert.ok(attr('hints').includes('Glycomet') && attr('hints').includes('எடுத்துட்டேன்'), 'hints carry the tablet names and Tamil replies');
assert.match(xml, new RegExp(`<Play>${BASE}/tts/[0-9a-f]{24}\\.mp3</Play>`));
assert.ok(xml.endsWith(`</GetInput><Redirect method="POST">${BASE}/plivo/gather?id=${id}</Redirect></Response>`), 'silence goes back to the same action');
assert.equal(liveCalls()[0].status, 'in call');

// 5. Silence (the Redirect posts no input): the question is asked again.
[status, , xml] = await hook('gather', id, { ...CALL, CallStatus: 'in-progress' });
assert.ok(status === 200 && xml.includes('<GetInput '), xml);
assert.deepEqual(done, []);

// 6. Keypad 1 = taken: thanks, hang up, and the result is handed over once.
[status, , xml] = await hook('gather', id, { ...CALL, CallStatus: 'in-progress', InputType: 'dtmf', Digits: '1' });
assert.ok(status === 200 && xml.includes('<Hangup/>') && !xml.includes('<GetInput'), xml);
assert.equal(done.length, 1);
assert.ok(done[0].effects.some(e => e.kind === 'dose' && e.status === 'taken'), JSON.stringify(done[0]));
// Plivo's hangup callback afterwards does not report the call a second time.
[status, , xml] = await hook('status', id, { ...CALL, CallStatus: 'completed', HangupCauseName: 'Normal Hangup', Duration: '21' });
assert.deepEqual([status, xml, done.length], [200, '<Response/>', 1]);
assert.equal(liveCalls().length, 0);

// 7. Speech: a Tamil "taken" with Plivo's field names (Speech, SpeechConfidenceScore).
nonce = 0;
plivoReply = { status: 201, body: { request_uuid: 'req-2' } };
const said = [];
const id2 = await placeCall(BASE, { p, type: 'dose', slot: 'night' }, s => said.push(s));
const CALL2 = { ...CALL, CallUUID: 'call-2', RequestUUID: 'req-2' };
await hook('voice', id2, { ...CALL2, CallStatus: 'in-progress' });
[status, , xml] = await hook('gather', id2, { ...CALL2, InputType: 'speech', Speech: 'எடுத்துட்டேன் மா', SpeechConfidenceScore: '0.91' });
assert.ok(xml.includes('<Hangup/>'), xml);
assert.ok(said[0].effects.some(e => e.kind === 'dose' && e.status === 'taken'));
assert.ok(said[0].lines.some(l => l.who === 'patient' && l.text === 'எடுத்துட்டேன் மா' && l.conf === 0.91), 'the transcript keeps what the patient said');

// 8. Two unclear replies on a noisy line: keypad only (1 = taken, 2 = not yet), no speech hints.
plivoReply = { status: 201, body: { request_uuid: 'req-3' } };
const noisy = [];
const id3 = await placeCall(BASE, { p, type: 'dose', slot: 'morning' }, s => noisy.push(s));
const CALL3 = { ...CALL, CallUUID: 'call-3', RequestUUID: 'req-3' };
await hook('voice', id3, CALL3);
await hook('gather', id3, { ...CALL3, Speech: 'ம்ம்', SpeechConfidenceScore: '0.2' });
[, , xml] = await hook('gather', id3, { ...CALL3, Speech: 'சா', SpeechConfidenceScore: '0.2' });
assert.ok(xml.includes('inputType="dtmf"') && !xml.includes('hints='), xml);
[, , xml] = await hook('gather', id3, { ...CALL3, Digits: '2' });
assert.ok(noisy[0]?.effects.some(e => e.kind === 'retry'), JSON.stringify(noisy[0]?.effects));

// 9. Not answered: Plivo sends only the hangup callback; the dose is marked by the no-answer rule.
plivoReply = { status: 201, body: { request_uuid: 'req-4' } };
const missed = [];
const id4 = await placeCall(BASE, { p, type: 'dose', slot: 'morning', retry: true }, s => missed.push(s));
[status] = await hook('status', id4, { ...CALL, CallUUID: 'call-4', RequestUUID: 'req-4', CallStatus: 'no-answer', HangupCauseName: 'No Answer' });
assert.equal(status, 200);
assert.equal(missed.length, 1);
assert.equal(missed[0].end, 'not answered (No Answer)');
assert.deepEqual(missed[0].effects, [{ kind: 'dose', status: 'missed' }]);

// 10. A Hindi patient's call listens in Hindi.
plivoReply = { status: 201, body: { request_uuid: 'req-5' } };
const id5 = await placeCall(BASE, { p: { ...p, lang: 'hi' }, type: 'dose', slot: 'morning' }, () => {});
[, , xml] = await hook('voice', id5, { ...CALL, CallUUID: 'call-5', RequestUUID: 'req-5' });
assert.ok(xml.includes('language="hi-IN"'), xml);

// 11. Plivo refuses the call (bad keys, no credit): the error reaches the doctor and no call is left hanging.
plivoReply = { status: 401, body: { error: 'Authentication failed' } };
const before = liveCalls().length;
await assert.rejects(placeCall(BASE, { p, type: 'dose', slot: 'morning' }, () => {}), e => e.status === 400 && e.message === 'Authentication failed');
assert.equal(liveCalls().length, before);

console.log('plivo checks passed');
