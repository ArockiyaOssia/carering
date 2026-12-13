// Voice providers, offline: Sarvam first, ElevenLabs as the backup with its keys used in turn. Run: npm test
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

Object.assign(process.env, { SARVAM_API_KEY: 'sv', ELEVENLABS_API_KEY: 'el1', ELEVENLABS_API_KEY_2: 'el2', ELEVENLABS_API_KEY_3: 'el3', CARERING_TTS_DIR: mkdtempSync(`${tmpdir()}/carering-voice-`) });
const sent = [];
let sarvamUp = true;
const quota = new Set(['el1']); // key 1 is out of credit
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const key = init.headers?.['xi-api-key'];
  sent.push({ url, key, body: init.body });
  if (url.startsWith('https://api.sarvam.ai/')) {
    if (!sarvamUp) return new Response('down', { status: 503 });
    return url.endsWith('text-to-speech') ? Response.json({ audios: [Buffer.from('sarvam mp3').toString('base64')] }) : Response.json({ transcript: 'சாப்டேன்', language_code: 'ta-IN' });
  }
  if (url.startsWith('https://api.elevenlabs.io/')) {
    if (quota.has(key)) return Response.json({ detail: { code: 'quota_exceeded' } }, { status: 401 });
    return url.includes('speech-to-text') ? Response.json({ text: 'சாப்டேன்', language_code: 'tam' }) : new Response('eleven mp3');
  }
  return new Response('?', { status: 404 });
};
const { speak, stt, setVoiceChoice, voiceProviders, audioPath } = await import('./voice.js');
const { readFileSync } = await import('node:fs');
const file = id => readFileSync(audioPath(id), 'utf8');

assert.deepEqual(voiceProviders(), { sarvam: true, elevenlabs: true });
// Sarvam first, and a cached line is never paid for twice.
let v = await speak('வணக்கம்', 'ta');
assert.equal(v.provider, 'sarvam');
assert.equal(file(v.id), 'sarvam mp3');
const n = sent.length;
assert.equal((await speak('வணக்கம்', 'ta')).id, v.id);
assert.equal(sent.length, n, 'served from the cache');
// Sarvam down: ElevenLabs answers, skipping the key that is out of credit and remembering the good one.
sarvamUp = false;
v = await speak('மாத்திரை', 'ta');
assert.equal(v.provider, 'elevenlabs');
assert.equal(file(v.id), 'eleven mp3');
assert.deepEqual(sent.filter(s => s.url.includes('elevenlabs')).map(s => s.key), ['el1', 'el2']);
await speak('இன்னொரு வரி', 'ta');
assert.equal(sent.at(-1).key, 'el2', 'starts with the key that worked last time');
// Speech-to-text falls back the same way, with ElevenLabs' language code mapped and rare words passed on.
const heard = await stt(Buffer.from('wav'), 'ta', 'audio/wav', { keyterms: ['Glycomet'] });
assert.deepEqual(heard, { transcript: 'சாப்டேன்', language: 'ta-IN', provider: 'elevenlabs' });
// The doctor's choice puts ElevenLabs first; the compare button asks one provider only, with no fallback.
sarvamUp = true;
// Sarvam hears Tamil in codemix (tablet names stay in English letters) with the words to expect; English stays plain.
await stt(Buffer.from('wav'), 'ta', 'audio/wav', { keyterms: ['Glycomet', 'Telma'] });
assert.ok(sent.at(-1).body.get('mode') === 'codemix' && sent.at(-1).body.get('keyterms') === '["Glycomet","Telma"]');
await stt(Buffer.from('wav'), 'en');
assert.ok(!sent.at(-1).body.has('mode') && !sent.at(-1).body.has('keyterms'));
setVoiceChoice('elevenlabs');
assert.equal((await speak('புதிய வரி', 'ta')).provider, 'elevenlabs');
setVoiceChoice('sarvam');
assert.equal((await speak('இன்னும் ஒரு வரி', 'ta', 'elevenlabs')).provider, 'elevenlabs');
quota.add('el2').add('el3');
await assert.rejects(speak('எல்லா கீயும் முடிஞ்சது', 'ta', 'elevenlabs'), /ElevenLabs 401/);
assert.equal((await speak('எல்லா கீயும் முடிஞ்சது', 'ta')).provider, 'sarvam', 'with fallback on, Sarvam still answers');
console.log('voice checks passed');
