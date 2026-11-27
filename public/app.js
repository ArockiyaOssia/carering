// CareRing browser app: doctor console, keypad-phone simulator (or a real Twilio call), live call and dashboard.
import { parsePrescription, classify, classifyDoubt, infoRequest, line, spokenPlan, colourFor, shapeFor, COLOURS, SHAPES, SLOTS, SLOT_TIME, FLAG_EN } from './core.js';
import { Mic } from './voice-io.js';
import { startCall, step, noAnswer, allLines } from './flows.js';

const DEMO_MIN = 300; // one simulated minute in ms, so a "10-minute" retry takes 3 s on video
const SPEECH = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };
const LANG_NAME = { ta: 'Tamil', hi: 'Hindi' };
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const EXAMPLE = 'Saroja, 62. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months. Warn giddiness, leg swelling.';
const JSON_HEADERS = { 'content-type': 'application/json' };

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const wait = ms => new Promise(r => setTimeout(r, ms));
const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const note = (sel, text, kind = '') => { const el = $(sel); el.textContent = text; el.className = `note ${kind}`; };
const post = (url, body) => fetch(url, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });

// ---------- state (kept in this browser only) ----------

const STORE = 'carering-v1';
const seed = () => ({
  patients: [{
    id: '9876500002', name: 'Ramesh', age: 58, gender: 'M', lang: 'hi', phone: '9876500002', doctor: 'Dr. Meena',
    family: { name: 'Sunita', phone: '9876500012' }, teach: 'pending',
    plan: {
      medicines: [
        { name: 'Amlodipine', strength: '5 mg', times: ['morning'], food: 'any', days: 30, colour: 'white', shape: 'round', uncertain: [] },
        { name: 'Glimepiride', strength: '1 mg', times: ['morning'], food: 'before', days: 30, colour: 'pink', shape: 'oval', uncertain: [] },
      ],
      warnings: ['giddiness', 'sweating'],
    },
  }],
  doses: [], tickets: [], alerts: [], notes: [], calls: [],
});
let state;
try { state = JSON.parse(localStorage.getItem(STORE)) || seed(); } catch { state = seed(); }
const patient = id => state.patients.find(p => p.id === id);
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(state)); } catch { /* private window: keep in memory */ }
  renderDash();
}

// ---------- providers ----------

let cfg = { voice: false, stt: false, llm: null, phone: false };
async function loadConfig() {
  try { cfg = await (await fetch('/api/config')).json(); } catch { /* static hosting: offline mode */ }
  $('#realCall').disabled = !cfg.phone;
  renderProviders();
}
function renderProviders() {
  const browserTamil = Boolean(voiceFor('ta'));
  const chips = [
    ['Wispr Flow dictation', true],
    [cfg.voice ? 'Sarvam Bulbul voice' : browserTamil ? 'Browser voice' : 'No Tamil voice: use Edge or add Sarvam', cfg.voice || browserTamil],
    [cfg.llm ? `${cfg.llm} AI` : 'Offline rules', Boolean(cfg.llm)],
    [cfg.phone ? 'Twilio real calls' : 'Phone simulator', cfg.phone],
  ];
  $('#providers').innerHTML = chips.map(([t, on]) => `<span class="prov ${on ? 'on' : 'off'}">${esc(t)}</span>`).join('');
}

// ---------- voice: speak and listen ----------

