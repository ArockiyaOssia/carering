// Voice providers, each optional, tried in order:
//   text-to-speech: Sarvam Bulbul v3 -> ElevenLabs Flash v2.5 (Tamil, Hindi, English)
//   speech-to-text: Sarvam Saaras v4 -> ElevenLabs Scribe v2 -> Groq Whisper large-v3
// (Scribe writes colloquial Tamil far better than Whisper; Whisper is the fast last resort.)
// A provider that refuses for billing or auth (401/402/403) is skipped for 10 minutes, so one empty
// account costs one failed request, not one per line. Numbered keys (ELEVENLABS_API_KEY_2, GROQ_KEY_3 ...)
// are rotated on quota errors. Audio is cached on disk, so each line is paid for once:
//   .cache/tts/<id>.mp3 for the browser and the XML phone path, .cache/tts/<id>.pcm (16 kHz) for streamed calls.
// After switching voices, delete .cache/tts so old lines are not reused.
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pcmToWav, wavToPcm } from './audio.js';
import { classify as classifyKey, keysFor, pool, withPool } from './keys.js';

const DIR = process.env.CARERING_TTS_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache', 'tts'); // tests use a scratch folder
const LANG = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN', auto: 'unknown' };
// bulbul:v3 voice (SARVAM_SPEAKER) and the speaking pace.
// One voice for every language: a call can switch Tamil <-> English midway, and a different voice would sound
// like a second person joining the call.
const SARVAM_ONE = process.env.SARVAM_SPEAKER || 'kavitha';
const SARVAM_SPEAKER = { ta: SARVAM_ONE, hi: SARVAM_ONE, en: SARVAM_ONE };
const SARVAM_PACE = Number(process.env.SARVAM_PACE) || 1.1; // 0.95 sounded slow and halting on a real call
// ElevenLabs voice: ELEVENLABS_VOICE_ID, else Sarah (the voice on the first real calls). One voice for all languages.
// ElevenLabs premade voices work on the free plan (library voices need a paid plan). Sarah reads Tamil and Hindi.
const ELEVEN_ONE = process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL';
const ELEVEN_VOICE = { ta: ELEVEN_ONE, hi: ELEVEN_ONE, en: ELEVEN_ONE }; // the same voice in every language
const ELEVEN_SPEED = Number(process.env.ELEVENLABS_SPEED) || 0.9; // 0.95 felt rushed for older patients on a real call (0.7-1.2)
const DOWN_MS = 10 * 60_000;

const down = new Map(); // provider -> time it may be tried again (set when every key is out)
const ENV_OF = {};
const isDown = id => (down.get(id) ?? 0) > Date.now() || (ENV_OF[id] ? pool(ENV_OF[id]).allOut() : false);
const httpError = (name, status, detail = '') => Object.assign(new Error(`${name} ${status}${detail ? ` ${detail}` : ''}`), { status, body: detail });
// A failed HTTP response as an error, with the body kept so a "no credits" body moves to the next key.
const failed = async (name, r) => httpError(name, r.status, (await r.text().catch(() => '')).slice(0, 300));

// Keys round robin (keys.js): a key out of credit, revoked or rate limited is skipped at once for the next.
// When every key of a provider is out, the provider itself is skipped for DOWN_MS.
async function withKeys(id, env, fn) {
  ENV_OF[id] = env;
  try { return await withPool(env, fn); } catch (e) {
    if (pool(env).allOut()) { down.set(id, Date.now() + DOWN_MS); console.warn(`${id}: every key is out (${e.message}); skipped for 10 minutes`); }
    throw e;
  }
}

// ---------- text-to-speech ----------

