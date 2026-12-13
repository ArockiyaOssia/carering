// Voice-to-report, offline: the medical word checker, the AI draft (stubbed), the offline fallback, saving,
// the share link and page, and the call that reads the summary to the patient. Run: npm test
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { checkTerms } from './public/medterms.js';

// The word checker: spoken spine levels are rewritten, close misspellings are offered, everyday words are left alone.
let c = checkTerms('MRI lumbar spine. At L for L five a diffuse disc bulge. L5 S1 disc desication. Patient on glycomed and telmisartin, hypertention.');
assert.match(c.text, /At L4-L5 a diffuse/);
assert.match(c.text, /L5-S1 disc/);
assert.deepEqual(c.suggestions.filter(s => !s.sure).map(s => `${s.heard}>${s.suggestion}`).sort(), ['disc desication>disc desiccation', 'glycomed>Glycomet', 'hypertention>hypertension', 'telmisartin>Telmisartan']);
c = checkTerms('X-ray left leg shows an oblique fracture of the middle third of the tibial shaft. The fourth day he came back.');
assert.deepEqual(c.suggestions, [], 'no false alarms on everyday words');
assert.equal(checkTerms('L for the patient').text, 'L for the patient', 'a spine level only in a spine sentence');

// The server, with the AI and SMS stubbed or off.
for (const k of Object.keys(process.env)) if (/^(TWILIO_|GROQ|CEREBRAS|GOOGLE|GEMINI|OPENROUTER|ANTHROPIC|EMERGENT|SUPABASE|PUBLIC_URL|RENDER)/.test(k)) delete process.env[k];
const dir = mkdtempSync(`${tmpdir()}/carering-reports-`);
Object.assign(process.env, { GROQ_KEY: 'g', SARVAM_API_KEY: '', CARERING_DB: `${dir}/db.json`, PORT: String(4100 + Math.floor(Math.random() * 800)) });
const realFetch = globalThis.fetch, asked = [];
let ai = 'up';
const REPORT = { type: 'radiology', title: 'MRI Lumbar Spine', patient_name: 'Saroja', age: 62, sex: 'F', sections: [{ heading: 'Findings', body: 'At L4-L5 a diffuse disc bulge.' }, { heading: 'Empty', body: '' }], results: [], impression: 'L4-L5 disc bulge.', advice: 'Physiotherapy.', corrections: [{ heard: 'glycomed', corrected: 'Glycomet', why: 'drug name' }, { heard: 'same', corrected: 'same', why: '' }], uncertain: [], patient_summary: 'The scan shows a bulging disc in the lower back.' };
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.startsWith('http://localhost')) return realFetch(url, init);
  if (url.startsWith('https://api.groq.com/')) {
    const body = JSON.parse(init.body);
    asked.push(body.messages);
    if (ai === 'down') return new Response('down', { status: 500 });
    const out = /translate a doctor's answer/.test(body.messages[0].content) ? { spoken: 'உங்க ஸ்கேன்ல முதுகு டிஸ்க் கொஞ்சம் வீங்கியிருக்கு.', english: 'Your scan shows the back disc is a little swollen.' } : REPORT;
    return Response.json({ choices: [{ message: { content: JSON.stringify(out) } }] });
  }
  return new Response('offline', { status: 503 });
};
const { db } = await import('./store.js');
await import('./server.js');
const base = `http://localhost:${process.env.PORT}`;
const api = async (path, body) => { const r = await fetch(base + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text()]; };
for (let i = 0; i < 50; i++) { try { await realFetch(`${base}/api/config`); break; } catch { await new Promise(r => setTimeout(r, 50)); } }

// Draft with the AI: the spine fix comes first in the corrections, model junk is dropped, hints reach the model.
let [st, d] = await api('/api/reports/draft', { text: 'MRI lumbar spine. At L for L five a diffuse disc bulge. Patient on glycomed.', type: 'radiology' });
assert.equal(st, 200);
assert.equal(d.report.title, 'MRI Lumbar Spine');
assert.deepEqual(d.report.sections.map(s => s.heading), ['Findings'], 'empty sections dropped');
assert.deepEqual(d.report.corrections.map(x => x.corrected), ['L4-L5', 'Glycomet'], 'spine fix first, no-op correction dropped');
assert.match(asked[0].at(-1).content, /At L4-L5 a diffuse/);
assert.match(asked[0].at(-1).content, /"glycomed" may be "Glycomet"/);
assert.match(asked[0][0].content, /The doctor chose: radiology/);
// Draft with the AI down: the dictation is laid out as findings and impression, nothing lost.
ai = 'down';
[st, d] = await api('/api/reports/draft', { text: 'Chest X-ray PA view. Clear lung fields. Impression: normal study.' });
assert.equal(d.report.source, 'offline rules');
assert.deepEqual([d.report.sections[0].body, d.report.impression], ['Chest X-ray PA view. Clear lung fields.', 'normal study.']);
assert.equal((await api('/api/reports/draft', { text: ' ' }))[0], 400);
ai = 'up';

