// Checks for the phone-line voice: fades, backchannels, the provider chain, and whole streamed calls
// over a fake Plivo media socket (no network, no keys). Run: npm test
import assert from 'node:assert/strict';
import { FRAME_BYTES, PlaybackClock, cutFade, fadeOut, frames, rms, tailPeak, wavToPcm, pcmToWav } from './audio.js';
import { isBackchannel } from './public/core.js';
import { startCall } from './public/flows.js';
import { StreamCall, TUNING } from './stream.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const tone = (ms, amp = 8000, hz = 220) => { const n = Math.round(16 * ms), b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin(2 * Math.PI * hz * i / 16000)), i * 2); return b; };
const quiet = ms => Buffer.alloc(Math.round(16 * ms) * 2);

// ---------- audio ----------
assert.equal(frames(tone(100)).length, 5);
assert.equal(frames(tone(100))[0].length, FRAME_BYTES);
const faded = fadeOut(tone(60, 10000), 50);
assert.equal(faded.length, 800 * 2); // 50 ms at 16 kHz
assert.ok(tailPeak(faded, 2) < 200, 'a fade ends at silence');
assert.equal(cutFade(quiet(20), tone(60)), null, 'no fade frame when the cut lands in a pause');
assert.ok(cutFade(tone(20), null).length === 1600, 'a mirrored fade when nothing follows');
assert.ok(Math.abs(rms(tone(100, 16384)) - 0.3535) < 0.01);
assert.deepEqual(wavToPcm(pcmToWav(tone(20))), tone(20));
let t = 1000;
const clock = new PlaybackClock({ leadMs: 40, now: () => t });
clock.beforeFrame(0);
assert.equal(clock.afterFrame(20), 0); // inside the lead: send the next frame at once
clock.beforeFrame(0);
assert.equal(clock.afterFrame(20), 0);
clock.beforeFrame(0);
assert.equal(clock.afterFrame(20), 20); // 60 ms queued, 40 ms lead: wait one frame
t += 500; clock.beforeFrame(0); // the carrier ran dry: a new stretch starts
assert.equal(clock.bufferedMs(), 0);

// ---------- backchannels ----------
for (const s of ['ம்ம்', 'mm mm', 'ohh', 'uhh uhh', 'hmm', 'ok ok', 'ம்ம்ம்', 'हम्म']) assert.ok(isBackchannel(s), s);
for (const s of ['haan', 'ஆமா', 'ஆமாம்', 'yes', 'சரி', 'जी', 'ruko', 'kya?', 'எடுத்துட்டேன்', 'wait', 'நெஞ்சு வலி']) assert.ok(!isBackchannel(s), `${s}: a word is an answer, not a listening sound`);

