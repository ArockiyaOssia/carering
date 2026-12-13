// Voice: text-to-speech (cached on disk so each line is paid for once) and speech-to-text for Tamil, Hindi
// and mixed speech. Sarvam (Bulbul, Saaras) is the main provider; ElevenLabs is the backup, with free keys
// ELEVENLABS_API_KEY, _2, _3 ... used in turn when one runs out of credit. The doctor can put either first.
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = process.env.CARERING_TTS_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache', 'tts'); // tests use a scratch folder
const LANG = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN', auto: 'unknown' };
const SPEAKER = { ta: 'kavitha', hi: 'priya', en: 'priya' }; // bulbul:v3 voices
// The free plan can use only ElevenLabs' built-in voices (library voices return 402); Bella: professional, warm.
const ELEVEN = { voice: process.env.ELEVENLABS_VOICE_ID || 'hpp4J3VqNfWAUOO0d1Us', model: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2' };
const ELEVEN_LANG = { tam: 'ta-IN', ta: 'ta-IN', hin: 'hi-IN', hi: 'hi-IN', eng: 'en-IN', en: 'en-IN' };
const pending = new Map();

const elevenKeys = () => Object.keys(process.env).filter(k => /^ELEVENLABS_API_KEY(_\d+)?$/.test(k) && process.env[k])
  .sort((a, b) => (Number(a.split('_').pop()) || 1) - (Number(b.split('_').pop()) || 1)).map(k => process.env[k]);
export const voiceProviders = () => ({ sarvam: Boolean(process.env.SARVAM_API_KEY), elevenlabs: elevenKeys().length > 0 });
export const voiceReady = () => Object.values(voiceProviders()).some(Boolean);
export const audioPath = (id, ext = 'mp3') => (/^[0-9a-f]{24}$/.test(id) ? path.join(DIR, `${id}.${ext}`) : null);

let first = 'sarvam'; // the doctor's choice; the other provider is always the fallback
export const setVoiceChoice = v => { first = v === 'elevenlabs' ? 'elevenlabs' : 'sarvam'; };
export const voiceChoice = () => first;
// Providers to try, in order. `only` (the compare button) asks for exactly one, with no fallback.
const order = only => (only ? [only] : first === 'elevenlabs' ? ['elevenlabs', 'sarvam'] : ['sarvam', 'elevenlabs']).filter(p => voiceProviders()[p]);

// ElevenLabs with key rotation: a key that is out of credit or rate limited hands over to the next one.
let goodKey = 0;
async function eleven(url, init) {
  const keys = elevenKeys();
  let last;
  for (let n = 0; n < keys.length; n++) {
    const i = (goodKey + n) % keys.length;
    const r = await fetch(url, { ...init, headers: { ...init.headers, 'xi-api-key': keys[i] }, signal: AbortSignal.timeout(20_000) });
    if (r.ok) { goodKey = i; return r; }
    last = `ElevenLabs ${r.status} ${(await r.text()).slice(0, 120)}`;
    if (![401, 402, 403, 429].includes(r.status) && r.status < 500) break; // a bad request fails the same on every key
  }
  throw new Error(last ?? 'ElevenLabs: no key');
}

// ---------- phone audio: 8 kHz G.711 mu-law, what a phone line (and a Plivo audio stream) carries ----------
function ulawByte(s) {
  const sign = s < 0 ? 0x80 : 0;
  s = Math.min(32635, Math.abs(s)) + 0x84;
  let exp = 7;
  for (let m = 0x4000; (s & m) === 0 && exp > 0; m >>= 1) exp--;
  return ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff;
}
const ULAW = Int16Array.from({ length: 256 }, (_, b) => { const u = ~b & 0xff, t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4); return u & 0x80 ? 0x84 - t : t - 0x84; });
export const pcmToUlaw = pcm => { const out = Buffer.alloc(pcm.length >> 1); for (let i = 0; i < out.length; i++) out[i] = ulawByte(pcm.readInt16LE(i * 2)); return out; };
export const ulawToPcm = u => { const out = Buffer.alloc(u.length * 2); for (let i = 0; i < u.length; i++) out.writeInt16LE(ULAW[u[i]], i * 2); return out; };
export function pcmToWav(pcm, rate = 8000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
function wavPcm(wav) { // the samples of a 16-bit mono WAV
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.readUInt16LE(34) !== 16 || wav.readUInt16LE(22) !== 1) throw new Error('not 16-bit mono WAV');
  const i = wav.indexOf('data', 12, 'latin1');
  return wav.subarray(i + 8, i + 8 + Math.min(wav.readUInt32LE(i + 4), wav.length - i - 8));
}

