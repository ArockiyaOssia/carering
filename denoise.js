// Noise and other voices out of the patient's audio before speech-to-text, for calls from crowded places.
//
//   1. ai-coustics Quail Voice Focus (quail-vf-2.3-l-16khz) keeps the main speaker and suppresses other voices,
//      noise and echo. CPU only (no GPU in the SDK): on an M4 Pro, 0.45 ms of CPU per 15 ms of audio, 30 ms delay.
//      Only the patient's side is processed; the agent's voice is never touched.
//   2. A near-talker gate: the caller holds the phone to their mouth, people around are metres away. The gate
//      learns the caller's speaking level from their own speech and sends speech-to-text only audio within
//      GATE_DB of it; quieter chatter becomes silence, so it can never become a fake answer. Quail's own VAD
//      was tried for this and does not work: with only a crowd, it calls the crowd the main speaker.
//
// Measured on a mix of the caller plus four people talking 12 dB lower with room echo: the caller's transcript
// was exact with and without Quail; with the caller silent, raw audio turned the crowd into words, Quail cut
// them down, the gate removes the rest. On (when AIC_SDK_LICENSE is set) unless NOISE_FILTER=off.
import path from 'node:path';
import WebSocket from 'ws';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache', 'models');
const MODEL = process.env.AIC_MODEL || 'quail-vf-2.3-l-16khz';
const HOLD_MS = 400, PRE_MS = 200, FRAME_MS = 20;

// Tunable from Settings (saved in the database) or env; read when each call starts.
//   strength  Quail enhancement level 0..1 (SDK default 0.8). On a real call, 1.0 took noise-only stretches
//             from -49/-43 dB down to -71/-67 (0.8, the old setting: -63/-71) with the voice unchanged.
//   gateDb    the gate passes audio within this many dB of the caller's own speaking level.
//   startDb   the gate's bar before the caller's level is known (the first words of the call).
//   gate      false turns the near-talker gate off (Quail only).
const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Math.min(hi, Math.max(lo, Number(v))) : d);
const DEFAULTS = () => ({
  strength: num(process.env.NOISE_STRENGTH, 0, 1, 1),
  gateDb: num(process.env.NOISE_GATE_DB, 4, 30, 10),
  startDb: num(process.env.NOISE_GATE_START_DB, -60, -20, -38),
  gate: process.env.NOISE_GATE !== 'off',
});
let tuning = DEFAULTS();
export const noiseTuning = () => ({ ...tuning });
export function setNoiseTuning(t = {}) {
  const d = DEFAULTS();
  tuning = { strength: num(t.strength, 0, 1, d.strength), gateDb: num(t.gateDb, 4, 30, d.gateDb), startDb: num(t.startDb, -60, -20, d.startDb), gate: t.gate == null ? d.gate : Boolean(t.gate) };
  return noiseTuning();
}

let sdk = null, model = null, loading = null;
export const denoiseWanted = () => Boolean(process.env.AIC_SDK_LICENSE || process.env.NOISE_URL) && process.env.NOISE_FILTER !== 'off';
// NOISE_URL (wss://host/quail?token=...): Quail runs on another machine (the carering-quail service), for a small
// host like Render free. The model is then not loaded here.
const remoteUrl = () => process.env.NOISE_URL || '';
// Load the SDK and the model once (the first run downloads the model, so the server does it at start).
export function loadDenoise() {
  if (!denoiseWanted()) return Promise.resolve(false);
  if (remoteUrl()) { console.log(`noise filter: remote Quail at ${new URL(remoteUrl()).host}`); return Promise.resolve(true); }
  loading ??= (async () => {
    try {
      sdk = await import('@ai-coustics/aic-sdk');
      model = sdk.Model.fromFile(await sdk.Model.download(MODEL, DIR));
      console.log(`noise filter: ai-coustics ${MODEL} ready`);
      return true;
    } catch (e) { console.warn(`noise filter off: ${e.message}`); sdk = null; model = null; return false; }
  })();
  return loading;
}

