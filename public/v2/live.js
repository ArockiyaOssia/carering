// Live mode: the v2 screens on the real backend (server.js). It answers the same routes as mock.js
// (docs/api-contract.md) with the server's /api/... routes (docs/api-backend.md), translating the shapes both ways.
// What the server still does not do is listed in GAPS; the screens hide those controls or say so.
import { LANG_EN, FLAG_EN, ALERT_EN } from '../core.js';
import { signOut } from './session.js';

const DAY = 86_400_000, IST = 'Asia/Kolkata';
const ymd = t => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date(t));
const iso = t => (t == null ? null : new Date(t).toISOString());
const hm = t => new Intl.DateTimeFormat('en-GB', { timeZone: IST, hour: '2-digit', minute: '2-digit' }).format(new Date(t));
const CODE = { Tamil: 'ta', Hindi: 'hi', English: 'en' };
const SLOT_TIME = { morning: '08:00', afternoon: '14:00', night: '21:00' };
const TAKEN = ['took', 'took_after_help', 'family_confirmed', 'given_by_guardian'];
// backend per-tablet / per-call words -> workflow §9 words
const MED = { taken: 'took', helped: 'took_after_help', not_taken: 'not_yet', missed: 'missed', unclear: 'unclear', double: 'double_dose', out: 'missed' };
const DOSE = { taken: 'took', partial: 'took_after_help', missed: 'missed', unclear: 'unclear', double: 'double_dose' };
const TEACH = { passed: 'done', partly: 'unsure', 'no answer': 'not_answered', pending: 'booked' };

export const GAPS = {
  answerLanguage: 'The call back is in the patient\'s own language.',
  familyGiven: '"I gave these myself" is not on the server yet. Tell the clinic, or let the next call confirm it.',
  settingsMore: 'Not on the server yet: calls do not use these settings.',
};
export const can = feature => !(feature in GAPS);

async function call(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { signOut(); location.hash = '#/login/doctor'; throw new Error('Please sign in with the clinic PIN.'); } // the PIN cookie is missing or expired
  if (!r.ok) throw new Error(j.error || `The server answered ${r.status}. Try again.`);
  return j;
}
let cache = null, cacheAt = 0;
const state = async (fresh = false) => { if (fresh || !cache || Date.now() - cacheAt > 3000) { cache = await call('/api/state'); cacheAt = Date.now(); } return cache; };
const dirty = () => { cache = null; };

// ---------- shape translation ----------
const longest = p => Math.max(1, ...p.plan.medicines.map(m => m.days || 0));
function course(p, now = Date.now()) {
  const days = longest(p), start = p.savedAt ?? now, dayNo = Math.min(days, Math.floor((now - start) / DAY) + 1);
  return { start: ymd(start), days, dayNo, ends: ymd(start + (days - 1) * DAY), status: now >= start + days * DAY ? 'completed' : days > 14 && days - dayNo <= 7 ? 'ending_soon' : 'active' };
}
const midOf = (p, name) => p.plan.medicines.find(m => m.name === name)?.id ?? `${p.id}~${name}`;
const medicines = p => p.plan.medicines.map((m, i) => ({ id: m.id ?? `m${i + 1}`, brand: m.name, generic: '', strength: m.strength, colour: m.colour || 'white', shape: m.shape || 'round',
  qty: m.qty ?? 1, times: m.times, food: m.food, days: m.days, sos: m.sos ?? null, critical: Boolean(m.critical), dispense: m.dispense ?? 'pending', ...(m.prescribedBrand && { prescribedBrand: m.prescribedBrand }) }));
const guardians = p => (p.guardians?.length ? p.guardians : p.family?.phone ? [{ id: 'g1', ...p.family, channel: 'sms', timeZone: IST }] : [])
  .map(g => ({ id: g.id, name: g.name, relation: g.relation, phone: String(g.phone).startsWith('+') ? g.phone : `+91${g.phone}`, channel: g.channel ?? 'sms', email: g.email, timeZone: g.timeZone || IST, status: p.familyToken ? 'invited' : 'not_invited' }));
