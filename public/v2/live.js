// Live mode: the v2 screens on the backend that exists today (server.js on main). It answers the same
// routes as mock.js (docs/api-contract.md) by calling /api/state, /api/prescriptions, /api/tickets/answer,
// /api/patients/:id/calls and /api/settings, and translating the shapes both ways.
// Where the backend has nothing yet, the adapter says so (see GAPS) instead of pretending.
import { LANG_EN, FLAG_EN, ALERT_EN } from '../core.js';
import { signOut } from './session.js';

const DAY = 86_400_000, IST = 'Asia/Kolkata';
const ymd = t => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date(t));
const iso = t => new Date(t).toISOString();
const CODE = { Tamil: 'ta', Hindi: 'hi', English: 'en' };
const SLOT_TIME = { morning: '08:00', afternoon: '14:00', night: '21:00' };
const TAKEN = ['took', 'took_after_help', 'family_confirmed', 'given_by_guardian'];
// backend per-tablet / per-call words -> workflow §9 words
const MED = { taken: 'took', helped: 'took_after_help', not_taken: 'not_yet', missed: 'missed', unclear: 'unclear', double: 'double_dose', out: 'missed' };
const DOSE = { taken: 'took', partial: 'took_after_help', missed: 'missed', unclear: 'unclear', double: 'double_dose' };
const TEACH = { passed: 'done', partly: 'unsure', 'no answer': 'not_answered', pending: 'booked' };
export const GAPS = {
  handleFlags: 'Marking a red flag handled is not on the server yet.',
  savedAnswers: 'Saved answers are kept in this browser until the server stores them.',
  answerLanguage: 'The call back is in the patient\'s own language.',
  identity: 'The server does not record who answered yet.',
  pharmacy: 'The pharmacy step is not on the server yet.',
  familyGiven: '"I gave these myself" is not on the server yet. Tell the clinic, or let the next call confirm it.',
  settingsMore: 'Not on the server yet: calls do not use these settings.',
};
export const can = feature => !(feature in GAPS) || feature === 'savedAnswers';

async function call(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { signOut(); location.hash = '#/login/doctor'; throw new Error('Please sign in with the clinic PIN.'); } // the PIN cookie is missing or expired
  if (!r.ok) throw new Error(j.error || `The server answered ${r.status}. Try again.`);
  return j;
}
let cache = null, cacheAt = 0;
const state = async (fresh = false) => { if (fresh || !cache || Date.now() - cacheAt > 3000) { cache = await call('/api/state'); cacheAt = Date.now(); } return cache; };

// ---------- shape translation ----------
const longest = p => Math.max(1, ...p.plan.medicines.map(m => m.days || 0));
function course(p, now = Date.now()) {
  const days = longest(p), start = p.savedAt ?? now, dayNo = Math.min(days, Math.floor((now - start) / DAY) + 1);
  return { start: ymd(start), days, dayNo, ends: ymd(start + (days - 1) * DAY), status: now >= start + days * DAY ? 'completed' : days > 14 && days - dayNo <= 7 ? 'ending_soon' : 'active' };
}
const mid = (p, name) => `${p.id}~${name}`;
const medicines = p => p.plan.medicines.map(m => ({ id: mid(p, m.name), brand: m.name, generic: '', strength: m.strength, colour: m.colour || 'white', shape: m.shape || 'round',
  qty: 1, times: m.times, food: m.food, days: m.days, sos: m.times.length ? null : { maxPerDay: '', reason: '' }, critical: false, dispense: null })); // no pharmacy step on the server
const guardians = p => (p.family?.phone ? [{ id: `${p.id}-family`, name: p.family.name, relation: p.family.relation, phone: p.family.phone.startsWith('+') ? p.family.phone : `+91${p.family.phone}`,
  channel: 'sms', timeZone: p.family.phone.startsWith('+') && !p.family.phone.startsWith('+91') ? '' : IST, status: p.familyToken ? 'invited' : 'not_invited' }] : []);