const dbOf = f => { let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * f[i]; return 10 * Math.log10(s / f.length + 1e-12); };

// One per call: clean(frame) takes 20 ms of 16 kHz 16-bit PCM and returns what speech-to-text should hear.
export function makeCleaner() {
  if (!denoiseWanted()) return null; // off: the call hears the raw line, as before
  const { strength, gateDb: GATE_DB, startDb: START_DB, gate } = tuning;
  const remote = remoteUrl() ? remoteQuail(remoteUrl(), strength) : null;
  let proc = null;
  if (model && !remote) {
    try {
      proc = new sdk.Processor(model, process.env.AIC_SDK_LICENSE); proc.initialize(16000, 320);
      proc.getContext().setParameter(sdk.ProcessorParameter.EnhancementLevel, strength);
    } catch (e) { console.warn(`noise filter: ${e.message}`); proc = null; }
  }
  const delayMs = proc ? Math.round(proc.getContext().getAudioDelay() / 16) : remote ? remote.lagMs : 0;
  let caller = null, open = 0, pre = [];
  return {
    on: Boolean(proc || remote), delayMs, tuning: { strength, gateDb: GATE_DB, startDb: START_DB, gate, ...(remote && { remote: true }) },
    get remoteStats() { return remote?.stats ?? null; },
    get callerDb() { return caller; },
    // The caller's own speech (a turn the call accepted): their level is learned from it.
    learn(levelDb) { if (Number.isFinite(levelDb)) caller = caller == null ? levelDb : 0.8 * caller + 0.2 * levelDb; },
    clean(raw) {
      const buf = remote ? remote.swap(raw) : raw; // remote: the cleaned frame from NOISE_REMOTE_LAG_MS ago (raw if late)
      const f = new Float32Array(buf.length / 2);
      for (let i = 0; i < f.length; i++) f[i] = buf.readInt16LE(i * 2) / 32768;
      if (proc) proc.process(f);
      const level = dbOf(f), bar = caller == null ? START_DB : Math.max(START_DB - 6, caller - GATE_DB);
      if (!gate || level > bar) open = HOLD_MS / FRAME_MS; else if (open > 0) open--;
      const out = Buffer.alloc(buf.length);
      for (let i = 0; i < f.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767))), i * 2);
      if (!open) { pre.push(out); if (pre.length > PRE_MS / FRAME_MS) pre.shift(); return { audio: Buffer.alloc(buf.length), level, passed: false }; }
      const lead = pre.length ? Buffer.concat([...pre, out]) : out; // the start of a word, kept from just before the gate opened
      pre = [];
      return { audio: lead, level, passed: true };
    },
    close() { try { proc?.dispose?.(); } catch {} remote?.close(); },
  };
}

// The remote Quail: each 20 ms frame goes out at once; what comes back is used NOISE_REMOTE_LAG_MS later (a fixed
// delay keeps the audio continuous for speech-to-text). A frame not back in time, or the service down: the raw
// frame is used, so a slow network never silences the patient.
function remoteQuail(url, strength) {
  const lagFrames = Math.max(2, Math.round((Number(process.env.NOISE_REMOTE_LAG_MS) || 120) / 20));
  const u = new URL(url); u.searchParams.set('strength', String(strength));
  const ws = new WebSocket(u, { perMessageDeflate: false, handshakeTimeout: 3000 });
  const raw = new Map(), cleaned = new Map(), inflight = [], sentAt = new Map();
  const stats = { sent: 0, back: 0, late: 0, down: 0, rttMs: [] };
  let n = 0, open = false;
  ws.on('open', () => { open = true; });
  ws.on('message', data => {
    const i = inflight.shift(); if (i == null) return;
    stats.back++;
    if (i >= n - lagFrames) cleaned.set(i, Buffer.from(data)); // already played out raw: drop it, never keep it
    if (stats.back % 50 === 0) stats.rttMs.push(Math.round(performance.now() - sentAt.get(i))); // a sample a second
    sentAt.delete(i);
  });
  ws.on('error', () => {});
  ws.on('close', () => { open = false; inflight.length = 0; });
  return {
    lagMs: lagFrames * 20, stats,
    swap(frame) {
      const i = n++;
      raw.set(i, frame);
      if (open && ws.bufferedAmount < 64_000) { sentAt.set(i, performance.now()); ws.send(frame); inflight.push(i); stats.sent++; } else stats.down++;
      const j = i - lagFrames;
      if (j < 0) return Buffer.alloc(frame.length);
      const out = cleaned.get(j) ?? raw.get(j);
      if (!cleaned.has(j) && open) stats.late++;
      raw.delete(j); cleaned.delete(j); sentAt.delete(j);
      return out;
    },
    close() { try { ws.close(); } catch {} },
  };
}