// ---------- provider chain ----------
// Sarvam out of credits: one 402, then ElevenLabs; Sarvam is skipped for the next lines.
Object.assign(process.env, { SARVAM_API_KEY: 's', ELEVENLABS_API_KEY: 'e1', ELEVENLABS_API_KEY_2: 'e2', GROQ_KEY: 'g' });
const { mkdtempSync } = await import('node:fs');
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push(u.split('/')[2] + (init.headers?.['xi-api-key'] ? `:${init.headers['xi-api-key']}` : ''));
  if (u.includes('sarvam')) return new Response('{"error":{"message":"No credits available."}}', { status: 402 });
  if (u.includes('elevenlabs')) return init.headers['xi-api-key'] === 'e1' ? new Response('{"detail":"quota_exceeded"}', { status: 401 }) : new Response(tone(40));
  if (u.includes('groq')) return Response.json({ text: ' எடுத்துட்டேன் ' });
  throw new Error(`unexpected ${u}`);
};
const voice = await import('./voice.js');
const uniq = `line ${Date.now()}`;
const pcm = await voice.ttsPcm(uniq, 'ta');
assert.equal(pcm.length, tone(40).length);
assert.deepEqual(calls, ['api.elevenlabs.io:e1', 'api.elevenlabs.io:e2'], 'TTS is ElevenLabs only (Sarvam is not asked even with a key)');
calls.length = 0;
await voice.ttsPcm(`${uniq} two`, 'ta');
assert.deepEqual(calls, ['api.elevenlabs.io:e2'], 'a refusing provider is parked, a refused key is skipped');
calls.length = 0;
assert.equal((await voice.ttsPcm(uniq, 'ta')).length, pcm.length);
assert.deepEqual(calls, [], 'cached lines cost nothing');
const heard = await voice.stt(tone(300), 'ta', { pcm: true, hints: 'Glycomet' });
assert.deepEqual([heard.transcript, heard.source], ['எடுத்துட்டேன்', 'Groq Whisper']);
assert.ok(voice._test.HALLUCINATION.test('Thank you for watching.'));
assert.equal(voice.voiceName(), 'ElevenLabs Flash');
// Free-plan keys: round robin, a 402 / "no credits" key is skipped at once, placeholders are ignored.
{
  const keys = await import('./keys.js');
  Object.assign(process.env, { TESTPOOL_KEY: 'a', TESTPOOL_KEY_2: 'b', TESTPOOL_KEY_3: 'your_key_here', TESTPOOL_KEY_4: 'c' });
  assert.deepEqual(keys.keysFor('TESTPOOL_KEY'), ['a', 'b', 'c'], 'placeholder values are not keys');
  const used = [];
  for (let i = 0; i < 3; i++) await keys.withPool('TESTPOOL_KEY', async k => used.push(k));
  assert.deepEqual(used, ['a', 'b', 'c'], 'round robin');
  const tried = [];
  const out = await keys.withPool('TESTPOOL_KEY', async k => { tried.push(k); if (k !== 'c') throw Object.assign(new Error('x'), { status: k === 'a' ? 402 : 401, body: '{"detail":"quota_exceeded"}' }); return 'ok'; });
  assert.equal(out, 'ok');
  assert.equal(tried.at(-1), 'c', 'spent keys skipped in the same request');
  assert.deepEqual(keys.pool('TESTPOOL_KEY').live(), ['c'], 'and stay out for the next requests');
  await assert.rejects(keys.withPool('TESTPOOL_KEY', async () => { throw Object.assign(new Error('HTTP 500'), { status: 500 }); }), /500/, 'a server error is not the key: no switching');
  assert.deepEqual(keys.pool('TESTPOOL_KEY').live(), ['c']);
  assert.equal(keys.classify({ status: 401, text: 'quota_exceeded' }), 'out_of_credit');
  assert.equal(keys.classify({ status: 200, text: 'No credits available.' }), 'out_of_credit');
  assert.equal(keys.classify({ status: 429 }), 'rate_limited');
  assert.equal(keys.classify({ status: 500, text: 'internal' }), null);
  assert.equal(keys.classify({ status: 402, text: '{"detail":{"status":"paid_plan_required"}}' }), null, 'a voice not on the plan is not the key');
  assert.equal(keys.classify({ status: 400, text: 'insufficient text length' }), null);
}
// Crowded room: the near-talker gate (denoise.js) passes the caller, turns quieter chatter into silence.
{
  const { makeCleaner } = await import('./denoise.js');
  delete process.env.AIC_SDK_LICENSE;
  assert.equal(makeCleaner(), null, 'off without a key: the call hears the raw line');
  process.env.AIC_SDK_LICENSE = 'test-key';
  const c = makeCleaner(); // the model is not loaded in tests: the gate alone
  const at = db => tone(20, 32768 * 10 ** (db / 20) * Math.SQRT2);
  const run = (db, n = 30) => { let passed = 0; for (let i = 0; i < n; i++) passed += c.clean(at(db)).passed; return passed; };
  assert.equal(run(-50), 0, 'a far crowd before the caller spoke: silence');
  assert.ok(run(-22) >= 29, 'the caller near the phone passes');
  c.learn(-20);
  for (let i = 0; i < 25; i++) c.clean(at(-60)); // let the 400 ms hold run out
  assert.equal(run(-33), 0, 'chatter 13 dB under the caller is gated out');
  assert.ok(run(-26) >= 29, 'the caller speaking a little softer still passes');
  for (let i = 0; i < 25; i++) c.clean(at(-60)); // 400 ms hold after speech, then closed
  const out = c.clean(at(-45));
  assert.ok(!out.passed && out.audio.length === 640 && out.audio.every(b => b === 0), 'gated audio is silence of the same length: the stream keeps its timing');
  delete process.env.AIC_SDK_LICENSE;
}
console.log('voice checks passed');

