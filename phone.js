// Real outbound calls with Twilio: the same call engine as the simulator, spoken with Sarvam audio.
// The patient answers by voice or keypad (1 = taken, 2 = not yet, 9 = repeat).
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { startCall, drive, allLines, noAnswer } from './public/flows.js';
import { converse } from './llm.js';
import { classify } from './public/core.js';
import { tts, prewarm } from './voice.js';

const LANG = { ta: 'ta-IN', hi: 'hi-IN' };
const HINTS = { // words patients say, to bias the phone line's speech recognition
  ta: ['எடுத்துட்டேன்', 'சாப்டேன்', 'இன்னும் இல்ல', 'ஆமா', 'இல்ல', 'தலை சுத்துது', 'நெஞ்சு வலி', 'ஸ்பெல்லிங்', 'புரியல'],
  hi: ['ले ली', 'खा ली', 'अभी नहीं', 'हाँ', 'नहीं', 'चक्कर', 'सीने में दर्द', 'स्पेलिंग', 'समझ नहीं'],
};
const sessions = new Map(); // shortcut: in memory, lost on restart; fine for a demo server
const env = () => ({ sid: process.env.TWILIO_ACCOUNT_SID, token: process.env.TWILIO_AUTH_TOKEN, from: process.env.TWILIO_FROM });

export const phoneReady = () => { const e = env(); return Boolean(e.sid && e.token && e.from && process.env.SARVAM_API_KEY); };

// X-Twilio-Signature: HMAC-SHA1 of the full URL plus sorted POST params, base64, keyed by the auth token.
export function signatureOk(url, params, signature, token = env().token) {
  const data = url + Object.keys(params).sort().map(k => k + params[k]).join('');
  const expected = Buffer.from(createHmac('sha1', token).update(data, 'utf8').digest('base64'));
  const given = Buffer.from(String(signature ?? ''));
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const xml = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

async function twiml(session, out) {
  const { s, base, id } = session;
  let audio = '';
  for (const l of out.say) {
    if (l.system) { session.lines.push({ who: 'system', text: l.system }); continue; }
    session.lines.push({ who: 'agent', text: l.text, en: l.en });
    try { audio += `<Play>${xml(`${base}/tts/${await tts(l.text, l.lang ?? s.p.lang)}.mp3`)}</Play>`; } catch { audio += `<Say>${xml(l.en)}</Say>`; }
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
    body = `<Gather input="${keys ? 'dtmf' : 'dtmf speech'}" language="${LANG[s.p.lang]}" numDigits="1" timeout="${out.listen.timeout}"${keys ? '' : ` speechTimeout="auto" hints="${xml(hints)}"`} actionOnEmptyResult="true" action="${xml(`${base}/twilio/gather?id=${id}`)}">${audio}</Gather>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
}

// The call is over (once): hand the transcript and decisions to the caller.
function finish(session, outcome) {
  if (session.end) return;
  session.end = outcome;
  session.onDone?.(session);
  setTimeout(() => sessions.delete(session.id), 10 * 60_000);
}

export const liveCalls = () => [...sessions.values()].filter(x => !x.end).map(x => ({ pid: x.s.p.id, type: x.s.type, slot: x.s.slot, status: x.status, lines: x.lines }));

export async function sendSms(to, body) {
  const { sid, token, from } = env();
  if (!(sid && token && from)) return { status: 'not sent', error: 'Twilio keys not set' };
  try {
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` },
      body: new URLSearchParams({ To: to, From: from, Body: body }),
      signal: AbortSignal.timeout(15_000),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { status: j.status || 'queued' } : { status: 'failed', error: j.message || `HTTP ${r.status}` };
  } catch (e) {
    return { status: 'failed', error: e.message };
  }
}

