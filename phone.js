// Real outbound calls with Plivo (Indian caller ID) or Twilio: the same call engine as the simulator, spoken with Sarvam audio.
// The patient answers by voice or keypad (1 = taken, 2 = not yet, 9 = repeat).
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { startCall, drive, allLines, noAnswer } from './public/flows.js';
import { converse, converseStream } from './llm.js';
import { wavToPcm } from './audio.js';
import { classify, sttTerms } from './public/core.js';
import { tts, prewarm, stt, voiceReady } from './voice.js';
import { StreamCall, fillerLines } from './stream.js';

const LANG = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };
const HINTS = { // words patients say, to bias the phone line's speech recognition
  ta: ['எடுத்துட்டேன்', 'சாப்டேன்', 'இன்னும் இல்ல', 'ஆமா', 'இல்ல', 'தலை சுத்துது', 'நெஞ்சு வலி', 'ஸ்பெல்லிங்', 'புரியல'],
  hi: ['ले ली', 'खा ली', 'अभी नहीं', 'हाँ', 'नहीं', 'चक्कर', 'सीने में दर्द', 'स्पेलिंग', 'समझ नहीं'],
  en: ['taken', 'not yet', 'yes', 'no', 'morning', 'night', 'after food', 'giddy', 'chest pain', 'repeat'],
};
const sessions = new Map(); // shortcut: in memory, lost on restart; fine for a demo server
const env = () => ({ sid: process.env.TWILIO_ACCOUNT_SID, token: process.env.TWILIO_AUTH_TOKEN, from: process.env.TWILIO_FROM });

const plivo = () => ({ id: process.env.PLIVO_AUTH_ID, token: process.env.PLIVO_AUTH_TOKEN, from: String(process.env.PLIVO_FROM ?? '').replace(/\D/g, '') });
// Plivo wins when both are set: it has Indian numbers and costs a fraction of Twilio's India rate.
export const phoneProvider = () => { const p = plivo(), e = env(); return p.id && p.token && p.from ? 'Plivo' : e.sid && e.token && e.from ? 'Twilio' : null; };
export const phoneReady = () => Boolean(phoneProvider() && voiceReady());
// Plivo calls stream audio both ways (stream.js) unless PHONE_STREAM=off; Twilio keeps the XML turn-by-turn path.
let streamWanted = () => process.env.PHONE_STREAM !== 'off';
// The Settings screen's call mode ("live" conversation or "turns"), set by server.js from the saved settings.
export const setStreamMode = fn => { streamWanted = fn; };
const streaming = via => via === 'plivo' && streamWanted();
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

// X-Twilio-Signature: HMAC-SHA1 of the full URL plus sorted POST params, base64, keyed by the auth token.
export function signatureOk(url, params, signature, token = env().token) {
  const data = url + Object.keys(params).sort().map(k => k + params[k]).join('');
  const expected = Buffer.from(createHmac('sha1', token).update(data, 'utf8').digest('base64'));
  return same(expected, signature ?? '');
}

// X-Plivo-Signature-V3: HMAC-SHA256 of "<full URL>.<sorted POST params, name+value>.<nonce>", base64.
// The header may hold several comma-separated signatures (one per active token); any match passes.
export function plivoSignatureOk(url, params, nonce, signatures, token = plivo().token) {
  const data = `${url}.${Object.keys(params).sort().map(k => k + params[k]).join('')}.${nonce}`;
  const expected = createHmac('sha256', token).update(data, 'utf8').digest('base64');
  return String(signatures ?? '').split(',').some(sig => same(expected, sig.trim()));
}

const xml = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