function doses(s, p) {
  return s.doses.filter(d => d.pid === p.id).map((d, i) => {
    const tablets = (d.meds ?? []).map(m => ({ mid: midOf(p, m.name), status: d.by === 'family' && m.status === 'taken' ? 'family_confirmed' : MED[m.status] ?? 'unclear' }));
    const outcome = d.by === 'family' && d.status === 'taken' ? 'family_confirmed' : DOSE[d.status] ?? 'unclear';
    return { id: `${p.id}-${d.at}-${i}`, pid: p.id, date: ymd(d.at), slot: d.slot, time: p.callTimes?.[d.slot] ?? SLOT_TIME[d.slot], tablets, outcome, note: (d.said ?? []).join(' · ') || undefined, callId: d.callId };
  }).filter(d => d.date >= ymd(Date.now() - 6 * DAY));
}
function adherence(s, p) {
  const ts = doses(s, p).flatMap(d => d.tablets);
  return ts.length ? Math.round((100 * ts.filter(t => TAKEN.includes(t.status)).length) / ts.length) : null;
}
function nextCall(s, p) {
  const j = s.jobs.filter(x => x.pid === p.id && ['pending', 'due'].includes(x.status)).sort((a, b) => a.at - b.at)[0];
  return j ? { when: ymd(j.at) === ymd(Date.now()) ? 'today' : 'tomorrow', time: hm(j.at), at: iso(j.at) } : null;
}
const callOutcomes = c => {
  const o = String(c.outcome ?? '').toLowerCase(), out = [];
  if (/red flag/.test(o)) out.push('red_flag');
  if (/double/.test(o)) out.push('double_dose');
  if (/missed/.test(o)) out.push('missed');
  if (/question|doubt|ask/.test(o)) out.push('question');
  if (/unclear|no response/.test(o)) out.push('unclear');
  if (/^taken|took|understood/.test(o)) out.push('took');
  return out;
};
const callResult = c => {
  const o = String(c.outcome ?? '').toLowerCase();
  return /not answered|no answer/.test(o) ? 'not_answered' : c.identity === 'guardian' || /family/.test(o) ? 'answered_by_family' : /calling back|call back|busy|later/.test(o) ? 'busy_called_back' : /not to be called|stop|opt/.test(o) ? 'stopped_by_patient' : 'completed';
};
function mapCall(c, name, withTurns) {
  const out = { id: c.id, pid: c.pid, patientName: name ?? c.patientName ?? '?', type: c.type === 'doubt' ? 'answer' : c.type, slot: c.slot ?? undefined, startedAt: iso(c.at), language: LANG_EN[c.lang] ?? '',
    attempt: c.attempt ?? (/retry/i.test(c.title ?? '') ? 2 : 1), durationS: c.durationS ?? 0, identity: c.identity ?? null, result: callResult(c), outcomes: callOutcomes(c), title: c.title, outcomeText: c.outcome };
  if (withTurns) {
    let k = 0;
    out.turns = (c.lines ?? []).filter(l => l.who !== 'system').map(l => ({ who: l.who === 'agent' ? 'agent' : l.who === 'family' ? 'family' : 'patient', text: l.text, en: l.en, intent: l.intent,
      tech: l.who === 'agent' && c.replyMs?.[k] != null ? { llm: '', tts: '', ms: c.replyMs[k++] } : undefined }));
  }
  return out;
}
const nameOf = (s, pid) => s.patients.find(p => p.id === pid)?.name ?? '?';
function flags(s) {
  return s.alerts.map(a => ({ id: a.id, pid: a.pid, patientName: nameOf(s, a.pid),
    kind: (ALERT_EN?.[a.flag] ?? FLAG_EN[a.flag] ?? 'danger sign').replace(/^./, c => c.toUpperCase()), quote: a.flag === 'missed' ? '' : a.text, translation: a.flag === 'missed' ? a.text : '',
    toldPatient: a.flag === 'missed' ? 'The family was told after the second call.' : 'Go to hospital now, or call 108 now. The doctor and family were told.',
    raisedAt: iso(a.at), callId: a.callId, status: a.status ?? 'new', note: a.note, handledAt: iso(a.handledAt) }));
}
function questions(s) {
  return s.tickets.map(t => {
    const p = s.patients.find(x => x.id === t.pid);
    const status = t.status === 'open' ? (t.overdue ? 'overdue' : 'waiting') : t.status === 'told' ? 'called_back' : t.status === 'visit' ? 'visit' : 'answered';
    return { id: t.id, pid: t.pid, patientName: p?.name ?? '?', askedBy: t.from === 'family' ? 'guardian' : 'patient', language: LANG_EN[p?.lang] ?? '', text: t.question, translation: '',
      askedAt: iso(t.at), replyBy: iso(t.replyBy), status, assignedTo: t.assignedTo ?? 'doctor', callId: t.callId,
      answer: t.answer ? { doctorText: t.answer.doctorText ?? t.answer.en, spoken: t.answer.text, back: t.answer.en, lang: LANG_EN[t.answer.lang] ?? t.answer.lang, at: iso(t.answeredAt ?? t.at) } : undefined };
  });
}
function patientOut(s, p) {
  const c = p.consent ?? {};
  return { id: p.id, name: p.name, age: p.age, gender: p.gender, language: LANG_EN[p.lang] ?? p.lang, phone: `+91${String(p.phone).slice(-10)}`, town: p.town ?? '', conditions: p.conditions ?? '',
    diagnosis: p.diagnosis ?? '', advice: p.advice ?? '', followUp: p.followUp ?? '',
    sharedPhoneWith: s.patients.filter(x => x.id !== p.id && String(x.phone) === String(p.phone)).map(x => ({ id: x.id, name: x.name })),
    warnings: (p.plan.warnings ?? []).join(', '),
    consent: { visit: c.visit ? { at: iso(c.visit.at), by: c.visit.by } : { at: iso(p.savedAt), by: p.doctor }, voice: p.optedOut ? 'withdrawn' : c.voice ?? 'pending', limits: c.limits ?? [] },
    hearingMode: Boolean(p.hearingMode), guardians: guardians(p), medicines: medicines(p), callTimes: { ...SLOT_TIME, ...p.callTimes }, course: course(p),
    pharmacy: p.plan.medicines.some(m => m.dispense && m.dispense !== 'pending') ? { name: 'Pharmacy', state: pharmacyState(p) } : null,
    delivery: { sms: null, explainCall: TEACH[p.teach] ?? 'booked' }, approvedAt: iso(p.savedAt ?? Date.now()), callsOff: Boolean(p.optedOut) };
}
const pharmacyState = p => { const st = p.plan.medicines.map(m => m.dispense ?? 'pending'); return st.includes('not_available') ? 'out_of_stock' : st.includes('substitute') ? 'substituted' : st.every(x => x !== 'pending') ? 'dispensed' : 'received'; };

