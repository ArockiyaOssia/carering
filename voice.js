// Sarvam voice: Bulbul text-to-speech (cached on disk so each line is paid for once) and
// Saaras speech-to-text for Tamil, Hindi and mixed speech.
import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = process.env.CARERING_TTS_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache', 'tts'); // tests use a scratch folder
const LANG = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN', auto: 'unknown' };
const SPEAKER = { ta: 'kavitha', hi: 'priya', en: 'priya' }; // bulbul:v3 voices
const pending = new Map();

export const voiceReady = () => Boolean(process.env.SARVAM_API_KEY);
export const audioPath = id => (/^[0-9a-f]{24}$/.test(id) ? path.join(DIR, `${id}.mp3`) : null);

// Returns the id of an mp3 in the cache (served at /tts/<id>.mp3), generating it if needed.
export async function tts(text, lang) {
  if (!LANG[lang]) throw new Error(`unsupported language ${lang}`);
  const id = createHash('sha256').update(`bulbul:v3|${SPEAKER[lang]}|${lang}|${text}`).digest('hex').slice(0, 24);
  const file = audioPath(id);
  try { await access(file); return id; } catch { /* not cached yet */ }
  if (!pending.has(id)) {
    pending.set(id, (async () => {
      const r = await fetch('https://api.sarvam.ai/text-to-speech', {
        method: 'POST',
        headers: { 'api-subscription-key': process.env.SARVAM_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ text, language_code: LANG[lang], model: 'bulbul:v3', speaker: SPEAKER[lang], pace: 0.95, speech_sample_rate: 24000, output_audio_codec: 'mp3' }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!r.ok) throw new Error(`Sarvam TTS ${r.status}`);
      const { audios } = await r.json();
      await mkdir(DIR, { recursive: true });
      await writeFile(file, Buffer.concat(audios.map(a => Buffer.from(a, 'base64'))));
    })().finally(() => pending.delete(id)));
  }
  await pending.get(id);
  return id;
}

// Generate several lines, five at a time (Sarvam allows 60 requests a minute).
export async function prewarm(texts, lang) {
  for (let i = 0; i < texts.length; i += 5) await Promise.all(texts.slice(i, i + 5).map(t => tts(t, lang)));
}

// Transcribe one short utterance (under 30 s). Returns { transcript, language }.
export async function stt(audio, lang, type = 'audio/wav') {
  const form = new FormData();
  form.append('file', new Blob([audio], { type }), type === 'audio/wav' ? 'audio.wav' : 'audio.mp3');
  form.append('model', 'saaras:v4');
  form.append('language_code', LANG[lang] ?? 'unknown');
  const r = await fetch('https://api.sarvam.ai/speech-to-text', {
    method: 'POST',
    headers: { 'api-subscription-key': process.env.SARVAM_API_KEY },
    body: form,
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Sarvam STT ${r.status}`);
  const j = await r.json();
  return { transcript: String(j.transcript ?? '').trim(), language: j.language_code ?? null };
}