// ---------- streamed calls over a fake media socket ----------
const P = { id: '9876543210', name: 'Saroja', lang: 'ta', gender: 'F', doctor: 'Dr. Meena', langConfirmed: true,
  plan: { medicines: [{ name: 'Glycomet', strength: '500 mg', times: ['morning', 'night'], food: 'after', days: 90, colour: 'white', shape: 'round' }, { name: 'Telma', strength: '40 mg', times: ['morning'], food: 'any', days: 90, colour: 'yellow', shape: 'oval' }], warnings: ['giddiness'] } };

function fakeCall(type, { heard, slot = null, lineMs = 200, llm = async () => ({ intent: 'unclear' }) }) {
  const sent = [];
  const ws = { readyState: 1, send: m => sent.push(JSON.parse(m)) };
  const session = { s: startCall({ type, p: P, slot }), lines: [], effects: [] };
  let outcome = null, hungUp = false;
  const call = new StreamCall({
    ws, session, talk: llm, finish: o => { outcome ??= o; }, hangup: async () => { hungUp = true; },
    deps: { recorder: null, openStt: null, tts: async () => tone(lineMs), stt: async () => ({ transcript: heard.shift() ?? "" }) },
  });
  const speak = async (ms, amp = 9000) => { for (const f of frames(Buffer.concat([tone(ms, amp), quiet(TUNING.endMs + 60)]))) { call.onAudio(f); await sleep(1); } };
  return { call, session, sent, speak, done: () => outcome, hungUp: () => hungUp, audioMs: () => sent.filter(m => m.event === 'playAudio').length * 20 };
}
const until = async (cond, ms = 8000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await sleep(10); } };

// A dose call: the agent asks, the patient says "eduthutten", the dose is taken and the call hangs up.
{
  const c = fakeCall('dose', { slot: 'morning', heard: ['எடுத்துட்டேன்', 'ஆமா'] });
  c.call.onMessage(JSON.stringify({ event: 'start', start: { streamId: 'st1', callId: 'cu1' } }));
  await until(() => c.call.state === 'listening');
  assert.ok(c.audioMs() >= 200, 'the question was played in 20 ms frames');
  assert.ok(c.sent.every(m => m.event === 'playAudio' && m.media.sampleRate === 16000));
  await c.speak(400);
  await until(() => c.call.s.phase === 'confirm' && c.call.state === 'listening'); // "just to confirm, you took both?"
  await c.speak(400);
  await until(() => c.done());
  assert.equal(c.done(), 'taken');
  assert.ok(c.hungUp());
  assert.deepEqual(c.session.effects.map(e => ({ kind: e.kind, status: e.status })), [{ kind: 'dose', status: 'taken' }]);
  assert.ok(c.call.stats.turns.length >= 1, 'reply latency measured');
  console.log(`  dose call: reply audio ${c.call.stats.turns[0]} ms after the patient stopped (stub voice)`);
}

// Keypad works on a streamed call too.
{
  const c = fakeCall('dose', { slot: 'morning', heard: [] });
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.call.state === 'listening');
  c.call.onMessage(JSON.stringify({ event: 'dtmf', dtmf: { digit: '2' } })); // not yet -> "can you take them now?"
  await until(() => c.call.s.phase === 'help' && c.call.state === 'listening');
  c.call.onMessage(JSON.stringify({ event: 'dtmf', dtmf: { digit: '2' } })); // not now -> call-back, "anything else?"
  await until(() => c.call.s.phase === 'closing' && c.call.state === 'listening');
  c.call.onMessage(JSON.stringify({ event: 'dtmf', dtmf: { digit: '2' } }));
  await until(() => c.done());
  assert.match(c.done(), /not yet/);
}

