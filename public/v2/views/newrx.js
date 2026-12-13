// New prescription (workflow §4.2): speak it, check the cards, fix what is yellow, approve.
// Reading the shorthand uses the same parser as the live app (public/core.js).
import { api, can } from '../api.js';
import { parsePrescription, spokenDigits, FORMULARY, colourFor, shapeFor, skeleton } from '../../core.js';
import { esc, icon, pill, cap, COLOURS, SHAPES, time, day, toast, fail } from '../ui.js';
import { Mic } from '../../voice-io.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const SAMPLE = 'Saroja, 68, female, Tamil, phone 98765 12340. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, Dolo 650 SOS, three months. Son Ravi. Warn giddiness, leg swelling.';
const CC = { '+91': ['India', 'Asia/Kolkata'], '+971': ['UAE', 'Asia/Dubai'], '+966': ['Saudi Arabia', 'Asia/Riyadh'], '+65': ['Singapore', 'Asia/Singapore'], '+44': ['UK', 'Europe/London'], '+1': ['USA / Canada', 'America/Toronto'], '+61': ['Australia', 'Australia/Sydney'] };
const MAX_MG = { glycomet: 1000, metformin: 1000, telma: 80, telmisartan: 80, telmikind: 80, atorva: 80, atorvastatin: 80, amlodipine: 10, amlong: 10, ecosprin: 150, aspirin: 325, pan: 40, pantoprazole: 40, dolo: 650, paracetamol: 1000, lasix: 80, furosemide: 80, glimepiride: 4, amaryl: 4, losar: 100, losartan: 100 };
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fifteen: 15, twenty: 20, thirty: 30, sixty: 60, ninety: 90 };

const blankMed = () => ({ brand: '', strength: '', colour: '', shape: '', qty: 1, times: ['morning'], food: 'after', days: '', sos: null, critical: false, unsure: [] });
const DRAFT = 'carering.v2.draft';
const blankGuardian = () => ({ name: '', relation: '', cc: '+91', number: '', channel: 'sms', email: '' });

