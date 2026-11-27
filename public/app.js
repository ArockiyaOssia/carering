// CareRing browser app: doctor console, keypad-phone simulator, live call and clinic dashboard.
import { parsePrescription, classify, classifyDoubt, teachBack, line, spokenPlan, colourFor, COLOURS, SLOTS, SLOT_TIME, FLAG_EN } from './core.js';

const DEMO_MIN = 300; // one simulated minute in ms, so a "10-minute" retry takes 3 s on video
const SPEECH = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };
const LANG_NAME = { ta: 'Tamil', hi: 'Hindi' };
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const EXAMPLE = 'Saroja, 62. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months. Warn giddiness, leg swelling.';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const wait = ms => new Promise(r => setTimeout(r, ms));
const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const note = (sel, text, kind = '') => { const el = $(sel); el.textContent = text; el.className = `note ${kind}`; };

// ---------- state (kept in this browser only) ----------

const STORE = 'carering-v1';
const seed = () => ({
  patients: [{
    id: '9876500002', name: 'Ramesh', age: 58, gender: 'M', lang: 'hi', phone: '9876500002', doctor: 'Dr. Meena',
    family: { name: 'Sunita', phone: '9876500012' }, teach: 'pending',
    plan: {
      medicines: [
        { name: 'Amlodipine', strength: '5 mg', times: ['morning'], food: 'any', days: 30, colour: 'white', uncertain: [] },
        { name: 'Glimepiride', strength: '1 mg', times: ['morning'], food: 'before', days: 30, colour: 'pink', uncertain: [] },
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

// ---------- voice: speak and listen ----------

let voices = [];
function voiceFor(lang) {
  const list = voices.filter(v => v.lang.replace('_', '-').toLowerCase() === SPEECH[lang].toLowerCase());
  return list.find(v => /natural|online/i.test(v.name)) || list.find(v => /google/i.test(v.name)) || list[0] || null;
}
function loadVoices() {
  voices = window.speechSynthesis?.getVoices() ?? [];
  const missing = ['ta', 'hi'].filter(l => !voiceFor(l)).map(l => LANG_NAME[l]);
  const el = $('#voiceStatus');
  el.textContent = missing.length ? `No ${missing.join(' / ')} voice here: lines show as text. Microsoft Edge has both.` : 'Tamil and Hindi voices ready';
  el.className = `pill ${missing.length ? 'warn' : 'ok'}`;
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = loadVoices;

function speak(text, lang) {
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

function showMic(on, text = '') { $('#mic').hidden = !on; $('#micText').textContent = text; }

let pendingReply = null; // set while the agent waits for the patient: mic, chip, typed text or keypad
function listenReply(lang, { keysOnly = false, timeout = 9000 } = {}) {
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
    showMic(true, keysOnly ? 'Waiting for keypad: 1 or 2' : `Listening (${SPEECH[lang]})…`);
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
function phoneUI(mode, p) {
  $('#screen').className = `screen ${mode}`;
  $('#scrState').textContent = { idle: 'Idle', ringing: 'Incoming call', talking: 'On call', dialing: 'Missed call sent' }[mode];
  $('#scrCaller').textContent = mode === 'idle' ? (p ? `${p.name}\n+91 ${p.phone}` : '') : `${p.doctor} Clinic\n(CareRing)`;
  $('#answerBtn').disabled = $('#declineBtn').disabled = mode !== 'ringing';
  clearInterval(callTimer);
  $('#scrTimer').textContent = '';
  if (mode === 'talking') {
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
  $('#callTitle').textContent = `${title} · ${p.name}`;
  setChips([]);
  return call;
}

function addLine(call, who, text, extra = {}) {
  call.lines.push({ who, text, ...extra });
  const div = document.createElement('div');
  div.className = `bubble ${who}`;
  const tag = extra.intent ? `<span class="tag ${extra.intent}">${esc(extra.intent.replace('_', ' '))}${extra.conf != null ? ` · ${Math.round(extra.conf * 100)}%` : ''}${extra.via ? ` · ${extra.via}` : ''}</span>` : '';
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

async function agent(call, p, key, ctx = {}) {
  const l = line(p.lang, key, { p, doctor: p.doctor, ...ctx });
  await agentSays(call, p, l.text, l.en);
}
async function agentSays(call, p, text, en) {
  addLine(call, 'agent', text, { en });
  await speak(text, p.lang);
}

async function hear(call, p, opts = {}) {
  const r = await listenReply(p.lang, opts);
  if (r.type === 'speech') {
    r.c = classify(r.text);
    addLine(call, 'patient', r.text, { conf: r.conf, intent: opts.label ?? r.c.intent, via: r.via });
  } else if (r.type === 'key') addLine(call, 'patient', `Pressed ${r.key}`, { intent: 'keypad' });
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

const yesNoChips = p => (p.lang === 'hi' ? [chip('हाँ', 'yes'), chip('नहीं', 'no')] : [chip('ஆமா', 'yes'), chip('இல்ல', 'no')]);
const doseChips = p => (p.lang === 'hi'
  ? [chip('हाँ जी, ले ली', 'took it'), chip('खा ली', 'took it'), chip('ले ली', 'took it, noisy line', { conf: 0.45, kind: 'noise' }), chip('अभी नहीं', 'not yet'),
    chip('वो घर पर नहीं हैं', 'someone else answers'), chip('चक्कर आ रहे हैं', 'feeling giddy', { kind: 'red' }), { text: 'हम्म… ले…', label: 'TV noise · unclear', conf: 0.3, kind: 'noise' }]
  : [chip('எடுத்துட்டேன்', 'took it'), chip('சாப்டேன் மா', 'took it'), chip('எடுத்துட்டேன்', 'took it, noisy line', { conf: 0.45, kind: 'noise' }), chip('இன்னும் இல்ல', 'not yet'),
    chip(p.gender === 'M' ? 'ஐயா இல்ல, வெளிய போயிருக்காங்க' : 'அம்மா இல்ல, வெளிய போயிருக்காங்க', 'someone else answers'), chip('தலை சுத்துது', 'feeling giddy', { kind: 'red' }),
    { text: 'ம்ம்… சா…', label: 'TV noise · unclear', conf: 0.3, kind: 'noise' }]);
const teachChips = p => [
  chip(spokenPlan(p.plan.medicines, p.lang), 'all correct'),
  chip(spokenPlan(p.plan.medicines, p.lang, true), 'one mistake'),
  p.lang === 'hi' ? chip('सीने में दर्द है', 'chest pain', { kind: 'red' }) : chip('நெஞ்சு வலிக்குது', 'chest pain', { kind: 'red' }),
];
function doubtChips(p) {
  const [m0] = p.plan.medicines;
  const m1 = p.plan.medicines[1] ?? m0, m2 = p.plan.medicines[2] ?? m0;
  return p.lang === 'hi'
    ? [chip(`${tablet(m1, 'hi')} ख़त्म हो गई, दोबारा लेनी है?`, 'ran out, buy again?'), chip(`${tablet(m2, 'hi')} कब लेनी है?`, 'when do I take it?'),
      chip(`${m0.name} बंद कर दूँ?`, 'can I stop it?'), chip('सीने में दर्द है', 'chest pain', { kind: 'red' })]
    : [chip(`${tablet(m1, 'ta')} தீர்ந்துடுச்சு, திரும்ப வாங்கணுமா?`, 'ran out, buy again?'), chip(`${tablet(m2, 'ta')} எப்போ சாப்பிடணும்?`, 'when do I take it?'),
      chip(`${m0.name} நிறுத்தலாமா?`, 'can I stop it?'), chip('நெஞ்சு வலிக்குது', 'chest pain', { kind: 'red' })];
}

// ---------- the calls ----------

// Red-flag words win over everything. Ask once only if the line was unclear or the
// sentence also had a "no" in it ("nenju vali illa"); yes, unclear or silence escalates.
async function confirmFlag(call, p, c, r) {
  const unsure = (r.conf != null && r.conf < 0.6) || c.hits.some(h => h.intent === 'not_taken');
  if (!unsure) return true;
  await agent(call, p, 'flagConfirm', { flag: c.flag });
  setChips(yesNoChips(p));
  const a = await hear(call, p, { timeout: 8000 });
  return !((a.type === 'speech' && a.c.intent === 'not_taken') || a.key === '2');
}

async function redFlag(call, p, flag, text) {
  await agent(call, p, 'redAction');
  const at = Date.now();
  state.alerts.unshift({ pid: p.id, flag, text, at });
  state.notes.unshift(
    { pid: p.id, kind: 'asha', to: 'ASHA worker', text: `Urgent: visit ${p.name} today (${FLAG_EN[flag]}).`, at },
    { pid: p.id, kind: 'sms', to: `${p.family.name} (+91 ${p.family.phone})`, text: `CareRing alert: ${p.name} reported ${FLAG_EN[flag]} at ${clock(at)}. Advised hospital or 108. Please check on them now.`, at },
  );
  end(call, `RED FLAG: ${FLAG_EN[flag]}`);
}

async function explainCall(p) {
  const call = newCall(p, 'explain', 'Explain call');
  const meds = p.plan.medicines;
  if (!(await ringWithRetry(p, call))) {
    p.teach = 'no answer';
    state.notes.unshift({ pid: p.id, kind: 'asha', to: 'ASHA worker', text: `${p.name} did not answer the explain call twice. Please explain the new prescription on your visit.`, at: Date.now() });
    return end(call, 'not answered twice: ASHA asked to visit');
  }
  await agent(call, p, 'greet');
  await agent(call, p, 'intro');
  for (const med of meds) await agent(call, p, 'med', { med });
  if (p.plan.warnings.length) await agent(call, p, 'warn', { warnings: p.plan.warnings });

  for (let attempt = 0; ; attempt++) {
    await agent(call, p, attempt ? 'tryAgain' : 'teachAsk');
    setChips(teachChips(p));
    let r = await hear(call, p, { label: 'teach-back', timeout: 15000 });
    if (r.type === 'silence') { await agent(call, p, 'silence'); r = await hear(call, p, { label: 'teach-back', timeout: 15000 }); }
    if (r.type === 'key') { // any key: repeat the medicines, then ask again
      for (const med of meds) await agent(call, p, 'med', { med });
      attempt--;
      continue;
    }
    if (r.type === 'speech') {
      if (r.c.intent === 'red_flag' && await confirmFlag(call, p, r.c, r)) return redFlag(call, p, r.c.flag, r.text);
      if (r.c.intent === 'other_person') { await agent(call, p, 'otherPerson'); return end(call, 'someone else answered: call back later'); }
      const tb = teachBack(r.text, meds);
      addLine(call, 'system', tb.pass ? 'Teach-back: every tablet and time correct' : `Teach-back: needs correction for ${tb.wrong.map(k => meds[k].name).join(', ')}`);
      if (tb.pass) { p.teach = 'passed'; await agent(call, p, 'correct'); break; }
      if (attempt < 2) {
        await agent(call, p, 'fix');
        for (const k of tb.wrong) await agent(call, p, 'med', { med: meds[k] }); // correct only what was wrong
        continue;
      }
    }
    p.teach = 'failed';
    await agent(call, p, 'teachFail');
    state.notes.unshift({ pid: p.id, kind: 'asha', to: 'ASHA worker', text: `${p.name} could not repeat the prescription back. Please explain the tablets in person.`, at: Date.now() });
    break;
  }
  await agent(call, p, 'close');
  end(call, p.teach === 'passed' ? 'understood (teach-back passed)' : 'teach-back failed: ASHA visit');
}

async function keypadFallback(call, p, ctx) {
  await agent(call, p, 'keypad', ctx);
  setChips([]);
  const r = await hear(call, p, { keysOnly: true, timeout: 10000 });
  return r.key === '1' ? 'taken' : r.key === '2' ? 'not_taken' : 'unclear';
}

// Returns 'taken' | 'not_taken' | 'other_person' | 'unclear' | 'no_response' | { flag, text }
async function askDose(call, p, ctx) {
  let misses = 0, silences = 0;
  await agent(call, p, 'doseAsk', ctx);
  for (;;) {
    setChips(doseChips(p));
    const r = await hear(call, p);
    if (r.type === 'key') {
      if (r.key === '1') return 'taken';
      if (r.key === '2') return 'not_taken';
      await agent(call, p, 'doseAsk', ctx); // 9 or any other key: repeat
      continue;
    }
    if (r.type === 'silence') {
      if (++silences > 1) return 'no_response';
      await agent(call, p, 'silence');
      await agent(call, p, 'doseAsk', ctx);
      continue;
    }
    const c = r.c;
    if (c.intent === 'red_flag') {
      if (await confirmFlag(call, p, c, r)) return { flag: c.flag, text: r.text };
      await agent(call, p, 'doseAsk', ctx);
      continue;
    }
    if (c.intent === 'other_person' || c.intent === 'not_taken') return c.intent;
    if (c.intent === 'unknown') {
      if (++misses >= 2) return keypadFallback(call, p, ctx);
      await agent(call, p, 'noise');
      continue;
    }
    if (r.conf != null && r.conf < 0.6) { // "taken" but the line was unclear: confirm before saving
      await agent(call, p, 'doseConfirm', ctx);
      setChips(yesNoChips(p));
      const a = await hear(call, p);
      if ((a.type === 'speech' && a.c.intent === 'taken') || a.key === '1') return 'taken';
      if ((a.type === 'speech' && a.c.intent === 'not_taken') || a.key === '2') return 'not_taken';
      return keypadFallback(call, p, ctx);
    }
    return 'taken';
  }
}

function stats(p) {
  const d = state.doses.filter(x => x.pid === p.id);
  const taken = d.filter(x => x.status === 'taken').length;
  let streak = 0;
  for (let i = d.length - 1; i >= 0 && d[i].status === 'missed'; i--) streak++;
  return { total: d.length, taken, adherence: d.length ? Math.round((100 * taken) / d.length) : null, streak };
}

function logDose(p, slot, status) {
  state.doses.push({ pid: p.id, slot, status, at: Date.now() });
  save();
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

async function doseCall(p, slot, retry = false) {
  const meds = p.plan.medicines.filter(m => m.times.includes(slot));
  const ctx = { slot, meds };
  const call = newCall(p, 'dose', `${SLOT_TIME[slot]} dose call${retry ? ' (retry)' : ''}`);
  if (!(await ringWithRetry(p, call))) {
    logDose(p, slot, 'missed');
    end(call, 'missed: no answer twice');
    return checkEscalation(p, slot, meds);
  }
  const out = await askDose(call, p, ctx);
  if (out === 'taken') {
    await agent(call, p, 'doseThanks', ctx);
    logDose(p, slot, 'taken');
    return end(call, 'taken');
  }
  if (out === 'not_taken' || out === 'other_person') {
    if (retry) {
      await agent(call, p, 'bye');
      logDose(p, slot, 'missed');
      end(call, 'missed: still not taken');
      return checkEscalation(p, slot, meds);
    }
    await agent(call, p, out === 'other_person' ? 'otherPerson' : 'doseLater', ctx);
    end(call, `${out === 'other_person' ? 'someone else answered' : 'not yet'}: calling back in 30 min (demo: ${(30 * DEMO_MIN) / 1000} s)`);
    setTimeout(() => enqueue(() => doseCall(p, slot, true)), 30 * DEMO_MIN);
    return;
  }
  if (out.flag) return redFlag(call, p, out.flag, out.text);
  await agent(call, p, 'bye');
  logDose(p, slot, 'unclear');
  end(call, out === 'no_response' ? 'no response: logged' : 'unclear even on keypad: logged for review');
}

async function answerDoubt(p, question, call) {
  addLine(call, 'system', 'Checking the approved plan…');
  try {
    const r = await fetch('/api/doubt', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ patient: { name: p.name, lang: p.lang, gender: p.gender, doctor: p.doctor }, plan: p.plan, question }),
    });
    if (!r.ok) throw new Error(r.status);
    const a = await r.json();
    return a.kind === 'answered' && a.answer ? { text: a.answer, en: a.answer_english, source: 'Claude' } : null;
  } catch {
    const d = classifyDoubt(question, p.plan.medicines);
    if (d.kind === 'refill') return { ...line(p.lang, 'refill', { p, doctor: p.doctor, med: d.med }), source: 'rules' };
    if (d.kind === 'timing') return { ...line(p.lang, 'med', { p, med: d.med }), source: 'rules' };
    return null;
  }
}

async function doubtLine(p) {
  const call = newCall(p, 'doubt', 'Doubt line call-back');
  phoneUI('dialing', p);
  addLine(call, 'system', `Missed call from +91 ${p.phone}. Free call-back in 10 s (demo: 3 s)`);
  await wait(3000);
  if (!(await ring(p, call))) return end(call, 'call-back not answered');
  await agent(call, p, 'doubtOpen');
  setChips(doubtChips(p));
  let r = await hear(call, p, { label: 'question', timeout: 15000 });
  if (r.type !== 'speech') { await agent(call, p, 'silence'); r = await hear(call, p, { label: 'question', timeout: 15000 }); }
  if (r.type !== 'speech') { await agent(call, p, 'bye'); return end(call, 'no question heard'); }
  setChips([]);
  if (r.c.intent === 'red_flag' && await confirmFlag(call, p, r.c, r)) return redFlag(call, p, r.c.flag, r.text);
  const ans = await answerDoubt(p, r.text, call);
  if (ans) await agentSays(call, p, ans.text, ans.en);
  else {
    await agent(call, p, 'offPlan');
    state.tickets.unshift({ pid: p.id, question: r.text, at: Date.now(), status: 'open' });
  }
  await agent(call, p, 'bye');
  end(call, ans ? `answered from the plan (${ans.source})` : 'sent to the doctor as a doubt ticket');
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

function renderMeds() {
  $('#meds').innerHTML = draft.medicines.map((m, i) => {
    const u = f => (m.uncertain.includes(f) || (f === 'times' && !m.times.length) ? ' unsure' : '');
    return `<div class="med" data-i="${i}">
      <div class="med-row">
        <input class="name${u('name')}" data-f="name" value="${esc(m.name)}" placeholder="Medicine" aria-label="Medicine name">
        <input class="strength${u('strength')}" data-f="strength" value="${esc(m.strength)}" aria-label="Strength">
        <select data-f="colour" aria-label="Tablet colour"><option value="">colour?</option>${Object.keys(COLOURS).map(c => `<option ${c === m.colour ? 'selected' : ''}>${c}</option>`).join('')}</select>
        <span class="swatch" style="background:${COLOURS[m.colour] ? m.colour : 'transparent'}"></span>
        <button type="button" class="tiny ghost" data-del="${i}" aria-label="Remove ${esc(m.name)}">Remove</button>
      </div>
      <div class="med-row">
        <span class="times${u('times')}">${SLOTS.map(s => `<label><input type="checkbox" data-slot="${s}" ${m.times.includes(s) ? 'checked' : ''}> ${s}</label>`).join('')}</span>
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
    if (f === 'name' && !m.colour) m.colour = colourFor(m.name);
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
  note('#parseNote', 'Structuring the prescription…');
  let plan, source = 'Claude';
  try {
    const r = await fetch('/api/parse', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!r.ok) throw new Error(r.status);
    plan = await r.json();
  } catch {
    plan = parsePrescription(text);
    source = 'offline rules';
  }
  for (const m of plan.medicines) { m.colour ||= colourFor(m.name); m.uncertain ??= []; }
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
  clearInterval(countdownTimer);
  let left = 30;
  const go = () => { clearInterval(countdownTimer); $('#countdown').textContent = ''; enqueue(() => explainCall(p)); };
  const tick = () => {
    if (left <= 0) return go();
    $('#countdown').innerHTML = `Approved. Explain call to ${esc(p.name)} in ${left--} s <button type="button" class="tiny primary" id="runNow">Run call now</button>`;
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
  dictRec.onend = () => { dictRec = null; $('#micBtn').textContent = 'Browser mic (en-IN)'; };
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
    slots.map(s => `<button type="button" class="ghost" data-call="dose" data-slot="${s}">${SLOT_TIME[s]} dose call</button>`).join('');
  if (!inCall) phoneUI('idle', p);
}
$('#simPatient').onchange = renderSim;
$('#callButtons').onclick = e => {
  const b = e.target.closest('[data-call]'), p = patient($('#simPatient').value);
  if (!b || !p) return;
  enqueue(() => (b.dataset.call === 'explain' ? explainCall(p) : doseCall(p, b.dataset.slot)));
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

function renderDash() {
  const name = id => esc(patient(id)?.name ?? '?');
  const rows = state.patients.map(p => {
    const s = stats(p);
    return `<tr><td><b>${esc(p.name)}</b> <small>${LANG_NAME[p.lang]}${p.age ? `, ${p.age}` : ''}</small></td>
      <td>${s.adherence == null ? '–' : `${s.adherence}%`} <small>${s.taken}/${s.total}</small></td>
      <td class="${s.streak >= 2 ? 'bad' : ''}">${s.streak}</td><td><span class="tag ${p.teach.replace(' ', '_')}">${esc(p.teach)}</span></td></tr>`;
  }).join('');
  const alerts = state.alerts.map(a => `<li class="alert"><b>${name(a.pid)}</b>: ${esc(FLAG_EN[a.flag])} <small>${clock(a.at)} · said "${esc(a.text)}"</small></li>`).join('') || '<li class="empty">No red flags</li>';
  const tickets = state.tickets.map((t, i) => `<li><b>${name(t.pid)}</b>: "${esc(t.question)}" <small>${clock(t.at)}</small> ${t.status === 'open' ? `<button type="button" class="tiny" data-resolve="${i}">Mark answered</button>` : '<span class="tag passed">answered</span>'}</li>`).join('') || '<li class="empty">No doubts waiting</li>';
  const notes = state.notes.slice(0, 8).map(n => `<li><span class="tag ${n.kind}">${n.kind.toUpperCase()}</span> to ${esc(n.to)}: ${esc(n.text)} <small>${clock(n.at)}</small></li>`).join('') || '<li class="empty">Nothing sent yet</li>';
  const calls = state.calls.slice(0, 8).map(c => `<details><summary>${clock(c.at)} · ${name(c.pid)} · ${esc(c.title)} · <b>${esc(c.outcome)}</b></summary>
    ${c.lines.map(l => `<div class="logline ${l.who}">${esc(l.text)}${l.intent ? ` <span class="tag ${l.intent}">${esc(l.intent)}</span>` : ''}</div>`).join('')}</details>`).join('') || '<p class="empty">No calls yet</p>';
  $('#dash').innerHTML = `
    <table class="stats"><thead><tr><th>Patient</th><th>Adherence</th><th>Missed in a row</th><th>Teach-back</th></tr></thead><tbody>${rows}</tbody></table>
    <h3>Red alerts</h3><ul class="list">${alerts}</ul>
    <h3>Doubts for the doctor</h3><ul class="list">${tickets}</ul>
    <h3>Family and ASHA notifications</h3><ul class="list">${notes}</ul>
    <h3>Call log</h3>${calls}`;
}
$('#dash').onclick = e => {
  const b = e.target.closest('[data-resolve]');
  if (b) { state.tickets[b.dataset.resolve].status = 'answered'; save(); }
};

loadVoices();
renderSim();
renderDash();