// Barge-in: the patient talks over the explanation. A cut sends one fade frame, never clearAudio.
// "ம்ம்" over it is only listening, so the agent carries on with the same line.
{
  const c = fakeCall('explain', { heard: ['ம்ம்'], lineMs: 1500 });
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.call.state === 'speaking' && c.audioMs() > 300);
  const before = c.sent.length;
  await c.speak(500, 12000);
  await until(() => c.session.lines.some(l => l.intent === "listening")).catch(e => { console.log(c.call.state, JSON.stringify(c.session.lines.slice(-6)), c.call.resume?.length, c.call.cutLineIsLast); throw e; });
  assert.ok(c.session.lines.some(l => l.text === 'Patient interrupted'));
  assert.ok(!c.sent.some(m => m.event === 'clearAudio'), 'a fade instead of a flush');
  const cutFrame = c.sent.slice(before).find(m => m.event === 'playAudio' && Buffer.from(m.media.payload, 'base64').length === 1600);
  assert.ok(cutFrame, 'one 50 ms fade frame on the cut');
  const playedBefore = c.audioMs();
  await until(() => c.audioMs() > playedBefore + 400);
  assert.equal(c.done(), null, 'still talking: a backchannel is not an answer');
  c.call.close('test over');
}

// A real interruption with a question goes to the engine (and the LLM when the rules cannot answer).
{
  let asked = null;
  const c = fakeCall('explain', { heard: ['ruko ruko, white tablet enna?'], lineMs: 1500, llm: async req => { asked = req.utterance; return { intent: 'answered', reply: 'அது Glycomet அம்மா.', reply_english: 'That is Glycomet.' }; } });
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.call.state === 'speaking' && c.audioMs() > 300);
  await c.speak(700, 12000);
  await until(() => c.session.lines.some(l => l.who === 'patient'));
  await until(() => c.call.state === 'listening' || c.session.lines.some(l => /Glycomet/.test(l.text) && l.who === 'agent'));
  assert.ok(!c.session.lines.some(l => l.intent === 'listening'));
  c.call.close('test over');
  void asked;
}

// A quick sound under 350 ms (a cough, a short "ji") never cuts the agent off.
{
  const c = fakeCall('explain', { heard: [], lineMs: 1500 });
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.call.state === 'speaking' && c.audioMs() > 200);
  for (const f of frames(Buffer.concat([tone(200, 12000), quiet(300)]))) { c.call.onAudio(f); await sleep(1); }
  assert.ok(!c.session.lines.some(l => l.text === 'Patient interrupted'));
  c.call.close('test over');
}

// Silence: "can you hear me?" after the listen timeout.
{
  const c = fakeCall('dose', { slot: 'morning', heard: [] });
  c.session.s.meds.forEach(() => {});
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.call.state === 'listening');
  c.call.listen = { ...c.call.listen, timeout: 0.05 };
  c.call.armListenTimer();
  await until(() => c.session.lines.some(l => l.text === 'Silence'));
  c.call.close('test over');
}
void mkdtempSync;

// ---------- realtime STT path (fake socket) ----------
const { bargeWordsPass } = await import('./stream.js');
for (const t of ['இருங்க இருங்க', 'ruko', 'wait', 'white tablet enna', 'रुको', 'ஒரு நிமிஷம்']) assert.ok(bargeWordsPass(t), t);
for (const t of ['ஆமா', 'ஆமாம்.', 'yes', 'haan', 'இல்லை', 'no']) assert.ok(bargeWordsPass(t), `${t}: yes and no are answers, they stop the agent`);
for (const t of ['ம்ம்', 'mm mm', 'ohh', 'uhh uhh', 'ok ok', '', 'tablet']) assert.ok(!bargeWordsPass(t), t);

