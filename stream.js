// Streamed phone calls over Plivo's bidirectional audio stream: everything streams.
// 20 ms frames of 16 kHz PCM both ways, the same call engine (public/flows.js).
//
//   patient audio --frames--> realtime speech-to-text (one WebSocket per call, its own VAD ends each turn)
//   final transcript -> flows.step -> LLM streams its reply -> each sentence goes to streaming TTS as soon
//   as it is written -> audio frames play while the rest is still being made (audio.js PlaybackClock)
//
// Interruptions come from words, not sound: the realtime transcript's partials arrive while the patient
// talks, and two or more real words (or a stop word: "wait", "no", "இருங்க", "रुको") stop the agent with a
// 50 ms fade and it answers what was said. Fillers and listening sounds ("mm mm", "ohh", "uhh", "ok ok",
// "ம்ம்", "ஆமா", "haan ji"), coughs and background noise never stop it.
// Without a realtime STT (no key, socket refused) the call falls back to per-utterance STT on the
// energy VAD, as before.
import { step, offTimeMention } from './public/flows.js';
import { classify, isBackchannel, line, YES_WORDS } from './public/core.js';
import { FRAME_BYTES, FRAME_MS, PlaybackClock, cutFade, durationMs, rms } from './audio.js';
import { stt, ttsStream, openStt, sttStreamReady } from './voice.js';
import { CallRecorder } from './recorder.js';
import { makeCleaner } from './denoise.js';

export const TUNING = {
  startMs: 160,        // speech this long starts an utterance while the agent is quiet
  bargeMs: 300,        // speech this long over the agent pauses it
  bargeWords: 2,       // words that turn a pause into a real interruption
  resumeAfterMs: 1300, // a pause with no real words this long after the speech ended: carry on
  rewindMs: 300,       // resume a little before the pause point, so the sentence is not clipped
  endMs: 650,          // this much quiet ends an utterance (fallback path only)
  preRollMs: 300,      // audio kept from before the speech start (fallback path only)
  maxUtteranceMs: 12_000,
  fadeMs: 50,
  leadMs: 40,
  fillerAfterMs: 500,  // play the filler only if the LLM has not started its reply by then
  llmTimeoutMs: 4000,  // a reply that has not finished by then is cut short
  sttChunkMs: 100,     // audio is sent to the STT socket in 100 ms pieces
};
// One word that always means "stop and listen to me": yes, no, wait, hello, in the languages patients use.
const STOP_WORDS = /^(no|nope|illa|illai|nahi|nahin|இல்ல|இல்லை|இல்லீங்க|नहीं|नही|yes|yeah|haan|ha|ji|aamaa|aama|amam|sari|ஆமா|ஆமாம்|ஆம்|சரி|சரிங்க|हाँ|हां|जी|wait|stop|hello|sorry|what|one minute|hold on|ruko|rukiye|suniye|ek minute|kya|இருங்க|இரு|நில்லுங்க|ஒரு நிமிஷம்|என்ன|ஹலோ|रुको|रुकिए|सुनिए|एक मिनट|क्या|हेलो)[?.!,।\s]*$/i;
const HINTS = {
  ta: ['தமிழ்', 'காலையில', 'ராத்திரி', 'மதியம்', 'சாப்பிட்ட அப்புறம்', 'சாப்பிடறதுக்கு முன்னாடி', 'எடுத்துட்டேன்', 'சாப்டேன்', 'இன்னும் இல்ல', 'ஆமா', 'இல்ல', 'திரும்ப சொல்லுங்க', 'புரியல', 'தலை சுத்துது', 'நெஞ்சு வலி'],
  hi: ['हिंदी', 'सुबह', 'रात को', 'दोपहर', 'खाने के बाद', 'खाने से पहले', 'ले ली', 'खा ली', 'अभी नहीं', 'हाँ', 'नहीं', 'फिर से बोलिए', 'समझ नहीं आया', 'चक्कर', 'सीने में दर्द'],
  en: ['English', 'Tamil', 'morning', 'night', 'afternoon', 'after food', 'before food', 'taken', 'not yet', 'yes', 'no', 'repeat', 'giddy', 'chest pain'],
};
const FILLER = { ta: 'ம்ம், ஒரு second.', hi: 'हम्म, एक second.', en: 'Hmm, one second.' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const words = t => String(t ?? '').trim().split(/\s+/).filter(Boolean);

// Real words, not only listening noises: what may turn a pause into an interruption.
export function bargeWordsPass(text, min = TUNING.bargeWords) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (STOP_WORDS.test(t)) return true;
  return words(t).length >= min && !isBackchannel(t);
}

