// CareRing browser app. 1) The doctor speaks the prescription, checks it, and presses Save & send.
// 2) The server texts the family contact and schedules the calls. 3) Follow-ups shows what the calls found.
// Reports: the doctor speaks any medical report and shares it (reports.js). Settings: doctor, voice, call style.
// When no phone key (Plivo or Twilio) is set, calls play in a simulated patient phone in the browser.
import { parsePrescription, spokenDigits, classify, classifyDoubt, infoRequest, isBackchannel, line, colourFor, shapeFor, COLOURS, SHAPES, SLOTS, SLOT_TIME, FLAG_EN, activeSlots, langAsked, sttTerms } from './core.js';
import { startCall, drive, noAnswer, allLines } from './flows.js';
import { Mic } from './voice-io.js';
import { initReports } from './reports.js';

const SPEECH = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };
const LANG_NAME = { ta: 'Tamil', hi: 'Hindi', en: 'English' };
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const EXAMPLE = 'Saroja, 62, Tamil. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months. Warn giddiness, leg swelling.'; // no phone numbers: the doctor says them, so a demo never calls a stranger

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const wait = ms => new Promise(r => setTimeout(r, ms));
const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const when = t => { const d = new Date(t), today = new Date(); return d.toDateString() === today.toDateString() ? clock(t) : `${d.toLocaleDateString([], { weekday: 'short' })} ${clock(t)}`; };
const note = (sel, text, kind = '') => { const el = $(sel); el.textContent = text; el.className = `note ${kind}`; };
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// ---------- server state ----------

let S = { config: {}, settings: {}, reports: [], patients: [], calls: [], doses: [], tickets: [], alerts: [], messages: [], jobs: [], live: [] };
const cfg = () => S.config ?? {};
let recording = null; // the doctor's voice intro being recorded: { stop, timer }
const patient = id => S.patients.find(p => p.id === id);

async function refresh() {
  try {
    const r = await fetch('/api/state');
    if (r.status === 401) { location.reload(); return; } // clinic PIN on: the server shows its sign-in page
    S = await r.json();
  } catch { return; }
  renderProviders();
  renderFollowups();
  renderReports();
  renderSettings();
}
setInterval(() => { if (!document.hidden) refresh(); }, 2000);

function renderProviders() {
  const c = cfg(), browserTamil = Boolean(voiceFor('ta'));
  const chips = [
    ['Wispr Flow', true],
    [c.voice ? `${VOICE_NAME[c.voiceFirst] ?? 'Sarvam'} voice${Object.values(c.voices ?? {}).filter(Boolean).length > 1 ? ' + backup' : ''}` : browserTamil ? 'Browser voice' : 'Voice key not set', c.voice || browserTamil],
    [c.llm ? c.llm : 'AI key not set', Boolean(c.llm)],
    [c.phone ? `${c.provider} calls${c.stream ? ' (live audio)' : ''}${c.sms ? ' + SMS' : ''}` : 'Calls simulated (phone key not set)', c.phone],
  ];
  $('#providers').innerHTML = chips.map(([t, on]) => `<span class="prov ${on ? 'on' : ''}">${esc(t)}</span>`).join('');
  const open = S.alerts.length + S.tickets.filter(t => t.status === 'open').length;
  $('#badge').hidden = !open;
  $('#badge').textContent = open;
}

// ---------- tabs ----------

function show(view) {
  for (const b of document.querySelectorAll('.tabs [role=tab]')) b.setAttribute('aria-selected', String(b.dataset.view === view));
  for (const v of ['prescribe', 'reports', 'followups', 'settings']) $(`#view-${v}`).hidden = view !== v;
  $('#sendBar').hidden = view !== 'prescribe' || $('#review').hidden;
  if (view === 'followups') refresh();
}
document.querySelector('.tabs').onclick = e => { const b = e.target.closest('[data-view]'); if (b) show(b.dataset.view); };

// ---------- voice out ----------

let voices = [];
function voiceFor(lang) {
  const list = voices.filter(v => v.lang.replace('_', '-').toLowerCase() === SPEECH[lang].toLowerCase());
  return list.find(v => /natural|online/i.test(v.name)) || list.find(v => /google/i.test(v.name)) || list[0] || null;
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => { voices = speechSynthesis.getVoices(); renderProviders(); };

function speakBrowser(text, lang) {
  return new Promise(resolve => {
    const v = voiceFor(lang);
    if (!v) return setTimeout(resolve, Math.min(7000, 900 + text.length * 45)); // no voice: time to read
    const u = new SpeechSynthesisUtterance(text);
    u.voice = v; u.lang = v.lang; u.rate = 0.95;
    const safety = setTimeout(resolve, 5000 + text.length * 150); // Chrome sometimes never fires onend
    u.onend = u.onerror = () => { clearTimeout(safety); resolve(); };
    speechSynthesis.speak(u);
  });
}

// One line of Sarvam audio. With bargeIn, a stricter VAD listens meanwhile and stops the agent when the patient talks.
async function speakSarvam(text, lang, bargeIn) {
  const r = await post('/api/tts', { text, lang });
  if (!r.ok) throw new Error(`tts ${r.status}`);
  const { id } = await r.json();
  return playAudio(`/tts/${id}.mp3`, bargeIn);
}
function playAudio(url, bargeIn) {
  return new Promise((resolve, reject) => {
    const a = new Audio(url);
    const fade = fader(a);
    let off = null;
    const done = result => { off?.(); mic.strict = false; resolve(result); };
    a.onended = () => done('done');
    a.onerror = () => { off?.(); mic.strict = false; reject(new Error('audio failed')); };
    a.play().then(() => {
      if (!bargeIn || !micOn || !$('#bargeIn').checked) return;
      mic.strict = true;
      const t0 = performance.now();
      off = mic.on('start', () => { if (performance.now() - t0 > 600) { fade(); done('interrupted'); } }); // skip our own onset
    }).catch(reject);
  });
}

// The agent's voice goes through a gain node, so a barge-in fades it out over 50 ms on a raised-cosine
// curve instead of stopping mid-waveform (a click). Same curve as the phone line (audio.js).
let outCtx = null;
const FADE_S = 0.05;
const FADE_CURVE = Float32Array.from({ length: 64 }, (_, i) => 0.5 + 0.5 * Math.cos(Math.PI * i / 63));
function fader(audio) {
  try {
    outCtx ??= new AudioContext();
    if (outCtx.state === 'suspended') outCtx.resume().catch(() => {});
    const gain = outCtx.createGain();
    outCtx.createMediaElementSource(audio).connect(gain).connect(outCtx.destination);
    return () => {
      try { gain.gain.cancelScheduledValues(outCtx.currentTime); gain.gain.setValueCurveAtTime(FADE_CURVE, outCtx.currentTime, FADE_S); } catch { audio.pause(); return; }
      setTimeout(() => audio.pause(), FADE_S * 1000 + 20);
    };
  } catch { return () => audio.pause(); }
}

async function speak(text, lang, bargeIn = false) {
  $('#simScreen').classList.add('speaking');
  try {
    if (cfg().voice) {
      try { return await speakSarvam(text, lang, bargeIn); } catch (e) { console.warn('Sarvam voice failed, using browser voice:', e.message); }
    }
    await speakBrowser(text, lang);
    return 'done';
  } finally { $('#simScreen').classList.remove('speaking'); }
}
// Generate a call's audio ahead of time, each line in its own language.
const prewarm = lines => { if (cfg().voice) for (const lang of new Set(lines.map(l => l.lang))) post('/api/prewarm', { texts: lines.filter(l => l.lang === lang).map(l => l.text), lang }).catch(() => {}); };

// ---------- microphone: echo cancellation, noise suppression, VAD, Sarvam speech-to-text ----------

const mic = new Mic();
let micOn = false, micStarting = null;
// Starts the mic once (permission prompt). Never blocks for more than 4 s: chips, typing and keypad still work.
async function ensureMic() {
  if (micOn || !cfg().stt) return micOn;
  micStarting ??= mic.start().then(startMeter, e => { console.warn('microphone unavailable:', e.message); micStarting = null; });
  await Promise.race([micStarting, wait(4000)]);
  return micOn;
}
function startMeter() {
  micOn = true;
  $('#vad').hidden = false;
  const bars = [...document.querySelectorAll('#wave i')];
  const meter = () => {
    const lvl = Math.min(1, mic.level / 0.12);
    $('#vadLevel').style.width = `${lvl * 100}%`;
    $('#vadFloor').style.left = `${Math.min(100, (mic.threshold() / 0.12) * 100)}%`;
    $('#vadState').textContent = mic.speaking ? 'speech' : 'quiet';
    $('#vad').classList.toggle('talking', mic.speaking);
    if (dictating) bars.forEach((b, i) => { b.style.height = `${6 + lvl * 40 * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.7 + performance.now() / 160)))}px`; });
    requestAnimationFrame(meter);
  };
  meter();
}

// q: { ctx: 'rx' | a report kind } for a doctor's dictation, or { terms: 'Glycomet|Telma' } for a call.
async function transcribe(wav, lang, q = {}) {
  const r = await fetch(`/api/stt?${new URLSearchParams({ lang, ...q })}`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j.transcript;
}

function showMic(on, text = '') { $('#mic').hidden = !on; $('#micText').textContent = text; }

let pendingReply = null; // set while the agent waits for the patient: voice, chip, typed text or keypad

// One utterance through VAD + Sarvam STT, racing chips, typing and keypad.
function listenSarvam(lang, timeout, terms = []) {
  return new Promise(resolve => {
    let done = false, cancel = () => {};
    const finish = r => { if (done) return; done = true; pendingReply = null; showMic(false); cancel(); resolve(r); };
    pendingReply = finish;
    showMic(true, `Listening (${SPEECH[lang] ?? 'any language'}), speak any time`);
    cancel = mic.listen({
      timeoutMs: timeout,
      onStart: () => showMic(true, 'Hearing you…'),
      onEnd: async heard => {
        if (heard === undefined || done) return;
        if (!heard) return finish({ type: 'silence' });
        showMic(true, 'Transcribing with Sarvam…');
        // Clarity from the signal-to-noise ratio: a noisy line asks to confirm before saving.
        const conf = Math.round(Math.max(0.2, Math.min(0.97, (heard.snrDb - 4) / 20)) * 100) / 100;
        try { finish({ type: 'speech', text: await transcribe(heard.wav, lang, terms.length ? { terms: terms.join('|') } : {}), conf, via: 'Sarvam STT' }); } catch (e) {
          console.warn('speech-to-text failed:', e.message);
          finish({ type: 'speech', text: '', conf: 0.2, via: 'mic' }); // unclear: ask again, then keypad
        }
      },
    });
  });
}

// Browser speech recognition when no Sarvam key is set.
function listenReply(lang, { keysOnly = false, timeout = 9000, terms = [] } = {}) {
  if (micOn && !keysOnly) return listenSarvam(lang, timeout, terms);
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
    showMic(true, keysOnly ? 'Waiting for the keypad: 1 or 2' : `Listening (${SPEECH[lang] ?? 'any language'})…`);
    if (!SR || keysOnly) return;
    rec = new SR();
    rec.lang = SPEECH[lang] ?? 'en-IN'; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.onresult = e => {
      const res = e.results[e.results.length - 1];
      arm();
      if (!res.isFinal) return showMic(true, res[0].transcript);
      finish({ type: 'speech', text: res[0].transcript, conf: res[0].confidence || null, via: 'mic' });
    };
    rec.onerror = e => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      rec.onend = null;
      showMic(true, `Mic unavailable (${e.error}): use the reply chips, type, or the keys`);
    };
    rec.onend = () => { if (!done) try { rec.start(); } catch { /* restarting too fast */ } };
    try { rec.start(); } catch { /* no mic */ }
  });
}