function rtCall(type, { slot = null, lineMs = 1500, llm = async () => ({ intent: 'unclear' }), ttsStream = false } = {}) {
  const sent = [], rt = { sent: 0, closed: false };
  const ws = { readyState: 1, send: m => sent.push(JSON.parse(m)) };
  const session = { s: startCall({ type, p: P, slot }), lines: [], effects: [] };
  let outcome = null;
  const tts = ttsStream ? async function* () { for (let i = 0; i < 5; i++) { await sleep(5); yield tone(lineMs / 5); } } : async () => tone(lineMs);
  const call = new StreamCall({
    ws, session, talk: llm, finish: o => { outcome ??= o; }, hangup: async () => {},
    deps: { recorder: null, tts, stt: async () => { throw new Error('batch STT must not be used'); }, openStt: async (lang, on) => Object.assign(rt, { on, lang, send: () => { rt.sent++; }, close: () => { rt.closed = true; } }) },
  });
  const voice = async (ms, amp = 12000) => { for (const f of frames(tone(ms, amp))) { call.onAudio(f); await sleep(1); } for (const f of frames(quiet(TUNING.endMs + 60))) { call.onAudio(f); await sleep(1); } };
  return { call, session, sent, rt, voice, done: () => outcome, audioMs: () => sent.filter(m => m.event === 'playAudio').length * 20 };
}

// 2+ words over the agent: it pauses on her voice, stops on her words, and answers them.
{
  let asked = null;
  const c = rtCall('explain', { llm: async (req, onSentence) => { asked = req.utterance; onSentence('அது Glycomet அம்மா.'); onSentence('காலையில போடுங்க.'); return { intent: 'answered', reply: 'அது Glycomet அம்மா. காலையில போடுங்க.', reply_english: 'That is Glycomet.', streamed: true }; } });
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.rt.on && c.call.state === 'speaking' && c.audioMs() > 300);
  const voicing = c.voice(400);
  await sleep(450);
  assert.equal(c.call.state, 'speaking', 'sound alone never stops the agent');
  assert.ok(c.rt.sent > 0, 'audio goes to the realtime STT');
  c.rt.on.onPartial('இருங்க இருங்க');
  assert.equal(c.call.state, 'listening', 'two words: the agent stays stopped');
  await voicing;
  c.rt.on.onFinal('இருங்க இருங்க, white tablet எது?');
  await until(() => asked !== null);
  await until(() => c.session.lines.some(l => l.who === 'agent' && /Glycomet அம்மா\. காலையில/.test(l.text)));
  assert.ok(!c.sent.some(m => m.event === 'clearAudio'));
  c.call.close('test over');
}

// Fillers ("ம்ம்", "mm mm", "ok ok") and plain noise over the agent: it never stops, not even for a moment.
{
  const c = rtCall('explain');
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.rt.on && c.call.state === 'speaking' && c.audioMs() > 400);
  const at = c.audioMs();
  const voicing = c.voice(500);
  c.rt.on.onPartial('ம்ம்'); c.rt.on.onPartial('mm mm'); c.rt.on.onFinal('ok ok');
  await voicing;
  await until(() => c.audioMs() > at + 600);
  assert.ok(!c.session.lines.some(l => l.text === 'Patient interrupted'), 'no stop on fillers or noise');
  assert.notEqual(c.call.state, 'paused');
  assert.equal(c.done(), null);
  c.call.close('test over');
}