// Saving: checked input, a long random id that is the share link, and the public copy without the number.
assert.equal((await api('/api/reports', { ...d.report, patient: { name: 'A', phone: '12345' } }))[0], 400);
assert.equal((await api('/api/reports', { title: 'x', sections: [] }))[0], 400);
const draft = { ...d.report, patient: { name: 'Saroja', age: 62, sex: 'F', phone: '9876543210' }, doctor: 'Dr. Meena', department: 'Radiology', dictation: 'raw words', patientSummary: 'Your chest X-ray is normal.' };
let [, saved] = await api('/api/reports', draft);
assert.match(saved.id, /^[\w-]{16}$/);
assert.equal(saved.link, `${base}/r/${saved.id}`);
assert.equal(saved.pid, null, 'not a CareRing patient yet');
assert.equal(saved.sms[0].status, 'not sent', 'no SMS keys: listed, not sent');
let [, pub] = await api(`/api/reports/${saved.id}`);
assert.equal(pub.title, 'Medical report', 'no kind given and the AI down: a plain medical report');
assert.deepEqual(pub.patient, { name: 'Saroja', age: 62, sex: 'F' });
assert.equal(pub.dictation, undefined);
assert.equal(pub.department, 'Radiology');
assert.match((await api(`/r/${saved.id}`))[1], /\/v2\/main\.js/); // the shared link opens the v2 app, which shows the report
assert.equal((await api('/api/reports/AAAAAAAAAAAAAAAA'))[0], 404);
assert.equal((await api(`/api/reports/${saved.id}/call`, {}))[0], 400, 'calls only for patients in CareRing');
const [, state] = await api('/api/state');
assert.equal(state.reports[0].id, saved.id);

// A CareRing patient: the family gets the link too, and the doctor can phone the summary in Tamil.
db.patients.unshift({ id: '9876543211', phone: '9876543211', name: 'Saroja', lang: 'ta', gender: 'F', doctor: 'Dr. Meena', family: { name: 'Ravi', phone: '9876543212' }, plan: { medicines: [], warnings: [] } });
[, saved] = await api('/api/reports', { ...draft, patient: { ...draft.patient, phone: '9876543211' } });
assert.equal(saved.pid, '9876543211');
assert.deepEqual(saved.sms.map(s => s.to), ['9876543211', '9876543212']);
const [, step1] = await api(`/api/reports/${saved.id}/call`, { summary: 'Your scan shows a small bulging disc. Do the exercises.' });
assert.equal(step1.said.lang, 'ta');
assert.match(step1.said.text, /ஸ்கேன்/);
assert.deepEqual((await api(`/api/reports/${saved.id}/call`, { approved: true, summary: 'Your scan shows a small bulging disc. Do the exercises.', said: step1.said }))[1], { ok: true });
const job = db.jobs.find(j => j.report === saved.id);
assert.ok(job && job.type === 'answer' && job.answer.report && job.answer.lang === 'ta' && job.answer.text === step1.said.text);
assert.equal(db.reports.find(r => r.id === saved.id).patientSummary, 'Your scan shows a small bulging disc. Do the exercises.');

// The call itself: "the doctor asked me to tell you about your report", the summary, then doubts; a missed call tells the family.
const { startCall, step, noAnswer } = await import('./public/flows.js');
const s = startCall({ type: 'answer', p: db.patients[0], answer: job.answer });
const out = step(s, { type: 'start' });
assert.match(out.say.map(x => x.text).join(' '), /ரிப்போர்ட்/);
assert.ok(out.say.some(x => x.text === step1.said.text));
assert.match(noAnswer(s).effects[0].text, /call about their report/);
console.log('report checks passed');
process.exit(0);
