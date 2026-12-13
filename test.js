// Self-checks for the pure logic in public/core.js. Run: npm test
import assert from 'node:assert/strict';
import { parsePrescription, classify, classifyDoubt, teachBack, skeleton, spokenPlan, line, LINE_KEYS } from './public/core.js';
import { startCall, step, allLines } from './public/flows.js';

const DICTATION = 'Saroja, 62. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months. Warn giddiness, leg swelling.';
const plan = parsePrescription(DICTATION);
assert.deepEqual([plan.patient.name, plan.patient.age], ['Saroja', 62]);
// Everything about the patient can be spoken too: language, phone, family contact.
const spoken = parsePrescription('Saroja, 62, Tamil, phone 98765 12340. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months. Son Karthik 98765 00011. Warn giddiness, leg swelling.');
assert.deepEqual([spoken.patient.lang, spoken.patient.phone, spoken.patient.family], ['ta', '9876512340', { relation: 'son', name: 'Karthik', phone: '9876500011' }]);
assert.deepEqual(spoken.medicines.map(m => m.name), ['Glycomet', 'Telma', 'Atorva']);
assert.deepEqual(spoken.warnings, ['giddiness', 'leg swelling']);
// Numbers can be spoken as words ("double four"), and the pharmacy number too.
const { spokenDigits } = await import('./public/core.js');
assert.equal(spokenDigits('phone nine eight seven six five double four three two one'), 'phone 9876544321');
assert.equal(spokenDigits('Telma 40 OD morning, three months'), 'Telma 40 OD morning, three months');
const worded = parsePrescription('Saroja, 62, Tamil, mobile nine eight seven six five one two three four zero. Glycomet 500 BD after food, three months. Pharmacy 98765 43219.');
assert.deepEqual([worded.patient.phone, worded.pharmacy, worded.medicines[0].days], ['9876512340', '9876543219', 90]);
assert.deepEqual(plan.medicines.map(m => m.name), ['Glycomet', 'Telma', 'Atorva']);
assert.deepEqual(plan.medicines.map(m => m.times), [['morning', 'night'], ['morning'], ['night']]);
assert.deepEqual(plan.medicines.map(m => m.food), ['after', 'any', 'any']);
assert.deepEqual(plan.medicines.map(m => m.colour), ['white', 'yellow', 'pink']);
assert.ok(plan.medicines.every(m => m.days === 90 && m.uncertain.length === 0), JSON.stringify(plan.medicines));
assert.deepEqual(plan.warnings, ['giddiness', 'leg swelling']);

const ramesh = parsePrescription('Ramesh, 58. Amlodipine 5 OD morning, Glimepiride 1 before breakfast, one month.');
assert.deepEqual(ramesh.medicines.map(m => [m.times, m.food, m.days]), [[['morning'], 'any', 30], [['morning'], 'before', 30]]);

// Never guess: unknown drug, OD without a time, and no duration are flagged for the doctor.
const unsure = parsePrescription('Ravi, 40. Xyzzol 20 OD.');
assert.deepEqual(unsure.medicines[0].uncertain, ['name', 'times', 'days']);
assert.equal(parsePrescription('Glycomet 500 twice a day after meals for 10 days').medicines[0].days, 10);

// Drug names match across scripts.
assert.equal(skeleton('கிளைகோமெட்'), skeleton('Glycomet'));
assert.equal(skeleton('ग्लाइकोमेट'), skeleton('Glycomet'));

// Intents: by meaning, any script.
for (const t of ['eduthutten', 'Saapten amma', 'எடுத்துட்டேன்மா', 'சாப்பிட்டேன்', 'ले लिया', 'हाँ जी, खा ली', 'aamaa']) assert.equal(classify(t).intent, 'taken', t);
for (const t of ['innum illa', 'இன்னும் இல்ல', 'अभी नहीं', 'नहीं ली है', 'marandhutten']) assert.equal(classify(t).intent, 'not_taken', t);
for (const t of ['Amma illa, veliya poirukkanga', 'அம்மா இல்ல', 'वो नहीं है घर पर']) assert.equal(classify(t).intent, 'other_person', t);
assert.deepEqual([classify('thalai suthuthu').intent, classify('தலை சுத்துது').flag, classify('नेहा, सीने में दर्द है').flag], ['red_flag', 'giddy', 'chest']);
assert.equal(classify('mmm saa...').intent, 'unknown');