// A dose call end to end on the realtime path with streamed TTS: "எடுத்துட்டேன்" saves the dose.
{
  const c = rtCall('dose', { slot: 'morning', lineMs: 200, ttsStream: true });
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.rt.on && c.call.state === 'listening');
  assert.ok(c.audioMs() >= 180, 'streamed TTS chunks were played');
  await c.voice(300);
  c.rt.on.onFinal('எடுத்துட்டேன்');
  await until(() => c.call.s.phase === 'confirm' && c.call.state === 'listening'); // "just to confirm?"
  await c.voice(300); c.rt.on.onFinal('ஆமா');
  await until(() => c.call.s.phase === 'closing' && c.call.state === 'listening');
  assert.equal(c.done(), null, '"anything else?" before hanging up');
  c.rt.on.onFinal('இல்ல, போதும்');
  await until(() => c.done());
  assert.equal(c.done(), 'taken');
  assert.ok(c.rt.closed, 'the STT socket is closed with the call');
}
// The real call that went wrong: noise heard as "ஆமாம்", the agent says thanks and goodbye, the patient says
// "இல்லை, நான் போடல" over it. The goodbye stops, nothing is saved as taken, and the call goes on.
{
  let hung = 0;
  const c = rtCall('dose', { slot: 'morning', lineMs: 1500 });
  c.call.hangup = async () => { hung++; };
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.rt.on && c.call.state === 'listening');
  c.rt.on.onFinal('ஆமாம்.');
  await until(() => c.call.s.phase === 'confirm' && c.call.state === 'listening', 12000); // "just to confirm, you took both?"
  assert.ok(!c.session.effects.some(e => e.kind === 'dose'), 'nothing saved before the confirmation');
  c.rt.on.onFinal('இல்லை, நான் போடல.'); // the confirmation catches the correction
  await until(() => c.call.s.phase === 'help' && c.call.state === 'listening', 12000); // "can you take them now?"
  c.rt.on.onFinal('இல்ல, இப்போ முடியாது');
  await until(() => c.call.s.phase === 'closing' && /not yet/.test(c.call.s.pending?.outcome ?? '') && c.call.state === 'listening', 12000);
  c.rt.on.onFinal('இல்ல');
  await until(() => c.done());
  assert.equal(hung, 1);
  assert.ok(!c.session.effects.some(e => e.kind === 'dose' && e.status === 'taken'), 'not saved as taken');
  assert.ok(c.session.effects.some(e => e.kind === 'retry'), 'called back later instead');
}
assert.ok(bargeWordsPass('இல்லை.') && bargeWordsPass('no') && bargeWordsPass('नहीं'), '"no" always stops the agent');

