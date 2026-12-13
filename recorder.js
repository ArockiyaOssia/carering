// Local recording of a streamed test call, for tuning the VAD and checking interruptions on real audio:
// .cache/calls/<time>-<id>/call.wav    stereo: left = patient (inbound), right = agent (what we sent), on one clock
//                         levels.csv   per inbound 20 ms frame: ms, rms, call state, VAD threshold
//                         events.json  start, inputs, speech starts, cuts, utterances (+ speech-to-text), LLM turns
//                         utt-N.wav    each utterance exactly as speech-to-text received it
//                         lines.json   the transcript
// Off on Render and with CALL_RECORD=off. Patient audio: keep it on the test machine only.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RATE, pcmToWav } from './audio.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache', 'calls');
const MAX_MS = 15 * 60_000;

export class CallRecorder {
  constructor(id) {
    this.t0 = Date.now();
    this.dir = path.join(ROOT, `${new Date(this.t0).toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${String(id).slice(0, 8)}`);
    this.in = []; this.out = []; this.levels = []; this.events = []; this.utts = [];
  }
  now() { return Date.now() - this.t0; }
  inbound(pcm, level, state, thr) {
    const t = this.now();
    if (t > MAX_MS) return;
    this.in.push([t, Buffer.from(pcm)]);
    this.levels.push(`${t},${level.toFixed(4)},${state},${thr.toFixed(4)}`);
  }
  outbound(pcm) { const t = this.now(); if (t <= MAX_MS) this.out.push([t, Buffer.from(pcm)]); }
  event(kind, data = {}) { this.events.push({ t: this.now(), kind, ...data }); }
  utterance(pcm) { this.utts.push(Buffer.from(pcm)); return `utt-${this.utts.length}.wav`; }

  // Each track laid on its own wall-clock timeline (inbound frames arrive in bursts, so they are placed
  // end to end from their first arrival; outbound frames at the time they were sent).
  track(parts, total, sequential) {
    const buf = Buffer.alloc(total * 2);
    let at = 0;
    for (const [t, pcm] of parts) {
      const start = sequential ? Math.max(at, Math.round(t * RATE / 1000)) : Math.round(t * RATE / 1000);
      const n = Math.min(pcm.length / 2, total - start);
      for (let i = 0; i < n; i++) buf.writeInt16LE(pcm.readInt16LE(i * 2), (start + i) * 2);
      at = start + pcm.length / 2;
    }
    return buf;
  }

  async save(lines = []) {
    if (!this.in.length && !this.out.length) return;
    const total = Math.round((this.now() + 1000) * RATE / 1000);
    const left = this.track(this.in, total, true), right = this.track(this.out, total, true);
    const stereo = Buffer.alloc(total * 4);
    for (let i = 0; i < total; i++) { stereo.writeInt16LE(left.readInt16LE(i * 2), i * 4); stereo.writeInt16LE(right.readInt16LE(i * 2), i * 4 + 2); }
    const wav = pcmToWav(stereo);
    wav.writeUInt16LE(2, 22); wav.writeUInt32LE(RATE * 4, 28); wav.writeUInt16LE(4, 32); // stereo header
    await mkdir(this.dir, { recursive: true });
    await Promise.all([
      writeFile(path.join(this.dir, 'call.wav'), wav),
      writeFile(path.join(this.dir, 'levels.csv'), `ms,rms,state,threshold\n${this.levels.join('\n')}\n`),
      writeFile(path.join(this.dir, 'events.json'), JSON.stringify(this.events, null, 1)),
      writeFile(path.join(this.dir, 'lines.json'), JSON.stringify(lines, null, 1)),
      ...this.utts.map((u, i) => writeFile(path.join(this.dir, `utt-${i + 1}.wav`), pcmToWav(u))),
    ]);
    console.log(`call recorded: ${this.dir}`);
  }
}