// A whole recording (the doctor's dictation, 16 kHz 16-bit mono WAV) cleaned in one go before Nova: the model
// in this process, or the remote Quail service (NOISE_URL; frames are pipelined, not paced). Anything that is not
// a 16 kHz mono WAV, or any failure, returns the audio unchanged, so a dictation never gets worse or lost.
export async function cleanRecording(wav, strength = tuning.strength) {
  try {
    if (!denoiseWanted() || wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF') return { audio: wav, cleaned: false };
    const rate = wav.readUInt32LE(24), channels = wav.readUInt16LE(22), bits = wav.readUInt16LE(34);
    if (rate !== 16000 || channels !== 1 || bits !== 16) return { audio: wav, cleaned: false };
    let at = 12; while (at + 8 <= wav.length && wav.toString('ascii', at, at + 4) !== 'data') at += 8 + wav.readUInt32LE(at + 4);
    if (at + 8 > wav.length) return { audio: wav, cleaned: false };
    const pcm = wav.subarray(at + 8, at + 8 + Math.min(wav.readUInt32LE(at + 4), wav.length - at - 8));
    const frames = []; for (let i = 0; i + 640 <= pcm.length; i += 640) frames.push(pcm.subarray(i, i + 640));
    let out;
    if (remoteUrl()) out = await remoteBatch(remoteUrl(), strength, frames);
    else {
      await loadDenoise();
      if (!model) return { audio: wav, cleaned: false };
      const proc = new sdk.Processor(model, process.env.AIC_SDK_LICENSE); proc.initialize(16000, 320);
      proc.getContext().setParameter(sdk.ProcessorParameter.EnhancementLevel, strength);
      const f = new Float32Array(320);
      out = frames.map(fr => { for (let i = 0; i < 320; i++) f[i] = fr.readInt16LE(i * 2) / 32768; proc.process(f); const o = Buffer.alloc(640); for (let i = 0; i < 320; i++) o.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767))), i * 2); return o; });
      try { proc.dispose?.(); } catch {}
    }
    const data = Buffer.concat(out), head = Buffer.alloc(44);
    head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
    head.writeUInt32LE(16000, 24); head.writeUInt32LE(32000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
    return { audio: Buffer.concat([head, data]), cleaned: true };
  } catch (e) { console.warn(`dictation noise filter skipped: ${e.message}`); return { audio: wav, cleaned: false }; }
}
function remoteBatch(url, strength, frames) {
  return new Promise((resolve, reject) => {
    const u = new URL(url); u.searchParams.set('strength', String(strength));
    const ws = new WebSocket(u, { perMessageDeflate: false, handshakeTimeout: 4000 }), back = [];
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('remote Quail timed out')); }, 20_000);
    ws.on('open', () => { for (const f of frames) ws.send(f); });
    ws.on('message', d => { back.push(Buffer.from(d)); if (back.length === frames.length) { clearTimeout(timer); ws.close(); resolve(back); } });
    ws.on('error', e => { clearTimeout(timer); reject(e); });
    ws.on('close', () => { if (back.length < frames.length) { clearTimeout(timer); reject(new Error('remote Quail closed early')); } });
  });
}
