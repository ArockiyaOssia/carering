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

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache', 'tts');
const LANG = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN', auto: 'unknown' };
const SARVAM_SPEAKER = { ta: 'kavitha', hi: 'priya', en: 'priya' }; // bulbul:v3 voices
// ElevenLabs premade voices work on the free plan (library voices need a paid plan). Sarah reads Tamil and Hindi.
const ELEVEN_VOICE = { ta: process.env.ELEVENLABS_VOICE_TA || 'EXAVITQu4vr4xnSDxMaL', hi: process.env.ELEVENLABS_VOICE_HI || 'EXAVITQu4vr4xnSDxMaL', en: process.env.ELEVENLABS_VOICE_EN || 'EXAVITQu4vr4xnSDxMaL' };
const DOWN_MS = 10 * 60_000;

const keysFor = env => Object.keys(process.env).filter(k => k === env || new RegExp(`^${env}_\\d+$`).test(k)).sort().map(k => process.env[k]).filter(Boolean);
const down = new Map(); // provider -> time it may be tried again
const isDown = id => (down.get(id) ?? 0) > Date.now();
const nextKey = {};
const httpError = (name, status, detail = '') => Object.assign(new Error(`${name} ${status}${detail ? ` ${detail}` : ''}`), { status });

// Try each key of a provider; 401/402/403/429 moves to the next key, and when all keys refuse
// for billing or auth the provider is parked for DOWN_MS.
async function withKeys(id, env, fn) {
  const keys = keysFor(env);
  let last;
  for (let i = 0; i < keys.length; i++) {
    const k = ((nextKey[id] ?? 0) + i) % keys.length;
    try {
      const out = await fn(keys[k]);
      nextKey[id] = k;
      return out;
    } catch (e) {
      last = e;
      if (![401, 402, 403, 429].includes(e.status)) throw e;
    }
  }
  if ([401, 402, 403].includes(last?.status)) { down.set(id, Date.now() + DOWN_MS); console.warn(`${id}: every key refused (${last.message}); skipped for 10 minutes`); }
  throw last ?? new Error(`${id}: no key`);
}

// ---------- text-to-speech ----------

const TTS = [
  {
    id: 'sarvam', name: 'Sarvam Bulbul', env: 'SARVAM_API_KEY',
    async synth(key, text, lang, format) {
      const r = await fetch('https://api.sarvam.ai/text-to-speech', {
        method: 'POST',
        headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ text, language_code: LANG[lang], model: 'bulbul:v3', speaker: SARVAM_SPEAKER[lang], pace: 0.95, speech_sample_rate: format === 'pcm' ? 16000 : 24000, output_audio_codec: format === 'pcm' ? 'wav' : 'mp3' }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) throw httpError('Sarvam TTS', r.status);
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
        body: JSON.stringify({ text, model_id: 'eleven_flash_v2_5', language_code: lang, voice_settings: { stability: 0.6, similarity_boost: 0.8, speed: 0.95 } }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) throw httpError('ElevenLabs TTS', r.status);
      return Buffer.from(await r.arrayBuffer());
    },
  },
];
const ttsProviders = () => TTS.filter(p => keysFor(p.env).length);
export const voiceReady = () => ttsProviders().length > 0;
export const voiceName = () => ttsProviders().filter(p => !isDown(p.id)).map(p => p.name)[0] ?? ttsProviders()[0]?.name ?? null;
export const audioPath = id => (/^[0-9a-f]{24}$/.test(id) ? path.join(DIR, `${id}.mp3`) : null);

const pending = new Map();
const cacheId = (text, lang, format) => createHash('sha256').update(`v2|${format}|${lang}|${text}`).digest('hex').slice(0, 24);