// One line's audio, filled as the TTS streams it: whole 20 ms frames plus a waiter for more.
class LineAudio {
  constructor() { this.frames = []; this.done = false; this.failed = false; this.rest = Buffer.alloc(0); this.wake = null; }
  push(buf) {
    let b = this.rest.length ? Buffer.concat([this.rest, buf]) : buf;
    while (b.length >= FRAME_BYTES) { this.frames.push(Buffer.from(b.subarray(0, FRAME_BYTES))); b = b.subarray(FRAME_BYTES); }
    this.rest = b;
    this.poke();
  }
  end(failed = false) {
    if (this.rest.length) { this.frames.push(Buffer.concat([this.rest, Buffer.alloc(FRAME_BYTES - this.rest.length)])); this.rest = Buffer.alloc(0); }
    this.done = true; this.failed = failed && !this.frames.length; this.poke();
  }
  poke() { const w = this.wake; this.wake = null; w?.(); }
  more() { return this.done ? Promise.resolve() : new Promise(r => { this.wake = r; }); }
  static from(pcm) { const a = new LineAudio(); a.push(pcm); a.end(); return a; }
}

export class StreamCall {
  /**
   * @param {object} o
   * @param {object} o.ws        the media WebSocket (send, readyState, on)
   * @param {object} o.session   phone.js session: { s, lines, effects, ... }
   * @param {Function} o.talk    LLM turn: (req, onSentence?) -> { intent, reply, ..., streamed? }
   * @param {Function} o.finish  (outcome) => void, once
   * @param {Function} o.hangup  () => Promise, ends the phone call
   * @param {object} [o.deps]    test seams: { tts, stt, openStt, intro, recorder, now }
   */
  constructor({ ws, session, talk, finish, hangup, deps = {} }) {
    Object.assign(this, { ws, session, talk, finishCall: finish, hangup });
    this.s = session.s;
    this.tts = deps.tts ?? ttsStream;
    this.stt = deps.stt ?? stt;
    this.openStt = deps.openStt !== undefined ? deps.openStt : sttStreamReady() ? openStt : null;
    this.intro = deps.intro ?? (() => null);
    // Crowded places: Quail Voice Focus plus a near-talker gate on the patient's audio before speech-to-text (denoise.js).
    this.cleaner = deps.cleaner !== undefined ? deps.cleaner : makeCleaner();
    this.uttLevels = [];
    this.clock = new PlaybackClock({ leadMs: TUNING.leadMs, now: deps.now });
    this.gen = 0;                 // bumped on every pause/cut: frames of an older generation are never sent
    this.queue = [];              // lines waiting to play: { text, en, lang, audio: LineAudio, pos }
    this.playing = null;          // the line being played
    this.lastSent = null;         // last frame sent, to fade from on a cut
    this.state = 'starting';      // speaking | paused | listening | thinking | ended
    this.listen = null;           // what the engine waits for: { mode, timeout }
    this.ending = null;           // outcome once the engine said goodbye
    this.vad = { floor: 0.006, above: 0, below: 0, speaking: false, pre: [], cap: null, barged: false, endAt: 0 };
    this.inbound = Buffer.alloc(0);
    this.toStt = [];
    this.rtFailures = 0;
    this.timers = new Set();
    this.turnNo = 0;
    this.stats = { turns: [] };   // ms from end of patient speech to first agent audio
    this.hints = [...this.s.meds.map(m => m.name), ...(HINTS[this.s.p.lang] ?? HINTS.ta)].join(', ');
    // Local test calls are recorded (both sides, levels, events) under .cache/calls/ to tune the VAD on real audio.
    this.rec = deps.recorder !== undefined ? deps.recorder : process.env.RENDER || process.env.CALL_RECORD === 'off' ? null : new CallRecorder(session.id ?? 'test');
  }
  ev(kind, data) { this.rec?.event(kind, data); }

