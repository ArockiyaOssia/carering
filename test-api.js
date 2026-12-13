// The backend gaps the v2 frontend listed (docs/api-contract.md): prescription fields, shared phones, red-flag
// handling, saved answers, the call history, care settings, pharmacy dispensing, reply times, sign-in redirect.
// Offline: no AI, SMS or phone keys. Run: npm test
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

for (const k of Object.keys(process.env)) if (/^(TWILIO_|PLIVO_|GROQ|CEREBRAS|GOOGLE|GEMINI|OPENROUTER|ANTHROPIC|EMERGENT|SUPABASE|PUBLIC_URL|RENDER|CLINIC_PIN|SARVAM|ELEVENLABS|CARTESIA|DEEPGRAM|AIC_)/.test(k)) delete process.env[k];
const dir = mkdtempSync(`${tmpdir()}/carering-api-`);
Object.assign(process.env, { CARERING_DB: `${dir}/db.json`, PORT: String(4900 + Math.floor(Math.random() * 800)) });
const store = await import('./store.js');
await import('./server.js');
const base = `http://localhost:${process.env.PORT}`;
const api = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
  const r = await fetch(base + path, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  return [r.status, await r.json()];
};
for (let i = 0; i < 50; i++) { try { await fetch(`${base}/api/config`); break; } catch { await new Promise(r => setTimeout(r, 50)); } }

// 1. A prescription with the new fields: guardians abroad, half tablets, an SOS tablet, a critical one, consent.
const rx = (over = {}) => ({
  patient: {
    name: 'Saroja', age: 68, phone: '9876500001', lang: 'ta', gender: 'F', town: 'Madurai', diagnosis: 'Type 2 diabetes', advice: 'Walk 20 minutes', followUp: '20 Dec', hearingMode: true,
    guardians: [{ name: 'Karthik', relation: 'son', phone: '+971501234567', channel: 'whatsapp', timeZone: 'Asia/Dubai' }, { name: 'Priya', relation: 'daughter', phone: '9876500002', timeZone: 'Mars/Base' }, { name: 'X', phone: 'bad' }],
    consent: { visit: true, limits: ['no_family_updates', 'junk'] },
    ...over,
  },
  plan: {
    medicines: [
      { name: 'Glycomet', strength: '500 mg', times: ['morning', 'night'], food: 'after', days: 30, colour: 'white', shape: 'round', qty: 0.5, critical: true },
      { name: 'Dolo', strength: '650 mg', times: ['night'], food: 'any', days: 5, colour: 'white', sos: { maxPerDay: 3, reason: 'fever' } },
      { name: 'Telma', strength: '40 mg', times: ['morning'], food: 'any', days: 90, colour: 'yellow', qty: 7 },
    ],
    warnings: ['giddiness'],
  },
  explainCall: false,
});
let [st, out] = await api('/api/prescriptions', rx());
assert.equal(st, 200, JSON.stringify(out));
const saroja = store.patient('9876500001');
assert.deepEqual(saroja.guardians.map(g => [g.name, g.phone, g.channel, g.timeZone]), [['Karthik', '+971501234567', 'whatsapp', 'Asia/Dubai'], ['Priya', '9876500002', 'sms', 'Asia/Kolkata']], 'two valid guardians, bad zone and bad phone dropped');
assert.equal(saroja.family.phone, '+971501234567', 'the first guardian is also the old family contact');
assert.deepEqual(saroja.consent.limits, ['no_family_updates']);
assert.ok(saroja.consent.visit?.at && saroja.consent.voice === 'pending');
assert.ok(saroja.hearingMode && saroja.diagnosis === 'Type 2 diabetes' && saroja.followUp === '20 Dec');
const [gly, dolo, telma] = saroja.plan.medicines;
assert.deepEqual([gly.id, gly.qty, gly.critical, dolo.times, dolo.sos, telma.qty], ['m1', 0.5, true, [], { maxPerDay: 3, reason: 'fever' }, 7]);
assert.ok(store.db.jobs.some(j => j.pid === saroja.id && j.slot === 'night'), 'night still called for Glycomet; the SOS Dolo never books a call by itself');
// The patient asked that the family not get updates: the plan text is not sent, a danger alert still is.
assert.ok(!store.db.messages.some(m => m.pid === saroja.id && m.status !== 'not sent' && m.kind === 'family'), 'no family update');