// Teach-back: correct plan passes; one wrong medicine is caught alone; "time first" order works.
const meds = plan.medicines;
assert.ok(teachBack(spokenPlan(meds, 'ta'), meds).pass, spokenPlan(meds, 'ta'));
assert.deepEqual(teachBack(spokenPlan(meds, 'ta', true), meds).wrong, [0]);
assert.ok(teachBack('kaalaila vellai, manjal; raathiri vellai, pink', meds).pass);
assert.ok(teachBack('கிளைகோமெட் காலையிலும் ராத்திரியும், மஞ்சள் காலையில, பிங்க் ராத்திரி', meds).pass);
assert.ok(teachBack(spokenPlan(ramesh.medicines, 'hi'), ramesh.medicines).pass, spokenPlan(ramesh.medicines, 'hi'));

// Doubt line: answer only from the plan, everything else goes to the doctor.
const refill = classifyDoubt('Manjal maathirai theernthuduchu, thirumba vaanganuma?', meds);
assert.deepEqual([refill.kind, refill.med.name], ['refill', 'Telma']);
assert.equal(classifyDoubt('Glycomet niruthalaama?', meds).kind, 'ask_doctor');
assert.equal(classifyDoubt('pink maathirai eppo?', meds).med.name, 'Atorva');
assert.equal(classifyDoubt('nenju vali', meds).kind, 'red_flag');

// Every line renders in all three languages, and English lines are spoken in English.
const p = { name: 'Saroja', lang: 'ta', gender: 'F' };
for (const lang of ['ta', 'hi', 'en']) for (const key of LINE_KEYS) {
  const l = line(lang, key, { p: { ...p, lang }, med: meds[0], meds, slot: 'morning', flag: 'giddy', warnings: plan.warnings });
  assert.ok(l.text && l.en && !/undefined/.test(l.text + l.en), `${lang}.${key}: ${l.text}`);
  assert.doesNotMatch(l.text, /press|அழுத்து|दबा/i, `${lang}.${key} asks for a key press`);
}
// Whole conversations through the shared call engine.
const saroja = { name: 'Saroja', lang: 'ta', gender: 'F', doctor: 'Dr. Meena', plan: { medicines: meds, warnings: plan.warnings } };
const sp = (text, conf = null) => ({ type: 'speech', text, conf });
const run = (s, inputs) => inputs.reduce((_, i) => step(s, i), step(s, { type: 'start' }));
const dose = (extra = {}) => startCall({ type: 'dose', p: saroja, slot: 'morning', ...extra });

let call = dose();
let out = run(call, [sp('ம்ம் சா', 0.3), sp('எடுத்துட்டேன்', 0.45), sp('ஆமா')]); // noise, unsure "taken", confirmed
assert.deepEqual([out.end, out.effects], ['taken', [{ kind: 'dose', status: 'taken' }]]);
call = dose();
out = run(call, [sp('ம்ம்', 0.3), sp('சா', 0.3)]);
assert.ok(out.listen.mode === 'voice' && call.phase === 'confirm' && out.say.at(-1).text.includes('ஆமா')); // two unclear replies: a plain yes/no, never "press 1"
out = step(call, sp('இல்ல'));
assert.ok(out.effects.some(e => e.kind === 'retry'));
call = dose();
out = run(call, [sp('ம்ம்', 0.3), sp('சா', 0.3), sp('ம்ம்', 0.3)]);
assert.deepEqual([out.end, out.effects], ['unclear: logged for review', [{ kind: 'dose', status: 'unclear' }]]); // still unclear: logged, no loop
call = dose();
run(call, [sp('nenju vali illa')]);
assert.equal(call.phase, 'flagConfirm'); // negated red flag: ask, don't alarm
step(call, sp('இல்ல'));
assert.equal(call.phase, 'dose');
assert.match(run(dose(), [sp('thalai suthuthu')]).end, /RED FLAG/);
assert.deepEqual(run(dose({ retry: true }), [sp('innum illa')]).effects, [{ kind: 'dose', status: 'missed' }]);