// End call: "busy, call later" -> the goodbye plays to the end, then the line is hung up (once).
{
  let hung = 0, sentAtHangup = -1;
  const c = rtCall('dose', { slot: 'morning', lineMs: 300, llm: async () => ({ intent: 'end_call', reply: '' }) });
  c.call.hangup = async () => { hung++; sentAtHangup = c.audioMs(); };
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.rt.on && c.call.state === 'listening');
  const before = c.audioMs();
  c.rt.on.onFinal('இப்போ வெளிய இருக்கேன், அப்புறம் கூப்பிடுங்க'); // "later" (out of the house): call-back, no "take it now"
  await until(() => c.call.s.phase === 'closing' && c.call.state === 'listening', 12000);
  assert.ok(!c.session.lines.some(l => /இப்போ போட்டுக்கலாமா/.test(l.text ?? '')), 'no "can you take it now?" to someone outside');
  const atBye = c.audioMs();
  c.rt.on.onFinal('இல்ல');
  await until(() => hung > 0);
  assert.ok(sentAtHangup >= atBye + 280, 'the goodbye line was fully sent before hanging up');
  assert.match(c.done(), /calling back later/);
  assert.ok(c.session.effects.some(e => e.kind === 'retry'));
  await sleep(200);
  assert.equal(hung, 1);
}
// Third real call: "இல்ல போடலையே" -> call-back; "ஆ சரிங்க" at "anything else?" ends it without the LLM;
// "ஆமாம்" over the goodbye agrees with it: the goodbye plays once and the call-back is kept.
{
  let asked = 0, hung = 0;
  const c = rtCall('dose', { slot: 'morning', lineMs: 1200, llm: async () => { asked++; return { intent: 'end_call' }; } });
  c.call.hangup = async () => { hung++; };
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.rt.on && c.call.state === 'listening');
  c.rt.on.onFinal('இல்ல போடலையே.');
  await until(() => c.call.s.phase === 'help' && c.call.state === 'listening', 12000); // offered to wait while they take it
  c.rt.on.onFinal('இப்போ இல்ல, அப்புறம் போடறேன்');
  await until(() => c.call.s.phase === 'closing' && c.call.state === 'listening', 12000);
  c.rt.on.onFinal('ஆ சரிங்க.');
  await until(() => c.call.ending && c.call.state === 'speaking');
  assert.equal(asked, 0, 'a plain "ok" needs no LLM');
  c.rt.on.onPartial('ஆமாம்'); c.rt.on.onFinal('ஆமாம்.');
  await until(() => c.done(), 12000);
  assert.equal(c.session.lines.filter(l => /வச்சிடறேன்/.test(l.text ?? '')).length, 1, 'goodbye said once');
  assert.ok(c.session.effects.some(e => e.kind === 'retry'), 'the call-back is kept');
  assert.match(c.done(), /not yet/);
  assert.equal(hung, 1);
}
// She hangs up at "anything else?": the dose she confirmed is still saved.
{
  const c = rtCall('dose', { slot: 'morning', lineMs: 200 });
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.rt.on && c.call.state === 'listening');
  c.rt.on.onFinal('எடுத்துட்டேன்');
  await until(() => c.call.s.phase === 'confirm' && c.call.state === 'listening');
  c.rt.on.onFinal('ஆமா');
  await until(() => c.call.s.phase === 'closing');
  c.call.onMessage(JSON.stringify({ event: 'stop' }));
  assert.equal(c.done(), 'taken');
  assert.ok(c.session.effects.some(e => e.kind === 'dose' && e.status === 'taken'));
}
// English on Deepgram Flux: an eager end of turn starts the reply early but holds its audio; EndOfTurn with the
// same words releases it, TurnResumed (she was only pausing) puts the call back as it was.
{
  const c = rtCall('dose', { slot: 'morning', lineMs: 200 });
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.rt.on && c.call.state === 'listening');
  const before = c.audioMs(), lines = c.session.lines.length, phase = c.call.s.phase;
  c.rt.on.onEager('yes I took them');
  await sleep(150);
  assert.equal(c.audioMs(), before, 'eager reply is held, nothing played yet');
  c.rt.on.onResumed();
  assert.equal(c.call.s.phase, phase, 'state put back');
  assert.equal(c.session.lines.length, lines);
  assert.ok(!c.session.effects.length && c.call.state === 'listening');
  c.rt.on.onEager('yes I took both of them');
  await sleep(100);
  assert.equal(c.audioMs(), before);
  c.rt.on.onFinal('Yes, I took both of them.');
  await until(() => c.audioMs() > before + 150);
  assert.equal(c.call.s.phase, 'confirm', 'confirmed: the held reply plays ("just to confirm, you took both?")');
  c.call.close('test over');
}
// Flux is only asked for English; Tamil and Hindi go to Sarvam.
{
  const { _test } = await import('./voice.js');
  const flux = _test.RT_STT.find(p => p.id === 'deepgram-flux');
  assert.deepEqual(flux.langs, ['en']);
  assert.match(flux.url(), /model=flux-general-en.*eot_threshold=0\.7.*eager_eot_threshold=0\.6.*eot_timeout_ms=5000/);
  assert.equal(flux.read({ type: 'TurnInfo', event: 'EagerEndOfTurn', transcript: 'yes' }).type, 'eager');
  assert.equal(flux.read({ type: 'TurnInfo', event: 'TurnResumed' }).type, 'resumed');
  assert.equal(flux.read({ type: 'TurnInfo', event: 'EndOfTurn', transcript: 'yes' }).type, 'final');
}
// The STT socket dies mid-call (a key ran out): it reconnects on the next key and what she said meanwhile is sent.
{
  let opens = 0, sentAfter = 0;
  const c = rtCall('dose', { slot: 'morning', lineMs: 200 });
  const first = c.call.openStt;
  c.call.openStt = async (lang, on) => { opens++; if (opens === 1) return first(lang, on); return { name: 'second key', send: () => { sentAfter++; }, close() {} }; };
  c.call.onMessage(JSON.stringify({ event: 'start', start: {} }));
  await until(() => c.rt.on && c.call.state === 'listening');
  c.rt.on.onError(new Error('quota_exceeded'));
  assert.ok(c.call.reconnecting || c.call.rt?.name === 'second key');
  for (const f of frames(tone(200))) c.call.onAudio(f);
  await until(() => c.call.rt?.name === 'second key');
  assert.equal(opens, 2);
  assert.ok(sentAfter > 0, 'audio heard while reconnecting was sent');
  c.call.close('test over');
}
console.log('stream checks passed');