// The family view respects "no family updates": danger alerts only, no tablets.
let fv = store.familyView(store.patient('9876500001'));
assert.ok(fv.limited && fv.today === null && fv.plan.length === 0);
// A question about something else is not "which tablet" (it goes to the model, then the doctor).
const core = await import('./public/core.js');
assert.ok(!core.signals('BP அதிகமா இருந்தா என்ன பண்ணனும்?').which && core.signals('இப்ப நான் என்ன மாத்தறது பண்ணனும்?').which);

// 2. A second patient on the same phone gets "<phone>-2"; the lookup shows both; re-saving keeps each one.
[st, out] = await api('/api/prescriptions', rx({ name: 'Raman', gender: 'M', guardians: [] }));
assert.equal(out.pid, '9876500001-2');
assert.deepEqual(out.sharedPhoneWith, [{ id: '9876500001', name: 'Saroja' }]);
[st, out] = await api('/api/patients/lookup?phone=9876500001');
assert.deepEqual(out.patients.map(p => p.id).sort(), ['9876500001', '9876500001-2']);
[st, out] = await api('/api/prescriptions', rx({ name: 'raman ', gender: 'M' }));
assert.equal(out.pid, '9876500001-2', 'same name on the same phone: the same patient');
assert.equal((await api('/api/patients/lookup?phone=12'))[0], 400);

// 3. Red flags: new -> seen -> handled with a note; a critical tablet missed once alerts the doctor.
await store.recordCall({ pid: saroja.id, type: 'dose', slot: 'morning', title: 't', lines: [], outcome: 'RED FLAG', effects: [{ kind: 'alert', flag: 'chest', text: 'nenju vali' }], channel: 'phone', durationS: 42, identity: 'patient' });
assert.ok(store.db.messages.some(m => m.pid === saroja.id && m.kind === 'family' && /alert/.test(m.text) && m.to === '+971501234567'), 'danger alerts reach the family even with no_family_updates');
let [, state] = await api('/api/state');
const alert = state.alerts.find(a => a.pid === saroja.id);
assert.ok(alert.id && alert.status === 'new');
assert.equal((await api(`/api/alerts/${alert.id}/handle`, { note: '' }))[0], 400, 'a note is required');
[st, out] = await api(`/api/alerts/${alert.id}/seen`, {});
assert.equal(out.status, 'seen');
[st, out] = await api(`/api/alerts/${alert.id}/handle`, { note: 'Called her; went to GH' });
assert.ok(out.status === 'handled' && out.note === 'Called her; went to GH' && out.handledAt);
assert.equal((await api('/api/alerts/zzzzzz/seen', {}))[0], 404);
await store.recordCall({ pid: saroja.id, type: 'dose', slot: 'morning', retry: true, title: 't', lines: [], outcome: 'missed', effects: [{ kind: 'dose', status: 'missed', meds: [{ name: 'Glycomet', status: 'not_taken' }, { name: 'Telma', status: 'not_taken' }] }], channel: 'phone' });
assert.ok(store.db.alerts.some(a => a.pid === saroja.id && /Glycomet \(critical\)/.test(a.text)), 'a critical tablet missed once: red flag');

// 4. Calls: duration, who answered, attempt; the history pages past the latest 30.
for (let i = 0; i < 40; i++) await store.recordCall({ pid: '9876500001-2', type: 'dose', slot: 'night', title: `n${i}`, lines: [{ who: 'agent', text: 'hi' }], outcome: 'taken', effects: [], channel: 'test' });
[st, out] = await api('/api/calls?limit=25');
assert.ok(out.calls.length === 25 && out.more && !out.calls[0].lines && /raman/i.test(out.calls[0].patientName));
const page2 = (await api(`/api/calls?limit=25&before=${out.next}`))[1];
assert.ok(page2.calls.length >= 15 && !page2.calls.some(c => out.calls.some(x => x.id === c.id)), 'page 2 continues page 1');
[st, out] = await api(`/api/calls?pid=${saroja.id}`);
assert.ok(out.calls.every(c => c.pid === saroja.id) && out.calls.some(c => c.durationS === 42 && c.identity === 'patient' && c.attempt === 1));
[st, out] = await api(`/api/calls/${out.calls[0].id}`);
assert.ok(Array.isArray(out.lines));
assert.equal((await api('/api/calls/nothere'))[0], 404);

