// Plivo phone calls end to end, offline: Plivo's API and Sarvam's voice are stubbed, nothing is dialled.
// Covers placing the call, the signed webhooks, the call XML Plivo runs, keypad, recorded speech heard by Sarvam,
// silence, hang-ups and missed calls.
// Run: npm test
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parsePrescription } from './public/core.js';

// Fake keys, a scratch audio folder, and no Twilio or LLM keys from the shell.
for (const k of Object.keys(process.env)) if (/^(TWILIO_|GROQ|CEREBRAS|GEMINI|OPENROUTER|ANTHROPIC)/.test(k)) delete process.env[k];
// This file tests the turn-by-turn XML path with the Sarvam voice (streamed calls are tested in test-voice.js / test-stream.js).
Object.assign(process.env, { PHONE_STREAM: 'off', TTS_PROVIDERS: 'sarvam', PLIVO_AUTH_ID: 'MATESTID', PLIVO_AUTH_TOKEN: 'test-token', PLIVO_FROM: '+91 80 1234 5678', SARVAM_API_KEY: 'test', CARERING_TTS_DIR: mkdtempSync(`${tmpdir()}/carering-tts-`) });

const calls = []; // every request sent out
const heardNext = []; // what Sarvam "hears" in the next recordings
let plivoReply = { status: 201, body: { api_id: 'a1', message: 'call fired', request_uuid: 'req-1' } };
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  calls.push({ url, init });
  if (url === 'https://api.sarvam.ai/text-to-speech') return Response.json({ audios: [Buffer.from('fake mp3').toString('base64')] });
  if (url.startsWith('https://api.plivo.com/') && plivoReply.down) throw new TypeError('fetch failed');
  if (url.startsWith('https://api.plivo.com/')) return Response.json(plivoReply.body, { status: plivoReply.status });
  if (url.startsWith('https://media.plivo.com/')) return url.includes('late') && calls.filter(c => c.url === url).length === 1 ? new Response('', { status: 404 }) : new Response('RIFF fake wav');
  if (url === 'https://api.sarvam.ai/speech-to-text') return Response.json({ transcript: heardNext.shift() ?? '', language_code: init.body.get('language_code') });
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

// 4. Answered: Plivo plays our Sarvam audio, then records the reply (Plivo's own recognition refuses Tamil and Hindi).
let [status, type, xml] = await hook('voice', id, { ...CALL, CallStatus: 'in-progress' });
assert.deepEqual([status, type], [200, 'application/xml; charset=utf-8']);
assert.ok(xml.startsWith('<Response><Play>'), xml); // no XML declaration: the form Plivo's live calls accepted
assert.match(xml, new RegExp(`<Play>${BASE}/tts/[0-9a-f]{24}\\.mp3</Play>`));
const record = xml.match(/<Record ([^>]*)\/>/)?.[1] ?? '';
const attr = name => record.match(new RegExp(`${name}="([^"]*)"`))?.[1];
assert.equal(attr('action'), `${BASE}/plivo/gather?id=${id}`);
assert.deepEqual([attr('method'), attr('fileFormat'), attr('timeout'), attr('playBeep'), attr('redirect')], ['POST', 'wav', '3', 'false', 'true']);
assert.ok(!xml.includes('language=') && !xml.includes('<GetInput'), 'no Plivo speech recognition');
assert.ok(xml.endsWith(`/><Redirect method="POST">${BASE}/plivo/gather?id=${id}</Redirect></Response>`), 'silence goes back to the same action');
assert.equal(liveCalls()[0].status, 'in call');

// 5. Silence (a recording too short to hold a reply; an empty post from the Redirect is the same): asked again.
[status, , xml] = await hook('gather', id, { ...CALL, RecordUrl: 'https://media.plivo.com/v1/Account/MATESTID/Recording/r0.wav', RecordingDuration: '0', RecordingDurationMs: '150' });
assert.ok(status === 200 && xml.includes('<Record '), xml);
assert.ok(!calls.some(c => c.url.endsWith('/r0.wav')), 'a recording too short to hold a reply is not downloaded');
assert.deepEqual(done, []);

// 6. Keypad 1 = taken: thanks and "anything else?"; a second key ends it, hangs up, and the result is handed over once.
[status, , xml] = await hook('gather', id, { ...CALL, CallStatus: 'in-progress', InputType: 'dtmf', Digits: '1' });
assert.ok(status === 200 && xml.includes('<Record') && !xml.includes('<Hangup/>'), 'asks "anything else?" before hanging up');
assert.deepEqual(done, [], 'nothing saved before the call closes');
[status, , xml] = await hook('gather', id, { ...CALL, CallStatus: 'in-progress', InputType: 'dtmf', Digits: '1' });
assert.ok(status === 200 && xml.includes('<Hangup/>') && !xml.includes('<Record'), xml);
assert.equal(done.length, 1);
assert.ok(done[0].effects.some(e => e.kind === 'dose' && e.status === 'taken'), JSON.stringify(done[0]));
// Plivo's hangup callback afterwards does not report the call a second time.
[status, , xml] = await hook('status', id, { ...CALL, CallStatus: 'completed', HangupCauseName: 'Normal Hangup', Duration: '21' });
assert.deepEqual([status, xml, done.length], [200, '<Response/>', 1]);
assert.equal(liveCalls().length, 0);