export async function render(el) {
  const settings = await api('/settings').catch(() => ({ pharmacies: [] }));
  const s = {
    p: { name: '', age: '', gender: 'F', language: '', phone: '', diagnosis: '', advice: '', warnings: '', followUp: '', hearingMode: false },
    meds: [], guardians: [], pharmacy: settings.pharmacies?.[0] ?? '', consent: false, edited: new Set(), medsEdited: false, lookup: null, asking: null,
  };
  let alive = true; // false once approved or the screen is left: stops the spoken questions

  el.innerHTML = `<div class="page narrow">
    <div class="page-head rise"><div><p class="eyebrow">Under a minute, including the check</p><h1>New prescription</h1></div>
      <button class="btn" id="sample">${icon('play')} Use the demo dictation</button></div>

    <section class="glass dictate rise">
      <div style="display:flex;gap:16px;align-items:center">
        <button class="mic" id="mic" aria-pressed="false" aria-label="Start speaking"${SR ? '' : ' disabled title="This browser has no speech recognition. Use Wispr Flow in the box."'}>${icon('mic')}</button>
        <div><b>Speak the whole visit, in any order</b><p class="small muted" style="margin:2px 0 0">Name, age, language, mobile, each tablet in your shorthand (OD, BD, TDS, HS, SOS, AC, PC), duration, guardian, warning signs. Or click the box and dictate with Wispr Flow.</p></div>
      </div>
      <p class="ask" id="ask" hidden aria-live="polite"></p>
      <textarea id="dict" class="textarea" rows="3" placeholder="Speak or type here…" aria-label="What you said"></textarea>
      <div class="toggles"><button class="btn primary" id="read">Make medicine cards</button><button class="link" id="byHand">or fill it in by hand</button><span class="small muted" id="readNote" role="status"></span>
        <button class="link" id="startOver" style="margin-left:auto" hidden>Start over</button></div>
    </section>

    <section class="rise"><div class="sec-head"><h2>Patient</h2></div>
      <div class="glass card form-grid">
        <label class="field s2">Name<input class="input" data-p="name" autocomplete="off"></label>
        <label class="field">Age<input class="input" data-p="age" type="number" min="0" max="120"></label>
        <label class="field">Sex<select class="select" data-p="gender"><option value="F">Female</option><option value="M">Male</option><option value="O">Other</option></select></label>
        <label class="field">Calls in<select class="select" data-p="language"><option value="">Ask on the first call</option><option>Tamil</option><option>Hindi</option><option>English</option></select></label>
        <label class="field">Mobile<input class="input" data-p="phone" inputmode="numeric" maxlength="10" placeholder="10 digits"></label>
        <div class="s6" id="lookup"></div>
        <label class="check s6"><input type="checkbox" data-p="hearingMode"> Hearing-friendly calls: slower, louder, shorter sentences, keys offered from the start</label>
      </div></section>

    <div id="rest" hidden class="grid" style="gap:30px">
    <section class="rise"><div class="sec-head"><h2>Medicines</h2><span class="count" id="medCount"></span></div>
      <div class="grid" id="meds"></div>
      <div class="toggles" style="margin-top:10px"><button class="btn" id="addMed">${icon('plus')} Add a medicine</button></div></section>

    <div id="checks"></div>

    <details class="more"><summary>The rest of the visit: diagnosis, advice, warning signs, follow-up</summary>
      <div class="form-grid">
        <label class="field s3">Diagnosis<input class="input" data-p="diagnosis"></label>
        <label class="field s3">Follow-up date<input class="input" data-p="followUp" type="date"></label>
        <label class="field s3">Advice<input class="input" data-p="advice" placeholder="Walk 30 minutes daily, less salt"></label>
        <label class="field s3">Warning signs to watch<input class="input" data-p="warnings" placeholder="Giddiness, leg swelling"></label>
      </div></details>

    <section class="rise"><div class="sec-head"><h2>Guardians and pharmacy</h2></div>
      <div class="grid" id="guardians"></div>
      <div class="toggles" style="margin-top:10px"><button class="btn" id="addGuardian">${icon('plus')} Add a guardian</button>
        <label class="field" style="margin-left:auto;min-width:220px"${can('pharmacy') && settings.pharmacies?.length ? '' : ' hidden'}>Pharmacy<select class="select" id="pharmacy">${(settings.pharmacies ?? []).map(x => `<option>${esc(x)}</option>`).join('')}<option value="">Patient will buy elsewhere</option></select></label></div></section>
    </div>

    <div class="approve-bar" id="bar" hidden>
      <label class="check" style="flex:1 1 280px"><input type="checkbox" id="consent"> <span>The patient agreed at the visit to calls and messages.<br><span class="tiny muted">They confirm again in their own voice on the first call, and can limit what family hears.</span></span></label>
      <p class="need" id="need" role="status"></p>
      <button class="btn primary lg" id="approve" disabled>${icon('check')} Approve and send</button>
    </div>
  </div>`;

  const $ = sel => el.querySelector(sel);
  const saveDraft = () => {
    const has = s.p.name || s.meds.length || $('#dict')?.value.trim();
    try { has ? localStorage.setItem(DRAFT, JSON.stringify({ p: s.p, meds: s.meds, guardians: s.guardians, pharmacy: s.pharmacy, consent: s.consent, dict: $('#dict').value, edited: [...s.edited], medsEdited: s.medsEdited, at: Date.now() })) : localStorage.removeItem(DRAFT); } catch { /* not kept */ }
    if ($('#startOver')) $('#startOver').hidden = !has;
  };
  const clearDraft = () => { try { localStorage.removeItem(DRAFT); } catch { /* nothing kept */ } };
  const field = k => el.querySelector(`[data-p="${k}"]`);
  const setField = (k, v) => { s.p[k] = v; const f = field(k); if (f) f.type === 'checkbox' ? (f.checked = Boolean(v)) : (f.value = v ?? ''); };

  // ---------- reading the dictation ----------
  // The server's AI reads natural speech best (/api/parse); the offline rules (core.js) fill whatever it missed and
  // are used alone when there is no AI. Nothing the doctor typed or edited is overwritten.
  const filled = o => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== '' && v != null));
  let reading = 0;
  async function read(text, { quiet } = {}) {
    if (!text.trim()) { if (!quiet) { $('#readNote').textContent = 'Speak or type the prescription first, or use the demo dictation.'; $('#dict').focus(); } return; }
    const ticket = ++reading;
    $('#readNote').textContent = 'Reading…';
    const rules = parsePrescription(text);
    let ai = null;
    try { ai = await api('/parse', { method: 'POST', body: { text } }); } catch { /* no AI on this server: the rules alone */ }
    if (ticket !== reading || !alive) return; // a newer read started, or the screen was left
    const pt = { ...rules.patient, ...filled(ai?.patient), family: ai?.patient?.family?.name || ai?.patient?.family?.phone ? ai.patient.family : rules.patient.family };
    if (pt.phone) pt.phone = String(pt.phone).replace(/\D/g, '').slice(-10); // "+91 98765 43210" -> 9876543210, so the 10-digit check (and the spoken question) sees it
    for (const [k, v] of [['name', pt.name], ['age', pt.age], ['phone', pt.phone], ['gender', pt.gender]]) if (v && !s.edited.has(k)) setField(k, v);
    const lang = pt.lang === 'en' || /\benglish\b/i.test(text) ? 'English' : pt.lang === 'hi' ? 'Hindi' : pt.lang === 'ta' ? 'Tamil' : '';
    if (lang && !s.edited.has('language')) setField('language', lang);
    const warnings = ai?.warnings?.length ? ai.warnings : rules.warnings;
    if (warnings.length && !s.edited.has('warnings')) setField('warnings', warnings.map(cap).join(', '));
    // A guardian said by name only ("Son Ravi") is added too; CareRing then asks for the number.
    const fam = pt.family?.relation ? pt.family : (m => m && { relation: m[1].toLowerCase(), name: m[2], phone: '' })(text.match(/\b(son|daughter|husband|wife|brother|sister|caretaker)\s+([A-Z][a-z]+)/i));
    if (fam && !s.guardians.length) { s.guardians.push({ ...blankGuardian(), name: fam.name ? cap(fam.name) : '', relation: fam.relation, number: fam.phone || '' }); drawGuardians(); }
    const base = ai?.medicines?.length ? ai.medicines : rules.medicines;
    const cards = base.map(m => {
      const rm = rules.medicines.find(x => skeleton(x.name) === skeleton(m.name)); // the rules' reading of the same tablet
      const sos = new RegExp(`\\b${m.name.replace(/[^\w ]/g, '')}\\b[^,.;]*\\bSOS\\b`, 'i').test(text);
      const unsure = (m.uncertain ?? rm?.uncertain ?? []).filter(u => !(sos && u === 'times'));
      return { brand: m.name, strength: m.strength || rm?.strength || '', colour: m.colour || rm?.colour || colourFor(m.name), shape: m.shape || rm?.shape || shapeFor(m.name), qty: 1,
        times: sos ? [] : m.times?.length ? m.times : rm?.times ?? [], food: m.food !== 'any' ? m.food : rm?.food ?? 'any', days: m.days || rm?.days || '',
        sos: sos ? { maxPerDay: '', reason: '' } : null, critical: false, unsure };
    });
    let added = cards.length;
    if (s.medsEdited) { // keep the doctor's edited cards; only add medicines that are not on the list yet
      const have = new Set(s.meds.map(m => skeleton(m.brand)));
      const fresh = cards.filter(c => !have.has(skeleton(c.brand)));
      s.meds.push(...fresh); added = fresh.length;
    } else if (cards.length) s.meds = cards;
    if (cards.length) drawMeds();
    const by = ai ? `Read by ${ai.source ?? 'AI'}` : 'Read by the offline rules';
    $('#readNote').textContent = !cards.length ? `${by}: no medicine heard yet.` : s.medsEdited ? `${by}. Your edited cards were kept${added ? `; ${added} new medicine${added > 1 ? 's' : ''} added` : ''}.` : `${by}: ${cards.length} medicine${cards.length > 1 ? 's' : ''}. Check anything yellow.`;
    lookup(); update();
  }

  // ---------- medicines ----------
  function medCard(m, i) {
    const u = f => (m.unsure.includes(f) ? ' unsure' : '');
    const label = m.brand ? `${m.colour ? cap(m.colour) : ''} ${m.shape || ''}${m.colour || m.shape ? ', ' : ''}${m.brand}` : 'New medicine';
    return `<div class="glass med" data-med="${i}">
      <div class="med-head">${m.colour && m.shape ? pill(m) : `<span class="chip b-not_yet">Look?</span>`}<span class="name">${esc(label)}</span>
        ${m.sos ? '<span class="chip b-booked">SOS</span>' : ''}${m.critical ? '<span class="chip b-missed">Critical</span>' : ''}
        <button class="btn icon sm" data-remove="${i}" aria-label="Remove ${esc(m.brand || 'medicine')}">${icon('trash')}</button></div>
      <div class="form-grid">
        <label class="field s2">Name<input class="input${u('name')}" data-m="brand" value="${esc(m.brand)}" list="formulary"></label>
        <label class="field">Strength<input class="input${u('strength')}" data-m="strength" value="${esc(m.strength)}"></label>
        <label class="field">Colour<select class="select${m.colour ? '' : ' unsure'}" data-m="colour"><option value="">Set</option>${Object.keys(COLOURS).map(c => `<option${c === m.colour ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
        <label class="field">Shape<select class="select${m.shape ? '' : ' unsure'}" data-m="shape"><option value="">Set</option>${SHAPES.map(c => `<option${c === m.shape ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
        <label class="field">Days<input class="input${u('days') || (m.days ? '' : ' unsure')}" data-m="days" type="number" min="1" value="${esc(m.days)}"></label>
      </div>
      <div class="toggles">
        ${m.sos ? `<span class="small"><b>Only when needed</b> for</span><input class="input" style="width:170px" data-sos="reason" placeholder="pain or fever" value="${esc(m.sos.reason)}">
          <span class="small">at most</span><input class="input${m.sos.maxPerDay ? '' : ' unsure'}" style="width:70px" data-sos="maxPerDay" type="number" min="1" value="${esc(m.sos.maxPerDay)}"><span class="small">a day</span>`
          : ['morning', 'afternoon', 'night'].map(t => `<button class="btn sm${m.times.includes(t) ? ' on' : ''}${u('times') && !m.times.length ? ' unsure' : ''}" data-time="${t}" aria-pressed="${m.times.includes(t)}">${cap(t)}</button>`).join('')}
        <select class="select" data-m="qty" style="width:auto" aria-label="Tablets per dose">${[0.5, 1, 2].map(q => `<option value="${q}"${Number(m.qty) === q ? ' selected' : ''}>${q === 0.5 ? 'Half' : q} tablet${q > 1 ? 's' : ''}</option>`).join('')}</select>
        ${m.sos ? '' : `<select class="select" data-m="food" style="width:auto" aria-label="Food">${[['after', 'After food'], ['before', 'Before food'], ['any', 'Any time']].map(([v, l]) => `<option value="${v}"${m.food === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`}
        <span style="margin-left:auto" class="toggles">
          <button class="btn sm${m.sos ? ' on' : ''}" data-flag="sos" aria-pressed="${Boolean(m.sos)}">SOS</button>
          <button class="btn sm${m.critical ? ' on' : ''}" data-flag="critical" aria-pressed="${m.critical}" title="Any missed dose alerts you">Critical</button></span>
      </div></div>`;
  }
  const reveal = () => { $('#rest').hidden = false; $('#bar').hidden = false; }; // the form opens once there is something to check
  function drawMeds() {
    if (s.meds.length) reveal();
    $('#meds').innerHTML = s.meds.map(medCard).join('') || '<div class="empty">Speak or type the prescription above, or add a medicine.</div>';
    $('#medCount').textContent = s.meds.length || '';
  }
  el.insertAdjacentHTML('beforeend', `<datalist id="formulary">${Object.keys(FORMULARY).map(k => `<option value="${cap(k)}">`).join('')}</datalist>`);

  // ---------- checks, missing details, approve ----------
  function checks() {
    const out = [], seen = new Set();
    for (const m of s.meds) {
      const n = m.brand || 'A medicine', key = m.brand.trim().toLowerCase();
      if (!key) { out.push('A medicine has no name.'); continue; }
      if (seen.has(key)) out.push(`${n} is on the prescription twice.`); seen.add(key);
      if (m.unsure.includes('name') && !(key in FORMULARY)) out.push(`${n}: not a name CareRing knows. Check the spelling, and set its colour and shape.`);
      if (!m.sos && !m.times.length) out.push(`${n}: no tablet time heard. Set morning, afternoon or night (QID needs a time chosen too).`);
      if (m.sos && !(Number(m.sos.maxPerDay) > 0)) out.push(`${n} is SOS: set the most per day.`);
      if (!(Number(m.days) > 0)) out.push(`${n} has no duration.`);
      if (!m.colour || !m.shape) out.push(`${n}: set the colour and shape. This is how the patient hears it on calls.`);
      const mg = parseFloat(m.strength), max = MAX_MG[key];
      if (max && mg > max) out.push(`${n} ${m.strength} is higher than usual (most tablets are up to ${max} mg).`);
    }
    return out;
  }
  function missing() {
    const need = [];
    if (!s.p.name.trim()) need.push('patient name');
    if (!(Number(s.p.age) > 0)) need.push('age');
    if (!/^[6-9]\d{9}$/.test(s.p.phone)) need.push('a 10-digit mobile');
    if (!s.meds.length) need.push('at least one medicine');
    s.meds.forEach(m => {
      const n = m.brand || 'a medicine';
      if (!m.brand.trim() || !(Number(m.days) > 0) || !m.colour || !m.shape || (!m.sos && !m.times.length) || (m.sos && !(Number(m.sos.maxPerDay) > 0))) need.push(`details for ${n}`);
    });
    s.guardians.forEach(g => { if (!g.name.trim() || !/^\d{6,14}$/.test(g.number) || (g.channel === 'email' && !/@/.test(g.email))) need.push(`${g.name || 'guardian'}'s details`); });
    if (!s.consent) need.push('the patient\'s agreement');
    return [...new Set(need)];
  }
  function update() {
    saveDraft();
    const c = checks();
    $('#checks').innerHTML = c.length ? `<section class="checks" aria-live="polite"><h2>${icon('alert')} Things to double-check</h2><ul>${c.map(x => `<li>${esc(x)}</li>`).join('')}</ul><p class="tiny" style="margin:8px 0 0;color:#6b4600">CareRing never changes a medicine on its own; it only points.</p></section>` : '';
    const need = missing();
    $('#need').innerHTML = need.length ? `<span class="need-short"><b>${need.length} still needed</b></span><span class="need-full"><b>Still needed:</b> ${esc(need.join(', '))}.</span>` : `<b class="tone-good">Ready.</b> Approving books the calls${s.pharmacy ? ', sends the pharmacy copy' : ''} and tells the guardians.`;
    $('#approve').disabled = need.length > 0;
  }

  // ---------- returning patient or shared phone ----------
  let lastLookup = '';
  async function lookup() {
    const ph = s.p.phone;
    if (!/^[6-9]\d{9}$/.test(ph) || ph === lastLookup) { if (!/^[6-9]\d{9}$/.test(ph)) $('#lookup').innerHTML = ''; return; }
    lastLookup = ph;
    const { patients } = await api(`/patients/lookup?phone=${ph}`).catch(() => ({ patients: [] }));
    s.lookup = patients;
    const same = patients.find(x => x.name.toLowerCase() === s.p.name.trim().toLowerCase());
    const others = patients.filter(x => x !== same);
    $('#lookup').innerHTML = [
      same ? `<div class="notice">${esc(same.name)} has been here before (last prescription ${esc(day(same.lastPrescription.approvedAt))}). <button class="link" data-repeat="${esc(same.id)}">Repeat last prescription</button>, then change anything by voice or by hand.</div>` : '',
      others.length ? `<div class="notice">${icon('users')} This number also belongs to ${esc(others.map(o => `${o.name} (${o.age})`).join(', '))}. Both are kept: every call first says whose tablets it is about.</div>` : '',
    ].join('');
  }

  // ---------- guardians ----------
  function drawGuardians() {
    $('#guardians').innerHTML = s.guardians.map((g, i) => `<div class="glass card form-grid" data-g="${i}">
      <label class="field">Name<input class="input" data-gf="name" value="${esc(g.name)}"></label>
      <label class="field">Relation<input class="input" data-gf="relation" value="${esc(g.relation)}" placeholder="son"></label>
      <label class="field">Country<select class="select" data-gf="cc">${Object.entries(CC).map(([k, [n]]) => `<option value="${k}"${k === g.cc ? ' selected' : ''}>${n} ${k}</option>`).join('')}</select></label>
      <label class="field">Mobile<input class="input" data-gf="number" inputmode="numeric" value="${esc(g.number)}"></label>
      <label class="field">Alerts by<select class="select" data-gf="channel">${[['sms', 'SMS'], ['whatsapp', 'WhatsApp'], ['email', 'Email']].map(([v, l]) => `<option value="${v}"${g.channel === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      ${g.channel === 'email' ? `<label class="field">Email<input class="input" data-gf="email" type="email" value="${esc(g.email)}"></label>` : `<div class="field" style="align-self:end"><button class="btn sm" data-gremove="${i}">${icon('trash')} Remove</button></div>`}
      ${g.cc !== '+91' ? `<p class="tiny muted s6" style="margin:0">${icon('globe')} Their dashboard shows ${esc(s.p.name || 'the patient')}'s time and theirs (${esc(CC[g.cc][1])}).</p>` : ''}
    </div>`).join('') || '<div class="empty">No guardian. Add one if the patient is old, unwell or needs help; they get the dashboard and alerts.</div>';
  }

  // ---------- voice: dictation, then asking out loud for what is missing ----------
  let rec = null;
  const say = text => new Promise(res => {
    if (!('speechSynthesis' in window)) return res();
    const u = new SpeechSynthesisUtterance(text); u.lang = 'en-IN'; u.rate = 1; u.onend = u.onerror = res; speechSynthesis.speak(u);
  });
  // One recognizer at a time: the questions' listener is cancelled when the doctor clicks the mic again.
  let asking = null; // { cancel } while askMissing runs
  const listenOnce = () => new Promise(res => {
    if (!SR) return res('');
    const r = new SR(); r.lang = 'en-IN'; let got = '';
    r.onresult = e => { got = e.results[0][0].transcript; }; r.onend = () => res(got); r.onerror = () => res('');
    if (asking) asking.r = r;
    r.start(); setTimeout(() => { try { r.stop(); } catch { /* ended */ } }, 8000);
  });
  async function askMissing() {
    const ask = $('#ask'), me = { cancelled: false, r: null, cancel() { this.cancelled = true; try { speechSynthesis.cancel(); } catch {} try { this.r?.abort(); } catch {} } };
    asking = me;
    for (let round = 0; round < 4 && alive && !me.cancelled; round++) {
      let q, apply;
      if (!/^[6-9]\d{9}$/.test(String(s.p.phone).replace(/\D/g, '').slice(-10))) { q = 'What is the patient\'s mobile number?'; apply = a => { const d = spokenDigits(a).replace(/\D/g, '').slice(-10); if (d) setField('phone', d); }; }
      else if (!s.p.language) { q = 'Should the calls be in Tamil, Hindi or English?'; apply = a => { const l = /hindi/i.test(a) ? 'Hindi' : /english/i.test(a) ? 'English' : /tamil/i.test(a) ? 'Tamil' : ''; if (l) setField('language', l); }; }
      else if (s.guardians.some(g => g.name && !g.number)) {
        const g = s.guardians.find(x => x.name && !x.number);
        q = `What is ${g.name}'s mobile number?`; apply = a => { const d = spokenDigits(a).replace(/\D/g, ''); if (d.length >= 6) { g.number = d.slice(-14); drawGuardians(); } };
      } else {
        const m = s.meds.find(x => !(Number(x.days) > 0));
        if (!m) break;
        q = `For how many days is ${m.brand}?`;
        apply = a => { const n = Number(a.match(/\d+/)?.[0]) || WORDNUM[a.toLowerCase().match(/[a-z]+/)?.[0]]; const unit = /month/i.test(a) ? 30 : /week/i.test(a) ? 7 : 1; if (n) { m.days = n * unit; drawMeds(); } };
      }
      ask.hidden = false; ask.innerHTML = `${icon('speaker')} ${esc(q)}`;
      await say(q);
      if (me.cancelled || !alive) break;
      const a = await listenOnce();
      if (!a || !alive || me.cancelled) break;
      ask.innerHTML = `${icon('mic')} “${esc(a)}”`;
      apply(a); lookup(); update();
    }
    if (asking === me) asking = null;
    setTimeout(() => { ask.hidden = true; }, 1500);
  }
  // While the doctor speaks, the browser shows a live draft; the audio is also recorded, and when they stop the
  // server writes it down exactly (Deepgram Nova-3 Medical, medicine names as hints). The draft stays if that fails.
  let recMic = null;
  const exactText = async wav => {
    try {
      const r = await fetch('/api/stt?lang=en&ctx=rx', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav, credentials: 'same-origin' });
      return r.ok ? String((await r.json()).transcript ?? '').trim() : '';
    } catch { return ''; }
  };
  const startRecording = () => { const m = new Mic(); m.start().then(() => { if (rec) recMic = { m, stop: m.record() }; else m.close(); }).catch(() => {}); };
  // Click: start. Click again: stop, read the dictation, ask out loud for what is missing. Chrome ends a
  // recognition on its own after a pause: it is restarted, so a doctor who stops to think is not cut off.
  $('#mic').addEventListener('click', () => {
    const b = $('#mic');
    if (rec) { rec.userStopped = true; try { rec.stop(); } catch { /* ended */ } return; }
    asking?.cancel(); // talking over the questions: stop them, the doctor dictates
    const base = $('#dict').value.trim();
    let finalText = '', failed = '';
    const session = { userStopped: false };
    const begin = () => {
      const r = new SR(); r.lang = 'en-IN'; r.continuous = true; r.interimResults = true;
      Object.assign(r, { userStopped: false });
      r.onresult = e => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) e.results[i].isFinal ? (finalText += ` ${e.results[i][0].transcript}`) : (interim += e.results[i][0].transcript);
        $('#dict').value = `${base} ${finalText} ${interim}`.replace(/\s+/g, ' ').trim();
      };
      r.onerror = e => {
        failed = e.error;
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Allow the microphone, or dictate into the box with Wispr Flow.', 'err');
      };
      r.onend = () => {
        const stoppedByDoctor = r.userStopped || session.userStopped;
        if (alive && !stoppedByDoctor && !['not-allowed', 'service-not-allowed', 'audio-capture', 'aborted'].includes(failed) && session.restarts++ < 20) { failed = ''; rec = begin(); return; } // a pause: keep listening (never after the screen is left)
        rec = null; b.setAttribute('aria-pressed', 'false'); b.setAttribute('aria-label', 'Start speaking');
        const draft = `${base} ${finalText}`.replace(/\s+/g, ' ').trim(), rm = recMic; recMic = null;
        $('#dict').value = draft;
        const done = text => { $('#dict').value = text; if (text !== base && alive) read(text).then(() => { if (alive) askMissing(); }); }; // ask once the cards are made
        if (!rm) { if (finalText.trim()) done(draft); return; }
        const wav = rm.stop(); rm.m.close();
        const ask = $('#ask'); ask.hidden = false; ask.innerHTML = `${icon('mic')} Writing it down exactly…`;
        exactText(wav).then(t => { ask.hidden = true; if (alive) done(t ? `${base} ${t}`.replace(/\s+/g, ' ').trim() : draft); });
      };
      r.start();
      return r;
    };
    session.restarts = 0;
    b.setAttribute('aria-pressed', 'true'); b.setAttribute('aria-label', 'Stop speaking');
    rec = begin();
    startRecording();
  });

  // ---------- events ----------
  $('#sample').addEventListener('click', () => { $('#dict').value = SAMPLE; s.edited.clear(); s.medsEdited = false; read(SAMPLE); });
  $('#read').addEventListener('click', () => read($('#dict').value));
  $('#dict').addEventListener('input', () => saveDraft());
  el.addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.p) { s.p[t.dataset.p] = t.type === 'checkbox' ? t.checked : t.value.trim() === '' ? '' : t.value; s.edited.add(t.dataset.p); if (t.dataset.p === 'phone') { t.value = t.value.replace(/\D/g, ''); s.p.phone = t.value; lookup(); } if (t.dataset.p === 'name') { lastLookup = ''; lookup(); } }
    const card = t.closest('[data-med]');
    if (card) {
      s.medsEdited = true;
      const m = s.meds[card.dataset.med];
      if (t.dataset.m) { m[t.dataset.m] = t.dataset.m === 'qty' ? Number(t.value) : t.value; m.unsure = m.unsure.filter(f => f !== (t.dataset.m === 'brand' ? 'name' : t.dataset.m)); t.classList.remove('unsure');
        if (['colour', 'shape', 'brand'].includes(t.dataset.m)) { const head = card.querySelector('.med-head'); head.firstElementChild.outerHTML = m.colour && m.shape ? pill(m) : '<span class="chip b-not_yet">Look?</span>'; head.querySelector('.name').textContent = `${cap(m.colour)} ${m.shape}${m.colour || m.shape ? ', ' : ''}${m.brand}`; } }
      if (t.dataset.sos) { m.sos[t.dataset.sos] = t.value; if (t.dataset.sos === 'maxPerDay') t.classList.toggle('unsure', !(Number(t.value) > 0)); }
    }
    const gc = t.closest('[data-g]');
    if (gc && t.dataset.gf) { s.guardians[gc.dataset.g][t.dataset.gf] = t.dataset.gf === 'number' ? (t.value = t.value.replace(/\D/g, '')) : t.value; if (['channel', 'cc'].includes(t.dataset.gf)) drawGuardians(); }
    if (t.id === 'consent') s.consent = t.checked;
    if (t.id === 'pharmacy') s.pharmacy = t.value;
    update();
  });
  el.addEventListener('click', e => {
    const t = e.target.closest('button');
    if (!t) return;
    const card = t.closest('[data-med]'), m = card && s.meds[card.dataset.med];
    if (card || t.id === 'addMed') s.medsEdited = true;
    if (t.dataset.time) { m.times = m.times.includes(t.dataset.time) ? m.times.filter(x => x !== t.dataset.time) : [...m.times, t.dataset.time]; m.unsure = m.unsure.filter(f => f !== 'times'); drawMeds(); }
    else if (t.dataset.flag === 'sos') { m.sos = m.sos ? null : { maxPerDay: '', reason: '' }; m.times = m.sos ? [] : ['morning']; drawMeds(); }
    else if (t.dataset.flag === 'critical') { m.critical = !m.critical; drawMeds(); }
    else if (t.dataset.remove) { s.meds.splice(Number(t.dataset.remove), 1); drawMeds(); }
    else if (t.dataset.gremove) { s.guardians.splice(Number(t.dataset.gremove), 1); drawGuardians(); }
    else if (t.dataset.repeat) { const x = s.lookup.find(p => p.id === t.dataset.repeat); s.meds = x.lastPrescription.medicines.map(({ id, dispense, prescribedBrand, ...rest }) => ({ ...rest, unsure: [] })); drawMeds(); toast(`Copied ${x.name}'s last prescription`); }
    else if (t.id === 'addMed') { s.meds.push(blankMed()); drawMeds(); }
    else if (t.id === 'byHand') { reveal(); $('#rest').scrollIntoView({ behavior: 'smooth' }); return; }
    else if (t.id === 'startOver') { clearDraft(); location.hash = `#/new?n=${Date.now()}`; return; }
    else if (t.id === 'addGuardian') { s.guardians.push(blankGuardian()); drawGuardians(); }
    else if (t.id === 'approve') return approve();
    else return;
    update();
  });

  async function approve() {
    const b = $('#approve');
    b.disabled = true; b.textContent = 'Sending…';
    try {
      const body = {
        ...s.p, age: Number(s.p.age), phone: `+91${s.p.phone}`, pharmacy: s.pharmacy || null, consent: { visit: { at: new Date().toISOString(), by: 'Dr. Meena' } },
        medicines: s.meds.map(({ unsure, ...m }) => ({ ...m, generic: '', days: Number(m.days), qty: Number(m.qty), sos: m.sos ? { maxPerDay: Number(m.sos.maxPerDay), reason: m.sos.reason } : null })),
        guardians: s.guardians.map(g => ({ name: g.name, relation: g.relation, phone: `${g.cc}${g.number}`, channel: g.channel, email: g.email || undefined, timeZone: CC[g.cc][1] })),
      };
      const r = await api('/prescriptions', { method: 'POST', body });
      alive = false; clearDraft(); // sent: the next prescription starts empty
      el.innerHTML = `<div class="page narrow"><div class="glass card rise" style="padding:28px;text-align:center">
        <span class="chip b-took" style="font-size:14px">${icon('check')} Approved</span><h1 style="margin-top:10px">Sent for ${esc(r.name)}</h1>
        <ul class="done-list">
          <li>${icon('check')}<div><b>${esc(r.sent.patient)}</b><br><span class="small muted">Each tablet by its look and time, the warning signs, and a private link.</span></div></li>
          <li>${icon('check')}<div><b>${r.sent.pharmacy ? `Typed prescription to ${esc(r.sent.pharmacy)}` : 'No pharmacy: the patient shows the SMS anywhere'}</b></div></li>
          ${r.sent.guardians.map(g => `<li>${icon('check')}<div><b>Invite to ${esc(g)}</b></div></li>`).join('') || `<li>${icon('check')}<div><b>No guardian added</b></div></li>`}
          <li>${icon('check')}<div><b>${r.explainCallAt ? `Explain call at ${esc(time(r.explainCallAt))}` : 'No explain call: explained in the clinic'}</b><br><span class="small muted">Your voice intro, "Am I speaking with ${esc(r.name)}?", language, consent in their own words, then each tablet by look.</span></div></li>
          <li>${icon('check')}<div><b>Tablet calls booked until the course ends</b></div></li>
        </ul>
        ${r.dropped?.length ? `<p class="notice" style="text-align:left;margin-top:14px">The server does not keep these yet, so calls will not use them: ${esc(r.dropped.join(', '))}.</p>` : ''}
        <div class="actions" style="justify-content:center"><a class="btn primary" href="#/patients/${esc(r.id)}">Open patient</a><button class="btn" id="nextPatient">${icon('plus')} Next patient</button></div>
      </div></div>`;
    } catch (e) { fail(e); b.disabled = false; b.innerHTML = `${icon('check')} Approve and send`; }
  }

  // The unsent prescription stays until it is approved or the doctor starts over (leaving the screen keeps it).
  const draft = (() => { try { const d = JSON.parse(localStorage.getItem(DRAFT)); return d && Date.now() - d.at < 12 * 3600_000 ? d : null; } catch { return null; } })();
  if (draft && !new URLSearchParams(location.hash.split('?')[1] ?? '').get('pid')) {
    for (const [k, v] of Object.entries(draft.p ?? {})) setField(k, v);
    Object.assign(s, { meds: draft.meds ?? [], guardians: draft.guardians ?? [], pharmacy: draft.pharmacy ?? s.pharmacy, consent: Boolean(draft.consent), medsEdited: Boolean(draft.medsEdited), edited: new Set(draft.edited ?? []) });
    $('#dict').value = draft.dict ?? ''; $('#consent').checked = s.consent;
    if (s.meds.length || s.p.name) reveal();
    $('#readNote').textContent = 'Your unsent prescription is back where you left it.';
  }
  drawMeds(); drawGuardians(); update();
  el.addEventListener('click', e => { if (e.target.closest('#nextPatient')) location.hash = `#/new?n=${Date.now()}`; }); // the router builds a fresh form; no full page reload
  // "Change by voice" from a patient page: start from their details and current tablets.
  const from = new URLSearchParams(location.hash.split('?')[1] ?? '').get('pid');
  if (from) api(`/patients/${from}`).then(({ patient: p }) => {
    for (const [k, v] of [['name', p.name], ['age', p.age], ['gender', p.gender], ['language', p.language], ['phone', p.phone.replace(/\D/g, '').slice(-10)], ['warnings', p.warnings], ['advice', p.advice ?? '']]) setField(k, v);
    s.meds = p.medicines.map(({ id, dispense, prescribedBrand, ...m }) => ({ ...m, unsure: [] }));
    s.guardians = p.guardians.map(g => { const cc = Object.keys(CC).sort((a, b) => b.length - a.length).find(c => g.phone.startsWith(c)) ?? '+91'; return { name: g.name, relation: g.relation, cc, number: g.phone.slice(cc.length), channel: g.channel, email: g.email ?? '' }; });
    $('#readNote').textContent = `Editing ${p.name}'s prescription. Speak the change, or edit the cards.`;
    drawMeds(); drawGuardians(); lookup(); update();
  }).catch(fail);
  return () => { alive = false; try { recMic?.m.close(); } catch {} rec?.abort?.(); if ('speechSynthesis' in window) speechSynthesis.cancel(); };
}