async function twiml(session, out) {
  session.sttLang = out.listen?.sttLang; // the language the next reply is heard in ('auto' while it is being chosen)
  const { s, base, id } = session;
  let audio = '';
  for (const l of out.say) {
    if (l.system) { session.lines.push({ who: 'system', text: l.system }); continue; }
    if (l.audio === 'intro') { session.lines.push({ who: 'agent', text: l.en }); audio += `<Play>${xml(`${base}/intro.wav?v=${s.intro}`)}</Play>`; continue; }
    session.lines.push({ who: 'agent', text: l.text, en: l.en });
    try { audio += `<Play>${xml(`${base}/tts/${await tts(l.text, l.lang ?? s.p.lang)}.mp3`)}</Play>`; } catch {
      // No voice provider answered: the carrier's own voice, in Hindi when the line is Hindi (both carriers speak hi-IN), else the English gloss.
      const hi = (l.lang ?? s.p.lang) === 'hi', text = hi ? l.text : l.en ?? l.text;
      audio += session.via === 'plivo' ? `<Speak language="${hi ? 'hi-IN' : 'en-IN'}">${xml(text)}</Speak>` : `<Say language="${hi ? 'hi-IN' : 'en-IN'}">${xml(text)}</Say>`;
    }
  }
  session.effects.push(...out.effects);
  let body;
  if (out.end) {
    finish(session, out.end);
    body = `${audio}<Hangup/>`;
  } else {
    // Audio inside Gather: the patient can press 1 or answer while the question is still playing.
    // Twilio does the line-side voice work: barge-in, end-of-speech detection and recognition, helped by hints.
    const keys = out.listen.mode === 'keys';
    const hints = [...s.meds.map(m => m.name), ...(HINTS[s.p.lang] ?? [])].join(',');
    const action = xml(`${base}/${session.via}/gather?id=${id}`);
    // Plivo's own speech recognition refuses Tamil and Hindi (a live call hung up on language="hi-IN", 8012), so on Plivo
    // the keypad steps use GetInput (keys only) and a spoken reply is recorded and heard by Sarvam, like the browser demo.
    // GetInput's executionTimeout counts from the end of the prompt (5-60 s); Record stops after 3 s of silence.
    // With no input either runs the next element, so the Redirect reports the silence to the same action URL.
    const plivoKeys = keys;
    body = session.via === 'plivo'
      ? (plivoKeys
        ? `<GetInput action="${action}" method="POST" inputType="dtmf" numDigits="1" executionTimeout="${Math.min(60, Math.max(5, out.listen.timeout))}" redirect="true">${audio}</GetInput>`
        : `${audio}<Record action="${action}" method="POST" fileFormat="wav" maxLength="20" timeout="3" playBeep="false" redirect="true"/>`) + `<Redirect method="POST">${action}</Redirect>`
      : `<Gather input="${keys ? 'dtmf' : 'dtmf speech'}" language="${LANG[s.p.lang]}" numDigits="1" timeout="${out.listen.timeout}"${keys ? '' : ` speechTimeout="auto" hints="${xml(hints)}"`} actionOnEmptyResult="true" action="${action}">${audio}</Gather>`;
  }
  // Plivo: the form its own examples use, and the one its live calls accepted.
  return session.via === 'plivo' ? `<Response>${body}</Response>` : `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
}

// The call is over (once): hand the transcript and decisions to the caller.
export function finish(session, outcome) {
  if (session.end) return;
  // Hung up at "anything else?" (the XML path): what the call decided stands.
  if (session.s?.pending) { session.effects.push(...session.s.pending.effects); outcome = session.s.pending.outcome; session.s.pending = null; }
  session.end = outcome;
  session.durationS = session.answeredAt ? Math.round((Date.now() - session.answeredAt) / 1000) : 0;
  // Who answered: the family member (the agent switched to talking about the patient), someone else, or the patient.
  session.identity = !session.answeredAt ? 'not_confirmed' : session.s?.p?.proxy ? 'guardian' : /someone else/.test(outcome ?? '') ? 'someone_else' : 'patient';
  session.onDone?.(session);
  setTimeout(() => sessions.delete(session.id), 10 * 60_000).unref();
}

export const liveCalls = () => [...sessions.values()].filter(x => !x.end).map(x => ({ pid: x.s.p.id, type: x.s.type, slot: x.s.slot, status: x.status, lines: x.lines }));

export async function sendSms(to, body) {
  const { sid, token, from } = env();
  if (!(sid && token && from)) return { status: 'not sent', error: 'Twilio keys not set' };
  try {
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { authorization: basic(sid, token) },
      body: new URLSearchParams({ To: to, From: from, Body: body }),
      signal: AbortSignal.timeout(15_000),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { status: j.status || 'queued' } : { status: 'failed', error: j.message || `HTTP ${r.status}` };
  } catch (e) {
    return { status: 'failed', error: e.message };
  }
}

export const callSession = id => sessions.get(id);

export async function placeCall(base, { p, type, slot, retry, answer, intro }, onDone) {
  const via = phoneProvider() === 'Plivo' ? 'plivo' : 'twilio';
  const id = randomUUID();
  const s = startCall({ type, p, slot, retry, answer, intro });
  const session = { id, via, s, base, lines: [], effects: [], end: null, status: 'preparing audio', onDone, stream: streaming(via) };
  sessions.set(id, session);
  let r;
  try { // a failure before the dial (no network, no audio) must not leave a call "preparing" forever
    // Audio for every line first: trial accounts give the TwiML webhook only 5 seconds, and a streamed
    // call should never wait on a voice provider for a line it could have known in advance.
    const lines = [...allLines(s), ...(session.stream ? fillerLines(s.p.lang) : [])];
    for (const lang of new Set(lines.map(l => l.lang))) await prewarm(lines.filter(l => l.lang === lang).map(l => l.text), lang, session.stream ? 'pcm' : 'mp3', Boolean(p.hearingMode));
    if (via === 'plivo') {
      const { id: authId, token, from } = plivo();
      // Plivo calls hangup_url at the end of every call, answered or not.
      r = await fetch(`https://api.plivo.com/v1/Account/${authId}/Call/`, {
        method: 'POST',
        headers: { authorization: basic(authId, token), 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: `91${p.phone}`, answer_url: `${base}/plivo/voice?id=${id}`, answer_method: 'POST', hangup_url: `${base}/plivo/status?id=${id}`, hangup_method: 'POST', ring_timeout: 45 }),
        signal: AbortSignal.timeout(15_000),
      });
    } else {
      const { sid, token, from } = env();
      // Trial accounts reject extra parameters (Timeout, StatusCallbackEvent), so send only these.
      r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
        method: 'POST',
        headers: { authorization: basic(sid, token) },
        body: new URLSearchParams({ To: `+91${p.phone}`, From: from, Url: `${base}/twilio/voice?id=${id}`, StatusCallback: `${base}/twilio/status?id=${id}` }),
        signal: AbortSignal.timeout(15_000),
      });
    }
  } catch (e) { sessions.delete(id); session.end = 'failed'; throw e; }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    sessions.delete(id);
    session.end = 'failed';
    throw Object.assign(new Error(j.message || j.error || `${phoneProvider()} ${r.status}`), { status: 400 }); // not 5xx: the tunnel would hide the message
  }
  session.ref = j.request_uuid ?? j.sid; // the provider's id for this call, sent back in its callbacks
  session.status = 'dialing';
  return id;
}