// Cartesia Sonic: the call voice (first audio ~0.1 s, one voice for Tamil, Hindi and English, reads code-mix).
// CARTESIA_VOICE_ID picks the voice (default Anitha, "Warm Guide", a Tamil voice that also speaks Hindi and English; picked on 13 Dec).
const CARTESIA = {
  voice: process.env.CARTESIA_VOICE_ID || 'd4470f50-295e-4e11-82a2-158d45bf6abc',
  model: process.env.CARTESIA_MODEL || 'sonic-3.5-2026-05-04',
  version: process.env.CARTESIA_VERSION || '2026-03-01',
};
// slow: hearing mode (the patient is hard of hearing), 20% slower.
const cartesiaBody = (text, lang, output_format, slow) => JSON.stringify({ model_id: CARTESIA.model, transcript: text, voice: { mode: 'id', id: CARTESIA.voice }, language: ['ta', 'hi', 'en'].includes(lang) ? lang : 'ta', output_format, ...(slow && { generation_config: { speed: 0.8 } }) });
const cartesiaFetch = (key, text, lang, output_format, slow = false) => fetch('https://api.cartesia.ai/tts/bytes', {
  method: 'POST',
  headers: { 'X-API-Key': key, 'Cartesia-Version': CARTESIA.version, 'content-type': 'application/json' },
  body: cartesiaBody(text, lang, output_format, slow),
  signal: AbortSignal.timeout(15_000),
});
const TTS = [
  {
    id: 'cartesia', name: 'Cartesia Sonic', env: 'CARTESIA_API_KEY',
    async synth(key, text, lang, format, slow) {
      const r = await cartesiaFetch(key, text, lang, format === 'pcm' ? { container: 'raw', encoding: 'pcm_s16le', sample_rate: 16000 } : { container: 'mp3', sample_rate: 44100, bit_rate: 128000 }, slow);
      if (!r.ok) throw await failed('Cartesia TTS', r);
      return Buffer.from(await r.arrayBuffer());
    },
  },
  {
    id: 'sarvam', name: 'Sarvam Bulbul', env: 'SARVAM_API_KEY',
    async synth(key, text, lang, format) {
      const r = await fetch('https://api.sarvam.ai/text-to-speech', {
        method: 'POST',
        headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ text, target_language_code: LANG[lang], model: 'bulbul:v3', speaker: SARVAM_SPEAKER[lang], pace: SARVAM_PACE, speech_sample_rate: format === 'pcm' ? 16000 : 24000, output_audio_codec: format === 'pcm' ? 'wav' : 'mp3' }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) throw await failed('Sarvam TTS', r);
      const audio = Buffer.concat((await r.json()).audios.map(a => Buffer.from(a, 'base64')));
      return format === 'pcm' ? wavToPcm(audio) : audio;
    },
  },
  {
    id: 'elevenlabs', name: 'ElevenLabs Flash', env: 'ELEVENLABS_API_KEY',
    async synth(key, text, lang, format) {
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVEN_VOICE[lang]}?output_format=${format === 'pcm' ? 'pcm_16000' : 'mp3_44100_64'}`, {
        method: 'POST',
        headers: { 'xi-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ text, model_id: 'eleven_flash_v2_5', language_code: lang, voice_settings: { stability: 0.6, similarity_boost: 0.8, speed: ELEVEN_SPEED } }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) throw await failed('ElevenLabs TTS', r);
      return Buffer.from(await r.arrayBuffer());
    },
  },
];
// ElevenLabs only by default (smoother and faster on calls); TTS_PROVIDERS=elevenlabs,sarvam adds Sarvam back as a backup.
// Cartesia first, ElevenLabs as the backup voice. TTS_PROVIDERS changes the order (sarvam can be added).
let TTS_ORDER = (process.env.TTS_PROVIDERS || 'cartesia,elevenlabs').split(',').map(x => x.trim());
const TTS_ALLOWED = [...TTS_ORDER];
// The Settings screen's voice choice: it can put an allowed provider first, never one the server turned off.
export const voiceProviders = () => Object.fromEntries(TTS.map(p => [p.id, TTS_ALLOWED.includes(p.id) && keysFor(p.env).length > 0]));
export const voiceChoice = () => TTS_ORDER[0];
export const setVoiceChoice = v => { if (TTS_ALLOWED.includes(v)) TTS_ORDER = [v, ...TTS_ALLOWED.filter(x => x !== v)]; };
const ttsProviders = () => TTS_ORDER.map(id => TTS.find(p => p.id === id)).filter(p => p && keysFor(p.env).length);
export const voiceReady = () => ttsProviders().length > 0;
export const voiceName = () => ttsProviders().filter(p => !isDown(p.id)).map(p => p.name)[0] ?? ttsProviders()[0]?.name ?? null;
export const audioPath = id => (/^[0-9a-f]{24}$/.test(id) ? path.join(DIR, `${id}.mp3`) : null);

const pending = new Map();
// The voice and pace are part of the id, so changing voice never replays old audio.
const cacheId = (text, lang, format, slow = false) => createHash('sha256').update(`v6|${slow ? 'slow|' : ''}${CARTESIA.voice}|${CARTESIA.model}|${ELEVEN_SPEED}|${format}|${lang}|${TTS_ORDER[0]}|${ELEVEN_VOICE[lang]}|${SARVAM_SPEAKER[lang]}|${SARVAM_PACE}|${text}`).digest('hex').slice(0, 24);

async function synthesize(text, lang, format, slow = false) {
  if (!LANG[lang] || lang === 'auto') throw new Error(`unsupported language ${lang}`);
  const id = cacheId(text, lang, format, slow), file = path.join(DIR, `${id}.${format}`);
  try { await access(file); return { id, file }; } catch { /* not cached yet */ }
  if (!pending.has(id)) {
    pending.set(id, (async () => {
      const errors = [];
      const usable = ttsProviders(), live = usable.filter(p => !isDown(p.id));
      for (const p of live.length ? live : usable) {
        try {
          const audio = await withKeys(p.id, p.env, key => p.synth(key, text, lang, format, slow));
          if (!audio.length) throw new Error(`${p.name}: empty audio`);
          await mkdir(DIR, { recursive: true });
          await writeFile(file, audio);
          return;
        } catch (e) { errors.push(e.message); }
      }
      throw new Error(`text-to-speech failed: ${errors.join('; ') || 'no voice key set'}`);
    })().finally(() => pending.delete(id)));
  }
  await pending.get(id);
  return { id, file };
}

// The id of an mp3 in the cache (served at /tts/<id>.mp3), generated if needed.
export async function tts(text, lang) { return (await synthesize(text, lang, 'mp3')).id; }
// The browser's /api/tts: { id, provider }. `only` (the Settings compare button) puts that provider first if allowed.
export async function speak(text, lang, only) {
  const was = TTS_ORDER;
  if (only && TTS_ALLOWED.includes(only)) TTS_ORDER = [only, ...TTS_ALLOWED.filter(x => x !== only)];
  try { return { id: await tts(text, lang), provider: TTS_ORDER[0] }; } finally { TTS_ORDER = was; }
}

// 16 kHz 16-bit mono PCM for a streamed phone call.
const pcmMemo = new Map(); // small in-memory copy of recent lines: a streamed call reads the same lines again and again
export async function ttsPcm(text, lang, slow = false) {
  const id = cacheId(text, lang, 'pcm', slow);
  if (pcmMemo.has(id)) return pcmMemo.get(id);
  const pcm = await readFile((await synthesize(text, lang, 'pcm', slow)).file);
  if (pcmMemo.size > 300) pcmMemo.delete(pcmMemo.keys().next().value);
  pcmMemo.set(id, pcm);
  return pcm;
}

// Streamed 16 kHz PCM for a live call: yields audio as the provider makes it, so a sentence starts
// playing ~300 ms after it is asked for instead of after the whole clip. Cached lines come back whole.
// ElevenLabs streams; Sarvam's REST answer arrives whole (one chunk). A provider is only abandoned
// for the next one before its first byte: a voice never changes in the middle of a sentence.
const STREAM_TTS = {
  // Cartesia streams raw 16 kHz PCM as it is made (first bytes in ~90-180 ms on test calls).
  cartesia: async function* (key, text, lang, slow) {
    const r = await cartesiaFetch(key, text, lang, { container: 'raw', encoding: 'pcm_s16le', sample_rate: 16000 }, slow);
    if (!r.ok) throw await failed('Cartesia TTS', r);
    let odd = null;
    for await (const c of r.body) {
      let b = Buffer.from(c);
      if (odd) { b = Buffer.concat([odd, b]); odd = null; }
      if (b.length % 2) { odd = b.subarray(b.length - 1); b = b.subarray(0, b.length - 1); }
      if (b.length) yield b;
    }
  },
  // Sarvam's streaming socket: first audio ~0.4 s after the text is sent (the REST call returns the whole clip in ~1.5-3 s,
  // which left gaps between sentences on a real call).
  sarvam: async function* (key, text, lang) {
    const { WebSocket } = await import('ws');
    const ws = new WebSocket('wss://api.sarvam.ai/text-to-speech/ws?model=bulbul:v3&send_completion_event=true', { headers: { 'Api-Subscription-Key': key } });
    const queue = []; let done = false, fail = null, wake = null;
    const poke = () => { const w = wake; wake = null; w?.(); };
    const timer = setTimeout(() => { fail ??= httpError('Sarvam TTS stream', 0, 'timed out'); poke(); ws.terminate(); }, 15_000);
    ws.on('unexpected-response', (_q, res) => { fail = httpError('Sarvam TTS stream', res.statusCode); poke(); });
    ws.on('error', e => { fail ??= httpError('Sarvam TTS stream', 0, e.message); poke(); });
    ws.on('close', () => { done = true; poke(); });
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'config', data: { target_language_code: LANG[lang], speaker: SARVAM_SPEAKER[lang], pace: SARVAM_PACE, output_audio_codec: 'linear16', speech_sample_rate: '16000', min_buffer_size: 30, max_chunk_length: 150 } }));
      ws.send(JSON.stringify({ type: 'text', data: { text } }));
      ws.send(JSON.stringify({ type: 'flush' }));
    });
    ws.on('message', raw => {
      let m; try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.type === 'audio' && m.data?.audio) queue.push(Buffer.from(m.data.audio, 'base64'));
      else if (m.type === 'event' && m.data?.event_type === 'final') { done = true; ws.close(); }
      else if (m.type === 'error') { const msg = String(m.data?.message ?? ''); fail = httpError('Sarvam TTS stream', /credit|quota/i.test(msg) ? 402 : /key|auth/i.test(msg) ? 401 : 0, msg.slice(0, 120)); ws.close(); }
      poke();
    });
    try {
      for (;;) {
        if (queue.length) { yield queue.shift(); continue; }
        if (fail) throw fail;
        if (done) return;
        await new Promise(r => { wake = r; });
      }
    } finally { clearTimeout(timer); if (ws.readyState <= 1) ws.terminate(); }
  },
  elevenlabs: async function* (key, text, lang) {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVEN_VOICE[lang]}/stream?output_format=pcm_16000&optimize_streaming_latency=3`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: 'eleven_flash_v2_5', language_code: lang, voice_settings: { stability: 0.6, similarity_boost: 0.8, speed: ELEVEN_SPEED } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw await failed('ElevenLabs TTS', r);
    let odd = null; // 16-bit samples can be split across network chunks
    for await (const c of r.body) {
      let b = Buffer.from(c);
      if (odd) { b = Buffer.concat([odd, b]); odd = null; }
      if (b.length % 2) { odd = b.subarray(b.length - 1); b = b.subarray(0, b.length - 1); }
      if (b.length) yield b;
    }
  },
};
export async function* ttsStream(text, lang, slow = false) {
  const id = cacheId(text, lang, 'pcm', slow);
  if (pcmMemo.has(id)) { yield pcmMemo.get(id); return; }
  try { const pcm = await readFile(path.join(DIR, `${id}.pcm`)); pcmMemo.set(id, pcm); yield pcm; return; } catch { /* not cached */ }
  const errors = [], usable = ttsProviders(), live = usable.filter(p => !isDown(p.id));
  for (const p of live.length ? live : usable) {
    ENV_OF[p.id] = p.env;
    const keys = pool(p.env);
    for (const key of keys.order()) {
      const got = [];
      try {
        for await (const chunk of STREAM_TTS[p.id](key, text, lang, slow)) { got.push(chunk); yield chunk; }
        keys.ok(key);
        const pcm = Buffer.concat(got);
        if (pcm.length) { pcmMemo.set(id, pcm); mkdir(DIR, { recursive: true }).then(() => writeFile(path.join(DIR, `${id}.pcm`), pcm)).catch(() => {}); }
        return;
      } catch (e) {
        const why = classifyKey({ status: e.status, text: `${e.body ?? ''} ${e.message}` });
        if (why) keys.report(key, why); // this key is spent: the next sentence goes to the next key
        if (got.length) return; // half a sentence already played: stop here rather than restart in another voice
        errors.push(e.message);
        if (!why) break;
      }
    }
  }
  throw new Error(`text-to-speech failed: ${errors.join('; ') || 'no voice key set'}`);
}

