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
export const denoiseWanted = () => Boolean(process.env.AIC_SDK_LICENSE) && process.env.NOISE_FILTER !== 'off';
// Load the SDK and the model once (the first run downloads the model, so the server does it at start).
export function loadDenoise() {
  if (!denoiseWanted()) return Promise.resolve(false);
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
  let proc = null;
  if (model) {
    try {
      proc = new sdk.Processor(model, process.env.AIC_SDK_LICENSE); proc.initialize(16000, 320);
      proc.getContext().setParameter(sdk.ProcessorParameter.EnhancementLevel, strength);
    } catch (e) { console.warn(`noise filter: ${e.message}`); proc = null; }
  }
  const delayMs = proc ? Math.round(proc.getContext().getAudioDelay() / 16) : 0;
  let caller = null, open = 0, pre = [];
  return {
    on: Boolean(proc), delayMs, tuning: { strength, gateDb: GATE_DB, startDb: START_DB, gate },
    get callerDb() { return caller; },
    // The caller's own speech (a turn the call accepted): their level is learned from it.
    learn(levelDb) { if (Number.isFinite(levelDb)) caller = caller == null ? levelDb : 0.8 * caller + 0.2 * levelDb; },
    clean(buf) {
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
    close() { try { proc?.dispose?.(); } catch {} },
  };
}