let voices = [];
function voiceFor(lang) {
  const list = voices.filter(v => v.lang.replace('_', '-').toLowerCase() === SPEECH[lang].toLowerCase());
  return list.find(v => /natural|online/i.test(v.name)) || list.find(v => /google/i.test(v.name)) || list[0] || null;
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => { voices = speechSynthesis.getVoices(); renderProviders(); };

function speakBrowser(text, lang) {
  return new Promise(resolve => {
    const v = voiceFor(lang);
    if (!v) return setTimeout(resolve, Math.min(7000, 900 + text.length * 45)); // no voice: give time to read
    const u = new SpeechSynthesisUtterance(text);
    u.voice = v; u.lang = v.lang; u.rate = 0.95;
    const safety = setTimeout(resolve, 5000 + text.length * 150); // Chrome sometimes never fires onend
    u.onend = u.onerror = () => { clearTimeout(safety); resolve(); };
    speechSynthesis.speak(u);
  });
}

// Plays one line. With bargeIn, a stricter VAD listens meanwhile and stops the agent when the patient talks.
async function speakSarvam(text, lang, bargeIn) {
  const r = await post('/api/tts', { text, lang });
  if (!r.ok) throw new Error(`tts ${r.status}`);
  const { id } = await r.json();
  return new Promise((resolve, reject) => {
    const a = new Audio(`/tts/${id}.mp3`);
    let off = null;
    const done = result => { off?.(); mic.strict = false; resolve(result); };
    a.onended = () => done('done');
    a.onerror = () => { off?.(); mic.strict = false; reject(new Error('audio failed')); };
    a.play().then(() => {
      if (!bargeIn || !micOn || !$('#bargeIn').checked) return;
      mic.strict = true;
      const t0 = performance.now();
      off = mic.on('start', () => { if (performance.now() - t0 > 600) { a.pause(); done('interrupted'); } }); // skip our own onset
    }).catch(reject);
  });
}

async function speak(text, lang, bargeIn = false) {
  $('#screen').classList.add('speaking');
  try {
    if (cfg.voice) {
      try { return await speakSarvam(text, lang, bargeIn); } catch (e) { console.warn('Sarvam voice failed, using browser voice:', e.message); }
    }
    await speakBrowser(text, lang);
    return 'done';
  } finally { $('#screen').classList.remove('speaking'); }
}

// ---------- microphone: echo cancellation, noise suppression, VAD, Sarvam speech-to-text ----------

const mic = new Mic();
let micOn = false, micStarting = null;
// Starts the mic once (permission prompt). Never blocks a call for more than 4 s: chips, typing and keypad still work.
async function ensureMic() {
  if (micOn || !cfg.stt) return micOn;
  micStarting ??= mic.start().then(startMeter, e => { console.warn('microphone unavailable:', e.message); micStarting = null; });
  await Promise.race([micStarting, wait(4000)]);
  return micOn;
}
function startMeter() {
  micOn = true;
  {
    const meter = () => {
      $('#vadLevel').style.width = `${Math.min(100, (mic.level / 0.12) * 100)}%`;
      $('#vadFloor').style.left = `${Math.min(100, (mic.threshold() / 0.12) * 100)}%`;
      $('#vadState').textContent = mic.speaking ? 'speech' : 'quiet';
      $('#vad').classList.toggle('talking', mic.speaking);
      requestAnimationFrame(meter);
    };
    $('#vad').hidden = false;
    meter();
  }
}

// One utterance through VAD + Sarvam STT, racing chips, typing and keypad.
function listenSarvam(lang, timeout) {
  return new Promise(resolve => {
    let done = false, cancel = () => {};
    const finish = r => { if (done) return; done = true; pendingReply = null; showMic(false); cancel(); resolve(r); };
    pendingReply = finish;
    showMic(true, `Listening (${SPEECH[lang]}), speak any time`);
    cancel = mic.listen({
      timeoutMs: timeout,
      onStart: () => showMic(true, 'Hearing you…'),
      onEnd: async heard => {
        if (heard === undefined || done) return;
        if (!heard) return finish({ type: 'silence' });
        showMic(true, 'Transcribing with Sarvam…');
        // Clarity from the signal-to-noise ratio: a noisy line asks to confirm before saving.
        const conf = Math.round(Math.max(0.2, Math.min(0.97, (heard.snrDb - 4) / 20)) * 100) / 100;
        try {
          const r = await fetch(`/api/stt?lang=${lang}`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: heard.wav });
          const j = await r.json();
          if (!r.ok) throw new Error(j.error);
          finish({ type: 'speech', text: j.transcript, conf, via: 'Sarvam STT' });
        } catch (e) {
          console.warn('speech-to-text failed:', e.message);
          finish({ type: 'speech', text: '', conf: 0.2, via: 'mic' }); // unclear: ask again, then keypad
        }
      },
    });
  });
}

const prewarm = (lines, lang) => { if (cfg.voice) post('/api/prewarm', { texts: lines.map(l => l.text), lang }).catch(() => {}); };

function showMic(on, text = '') { $('#mic').hidden = !on; $('#micText').textContent = text; }

let pendingReply = null; // set while the agent waits for the patient: mic, chip, typed text or keypad
function listenReply(lang, { keysOnly = false, timeout = 9000 } = {}) {
  if (micOn && !keysOnly) return listenSarvam(lang, timeout);
  return new Promise(resolve => {
    let rec, timer, done = false;
    const finish = r => {
      if (done) return;
      done = true;
      clearTimeout(timer); pendingReply = null; showMic(false);
      try { rec?.abort(); } catch { /* already stopped */ }
      resolve(r);
    };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => finish({ type: 'silence' }), SR && !keysOnly ? timeout : timeout + 6000); };
    pendingReply = r => { if (!keysOnly || r.type === 'key') finish(r); };
    arm();
    showMic(true, keysOnly ? 'Waiting for the keypad: 1 or 2' : `Listening (${SPEECH[lang]})…`);
    if (!SR || keysOnly) return;
    rec = new SR();
    rec.lang = SPEECH[lang]; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.onresult = e => {
      const res = e.results[e.results.length - 1];
      arm(); // still talking, so not silence
      if (!res.isFinal) return showMic(true, res[0].transcript);
      finish({ type: 'speech', text: res[0].transcript, conf: res[0].confidence || null, via: 'mic' });
    };
    rec.onerror = e => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      rec.onend = null; // mic blocked or offline: chips, typing and keypad still work
      showMic(true, `Mic unavailable (${e.error}): use the reply chips, type, or the keypad`);
    };
    rec.onend = () => { if (!done) try { rec.start(); } catch { /* restarting too fast */ } }; // Chrome stops after a pause
    try { rec.start(); } catch { /* no mic */ }
  });
}

function ringTone() {
  let ctx;
  try { ctx = new AudioContext(); } catch { return { stop() {} }; }
  let on = true;
  const beep = () => {
    if (!on) return;
    for (const at of [0, 0.5]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 480; g.gain.value = 0.06;
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + at); o.stop(ctx.currentTime + at + 0.35);
    }
    setTimeout(beep, 2200);
  };
  beep();
  return { stop() { on = false; setTimeout(() => ctx.close(), 400); } };
}

// ---------- phone + transcript ----------

let inCall = false, callTimer;
function phoneUI(mode, p, label) {
  $('#screen').className = `screen ${mode}`;
  $('#scrState').textContent = label ?? { idle: 'Idle', ringing: 'Incoming call', talking: 'On call', dialing: 'Missed call sent', real: 'Real phone call' }[mode];
  $('#scrCaller').textContent = !p ? '' : mode === 'idle' ? `${p.name}\n+91 ${p.phone}` : mode === 'real' ? `+91 ${p.phone}` : `${p.doctor} Clinic`;
  $('#answerBtn').disabled = $('#declineBtn').disabled = mode !== 'ringing';
  clearInterval(callTimer);
  $('#scrTimer').textContent = '';
  if (mode === 'talking' || mode === 'real') {
    const t0 = Date.now();
    callTimer = setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      $('#scrTimer').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }, 500);
  }
}