// ---------- 1. the doctor speaks ----------

$('#wave').innerHTML = '<i></i>'.repeat(28);
let dictating = false, stopDictation = () => {}, parseTimer, draft = null;
const edited = new Set();

function setDictating(on, hint) {
  dictating = on;
  $('#micBtn').setAttribute('aria-pressed', String(on));
  $('#micBtn').querySelector('.sr-only').textContent = on ? 'Stop' : 'Start speaking';
  $('#wave').classList.toggle('live', on);
  if (!on) document.querySelectorAll('#wave i').forEach(b => { b.style.height = '6px'; });
  $('#micHint').textContent = hint ?? (on ? 'Listening… tap again when you are done.' : 'Tap the mic and speak, or dictate into the box below.');
}

function appendText(t, reparse = true) {
  if (!t) return;
  const box = $('#dictation');
  box.value = `${box.value} ${t}`.trim();
  box.scrollTop = box.scrollHeight;
  if (!reparse) return;
  clearTimeout(parseTimer);
  parseTimer = setTimeout(understand, 700);
}

$('#micBtn').onclick = async () => {
  if (asking) return stopAsking();
  if (dictating) return stopDictation();
  if (cfg().stt && await ensureMic()) return dictateSarvam();
  if (SR) return dictateBrowser();
  note('#parseNote', 'No speech recognition here. Dictate with Wispr Flow into the box, or type.', 'warn');
};

// Sarvam: each pause ends a phrase, which is transcribed and added while the doctor keeps talking.
async function dictateSarvam() {
  setDictating(true);
  let cancel = () => {}, stopped = false;
  stopDictation = () => { stopped = true; if (!mic.endNow()) cancel(); setDictating(false, 'Finishing…'); };
  while (!stopped) {
    const heard = await new Promise(res => { cancel = mic.listen({ timeoutMs: 120000, onEnd: res }); });
    if (!heard) continue;
    try { appendText(await transcribe(heard.wav, 'en', { ctx: 'rx' })); } catch (e) { note('#parseNote', `Speech-to-text failed: ${e.message}`, 'warn'); }
  }
  setDictating(false);
  clearTimeout(parseTimer);
  await understand();
  askForMissing();
}

function dictateBrowser() {
  const rec = new SR();
  rec.lang = 'en-IN'; rec.continuous = true; rec.interimResults = false;
  rec.onresult = e => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) appendText(e.results[i][0].transcript); };
  rec.onend = async () => { setDictating(false); await understand(); askForMissing(); };
  stopDictation = () => rec.stop();
  setDictating(true);
  const bars = [...document.querySelectorAll('#wave i')];
  const idle = () => { if (!dictating) return; bars.forEach((b, i) => { b.style.height = `${8 + 14 * Math.abs(Math.sin(i + performance.now() / 220))}px`; }); requestAnimationFrame(idle); };
  idle();
  rec.start();
}

$('#exampleBtn').onclick = async () => { $('#dictation').value = EXAMPLE; await understand(); askForMissing(); };
$('#dictation').addEventListener('input', () => { clearTimeout(parseTimer); parseTimer = setTimeout(understand, 1200); });