async function synthesize(text, lang, format) {
  if (!LANG[lang] || lang === 'auto') throw new Error(`unsupported language ${lang}`);
  const id = cacheId(text, lang, format), file = path.join(DIR, `${id}.${format}`);
  try { await access(file); return { id, file }; } catch { /* not cached yet */ }
  if (!pending.has(id)) {
    pending.set(id, (async () => {
      const errors = [];
      const usable = ttsProviders(), live = usable.filter(p => !isDown(p.id));
      for (const p of live.length ? live : usable) {
        try {
          const audio = await withKeys(p.id, p.env, key => p.synth(key, text, lang, format));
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

// 16 kHz 16-bit mono PCM for a streamed phone call.
const pcmMemo = new Map(); // small in-memory copy of recent lines: a streamed call reads the same lines again and again
export async function ttsPcm(text, lang) {
  const id = cacheId(text, lang, 'pcm');
  if (pcmMemo.has(id)) return pcmMemo.get(id);
  const pcm = await readFile((await synthesize(text, lang, 'pcm')).file);
  if (pcmMemo.size > 300) pcmMemo.delete(pcmMemo.keys().next().value);
  pcmMemo.set(id, pcm);
  return pcm;
}

// Streamed 16 kHz PCM for a live call: yields audio as the provider makes it, so a sentence starts
// playing ~300 ms after it is asked for instead of after the whole clip. Cached lines come back whole.
// ElevenLabs streams; Sarvam's REST answer arrives whole (one chunk). A provider is only abandoned
// for the next one before its first byte: a voice never changes in the middle of a sentence.
const STREAM_TTS = {
  sarvam: async function* (key, text, lang) { yield await TTS[0].synth(key, text, lang, 'pcm'); },
  elevenlabs: async function* (key, text, lang) {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVEN_VOICE[lang]}/stream?output_format=pcm_16000&optimize_streaming_latency=3`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: 'eleven_flash_v2_5', language_code: lang, voice_settings: { stability: 0.6, similarity_boost: 0.8, speed: 0.95 } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw httpError('ElevenLabs TTS', r.status);
    let odd = null; // 16-bit samples can be split across network chunks
    for await (const c of r.body) {
      let b = Buffer.from(c);
      if (odd) { b = Buffer.concat([odd, b]); odd = null; }
      if (b.length % 2) { odd = b.subarray(b.length - 1); b = b.subarray(0, b.length - 1); }
      if (b.length) yield b;
    }
  },
};
export async function* ttsStream(text, lang) {
  const id = cacheId(text, lang, 'pcm');
  if (pcmMemo.has(id)) { yield pcmMemo.get(id); return; }
  try { const pcm = await readFile(path.join(DIR, `${id}.pcm`)); pcmMemo.set(id, pcm); yield pcm; return; } catch { /* not cached */ }
  const errors = [], usable = ttsProviders(), live = usable.filter(p => !isDown(p.id));
  for (const p of live.length ? live : usable) {
    const keys = keysFor(p.env);
    for (let i = 0; i < keys.length; i++) {
      const k = ((nextKey[p.id] ?? 0) + i) % keys.length, got = [];
      try {
        for await (const chunk of STREAM_TTS[p.id](keys[k], text, lang)) { got.push(chunk); yield chunk; }
        nextKey[p.id] = k;
        const pcm = Buffer.concat(got);
        if (pcm.length) { pcmMemo.set(id, pcm); mkdir(DIR, { recursive: true }).then(() => writeFile(path.join(DIR, `${id}.pcm`), pcm)).catch(() => {}); }
        return;
      } catch (e) {
        if (got.length) return; // half a sentence already played: stop here rather than restart in another voice
        errors.push(e.message);
        if (![401, 402, 403, 429].includes(e.status)) break;
        if (i === keys.length - 1 && e.status !== 429) down.set(p.id, Date.now() + DOWN_MS);
      }
    }
  }
  throw new Error(`text-to-speech failed: ${errors.join('; ') || 'no voice key set'}`);
}

// Generate several lines, five at a time (Sarvam allows 60 requests a minute). Failures are left for the call to retry.
export async function prewarm(texts, lang, format = 'mp3') {
  const make = format === 'pcm' ? t => ttsPcm(t, lang) : t => tts(t, lang);
  for (let i = 0; i < texts.length; i += 5) await Promise.all(texts.slice(i, i + 5).map(t => make(t).catch(e => console.warn(e.message))));
}

// ---------- speech-to-text ----------

// Phrases Whisper writes for silence or noise (subtitle credits). Never what a patient said on a call.
const HALLUCINATION = /^(thank(s| you)( for watching)?|subscribe|(please )?like and subscribe|you|bye|\.|சப்ஸ்கிரைப்.*|धन्यवाद देखने के लिए.*|amara\.org.*)[.!।\s]*$/i;

const STT = [
  {
    id: 'sarvam', name: 'Sarvam Saaras', env: 'SARVAM_API_KEY',
    async run(key, wav, lang) {
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
      form.append('model', 'saaras:v4');
      form.append('language_code', LANG[lang] ?? 'unknown');
      const r = await fetch('https://api.sarvam.ai/speech-to-text', { method: 'POST', headers: { 'api-subscription-key': key }, body: form, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw httpError('Sarvam STT', r.status);
      const j = await r.json();
      return { transcript: String(j.transcript ?? '').trim(), language: j.language_code ?? null };
    },
  },
  {
    id: 'elevenlabs-stt', name: 'ElevenLabs Scribe', env: 'ELEVENLABS_API_KEY',
    async run(key, wav, lang) {
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
      form.append('model_id', 'scribe_v2');
      if (['ta', 'hi', 'en'].includes(lang)) form.append('language_code', lang);
      form.append('tag_audio_events', 'false');
      const r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': key }, body: form, signal: AbortSignal.timeout(8_000) });
      if (!r.ok) throw httpError('ElevenLabs STT', r.status);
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
      if (!r.ok) throw httpError('Groq Whisper', r.status);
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
export async function stt(audio, lang, { pcm = false, hints = '' } = {}) {
  const wav = pcm ? pcmToWav(audio) : audio;
  const errors = [];
  const usable = sttProviders(), live = usable.filter(p => !isDown(p.id));
  for (const p of live.length ? live : usable) {
    try { return { ...(await withKeys(p.id, p.env, key => p.run(key, wav, lang, hints))), source: p.name }; } catch (e) { errors.push(e.message); }
  }
  throw new Error(`speech-to-text failed: ${errors.join('; ') || 'no key set'}`);
}

// ---------- streaming speech-to-text (one WebSocket per call) ----------
// The patient's audio goes up as it arrives; the provider's own VAD ends each utterance.
//   Sarvam saaras:v4, balanced stream, codemix (English words come back in English letters, so "நைட்" arrives as "night"; VAD 0.3, 500 ms silence,
//   250 ms minimum speech, 300 ms pre-roll), then ElevenLabs Scribe v2 realtime (VAD commit, 500 ms).
// Events: onPartial(text) while they talk, onFinal(text) once per utterance, onError(err) if the socket dies.
const RT_STT = [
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
export const sttStreamReady = () => RT_STT.some(p => keysFor(p.env).length && !isDown(p.id));

function openOne(WS, p, key, lang, on) {
  return new Promise((resolve, reject) => {
    const ws = new WS(p.url(lang), { headers: p.headers(key) });
    let ready = false;
    const fail = (status, why) => { clearTimeout(timer); try { ws.terminate?.() ?? ws.close(); } catch {} reject(httpError(p.name, status, why)); };
    const timer = setTimeout(() => fail(0, 'no session start in 2.5 s'), 2500);
    ws.on('unexpected-response', (_req, res) => fail(res.statusCode));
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
      } else if (e.type === 'error') { if (!ready) fail(/quota|limit|credit|402/i.test(e.text) ? 402 : /auth|key|401/i.test(e.text) ? 401 : 0, e.text); else on.onError?.(new Error(e.text)); }
      else if (e.type === 'partial' && e.text?.trim()) on.onPartial?.(e.text.trim());
      else if (e.type === 'final') on.onFinal?.(String(e.text ?? '').trim());
    });
  });
}

// Open the first realtime STT that answers. Rejects when none does (the call then falls back to per-utterance STT).
export async function openStt(lang, on, { WebSocket: WS } = {}) {
  WS ??= (await import('ws')).WebSocket;
  const errors = [];
  for (const p of RT_STT.filter(p => keysFor(p.env).length && !isDown(p.id))) {
    try { return await withKeys(p.id, p.env, key => openOne(WS, p, key, lang, on)); } catch (e) { errors.push(e.message); }
  }
  throw new Error(`streaming speech-to-text unavailable: ${errors.join('; ') || 'no key set'}`);
}

export const _test = { down, HALLUCINATION, cacheId, RT_STT };