function ring(p, call) {
  return new Promise(resolve => {
    phoneUI('ringing', p);
    addLine(call, 'system', `Ringing ${p.name}'s phone, +91 ${p.phone}`);
    const tone = ringTone();
    const done = answered => {
      clearTimeout(t); tone.stop();
      $('#answerBtn').onclick = $('#declineBtn').onclick = null;
      phoneUI(answered ? 'talking' : 'idle', p);
      addLine(call, 'system', answered ? 'Answered' : 'Not answered');
      resolve(answered);
    };
    const t = setTimeout(() => done(false), 20000);
    $('#answerBtn').onclick = () => done(true);
    $('#declineBtn').onclick = () => done(false);
  });
}

async function ringWithRetry(p, call) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (await ring(p, call)) return true;
    if (attempt === 1) {
      addLine(call, 'system', `No answer. Retrying in 10 min (demo: ${(10 * DEMO_MIN) / 1000} s)`);
      await wait(10 * DEMO_MIN);
    }
  }
  return false;
}

let queue = Promise.resolve();
const enqueue = fn => (queue = queue.then(fn).catch(e => { console.error(e); inCall = false; phoneUI('idle'); }));

function newCall(p, type, title) {
  inCall = true;
  if ($('#simPatient').value !== p.id) { $('#simPatient').value = p.id; renderSim(); }
  const call = { id: `${Date.now()}`, pid: p.id, type, title, at: Date.now(), lines: [], outcome: 'in progress' };
  state.calls.unshift(call);
  state.calls.length = Math.min(state.calls.length, 40);
  $('#transcript').innerHTML = '';
  $('#callTitle').textContent = `${title} · ${p.name} (${LANG_NAME[p.lang]})`;
  setChips([]);
  return call;
}

function addLine(call, who, text, extra = {}) {
  call.lines.push({ who, text, ...extra });
  const div = document.createElement('div');
  div.className = `bubble ${who}`;
  const tag = extra.intent ? `<span class="tag ${esc(extra.intent)}">${esc(extra.intent.replace('_', ' '))}${extra.conf != null ? ` · ${Math.round(extra.conf * 100)}%` : ''}${extra.via ? ` · ${esc(extra.via)}` : ''}</span>` : '';
  div.innerHTML = `${esc(text)}${extra.en ? `<small>${esc(extra.en)}</small>` : ''}${tag}`;
  $('#transcript').append(div);
  div.scrollIntoView({ block: 'nearest' });
  save();
}

function end(call, outcome) {
  call.outcome = outcome;
  inCall = false;
  setChips([]);
  phoneUI('idle', patient(call.pid));
  addLine(call, 'system', `Call ended: ${outcome}`);
}

async function agentSays(call, p, text, en, bargeIn = false) {
  addLine(call, 'agent', text, { en });
  return speak(text, p.lang, bargeIn);
}
// Says the lines in order; stops early if the patient interrupts (barge-in).
async function sayAll(call, p, items, bargeIn = false) {
  for (const l of items) {
    if (l.system) { addLine(call, 'system', l.system); continue; }
    if (await agentSays(call, p, l.text, l.en, bargeIn) === 'interrupted') {
      addLine(call, 'system', 'Patient interrupted: agent stops and listens');
      return 'interrupted';
    }
    await wait(150); // natural pause between sentences
  }
  return 'done';
}

async function hear(call, p, listen = {}) {
  const r = await listenReply(p.lang, { keysOnly: listen.mode === 'keys', timeout: (listen.timeout ?? 9) * 1000 });
  if (r.type === 'speech') addLine(call, 'patient', r.text, { conf: r.conf, intent: listen.label ?? (infoRequest(r.text) ? 'tablet help' : classify(r.text).intent), via: r.via });
  else if (r.type === 'key') addLine(call, 'patient', `Pressed ${r.key}`, { intent: 'keypad' });
  else addLine(call, 'system', 'Silence');
  return r;
}

// ---------- reply chips (demo stand-ins for what the patient says) ----------

let chipList = [];
function setChips(list) {
  chipList = list;
  $('#chips').innerHTML = list.map((c, i) => `<button type="button" data-chip="${i}" class="chip ${c.kind ?? ''}">${esc(c.label)}</button>`).join('');
}
const chip = (text, gloss, extra = {}) => ({ text, label: `${text} · ${gloss}`, ...extra });
const tablet = (m, lang) => (COLOURS[m.colour] ? (lang === 'hi' ? `${COLOURS[m.colour].hi} गोली` : `${COLOURS[m.colour].ta} மாத்திரை`) : m.name);
const noise = p => ({ text: p.lang === 'hi' ? 'हम्म… ले…' : 'ம்ம்… சா…', label: 'TV noise · unclear', conf: 0.3, kind: 'noise' });