// 5. Questions get a promised reply time (Settings) and turn overdue; a covering doctor can be set.
[st, out] = await api('/api/settings', { replyWithinHours: 4, covering: { name: 'Dr. Ravi', phone: '9876500003' } });
assert.ok(out.replyWithinHours === 4 && out.covering.name === 'Dr. Ravi');
assert.equal((await api('/api/settings', { covering: { name: 'X', phone: '12' } }))[0], 400);
await store.recordCall({ pid: saroja.id, type: 'dose', slot: 'morning', title: 't', lines: [], outcome: 'doubt', effects: [{ kind: 'ticket', question: 'Can I stop Telma?' }], channel: 'phone' });
const t = store.db.tickets[0];
assert.equal(t.replyBy - t.at, 4 * 3_600_000);
t.at -= 5 * 3_600_000; t.replyBy -= 5 * 3_600_000;
[, state] = await api('/api/state');
assert.ok(state.tickets.find(x => x.id === t.id).overdue);

// 6. Saved answers.
[st, out] = await api('/api/saved-answers', { title: 'Keep Glycomet', text: 'Keep taking it even when sugar is normal.' });
const sa = out;
assert.equal((await api('/api/saved-answers'))[1][0].title, 'Keep Glycomet');
assert.equal((await api('/api/saved-answers', { title: '' }))[0], 400);
await api(`/api/saved-answers/${sa.id}`, undefined, 'DELETE');
assert.deepEqual((await api('/api/saved-answers'))[1], []);

// 7. Care: the patient's own call times re-book the calls; a pause moves them past it.
[st, out] = await api(`/api/patients/${saroja.id}/care`, { callTimes: { morning: '07:30', night: '25:00' }, hearingMode: false });
assert.deepEqual(out.callTimes, { morning: '07:30' });
const morning = store.db.jobs.find(j => j.pid === saroja.id && j.slot === 'morning' && j.status === 'pending' && !j.retry);
const ist = store.ist(morning.at);
assert.deepEqual([ist.h, ist.min], [7, 30], 'morning call at 7:30 AM India time');
const until = new Date(Date.now() + 3 * 86_400_000).toISOString();
[st, out] = await api(`/api/patients/${saroja.id}/care`, { pausedUntil: until });
assert.ok(store.db.jobs.filter(j => j.pid === saroja.id && j.type === 'dose' && j.status === 'pending' && !j.retry).every(j => j.at >= Date.parse(until)), 'no call during the pause');
assert.equal((await api('/api/patients/1111111111/care', {}))[0], 404);
// A pause also clears a call-back and a call waiting as "due" inside it; one after the pause stays.
const pid = saroja.id, now = Date.now();
store.db.jobs.push({ id: 'r1', pid, type: 'dose', slot: 'morning', retry: true, at: now + 3600_000, status: 'pending' }, { id: 'd1', pid, type: 'dose', slot: 'night', retry: false, at: now - 1000, status: 'due' }, { id: 'r2', pid, type: 'dose', slot: 'night', retry: true, at: Date.parse(until) + 3600_000, status: 'pending' });
await api(`/api/patients/${pid}/care`, { pausedUntil: until });
assert.deepEqual(['r1', 'd1', 'r2'].filter(x => store.db.jobs.some(j => j.id === x)), ['r2'], 'nothing rings during the pause');
// Turning calls off and on again keeps the consent record (the doctor's tick, "no family updates").
const before = structuredClone(store.patient(pid).consent);
await api(`/api/patients/${pid}/calls`, { enabled: false });
await api(`/api/patients/${pid}/calls`, { enabled: true });
const after = store.patient(pid).consent;
assert.ok(after.visit?.at === before.visit.at && after.limits.includes('no_family_updates') && after.voice === before.voice && after.callsOn?.by, JSON.stringify(after));
// A re-saved prescription keeps what the patient said on a call.
store.patient(pid).consent.voice = 'confirmed';
await api('/api/prescriptions', rx());
assert.equal(store.patient(pid).consent.voice, 'confirmed');
assert.ok(store.patient(pid).callTimes?.morning === '07:30' && store.patient(pid).pausedUntil === Date.parse(until), 'own call times and the pause survive a renewed prescription');

const { startCall, step } = await import('./public/flows.js');
const c7 = startCall({ type: 'dose', p: { ...store.patient(saroja.id), langConfirmed: true }, slot: 'morning' }); step(c7, { type: 'start' });
assert.match(step(c7, { type: 'speech', text: 'நாளைக்கு morning எப்போ call பண்ணுவீங்க?', conf: 0.9 }).say[0].text, /morning 7:30 AM-க்கு call/, 'the spoken call time is her own');