// Explain call: language first, then one tablet at a time, then doubts.
call = startCall({ type: 'explain', p: saroja });
out = step(call, { type: 'start' });
assert.deepEqual(out.say.map(l => l.lang), ['en']); // opens in English and asks which language
assert.ok(/English, Tamil or Hindi/.test(out.say[0].text) && out.listen.sttLang === 'auto');
out = step(call, sp('Hello?')); // just picking up says nothing about the language: ask again
assert.ok(call.phase === 'lang' && out.say[0].lang === 'en');
out = step(call, sp('हिंदी में बोलिए'));
assert.ok(call.p.lang === 'hi' && out.effects.some(e => e.kind === 'lang' && e.lang === 'hi') && out.listen.sttLang === 'hi');
assert.equal(call.phase, 'med');
out = step(call, sp('सुबह और रात')); // Glycomet: right
assert.equal(call.i, 1);
out = step(call, sp('रात')); // Telma: wrong, corrected once
assert.ok(out.say[0].text.startsWith('नहीं जी') && call.i === 1);
out = step(call, sp('सुबह'));
assert.equal(call.i, 2);
out = step(call, sp('रात')); // Atorva: right, then warnings and "any doubt?"
assert.equal(call.phase, 'qa');
out = step(call, sp('नहीं'));
assert.deepEqual([out.end, out.effects[0]], ['understood every tablet', { kind: 'teach', status: 'passed' }]);

// The patient picks English, then asks for Tamil mid-call; a Tamil reply in an English call switches too.
call = startCall({ type: 'explain', p: saroja });
step(call, { type: 'start' });
out = step(call, sp('English please'));
assert.ok(call.p.lang === 'en' && out.say[0].text === "Okay, I'll speak English." && !out.say.some(l => /^Hello/.test(l.text)) && out.say.at(-1).text.startsWith('When will you take'));
assert.equal(out.listen.sttLang, 'auto'); // an English call listens for any language, so a switch can be heard
out = step(call, sp('Tamil la pesunga'));
assert.ok(call.p.lang === 'ta' && out.say[0].text.includes('தமிழ்') && out.say[1].text.includes('எப்போ சாப்பிடுவீங்க') && call.phase === 'med' && call.i === 0);
call = startCall({ type: 'dose', p: { ...saroja, lang: 'en' }, slot: 'morning' });
assert.ok(step(call, { type: 'start' }).say[0].text.startsWith("It's your morning tablet time"));
out = step(call, sp('எடுத்துட்டேன்'));
assert.ok(call.p.lang === 'ta' && out.end === 'taken' && out.say.at(-1).lang === 'ta');
const { langChoice } = await import('./public/core.js');
assert.deepEqual(['யாரு?', 'कौन?', 'Who is this?', 'hello', 'இங்கிலீஷ்ல பேசுங்க', 'இந்தியா', "I didn't say Tamil. I said Hindi", 'Hindi illa, Tamil la pesunga', 'உம்.', 'हम्म'].map(t => langChoice(t)), ['ta', 'hi', 'en', '', 'en', 'ta', 'hi', 'ta', '', '']);
call = startCall({ type: 'dose', p: { ...saroja, lang: 'en' }, slot: 'morning' });
step(call, { type: 'start' });
step(call, sp('உம்.'));
assert.equal(call.p.lang, 'en', 'a hmm in Tamil script does not switch the call to Tamil');

// Free-form replies go to the LLM; the engine acts on its reading and asks its question again.
const { drive } = await import('./public/flows.js');
call = startCall({ type: 'explain', p: { ...saroja, langConfirmed: true } });
step(call, { type: 'start' });
out = step(call, sp('இன்னிக்கு மழை வருமா?'));
assert.ok(out.llm && out.llm.utterance.includes('மழை'));
out = await drive(call, sp('இன்னிக்கு மழை வருமா?'), async () => ({ intent: 'off_topic', reply: 'மழை வந்தாலும் மாத்திரை முக்கியம் அம்மா.' }));
assert.ok(out.say[0].text.includes('மழை') && out.say[1].text.includes('எப்போ சாப்பிடுவீங்க') && call.phase === 'med');
out = await drive(call, sp('டோஸ் கூட்டலாமா?'), async () => ({ intent: 'ask_doctor', reply: 'டாக்டர் கிட்ட கேக்கறேன்.', doctor_question: 'Can I increase the dose?' }));
assert.ok(out.effects.some(e => e.kind === 'ticket' && e.question === 'Can I increase the dose?'));
out = await drive(call, sp('ஃபோன் வைக்கிறீங்களா?'), async () => ({ intent: 'end_call' }));
assert.ok(out.end.startsWith('patient wanted to end'));
out = await drive(dose(), sp('hmm'), async () => ({ intent: 'unclear' }));
assert.equal(out.listen.phase ?? 'dose', 'dose');
const doubtCall = startCall({ type: 'doubt', p: saroja });
step(doubtCall, { type: 'start' });
assert.equal(doubtCall.phase, 'qa');