// Turn the spoken text into a plan: the AI when a key is set, the offline rules otherwise; rules fill any gaps.
let parseSeq = 0;
async function understand() {
  const text = $('#dictation').value.trim();
  if (!text) return;
  const seq = ++parseSeq;
  const rules = parsePrescription(text);
  note('#parseNote', cfg().llm ? `Understanding with ${cfg().llm}…` : 'Understanding…');
  let plan = rules, source = 'offline rules';
  if (cfg().llm) {
    try {
      const r = await post('/api/parse', { text: spokenDigits(text) });
      if (!r.ok) throw new Error(r.status);
      plan = await r.json();
      source = plan.source;
      for (const [k, v] of Object.entries(rules.patient)) if (!plan.patient[k] || (k === 'family' && !plan.patient.family?.phone)) plan.patient[k] = v;
    } catch { /* keep the rules result */ }
  }
  if (seq !== parseSeq) return; // a newer phrase arrived meanwhile
  for (const m of plan.medicines) { m.colour ||= colourFor(m.name); m.shape ||= shapeFor(m.name); m.uncertain ??= []; }
  draft = { ...plan, transcript: text };
  fillPatient(plan.patient);
  $('#warnings').value = plan.warnings.join(', ');
  const first = $('#review').hidden;
  $('#review').hidden = false;
  $('#sendBar').hidden = false;
  $('#sent').hidden = true;
  renderMeds(first);
  note('#parseNote', plan.medicines.length ? `Understood by ${source}: ${plan.medicines.length} tablet(s).` : 'No tablets heard yet. Try: "Glycomet 500 twice a day after food".', plan.medicines.length ? 'ok' : 'warn');
  if (first) $('#review').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- voice prompts: CareRing asks out loud for whatever is still missing ----------

const ASK = {
  name: { q: "What is the patient's name?", hint: 'Say the name' },
  phone: { q: "What is the patient's mobile number?", hint: 'Say the 10-digit mobile number' },
  lang: { q: 'Should we call in English, Tamil or Hindi?', hint: 'Say English, Tamil or Hindi' },
};
const missingField = () => (!$('#pName').value.trim() ? 'name' : !/^[6-9]\d{9}$/.test($('#pPhone').value.trim()) ? 'phone' : !$('#pLang').value ? 'lang' : null);

// One short spoken answer: Sarvam (with VAD) when available, else the browser recogniser.
// onCancel gets a function that stops listening at once (the answer is then '').
async function listenOnce(ms = 9000, onCancel = () => {}) {
  if (cfg().stt && await ensureMic()) {
    const heard = await new Promise(res => onCancel(mic.listen({ timeoutMs: ms, onEnd: res })));
    return heard ? transcribe(heard.wav, 'en').catch(() => '') : '';
  }
  if (!SR) return '';
  return new Promise(res => {
    const rec = new SR();
    rec.lang = 'en-IN';
    let text = '';
    rec.onresult = e => { text = e.results[0][0].transcript; };
    rec.onend = () => res(text);
    rec.onerror = () => res('');
    onCancel(() => { text = ''; rec.abort(); });
    rec.start();
  });
}

let asking = false, stopAsking = () => {};
async function askForMissing() {
  if (asking || dictating || !draft) return;
  asking = true;
  let stopped = false, cancelListen = () => {};
  stopAsking = () => { stopped = true; cancelListen(); };
  try {
    for (let tries = 0; tries < 4 && !stopped; tries++) {
      const f = missingField();
      if (!f) break;
      $('#askLine').hidden = false;
      $('#askLine').innerHTML = `<span class="ask-dot"></span><b>CareRing:</b> ${esc(ASK[f].q)}`;
      $('#micHint').textContent = `${ASK[f].hint}… listening`;
      await speak(ASK[f].q, 'en');
      if (stopped) break;
      setDictating(true, `${ASK[f].hint}… listening. Tap the mic to stop.`);
      const said = (await listenOnce(9000, c => { cancelListen = c; })).trim();
      setDictating(false);
      if (stopped) break;
      if (!said) continue;
      if (f === 'phone') {
        const d = spokenDigits(said).replace(/\D/g, '').slice(-10);
        if (!/^[6-9]\d{9}$/.test(d)) { await speak("Sorry, I didn't get ten digits.", 'en'); continue; }
        $('#pPhone').value = d;
        appendText(`Phone ${d}.`, false);
        await speak(`Mobile ${d.slice(0, 5).split('').join(' ')}, ${d.slice(5).split('').join(' ')}.`, 'en'); // read back to confirm
      } else if (f === 'lang') {
        const lang = langAsked(said);
        if (!lang) continue;
        $('#pLang').value = lang;
        appendText(`${LANG_NAME[lang]}.`, false);
      } else {
        const name = said.replace(/^(the\s+)?(patient('s)?\s+)?(name\s+is\s+)?/i, '').replace(/[.,]/g, '').trim();
        $('#pName').value = name.replace(/\b\w/g, c => c.toUpperCase());
      }
      updateSend();
    }
  } finally {
    asking = false;
    stopAsking = () => {};
    $('#askLine').hidden = stopped || !missingField() ? true : $('#askLine').hidden;
    setDictating(false, stopped ? 'Mic stopped. Type the rest, or tap the mic to speak again.' : undefined);
  }
}

// Fill the patient card from speech, without overwriting what the doctor typed by hand.
function fillPatient(p) {
  const set = (sel, v) => { if (v !== '' && v != null && !edited.has(sel)) $(sel).value = v; };
  set('#pName', p.name); set('#pAge', p.age); set('#pPhone', p.phone); set('#pLang', p.lang); set('#pGender', p.gender);
  set('#fName', p.family?.name); set('#fPhone', p.family?.phone);
  updateSend();
}
for (const sel of ['#pName', '#pAge', '#pPhone', '#pLang', '#pGender', '#fName', '#fPhone']) $(sel).addEventListener('input', () => { edited.add(sel); updateSend(); });
// Typing the field CareRing is asking about answers it: stop the spoken question once nothing is missing.
for (const sel of ['#pName', '#pPhone', '#pLang']) $(sel).addEventListener('input', () => { if (asking && !missingField()) stopAsking(); });

const TIME_LABEL = { morning: '☀ Morning', afternoon: '◐ Afternoon', night: '☾ Night' };
function renderMeds(animate) {
  $('#meds').innerHTML = draft.medicines.map((m, i) => {
    const u = f => (m.uncertain.includes(f) || (f === 'times' && !m.times.length) ? ' unsure' : '');
    return `<div class="card med${animate ? ' reveal' : ''}" style="--i:${i + 1}" data-i="${i}">
      <div class="pill ${esc(m.shape)}" title="${esc(m.colour || 'colour not set')} ${esc(m.shape || '')} tablet"><span style="${COLOURS[m.colour] ? `background:${m.colour}` : ''}"></span></div>
      <div class="med-body">
      <div class="med-main">
        <input class="name${u('name')}" data-f="name" value="${esc(m.name)}" placeholder="Tablet name" aria-label="Tablet name">
        <input class="strength${u('strength')}" data-f="strength" value="${esc(m.strength)}" aria-label="Strength">
        <select data-f="colour" aria-label="Tablet colour"><option value="">colour</option>${Object.keys(COLOURS).map(c => `<option ${c === m.colour ? 'selected' : ''}>${c}</option>`).join('')}</select>
        <select data-f="shape" aria-label="Tablet shape"><option value="">shape</option>${Object.keys(SHAPES).map(c => `<option ${c === m.shape ? 'selected' : ''}>${c}</option>`).join('')}</select>
      </div>
      <div class="med-when">
        <span class="times${u('times')}">${SLOTS.map(s => `<label><input type="checkbox" data-slot="${s}" ${m.times.includes(s) ? 'checked' : ''}>${TIME_LABEL[s]}</label>`).join('')}</span>
        <select data-f="food" class="${u('food')}" aria-label="Food">${['after', 'before', 'any'].map(f => `<option value="${f}" ${f === m.food ? 'selected' : ''}>${f === 'any' ? 'any time' : `${f} food`}</option>`).join('')}</select>
        <label class="days${u('days')}"><input type="number" min="1" data-f="days" value="${m.days || ''}" aria-label="Days"> days</label>
      </div>
      </div>
      <div class="med-actions">
        ${m.uncertain.length ? `<button type="button" class="tiny" data-ok="${i}">Looks right</button>` : ''}
        <button type="button" class="tiny ghost" data-del="${i}" aria-label="Remove ${esc(m.name)}">Remove</button>
      </div>
    </div>`;
  }).join('') + '<button type="button" id="addMed" class="link">+ Add a tablet</button>';
  updateSend();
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
  renderMeds(false);
});
$('#meds').addEventListener('click', e => {
  const ok = e.target.closest('[data-ok]'), del = e.target.closest('[data-del]');
  if (ok) {
    const m = draft.medicines[ok.dataset.ok];
    m.uncertain = m.uncertain.filter(f => (f === 'times' && !m.times.length) || (f === 'days' && !m.days));
  } else if (del) draft.medicines.splice(del.dataset.del, 1);
  else if (e.target.id === 'addMed') draft.medicines.push({ name: '', strength: '', times: [], food: 'any', days: draft.medicines[0]?.days || 0, colour: '', shape: '', uncertain: ['name', 'times'] });
  else return;
  renderMeds(false);
});

function problems() {
  const out = [];
  if (!$('#pName').value.trim()) out.push('patient name');
  if (!/^[6-9]\d{9}$/.test($('#pPhone').value.trim())) out.push('patient mobile (say "phone" and the number)');
  if (!$('#pLang').value) out.push('call language (say "Tamil" or "Hindi")');
  if (!draft?.medicines.length) out.push('at least one tablet');
  for (const m of draft?.medicines ?? []) {
    const f = [...new Set([...m.uncertain, ...(m.times.length ? [] : ['times']), ...(m.name ? [] : ['name'])])];
    if (f.length) out.push(`${m.name || 'new tablet'}: ${f.join(', ')}`);
  }
  return out;
}
function updateSend() {
  if (!draft) return;
  const pr = problems();
  $('#sendBtn').disabled = pr.length > 0;
  note('#approveNote', pr.length ? `Still needed: ${pr.join('; ')}.` : 'Ready. Saving texts the family contact and schedules the calls.', pr.length ? 'warn' : 'ok');
}

$('#sendBtn').onclick = async () => {
  if (problems().length) return;
  stopAsking();
  $('#sendBtn').disabled = true;
  $('#sendBtn').textContent = 'Sending…';
  const body = {
    patient: { name: $('#pName').value.trim(), age: $('#pAge').value, phone: $('#pPhone').value.trim(), lang: $('#pLang').value, gender: $('#pGender').value,
      family: { name: $('#fName').value.trim(), relation: draft.patient?.family?.relation ?? '', phone: $('#fPhone').value.trim() } },
    plan: { medicines: draft.medicines, warnings: $('#warnings').value.split(',').map(s => s.trim()).filter(Boolean) },
    transcript: draft.transcript,
  };
  try {
    const r = await post('/api/prescriptions', body);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    remember(body.patient.phone);
    showSent(body, j);
  } catch (e) { note('#approveNote', `Not saved: ${e.message}`, 'warn'); }
  $('#sendBtn').textContent = 'Save & send';
  updateSend();
};

function showSent(b, j) {
  const p = b.patient, lang = LANG_NAME[p.lang];
  const smsOk = !['failed', 'not sent'].includes(j.sms.status);
  const items = [
    [true, 'Prescription saved', `${p.name}${p.age ? `, ${p.age}` : ''} · ${b.plan.medicines.length} tablet(s) · from your voice, no typing`],
    [smsOk, smsOk ? `Tablet list texted to the family contact (+91 ${j.sms.to})` : 'Family text not sent', smsOk ? 'They know the plan and hear from us if anything goes wrong' : (j.sms.to ? j.sms.error : 'No family mobile given: say the family contact and their number, or type it in')],
    [true, `Explain call to +91 ${p.phone} at ${clock(j.explainAt)}`, `In ${lang}, tablet by tablet, then "tell me how you'll take them"`],
    [true, `Daily dose calls at ${j.doses.map(d => SLOT_TIME[d.slot]).join(', ')}`, 'Reply by voice or keypad · the family hears about any missed tablet; you hear after 2 in a row'],
  ];
  $('#sentTitle').textContent = `Sent for ${p.name}`;
  $('#sentList').innerHTML = items.map(([ok, t, s], i) => `<li style="--i:${i}"><span class="tick${ok ? '' : ' warn'}" aria-hidden="true"></span><div><b>${esc(t)}</b><small>${esc(s)}</small></div></li>`).join('');
  $('#review').hidden = true;
  $('#sendBar').hidden = true;
  $('#sent').hidden = false;
  $('#sent').scrollIntoView({ behavior: 'smooth', block: 'center' });
  refresh();
}
$('#newBtn').onclick = () => {
  stopAsking();
  $('#dictation').value = ''; draft = null; edited.clear();
  for (const sel of ['#pName', '#pAge', '#pPhone', '#fName', '#fPhone', '#warnings']) $(sel).value = '';
  $('#pLang').value = ''; $('#sent').hidden = true; $('#review').hidden = true; $('#askLine').hidden = true; note('#parseNote', '');
  window.scrollTo({ top: 0, behavior: 'smooth' });
};
$('#toFollowups').onclick = () => show('followups');

// ---------- 2. follow-ups ----------

function stats(pid) {
  const d = S.doses.filter(x => x.pid === pid);
  const taken = d.filter(x => x.status === 'taken').length;
  let streak = 0;
  for (let i = d.length - 1; i >= 0 && d[i].status === 'missed'; i--) streak++;
  return { doses: d, taken, adherence: d.length ? Math.round((100 * taken) / d.length) : null, streak };
}
const DOSE_ICON = { taken: '✓', missed: '✕', unclear: '?', partial: '½', double: '2×' }; // partial: some tablets taken; double: took one twice
const callName = j => (j.type === 'explain' ? 'Explain call' : j.type === 'answer' ? (j.answer?.report ? 'Report call' : "Doctor's answer call") : `${SLOT_TIME[j.slot] ?? ''} dose call`) + (j.retry ? ' (call-back)' : '');
// Days of tablets left in a course, counted from Save & send.
const daysLeft = (p, m) => (m.days ? m.days - Math.floor((Date.now() - (p.savedAt ?? Date.now())) / 86_400_000) : null);
const leftNote = n => (n == null ? '' : n <= 0 ? ' · course over' : n <= 7 ? ` · <b class="refill">refill: ${n} day${n > 1 ? 's' : ''} left</b>` : ` · ${n} days left`);

function renderFollowups() {
  const all = S.doses, taken = all.filter(d => d.status === 'taken').length, open = S.tickets.filter(t => t.status === 'open').length;
  const kpi = (label, value, sub, alerting = false) => `<div class="kpi${alerting ? ' alerting' : ''}"><span class="kpi-label">${label}</span><span class="kpi-value">${value}</span><span class="kpi-sub">${sub}</span></div>`;
  $('#kpis').innerHTML = kpi('Doses confirmed', all.length ? `${Math.round((100 * taken) / all.length)}%` : '–', `${taken} of ${all.length} by voice or keypad`)
    + kpi('Patients', S.patients.length, `${S.patients.filter(p => p.teach === 'passed').length} understood their tablets`)
    + kpi('Red alerts', S.alerts.length, S.alerts.length ? 'family and doctor told' : 'none', S.alerts.length > 0)
    + kpi('Doubts for doctor', open, 'outside the prescription', open > 0);

  const live = S.live?.[0];
  if (live) {
    const p = patient(live.pid);
    $('#live').hidden = false;
    $('#live').innerHTML = `<div class="live-head"><span class="live-dot"></span>Live call on ${esc(p?.name ?? '')}'s phone · ${esc(live.status)}</div>`
      + live.lines.slice(-6).map(l => `<div class="bubble ${esc(l.who)}">${esc(l.text)}${l.en ? `<small>${esc(l.en)}</small>` : ''}</div>`).join('');
  } else if (!$('#live').dataset.note) $('#live').hidden = true;

  const nameOf = pid => esc(patient(pid)?.name ?? '?');
  // The doctor's summary: who needs a look today, worst first. Patient cards follow the same order.
  const sum = S.summary ?? { patients: [] }, rank = new Map(sum.patients.map((r, i) => [r.pid, i]));
  $('#today').innerHTML = sum.patients.slice(0, 6).map(r => `<li><a href="#pc-${esc(r.pid)}"><b>${esc(r.name)}</b></a> <span class="why">${r.reasons.map(x => x.startsWith('red alert') ? `<b>${esc(x)}</b>` : esc(x)).join(' · ')}</span></li>`).join('')
    + (sum.patients.length > 6 ? `<li class="empty">+${sum.patients.length - 6} more below</li>` : '')
    || `<li class="empty">${S.patients.length ? 'All patients on track: no alerts, missed doses or open doubts.' : 'Nothing yet. Patients appear here once their calls start.'}</li>`;
  if (document.activeElement !== $('#doctorPhone') && !$('#doctorPhone').value && S.settings?.doctorPhone) $('#doctorPhone').value = S.settings.doctorPhone;
  const hasIntro = Boolean(S.settings?.introAt);
  $('#introPlay').hidden = $('#introDel').hidden = !hasIntro || Boolean(recording);
  if (!recording) $('#introRec').textContent = hasIntro ? 'Record again' : 'Record';
  const ordered = [...S.patients].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
  $('#patients').innerHTML = ordered.map(p => {
    const s = stats(p.id);
    const due = S.jobs.filter(j => j.pid === p.id && j.status === 'due');
    const next = S.jobs.find(j => j.pid === p.id && j.status === 'pending');
    const slots = activeSlots(p); // finished courses get no dose call
    const calls = S.calls.filter(c => c.pid === p.id).slice(0, 5);
    const verb = cfg().phone ? 'Call now' : 'Simulate';
    return `<article class="pcard" id="pc-${esc(p.id)}">
      <div class="pcard-head"><b>${esc(p.name)}</b>${slots.length ? '' : '<span class="tag passed">course finished</span>'}<span class="sub">${LANG_NAME[p.lang]}${p.age ? ` · ${p.age}` : ''} · +91 ${esc(p.phone)}</span><span class="tag ${esc(p.teach.replace(' ', '_'))}">${p.teach === 'passed' ? 'understood' : esc(p.teach)}</span></div>
      <div class="pcard-meds">${p.plan.medicines.map(m => `<span class="medchip"><i style="background:${COLOURS[m.colour] ? m.colour : '#fff'}"></i>${esc(m.name)} · ${m.times.map(t => SLOT_TIME[t]).join(', ')}${leftNote(daysLeft(p, m))}</span>`).join('')}</div>
      <div class="pcard-stats"><span>Doses <span class="strip">${s.doses.slice(-10).map(d => `<span class="dose ${d.status}" title="${esc(SLOT_TIME[d.slot] ?? '')} dose: ${d.status}, ${clock(d.at)}">${DOSE_ICON[d.status]}</span>`).join('') || '–'}</span></span>
        <span>Adherence <b>${s.adherence == null ? '–' : `${s.adherence}%`}</b></span><span>Missed in a row <b>${s.streak}</b></span>
        ${next ? `<span>Next: <b>${callName(next)}</b> ${when(next.at)}</span>` : ''}</div>
      <div class="pcard-actions">
        ${due.map(j => `<button class="primary tiny" data-play="${j.id}">Due now: ${callName(j)} · play it</button>`).join('')}
        <button class="ghost tiny" data-call="explain" data-pid="${esc(p.id)}">${verb}: explain</button>
        ${slots.map(x => `<button class="ghost tiny" data-call="dose" data-slot="${x}" data-pid="${esc(p.id)}">${verb}: ${SLOT_TIME[x]} dose</button>`).join('')}
        <button class="ghost tiny" data-doubt="${esc(p.id)}">Patient gives a missed call (doubt)</button>
        <a class="ghost tiny btnlink" href="card.html?pid=${encodeURIComponent(p.id)}" target="_blank" rel="noopener">Print pill chart</a>
        ${cfg().phone ? `<button class="link small" data-sim="${esc(p.id)}">or play a call in the browser</button>` : ''}
      </div>
      ${calls.length ? `<details class="calllog"><summary>Calls (${calls.length})</summary>${calls.map(c => `<div class="callrow"><b>${clock(c.at)} · ${esc(c.title)}</b> <span class="tag ${c.channel}">${c.channel === 'phone' ? 'real phone' : 'browser'}</span> · ${esc(c.outcome)}
        ${c.lines.map(l => `<div class="logline ${esc(l.who)}">${esc(l.text)}${l.intent ? ` <span class="tag ${esc(l.intent.replace(' ', '_'))}">${esc(l.intent)}</span>` : ''}</div>`).join('')}</div>`).join('')}</details>` : ''}
    </article>`;
  }).join('') || '<div class="pcard"><b>No patients yet.</b> <span class="sub">Speak a prescription in Prescribe and press Save &amp; send.</span></div>';

  $('#alerts').innerHTML = S.alerts.map(a => `<li class="alert"><b>${nameOf(a.pid)}</b>: ${esc(FLAG_EN[a.flag])} <small>${clock(a.at)} · said "${esc(a.text)}"</small></li>`).join('') || '<li class="empty">No red flags</li>';
  const TICKET_TAG = { answered: 'answered', told: 'patient told' };
  $('#tickets').innerHTML = S.tickets.map((t, i) => `<li><b>${nameOf(t.pid)}</b>: "${esc(t.question)}" <small>${clock(t.at)}</small>
    ${t.status === 'open' ? `<span class="row-actions"><button class="tiny primary" data-reply="${i}">Answer by voice</button><button class="tiny" data-answer="${i}">Mark answered</button></span>` : `<span class="tag passed">${TICKET_TAG[t.status] ?? esc(t.status)}</span>`}
    ${t.answer ? `<small class="answer">Doctor: "${esc(t.answer.doctorText)}"${t.answer.lang !== 'en' ? ` · patient hears: ${esc(t.answer.text)}` : ''}</small>` : ''}</li>`).join('') || '<li class="empty">No doubts waiting</li>';
  $('#jobs').innerHTML = S.jobs.filter(j => ['pending', 'due', 'calling', 'failed'].includes(j.status)).slice(0, 8).map(j => `<li><b>${when(j.at)}</b> · ${callName(j)} · ${nameOf(j.pid)} <span class="tag ${j.status}">${esc(j.status)}</span>${j.error ? `<small> ${esc(j.error)}</small>` : ''}</li>`).join('') || '<li class="empty">Nothing scheduled</li>';
  const smsOk = st => !['failed', 'not sent', 'undelivered'].includes(st);
  const WHO = { family: 'family', doctor: 'doctor', report: 'patient' };
  $('#messages').innerHTML = S.messages.slice(0, 8).map(m => `<li><span class="tag ${m.status === 'listed' ? 'asha' : smsOk(m.status) ? 'sent' : 'failed'}">${m.status === 'listed' ? 'on your board' : `SMS ${esc(m.status)}`}</span> ${esc(WHO[m.kind] ?? m.kind)} ${esc(m.to)}: ${esc(m.text.split('\n')[0])} <small>${clock(m.at)}${m.error ? ` · ${esc(m.error)}` : ''}</small></li>`).join('') || '<li class="empty">Nothing sent yet</li>';
}

$('#view-followups').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.answer) { const t = S.tickets[Number(b.dataset.answer)]; await post('/api/tickets/answer', t?.id ? { id: t.id } : { index: Number(b.dataset.answer) }); return refresh(); }
  if (b.dataset.reply) return openAnswer(S.tickets[Number(b.dataset.reply)], Number(b.dataset.reply));
  if (b.dataset.play) { const j = S.jobs.find(x => x.id === b.dataset.play); if (j) enqueue(() => runSimCall(patient(j.pid), j.type, j.slot, j.retry, j.id, j.answer)); return; }
  if (b.dataset.doubt) return enqueue(() => runSimCall(patient(b.dataset.doubt), 'doubt'));
  if (b.dataset.sim) return enqueue(() => runSimCall(patient(b.dataset.sim), 'explain', null));
  if (b.dataset.call) {
    const p = patient(b.dataset.pid), slot = b.dataset.slot ?? null;
    if (!cfg().phone) return enqueue(() => runSimCall(p, b.dataset.call, slot));
    b.disabled = true; b.textContent = 'Calling…';
    const r = await post('/api/calls/now', { pid: p.id, type: b.dataset.call, slot });
    if (!r.ok) { const msg = (await r.json()).error; $('#live').hidden = false; $('#live').dataset.note = '1'; $('#live').innerHTML = `<div class="live-head">${esc(msg)}</div>`; setTimeout(() => { delete $('#live').dataset.note; }, 8000); }
    refresh();
  }
});
// Patients saved from this browser. On the shared hosted demo, Reset clears only these.
const MINE = 'carering.mine';
const mine = () => { try { return JSON.parse(localStorage.getItem(MINE)) ?? []; } catch { return []; } };
const remember = pid => { try { localStorage.setItem(MINE, JSON.stringify([...new Set([...mine(), pid])].slice(-50))); } catch { /* private window: Reset still works locally */ } };
$('#resetBtn').onclick = async () => {
  await post('/api/reset', { pids: mine() });
  try { localStorage.removeItem(MINE); } catch { /* nothing kept */ }
  refresh();
};