// Generate several lines, five at a time (Sarvam allows 60 requests a minute). Failures are left for the call to retry.
export async function prewarm(texts, lang, format = 'mp3', slow = false) {
  const make = format === 'pcm' ? t => ttsPcm(t, lang, slow) : t => tts(t, lang);
  for (let i = 0; i < texts.length; i += 5) await Promise.all(texts.slice(i, i + 5).map(t => make(t).catch(e => console.warn(e.message))));
}

// ---------- speech-to-text ----------

// Phrases Whisper writes for silence or noise (subtitle credits). Never what a patient said on a call.
const HALLUCINATION = /^(thank(s| you)( for watching)?|subscribe|(please )?like and subscribe|you|bye|\.|சப்ஸ்கிரைப்.*|धन्यवाद देखने के लिए.*|amara\.org.*)[.!।\s]*$/i;

const STT = [
  {
    id: 'sarvam', name: 'Sarvam Saaras', env: 'SARVAM_API_KEY',
    async run(key, wav, lang, hints, terms = []) {
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
      form.append('model', 'saaras:v4');
      form.append('language_code', LANG[lang] ?? 'unknown');
      if (lang !== 'en') form.append('mode', 'codemix'); // English words (tablet names, "night") stay in English letters
      // Words to expect (the patient's tablets, or a dictation's medical terms): saaras:v4 takes up to 50.
      if (terms.length) form.append('keyterms', JSON.stringify(terms.slice(0, 50).map(k => String(k).slice(0, 64))));
      const r = await fetch('https://api.sarvam.ai/speech-to-text', { method: 'POST', headers: { 'api-subscription-key': key }, body: form, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw await failed('Sarvam STT', r);
      const j = await r.json();
      return { transcript: String(j.transcript ?? '').trim(), language: j.language_code ?? null };
    },
  },
  {
    id: 'elevenlabs-stt', name: 'ElevenLabs Scribe', env: 'ELEVENLABS_API_KEY',
    async run(key, wav, lang, hints, terms = []) {
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
      form.append('model_id', 'scribe_v2');
      if (['ta', 'hi', 'en'].includes(lang)) form.append('language_code', lang);
      for (const k of terms.slice(0, 100)) form.append('keyterms', k); // rare words to expect, e.g. drug names
      form.append('tag_audio_events', 'false');
      const r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': key }, body: form, signal: AbortSignal.timeout(8_000) });
      if (!r.ok) throw await failed('ElevenLabs STT', r);
      const j = await r.json();
      return { transcript: String(j.text ?? '').trim(), language: j.language_code ?? null };
    },
  },
  {
    id: 'groq-whisper', name: 'Groq Whisper', env: 'GROQ_KEY',
    async run(key, wav, lang, hints) {
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
      form.append('model', 'whisper-large-v3');
      form.append('response_format', 'json');
      form.append('temperature', '0');
      if (['ta', 'hi', 'en'].includes(lang)) form.append('language', lang);
      if (hints) form.append('prompt', hints.slice(0, 400)); // medicine names and common replies bias the spelling
      const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(8_000) });
      if (!r.ok) throw await failed('Groq Whisper', r);
      const text = String((await r.json()).text ?? '').trim();
      return { transcript: HALLUCINATION.test(text) ? '' : text, language: null };
    },
  },
];
const sttProviders = () => STT.filter(p => keysFor(p.env).length);
export const sttReady = () => sttProviders().length > 0;
export const sttName = () => sttProviders().filter(p => !isDown(p.id)).map(p => p.name)[0] ?? null;

