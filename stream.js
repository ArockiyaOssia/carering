// Live phone conversation over a Plivo bidirectional audio stream: natural turn-taking instead of "speak after the tone".
// Plivo sends the caller's audio (8 kHz mu-law, 20 ms frames) and keypad presses over a WebSocket; we send the
// agent's audio back. A voice-activity detector on the caller's audio decides when the patient starts and stops
// talking: each finished utterance goes to speech-to-text (Sarvam, ElevenLabs as backup) and into the same call
// engine as every other call. If the patient talks over the agent, the agent stops at once (barge-in).
import { WebSocketServer } from 'ws';
import { drive } from './public/flows.js';
import { classify, sttTerms } from './public/core.js';
import { callSession, finish, hangup, talk } from './phone.js';
import { phoneAudio, stt, ulawToPcm, pcmToWav } from './voice.js';

export const TIMING = {
  frameMs: 20,
  startFrames: 4, // 80 ms of speech starts an utterance
  bargeFrames: 15, // 300 ms of speech while the agent talks interrupts it (a cough or "mm" does not)
  endFrames: 35, // 700 ms of quiet ends an utterance
  minSpeechFrames: 10, // under 200 ms of speech is noise, not an answer
  maxFrames: 750, // 15 s: the longest single answer
  silenceScale: 1, // tests shrink the "no answer" wait
};

// Energy voice-activity detector with an adaptive noise floor. feed() takes one 20 ms mu-law frame.
export class Vad {
  constructor({ onStart, onEnd }) { Object.assign(this, { onStart, onEnd, floor: 200, speaking: false, above: 0, below: 0, frames: [], pre: [], speech: 0 }); }
  threshold() { return Math.max(500, this.floor * 3); }
  feed(frame) {
    const pcm = ulawToPcm(frame);
    let sum = 0;
    for (let i = 0; i < pcm.length; i += 2) { const v = pcm.readInt16LE(i); sum += v * v; }
    const rms = Math.sqrt(sum / (pcm.length / 2));
    const loud = rms > this.threshold();
    if (!this.speaking) {
      if (!loud) this.floor = 0.97 * this.floor + 0.03 * Math.max(50, rms);
      this.pre.push(pcm); if (this.pre.length > 10) this.pre.shift(); // 200 ms before the start, so the first syllable is kept
      this.above = loud ? this.above + 1 : 0;
      if (this.above >= TIMING.startFrames) { this.speaking = true; this.frames = [...this.pre]; this.speech = this.above; this.below = 0; this.onStart?.(); }
      return;
    }
    this.frames.push(pcm);
    if (loud) { this.speech++; this.below = 0; this.onLoud?.(this.speech); } else this.below++;
    if (this.below >= TIMING.endFrames || this.frames.length >= TIMING.maxFrames) {
      const enough = this.speech >= TIMING.minSpeechFrames, audio = Buffer.concat(this.frames);
      Object.assign(this, { speaking: false, above: 0, below: 0, frames: [], pre: [], speech: 0 });
      this.onEnd?.(enough ? audio : null);
    }
  }
}

const CHUNK = 8000; // bytes of mu-law per playAudio message: 1 s, about 11 KB in base64 (Plivo takes up to 64 KB)

