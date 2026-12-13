// Browser voice input for the phone simulator, built like a real voice agent's front end:
// - microphone with the browser's echo cancellation, noise suppression and auto gain
// - energy VAD with an adaptive noise floor (speech start after 120 ms, end after 800 ms of quiet)
// - barge-in: a stricter VAD while the agent is talking (louder, 350 ms), so the patient can interrupt
// - 16 kHz mono WAV capture with 0.5 s pre-roll, ready for speech-to-text
const RATE = 16000;
const PRE_ROLL_FRAMES = 12; // ~0.5 s of 2048-sample frames at 48 kHz

export class Mic {
  constructor() {
    this.level = 0; this.floor = 0.008; this.speaking = false; this.strict = false;
    this.above = 0; this.below = 0; this.pre = []; this.capture = null; this.handlers = { start: new Set(), end: new Set() };
  }

  async start() {
    if (this.ctx) return;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    const node = this.ctx.createScriptProcessor(2048, 1, 1); // shortcut: deprecated but universal; AudioWorklet if it ever goes away
    node.onaudioprocess = e => this.frame(e.inputBuffer.getChannelData(0));
    src.connect(node);
    node.connect(this.ctx.destination); // outputs silence; needed for the processor to run
  }

  // Release the microphone (the browser's recording light goes off).
  close() { try { this.stream?.getTracks().forEach(t => t.stop()); this.ctx?.close(); } catch { /* already closed */ } this.ctx = null; this.stream = null; this.capture = null; }

  on(event, fn) { this.handlers[event].add(fn); return () => this.handlers[event].delete(fn); }
  emit(event) { for (const fn of [...this.handlers[event]]) fn(); }
  threshold() { return this.strict ? Math.max(0.03, this.floor * 5) : Math.max(0.012, this.floor * 3); }

  frame(buf) {
    let sum = 0;
    for (const x of buf) sum += x * x;
    const rms = Math.sqrt(sum / buf.length), ms = (buf.length / this.ctx.sampleRate) * 1000;
    this.level = rms;
    const pcm = downsample(buf, this.ctx.sampleRate);
    if (this.capture) {
      this.capture.frames.push(pcm);
      if (rms > this.threshold()) { this.capture.speech += rms; this.capture.n++; }
    } else {
      this.pre.push(pcm);
      if (this.pre.length > PRE_ROLL_FRAMES) this.pre.shift();
    }
    if (rms > this.threshold()) { this.above += ms; this.below = 0; } else {
      this.below += ms; this.above = 0;
      if (!this.speaking) this.floor = this.floor * 0.97 + rms * 0.03; // learn the room's noise
    }
    if (!this.speaking && this.above >= (this.strict ? 350 : 120)) { this.speaking = true; this.emit('start'); } // over the agent: 350 ms, so a quick "ji" or a cough never cuts it off
    if (this.speaking && this.below >= 800) { this.speaking = false; this.emit('end'); }
  }

  // Finish the utterance being captured right now (the doctor tapped stop). False if nothing was being captured.
  endNow() {
    if (!this.capture) return false;
    this.speaking = false;
    this.emit('end');
    return true;
  }

  // Record until stop() is called, pauses included (the doctor's voice intro). stop() returns a WAV Blob.
  record() {
    this.capture = { frames: [], speech: 0, n: 0 };
    return () => { const c = this.capture; this.capture = null; return encodeWav(concat(c?.frames ?? [])); };
  }

  // Wait for one utterance. onEnd(null) on silence, else onEnd({ wav, snrDb }). Returns a cancel function.
  listen({ timeoutMs, onStart, onEnd }) {
    let timer, done = false;
    const offs = [];
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(timer); offs.forEach(off => off());
      this.capture = null;
      onEnd(result);
    };
    const begin = () => {
      if (this.capture) return;
      this.capture = { frames: [...this.pre], speech: 0, n: 0 };
      onStart?.();
      clearTimeout(timer);
      timer = setTimeout(stop, 12000); // longest single answer
    };
    const stop = () => {
      const c = this.capture;
      if (!c) return finish(null);
      const speechRms = c.n ? c.speech / c.n : this.level;
      finish({ wav: encodeWav(concat(c.frames)), snrDb: 20 * Math.log10(speechRms / Math.max(this.floor, 1e-4)) });
    };
    offs.push(this.on('start', begin), this.on('end', stop));
    if (this.speaking) begin(); // barge-in: the patient is already talking
    else timer = setTimeout(() => finish(null), timeoutMs);
    return () => finish(undefined);
  }
}

function downsample(buf, rate) {
  const ratio = rate / RATE, out = new Float32Array(Math.floor(buf.length / ratio));
  for (let i = 0; i < out.length; i++) { // box filter: average the source samples behind each output sample
    const a = Math.floor(i * ratio), b = Math.min(buf.length, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += buf[j];
    out[i] = s / Math.max(1, b - a);
  }
  return out;
}

function concat(frames) {
  const out = new Float32Array(frames.reduce((n, f) => n + f.length, 0));
  let o = 0;
  for (const f of frames) { out.set(f, o); o += f.length; }
  return out;
}

function encodeWav(samples) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((x, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 0x7fff, true));
  return new Blob([view], { type: 'audio/wav' });
}