// The doctor's mobile for the morning summary, and "text it now".
$('#doctorPhone').addEventListener('change', async e => {
  const r = await post('/api/settings', { doctorPhone: e.target.value.trim() });
  note('#todayNote', r.ok ? (e.target.value.trim() ? 'Saved. The summary comes every morning at 7:30.' : 'Morning summary turned off.') : (await r.json()).error, r.ok ? 'ok' : 'warn');
});
$('#summarySend').onclick = async () => {
  const r = await post('/api/summary/send', {});
  const j = await r.json().catch(() => ({}));
  const ok = r.ok && !['failed', 'not sent'].includes(j.status);
  note('#todayNote', !r.ok ? j.error : ok ? `Texted to +91 ${j.to}.` : `Not sent (${j.error}). It is in Messages sent below.`, ok ? 'ok' : 'warn');
  refresh();
};

// The doctor records a short intro in their own voice; it opens every explain call.
$('#introRec').onclick = async () => {
  if (recording) { // stop and upload
    clearTimeout(recording.timer);
    const wav = recording.stop();
    recording = null;
    $('#introRec').classList.remove('recording');
    note('#introNote', 'Saving…');
    const r = await fetch('/api/intro', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav });
    note('#introNote', r.ok ? 'Saved. Patients hear it at the start of their first call.' : (await r.json()).error, r.ok ? 'ok' : 'warn');
    return refresh();
  }
  try { await mic.start(); } catch (e) { return note('#introNote', `Microphone unavailable: ${e.message}`, 'warn'); }
  recording = { stop: mic.record(), timer: setTimeout(() => recording && $('#introRec').click(), 15_000) };
  $('#introRec').textContent = 'Stop and save';
  $('#introRec').classList.add('recording');
  $('#introPlay').hidden = $('#introDel').hidden = true;
  note('#introNote', 'Recording… speak now (stops by itself after 15 seconds).');
};
$('#introPlay').onclick = () => new Audio(`/intro.wav?v=${S.settings?.introAt}`).play();
$('#introDel').onclick = async () => { await fetch('/api/intro', { method: 'DELETE' }); note('#introNote', 'Removed.'); refresh(); };

