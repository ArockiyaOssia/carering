// Voice: text-to-speech (cached on disk so each line is paid for once) and speech-to-text for Tamil, Hindi
// and mixed speech. Sarvam (Bulbul, Saaras) is the main provider; ElevenLabs is the backup, with free keys
// ELEVENLABS_API_KEY, _2, _3 ... used in turn when one runs out of credit. The doctor can put either first.
import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = process.env.CARERING_TTS_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache', 'tts'); // tests use a scratch folder
const LANG = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN', auto: 'unknown' };
const SPEAKER = { ta: 'kavitha', hi: 'priya', en: 'priya' }; // bulbul:v3 voices
// The free plan can use only ElevenLabs' built-in voices; Sarah speaks clear Tamil and Hindi with this model.
const ELEVEN = { voice: process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL', model: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2' };
const ELEVEN_LANG = { tam: 'ta-IN', ta: 'ta-IN', hin: 'hi-IN', hi: 'hi-IN', eng: 'en-IN', en: 'en-IN' };
const pending = new Map();

const elevenKeys = () => Object.keys(process.env).filter(k => /^ELEVENLABS_API_KEY(_\d+)?$/.test(k) && process.env[k])
  .sort((a, b) => (Number(a.split('_').pop()) || 1) - (Number(b.split('_').pop()) || 1)).map(k => process.env[k]);
export const voiceProviders = () => ({ sarvam: Boolean(process.env.SARVAM_API_KEY), elevenlabs: elevenKeys().length > 0 });
export const voiceReady = () => Object.values(voiceProviders()).some(Boolean);
export const audioPath = id => (/^[0-9a-f]{24}$/.test(id) ? path.join(DIR, `${id}.mp3`) : null);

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

const MAKE = {
  async sarvam(text, lang) {
    const r = await fetch('https://api.sarvam.ai/text-to-speech', {
      method: 'POST',
      headers: { 'api-subscription-key': process.env.SARVAM_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ text, language_code: LANG[lang], model: 'bulbul:v3', speaker: SPEAKER[lang], pace: 0.95, speech_sample_rate: 24000, output_audio_codec: 'mp3' }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`Sarvam TTS ${r.status}`);
    return Buffer.concat((await r.json()).audios.map(a => Buffer.from(a, 'base64')));
  },
  async elevenlabs(text, lang) {
    const r = await eleven(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVEN.voice}?output_format=mp3_44100_64`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: ELEVEN.model, ...(ELEVEN.model === 'eleven_multilingual_v2' ? {} : { language_code: lang }) }),
    });
    return Buffer.from(await r.arrayBuffer());
  },
};
// The Sarvam id is unchanged from before, so lines already in the cache are not paid for again.
const cacheId = (provider, text, lang) => createHash('sha256').update(provider === 'sarvam' ? `bulbul:v3|${SPEAKER[lang]}|${lang}|${text}` : `eleven|${ELEVEN.voice}|${ELEVEN.model}|${lang}|${text}`).digest('hex').slice(0, 24);

// Returns { id, provider } for an mp3 in the cache (served at /tts/<id>.mp3), generating it if needed.
export async function speak(text, lang, only) {
  if (!LANG[lang]) throw new Error(`unsupported language ${lang}`);
  const providers = order(only);
  let last = new Error('no voice provider set');
  for (const provider of providers) {
    const id = cacheId(provider, text, lang), file = audioPath(id);
    try { await access(file); return { id, provider }; } catch { /* not cached yet */ }
    if (!pending.has(id)) {
      pending.set(id, (async () => {
        const audio = await MAKE[provider](text, lang);
        await mkdir(DIR, { recursive: true });
        await writeFile(file, audio);
      })().finally(() => pending.delete(id)));
    }
    try { await pending.get(id); return { id, provider }; } catch (e) { last = e; console.warn(`voice: ${provider} failed (${e.message})${provider !== providers.at(-1) ? ', trying the next' : ''}`); }
  }
  throw last;
}
export const tts = async (text, lang, only) => (await speak(text, lang, only)).id;

// Generate several lines, five at a time (Sarvam allows 60 requests a minute).
export async function prewarm(texts, lang) {
  for (let i = 0; i < texts.length; i += 5) await Promise.all(texts.slice(i, i + 5).map(t => tts(t, lang)));
}

const HEAR = {
  async sarvam(audio, lang, type) {
    const form = new FormData();
    form.append('file', new Blob([audio], { type }), type === 'audio/wav' ? 'audio.wav' : 'audio.mp3');
    form.append('model', 'saaras:v4');
    form.append('language_code', LANG[lang] ?? 'unknown');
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