// 7. Speech: the reply is recorded, downloaded with our keys (waiting if the file is not ready yet) and heard by Sarvam in Tamil.
nonce = 0;
plivoReply = { status: 201, body: { request_uuid: 'req-2' } };
const said = [];
const id2 = await placeCall(BASE, { p, type: 'dose', slot: 'night' }, s => said.push(s));
const CALL2 = { ...CALL, CallUUID: 'call-2', RequestUUID: 'req-2' };
await hook('voice', id2, { ...CALL2, CallStatus: 'in-progress' });
heardNext.push('எடுத்துட்டேன் மா');
const rec = 'https://media.plivo.com/v1/Account/MATESTID/Recording/late-1.wav';
[status, , xml] = await hook('gather', id2, { ...CALL2, RecordUrl: rec, RecordingDuration: '2', RecordingDurationMs: '2100', RecordingID: 'late-1' });
assert.ok(xml.includes('<Record') && !xml.includes('<Hangup/>'), '"just to confirm?" first');
heardNext.push('ஆமா'); // yes to "just to confirm, you took both?"
[status, , xml] = await hook('gather', id2, { ...CALL2, RecordUrl: 'https://media.plivo.com/v1/Account/MATESTID/Recording/yes-1.wav', RecordingDuration: '1', RecordingDurationMs: '800', RecordingID: 'yes-1' });
assert.ok(xml.includes('<Record') && !xml.includes('<Hangup/>'), '"anything else?" next');
heardNext.push('இல்ல');
[status, , xml] = await hook('gather', id2, { ...CALL2, RecordUrl: 'https://media.plivo.com/v1/Account/MATESTID/Recording/bye-1.wav', RecordingDuration: '1', RecordingDurationMs: '900', RecordingID: 'bye-1' });
assert.ok(xml.includes('<Hangup/>'), xml);
const downloads = calls.filter(c => c.url === rec);
assert.equal(downloads.length, 2, 'retried once while the file was not ready');
assert.equal(downloads[1].init.headers.authorization, `Basic ${Buffer.from('MATESTID:test-token').toString('base64')}`);
assert.equal(calls.filter(c => c.url.includes('speech-to-text')).at(-1).init.body.get('language_code'), 'ta-IN');
assert.ok(said[0].effects.some(e => e.kind === 'dose' && e.status === 'taken'));
assert.ok(said[0].lines.some(l => l.who === 'patient' && l.text === 'எடுத்துட்டேன் மா'), 'the transcript keeps what the patient said');
// A recording link that is not Plivo's never gets our keys.
const sent = calls.length;
await hook('gather', id2, { ...CALL2, RecordUrl: 'https://evil.example/plivo.com/x.wav', RecordingDurationMs: '2000' });
assert.ok(calls.slice(sent).every(c => !c.url.includes('evil')), 'no request to a foreign recording URL');

// 8. Two unheard replies on a noisy line: a plain yes/no question, still answered by voice (never "press 1").
plivoReply = { status: 201, body: { request_uuid: 'req-3' } };
const noisy = [];
const id3 = await placeCall(BASE, { p, type: 'dose', slot: 'morning' }, s => noisy.push(s));
const CALL3 = { ...CALL, CallUUID: 'call-3', RequestUUID: 'req-3' };
await hook('voice', id3, CALL3);
const mumble = n => ({ ...CALL3, RecordUrl: `https://media.plivo.com/v1/Account/MATESTID/Recording/m${n}.wav`, RecordingDurationMs: '1200' });
heardNext.push('ம்ம்', 'சா');
await hook('gather', id3, mumble(1));
[, , xml] = await hook('gather', id3, mumble(2));
assert.ok(xml.includes('<Record ') && !xml.includes('<GetInput '), xml);
heardNext.push('இல்ல', 'இல்ல'); // "no" (not taken: a call-back), then "no" to "anything else?"
await hook('gather', id3, mumble(3));
await hook('gather', id3, mumble(4));
assert.ok(noisy[0]?.effects.some(e => e.kind === 'retry'), JSON.stringify(noisy[0]?.effects));