const CHIPS = {
  yesno: p => (p.lang === 'hi' ? [chip('हाँ', 'yes'), chip('नहीं', 'no')] : [chip('ஆமா', 'yes'), chip('இல்ல', 'no')]),
  dose: p => (p.lang === 'hi'
    ? [chip('हाँ जी, ले ली', 'took it'), chip('ले ली', 'took it, noisy line', { conf: 0.45, kind: 'noise' }), chip('अभी नहीं', 'not yet'),
      chip('वो घर पर नहीं हैं', 'someone else answers'), chip('चक्कर आ रहे हैं', 'feeling giddy', { kind: 'red' }), chip('नाम समझ नहीं आया, स्पेलिंग बताइए', 'spell the name'), noise(p)]
    : [chip('எடுத்துட்டேன்', 'took it'), chip('எடுத்துட்டேன்', 'took it, noisy line', { conf: 0.45, kind: 'noise' }), chip('இன்னும் இல்ல', 'not yet'),
      chip(p.gender === 'M' ? 'ஐயா இல்ல, வெளிய போயிருக்காங்க' : 'அம்மா இல்ல, வெளிய போயிருக்காங்க', 'someone else answers'),
      chip('தலை சுத்துது', 'feeling giddy', { kind: 'red' }), chip('பேர் புரியல, ஸ்பெல்லிங் சொல்லுங்க', 'spell the name'), noise(p)]),
  teach: p => [
    chip(spokenPlan(p.plan.medicines, p.lang), 'all correct'),
    chip(spokenPlan(p.plan.medicines, p.lang, true), 'one mistake'),
    p.lang === 'hi' ? chip('सीने में दर्द है', 'chest pain', { kind: 'red' }) : chip('நெஞ்சு வலிக்குது', 'chest pain', { kind: 'red' }),
  ],
  doubt: p => {
    const [m0] = p.plan.medicines;
    const m1 = p.plan.medicines[1] ?? m0, m2 = p.plan.medicines[2] ?? m0;
    return p.lang === 'hi'
      ? [chip(`${tablet(m1, 'hi')} ख़त्म हो गई, दोबारा लेनी है?`, 'ran out, buy again?'), chip(`${tablet(m2, 'hi')} कब लेनी है?`, 'when do I take it?'),
        chip(`${m0.name} बंद कर दूँ?`, 'can I stop it?'), chip('कौन सी गोली कैसी दिखती है?', 'what do they look like?'), chip('सीने में दर्द है', 'chest pain', { kind: 'red' })]
      : [chip(`${tablet(m1, 'ta')} தீர்ந்துடுச்சு, திரும்ப வாங்கணுமா?`, 'ran out, buy again?'), chip(`${tablet(m2, 'ta')} எப்போ சாப்பிடணும்?`, 'when do I take it?'),
        chip(`${m0.name} நிறுத்தலாமா?`, 'can I stop it?'), chip(`${m1.name} ஸ்பெல்லிங் சொல்லுங்க`, 'spell it'), chip('எந்த மாத்திரை எப்படி இருக்கும்?', 'what do they look like?'), chip('நெஞ்சு வலிக்குது', 'chest pain', { kind: 'red' })];
  },
};

// ---------- calls ----------

function stats(p) {
  const d = state.doses.filter(x => x.pid === p.id);
  const taken = d.filter(x => x.status === 'taken').length;
  let streak = 0;
  for (let i = d.length - 1; i >= 0 && d[i].status === 'missed'; i--) streak++;
  return { doses: d, total: d.length, taken, adherence: d.length ? Math.round((100 * taken) / d.length) : null, streak };
}

// Apply what a call decided. Returns true when a dose was missed (may need escalation).
function applyEffects(p, slot, effects) {
  const at = Date.now();
  let missed = false;
  for (const e of effects) {
    if (e.kind === 'dose') { state.doses.push({ pid: p.id, slot, status: e.status, at }); missed ||= e.status === 'missed'; }
    else if (e.kind === 'teach') p.teach = e.status;
    else if (e.kind === 'asha') state.notes.unshift({ pid: p.id, kind: 'asha', to: 'ASHA worker', text: e.text, at });
    else if (e.kind === 'alert') {
      state.alerts.unshift({ pid: p.id, flag: e.flag, text: e.text, at });
      state.notes.unshift(
        { pid: p.id, kind: 'asha', to: 'ASHA worker', text: `Urgent: visit ${p.name} today (${FLAG_EN[e.flag]}).`, at },
        { pid: p.id, kind: 'sms', to: `${p.family.name} (+91 ${p.family.phone})`, text: `CareRing alert: ${p.name} reported ${FLAG_EN[e.flag]} at ${clock(at)}. Advised hospital or 108. Please check on them now.`, at },
      );
    }
  }
  save();
  return missed;
}

async function checkEscalation(p, slot, meds) {
  if (stats(p).streak !== 2) return;
  const fam = p.family, at = Date.now();
  const text = `Hello ${fam.name}, this is CareRing from ${p.doctor}'s clinic. ${p.name} has missed two tablet times in a row, most recently the ${slot} dose of ${meds.map(m => m.name).join(', ')}. Please give them a call.`;
  state.notes.unshift(
    { pid: p.id, kind: 'asha', to: 'ASHA worker', text: `${p.name} missed 2 doses in a row. Please check the pill count on your visit.`, at },
    { pid: p.id, kind: 'call', to: `${fam.name} (+91 ${fam.phone})`, text, at },
  );
  const call = newCall(p, 'family', `Escalation call to ${fam.name}`);
  addLine(call, 'system', `Calling ${fam.name}, +91 ${fam.phone}`);
  addLine(call, 'agent', text);
  await speak(text, 'en');
  end(call, 'family informed');
}