function run(ws, session) {
  const { s } = session;
  let streamId = null, playing = null, listen = null, silenceTimer = null, busy = false, queued = null, ended = null, n = 0;
  const send = m => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  const clearSilence = () => { clearTimeout(silenceTimer); silenceTimer = null; };
  // Waiting for an answer: after the step's timeout with no speech or key, the engine hears "silence".
  const startSilence = () => {
    clearSilence();
    if (!listen || playing || busy || ended || session.end) return;
    silenceTimer = setTimeout(() => { session.lines.push({ who: 'system', text: 'Silence' }); turn({ type: 'silence' }); }, listen.timeout * 1000 * TIMING.silenceScale);
  };

  // The agent finished speaking (Plivo reached our checkpoint, or the audio's own length passed): listen, or hang up.
  const played = name => {
    if (!playing || (name && name !== playing.name)) return;
    clearTimeout(playing.timer);
    playing = null;
    if (ended) return void hangup(session).finally(() => { finish(session, ended); ws.close(); });
    startSilence();
  };

  async function speak(out) {
    session.effects.push(...out.effects);
    let bytes = 0;
    for (const l of out.say) {
      if (l.system) { session.lines.push({ who: 'system', text: l.system }); continue; }
      session.lines.push({ who: 'agent', text: l.text, en: l.en });
      let audio;
      try { audio = await phoneAudio(l.text, l.lang ?? s.p.lang); } catch (e) { console.warn(`live call: no audio for a line (${e.message})`); continue; }
      for (let i = 0; i < audio.length; i += CHUNK) send({ event: 'playAudio', media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload: audio.subarray(i, i + CHUNK).toString('base64') } });
      bytes += audio.length;
    }
    ended = out.end ?? null;
    listen = out.end ? null : out.listen;
    const name = `turn-${++n}`;
    send({ event: 'checkpoint', streamId, name });
    // If the checkpoint event never comes back, the audio's length plus a margin stands in for it.
    playing = { name, timer: setTimeout(() => played(name), (bytes / 8) + 1500) };
  }

  // One turn of the call engine; inputs that arrive meanwhile wait (the latest one wins).
  async function turn(input) {
    if (session.end) return;
    if (busy) { queued = input; return; }
    busy = true;
    clearSilence();
    try { await speak(await drive(s, input, talk(s))); } catch (e) { console.warn(`live call turn failed: ${e.message}`); }
    busy = false;
    if (queued) { const next = queued; queued = null; turn(next); } else if (!playing) startSilence();
  }

  // The patient talks over the agent: stop the agent's audio at once (not while it says goodbye).
  const bargeIn = () => {
    if (!playing || ended) return;
    send({ event: 'clearAudio', streamId });
    clearTimeout(playing.timer);
    playing = null;
    session.lines.push({ who: 'system', text: 'Patient interrupted' });
  };
  const vad = new Vad({
    onStart: clearSilence,
    onEnd: async audio => {
      if (!audio || ended || session.end) return void startSilence(); // a noise, not an answer: keep waiting
      const t = Date.now();
      let text = '';
      try { text = (await stt(pcmToWav(audio), listen?.sttLang ?? s.p.lang, 'audio/wav', { keyterms: sttTerms(s.p) })).transcript; } catch (e) { console.warn(`live call: speech-to-text failed (${e.message})`); }
      console.log(`live call heard "${text}" in ${Date.now() - t} ms`);
      if (!text) return void startSilence();
      bargeIn(); // the patient has answered: no need to finish the question
      session.lines.push({ who: 'patient', text, intent: classify(text).intent, via: 'phone' });
      turn({ type: 'speech', text, conf: null });
    },
  });
  vad.onLoud = frames => { if (frames >= TIMING.bargeFrames) bargeIn(); };

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.event === 'start') {
      streamId = m.start?.streamId ?? m.streamId;
      session.callUuid ??= m.start?.callId;
      session.status = 'in call (live)';
      turn({ type: 'start' });
    } else if (m.event === 'media' && m.media?.payload) {
      const audio = Buffer.from(m.media.payload, 'base64');
      for (let i = 0; i + 160 <= audio.length; i += 160) vad.feed(audio.subarray(i, i + 160));
    } else if (m.event === 'dtmf') {
      const key = String(m.dtmf?.digit ?? '');
      if (!/^[0-9*#]$/.test(key) || ended) return;
      bargeIn();
      session.lines.push({ who: 'patient', text: `Pressed ${key}`, intent: 'keypad' });
      turn({ type: 'key', key });
    } else if (m.event === 'playedStream') played(m.name);
  });
  ws.on('close', () => { clearSilence(); if (playing) clearTimeout(playing.timer); if (!session.end) finish(session, ended ?? 'patient hung up'); });
}

// Accept Plivo's stream connections on /plivo/stream?id=<call id>. The call id is long, random, and given only
// to Plivo in the answer XML; a stream is accepted once, for a live call Plivo has already answered.
export function attachStreams(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    const session = url.pathname === '/plivo/stream' && callSession(url.searchParams.get('id'));
    if (!session || !session.live || !session.answered || session.streaming || session.end) { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
    session.streaming = true;
    wss.handleUpgrade(req, socket, head, ws => run(ws, session));
  });
}