// The doctor answers a doubt by voice (Wispr Flow types into the box, or the mic button).
// CareRing puts it into the patient's language, the doctor checks exactly what the patient will hear,
// and only then is it phoned back.
let answering = null;
function ansStep(said = null) { // said: the checked translation waiting for approval
  answering.said = said;
  $('#ansPreview').hidden = !said;
  $('#ansPreview').innerHTML = !said ? ''
    : said.lang === 'en' ? (said.source === 'none' ? '<b>The patient speaks English:</b> they hear your words as written.' : '<b>No translation available.</b> The patient will hear your words in English.')
      : `<b>${esc(LANG_NAME[said.lang])}, what the patient hears:</b> ${esc(said.text)}<br><b>Back in English:</b> ${esc(said.en)}`;
  $('#ansSend').textContent = said ? 'Approve & call patient back' : 'Translate & check';
  $('#ansSend').disabled = false;
}
function openAnswer(t, index) {
  if (!t) return;
  answering = { t, index };
  $('#ansQ').textContent = `${patient(t.pid)?.name ?? 'Patient'} asked: "${t.question}"`;
  $('#ansText').value = '';
  note('#ansNote', '');
  ansStep();
  $('#answerDlg').showModal();
  $('#ansText').focus();
}
$('#ansText').addEventListener('input', () => { if (answering?.said) ansStep(); }); // changed words need a new check
$('#ansCancel').onclick = () => $('#answerDlg').close();
let ansRec = null; // the answer mic while it listens: a second tap stops it
$('#ansMic').onclick = () => {
  if (ansRec) return ansRec.stop();
  if (!SR) return note('#ansNote', 'This browser has no speech recognition. Dictate with Wispr Flow into the box.', 'warn');
  const r = ansRec = new SR();
  r.lang = 'en-IN'; r.interimResults = false;
  r.onresult = e => { $('#ansText').value = `${$('#ansText').value} ${e.results[0][0].transcript}`.trim(); ansStep(); };
  r.onend = () => { ansRec = null; $('#ansMic').textContent = 'Speak'; note('#ansNote', ''); };
  $('#ansMic').textContent = 'Stop';
  note('#ansNote', 'Listening… tap Stop when you are done.');
  r.start();
};
$('#answerDlg').addEventListener('close', () => ansRec?.abort());
$('#answerForm').onsubmit = async e => {
  e.preventDefault();
  const text = $('#ansText').value.trim();
  if (!text || !answering) return note('#ansNote', 'Say or type the answer first.', 'warn');
  $('#ansSend').disabled = true;
  const { t, index, said } = answering;
  note('#ansNote', said ? 'Saving and calling the patient back…' : 'Putting it into the patient’s language…');
  const r = await post('/api/tickets/answer', { ...(t.id ? { id: t.id } : { index }), answer: text, ...(said ? { approved: true, said } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { $('#ansSend').disabled = false; return note('#ansNote', j.error ?? 'Could not save the answer.', 'warn'); }
  note('#ansNote', '');
  if (!said) return ansStep(j.said); // step 1 done: show the doctor the translation to approve
  $('#answerDlg').close();
  refresh();
};

// ---------- 3. the patient's phone, simulated in the browser ----------

let queue = Promise.resolve(), inCall = false, callTimer;
const enqueue = fn => (queue = queue.then(fn).catch(e => { console.error(e); inCall = false; simUI('idle'); }));

function simUI(mode, label) {
  $('#simScreen').className = `sim-screen ${mode}`;
  $('#simState').textContent = label ?? { idle: 'Call ended', ringing: 'Incoming call…', talking: 'On call', waiting: 'Missed call sent, waiting for the call-back' }[mode];
  $('#answerBtn').disabled = $('#declineBtn').disabled = mode !== 'ringing';
  $('#simClose').disabled = inCall;
  clearInterval(callTimer);
  $('#simTimer').textContent = '';
  if (mode === 'talking') {
    const t0 = Date.now();
    callTimer = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); $('#simTimer').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }, 500);
  }
}
$('#simClose').onclick = () => { if (!inCall) $('#sim').close(); };
$('#sim').addEventListener('cancel', e => { if (inCall) e.preventDefault(); });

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