function finishCall(call, p, s, out) {
  const missed = applyEffects(p, s.slot, out.effects);
  end(call, out.end);
  const retry = out.effects.find(e => e.kind === 'retry');
  if (retry) setTimeout(() => enqueue(() => runCall(p, s.type, s.slot, true)), retry.minutes * DEMO_MIN);
  if (missed) return checkEscalation(p, s.slot, s.meds);
}

const callTitle = (type, slot, retry) => `${type === 'explain' ? 'Explain call' : `${SLOT_TIME[slot]} dose call`}${retry ? ' (retry)' : ''}`;

// Explain and dose calls: the shared engine in flows.js decides; this loop speaks and listens.
async function runCall(p, type, slot = null, retry = false) {
  if ($('#realCall').checked) return runRealCall(p, type, slot, retry);
  const s = startCall({ type, p, slot, retry });
  prewarm(allLines(s), p.lang);
  const call = newCall(p, type, callTitle(type, slot, retry));
  let out;
  if (!(await ringWithRetry(p, call))) out = { say: [], ...noAnswer(s) };
  else {
    await ensureMic();
    out = step(s, { type: 'start' });
    for (;;) {
      await sayAll(call, p, out.say, !out.end);
      if (out.end) break;
      setChips(out.listen.chips ? CHIPS[out.listen.chips](p) : []);
      out = step(s, await hear(call, p, out.listen));
    }
  }
  return finishCall(call, p, s, out);
}