for (const type of ['explain', 'dose']) for (const l of allLines(startCall({ type, p: saroja, slot: 'morning' }))) assert.ok(l.text && !/undefined/.test(l.text), l.text);

// Tablet help: spelling and description, by name or colour, in any script.
const { infoRequest } = await import('./public/core.js');
assert.deepEqual(['Glycomet spelling sollunga', 'பேர் புரியல', 'कौन सी गोली है?', 'eduthutten'].map(infoRequest), ['spell', 'describe', 'describe', null]);
call = dose();
out = run(call, [sp('வெள்ளை மாத்திரை ஸ்பெல்லிங் சொல்லுங்க')]);
assert.ok(out.say[0].text.includes('G, L, Y, C, O, M, E, T') && out.say.at(-1).text.includes('சாப்டீங்களா'), JSON.stringify(out.say));
assert.equal(call.phase, 'dose');
out = run(dose(), [sp('peru puriyala')]);
assert.equal(out.say.length, 3); // both morning tablets described, then the question again
assert.equal(classifyDoubt('Telma spelling?', meds).kind, 'spell');
assert.equal(classifyDoubt('எந்த மாத்திரை எப்படி இருக்கும்?', meds).meds.length, 3);

// Doctor's answer call: greets, says the doctor's answer in the patient's language, asks for more doubts, then ends.
const answer = { text: 'ஆமா அம்மா, Glycomet சாப்பிடுங்க. டோஸ் கூட்ட வேண்டாம்.', en: "Yes, keep taking Glycomet. Don't increase the dose.", lang: 'ta' };
call = startCall({ type: 'answer', p: saroja, answer });
out = step(call, { type: 'start' });
assert.ok(out.say.some(l => l.text === answer.text) && call.phase === 'qa', JSON.stringify(out.say));
out = step(call, sp('இல்ல'));
assert.ok(out.end && !out.effects.some(e => e.kind === 'teach'), JSON.stringify(out));
assert.ok(allLines(startCall({ type: 'answer', p: saroja, answer })).some(l => l.text === answer.text));
const { noAnswer } = await import('./public/flows.js');
assert.equal(noAnswer(startCall({ type: 'answer', p: saroja, answer })).effects[0].kind, 'family');

console.log('all checks passed');

// Twilio signature check against the documented test vector.
const { signatureOk } = await import('./phone.js');
const tw = { CallSid: 'CA1234567890ABCDE', Caller: '+14158675310', Digits: '1234', From: '+14158675310', To: '+18005551212' };
assert.ok(signatureOk('https://example.com/myapp.php?foo=1&bar=2', tw, 'L/OH5YylLD5NRKLltdqwSvS0BnU=', '12345'));
assert.ok(!signatureOk('https://example.com/myapp.php?foo=1&bar=2', { ...tw, Digits: '9' }, 'L/OH5YylLD5NRKLltdqwSvS0BnU=', '12345'));
// Plivo V3: "<url>.<params sorted by name>.<nonce>"; the header may list several signatures.
const { plivoSignatureOk } = await import('./phone.js');
const pvUrl = 'https://example.com/plivo/gather?id=1', pvSig = 'r5RnDDC29VylPIatpDnj/1HzCbEIHGkN3zDC1L52dnY=';
assert.ok(plivoSignatureOk(pvUrl, { Digits: '1', CallUUID: 'c-1' }, '12345', `old, ${pvSig}`, 'tok'));
assert.ok(!plivoSignatureOk(pvUrl, { Digits: '2', CallUUID: 'c-1' }, '12345', pvSig, 'tok'));
assert.ok(!plivoSignatureOk(pvUrl, { Digits: '1', CallUUID: 'c-1' }, '99999', pvSig, 'tok'));