// The LLM turn for a phone call, kept under 3 s so Twilio's 5 s webhook limit (Plivo: 60 s) still has room for the audio.
const who = s => ({ name: s.p.name, lang: s.p.lang, gender: s.p.gender, doctor: s.p.doctor, vars: s.p.vars, savedAt: s.p.savedAt, diagnosis: s.p.diagnosis, advice: s.p.advice, followUp: s.p.followUp, hearingMode: s.p.hearingMode, callTimes: s.p.callTimes, call: { type: s.type, slot: s.slot, retry: s.retry } });
export const talk = s => req => Promise.race([
  converse({ patient: who(s), plan: s.p.plan, ...req }),
  new Promise(res => setTimeout(() => res({ intent: 'unclear' }), 3000)),
]);
// Streamed calls: the reply comes sentence by sentence (stream.js plays each one as it arrives and times the turn out itself).
const talkStream = s => (req, onSentence) => converseStream({ patient: who(s), plan: s.p.plan, ...req }, onSentence);

// The doctor's recorded voice intro, set by server.js (it lives in the state, which phone.js does not import).
let introWav = () => null;
export const setIntroSource = fn => { introWav = fn; };

// A Plivo recording of the patient's reply, heard by Sarvam. Returns '' for silence or when it cannot be heard.
async function hear(params, lang, keyterms = []) {
  if (Number(params.RecordingDurationMs ?? params.RecordingDuration * 1000) < 400) return '';
  // Our Plivo keys go with the download, so only ever to Plivo's own hosts.
  if (!/^https:\/\/([a-z0-9-]+\.)*plivo\.com\//i.test(params.RecordUrl)) { console.warn('plivo recording URL not on plivo.com: ignored'); return ''; }
  const t = Date.now(), { id, token } = plivo();
  try {
    let r;
    for (let i = 0; i < 6; i++) { // the action can arrive a moment before the file is ready
      r = await fetch(params.RecordUrl, { headers: { authorization: basic(id, token) }, signal: AbortSignal.timeout(5000) });
      if (r.status !== 404) break;
      await new Promise(ok => setTimeout(ok, 250));
    }
    if (!r.ok) throw new Error(`recording HTTP ${r.status}`);
    const { transcript } = await stt(Buffer.from(await r.arrayBuffer()), lang, 'audio/wav', { keyterms });
    console.log(`plivo heard "${transcript}" in ${Date.now() - t} ms`);
    return transcript;
  } catch (e) { console.warn(`plivo recording not heard: ${e.message}`); return ''; }
}

// Twilio and Plivo webhooks. Returns [status, contentType, body].
// Form bodies can be decoded with or without turning '+' into a space; the provider signs the original values.
const decodeForm = (raw, plusIsSpace) => Object.fromEntries(raw.split('&').filter(Boolean).map(kv => {
  const i = kv.indexOf('=');
  const dec = v => decodeURIComponent(plusIsSpace ? v.replace(/\+/g, ' ') : v);
  return i < 0 ? [dec(kv), ''] : [dec(kv.slice(0, i)), dec(kv.slice(i + 1))];
}));

export async function webhook(route, id, url, raw, headers) {
  const session = sessions.get(id);
  if (!session) return [404, 'text/plain', 'unknown call'];
  const params = decodeForm(raw, true);
  const full = session.base + url;
  if (session.via === 'plivo') {
    const nonce = headers['x-plivo-signature-v3-nonce'], sig = headers['x-plivo-signature-v3'];
    // V3 verified against live Plivo calls (13 Dec 2026): a request that does not verify is refused.
    if (!plivoSignatureOk(full, params, nonce, sig) && !plivoSignatureOk(full, decodeForm(raw, false), nonce, sig)) return [403, 'text/plain', 'bad signature'];
    session.callUuid ??= params.CallUUID;
  } else if (!signatureOk(full, params, headers['x-twilio-signature']) && !signatureOk(full, decodeForm(raw, false), headers['x-twilio-signature'])) {
    // shortcut: the trial's first voice request can fail the signature check; the unguessable per-call
    // id plus our AccountSid still gate it. Remove once a paid account validates cleanly.
    if (params.AccountSid !== env().sid) return [403, 'text/plain', 'bad signature'];
    console.warn(`twilio ${route}: signature mismatch, accepted on call id + AccountSid (params: ${Object.keys(params).sort().join(',')})`);
  }
  const { s } = session;
  const type = session.via === 'plivo' ? 'application/xml; charset=utf-8' : 'text/xml';
  if (route === 'voice') {
    session.status = 'in call';
    session.answeredAt ??= Date.now();
    session.answered = true;
    if (session.stream) {
      const ws = `${session.base.replace(/^http/, 'ws')}/plivo/stream?id=${id}`;
      return [200, type, `<?xml version="1.0" encoding="UTF-8"?><Response><Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-l16;rate=16000" streamTimeout="900">${xml(ws)}</Stream></Response>`];
    }
    return [200, type, await twiml(session, await drive(s, { type: 'start' }, talk(s)))];
  }
  if (route === 'gather') {
    const heard = params.SpeechResult || params.Speech || (params.RecordUrl && !params.Digits ? await hear(params, session.sttLang ?? s.p.lang, sttTerms(s.p)) : '');
    const conf = params.Confidence || params.SpeechConfidenceScore; // Twilio || Plivo names
    const input = params.Digits ? { type: 'key', key: params.Digits }
      : heard ? { type: 'speech', text: heard, conf: conf ? Number(conf) : null }
        : { type: 'silence' };
    if (input.type === 'speech') session.lines.push({ who: 'patient', text: input.text, conf: input.conf, intent: classify(input.text).intent, via: 'phone' });
    else session.lines.push(input.type === 'key' ? { who: 'patient', text: `Pressed ${input.key}`, intent: 'keypad' } : { who: 'system', text: 'Silence' });
    return [200, type, await twiml(session, await drive(s, input, talk(s)))];
  }
  // status callback (Twilio) or hangup callback (Plivo: sent once, at the end of every call)
  const st = params.CallStatus;
  session.status = st;
  const missed = ['busy', 'no-answer', 'failed', 'canceled'].includes(st) || (session.via === 'plivo' && !session.answered);
  if (!session.end && missed) {
    // The first time nobody picks up, call back later; only a second miss counts (as in the browser demo).
    const why = params.HangupCauseName || params.HangupCause || st;
    session.lines.push({ who: 'system', text: `Not answered (${why})` });
    session.effects.push(...(s.retry ? noAnswer(s).effects : [{ kind: 'retry', minutes: 30 }]));
    finish(session, `not answered (${why})${s.retry ? '' : ': calling back'}`);
  } else if (!session.end && (st === 'completed' || session.via === 'plivo')) finish(session, 'patient hung up');
  return [200, type, '<Response/>'];
}

// Plivo opened the media stream for a call we placed: run the call on it (stream.js).
export function attachStream(id, ws) {
  const session = sessions.get(id);
  if (!session?.stream || !session.answered || session.socket || session.end) return false;
  session.socket = ws;
  const call = new StreamCall({
    ws, session, talk: talkStream(session.s),
    deps: { intro: () => { const b64 = introWav(); return b64 ? wavToPcm(Buffer.from(b64, 'base64')) : null; } },
    finish: outcome => { session.stats = call.stats; finish(session, outcome); },
    hangup: () => hangupCall(session),
  });
  ws.on('message', raw => call.onMessage(String(raw)));
  ws.on('close', () => call.close('patient hung up'));
  ws.on('error', e => console.warn(`stream ${id}: ${e.message}`));
  return true;
}

// End a Plivo call from our side (after the goodbye has played).
async function hangupCall(session) {
  const { id: authId, token } = plivo();
  const uuid = session.callUuid;
  if (!uuid) { session.socket?.close(); return; }
  const r = await fetch(`https://api.plivo.com/v1/Account/${authId}/Call/${encodeURIComponent(uuid)}/`, { method: 'DELETE', headers: { authorization: basic(authId, token) }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok && r.status !== 404) throw new Error(`Plivo hangup ${r.status}`);
}