// Same engine on the server, over a real Twilio call; the browser mirrors the transcript.
async function runRealCall(p, type, slot, retry) {
  const call = newCall(p, type, `${callTitle(type, slot, retry)} · real phone`);
  phoneUI('real', p, 'Dialling real phone');
  addLine(call, 'system', `Preparing Sarvam audio, then calling +91 ${p.phone} through Twilio…`);
  let id;
  try {
    const r = await post('/api/realcall', { patient: p, type, slot, retry });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.id) throw new Error(j.error || `HTTP ${r.status}`);
    id = j.id;
  } catch (e) {
    return end(call, `real call failed: ${e.message}`);
  }
  let shown = 0;
  for (const t0 = Date.now(); Date.now() - t0 < 12 * 60_000;) {
    await wait(1000);
    const st = await fetch(`/api/realcall/${id}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (!st) continue;
    $('#scrState').textContent = st.status;
    for (const l of st.lines.slice(shown)) addLine(call, l.who, l.text, { en: l.en, intent: l.intent, conf: l.conf, via: l.via });
    shown = st.lines.length;
    if (st.end) return finishCall(call, p, startCall({ type, p, slot, retry }), { end: st.end, effects: st.effects });
  }
  end(call, 'lost track of the real call');
}

// Doubt line (simulator): missed call, free call-back, answer only from the plan.
async function doubtLine(p) {
  const call = newCall(p, 'doubt', 'Doubt line call-back');
  phoneUI('dialing', p);
  addLine(call, 'system', `Missed call from +91 ${p.phone}. Free call-back in 10 s (demo: 3 s)`);
  await wait(3000);
  if (!(await ring(p, call))) return end(call, 'call-back not answered');
  await ensureMic();
  await agentSays(call, p, ...Object.values(line(p.lang, 'doubtOpen', { p, doctor: p.doctor })), true);
  setChips(CHIPS.doubt(p));
  let r = await hear(call, p, { label: 'question', timeout: 15 });
  if (r.type !== 'speech') {
    await agentSays(call, p, ...Object.values(line(p.lang, 'silence', { p })));
    r = await hear(call, p, { label: 'question', timeout: 15 });
  }
  const say = key => agentSays(call, p, ...Object.values(line(p.lang, key, { p, doctor: p.doctor })));
  if (r.type !== 'speech') { await say('bye'); return end(call, 'no question heard'); }
  setChips([]);
  const c = classify(r.text);
  if (c.intent === 'red_flag') {
    const unsure = (r.conf != null && r.conf < 0.6) || c.hits.some(h => h.intent === 'not_taken');
    let yes = true;
    if (unsure) {
      await agentSays(call, p, ...Object.values(line(p.lang, 'flagConfirm', { flag: c.flag })));
      setChips(CHIPS.yesno(p));
      const a = await hear(call, p, { timeout: 8 });
      yes = !((a.type === 'speech' && classify(a.text).intent === 'not_taken') || a.key === '2');
    }
    if (yes) {
      await say('redAction');
      applyEffects(p, null, [{ kind: 'alert', flag: c.flag, text: r.text }]);
      return end(call, `RED FLAG: ${FLAG_EN[c.flag]}`);
    }
  }
  const thinking = say('checking'); // fill the silence while the plan is checked
  const ans = await answerDoubt(p, r.text);
  await thinking;
  if (ans) for (const l of ans.lines) await agentSays(call, p, l.text, l.en);
  else {
    await say('offPlan');
    state.tickets.unshift({ pid: p.id, question: r.text, at: Date.now(), status: 'open' });
  }
  await say('bye');
  end(call, ans ? `answered from the plan (${ans.source})` : 'sent to the doctor as a doubt ticket');
}

// Returns { lines: [{text, en}], source } or null (goes to the doctor).
async function answerDoubt(p, question) {
  const d = classifyDoubt(question, p.plan.medicines);
  // Spelling and "what does it look like" come straight from the plan, letter-exact.
  if (d.kind === 'spell' || d.kind === 'describe') return { lines: d.meds.map(med => line(p.lang, d.kind, { p, med })), source: 'plan' };
  try {
    const r = await post('/api/doubt', { patient: { name: p.name, lang: p.lang, gender: p.gender, doctor: p.doctor }, plan: p.plan, question });
    if (!r.ok) throw new Error(r.status);
    const a = await r.json();
    if (a.kind === 'answered' && a.answer) return { lines: [{ text: a.answer, en: a.answer_english }], source: a.source };
  } catch { /* AI unavailable: the rules below still answer plan questions */ }
  // The AI can be over-cautious; a clear refill or timing question about a listed tablet is still answered from the plan.
  if (d.kind === 'refill') return { lines: [line(p.lang, 'refill', { p, doctor: p.doctor, med: d.med })], source: 'plan rules' };
  if (d.kind === 'timing') return { lines: [line(p.lang, 'med', { p, med: d.med })], source: 'plan rules' };
  return null;
}

// ---------- doctor console ----------

let draft = null, countdownTimer;

function problems() {
  const out = [];
  if (!$('#pName').value.trim()) out.push('patient name');
  if (!/^[6-9]\d{9}$/.test($('#pPhone').value.trim())) out.push('a 10-digit mobile number');
  if (!draft.medicines.length) out.push('at least one medicine');
  for (const m of draft.medicines) {
    const f = [...new Set([...m.uncertain, ...(m.times.length ? [] : ['times']), ...(m.name ? [] : ['name'])])];
    if (f.length) out.push(`${m.name || 'new medicine'}: ${f.join(', ')}`);
  }
  return out;
}

function updateApprove() {
  const pr = problems();
  $('#approveBtn').disabled = pr.length > 0;
  note('#approveNote', pr.length ? `Check before approving: ${pr.join('; ')}.` : 'Ready. The explain call rings 30 seconds after you approve.', pr.length ? 'warn' : 'ok');
}

const TIME_LABEL = { morning: 'Morning', afternoon: 'Afternoon', night: 'Night' };
function renderMeds() {
  $('#meds').innerHTML = draft.medicines.map((m, i) => {
    const u = f => (m.uncertain.includes(f) || (f === 'times' && !m.times.length) ? ' unsure' : '');
    return `<div class="med" data-i="${i}">
      <span class="pill" style="${COLOURS[m.colour] ? `background:${m.colour}` : ''}" title="${esc(m.colour || 'colour not set')} tablet"></span>
      <div class="med-row">
        <input class="name${u('name')}" data-f="name" value="${esc(m.name)}" placeholder="Medicine" aria-label="Medicine name">
        <input class="strength${u('strength')}" data-f="strength" value="${esc(m.strength)}" aria-label="Strength">
        <select data-f="colour" aria-label="Tablet colour"><option value="">colour?</option>${Object.keys(COLOURS).map(c => `<option ${c === m.colour ? 'selected' : ''}>${c}</option>`).join('')}</select>
        <select data-f="shape" aria-label="Tablet shape"><option value="">shape?</option>${Object.keys(SHAPES).map(c => `<option ${c === m.shape ? 'selected' : ''}>${c}</option>`).join('')}</select>
        <button type="button" class="tiny ghost" data-del="${i}" aria-label="Remove ${esc(m.name)}">Remove</button>
      </div>
      <div class="med-row">
        <span class="times${u('times')}">${SLOTS.map(s => `<label><input type="checkbox" data-slot="${s}" ${m.times.includes(s) ? 'checked' : ''}>${TIME_LABEL[s]}</label>`).join('')}</span>
        <select data-f="food" class="${u('food')}" aria-label="Food">${['after', 'before', 'any'].map(f => `<option value="${f}" ${f === m.food ? 'selected' : ''}>${f === 'any' ? 'any time' : `${f} food`}</option>`).join('')}</select>
        <label class="days${u('days')}"><input type="number" min="1" data-f="days" value="${m.days || ''}" aria-label="Days"> days</label>
        ${m.uncertain.length ? `<button type="button" class="tiny" data-ok="${i}">Looks right</button>` : ''}
      </div>
    </div>`;
  }).join('') + '<button type="button" id="addMed" class="tiny ghost">+ Add medicine</button>';
  updateApprove();
}

$('#meds').addEventListener('change', e => {
  const card = e.target.closest('.med');
  if (!card) return;
  const m = draft.medicines[card.dataset.i];
  const drop = f => { m.uncertain = m.uncertain.filter(x => x !== f); };
  if (e.target.dataset.slot) {
    m.times = SLOTS.filter(s => card.querySelector(`[data-slot="${s}"]`).checked);
    if (m.times.length) drop('times');
  } else {
    const f = e.target.dataset.f;
    m[f] = f === 'days' ? Number(e.target.value) || 0 : e.target.value.trim();
    if (f !== 'days' || m.days > 0) drop(f);
    if (f === 'name') { m.colour ||= colourFor(m.name); m.shape ||= shapeFor(m.name); }
  }
  renderMeds();
});

$('#meds').addEventListener('click', e => {
  const ok = e.target.closest('[data-ok]'), del = e.target.closest('[data-del]');
  if (ok) {
    const m = draft.medicines[ok.dataset.ok];
    m.uncertain = m.uncertain.filter(f => (f === 'times' && !m.times.length) || (f === 'days' && !m.days));
  } else if (del) draft.medicines.splice(del.dataset.del, 1);
  else if (e.target.id === 'addMed') draft.medicines.push({ name: '', strength: '', times: [], food: 'any', days: draft.medicines[0]?.days || 0, colour: '', uncertain: ['name', 'times'] });
  else return;
  renderMeds();
});

['#pName', '#pPhone'].forEach(s => $(s).addEventListener('input', () => draft && updateApprove()));

$('#exampleBtn').onclick = () => { $('#dictation').value = EXAMPLE; $('#dictation').focus(); };

$('#structureBtn').onclick = async () => {
  const text = $('#dictation').value.trim();
  if (!text) return note('#parseNote', 'Dictate or type a prescription first.', 'warn');
  note('#parseNote', cfg.llm ? `Structuring with ${cfg.llm}…` : 'Structuring…');
  let plan, source;
  try {
    const r = await post('/api/parse', { text });
    if (!r.ok) throw new Error(r.status);
    plan = await r.json();
    source = plan.source;
  } catch {
    plan = parsePrescription(text);
    source = 'offline rules';
  }
  for (const m of plan.medicines) { m.colour ||= colourFor(m.name); m.shape ||= shapeFor(m.name); m.uncertain ??= []; }
  draft = plan;
  const known = state.patients.find(p => p.name.toLowerCase() === String(plan.patient.name).toLowerCase());
  $('#pName').value = plan.patient.name || '';
  $('#pAge').value = plan.patient.age || '';
  if (known) {
    $('#pPhone').value = known.phone; $('#pLang').value = known.lang; $('#pGender').value = known.gender;
    $('#fName').value = known.family.name; $('#fPhone').value = known.family.phone;
  }
  $('#warnings').value = plan.warnings.join(', ');
  $('#editor').hidden = false;
  $('#preview').innerHTML = '';
  renderMeds();
  note('#parseNote', plan.medicines.length
    ? `Structured by ${source}: ${plan.medicines.length} medicine(s). Yellow fields need the doctor's eye.`
    : 'No medicines found. Try: "Glycomet 500 BD after food, three months".', plan.medicines.length ? 'ok' : 'warn');
};