function doses(s, p) {
  return s.doses.filter(d => d.pid === p.id).map((d, i) => {
    const tablets = (d.meds ?? []).map(m => ({ mid: mid(p, m.name), status: d.by === 'family' && m.status === 'taken' ? 'family_confirmed' : MED[m.status] ?? 'unclear' }));
    const outcome = d.by === 'family' && d.status === 'taken' ? 'family_confirmed' : DOSE[d.status] ?? 'unclear';
    return { id: `${p.id}-${d.at}-${i}`, pid: p.id, date: ymd(d.at), slot: d.slot, time: SLOT_TIME[d.slot], tablets, outcome, note: (d.said ?? []).join(' · ') || undefined, callId: d.callId };
  }).filter(d => d.date >= ymd(Date.now() - 6 * DAY));
}
function adherence(s, p) {
  const ts = doses(s, p).flatMap(d => d.tablets);
  return ts.length ? Math.round((100 * ts.filter(t => TAKEN.includes(t.status)).length) / ts.length) : null;
}
function nextCall(s, p) {
  const j = s.jobs.filter(x => x.pid === p.id && ['pending', 'due'].includes(x.status)).sort((a, b) => a.at - b.at)[0];
  return j ? { when: ymd(j.at) === ymd(Date.now()) ? 'today' : 'tomorrow', time: new Intl.DateTimeFormat('en-GB', { timeZone: IST, hour: '2-digit', minute: '2-digit' }).format(new Date(j.at)), at: iso(j.at) } : null;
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
  return /not answered|no answer/.test(o) ? 'not_answered' : /someone else|family/.test(o) ? 'answered_by_family' : /calling back|call back|busy|later/.test(o) ? 'busy_called_back' : /not to be called|stop|opt/.test(o) ? 'stopped_by_patient' : 'completed';
};
function mapCall(s, c, withTurns) {
  const p = s.patients.find(x => x.id === c.pid);
  const out = { id: c.id, pid: c.pid, patientName: p?.name ?? '?', type: c.type === 'doubt' ? 'answer' : c.type, slot: c.slot ?? undefined, startedAt: iso(c.at), language: LANG_EN[p?.lang] ?? '',
    attempt: /retry/i.test(c.title ?? '') ? 2 : 1, durationS: 0, identity: null, result: callResult(c), outcomes: callOutcomes(c), title: c.title, outcomeText: c.outcome };
  if (withTurns) {
    let k = 0;
    out.turns = (c.lines ?? []).filter(l => l.who !== 'system').map(l => ({ who: l.who === 'agent' ? 'agent' : l.who === 'family' ? 'family' : 'patient', text: l.text, en: l.en, intent: l.intent,
      tech: l.who === 'agent' && c.replyMs?.[k] != null ? { llm: '', tts: '', ms: c.replyMs[k++] } : undefined }));
    out.durationS = 0;
  }
  return out;
}
const callNear = (s, pid, at) => s.calls.filter(c => c.pid === pid && Math.abs(c.at - at) < 15 * 60_000)[0]?.id;
function flags(s) {
  return s.alerts.map(a => ({ id: `${a.pid}-${a.at}`, pid: a.pid, patientName: s.patients.find(p => p.id === a.pid)?.name ?? '?',
    kind: (ALERT_EN?.[a.flag] ?? FLAG_EN[a.flag] ?? 'danger sign').replace(/^./, c => c.toUpperCase()), quote: a.flag === 'missed' ? '' : a.text, translation: a.flag === 'missed' ? a.text : '',
    toldPatient: a.flag === 'missed' ? 'The family was told after the second call.' : 'Go to hospital now, or call 108 now. The doctor and family were told.', raisedAt: iso(a.at), callId: callNear(s, a.pid, a.at), status: 'new' }));
}
const REPLY_HOURS = 8; // shortcut: the server has no promised reply time yet; the UI shows 8 hours from the question
function questions(s) {
  return s.tickets.map(t => {
    const p = s.patients.find(x => x.id === t.pid), replyBy = t.at + REPLY_HOURS * 3600_000;
    const status = t.status === 'open' ? (Date.now() > replyBy ? 'overdue' : 'waiting') : t.status === 'told' ? 'called_back' : 'answered';
    return { id: t.id, pid: t.pid, patientName: p?.name ?? '?', askedBy: t.from === 'family' ? 'guardian' : 'patient', language: LANG_EN[p?.lang] ?? '', text: t.question, translation: '',
      askedAt: iso(t.at), replyBy: iso(replyBy), status, assignedTo: 'doctor', callId: callNear(s, t.pid, t.at),
      answer: t.answer ? { doctorText: t.answer.doctorText ?? t.answer.en, spoken: t.answer.text, back: t.answer.en, lang: LANG_EN[t.answer.lang] ?? t.answer.lang, at: iso(t.answeredAt ?? t.at) } : undefined };
  });
}
function patientOut(s, p) {
  return { id: p.id, name: p.name, age: p.age, gender: p.gender, language: LANG_EN[p.lang] ?? p.lang, phone: `+91${p.phone}`, town: '', sharedPhoneWith: [], conditions: '',
    warnings: (p.plan.warnings ?? []).join(', '), advice: '', consent: { visit: { at: iso(p.savedAt), by: p.doctor }, voice: p.optedOut ? 'withdrawn' : p.langConfirmed ? 'confirmed' : 'pending', limits: [] },
    hearingMode: false, guardians: guardians(p), pharmacy: null, medicines: medicines(p), callTimes: { ...SLOT_TIME }, course: course(p),
    delivery: { sms: null, explainCall: TEACH[p.teach] ?? 'booked' }, approvedAt: iso(p.savedAt ?? Date.now()), callsOff: Boolean(p.optedOut) };
}