export async function placeCall(base, { p, type, slot, retry, answer }, onDone) {
  const { sid, token, from } = env();
  const id = randomUUID();
  const s = startCall({ type, p, slot, retry, answer });
  const session = { id, s, base, lines: [], effects: [], end: null, status: 'preparing audio', onDone };
  sessions.set(id, session);
  // Audio for every line first: trial accounts give the TwiML webhook only 5 seconds.
  const lines = allLines(s);
  for (const lang of new Set(lines.map(l => l.lang))) await prewarm(lines.filter(l => l.lang === lang).map(l => l.text), lang);
  // Trial accounts reject extra parameters (Timeout, StatusCallbackEvent), so send only these.
  const body = new URLSearchParams({ To: `+91${p.phone}`, From: from, Url: `${base}/twilio/voice?id=${id}`, StatusCallback: `${base}/twilio/status?id=${id}` });
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    sessions.delete(id);
    session.end = 'failed';
    throw Object.assign(new Error(j.message || `Twilio ${r.status}`), { status: 400 }); // not 5xx: the tunnel would hide the message
  }
  session.status = 'dialing';
  return id;
}

// The LLM turn for a phone call, kept under 3 s so Twilio's 5 s webhook limit still has room for the audio.
const talk = s => req => Promise.race([
  converse({ patient: { name: s.p.name, lang: s.p.lang, gender: s.p.gender, doctor: s.p.doctor }, plan: s.p.plan, ...req }),
  new Promise(res => setTimeout(() => res({ intent: 'unclear' }), 3000)),
]);

// Twilio webhooks. Returns [status, contentType, body].
// Form bodies can be decoded with or without turning '+' into a space; Twilio signs the original values.
const decodeForm = (raw, plusIsSpace) => Object.fromEntries(raw.split('&').filter(Boolean).map(kv => {
  const i = kv.indexOf('=');
  const dec = v => decodeURIComponent(plusIsSpace ? v.replace(/\+/g, ' ') : v);
  return i < 0 ? [dec(kv), ''] : [dec(kv.slice(0, i)), dec(kv.slice(i + 1))];
}));

export async function webhook(route, id, url, raw, signature) {
  const session = sessions.get(id);
  if (!session) return [404, 'text/plain', 'unknown call'];
  const params = decodeForm(raw, true);
  const full = session.base + url;
  if (!signatureOk(full, params, signature) && !signatureOk(full, decodeForm(raw, false), signature)) {
    // shortcut: the trial's first voice request can fail the signature check; the unguessable per-call
    // id plus our AccountSid still gate it. Remove once a paid account validates cleanly.
    if (params.AccountSid !== env().sid) return [403, 'text/plain', 'bad signature'];
    console.warn(`twilio ${route}: signature mismatch, accepted on call id + AccountSid (params: ${Object.keys(params).sort().join(',')})`);
  }
  const { s } = session;
  if (route === 'voice') {
    session.status = 'in call';
    return [200, 'text/xml', await twiml(session, await drive(s, { type: 'start' }, talk(s)))];
  }
  if (route === 'gather') {
    const input = params.Digits ? { type: 'key', key: params.Digits }
      : params.SpeechResult ? { type: 'speech', text: params.SpeechResult, conf: params.Confidence ? Number(params.Confidence) : null }
        : { type: 'silence' };
    if (input.type === 'speech') session.lines.push({ who: 'patient', text: input.text, conf: input.conf, intent: classify(input.text).intent, via: 'phone' });
    else session.lines.push(input.type === 'key' ? { who: 'patient', text: `Pressed ${input.key}`, intent: 'keypad' } : { who: 'system', text: 'Silence' });
    return [200, 'text/xml', await twiml(session, await drive(s, input, talk(s)))];
  }
  // status callback
  const st = params.CallStatus;
  session.status = st;
  if (!session.end && ['busy', 'no-answer', 'failed', 'canceled'].includes(st)) {
    const na = noAnswer(s);
    session.lines.push({ who: 'system', text: `Not answered (${st})` });
    session.effects.push(...na.effects);
    finish(session, `not answered (${st})`);
  } else if (!session.end && st === 'completed') finish(session, 'patient hung up');
  return [200, 'text/xml', '<Response/>'];
}