// The body the server reads for a prescription (server.js checkPrescription), from the v2 form or an existing patient.
const rxBody = (patient, medicinesIn, warnings, extra = {}) => ({ patient, plan: { medicines: medicinesIn, warnings }, ...extra });
const medIn = x => ({ id: x.id, name: x.brand ?? x.name, strength: x.strength, times: x.sos ? [] : x.times, food: x.food, days: x.days, colour: x.colour, shape: x.shape, qty: x.qty ?? 1, sos: x.sos ?? null, critical: Boolean(x.critical) });

const ROUTES = [
  ['GET', /^\/dashboard$/, async () => {
    const s = await state(true), now = Date.now();
    const fl = flags(s).sort((a, b) => b.raisedAt.localeCompare(a.raisedAt)), qs = questions(s).sort((a, b) => a.askedAt.localeCompare(b.askedAt));
    const misses = [], unsure = [], ending = [];
    for (const p of s.patients) {
      const c = course(p, now);
      if (c.status === 'completed') continue;
      const ds = doses(s, p), last2 = ds.slice(-2);
      const critMissed = ds.slice(-3).some(d => d.tablets.some(t => t.status === 'missed' && p.plan.medicines.find(m => m.id === t.mid)?.critical));
      if ((last2.length === 2 && last2.every(d => d.outcome === 'missed')) || critMissed) misses.push({ id: p.id, name: p.name, detail: critMissed ? 'Missed a critical medicine' : 'Two missed tablet times in a row' });
      if (['partly', 'no answer'].includes(p.teach)) unsure.push({ id: p.id, name: p.name, detail: p.teach === 'partly' ? 'Could not say back how to take a tablet' : 'Did not answer the explain call' });
      if (c.status === 'ending_soon') ending.push({ id: p.id, name: p.name, detail: `Day ${c.dayNo} of ${c.days}`, ends: c.ends });
    }
    const roster = s.patients.map(p => {
      const last = s.calls.find(c => c.pid === p.id);
      return { ...patientOut(s, p), adherence7d: adherence(s, p), lastCall: last ? { outcomes: callOutcomes(last) } : null, nextCall: nextCall(s, p) };
    });
    const ad = roster.filter(r => r.course.status !== 'completed' && r.adherence7d != null).map(r => r.adherence7d);
    return { day: ymd(now), flags: fl, questions: qs, attention: { misses, unsure, ending }, roster,
      stats: { flags: fl.filter(f => f.status !== 'handled').length, questions: qs.filter(q => ['waiting', 'overdue'].includes(q.status)).length, attention: new Set([...misses, ...unsure, ...ending].map(a => a.id)).size, adherence7d: ad.length ? Math.round(ad.reduce((a, b) => a + b, 0) / ad.length) : null },
      summary: { on: Boolean(s.settings.doctorPhone), time: '07:30' } };
  }],
  ['GET', /^\/patients\/lookup\?phone=(.*)$/, async m => {
    const d = decodeURIComponent(m[1]).replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(d)) return { patients: [] };
    const { patients } = await call(`/api/patients/lookup?phone=${d}`);
    return { patients: patients.map(p => ({ id: p.id, name: p.name, age: p.age, lastPrescription: { medicines: medicines({ id: p.id, plan: { medicines: p.lastPrescription.medicines } }), approvedAt: iso(p.lastPrescription.approvedAt) } })) };
  }],
  ['GET', /^\/patients\/([\w~-]+)$/, async m => {
    const s = await state(true), p = s.patients.find(x => x.id === m[1]);
    if (!p) throw new Error('We could not find this patient.');
    const { calls } = await call(`/api/calls?pid=${encodeURIComponent(p.id)}&limit=20`);
    return { patient: patientOut(s, p), adherence7d: adherence(s, p), doses: doses(s, p), nextCall: nextCall(s, p),
      flags: flags(s).filter(f => f.pid === p.id), questions: questions(s).filter(q => q.pid === p.id), calls: calls.map(c => mapCall(c, p.name, false)) };
  }],
  ['POST', /^\/prescriptions$/, async (m, b) => {
    const phone = b.phone.replace(/\D/g, '').slice(-10);
    const r = await call('/api/prescriptions', { method: 'POST', body: rxBody({
      name: b.name, age: b.age, phone, lang: CODE[b.language] ?? (['ta', 'hi', 'en'].includes(b.lang) ? b.lang : 'ask'), // no language chosen: the first call asks gender: b.gender === 'M' ? 'M' : 'F',
      guardians: b.guardians.map(g => ({ name: g.name, relation: g.relation, phone: g.phone.startsWith('+91') ? g.phone.slice(3) : g.phone, channel: g.channel, email: g.email, timeZone: g.timeZone })),
      consent: { visit: Boolean(b.consent?.visit), limits: [] }, hearingMode: Boolean(b.hearingMode), diagnosis: b.diagnosis, advice: b.advice, followUp: b.followUp,
    }, b.medicines.map(medIn), String(b.warnings ?? '').split(/[,;]/).map(w => w.trim()).filter(Boolean), { transcript: b.transcript ?? '' }) });
    dirty();
    const channel = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'email' };
    // WhatsApp and email are not sent by the server yet: everyone gets SMS for now (docs/api-backend.md).
    const dropped = b.guardians.some(g => g.channel !== 'sms') ? ['WhatsApp and email alerts (guardians get SMS for now)'] : [];
    return { id: r.pid ?? phone, name: b.name, explainCallAt: iso(r.explainAt), dropped,
      sent: { patient: r.replaced ? `Updated ${b.name}'s prescription` : `${b.name}'s calls are booked`, pharmacy: null,
        guardians: b.guardians.map((g, i) => `${g.name} (${g.relation || 'family'}) by ${channel[g.channel] ?? 'SMS'}${i === 0 && r.family?.status ? `: family link ${r.family.status}` : ''}`) } };
  }],
  ['POST', /^\/prescriptions\/([\w-]+)\/change$/, async (m, b) => {
    const s = await state(true), p = s.patients.find(x => x.id === m[1]), c = course(p);
    if (b.change === 'stop_all') { await call(`/api/patients/${p.id}/calls`, { method: 'POST', body: { enabled: false } }); dirty(); return { ok: true }; }
    const left = x => (x.days ? Math.max(1, x.days - c.dayNo + 1) : 0);
    const meds = medicines(p).filter(x => b.change !== 'stop' || x.id !== b.medicineId).map(x => ({ ...x, days: b.change === 'renew' ? left(x) + Number(b.days || 30) : left(x) || x.days }));
    if (!meds.length) { await call(`/api/patients/${p.id}/calls`, { method: 'POST', body: { enabled: false } }); dirty(); return { ok: true }; }
    await call('/api/prescriptions', { method: 'POST', body: rxBody({ id: p.id, name: p.name, age: p.age, phone: String(p.phone).slice(-10), lang: p.lang, gender: p.gender, guardians: p.guardians, family: p.family,
      consent: { visit: true, limits: p.consent?.limits ?? [] }, hearingMode: p.hearingMode, diagnosis: p.diagnosis, advice: p.advice, followUp: p.followUp, town: p.town, conditions: p.conditions },
    meds.map(medIn), p.plan.warnings, { explainCall: false }) });
    dirty();
    return { ok: true };
  }],
  // The server's AI reading of a dictation: { patient, medicines, warnings, source }; 503 when no AI is set.
  ['POST', /^\/parse$/, (m, b) => call('/api/parse', { method: 'POST', body: { text: b.text } })],
  ['POST', /^\/flags\/([\w-]+)\/handle$/, async (m, b) => { const r = await call(`/api/alerts/${m[1]}/handle`, { method: 'POST', body: { note: b.note } }); dirty(); return r; }],
  ['POST', /^\/flags\/([\w-]+)\/seen$/, async m => { const r = await call(`/api/alerts/${m[1]}/seen`, { method: 'POST', body: {} }); dirty(); return r; }],
  ['POST', /^\/questions\/([\w-]+)\/translate$/, async (m, b) => {
    const r = await call('/api/tickets/answer', { method: 'POST', body: { id: m[1], answer: b.text } });
    // The server translates into the patient's language, or falls back to English without an AI key: report which.
    return { spoken: r.said.text, back: r.said.en, langCode: r.said.lang, lang: LANG_EN[r.said.lang] ?? r.said.lang, note: r.said.lang === 'en' && r.said.source ? 'No translation was available, so the call will speak your words in English.' : '' };
  }],
  ['POST', /^\/questions\/([\w-]+)\/answer$/, async (m, b) => {
    if (b.action) await call('/api/tickets/answer', { method: 'POST', body: { id: m[1] } }); // handled in clinic or by the doctor's own call
    else await call('/api/tickets/answer', { method: 'POST', body: { id: m[1], answer: b.doctorText, approved: true, said: { text: b.spoken, en: b.back, lang: b.langCode ?? CODE[b.lang] ?? 'en' } } });
    dirty();
    return { ok: true };
  }],
  ['GET', /^\/saved-answers$/, async () => { const r = await call('/api/saved-answers'); return r.answers ?? r.savedAnswers ?? r; }],
  ['POST', /^\/saved-answers$/, (m, b) => call('/api/saved-answers', { method: 'POST', body: { title: b.title, text: b.text } })],
  ['GET', /^\/calls(\?.*)?$/, async m => {
    const q = new URLSearchParams(m[1] ?? ''), qs = new URLSearchParams({ limit: '100', ...(q.get('q') && { q: q.get('q') }) });
    const { calls } = await call(`/api/calls?${qs}`);
    return calls.map(c => mapCall(c, c.patientName, false)).filter(c => (!q.get('language') || c.language === q.get('language'))
      && (!q.get('result') || c.result === q.get('result')) && (!q.get('outcome') || c.outcomes.includes(q.get('outcome'))));
  }],
  ['GET', /^\/calls\/([\w-]+)$/, async m => { const c = await call(`/api/calls/${m[1]}`); return mapCall(c, c.patientName || nameOf(await state(), c.pid), true); }],
  ['GET', /^\/settings$/, async () => {
    const s = await state(true), st = s.settings;
    return { doctor: { name: st.doctorName || 'Dr. Meena', clinic: st.clinicName || '' }, doctorPhone: st.doctorPhone ?? '', pharmacies: [], summary: { on: Boolean(st.doctorPhone), time: '07:30' },
      intro: st.introAt ? { at: iso(st.introAt) } : null, defaults: { callTimes: { ...SLOT_TIME } }, replyWithinHours: st.replyWithinHours ?? 8, covering: st.covering ?? null,
      voice: { choice: s.config.voiceFirst ?? null, available: s.config.voices ?? {} }, noise: { on: Boolean(s.config.noiseFilter), ...(s.config.noise ?? {}) } };
  }],
  ['PUT', /^\/settings$/, async (m, b) => {
    await call('/api/settings', { method: 'POST', body: { ...(b.doctor && { doctorName: b.doctor.name, ...('clinic' in b.doctor && { clinicName: b.doctor.clinic }) }), ...('doctorPhone' in b && { doctorPhone: b.doctorPhone }),
      ...('replyWithinHours' in b && { replyWithinHours: b.replyWithinHours }), ...('covering' in b && { covering: b.covering }), ...(b.voice && { voice: b.voice }), ...(b.noise && { noise: b.noise }) } });
    dirty(); return { ok: true };
  }],
  ['POST', /^\/intro$/, async (m, wav) => {
    const r = await fetch('/api/intro', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'The recording was not saved.');
    return j;
  }],
  ['DELETE', /^\/intro$/, () => call('/api/intro', { method: 'DELETE' })],
  ['POST', /^\/summary\/send$/, () => call('/api/summary/send', { method: 'POST', body: {} })],

  // ----- family: the server's private link view (/api/family/:token) -----
  ['GET', /^\/family\/([\w-]+)$/, async m => familyOut(await call(`/api/family/${await tokenFor(m[1])}`))],
  ['POST', /^\/family\/([\w-]+)\/question$/, async (m, b) => call(`/api/family/${await tokenFor(m[1])}/question`, { method: 'POST', body: { question: b.question } })],
  ['POST', /^\/family\/([\w-]+)\/given$/, () => { throw new Error(GAPS.familyGiven); }],

  // ----- pharmacy: dispensing; a substitute changes how calls describe the tablet -----
  ['GET', /^\/pharmacy(\?.*)?$/, async m => {
    const q = new URLSearchParams(m[1] ?? '').get('q') ?? '';
    const [{ prescriptions }, s] = await Promise.all([call(`/api/pharmacy${q ? `?q=${encodeURIComponent(q)}` : ''}`), state()]);
    return prescriptions.map(x => {
      const p = s.patients.find(y => y.id === x.pid) ?? { id: x.pid, savedAt: x.savedAt, plan: { medicines: x.medicines } };
      return { id: x.pid, name: x.name, age: p.age ?? '', phone: `+91${String(x.phone).slice(-10)}`, pharmacy: { name: 'Clinic pharmacy', state: pharmacyState({ plan: { medicines: x.medicines } }) },
        approvedAt: iso(x.savedAt), course: course(p), medicines: medicines({ id: x.pid, plan: { medicines: x.medicines } }) };
    });
  }],
  ['PATCH', /^\/pharmacy\/([\w-]+)\/([\w-]+)$/, async (m, b) => { const r = await call(`/api/patients/${m[1]}/medicines/${m[2]}/dispense`, { method: 'POST', body: b }); dirty(); return r; }],

  // ----- reports -----
  ['GET', /^\/reports$/, async () => (await state(true)).reports.map(r => ({ id: r.id, title: r.title, type: r.type, patient: { name: r.patient }, department: r.department, at: iso(r.at), call: r.call }))],
  ['POST', /^\/reports\/draft$/, async (m, b) => { const r = await call('/api/reports/draft', { method: 'POST', body: { text: b.text, type: b.type } }); return { report: r.report, source: r.report.source, suggestions: r.suggestions }; }],
  ['POST', /^\/reports$/, async (m, b) => {
    const r = await call('/api/reports', { method: 'POST', body: { ...b, patient: { ...b.patient, phone: String(b.patient?.phone ?? '').replace(/\D/g, '').slice(-10) } } });
    return { ...b, id: r.id, link: r.link, pid: r.pid, sent: (r.sms ?? []).map(x => `SMS to ${x.to}: ${x.status}${x.error ? ` (${x.error})` : ''}`) };
  }],
  ['GET', /^\/reports\/([\w-]+)$/, async m => { const r = await call(`/api/reports/${m[1]}`); return { ...r, at: iso(r.at) }; }],
  ['POST', /^\/reports\/([\w-]+)\/call$/, async (m, b) => {
    if (b.approved) return call(`/api/reports/${m[1]}/call`, { method: 'POST', body: { approved: true, summary: b.summary, said: { text: b.spoken, en: b.back, lang: b.langCode ?? 'en' } } });
    const { said } = await call(`/api/reports/${m[1]}/call`, { method: 'POST', body: { summary: b.summary } });
    return { spoken: said.text, back: said.en, langCode: said.lang, lang: LANG_EN[said.lang] ?? said.lang, note: said.lang === 'en' && said.source ? 'No translation was available, so the call will read the summary in English.' : '' };
  }],
];