// 9. Not answered the first time: a call-back is booked, nothing is marked missed yet.
plivoReply = { status: 201, body: { request_uuid: 'req-4a' } };
const first = [];
const id4a = await placeCall(BASE, { p, type: 'dose', slot: 'morning' }, s => first.push(s));
await hook('status', id4a, { ...CALL, CallUUID: 'call-4a', RequestUUID: 'req-4a', CallStatus: 'busy', HangupCauseName: 'User Busy' });
assert.deepEqual([first[0].end, first[0].effects], ['not answered (User Busy): calling back', [{ kind: 'retry', minutes: 30 }]]);
// Not answered on the call-back too: Plivo sends only the hangup callback; the dose is marked by the no-answer rule.
plivoReply = { status: 201, body: { request_uuid: 'req-4' } };
const missed = [];
const id4 = await placeCall(BASE, { p, type: 'dose', slot: 'morning', retry: true }, s => missed.push(s));
[status] = await hook('status', id4, { ...CALL, CallUUID: 'call-4', RequestUUID: 'req-4', CallStatus: 'no-answer', HangupCauseName: 'No Answer' });
assert.equal(status, 200);
assert.equal(missed.length, 1);
assert.equal(missed[0].end, 'not answered (No Answer)');
assert.deepEqual(missed[0].effects.map(e => ({ kind: e.kind, status: e.status })), [{ kind: 'dose', status: 'missed' }]);
assert.ok(missed[0].effects[0].meds.every(m => m.status === 'missed'), 'each tablet saved as missed');

// 10. Explain call: opens in English and asks the language by voice, heard in any language; after "Hindi" the replies are heard in Hindi.
plivoReply = { status: 201, body: { request_uuid: 'req-5' } };
const id5 = await placeCall(BASE, { p: { ...p, askLang: true }, type: 'explain' }, () => {}); // no language chosen in the form: the call asks
const CALL5 = { ...CALL, CallUUID: 'call-5', RequestUUID: 'req-5' };
[, , xml] = await hook('voice', id5, CALL5);
assert.ok(xml.includes('<Record ') && !xml.includes('<GetInput '), xml);
heardNext.push('हिंदी में बोलिए');
[, , xml] = await hook('gather', id5, { ...CALL5, RecordUrl: 'https://media.plivo.com/v1/Account/MATESTID/Recording/h0.wav', RecordingDurationMs: '1500' });
assert.equal(calls.filter(c => c.url.includes('speech-to-text')).at(-1).init.body.get('language_code'), 'unknown');
assert.ok(xml.includes('<Record '), xml);
heardNext.push('सुबह और रात');
await hook('gather', id5, { ...CALL5, RecordUrl: 'https://media.plivo.com/v1/Account/MATESTID/Recording/h1.wav', RecordingDurationMs: '1800' });
assert.equal(calls.filter(c => c.url.includes('speech-to-text')).at(-1).init.body.get('language_code'), 'hi-IN');

// 11. Plivo refuses the call (bad keys, no credit): the error reaches the doctor and no call is left hanging.
plivoReply = { status: 401, body: { error: 'Authentication failed' } };
const before = liveCalls().length;
await assert.rejects(placeCall(BASE, { p, type: 'dose', slot: 'morning' }, () => {}), e => e.status === 400 && e.message === 'Authentication failed');
assert.equal(liveCalls().length, before);
// No network at dial time (a laptop that slept): the call fails and is not left "preparing" in the live list.
plivoReply = { down: true };
await assert.rejects(placeCall(BASE, { p, type: 'dose', slot: 'morning' }, () => {}), /fetch failed/);
assert.equal(liveCalls().length, before);

// Twilio voice: a webhook that does not verify is refused, even with our AccountSid in it (the AccountSid is no secret).
{
  const { signatureOk } = await import('./phone.js');
  for (const k of ['PLIVO_AUTH_ID', 'PLIVO_AUTH_TOKEN', 'PLIVO_FROM']) delete process.env[k];
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tw-token', TWILIO_FROM: '+15005550006' });
  plivoReply = { status: 201, body: {} };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).startsWith('https://api.twilio.com/') ? (calls.push({ url: String(url), init }), Response.json({ sid: 'CA1' }, { status: 201 })) : realFetch(url, init));
  await placeCall(BASE, { p, type: 'dose', slot: 'morning' }, () => {});
  const tw = calls.filter(c => c.url.startsWith('https://api.twilio.com/')).at(-1);
  const id = new URL(tw.init.body.get('Url')).searchParams.get('id'), url = `/twilio/voice?id=${id}`;
  const params = { AccountSid: 'ACtest', CallSid: 'CA1', CallStatus: 'in-progress' };
  const raw = new URLSearchParams(params).toString();
  assert.deepEqual((await webhook('voice', id, url, raw, { 'x-twilio-signature': 'forged' })).slice(0, 2), [403, 'text/plain'], 'forged: refused');
  const good = createHmac('sha1', 'tw-token').update(`${BASE}${url}${Object.keys(params).sort().map(k => k + params[k]).join('')}`).digest('base64');
  assert.ok(signatureOk(`${BASE}${url}`, params, good, 'tw-token'));
  assert.notEqual((await webhook('voice', id, url, raw, { 'x-twilio-signature': good }))[0], 403, 'signed by Twilio: accepted');
  globalThis.fetch = realFetch;
}

console.log('plivo checks passed');