  // ---------- media socket ----------
  onMessage(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.event === 'start') { this.streamId = m.start?.streamId ?? m.streamId; this.session.callUuid ??= m.start?.callId; this.ev('start', m.start); this.begin(); return; }
    if (m.event === 'media') { if (m.media?.track && m.media.track !== 'inbound') return; if (m.media?.payload) this.onAudio(Buffer.from(m.media.payload, 'base64')); return; }
    if (m.event === 'dtmf') { const key = String(m.dtmf?.digit ?? ''); if (key) this.onKey(key); return; }
    if (m.event === 'stop') this.close('patient hung up');
  }

  async begin() {
    if (this.state !== 'starting') return;
    this.connectStt(this.s.phase === 'new' && !this.s.p.langConfirmed ? 'auto' : this.s.p.lang); // in parallel with the greeting
    await this.run({ type: 'start' });
  }

  close(outcome) {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.gen++;
    for (const t of this.timers) clearTimeout(t);
    this.rt?.close();
    this.rt = null;
    this.keepEnd(); // they hung up after hearing the goodbye: it stands
    // Hung up at "anything else?": what the call decided stands too (the dose, the call-back).
    if (this.s.pending) { this.session.effects.push(...this.s.pending.effects); this.ending ??= this.s.pending.outcome; this.s.pending = null; }
    this.cleaner?.close();
    this.ev('close', { outcome: this.ending ?? outcome, callerDb: this.cleaner?.callerDb ?? null, noiseFilter: Boolean(this.cleaner?.on), noise: this.cleaner?.tuning ?? null, remoteNoise: this.cleaner?.remoteStats ?? null });
    this.rec?.save(this.session.lines).catch(e => console.warn(`call recording: ${e.message}`));
    this.finishCall(this.ending ?? outcome);
  }

  later(ms, fn) { const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms); this.timers.add(t); return t; }
  drop(t) { if (t) { clearTimeout(t); this.timers.delete(t); } }

  // ---------- realtime speech-to-text ----------
  async connectStt(lang) {
    if (!this.openStt || this.state === 'ended') return;
    const want = lang === 'auto' ? (this.s.home ?? this.s.p.lang) : lang;
    if (this.rt && this.rtLang === want) return;
    const old = this.rt;
    try {
      const rt = await this.openStt(want, {
        onPartial: text => { if (this.rt === rt) this.onPartial(text); },
        onFinal: text => { if (this.rt === rt) this.onFinal(text); },
        onEager: text => { if (this.rt === rt) this.onEager(text); },
        onResumed: () => { if (this.rt === rt) this.onResumed(); },
        onError: e => { if (this.rt === rt) this.sttLost(rt, e.message); },
        onClose: () => { if (this.rt === rt && this.state !== 'ended') this.sttLost(rt, 'closed'); },
      });
      if (this.state === 'ended') { rt.close(); return; }
      this.rt = rt; this.rtLang = want; this.reconnecting = false; this.rtFailures = 0;
      if (this.toStt.length) { rt.send(Buffer.concat(this.toStt)); this.toStt = []; } // what she said while it reconnected
      this.ev('stt_open', { name: rt.name, lang: want });
      old?.close();
    } catch (e) {
      console.warn(`realtime stt: ${e.message}`);
      this.ev('stt_lost', { error: e.message });
      if (this.reconnecting) { this.reconnecting = false; this.toStt = []; } // no key left: per-utterance STT from here
    }
  }

  // The socket died mid-call (a key ran out of credit, a network blip): reconnect at once on the next key,
  // keeping the audio heard meanwhile. Three failures in a row and the call goes on with per-utterance STT.
  sttLost(rt, why) {
    this.rt = null;
    this.ev('stt_lost', { error: why });
    if (this.state === 'ended' || ++this.rtFailures > 3) { this.reconnecting = false; this.toStt = []; return; }
    console.warn(`realtime stt lost (${why}); reconnecting`);
    this.reconnecting = true;
    this.connectStt(this.rtLang ?? this.s.p.lang);
  }

  // "ஆமாம்", "ok", "சரிங்க" over the goodbye, or over "anything else?" while it is still being asked, agree with
  // what was just said: let the agent finish. On a real call an "ஆ சரிங்க" to "I'll call back" landed on
  // "anything else?", was taken as "nothing else", and the call was hung up.
  agreesWithGoodbye(text) {
    const closingAsked = this.s.phase === 'closing' && [this.playing, ...this.queue].some(l => l?.text === agentLine(this.s, 'anyMore').text);
    return Boolean(this.ending || closingAsked) && words(text.toLowerCase().replace(/[^\p{L}\p{M}\s]/gu, ' ')).every(w => YES_WORDS.includes(w) || isBackchannel(w));
  }

  onPartial(text) {
    this.ev('partial', { text, state: this.state });
    if (this.agreesWithGoodbye(text)) return;
    if (this.state === 'paused' && bargeWordsPass(text)) this.commitBarge(text);
    else if (this.state === 'speaking' && bargeWordsPass(text)) { this.pause(); this.commitBarge(text); } // words before the energy rule fired
  }

  // Flux thinks the turn is probably over: start the reply now, but hold its audio until EndOfTurn confirms it.
  // The call state is snapshotted first, so TurnResumed (she was only pausing) can put everything back.
  onEager(text) {
    if (this.state !== 'listening' || this.speculative || !text) return;
    this.speculative = { text, snap: { s: structuredClone(this.s), effects: this.session.effects.length, lines: this.session.lines.length, listen: this.listen, ending: this.ending, pendingEnd: this.pendingEnd } };
    this.held = true;
    this.ev('eager', { text });
    this.heard(text, Date.now());
  }
  onResumed() { if (this.speculative) this.dropSpeculative('resumed'); }
  dropSpeculative(why) {
    const { snap, text } = this.speculative;
    this.speculative = null; this.held = false;
    this.gen++; this.turnNo++; this.queue = []; this.playing = null; this.worker = null; this.onLlmStart = null; this.inflight = null;
    this.s = this.session.s = snap.s;
    this.session.effects.length = snap.effects; this.session.lines.length = snap.lines;
    Object.assign(this, { listen: snap.listen, ending: snap.ending, pendingEnd: snap.pendingEnd, state: 'listening' });
    this.ev('eager_dropped', { why, text });
  }
  // EndOfTurn after an eager start: the same words release the held reply; different words start over.
  confirmSpeculative(text) {
    const same = (a, b) => a.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === b.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!same(text, this.speculative.text)) { this.dropSpeculative('changed'); return false; }
    this.speculative = null; this.held = false;
    this.ev('eager_confirmed', { text });
    if (this.queue.length) this.startWorker();
    return true;
  }

  async onFinal(text) {
    // The caller's own words: learn how loud they speak, so the gate can tell them from people around them.
    if (text && this.cleaner && this.uttLevels.length >= 5) { const l = [...this.uttLevels].sort((a, b) => a - b); this.cleaner.learn(l[l.length >> 1]); }
    this.uttLevels = [];
    if (this.speculative && this.confirmSpeculative(text)) return;
    const heardAt = Date.now(), barged = this.state === 'paused' || this.barged;
    this.ev('utterance', { text, source: this.rt?.name, state: this.state, sinceSpeechEnd: this.vad.endAt ? heardAt - this.vad.endAt : null });
    if (this.state === 'ended') return;
    if (this.state === 'paused') {
      if (!bargeWordsPass(text)) { if (text) this.session.lines.push({ who: 'patient', text, intent: 'listening' }); this.resumeSpeech(); return; }
      this.commitBarge(text);
    }
    if (this.state === 'speaking') { // words over the agent without a pause first (a quiet line)
      if (!bargeWordsPass(text) || this.agreesWithGoodbye(text)) { if (text) this.session.lines.push({ who: 'patient', text, intent: 'listening' }); return; }
      this.pause(); this.commitBarge(text);
    }
    if (!text) return;
    this.barged = false;
    await this.heard(text, this.vad.endAt && heardAt - this.vad.endAt < 3000 ? this.vad.endAt : heardAt, barged);
  }

  // ---------- engine ----------
  // One patient input through the call engine. LLM turns are asked here (not in drive) so the filler
  // and the streamed reply can start playing while the model is still writing.
  async run(input, heardAt = null) {
    if (this.state === 'ended') return;
    this.state = 'thinking';
    this.clearListenTimer();
    const turn = ++this.turnNo; // a newer input (the patient cut in) makes this turn's late LLM answer stale
    this.phaseBefore = this.s.phase;
    let out = step(this.s, input);
    this.record(input);
    this.ev('input', { type: input.type, text: input.text, key: input.key, phase: this.s.phase });
    let first = true;
    for (;;) {
      this.apply(out, heardAt && first ? heardAt : null);
      first = false;
      if (!out.llm) break;
      const lang = this.s.p.lang, t0 = Date.now();
      let spoken = 0, firstAt = null, hAt = heardAt, wrongScript = false;
      const started = new Promise(res => { this.onLlmStart = res; });
      const onSentence = text => {
        if (this.state === 'ended' || turn !== this.turnNo || !text.trim()) return;
        // The call's language only (the patient chose it): a sentence in another script is never played.
        if ({ en: /[\u0B80-\u0BFF\u0900-\u097F]/, ta: /[\u0900-\u097F]/, hi: /[\u0B80-\u0BFF]/ }[lang]?.test(text)) { wrongScript = true; return; }
        if (offTimeMention(this.s, text)) { wrongScript = true; return; } // another time's tablet named as due now: never played
        spoken++; firstAt ??= Date.now() - t0; this.onLlmStart?.();
        this.say([{ text: text.trim(), lang, streamed: true }], hAt); hAt = null;
      };
      const ask = Promise.race([
        Promise.resolve(this.talk(out.llm, onSentence)),
        sleep(TUNING.llmTimeoutMs).then(() => ({ intent: spoken ? 'answered' : 'unclear', timedOut: true })),
      ]);
      if (!out.say.length) this.fillerIfSlow(Promise.race([started, ask]));
      // While the model thinks, more words from the patient are added to this turn (heard()).
      this.inflight = input.type === 'speech' ? { turn, text: input.text } : null;
      let r;
      try { r = await ask; } catch { r = { intent: spoken ? 'answered' : 'unclear' }; }
      this.onLlmStart = null;
      this.ev('llm', { ms: Date.now() - t0, firstSentenceMs: firstAt, sentences: spoken, intent: r.intent, reply: r.reply, source: r.source, stale: turn !== this.turnNo });
      if (this.inflight?.turn === turn) this.inflight = null;
      if (this.state === 'ended' || turn !== this.turnNo) return;
      if (spoken) this.session.lines.push({ who: 'agent', text: r.reply || '(reply)', en: r.reply_english });
      out = step(this.s, { type: 'llm', ...r, spoken: spoken > 0 && !wrongScript }); // a dropped wrong-language reply: its English line is said instead
      heardAt = spoken ? null : heardAt;
    }
    if (this.rt && this.s.p.lang !== this.rtLang) this.connectStt(this.s.p.lang); // the patient chose another language
  }

  async fillerIfSlow(started) {
    const quick = await Promise.race([started.then(() => true, () => true), sleep(TUNING.fillerAfterMs).then(() => false)]);
    if (!quick && this.state === 'thinking' && !this.playing && !this.queue.length) this.say([{ text: FILLER[this.s.p.lang] ?? FILLER.ta, lang: this.s.p.lang, filler: true }]);
  }

  apply(out, heardAt) {
    // A call's last decision ("taken, thank you, bye") is only saved once the goodbye has played without
    // the patient objecting: "இல்லை, நான் போடல" over the goodbye takes the call back to the question.
    if (out.end) this.pendingEnd = { effects: out.effects, phase: this.phaseBefore };
    else this.session.effects.push(...out.effects);
    this.say(out.say.filter(l => !l.system), heardAt);
    for (const l of out.say) if (l.system) this.session.lines.push({ who: 'system', text: l.system });
    if (out.end) this.ending = out.end;
    this.listen = out.listen;
  }

  record(input) {
    if (input.type === 'speech') this.session.lines.push({ who: 'patient', text: input.text || '(unclear)', intent: input.text ? classify(input.text).intent : 'unclear', via: 'phone' });
    else if (input.type === 'key') this.session.lines.push({ who: 'patient', text: `Pressed ${input.key}`, intent: 'keypad' });
    else if (input.type === 'silence') this.session.lines.push({ who: 'system', text: 'Silence' });
  }

  // ---------- speaking ----------
  // Every line's synthesis starts at once and streams into its LineAudio; the player plays them in order.
  synth(text, lang) {
    const audio = new LineAudio();
    (async () => {
      try {
        const out = await this.tts(text, lang, Boolean(this.s.p.hearingMode)); // hearing mode: a slower voice
        if (out && typeof out[Symbol.asyncIterator] === 'function') { for await (const c of out) audio.push(c); }
        else if (out?.length) audio.push(out);
        audio.end(!audio.frames.length);
      } catch (e) { console.warn(`stream tts: ${e.message}`); audio.end(true); }
    })();
    return audio;
  }

  say(lines, heardAt = null) {
    if (!lines.length) { if (!this.playing && !this.queue.length && !this.worker) this.afterSpeech(); return; }
    for (const l of lines) {
      const item = { ...l, lang: l.lang ?? this.s.p.lang, heardAt, pos: 0 };
      heardAt = null;
      if (l.audio === 'intro') { // the doctor's own recorded voice
        const pcm = this.intro();
        if (!pcm) continue;
        item.audio = LineAudio.from(pcm);
        this.session.lines.push({ who: 'agent', text: l.en });
      } else {
        item.audio = this.synth(item.text, item.lang);
        if (!l.filler && !l.streamed) this.session.lines.push({ who: 'agent', text: l.text, en: l.en });
      }
      this.queue.push(item);
    }
    this.startWorker();
  }

  startWorker() { if (!this.worker && this.state !== 'paused' && !this.held) this.worker = this.play().finally(() => { this.worker = null; }); }

  async play() {
    if (this.state !== 'ended') this.state = 'speaking';
    const gen = this.gen;
    while (this.queue.length && this.state !== 'ended' && gen === this.gen) {
      const item = this.queue[0], a = item.audio;
      this.playing = item;
      for (;;) {
        if (gen !== this.gen || this.state === 'ended') return;
        if (item.pos < a.frames.length) {
          if (item.heardAt) { this.stats.turns.push(Date.now() - item.heardAt); item.heardAt = null; }
          const chunk = a.frames[item.pos++];
          this.clock.beforeFrame(gen);
          this.send(chunk);
          this.lastSent = chunk;
          const wait = this.clock.afterFrame(durationMs(chunk));
          if (wait > 0) await sleep(wait);
        } else if (a.done) break;
        else await a.more();
      }
      if (gen !== this.gen) return;
      this.queue.shift();
      this.playing = null;
      if (!item.filler && this.queue.length) await sleep(250); // a breath between sentences, unhurried for older patients
    }
    if (this.state === 'ended' || gen !== this.gen) return;
    await sleep(this.clock.bufferedMs()); // what the carrier still holds
    if (gen !== this.gen) return;
    if (this.queue.length) return this.play(); // lines queued meanwhile (the LLM's next sentence)
    if (this.inLlm()) { this.state = 'thinking'; return; } // the model is still writing: its next sentence restarts the player
    this.afterSpeech();
  }
  inLlm() { return this.onLlmStart != null; }

  send(pcm) {
    if (this.ws.readyState !== 1) return;
    this.rec?.outbound(pcm);
    this.ws.send(JSON.stringify({ event: 'playAudio', media: { contentType: 'audio/x-l16', sampleRate: 16000, payload: pcm.toString('base64') } }));
  }

  fadeOut() {
    const p = this.playing;
    const next = p ? p.audio.frames.slice(p.pos, p.pos + 3) : [];
    const fade = cutFade(this.lastSent, next.length ? Buffer.concat(next) : null, TUNING.fadeMs);
    if (fade) this.send(fade);
    this.lastSent = null;
    return Boolean(fade);
  }

  // Step 1: the patient started talking over the agent. Fade out and hold the place.
  pause() {
    if (this.state !== 'speaking') return;
    this.gen++;
    const faded = this.fadeOut();
    this.state = 'paused';
    this.worker = null;
    this.pausedAt = Date.now();
    this.session.lines.push({ who: 'system', text: 'Patient interrupted' });
    this.ev('pause', { line: this.playing?.text, playedMs: (this.playing?.pos ?? 0) * FRAME_MS, faded });
    this.armResume();
  }
  armResume() {
    this.drop(this.resumeTimer);
    this.resumeTimer = this.later(TUNING.resumeAfterMs, () => {
      if (this.state !== 'paused') return;
      if (this.vad.speaking) return this.armResume(); // still talking: wait for their words
      this.resumeSpeech();
    });
  }
  // Only listening ("ம்ம்"), noise or one stray word: carry on from just before the pause point.
  resumeSpeech() {
    if (this.state !== 'paused') return;
    this.drop(this.resumeTimer);
    const back = Math.round(TUNING.rewindMs / FRAME_MS);
    if (this.playing) this.playing.pos = Math.max(0, this.playing.pos - back);
    if (this.playing && this.queue[0] !== this.playing) this.queue.unshift(this.playing);
    this.ev('resume', { line: this.playing?.text });
    this.session.lines.push({ who: 'system', text: 'Agent carries on' });
    this.state = 'speaking';
    if (this.queue.length) this.startWorker(); else this.afterSpeech();
  }
  // Step 2: real words. The agent drops what it was saying and answers them.
  commitBarge(text) {
    if (this.state !== 'paused') return;
    this.drop(this.resumeTimer);
    this.ev('barge', { text, line: this.playing?.text, overGoodbye: Boolean(this.ending) });
    if (this.ending && this.pendingEnd) { // they objected to the goodbye: undo the ending, back to the question
      this.s.phase = this.pendingEnd.phase;
      // Back at "anything else?": what the call decided (a call-back, a dose) is still waiting to be saved.
      if (this.s.phase === 'closing') this.s.pending = { outcome: this.ending, effects: this.pendingEnd.effects };
      this.ending = null; this.pendingEnd = null;
      this.session.lines.push({ who: 'system', text: 'Patient objected to the goodbye: call goes on' });
    }
    this.queue = []; this.playing = null;
    this.barged = true;
    this.turnNo++; // a reply still being written for the old turn is dropped
    this.onLlmStart = null;
    this.state = 'listening';
    this.armListenTimer(); // their words are on the way; if the transcript never comes, the silence prompt does
  }

  // Fallback path (no realtime STT): a sound over the agent cuts it off, kept for a backchannel resume.
  cut() {
    const p = this.playing;
    this.gen++;
    const faded = this.fadeOut();
    this.worker = null;
    this.resume = [...(p && !p.filler ? [{ ...p, heardAt: null, pos: 0 }] : []), ...this.queue.filter(l => l !== p)];
    this.cutLineIsLast = !this.queue.filter(l => l !== p).length;
    this.queue = [];
    this.playing = null;
    this.session.lines.push({ who: 'system', text: 'Patient interrupted' });
    this.ev('cut', { line: p?.text, playedMs: p ? p.pos * FRAME_MS : 0, faded });
  }

  afterSpeech() {
    if (this.state === 'ended' || this.state === 'paused') return;
    if (this.ending) { this.hangupSoon(); return; }
    if (!this.listen) return;
    this.state = 'listening';
    this.armListenTimer();
  }

  keepEnd() { if (this.pendingEnd) { this.session.effects.push(...this.pendingEnd.effects); this.pendingEnd = null; } }

  hangupSoon() {
    this.keepEnd();
    this.ev('close', { outcome: this.ending, by: 'agent' });
    this.rec?.save(this.session.lines).catch(e => console.warn(`call recording: ${e.message}`));
    this.state = 'ended';
    for (const t of this.timers) clearTimeout(t);
    this.rt?.close();
    this.rt = null;
    this.finishCall(this.ending);
    this.hangup().catch(e => console.warn(`hangup: ${e.message}`));
  }

  armListenTimer() {
    this.clearListenTimer();
    this.listenTimer = this.later((this.listen?.timeout ?? 10) * 1000, () => { if (this.state === 'listening' && !this.vad.speaking) this.run({ type: 'silence' }); });
  }
  clearListenTimer() { this.drop(this.listenTimer); this.listenTimer = null; }

  // ---------- listening ----------
  onKey(key) {
    if (this.state === 'ended' || this.state === 'thinking') return;
    if (this.state === 'speaking') { this.cut(); this.resume = null; }
    if (this.state === 'paused') { this.commitBarge(`key ${key}`); }
    this.run({ type: 'key', key });
  }

  onAudio(buf) {
    this.inbound = this.inbound.length ? Buffer.concat([this.inbound, buf]) : buf;
    while (this.inbound.length >= FRAME_BYTES) {
      const frame = this.inbound.subarray(0, FRAME_BYTES);
      this.inbound = this.inbound.subarray(FRAME_BYTES);
      this.frame(Buffer.from(frame));
    }
  }

  // Over the agent the bar is higher (line echo of the agent's own voice must not cut it off), but not so high
  // that a patient talking normally on a phone (about -30 dBFS) is missed.
  threshold(overAgent) { return overAgent ? Math.max(0.018, this.vad.floor * 4) : Math.max(0.01, this.vad.floor * 3); }

  frame(f) {
    const v = this.vad, level = rms(f), overAgent = this.state === 'speaking';
    this.rec?.inbound(f, level, this.state, this.threshold(overAgent || v.barged));
    if (this.state === 'ended' || this.state === 'starting') { v.pre = []; return; }
    const rtMode = this.rt || this.reconnecting;
    if (rtMode) { // the realtime STT hears everything (cleaned and gated in a crowd); its own VAD ends the turns
      const c = this.cleaner ? this.cleaner.clean(f) : { audio: f, passed: true, level: null };
      if (c.passed && v.speaking && c.level != null) this.uttLevels.push(c.level);
      this.toStt.push(c.audio);
      if (this.rt && this.toStt.length * FRAME_MS >= TUNING.sttChunkMs) { this.rt.send(Buffer.concat(this.toStt)); this.toStt = []; }
      else if (!this.rt && this.toStt.length > 3000 / FRAME_MS) this.toStt.shift(); // keep the last 3 s while reconnecting
    }
    if (!rtMode) { if (v.cap) v.cap.push(f); else { v.pre.push(f); if (v.pre.length > TUNING.preRollMs / FRAME_MS) v.pre.shift(); } }
    if (level > this.threshold(overAgent || v.barged)) { v.above += FRAME_MS; v.below = 0; } else {
      v.below += FRAME_MS; v.above = 0;
      // Learn the line's noise only while nobody talks: during the agent's speech the inbound carries its echo.
      if (!v.speaking && this.state === 'listening') v.floor = Math.min(0.01, v.floor * 0.97 + level * 0.03);
    }
    if (!v.speaking && v.above >= (overAgent ? TUNING.bargeMs : TUNING.startMs)) {
      v.speaking = true;
      if (!rtMode) { v.cap = [...v.pre, ...(v.cap ?? [])]; v.pre = []; }
      this.clearListenTimer();
      this.ev('speech_start', { overAgent, floor: +v.floor.toFixed(4), level: +level.toFixed(4) });
      // With the realtime transcript only words stop the agent (onPartial/onFinal): "mm", "ohh", a cough or a TV
      // never do. Without it (fallback), sound over the agent cuts it as before.
      if (overAgent && !rtMode) { this.cut(); v.barged = true; }
    }
    if (v.speaking && (v.below >= TUNING.endMs || (!rtMode && v.cap.length * FRAME_MS >= TUNING.maxUtteranceMs))) {
      v.speaking = false; v.endAt = Date.now() - TUNING.endMs;
      if (rtMode) { Object.assign(v, { above: 0, below: 0 }); if (this.state === 'paused') this.armResume(); }
      else this.utteranceEnd();
    }
  }

  // Fallback path: the energy VAD ended an utterance; transcribe it in one request.
  async utteranceEnd() {
    const v = this.vad, pcm = Buffer.concat(v.cap ?? []), barged = v.barged;
    Object.assign(v, { speaking: false, cap: null, above: 0, below: 0, barged: false });
    const heardAt = Date.now();
    if (this.state !== 'speaking') this.state = 'thinking';
    let text = '', source = null;
    try { ({ transcript: text, source } = await this.stt(pcm, this.s.phase === 'lang' ? 'auto' : this.s.p.lang, { pcm: true, hints: this.hints })); } catch (e) { console.warn(`stream stt: ${e.message}`); }
    this.ev('utterance', { ms: Math.round(pcm.length / 32), sttMs: Date.now() - heardAt, text, source, barged, file: this.rec?.utterance(pcm) });
    if (this.state === 'ended') return;
    // "haan" / "ம்ம்" over an explanation: carry on from the line that was cut.
    if (barged && text && isBackchannel(text) && this.resume?.length && !this.cutLineIsLast) {
      this.session.lines.push({ who: 'patient', text, intent: 'listening' });
      const lines = this.resume;
      this.resume = null;
      this.queue.push(...lines);
      this.startWorker();
      return;
    }
    this.resume = null;
    await this.heard(text, heardAt, barged);
  }

  async heard(text, heardAt) {
    // The patient went on talking while the model was still thinking about their last words: one turn, all of it.
    if (this.inflight && this.inflight.turn === this.turnNo && text) {
      const merged = `${this.inflight.text} ${text}`;
      this.inflight = null;
      if (this.playing?.filler || (this.queue.length && this.queue.every(l => l.filler))) { this.gen++; this.queue = []; this.playing = null; this.worker = null; }
      await this.run({ type: 'speech', text: merged, conf: null }, heardAt);
      return;
    }
    await this.run({ type: 'speech', text, conf: null }, heardAt);
  }
}

// Every line a streamed call might need beyond allLines(): the filler.
export const fillerLines = lang => [{ text: FILLER[lang] ?? FILLER.ta, lang }];
export const agentLine = (s, key) => line(s.p.lang, key, { p: s.p, doctor: s.p.doctor, slot: s.slot, meds: s.meds });