// A doctor previewing a patient's family view passes the patient id; a guardian's link passes the token.
const tokens = {};
async function tokenFor(key) {
  if (!/^\d{10}(?:-\d{1,2})?$/.test(key)) return key;
  tokens[key] ??= (await call(`/api/patients/${key}/family-link`, { method: 'POST', body: {} })).token;
  return tokens[key];
}
const FAM_STATE = { taken: 'taken', partial: 'taken', missed: 'missed', unclear: 'unclear', double: 'double', calling: 'calling', due: 'due', before_start: 'before_start', no_call: 'no_call' };
function familyOut(f) {
  // "No family updates": the server sends danger alerts only, with no tablets, week or questions.
  const lim = Boolean(f.limited);
  return {
    patient: { name: f.patient.name, doctor: f.patient.doctor, language: LANG_EN[f.patient.lang] ?? '', relation: f.patient.relation, day: f.patient.day, days: f.patient.days, explained: TEACH[f.patient.explained] ?? 'booked', limited: lim },
    today: { date: f.today?.date ?? ymd(Date.now()), slots: (f.today?.slots ?? []).map(s => ({ slot: s.slot, time: s.time && /^\d{2}:\d{2}$/.test(s.time) ? s.time : SLOT_TIME[s.slot], state: FAM_STATE[s.state] ?? 'due',
      outcome: s.by === 'family' && s.state === 'taken' ? 'family_confirmed' : DOSE[s.state] ?? 'scheduled', note: (s.said ?? []).join(' · '),
      meds: s.meds.map(x => ({ name: x.name, strength: x.strength, colour: x.colour || 'white', shape: x.shape || 'round', food: x.food, status: x.status ? MED[x.status] ?? 'unclear' : 'scheduled' })) })) },
    nextCall: null,
    week: (f.week ?? []).flatMap(d => Object.entries(d.slots).filter(([, st]) => st).map(([slot, st]) => ({ date: d.date, slot, outcome: DOSE[st] ?? 'unclear' }))),
    adherence: f.adherence,
    alerts: (f.alerts ?? []).map(a => ({ kind: (a.text || a.flag).replace(/^./, c => c.toUpperCase()), told: a.flag === 'missed' ? '' : 'CareRing told them: go to hospital now, or call 108 now.', at: iso(a.at) })),
    questions: (f.questions ?? []).map(q => ({ question: q.question, from: q.from, status: q.status === 'open' ? 'waiting' : q.status === 'told' ? 'called_back' : 'answered', answer: q.answer, at: iso(q.at) })),
    plan: (f.plan ?? []).map(x => ({ ...x, colour: x.colour || 'white', shape: x.shape || 'round', sos: x.sos ?? (x.times?.length ? null : {}) })), warnings: f.warnings ?? '', advice: f.advice ?? '', followUp: f.followUp ?? '',
    can: { given: false, ask: !lim },
  };
}

export async function handle(method, path, body) {
  for (const [verb, re, fn] of ROUTES) {
    const m = verb === method && path.match(re);
    if (m) return fn(m, body ?? {});
  }
  throw new Error(`The server does not offer this yet: ${method} ${path}`);
}