function ring(p, call) {
  return new Promise(resolve => {
    simUI('ringing');
    addLine(call, 'system', `Ringing ${p.name}'s keypad phone, +91 ${p.phone}`);
    const tone = ringTone();
    const done = answered => {
      clearTimeout(t); tone.stop();
      $('#answerBtn').onclick = $('#declineBtn').onclick = null;
      simUI(answered ? 'talking' : 'idle', answered ? undefined : 'Not answered');
      addLine(call, 'system', answered ? 'Answered' : 'Not answered');
      resolve(answered);
    };
    const t = setTimeout(() => done(false), 25000);
    $('#answerBtn').onclick = () => done(true);
    $('#declineBtn').onclick = () => done(false);
  });
}
async function ringWithRetry(p, call) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (await ring(p, call)) return true;
    if (attempt === 1) { addLine(call, 'system', 'No answer. Trying again shortly (10 minutes in real life)'); await wait(3000); }
  }
  return false;
}

function openSim(p, title) {
  inCall = true;
  $('#simTitle').textContent = `${p.name}'s keypad phone`;
  $('#simSub').textContent = `${title} · simulated in the browser${cfg().phone ? '' : ' (phone key not set)'}`;
  $('#simCaller').textContent = `${p.doctor} Clinic`;
  $('#transcript').innerHTML = '';
  setChips([]);
  if (!$('#sim').open) $('#sim').showModal();
  simUI('idle', 'Connecting…');
  return { pid: p.id, title, lines: [] };
}

function addLine(call, who, text, extra = {}) {
  call.lines.push({ who, text, ...extra });
  const div = document.createElement('div');
  div.className = `bubble ${who}`;
  const tag = extra.intent ? `<span class="tag ${esc(extra.intent.replace(' ', '_'))}">${esc(extra.intent.replace('_', ' '))}${extra.conf != null ? ` · ${Math.round(extra.conf * 100)}%` : ''}${extra.via ? ` · ${esc(extra.via)}` : ''}</span>` : '';
  div.innerHTML = `${esc(text)}${extra.en ? `<small>${esc(extra.en)}</small>` : ''}${tag}`;
  $('#transcript').append(div);
  div.scrollIntoView({ block: 'nearest' });
}

async function agentSays(call, p, text, en, bargeIn = false, lang = p.lang) {
  addLine(call, 'agent', text, { en });
  return speak(text, lang, bargeIn);
}
// Says the lines in order; stops early if the patient interrupts (barge-in).
// Returns null, or when cut off, the lines the patient has not fully heard (the cut one first).
async function sayAll(call, p, items, bargeIn = false) {
  for (let i = 0; i < items.length; i++) {
    const l = items[i];
    if (l.system) { addLine(call, 'system', l.system); continue; }
    if (l.audio === 'intro') { // the doctor's own recorded voice
      addLine(call, 'agent', `🎙 ${l.en}`);
      $('#simScreen').classList.add('speaking');
      const r = await playAudio(`/intro.wav?v=${S.settings?.introAt}`, bargeIn).catch(() => 'done').finally(() => $('#simScreen').classList.remove('speaking'));
      if (r === 'interrupted') { addLine(call, 'system', 'Patient interrupted: agent fades out and listens'); return items.slice(i + 1).filter(x => !x.system); }
      await wait(300);
      continue;
    }
    if (await agentSays(call, p, l.text, l.en, bargeIn, l.lang ?? p.lang) === 'interrupted') { addLine(call, 'system', 'Patient interrupted: agent fades out and listens'); return items.slice(i).filter(x => !x.system); }
    await wait(150); // natural pause between sentences
  }
  return null;
}
async function hear(call, p, listen = {}) {
  // At least 15 s in the simulator: someone reading and tapping a reply chip is slower than someone talking.
  const r = await listenReply(listen.sttLang ?? p.lang, { keysOnly: listen.mode === 'keys', timeout: Math.max(listen.timeout ?? 10, 15) * 1000, terms: sttTerms(p) });
  if (r.type === 'speech') addLine(call, 'patient', r.text, { conf: r.conf, intent: listen.label ?? (infoRequest(r.text) ? 'tablet help' : classify(r.text).intent), via: r.via });
  else if (r.type === 'key') addLine(call, 'patient', `Pressed ${r.key}`, { intent: 'keypad' });
  else addLine(call, 'system', 'Silence');
  return r;
}

// Report a finished simulated call; the server applies the outcome exactly as for a real call.
async function report(call, s, out, jobId = null) {
  inCall = false;
  setChips([]);
  simUI('idle', `Call ended: ${out.end}`);
  addLine(call, 'system', `Call ended: ${out.end}`);
  await post('/api/calls/report', { pid: call.pid, type: s.type, slot: s.slot, retry: s.retry, title: call.title, lines: call.lines, outcome: out.end, effects: out.effects, jobId });
  refresh();
}