function draftPatient() {
  return { name: $('#pName').value.trim() || 'Patient', gender: $('#pGender').value, lang: $('#pLang').value, doctor: 'Dr. Meena' };
}
const draftWarnings = () => $('#warnings').value.split(',').map(s => s.trim()).filter(Boolean);

$('#previewBtn').onclick = async () => {
  const p = draftPatient(), warnings = draftWarnings();
  const lines = [line(p.lang, 'greet', { p, doctor: p.doctor }), ...draft.medicines.map(med => line(p.lang, 'med', { p, med })), ...(warnings.length ? [line(p.lang, 'warn', { p, warnings })] : [])];
  $('#preview').innerHTML = lines.map(l => `<li>${esc(l.text)}<small>${esc(l.en)}</small></li>`).join('');
  for (const l of lines) await speak(l.text, p.lang);
};

$('#approveBtn').onclick = () => {
  if (problems().length) return;
  const phone = $('#pPhone').value.trim();
  const p = {
    ...draftPatient(), id: phone, phone, age: Number($('#pAge').value) || '', teach: 'pending',
    family: { name: $('#fName').value.trim() || 'Family', phone: $('#fPhone').value.trim() || '—' },
    plan: { medicines: draft.medicines.map(m => ({ ...m, uncertain: [] })), warnings: draftWarnings(), approvedAt: Date.now() },
  };
  state.patients = [p, ...state.patients.filter(x => x.id !== p.id)];
  save();
  $('#simPatient').value = p.id;
  renderSim();
  prewarm(allLines(startCall({ type: 'explain', p })), p.lang);
  clearInterval(countdownTimer);
  let left = 30;
  const go = () => { clearInterval(countdownTimer); $('#countdown').textContent = ''; enqueue(() => runCall(p, 'explain')); };
  const tick = () => {
    if (left <= 0) return go();
    $('#countdown').innerHTML = `Approved. Explain call to ${esc(p.name)} in ${left--} s <button type="button" class="tiny primary" id="runNow">Call now</button>`;
    $('#runNow').onclick = go;
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
};

let dictRec = null;
$('#micBtn').onclick = () => {
  if (!SR) return note('#parseNote', 'No speech recognition in this browser. Use Wispr Flow or type.', 'warn');
  if (dictRec) return dictRec.stop();
  const box = $('#dictation');
  dictRec = new SR();
  dictRec.lang = 'en-IN'; dictRec.continuous = true;
  dictRec.onresult = e => {
    for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) box.value = `${box.value} ${e.results[i][0].transcript}`.trim();
  };
  dictRec.onend = () => { dictRec = null; $('#micBtn').textContent = 'Browser mic'; };
  dictRec.start();
  $('#micBtn').textContent = 'Stop mic';
};

// ---------- simulator controls ----------

function renderSim() {
  const sel = $('#simPatient'), cur = sel.value;
  sel.innerHTML = state.patients.map(p => `<option value="${esc(p.id)}">${esc(p.name)} (${LANG_NAME[p.lang]})</option>`).join('');
  if (patient(cur)) sel.value = cur;
  const p = patient(sel.value);
  if (!p) return;
  const slots = SLOTS.filter(s => p.plan.medicines.some(m => m.times.includes(s)));
  $('#callButtons').innerHTML = '<button type="button" class="ghost" data-call="explain">Explain call</button>' +
    slots.map(s => `<button type="button" class="ghost" data-call="dose" data-slot="${s}">${SLOT_TIME[s]} dose</button>`).join('');
  if (!inCall) phoneUI('idle', p);
}
$('#simPatient').onchange = renderSim;
$('#callButtons').onclick = e => {
  const b = e.target.closest('[data-call]'), p = patient($('#simPatient').value);
  if (b && p) enqueue(() => runCall(p, b.dataset.call, b.dataset.slot ?? null));
};
$('#missedBtn').onclick = () => { const p = patient($('#simPatient').value); if (p) enqueue(() => doubtLine(p)); };
$('#keypad').onclick = e => { const b = e.target.closest('[data-key]'); if (b) pendingReply?.({ type: 'key', key: b.dataset.key }); };
$('#chips').onclick = e => {
  const b = e.target.closest('[data-chip]');
  if (!b) return;
  const c = chipList[b.dataset.chip];
  pendingReply?.({ type: 'speech', text: c.text, conf: c.conf ?? null, via: 'chip' });
};
$('#typedForm').onsubmit = e => {
  e.preventDefault();
  const t = $('#typed').value.trim();
  if (!t || !pendingReply) return;
  $('#typed').value = '';
  pendingReply({ type: 'speech', text: t, conf: null, via: 'typed' });
};
$('#resetBtn').onclick = () => { try { localStorage.removeItem(STORE); } catch { /* ignore */ } location.reload(); };