// Transcribe one short utterance (under 30 s). `audio` is a WAV file or, with { pcm: true }, raw 16 kHz PCM.
// Returns { transcript, language, source }.
// Also called as stt(audio, lang, 'audio/wav', { only, keyterms }) by the doctor's dictation (medical terms to expect).
// The doctor's dictation on the New prescription page: accuracy over speed, so one batch request when they stop.
// Deepgram Nova-3 Medical with the medicine names and shorthand as keyterms (10 of 10 names and both mobile
// numbers right on a spoken prescription, about 2 s for 20 s of speech); Nova-3 en-IN if it fails.
export const dictationReady = () => keysFor('DEEPGRAM_API_KEY').length > 0;
export async function dictate(audio, keyterms = []) {
  const terms = [...new Set(keyterms.map(t => String(t).trim()).filter(t => t && t.length <= 40))].slice(0, 90);
  const q = model => `model=${model}&smart_format=true&numerals=true&punctuate=true${model === 'nova-3' ? '&language=en-IN' : ''}${terms.map(t => `&keyterm=${encodeURIComponent(t)}`).join('')}`;
  const keys = pool('DEEPGRAM_API_KEY'), errors = [];
  for (const model of ['nova-3-medical', 'nova-3']) {
    for (const key of keys.order()) {
      try {
        const r = await fetch(`https://api.deepgram.com/v1/listen?${q(model)}`, { method: 'POST', headers: { Authorization: `Token ${key}`, 'content-type': 'audio/wav' }, body: audio, signal: AbortSignal.timeout(30_000) });
        if (!r.ok) { const body = await r.text(); const why = classifyKey({ status: r.status, text: body }); if (why) { keys.report(key, why); continue; } throw new Error(`Deepgram ${model} ${r.status}: ${body.slice(0, 120)}`); }
        keys.ok(key);
        const j = await r.json(), alt = j.results?.channels?.[0]?.alternatives?.[0];
        return { transcript: alt?.transcript ?? '', confidence: alt?.confidence ?? null, provider: `Deepgram ${model}` };
      } catch (e) { errors.push(e.message); break; }
    }
  }
  throw new Error(`dictation failed: ${errors.join('; ') || 'no Deepgram key'}`);
}