// Re-save a prescription with changes (renew / stop one medicine): the backend replaces the plan and rebooks calls.
async function resave(p, plan) {
  return call('/api/prescriptions', { method: 'POST', body: { patient: { name: p.name, age: p.age, phone: p.phone, lang: p.lang, gender: p.gender, family: p.family }, plan, explainCall: false } });
}
const savedKey = 'carering.v2.saved';
const savedGet = () => { try { return JSON.parse(localStorage.getItem(savedKey)) ?? []; } catch { return []; } };

const ROUTES = [
  ['GET', /^\/dashboard$/, async () => {
    const s = await state(true), now = Date.now();
    const fl = flags(s).sort((a, b) => b.raisedAt.localeCompare(a.raisedAt)), qs = questions(s).sort((a, b) => a.askedAt.localeCompare(b.askedAt));
    const misses = [], unsure = [], ending = [];
    for (const p of s.patients) {
      const c = course(p, now);
      if (c.status === 'completed') continue;
      const ds = doses(s, p), last2 = ds.slice(-2);
      if (last2.length === 2 && last2.every(d => d.outcome === 'missed')) misses.push({ id: p.id, name: p.name, detail: 'Two missed tablet times in a row' });
      if (['partly', 'no answer'].includes(p.teach)) unsure.push({ id: p.id, name: p.name, detail: p.teach === 'partly' ? 'Could not say back how to take a tablet' : 'Did not answer the explain call' });
      if (c.status === 'ending_soon') ending.push({ id: p.id, name: p.name, detail: `Day ${c.dayNo} of ${c.days}`, ends: c.ends });
    }
    const roster = s.patients.map(p => {
      const last = s.calls.find(c => c.pid === p.id);
      return { ...patientOut(s, p), adherence7d: adherence(s, p), lastCall: last ? { outcomes: callOutcomes(last) } : null, nextCall: nextCall(s, p) };
    });
    const ad = roster.filter(r => r.course.status !== 'completed' && r.adherence7d != null).map(r => r.adherence7d);
    return { day: ymd(now), flags: fl, questions: qs, attention: { misses, unsure, ending }, roster,
      stats: { flags: fl.length, questions: qs.filter(q => ['waiting', 'overdue'].includes(q.status)).length, attention: new Set([...misses, ...unsure, ...ending].map(a => a.id)).size, adherence7d: ad.length ? Math.round(ad.reduce((a, b) => a + b, 0) / ad.length) : null },
      summary: { on: Boolean(s.settings.doctorPhone), time: '07:30' } };
  }],
  ['GET', /^\/patients\/lookup\?phone=(.*)$/, async m => {
    const s = await state(), d = decodeURIComponent(m[1]).replace(/\D/g, '').slice(-10);
    return { patients: s.patients.filter(p => p.id === d).map(p => ({ id: p.id, name: p.name, age: p.age, lastPrescription: { medicines: medicines(p), approvedAt: iso(p.savedAt) } })) };
  }],
  ['GET', /^\/patients\/([\w~-]+)$/, async m => {
    const s = await state(true), p = s.patients.find(x => x.id === m[1]);
    if (!p) throw new Error('We could not find this patient.');
    return { patient: patientOut(s, p), adherence7d: adherence(s, p), doses: doses(s, p), nextCall: nextCall(s, p),
      flags: flags(s).filter(f => f.pid === p.id), questions: questions(s).filter(q => q.pid === p.id), calls: s.calls.filter(c => c.pid === p.id).map(c => mapCall(s, c, false)) };
  }],
  ['POST', /^\/prescriptions$/, async (m, b) => {
    const g = b.guardians[0];
    const r = await call('/api/prescriptions', { method: 'POST', body: {
      patient: { name: b.name, age: b.age, phone: b.phone.replace(/\D/g, '').slice(-10), lang: CODE[b.language] ?? 'ta', gender: b.gender === 'M' ? 'M' : 'F',
        family: g ? { name: g.name, relation: g.relation, phone: g.phone.startsWith('+91') ? g.phone.slice(3) : g.phone } : {} },
      plan: { medicines: b.medicines.map(x => ({ name: x.brand, strength: x.strength, times: x.sos ? [] : x.times, food: x.food, days: x.days, colour: x.colour, shape: x.shape })),
        warnings: String(b.warnings ?? '').split(/[,;]/).map(w => w.trim()).filter(Boolean) },
      transcript: b.transcript ?? '' } });
    // What the server does not keep yet, said plainly on the confirmation screen.
    const dropped = [b.medicines.some(x => x.sos) && 'SOS limits', b.medicines.some(x => x.critical) && 'critical medicines', b.medicines.some(x => x.qty !== 1) && 'tablets per dose',
      b.guardians.length > 1 && `guardians after ${g.name}`, b.hearingMode && 'hearing-friendly calls', (b.advice || b.followUp || b.diagnosis) && 'diagnosis, advice and follow-up', b.pharmacy && 'the pharmacy copy'].filter(Boolean);
    cache = null;
    return { id: b.phone.replace(/\D/g, '').slice(-10), name: b.name, explainCallAt: r.explainAt ? iso(r.explainAt) : null, dropped,
      sent: { patient: r.replaced ? `Updated ${b.name}'s prescription` : `${b.name}'s calls are booked`, pharmacy: null,
        guardians: g ? [`${g.name} (${g.relation || 'family'}): ${r.sms?.status === 'not sent' ? 'SMS not sent' : 'SMS with the tablets'}${r.family?.status ? `, family link ${r.family.status}` : ''}`] : [] } };
  }],
  ['POST', /^\/prescriptions\/([\w-]+)\/change$/, async (m, b) => {
    const s = await state(true), p = s.patients.find(x => x.id === m[1]);
    const left = Math.max(1, course(p).days - course(p).dayNo + 1);
    if (b.change === 'stop_all') { await call(`/api/patients/${p.id}/calls`, { method: 'POST', body: { enabled: false } }); cache = null; return { ok: true }; }
    const meds = p.plan.medicines.filter(x => b.change !== 'stop' || mid(p, x.name) !== b.medicineId)
      .map(x => ({ ...x, days: b.change === 'renew' ? (x.days ? Math.max(1, x.days - course(p).dayNo + 1) : 0) + Number(b.days || 30) : x.days ? Math.max(1, x.days - course(p).dayNo + 1) : left }));
    if (!meds.length) { await call(`/api/patients/${p.id}/calls`, { method: 'POST', body: { enabled: false } }); cache = null; return { ok: true }; }
    await resave(p, { medicines: meds, warnings: p.plan.warnings });
    cache = null;
    return { ok: true };
  }],
  ['POST', /^\/flags\/(.+)\/handle$/, () => { throw new Error(GAPS.handleFlags); }],
  ['POST', /^\/questions\/([\w-]+)\/translate$/, async (m, b) => {
    const r = await call('/api/tickets/answer', { method: 'POST', body: { id: m[1], answer: b.text } });
    // The server translates into the patient's language, or falls back to English without an AI key: report which.
    return { spoken: r.said.text, back: r.said.en, langCode: r.said.lang, lang: LANG_EN[r.said.lang] ?? r.said.lang, note: r.said.lang === 'en' && r.said.source ? 'No translation was available, so the call will speak your words in English.' : '' };
  }],
  ['POST', /^\/questions\/([\w-]+)\/answer$/, async (m, b) => {
    if (b.action) await call('/api/tickets/answer', { method: 'POST', body: { id: m[1] } }); // marked answered: handled in clinic or by the doctor's own call
    else await call('/api/tickets/answer', { method: 'POST', body: { id: m[1], answer: b.doctorText, approved: true, said: { text: b.spoken, en: b.back, lang: b.langCode ?? CODE[b.lang] ?? 'en' } } });
    cache = null;
    return { ok: true };
  }],
  ['GET', /^\/saved-answers$/, () => savedGet()],
  ['POST', /^\/saved-answers$/, (m, b) => { const all = [...savedGet(), { id: `s${Date.now()}`, title: b.title, text: b.text }]; try { localStorage.setItem(savedKey, JSON.stringify(all)); } catch { /* not kept */ } return all.at(-1); }],
  ['GET', /^\/calls(\?.*)?$/, async m => {
    const s = await state(true), q = new URLSearchParams(m[1] ?? ''), t = (q.get('q') ?? '').toLowerCase();
    return s.calls.map(c => mapCall(s, c, false)).filter(c => (!t || c.patientName.toLowerCase().includes(t)) && (!q.get('language') || c.language === q.get('language'))
      && (!q.get('result') || c.result === q.get('result')) && (!q.get('outcome') || c.outcomes.includes(q.get('outcome'))));
  }],
  ['GET', /^\/calls\/([\w-]+)$/, async m => {
    const s = await state(), c = s.calls.find(x => x.id === m[1]) ?? (await state(true)).calls.find(x => x.id === m[1]);
    if (!c) throw new Error('This call is no longer in the recent list (the server keeps the latest 30).');
    return mapCall(cache, c, true);
  }],
  ['GET', /^\/settings$/, async () => {
    const s = await state(true);
    return { doctor: { name: s.settings.doctorName || 'Dr. Meena' }, doctorPhone: s.settings.doctorPhone ?? '', pharmacies: [], summary: { on: Boolean(s.settings.doctorPhone), time: '07:30' },
      intro: s.settings.introAt ? { at: iso(s.settings.introAt) } : null, defaults: { callTimes: { ...SLOT_TIME } } };
  }],
  ['PUT', /^\/settings$/, async (m, b) => {
    await call('/api/settings', { method: 'POST', body: { ...(b.doctor && { doctorName: b.doctor.name }), ...('doctorPhone' in b && { doctorPhone: b.doctorPhone }) } });
    cache = null; return { ok: true };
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

  ['GET', /^\/pharmacy(\?.*)?$/, () => { throw new Error(GAPS.pharmacy); }],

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
  if (!/^\d{10}$/.test(key)) return key;
  tokens[key] ??= (await call(`/api/patients/${key}/family-link`, { method: 'POST', body: {} })).token;
  return tokens[key];
}
const FAM_STATE = { taken: 'taken', partial: 'taken', missed: 'missed', unclear: 'unclear', double: 'double', calling: 'calling', due: 'due', before_start: 'before_start', no_call: 'no_call' };
function familyOut(f) {
  return {
    patient: { name: f.patient.name, doctor: f.patient.doctor, language: LANG_EN[f.patient.lang] ?? '', relation: f.patient.relation, day: f.patient.day, days: f.patient.days, explained: TEACH[f.patient.explained] ?? 'booked', limited: false },
    today: { date: f.today.date, slots: f.today.slots.map(s => ({ slot: s.slot, time: SLOT_TIME[s.slot], state: FAM_STATE[s.state] ?? 'due',
      outcome: s.by === 'family' && s.state === 'taken' ? 'family_confirmed' : DOSE[s.state] ?? 'scheduled', note: (s.said ?? []).join(' · '),
      meds: s.meds.map(x => ({ name: x.name, strength: x.strength, colour: x.colour || 'white', shape: x.shape || 'round', food: x.food, status: x.status ? MED[x.status] ?? 'unclear' : 'scheduled' })) })) },
    nextCall: null,
    week: f.week.flatMap(d => Object.entries(d.slots).filter(([, st]) => st).map(([slot, st]) => ({ date: d.date, slot, outcome: DOSE[st] ?? 'unclear' }))),
    adherence: f.adherence,
    alerts: f.alerts.map(a => ({ kind: (a.text || a.flag).replace(/^./, c => c.toUpperCase()), told: a.flag === 'missed' ? '' : 'CareRing told them: go to hospital now, or call 108 now.', at: iso(a.at) })),
    questions: f.questions.map(q => ({ question: q.question, from: q.from, status: q.status === 'open' ? 'waiting' : q.status === 'told' ? 'called_back' : 'answered', answer: q.answer, at: iso(q.at) })),
    plan: f.plan.map(x => ({ ...x, colour: x.colour || 'white', shape: x.shape || 'round', sos: x.times?.length ? null : {} })), warnings: '', advice: '', followUp: '',
    can: { given: false, ask: true },
  };
}

export async function handle(method, path, body) {
  for (const [verb, re, fn] of ROUTES) {
    const m = verb === method && path.match(re);
    if (m) return fn(m, body ?? {});
  }
  throw new Error(`The server does not offer this yet: ${method} ${path}`);
}
