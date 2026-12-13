// Phone-line audio helpers for the streaming call (stream.js): 16-bit little-endian mono PCM at 16 kHz.
// The pacing clock and the fades follow a production voice agent's playback, tuned on real calls:
// - one pacing clock for a whole stretch of speech, with a small lead at the carrier, so a late timer never
//   leaves the line empty (each gap is heard as a break in the voice);
// - a raised-cosine fade when the patient cuts the agent off. A linear ramp, or a fade shorter than one
//   20 ms phone frame, still reached the handset as a small crack; 50 ms on a cosine curve did not;
// - no fade frame when the cut lands in a pause, and a mirrored tail when no more audio exists to fade from.

export const RATE = 16000;
export const FRAME_MS = 20;
export const FRAME_BYTES = (RATE * FRAME_MS / 1000) * 2; // 640 bytes

export const durationMs = pcm => (Math.floor(pcm.length / 2) / RATE) * 1000;

export function frames(pcm, bytes = FRAME_BYTES) {
  const out = [];
  for (let i = 0; i < pcm.length; i += bytes) out.push(pcm.subarray(i, i + bytes));
  return out;
}

export function rms(pcm) {
  const n = Math.floor(pcm.length / 2);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) { const x = pcm.readInt16LE(i * 2) / 32768; sum += x * x; }
  return Math.sqrt(sum / n);
}

/** Peak absolute sample in the last `ms` of `pcm`. */
export function tailPeak(pcm, ms) {
  if (!pcm || pcm.length < 2) return 0;
  const n = Math.floor(pcm.length / 2), from = Math.max(0, n - Math.round(RATE * ms / 1000));
  let peak = 0;
  for (let i = from; i < n; i++) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i * 2)));
  return peak;
}

/** `pcm` with its samples reversed: played right after `pcm`, it carries on from the last sample with no jump. */
export function reversePcm(pcm) {
  const n = Math.floor(pcm.length / 2), out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) out.writeInt16LE(pcm.readInt16LE((n - 1 - i) * 2), i * 2);
  return out;
}

/** The audio that would have come next, ramped to silence over `fadeMs` on a raised-cosine curve. */
export function fadeOut(pcm, fadeMs = 50) {
  const samples = Math.min(Math.floor(pcm.length / 2), Math.max(1, Math.round(RATE * fadeMs / 1000)));
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const gain = 0.5 + 0.5 * Math.cos(Math.PI * (i + 1) / samples);
    out.writeInt16LE(Math.round(pcm.readInt16LE(i * 2) * gain), i * 2);
  }
  return out;
}

/** `pcm` at least `bytes` long, extended by appending itself reversed (each join starts where the last ended). */
export function extendPcm(pcm, bytes) {
  if (!pcm || pcm.length < 2) return Buffer.alloc(bytes);
  let out = pcm;
  while (out.length < bytes) out = Buffer.concat([out, reversePcm(out)]);
  return out;
}

// The fade frame for a cut: none when the last audio sent was a pause (about -40 dBFS or quieter),
// else a cosine fade of the audio that would have played next, or of the sent audio mirrored when nothing follows.
const CUT_SILENT_PEAK = 300, CUT_TAIL_MS = 5;
export function cutFade(lastSent, next, fadeMs = 50) {
  if (!lastSent || tailPeak(lastSent, CUT_TAIL_MS) < CUT_SILENT_PEAK) return null;
  const bytes = Math.round(RATE * fadeMs / 1000) * 2;
  const src = next && next.length >= bytes ? next : extendPcm(reversePcm(lastSent.subarray(-Math.min(lastSent.length, 3200))), bytes);
  return fadeOut(src, fadeMs);
}

/**
 * When the next frame is due on the socket. One clock for a stretch of speech (not one per line),
 * `leadMs` of audio kept queued at the carrier so a late timer does not run it dry.
 */
export class PlaybackClock {
  constructor({ leadMs = 40, slackMs = 20, now = Date.now } = {}) {
    this.leadMs = leadMs; this.slackMs = slackMs; this.now = now;
    this.start = null; this.sent = 0; this.gen = null;
  }
  beforeFrame(gen) {
    const t = this.now();
    if (this.start === null || gen !== this.gen || t > this.start + this.sent + this.slackMs) { this.start = t; this.sent = 0; this.gen = gen; }
  }
  afterFrame(ms) { this.sent += ms; return Math.max(0, this.start + this.sent - this.leadMs - this.now()); }
  bufferedMs() { return this.start === null ? 0 : Math.max(0, this.start + this.sent - this.now()); }
}

// WAV (from a TTS) to raw PCM: the data chunk, wherever it sits.
export function wavToPcm(buf) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF') return buf;
  let o = 12;
  while (o + 8 <= buf.length) {
    const id = buf.toString('ascii', o, o + 4), size = buf.readUInt32LE(o + 4);
    if (id === 'data') return buf.subarray(o + 8, Math.min(buf.length, o + 8 + size));
    o += 8 + size + (size % 2);
  }
  return buf.subarray(44);
}

export function pcmToWav(pcm, rate = RATE) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