export async function stt(audio, lang, a3 = {}, a4 = {}) {
  const opts = typeof a3 === 'string' ? a4 ?? {} : a3 ?? {};
  const { pcm = false, only } = opts, terms = (opts.keyterms ?? []).filter(Boolean), hints = opts.hints ?? terms.join(', ');
  const wav = pcm ? pcmToWav(audio) : audio;
  const errors = [];
  const usable = sttProviders().filter(p => !only || p.id === only || p.id === `${only}-stt`), live = usable.filter(p => !isDown(p.id));
  for (const p of live.length ? live : usable) {
    try { return { ...(await withKeys(p.id, p.env, key => p.run(key, wav, lang, hints, terms))), source: p.name, provider: p.id.replace(/-stt$/, '') }; } catch (e) { errors.push(e.message); }
  }
  throw new Error(`speech-to-text failed: ${errors.join('; ') || 'no key set'}`);
}

// ---------- streaming speech-to-text (one WebSocket per call) ----------
// The patient's audio goes up as it arrives; the provider's own VAD ends each utterance.
//   Sarvam saaras:v4, balanced stream, codemix, language pinned to the patient's (with "auto" the live partials
//   guessed English on a real Tamil call: "It's been quite a while..."). English words still come back in English letters ("நைட்" -> "night"; VAD 0.3, 500 ms silence,
//   250 ms minimum speech, 300 ms pre-roll), then ElevenLabs Scribe v2 realtime (VAD commit, 500 ms).
// Events: onPartial(text) while they talk, onFinal(text) once per utterance, onError(err) if the socket dies.
// English: Deepgram Flux first. It has turn detection built in (faster and surer end of turn than a silence
// timer) and an eager end of turn, used to start the reply early (stream.js holds its audio until the turn is
// confirmed and drops it if the patient carries on). Thresholds as tuned in production: eager 0.6, end of turn
// 0.7, 5 s timeout. Tamil and Hindi: Sarvam codemix. A call that switches language reconnects to the right one.
const FLUX = { eager: process.env.DEEPGRAM_EAGER_EOT_THRESHOLD || '0.6', eot: process.env.DEEPGRAM_EOT_THRESHOLD || '0.7', timeout: process.env.DEEPGRAM_EOT_TIMEOUT_MS || '5000' };
const RT_STT = [
  {
    id: 'deepgram-flux', name: 'Deepgram Flux', env: 'DEEPGRAM_API_KEY', langs: ['en'],
    url: () => `wss://api.deepgram.com/v2/listen?${new URLSearchParams({ model: 'flux-general-en', encoding: 'linear16', sample_rate: '16000', eot_threshold: FLUX.eot, eager_eot_threshold: FLUX.eager, eot_timeout_ms: FLUX.timeout })}`,
    headers: key => ({ Authorization: `Token ${key}` }),
    audio: pcm => pcm, // raw binary PCM
    end: () => JSON.stringify({ type: 'CloseStream' }),
    read: m => m.type === 'Connected' ? { type: 'ready' }
      : m.type === 'TurnInfo' && m.event === 'Update' ? { type: 'partial', text: m.transcript }
      : m.type === 'TurnInfo' && m.event === 'EagerEndOfTurn' ? { type: 'eager', text: m.transcript }
      : m.type === 'TurnInfo' && m.event === 'TurnResumed' ? { type: 'resumed' }
      : m.type === 'TurnInfo' && m.event === 'EndOfTurn' ? { type: 'final', text: m.transcript }
      : m.type === 'Error' ? { type: 'error', text: `${m.code ?? ''}: ${m.description ?? m.message ?? ''}` } : null,
  },
  {
    id: 'sarvam-rt', name: 'Sarvam Saaras realtime', env: 'SARVAM_API_KEY',
    url: lang => `wss://api.sarvam.ai/speech-to-text-realtime/ws?${new URLSearchParams({ language_code: lang === 'auto' ? 'auto' : LANG[lang] ?? 'auto', model: 'saaras:v4', stream_type: 'balanced', mode: 'codemix', endpointing: 'vad', encoding: 'linear16', sample_rate: '16000', threshold: '0.3', silence_duration_ms: '500', min_speech_duration_ms: '250', prefix_padding_ms: '300' })}`,
    headers: key => ({ 'Api-Subscription-Key': key }),
    audio: pcm => JSON.stringify({ event: 'audio_input', audio: pcm.toString('base64') }),
    end: () => JSON.stringify({ event: 'end' }),
    read: m => m.event === 'session.begin' ? { type: 'ready' }
      : m.event === 'transcript.partial' ? { type: 'partial', text: m.text }
      : m.event === 'transcript.final' ? { type: 'final', text: m.text }
      : m.event === 'error' && m.is_fatal ? { type: 'error', text: `${m.code}: ${m.message}` } : null,
  },
  {
    id: 'elevenlabs-rt', name: 'ElevenLabs Scribe realtime', env: 'ELEVENLABS_API_KEY',
    url: lang => `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${new URLSearchParams({ model_id: 'scribe_v2_realtime', audio_format: 'pcm_16000', commit_strategy: 'vad', vad_silence_threshold_secs: '0.5', ...(['ta', 'hi', 'en'].includes(lang) ? { language_code: lang } : {}) })}`,
    headers: key => ({ 'xi-api-key': key }),
    audio: pcm => JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: pcm.toString('base64'), sample_rate: 16000 }),
    end: () => null,
    read: m => m.message_type === 'session_started' ? { type: 'ready' }
      : m.message_type === 'partial_transcript' ? { type: 'partial', text: m.text }
      : m.message_type === 'committed_transcript' ? { type: 'final', text: m.text }
      : /error|exceeded|limit/i.test(m.message_type ?? '') ? { type: 'error', text: `${m.message_type}: ${m.error ?? m.message ?? ''}` } : null,
  },
];
export const sttStreamReady = () => RT_STT.some(p => keysFor(p.env).length && !isDown(p.id) && !p.langs); // a provider for every language