// ---------- dashboard ----------

const DOSE_ICON = { taken: '✓', missed: '✕', unclear: '?' };
function renderDash() {
  const name = id => esc(patient(id)?.name ?? '?');
  const all = state.doses, taken = all.filter(d => d.status === 'taken').length;
  const openTickets = state.tickets.filter(t => t.status === 'open').length;
  const kpi = (label, value, sub, alerting = false) => `<div class="kpi${alerting ? ' alerting' : ''}"><span class="kpi-label">${label}</span><span class="kpi-value">${value}</span><span class="kpi-sub">${sub}</span></div>`;
  const rows = state.patients.map(p => {
    const s = stats(p);
    const strip = s.doses.slice(-10).map(d => `<span class="dose ${d.status}" title="${esc(SLOT_TIME[d.slot] ?? '')} dose: ${d.status}, ${clock(d.at)}">${DOSE_ICON[d.status]}</span>`).join('') || '<small>no doses yet</small>';
    return `<tr><td><b>${esc(p.name)}</b><br><small>${LANG_NAME[p.lang]}${p.age ? `, ${p.age}` : ''}</small></td>
      <td><span class="tag ${esc(p.teach.replace(' ', '_'))}">${esc(p.teach)}</span></td>
      <td><div class="strip">${strip}</div></td>
      <td class="num">${s.adherence == null ? '–' : `${s.adherence}%`}</td>
      <td class="num ${s.streak >= 2 ? 'bad' : ''}">${s.streak}</td></tr>`;
  }).join('');
  const alerts = state.alerts.map(a => `<li class="alert"><b>${name(a.pid)}</b>: ${esc(FLAG_EN[a.flag])} <small>${clock(a.at)} · said "${esc(a.text)}"</small></li>`).join('') || '<li class="empty">No red flags</li>';
  const tickets = state.tickets.map((t, i) => `<li><b>${name(t.pid)}</b>: "${esc(t.question)}" <small>${clock(t.at)}</small> ${t.status === 'open' ? `<button type="button" class="tiny" data-resolve="${i}">Mark answered</button>` : '<span class="tag passed">answered</span>'}</li>`).join('') || '<li class="empty">No doubts waiting</li>';
  const notes = state.notes.slice(0, 8).map(n => `<li><span class="tag ${n.kind}">${n.kind.toUpperCase()}</span> to ${esc(n.to)}: ${esc(n.text)} <small>${clock(n.at)}</small></li>`).join('') || '<li class="empty">Nothing sent yet</li>';
  const calls = state.calls.slice(0, 8).map(c => `<details><summary>${clock(c.at)} · ${name(c.pid)} · ${esc(c.title)} · <b>${esc(c.outcome)}</b></summary>
    ${c.lines.map(l => `<div class="logline ${l.who}">${esc(l.text)}${l.intent ? ` <span class="tag ${esc(l.intent)}">${esc(l.intent)}</span>` : ''}</div>`).join('')}</details>`).join('') || '<p class="empty">No calls yet</p>';
  $('#dash').innerHTML = `
    <div class="kpis">
      ${kpi('Adherence', all.length ? `${Math.round((100 * taken) / all.length)}%` : '–', `${taken} of ${all.length} doses confirmed`)}
      ${kpi('Patients on CareRing', state.patients.length, `${state.patients.filter(p => p.teach === 'passed').length} passed teach-back`)}
      ${kpi('Red alerts', state.alerts.length, state.alerts.length ? 'family and ASHA informed' : 'none today', state.alerts.length > 0)}
      ${kpi('Doubts for doctor', openTickets, 'outside the approved plan', openTickets > 0)}
    </div>
    <h3>Patients</h3>
    <table class="patients"><thead><tr><th>Patient</th><th>Teach-back</th><th>Last doses</th><th>Adherence</th><th>Missed in a row</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="legend"><span><span class="dose taken">✓</span> taken</span><span><span class="dose missed">✕</span> missed</span><span><span class="dose unclear">?</span> unclear</span></div>
    <h3>Red alerts</h3><ul class="list">${alerts}</ul>
    <h3>Doubts for the doctor</h3><ul class="list">${tickets}</ul>
    <h3>Family and ASHA notifications</h3><ul class="list">${notes}</ul>
    <h3>Call log</h3>${calls}`;
}
$('#dash').onclick = e => {
  const b = e.target.closest('[data-resolve]');
  if (b) { state.tickets[b.dataset.resolve].status = 'answered'; save(); }
};

voices = window.speechSynthesis?.getVoices() ?? [];
renderSim();
renderDash();
loadConfig();