// 8. Pharmacy: search, then a substitute changes how calls describe the tablet.
[st, out] = await api('/api/pharmacy?q=saroja');
assert.ok(out.prescriptions.length === 1 && out.prescriptions[0].medicines[0].dispense === 'pending');
[st, out] = await api(`/api/patients/${saroja.id}/medicines/m3/dispense`, { state: 'substitute', brand: 'Telvas', colour: 'white', shape: 'oval' });
assert.ok(out.name === 'Telvas' && out.prescribedBrand === 'Telma' && out.colour === 'white' && out.dispense === 'substitute');
assert.equal((await api(`/api/patients/${saroja.id}/medicines/m3/dispense`, { state: 'stolen' }))[0], 400);
assert.equal((await api(`/api/patients/${saroja.id}/medicines/m9/dispense`, { state: 'given' }))[0], 404);

// 9. The call prompt carries the new fields: half a tablet, the SOS tablet, critical, notes, hearing, own call times.
const { callSystemPrompt } = await import('./llm.js');
const p = store.patient(saroja.id);
const prompt = callSystemPrompt({ patient: { ...p, hearingMode: true, call: { type: 'dose', slot: 'morning' } }, plan: p.plan, goal: 'g' });
assert.match(prompt, /Glycomet 500 mg = half a white round, after food \(critical: never skip\)/);
assert.match(prompt, /only when needed: Dolo 650 mg = white, for fever, at most 3 a day/);
assert.match(prompt, /diagnosis: Type 2 diabetes/);
assert.match(prompt, /HEARING: the patient is hard of hearing/);
assert.match(prompt, /morning 7:30 AM/);

// 10. Sign-in sends you back to the page you opened (/v2/), never to another site.
const port2 = String(5800 + Math.floor(Math.random() * 100));
const child = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: port2, CLINIC_PIN: '4321', CARERING_DB: `${dir}/db2.json` }, stdio: 'ignore' });
try {
  const b2 = `http://localhost:${port2}`;
  for (let i = 0; i < 80; i++) { try { await fetch(`${b2}/api/config`); break; } catch { await new Promise(r => setTimeout(r, 50)); } }
  // /v2/ is the public app (landing page and its own sign-in); a locked page still gets the server's PIN form.
  assert.match(await (await fetch(`${b2}/v2/?api=live`)).text(), /\/v2\/main\.js/);
  const page = await (await fetch(`${b2}/locked/page?api=live`)).text();
  assert.match(page, /name="next" value="\/locked\/page\?api=live"/);
  const login = next => fetch(`${b2}/api/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ pin: '4321', next }) });
  assert.equal((await login('/v2/?api=live')).headers.get('location'), '/v2/?api=live');
  assert.equal((await login('//evil.example/x')).headers.get('location'), '/');
  assert.equal((await login('https://evil.example')).headers.get('location'), '/');
} finally { child.kill(); }

// The clinic name in Settings opens every call, in each language; without it, the doctor's clinic.
{
  const core = await import('./public/core.js');
  const c = { p: { name: 'Jeeva', gender: 'M', lang: 'ta', clinic: 'Meena Diabetes Clinic' }, doctor: 'Dr. Meena', slot: 'morning', meds: [] };
  assert.match(core.line('ta', 'doseHello', c).text, /நான் Meena Diabetes Clinic-ல இருந்து பேசுறேன்/);
  assert.match(core.line('en', 'doseHello', { ...c, p: { ...c.p, lang: 'en', clinic: '' } }).text, /this is Dr\. Meena's clinic/);
  [st, out] = await api('/api/settings', { clinicName: '  Meena Diabetes Clinic  ' });
  assert.equal(out.clinicName, 'Meena Diabetes Clinic');
}

// Language: chosen in the form -> the first call starts in it; not chosen ('ask') -> the first call asks.
{
  const r = rx({ name: 'Lang Test', phone: '9876500077', lang: 'hi', guardians: [] });
  await api('/api/prescriptions', r);
  assert.ok(store.patient('9876500077').langConfirmed && !store.patient('9876500077').askLang && store.patient('9876500077').lang === 'hi');
  await api('/api/prescriptions', rx({ name: 'Ask Test', phone: '9876500078', lang: 'ask', guardians: [] }));
  const a = store.patient('9876500078');
  assert.ok(a.askLang && !a.langConfirmed && a.lang === 'ta', JSON.stringify({ askLang: a.askLang, lc: a.langConfirmed, lang: a.lang }));
}

console.log('api checks passed');
process.exit(0);