// LLM output is untrusted: cleanPlan keeps only valid fields.
const { cleanPlan } = await import('./llm.js');
const cp = cleanPlan({ patient_name: 'Saroja', age: 62, medicines: [{ name: 'Glycomet', strength: '500 mg', times: ['morning', 'noon'], food: 'later', days: null, uncertain: ['bogus'] }, { name: '' }], warnings: ['giddiness'] });
assert.deepEqual(cp.medicines, [{ name: 'Glycomet', strength: '500 mg', times: ['morning'], food: 'any', days: 0, uncertain: ['days'] }]);
// Store checks run on a scratch file, never on the real demo data.
const { mkdtempSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
process.env.CARERING_DB = `${mkdtempSync(`${tmpdir()}/carering-test-`)}/db.json`;
const store = await import('./store.js');
const { cleanEffects } = store;
// Reset on the shared demo clears only the given patients and everything about them.
store.db.patients.push({ id: 'a' }, { id: 'b' });
store.db.jobs.push({ pid: 'a', type: 'dose' }, { pid: 'b', type: 'dose' });
store.reset(['a']);
assert.deepEqual([store.db.patients.map(p => p.id), store.db.jobs.map(j => j.pid)], [['b'], ['b']]);
// A dose call that could not be placed still books tomorrow's call; a failed retry does not.
const failed = { pid: 'b', type: 'dose', slot: 'morning', retry: false, at: Date.now(), status: 'calling' };
store.callFailed(failed, 'network down');
assert.ok(failed.status === 'failed' && store.db.jobs.some(j => j.pid === 'b' && j.status === 'pending' && j.at > failed.at));
const before = store.db.jobs.length;
store.callFailed({ ...failed, retry: true }, 'network down');
assert.equal(store.db.jobs.length, before);
// A doubt saved before tickets had ids still gets one, so its answer call can close it.
const old = { pid: 'b', question: 'q', status: 'open' };
store.db.tickets.push(old);
store.answerTicket(old, { text: 'x', en: 'x', lang: 'en' });
assert.ok(old.id && store.db.jobs.some(j => j.type === 'answer' && j.ticket === old.id));
store.reset();
assert.equal(store.db.patients.length, 0);
// Who hears what: the family contact and the doctor, never a pharmacy.
const fam = { name: 'Fam Test', age: 60, phone: '9000000001', lang: 'ta', gender: 'F', doctor: 'Dr. Meena', family: { name: 'Karthik', relation: 'son', phone: '9000000002' }, plan: { medicines: [{ name: 'Glycomet', strength: '500', times: ['morning'], food: 'after', days: 30 }], warnings: [] } };
await store.savePrescription(fam);
assert.deepEqual(store.db.messages.map(m => [m.kind, m.to]), [['family', '+91 9000000002']]);
assert.ok(store.db.messages[0].text.includes('Glycomet') && !/pharmacy/i.test(JSON.stringify(store.db)), 'the family hears the plan; no pharmacy anywhere');
const msgs = () => store.db.messages.slice(0, 3).map(m => m.kind);
await store.recordCall({ pid: fam.phone, type: 'dose', slot: 'morning', retry: true, lines: [], outcome: 'missed', effects: [{ kind: 'dose', status: 'missed' }], channel: 'phone' });
assert.ok(store.db.messages[0].kind === 'family' && store.db.messages[0].text.includes('not taken'), 'one missed tablet time: the family is told');
await store.recordCall({ pid: fam.phone, type: 'dose', slot: 'morning', retry: true, lines: [], outcome: 'missed', effects: [{ kind: 'dose', status: 'missed' }], channel: 'phone' });
assert.ok(store.db.alerts.some(a => a.pid === fam.phone && a.flag === 'missed'), "two in a row: a red alert on the doctor's board");
assert.deepEqual(msgs().slice(0, 2), ['doctor', 'family']);
store.db.settings.doctorPhone = '9000000003';
await store.recordCall({ pid: fam.phone, type: 'dose', slot: 'morning', lines: [], outcome: 'red flag', effects: [{ kind: 'alert', flag: 'chest', text: 'nenju vali' }], channel: 'phone' });
assert.deepEqual(store.db.messages.slice(0, 2).map(m => [m.kind, m.to]), [['doctor', '+91 9000000003'], ['family', '+91 9000000002']], 'a danger sign texts the doctor and the family');
await store.recordCall({ pid: fam.phone, type: 'explain', lines: [], outcome: 'doubt', effects: [{ kind: 'ticket', question: 'Can I stop Glycomet?' }], channel: 'phone' });
assert.ok(store.db.tickets[0].question === 'Can I stop Glycomet?' && store.db.messages[0].kind === 'family' && store.db.messages[0].text.includes('Can I stop Glycomet?'), 'a doubt reaches the doctor and the family');
// A first unanswered doctor's-answer call is retried with the same answer.
store.answerTicket(store.db.tickets[0], { text: 'Do not stop.', en: 'Do not stop.', lang: 'en' });
const aj = store.db.jobs.find(j => j.type === 'answer' && j.pid === fam.phone);
await store.recordCall({ pid: fam.phone, type: 'answer', lines: [], outcome: 'not answered (busy): calling back', effects: [{ kind: 'retry', minutes: 30 }], channel: 'phone', jobId: aj.id });
assert.ok(store.db.jobs.some(j => j.type === 'answer' && j.retry && j.answer?.text === 'Do not stop.' && j.ticket === aj.ticket), 'the retry still carries the answer');
store.db.settings.doctorPhone = '';
store.reset();
// Simulator reports are untrusted: only well-formed effects survive, alert flags and texts are checked.
assert.deepEqual(cleanEffects([{ kind: 'dose', status: 'taken' }, { kind: 'dose', status: 'hacked' }, { kind: 'alert', flag: 'zzz', text: 'x'.repeat(999) }, { kind: 'sms', to: '1' }, { kind: 'ticket', question: '' }, { kind: 'lang', lang: 'fr' }]),
  [{ kind: 'dose', status: 'taken' }, { kind: 'alert', flag: 'other', text: 'x'.repeat(200) }]);
// Supabase copy, with fetch stubbed: a failed load never writes; a good load replaces the state, and saves upsert it.
const sent = [];
let table = 404;
globalThis.fetch = async (url, init = {}) => {
  sent.push({ url: String(url), method: init.method ?? 'GET', body: init.body });
  if (init.method === 'POST') return new Response(null, { status: 201 });
  return new Response(table === 200 ? JSON.stringify([{ data: { patients: [{ id: 'z' }] } }]) : '{"code":"PGRST205"}', { status: table });
};
Object.assign(process.env, { SUPABASE_URL: 'https://x.supabase.co/', SUPABASE_SECRET_KEY: 'k' });
await store.load();
store.save(); await store.flush();
assert.deepEqual(sent.map(s => s.method), ['GET']);
table = 200;
await store.load();
assert.deepEqual(store.db.patients, [{ id: 'z' }]);
store.db.patients.push({ id: 'y' });
store.save(); await store.flush();
const up = sent.at(-1);
assert.ok(up.method === 'POST' && up.url === 'https://x.supabase.co/rest/v1/carering_state' && JSON.parse(up.body).id === 'local');
assert.deepEqual(JSON.parse(up.body).data.patients.map(p => p.id), ['z', 'y']);
console.log('server checks passed');

// Dictation: dose shorthand that speech-to-text mishears is put back; the doctor's medical words are passed as hints (Sarvam: 50 max).
const { fixDosing } = await import('./public/core.js');
const { spokenNumbers } = await import('./public/core.js');
assert.equal(spokenNumbers('Hb nine point eight, TLC eleven thousand two hundred, platelets one point eight lakh, Hba one C eight point two, BP one forty over ninety, type two diabetes, L four L five, Telma forty, take the left one'),
  'Hb 9.8, TLC 11200, platelets 1.8 lakh, HbA1c 8.2, BP 140 over 90, type 2 diabetes, L4 L5, Telma 40, take the left one');
assert.equal(fixDosing('Glycomet 500 B D After Food, Telma 40 Eau De morning, Atorva 10 H S, Dolo T D S'), 'Glycomet 500 BD After Food, Telma 40 OD morning, Atorva 10 HS, Dolo TDS');
const { dictationTerms } = await import('./public/medterms.js');
for (const k of ['rx', 'radiology', 'lab', 'opd', 'discharge', 'procedure', 'other', 'auto']) assert.ok(dictationTerms(k).length > 20 && dictationTerms(k).length <= 50, k);
assert.ok(dictationTerms('rx').includes('Glycomet') && dictationTerms('radiology').includes('disc bulge'));
console.log('dictation word checks passed');