// Every call type runs the shared engine in flows.js: clear replies by rules, everything else through the LLM.
async function runSimCall(p, type, slot = null, retry = false, jobId = null, answer = null) {
  const s = startCall({ type, p: { ...p, doctor: S.settings?.doctorName || p.doctor, clinic: S.settings?.clinicName || '' }, slot, retry, answer, intro: S.settings?.introAt ?? null }); // the names in Settings now
  prewarm(allLines(s));
  const call = openSim(p, callName({ type, slot, retry }));
  if (type === 'doubt') { simUI('waiting'); addLine(call, 'system', `Missed call from +91 ${p.phone}. Free call-back in a few seconds`); await wait(3000); }
  // every turn can add effects (a doubt early in the call, then a dose answer), so keep them all, as phone.js does
  let out; const effects = [];
  if (!(await ringWithRetry(p, call))) { out = { say: [], ...noAnswer(s) }; effects.push(...out.effects); }
  else {
    await ensureMic();
    const talk = converser(s, call);
    out = await drive(s, { type: 'start' }, talk);
    for (;;) {
      effects.push(...out.effects);
      let cut = await sayAll(call, s.p, out.say, !out.end);
      if (out.end) break;
      setChips(out.listen.chips && CHIPS[out.listen.chips] ? CHIPS[out.listen.chips](s.p, s) : []);
      let reply = await hear(call, s.p, out.listen);
      // Only "haan" / "ம்ம்" over an explanation (not over the final question): carry on from the cut line.
      while (cut?.length > 1 && reply.type === 'speech' && isBackchannel(reply.text)) {
        addLine(call, 'system', 'Only listening ("haan"): agent carries on');
        cut = await sayAll(call, s.p, cut, true);
        reply = await hear(call, s.p, out.listen);
      }
      out = await drive(s, reply, talk);
    }
  }
  return report(call, s, { ...out, effects }, jobId);
}

// The LLM turn: /api/converse, or the offline plan rules when no AI key is set.
function converser(s, call) {
  return async req => {
    addLine(call, 'system', 'Understanding the reply…');
    try {
      const r = await post('/api/converse', { patient: { name: s.p.name, lang: s.p.lang, gender: s.p.gender, doctor: s.p.doctor }, plan: s.p.plan, ...req });
      if (!r.ok) throw new Error(r.status);
      const j = await r.json();
      call.lines.at(-1).text = `Understood as: ${j.intent.replace('_', ' ')} (${j.source})`;
      $('#transcript').lastElementChild.textContent = call.lines.at(-1).text;
      return j;
    } catch {
      if (s.phase !== 'qa') return { intent: 'unclear' };
      const d = classifyDoubt(req.utterance, s.p.plan.medicines);
      if (d.kind === 'refill') return { intent: 'answered', ...asReply(line(s.p.lang, 'refill', { p: s.p, doctor: s.p.doctor, med: d.med })) };
      if (d.kind === 'timing') return { intent: 'answered', ...asReply(line(s.p.lang, 'med', { p: s.p, med: d.med })) };
      return { intent: 'ask_doctor', doctor_question: req.utterance, ...asReply(line(s.p.lang, 'offPlan', { p: s.p, doctor: s.p.doctor })) };
    }
  };
}
const asReply = l => ({ reply: l.text, reply_english: l.en });

// ---------- reply chips: stand-ins for what the patient says, for demos without a microphone ----------

let chipList = [];
function setChips(list) {
  chipList = list;
  $('#chips').innerHTML = list.map((c, i) => `<button type="button" data-chip="${i}" class="chip ${c.kind ?? ''}">${esc(c.label)}</button>`).join('');
}
const chip = (text, gloss, extra = {}) => ({ text, label: `${text} · ${gloss}`, ...extra });
const tablet = (m, lang) => (COLOURS[m.colour] ? (lang === 'hi' ? `${COLOURS[m.colour].hi} गोली` : lang === 'en' ? `${COLOURS[m.colour].en} tablet` : `${COLOURS[m.colour].ta} மாத்திரை`) : m.name);
const noise = p => ({ text: p.lang === 'hi' ? 'हम्म… ले…' : p.lang === 'en' ? 'hmm… ta…' : 'ம்ம்… சா…', label: 'TV noise · unclear', conf: 0.3, kind: 'noise' });
const timesTa = { morning: 'காலையில', afternoon: 'மதியம்', night: 'ராத்திரி' }, timesHi = { morning: 'सुबह', afternoon: 'दोपहर', night: 'रात' };
const otherTimes = t => SLOTS.filter(x => !t.includes(x)).slice(0, 1);
const CHIPS = {
  lang: () => [chip('English, please', 'English'), chip('தமிழ்ல பேசுங்க', 'Tamil'), chip('हिंदी में बोलिए', 'Hindi')],
  teachMed: (p, s) => {
    const m = s.meds[s.i], hi = p.lang === 'hi';
    if (p.lang === 'en') return [chip(m.times.join(' and '), 'right answer'), chip(otherTimes(m.times).join(' and '), 'wrong answer'), chip("I didn't get the name", "didn't get the name"),
      chip('Tamil la pesunga', 'switch to Tamil'), chip("I've taken everything, can I hang up?", 'wants to hang up'), chip('Will it rain today?', 'off topic')];
    const say = t => t.map(x => (hi ? timesHi : timesTa)[x]).join(hi ? ' और ' : ' ');
    return [chip(say(m.times), 'right answer'), chip(say(otherTimes(m.times)), 'wrong answer'),
      hi ? chip('दो बार, खाने के बाद', 'free answer') : chip('ரெண்டு வேளை, சாப்பாட்டுக்கு அப்புறம்', 'free answer'),
      hi ? chip('इसका नाम समझ नहीं आया', "didn't get the name") : chip('பேர் புரியல', "didn't get the name"),
      hi ? chip('सब ले लिया, फ़ोन रख दूँ?', 'wants to hang up') : chip('நான் எல்லாத்தையும் சாப்பிட்டுட்டேன், ஃபோன் வைக்கிறீங்களா?', 'wants to hang up'),
      hi ? chip('आज बारिश होगी क्या?', 'off topic') : chip('இன்னிக்கு மழை வருமா?', 'off topic')];
  },
  qa: p => (p.lang === 'en' ? [chip('No, no doubts', 'no doubts'), chip('My sugar is high, can I double Glycomet?', 'doctor question'), chip('Is the yellow tablet before food?', 'tablet question'), chip('Will it rain today?', 'off topic')]
    : p.lang === 'hi'
    ? [chip('नहीं, कोई सवाल नहीं', 'no doubts'), chip('शुगर ज़्यादा है, दवाई बढ़ा दूँ?', 'doctor question'), chip('गुलाबी गोली खाने से पहले लूँ?', 'tablet question'), chip('आज बारिश होगी क्या?', 'off topic')]
    : [chip('இல்ல', 'no doubts'), chip('சுகர் அதிகமா இருக்கு, Glycomet டோஸ் கூட்டலாமா?', 'doctor question'), chip('மஞ்சள் மாத்திரை சாப்பாட்டுக்கு முன்னாடியா?', 'tablet question'), chip('இன்னிக்கு மழை வருமா?', 'off topic')]),
  yesno: p => (p.lang === 'en' ? [chip('Yes', 'yes'), chip('No', 'no')] : p.lang === 'hi' ? [chip('हाँ', 'yes'), chip('नहीं', 'no')] : [chip('ஆமா', 'yes'), chip('இல்ல', 'no')]),
  dose: p => (p.lang === 'en'
    ? [chip('Yes, I took it', 'took it'), chip('took it', 'took it, noisy line', { conf: 0.45, kind: 'noise' }), chip('Not yet', 'not yet'),
      chip('She is not at home', 'someone else answers'), chip('I am feeling giddy', 'feeling giddy', { kind: 'red' }), chip("I didn't get the name, can you spell it?", 'spell the name'), noise(p)]
    : p.lang === 'hi'
    ? [chip('हाँ जी, ले ली', 'took it'), chip('ले ली', 'took it, noisy line', { conf: 0.45, kind: 'noise' }), chip('अभी नहीं', 'not yet'),
      chip('वो घर पर नहीं हैं', 'someone else answers'), chip('चक्कर आ रहे हैं', 'feeling giddy', { kind: 'red' }), chip('नाम समझ नहीं आया, स्पेलिंग बताइए', 'spell the name'), noise(p)]
    : [chip('எடுத்துட்டேன்', 'took it'), chip('எடுத்துட்டேன்', 'took it, noisy line', { conf: 0.45, kind: 'noise' }), chip('இன்னும் இல்ல', 'not yet'),
      chip(p.gender === 'M' ? 'ஐயா இல்ல, வெளிய போயிருக்காங்க' : 'அம்மா இல்ல, வெளிய போயிருக்காங்க', 'someone else answers'),
      chip('தலை சுத்துது', 'feeling giddy', { kind: 'red' }), chip('பேர் புரியல, ஸ்பெல்லிங் சொல்லுங்க', 'spell the name'), noise(p)]),
  doubt: p => {
    const [m0] = p.plan.medicines;
    const m1 = p.plan.medicines[1] ?? m0, m2 = p.plan.medicines[2] ?? m0;
    if (p.lang === 'en') return [chip(`The ${tablet(m1, 'en')} ran out, should I buy more?`, 'ran out, buy again?'), chip(`When do I take the ${tablet(m2, 'en')}?`, 'when do I take it?'),
      chip(`Can I stop ${m0.name}?`, 'can I stop it?'), chip('What do the tablets look like?', 'what do they look like?'), chip('I have chest pain', 'chest pain', { kind: 'red' })];
    return p.lang === 'hi'
      ? [chip(`${tablet(m1, 'hi')} ख़त्म हो गई, दोबारा लेनी है?`, 'ran out, buy again?'), chip(`${tablet(m2, 'hi')} कब लेनी है?`, 'when do I take it?'),
        chip(`${m0.name} बंद कर दूँ?`, 'can I stop it?'), chip('कौन सी गोली कैसी दिखती है?', 'what do they look like?'), chip('सीने में दर्द है', 'chest pain', { kind: 'red' })]
      : [chip(`${tablet(m1, 'ta')} தீர்ந்துடுச்சு, திரும்ப வாங்கணுமா?`, 'ran out, buy again?'), chip(`${tablet(m2, 'ta')} எப்போ சாப்பிடணும்?`, 'when do I take it?'),
        chip(`${m0.name} நிறுத்தலாமா?`, 'can I stop it?'), chip(`${m1.name} ஸ்பெல்லிங் சொல்லுங்க`, 'spell it'), chip('எந்த மாத்திரை எப்படி இருக்கும்?', 'what do they look like?'), chip('நெஞ்சு வலிக்குது', 'chest pain', { kind: 'red' })];
  },
};
$('#chips').onclick = e => {
  const b = e.target.closest('[data-chip]');
  if (!b) return;
  const c = chipList[b.dataset.chip];
  pendingReply?.({ type: 'speech', text: c.text, conf: c.conf ?? null, via: 'chip' });
};
$('#keypad').onclick = e => { const b = e.target.closest('[data-key]'); if (b) pendingReply?.({ type: 'key', key: b.dataset.key }); };
$('#typedForm').onsubmit = e => {
  e.preventDefault();
  const t = $('#typed').value.trim();
  if (!t || !pendingReply) return;
  $('#typed').value = '';
  pendingReply({ type: 'speech', text: t, conf: null, via: 'typed' });
};