function openOne(WS, p, key, lang, on) {
  return new Promise((resolve, reject) => {
    const ws = new WS(p.url(lang), { headers: p.headers(key) });
    let ready = false;
    const fail = (status, why) => { clearTimeout(timer); try { ws.terminate?.() ?? ws.close(); } catch {} reject(httpError(p.name, status, why)); };
    const timer = setTimeout(() => fail(0, 'no session start in 2.5 s'), 2500);
    ws.on('unexpected-response', (_req, res) => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => fail(res.statusCode, b.slice(0, 200))); res.on('error', () => fail(res.statusCode)); });
    ws.on('error', e => { if (!ready) fail(0, e.message); else on.onError?.(e); });
    ws.on('close', () => { if (ready) on.onClose?.(); else fail(0, 'closed before start'); });
    ws.on('message', raw => {
      let m; try { m = JSON.parse(String(raw)); } catch { return; }
      const e = p.read(m);
      if (!e) return;
      if (e.type === 'ready' && !ready) {
        ready = true; clearTimeout(timer);
        resolve({
          name: p.name,
          send: pcm => { if (ws.readyState === 1) ws.send(p.audio(pcm)); },
          close: () => { const end = p.end(); try { if (end && ws.readyState === 1) ws.send(end); ws.close(); } catch {} },
        });
      } else if (e.type === 'error') {
        if (!ready) fail(0, e.text); // keys.js reads the words: out of credit / invalid key -> next key
        else { const why = classifyKey({ text: e.text }); if (why) pool(p.env).report(key, why); on.onError?.(new Error(e.text)); } // mid-call: spent key out, the call reconnects on the next
      }
      else if (e.type === 'partial' && e.text?.trim()) on.onPartial?.(e.text.trim());
      else if (e.type === 'final') on.onFinal?.(String(e.text ?? '').trim());
      else if (e.type === 'eager' && e.text?.trim()) on.onEager?.(e.text.trim());
      else if (e.type === 'resumed') on.onResumed?.();
    });
  });
}

// Open the first realtime STT that answers. Rejects when none does (the call then falls back to per-utterance STT).
export async function openStt(lang, on, { WebSocket: WS } = {}) {
  WS ??= (await import('ws')).WebSocket;
  const errors = [];
  for (const p of RT_STT.filter(p => keysFor(p.env).length && !isDown(p.id) && (!p.langs || p.langs.includes(lang)))) {
    try { return await withKeys(p.id, p.env, key => openOne(WS, p, key, lang, on)); } catch (e) { errors.push(e.message); }
  }
  throw new Error(`streaming speech-to-text unavailable: ${errors.join('; ') || 'no key set'}`);
}

export const _test = { down, HALLUCINATION, cacheId, RT_STT };