const MAKE = {
  async sarvam(text, lang, fmt) {
    const phone = fmt === 'ulaw';
    const r = await fetch('https://api.sarvam.ai/text-to-speech', {
      method: 'POST',
      headers: { 'api-subscription-key': process.env.SARVAM_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ text, language_code: LANG[lang], model: 'bulbul:v3', speaker: SPEAKER[lang], pace: 0.95, speech_sample_rate: phone ? 8000 : 24000, output_audio_codec: phone ? 'wav' : 'mp3' }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`Sarvam TTS ${r.status}`);
    const parts = (await r.json()).audios.map(a => Buffer.from(a, 'base64'));
    return phone ? pcmToUlaw(Buffer.concat(parts.map(wavPcm))) : Buffer.concat(parts);
  },
  async elevenlabs(text, lang, fmt) {
    const r = await eleven(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVEN.voice}?output_format=${fmt === 'ulaw' ? 'ulaw_8000' : 'mp3_44100_64'}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: ELEVEN.model, ...(ELEVEN.model === 'eleven_multilingual_v2' ? {} : { language_code: lang }) }),
    });
    return Buffer.from(await r.arrayBuffer());
  },
};
// The Sarvam id is unchanged from before, so lines already in the cache are not paid for again.
const cacheId = (provider, text, lang, fmt) => createHash('sha256').update((provider === 'sarvam' ? `bulbul:v3|${SPEAKER[lang]}|${lang}|${text}` : `eleven|${ELEVEN.voice}|${ELEVEN.model}|${lang}|${text}`) + (fmt === 'mp3' ? '' : `|${fmt}`)).digest('hex').slice(0, 24);

// Returns { id, provider } for audio in the cache, generating it if needed: an mp3 (served at /tts/<id>.mp3),
// or with fmt 'ulaw' raw 8 kHz mu-law for live phone streams.
export async function speak(text, lang, only, fmt = 'mp3') {
  if (!LANG[lang]) throw new Error(`unsupported language ${lang}`);
  const providers = order(only);
  let last = new Error('no voice provider set');
  for (const provider of providers) {
    const id = cacheId(provider, text, lang, fmt), file = audioPath(id, fmt);
    try { await access(file); return { id, provider }; } catch { /* not cached yet */ }
    if (!pending.has(id)) {
      pending.set(id, (async () => {
        const audio = await MAKE[provider](text, lang, fmt);
        await mkdir(DIR, { recursive: true });
        await writeFile(file, audio);
      })().finally(() => pending.delete(id)));
    }
    try { await pending.get(id); return { id, provider }; } catch (e) { last = e; console.warn(`voice: ${provider} failed (${e.message})${provider !== providers.at(-1) ? ', trying the next' : ''}`); }
  }
  throw last;
}
export const tts = async (text, lang, only) => (await speak(text, lang, only)).id;
export const phoneAudio = async (text, lang) => readFile(audioPath((await speak(text, lang, undefined, 'ulaw')).id, 'ulaw'));

// Generate several lines, five at a time (Sarvam allows 60 requests a minute).
export async function prewarm(texts, lang, fmt = 'mp3') {
  for (let i = 0; i < texts.length; i += 5) await Promise.all(texts.slice(i, i + 5).map(t => speak(t, lang, undefined, fmt)));
}

const HEAR = {
  async sarvam(audio, lang, type, keyterms = []) {
    const form = new FormData();
    form.append('file', new Blob([audio], { type }), type === 'audio/wav' ? 'audio.wav' : 'audio.mp3');
    form.append('model', 'saaras:v4');
    form.append('language_code', LANG[lang] ?? 'unknown');
    // Tamil or Hindi speech: English words (tablet names, "morning") stay in English letters instead of being respelt.
    if (lang !== 'en') form.append('mode', 'codemix');
    // Words to expect (this patient's tablets, or the medical terms of a dictation): saaras:v4 takes up to 50.
    if (keyterms.length) form.append('keyterms', JSON.stringify(keyterms.slice(0, 50).map(k => String(k).slice(0, 64))));
    const r = await fetch('https://api.sarvam.ai/speech-to-text', { method: 'POST', headers: { 'api-subscription-key': process.env.SARVAM_API_KEY }, body: form, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`Sarvam STT ${r.status}`);
    const j = await r.json();
    return { transcript: String(j.transcript ?? '').trim(), language: j.language_code ?? null };
  },
  async elevenlabs(audio, lang, type, keyterms = []) {
    const form = new FormData();
    form.append('file', new Blob([audio], { type }), type === 'audio/wav' ? 'audio.wav' : 'audio.mp3');
    form.append('model_id', 'scribe_v2');
    if (['ta', 'hi', 'en'].includes(lang)) form.append('language_code', lang);
    for (const k of keyterms.slice(0, 100)) form.append('keyterms', k); // rare words to expect, e.g. drug names
    const j = await (await eleven('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: {}, body: form })).json();
    return { transcript: String(j.text ?? '').trim(), language: ELEVEN_LANG[j.language_code] ?? j.language_code ?? null };
  },
};

// Transcribe one short utterance (under 30 s). Returns { transcript, language, provider }.
export async function stt(audio, lang, type = 'audio/wav', { only, keyterms } = {}) {
  let last = new Error('no speech-to-text provider set');
  for (const provider of order(only)) {
    try { return { ...(await HEAR[provider](audio, lang, type, keyterms)), provider }; } catch (e) { last = e; console.warn(`speech-to-text: ${provider} failed (${e.message})`); }
  }
  throw last;
}