// ---------- reports ----------

const renderReports = initReports({ $, esc, note, post, when, cfg, state: () => S, mic, ensureMic, transcribe, SR });

// ---------- settings: the doctor, the voice and how calls run. Saved on change, no Save button. ----------

const VOICE_NAME = { cartesia: 'Cartesia', sarvam: 'Sarvam', elevenlabs: 'ElevenLabs' };
const COMPARE_LINE = 'சார், morning tablet time ஆச்சு. White Glycomet போட்டீங்களா?';
async function saveSetting(body) {
  const r = await post('/api/settings', body);
  const j = await r.json();
  note('#sNote', r.ok ? 'Saved.' : j.error, r.ok ? 'ok' : 'warn');
  if (r.ok) { S.settings = j; refresh(); }
}
function renderSettings() {
  const c = cfg(), st = S.settings ?? {};
  for (const [sel, v] of [['#sDoctor', st.doctorName ?? ''], ['#sClinic', st.clinicName ?? ''], ['#sDoctorPhone', st.doctorPhone ?? '']]) if (document.activeElement !== $(sel)) $(sel).value = v;
  for (const b of $('#sVoice').children) {
    const on = Boolean(c.voices?.[b.dataset.voice]);
    b.disabled = !on;
    b.setAttribute('aria-checked', String(c.voiceFirst === b.dataset.voice));
    b.querySelector('.status').textContent = on ? (c.voiceFirst === b.dataset.voice ? 'In use' : 'Ready as backup') : 'Key not set';
    b.querySelector('.status').classList.toggle('off', !on);
  }
  for (const b of $('#sCallMode').children) b.setAttribute('aria-checked', String((st.callMode ?? 'live') === b.dataset.mode));
  const n = c.noise ?? {};
  for (const [sel, v] of [['#sNoiseStrength', n.strength], ['#sNoiseGateDb', n.gateDb]]) if (document.activeElement !== $(sel) && v != null) $(sel).value = v;
  $('#sNoiseStrengthV').textContent = n.strength == null ? '' : `${Math.round(n.strength * 100)}%`;
  $('#sNoiseGateDbV').textContent = n.gateDb ?? '';
  $('#sNoiseGate').checked = n.gate !== false;
  for (const sel of ['#sNoiseStrength', '#sNoiseGateDb', '#sNoiseGate']) $(sel).disabled = !c.noiseFilter;
  $('#sNoiseStatus').textContent = c.noiseFilter ? 'On for live phone calls.' : 'Off: set AIC_SDK_LICENSE on the server to turn it on.';
  const services = [
    ['Voice', c.voiceName ?? 'the browser'],
    ['Speech to text', c.sttName ?? (c.stt ? 'on' : 'the browser')],
    ['Noise filter', c.noiseFilter ? 'ai-coustics Quail' : 'off'],
    ['AI', c.llm ?? 'offline rules'],
    ['Phone calls', c.phone ? c.provider : 'simulated in the browser'],
    ['SMS', c.sms ? 'Twilio' : 'listed here, not sent'],
  ];
  $('#sServices').innerHTML = services.map(([k, v]) => `<li><span>${esc(k)}</span><b>${esc(v)}</b></li>`).join('');
  const eyebrow = document.querySelector('#view-prescribe .eyebrow');
  if (st.doctorName) eyebrow.textContent = `Government OPD, Madurai · ${st.doctorName}`;
}
$('#sDoctor').addEventListener('change', e => saveSetting({ doctorName: e.target.value.trim() }));
$('#sDoctorPhone').addEventListener('change', e => saveSetting({ doctorPhone: e.target.value.trim() }));
$('#sClinic').addEventListener('change', e => saveSetting({ clinicName: e.target.value.trim() }));
$('#sVoice').onclick = e => { const b = e.target.closest('[data-voice]'); if (b && !b.disabled) saveSetting({ voice: b.dataset.voice }); };
$('#sNoiseStrength').addEventListener('input', e => { $('#sNoiseStrengthV').textContent = `${Math.round(e.target.value * 100)}%`; });
$('#sNoiseGateDb').addEventListener('input', e => { $('#sNoiseGateDbV').textContent = e.target.value; });
$('#sNoiseStrength').addEventListener('change', e => saveSetting({ noise: { strength: Number(e.target.value) } }));
$('#sNoiseGateDb').addEventListener('change', e => saveSetting({ noise: { gateDb: Number(e.target.value) } }));
$('#sNoiseGate').addEventListener('change', e => saveSetting({ noise: { gate: e.target.checked } }));
$('#sCallMode').onclick = e => { const b = e.target.closest('[data-mode]'); if (b) saveSetting({ callMode: b.dataset.mode }); };
// The same Tamil line from each provider, one after the other, with how long each took to make.
$('#sCompare').onclick = async () => {
  const b = $('#sCompare'), out = [];
  b.disabled = true;
  for (const provider of ['cartesia', 'elevenlabs', 'sarvam'].filter(p => cfg().voices?.[p])) {
    note('#sCompareNote', `${VOICE_NAME[provider]}…`);
    const t0 = performance.now();
    try {
      const r = await post('/api/tts', { text: COMPARE_LINE, lang: 'ta', provider });
      if (!r.ok) throw new Error(r.status === 502 ? 'failed (out of credit?)' : `error ${r.status}`);
      const { id } = await r.json();
      out.push(`${VOICE_NAME[provider]} ${Math.round(performance.now() - t0)} ms`);
      note('#sCompareNote', `Playing ${VOICE_NAME[provider]}…`);
      await new Promise(res => { const a = new Audio(`/tts/${id}.mp3`); a.onended = a.onerror = res; a.play().catch(res); });
    } catch (err) { out.push(`${VOICE_NAME[provider]} ${err.message}`); }
  }
  note('#sCompareNote', out.length ? `${out.join(' · ')} (time to make the line; cached lines play at once)` : 'No voice key set.', 'ok');
  b.disabled = false;
};

voices = window.speechSynthesis?.getVoices() ?? [];
refresh();
