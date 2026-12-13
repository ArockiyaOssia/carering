// Self-checks for the pure logic in public/core.js. Run: npm test
import assert from 'node:assert/strict';
import { parsePrescription, classify, classifyDoubt, teachBack, skeleton, spokenPlan, line, LINE_KEYS } from './public/core.js';
import { startCall, step, allLines } from './public/flows.js';
const slim = effects => effects.map(e => (e.kind === 'dose' ? { kind: e.kind, status: e.status } : e)); // dose effects also carry per-tablet detail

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

// Warning signs end with their sentence: a tablet dictated after them is still read, with its own duration.
const late = parsePrescription('Saroja, 68. Glycomet 500 BD after food, Atorva 10 HS, three months. Warn giddiness, leg swelling. Pan 40 OD morning before food, 14 days.');
assert.deepEqual(late.medicines.map(m => [m.name, m.days]), [['Glycomet', 90], ['Atorva', 90], ['Pan', 14]]);
assert.deepEqual(late.warnings, ['giddiness', 'leg swelling']);
assert.deepEqual(parsePrescription('Ravi, 40. Warn chest pain. Glycomet 500 BD, 30 days.').medicines.map(m => [m.name, m.days]), [['Glycomet', 30]]);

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
// A call now ends only after "anything else?": run() lets that pass with a silence, so the tests see the final
// decision; the closing check itself is tested on its own below.
// A first "taken" is confirmed once ("Just to confirm, you took both...?"): the helpers say yes to it.
const YES = { en: 'yes', hi: 'हाँ', ta: 'ஆமா' };
const confirmYes = (s, o) => { if (s.phase !== 'confirm') return o; const c = step(s, { type: 'speech', text: YES[s.p.lang] ?? 'ஆமா', conf: 0.9 }); return { ...c, say: [...o.say, ...c.say], effects: [...o.effects, ...c.effects] }; };
const settle = (s, o) => { o = confirmYes(s, o); if (s.phase !== 'closing') return o; const n = step(s, { type: 'silence' }); return { ...n, say: [...o.say, ...n.say], effects: [...o.effects, ...n.effects] }; };
const run = (s, inputs) => { let o = inputs.reduce((_, i) => step(s, i), step(s, { type: 'start' })); o = confirmYes(s, o); if (s.phase === 'closing') { const said = o.say; o = step(s, { type: 'silence' }); o = { ...o, say: [...said, ...o.say] }; } return o; };
const dose = (extra = {}) => startCall({ type: 'dose', p: saroja, slot: 'morning', ...extra });

let call = dose();
let out = run(call, [sp('ம்ம் சா', 0.3), sp('எடுத்துட்டேன்', 0.45), sp('ஆமா')]); // noise, unsure "taken", confirmed
assert.deepEqual([out.end, slim(out.effects)], ['taken', [{ kind: 'dose', status: 'taken' }]]);
assert.deepEqual(out.effects[0].meds.map(m => m.status), out.effects[0].meds.map(() => 'taken'), 'every tablet saved as taken');
call = dose();
out = run(call, [sp('ம்ம்', 0.3), sp('சா', 0.3)]);
assert.equal(out.listen.mode, 'voice'); // two unclear replies on a noisy line: one plain yes/no question, no keypad menu
assert.doesNotMatch(out.say.at(-1).text, /அழுத்து|1|2/);
out = settle(call, step(call, { type: 'speech', text: 'இல்ல', conf: 0.9 }));
assert.ok(out.effects.some(e => e.kind === 'retry'));
call = dose(); run(call, [sp('ம்ம்', 0.3), sp('சா', 0.3)]);
assert.ok(settle(call, step(call, { type: 'key', key: '2' })).effects.some(e => e.kind === 'retry'), 'a pressed key still works');
call = dose();
out = run(call, [sp('ம்ம்', 0.3), sp('சா', 0.3), sp('ம்ம்', 0.3)]);
assert.match(out.end, /unclear.*logged for review/); assert.deepEqual(slim(out.effects), [{ kind: 'dose', status: 'unclear' }]); // still unclear: logged, no loop
call = dose();
run(call, [sp('nenju vali illa')]);
assert.equal(call.phase, 'flagConfirm'); // negated red flag: ask, don't alarm
step(call, sp('இல்ல'));
assert.equal(call.phase, 'dose');
assert.match(run(dose(), [sp('thalai suthuthu')]).end, /RED FLAG/);
assert.deepEqual(slim(run(dose({ retry: true }), [sp('innum illa'), sp('illa')]).effects), [{ kind: 'dose', status: 'missed' }]); // a call-back offers help once, then a "no" is a miss

// Explain call with the language chosen in the form: it starts in it, no "which language?".
call = startCall({ type: 'explain', p: { ...saroja, langConfirmed: true } });
out = step(call, { type: 'start' });
assert.ok(out.say[0].lang === 'ta' && /^Hello Saroja மேடம்/.test(out.say[0].text) && !out.say.some(l => /Tamil, Hindi, English/.test(l.text)) && call.phase === 'med', out.say.map(l => l.text).join(' / '));
// No language chosen in the form (askLang): language first, then one tablet at a time, then doubts.
call = startCall({ type: 'explain', p: { ...saroja, askLang: true } });
out = step(call, { type: 'start' });
assert.deepEqual(out.say.map(l => l.lang), ['ta']); // opens in the doctor's chosen language (an English opening confused a Tamil-only patient) and asks
assert.ok(/Tamil, Hindi, English/.test(out.say[0].text) && out.listen.sttLang === 'auto');
out = step(call, sp('Hello?')); // just picking up says nothing about the language: ask again
assert.ok(call.phase === 'lang' && out.say[0].lang === 'ta');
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
{ const o = step(call, { type: 'start' }); assert.ok(/^Hello Saroja, this is .*clinic\. I'm calling about your morning tablets\.$/.test(o.say[0].text) && /^Have you taken the /.test(o.say[1].text), o.say.map(l => l.text).join(' / ')); } // hello and why first
out = settle(call, step(call, sp('எடுத்துட்டேன்'))); // "anything else?" passes with a silence, then the goodbye
assert.ok(call.p.lang === 'en' && out.end === 'taken' && out.say.at(-1).lang === 'en', 'Tamil words do not switch an English call: only asking for a language does');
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
assert.ok(out.say[0].text.includes('G, L, Y, C, O, M, E, T') && /போட்ட?ீங்களா|போட்டாச்சா/.test(out.say.at(-1).text) && out.say.at(-1).text.endsWith('?'), JSON.stringify(out.say)); // asked again, short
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

// The doctor's recorded intro opens the explain call, before the language question; dose calls never play it.
out = step(startCall({ type: 'explain', p: saroja, intro: 123 }), { type: 'start' });
assert.equal(out.say[0].audio, 'intro');
assert.ok(!step(startCall({ type: 'explain', p: saroja }), { type: 'start' }).say.some(l => l.audio));
assert.ok(!step(dose({ intro: 123 }), { type: 'start' }).say.some(l => l.audio));

// A finished course is not called about: a 5-day tablet drops out of the morning call on day 6.
const { medsFor, activeSlots, DAY_MS } = await import('./public/core.js');
const shortCourse = { ...saroja, savedAt: Date.now() - 6 * DAY_MS, plan: { medicines: [{ ...meds[0], days: 5 }, { ...meds[1], days: 90 }], warnings: [] } };
assert.deepEqual(medsFor(shortCourse, 'morning').map(m => m.name), ['Telma']);
assert.deepEqual(startCall({ type: 'dose', p: shortCourse, slot: 'morning' }).meds.map(m => m.name), ['Telma']);
assert.deepEqual(activeSlots(shortCourse), ['morning']); // Glycomet's night dose is over
assert.deepEqual(medsFor({ ...shortCourse, savedAt: Date.now() }, 'night').map(m => m.name), ['Glycomet']);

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
assert.deepEqual(cp.medicines, [{ name: 'Glycomet', strength: '500 mg', times: ['morning'], food: 'any', days: 0, colour: '', shape: '', uncertain: ['days'] }]);
assert.deepEqual(cleanPlan({ medicines: [{ name: 'Telma', times: ['morning'], days: 30, colour: 'yellow', shape: 'oval' }, { name: 'X', times: [], days: 1, colour: 'purple<script>', shape: 'cube' }] }).medicines.map(m => [m.colour, m.shape]), [['yellow', 'oval'], ['', '']]);
assert.deepEqual((await import('./public/core.js')).parsePrescription('Glycomet 500 mg BD after food, white round tablet. Telma 40 OD morning yellow oval tablet. One month.').medicines.map(m => [m.name, m.colour, m.shape]), [['Glycomet', 'white', 'round'], ['Telma', 'yellow', 'oval']]);
// Store checks run on a scratch file, never on the real demo data.
const { mkdtempSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
process.env.CARERING_DB = `${mkdtempSync(`${tmpdir()}/carering-test-`)}/db.json`;
const store = await import('./store.js');
const { cleanEffects } = store;
// Reset on the shared demo clears only the given patients and everything about them.
store.db.patients.push({ id: 'a' }, { id: 'b', savedAt: Date.now(), plan: { medicines: [{ name: 'Glycomet', times: ['morning'], days: 90 }] } });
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
// Dose calls stop once every tablet at that time has finished its course.
store.db.patients.push({ id: 'c', name: 'Ravi', savedAt: Date.now() - 4.5 * 86_400_000, plan: { medicines: [{ name: 'Azithromycin', times: ['night'], days: 5 }] } });
assert.ok(store.scheduleDose('c', 'night', Date.now() - 4.5 * 86_400_000 + 3_600_000)); // early on: booked
assert.equal(store.scheduleDose('c', 'night', Date.now() + 86_400_000), null); // after day 5: not booked
assert.ok(store.courseOver({ type: 'dose', pid: 'c', slot: 'night', at: Date.now() + 86_400_000 }));
assert.ok(!store.courseOver({ type: 'dose', pid: 'b', slot: 'morning', at: Date.now() }));
// The doctor's summary: red alerts first, then missed doses; healthy patients are left out.
store.db.patients.push({ id: 'd', name: 'Lakshmi', teach: 'passed', savedAt: Date.now(), plan: { medicines: [{ name: 'Telma', times: ['morning'], days: 90 }] } });
store.db.alerts.push({ pid: 'c', flag: 'chest', text: 'nenju vali', at: Date.now() });
store.db.doses.push({ pid: 'b', status: 'missed', at: Date.now() }, { pid: 'b', status: 'missed', at: Date.now() });
const sum = store.summary();
assert.deepEqual(sum.patients.map(r => r.pid), ['c', 'b']);
assert.equal(sum.patients[0].pid, 'c');
assert.ok(sum.patients[0].reasons[0].includes('chest pain') && !sum.patients[0].reasons.some(r => r.includes('Azithromycin'))); // short course: no renewal nag
assert.ok(!sum.patients.some(r => r.pid === 'd'));
assert.ok(sum.text.startsWith('CareRing') && sum.text.includes('1. Ravi'), sum.text);
store.db.settings.doctorPhone = '';
assert.ok(!store.summaryDue());

// Code-mixed time words: "நைட்" is night, not a wrong answer (a real role-play bug).
{
  const { timesSaid } = await import('./public/core.js');
  assert.deepEqual(timesSaid('காலையில ஒண்ணு நைட் ஒண்ணு சாப்பிட்டு'), ['morning', 'night']);
  assert.deepEqual(timesSaid('मॉर्निंग और नाइट'), ['morning', 'night']);
  assert.deepEqual(timesSaid('டிபன் அப்புறம்'), ['morning']);
}
// Patient role-play findings (13 Dec): each one a rule that must not come back.
{
  const { startCall, step } = await import('./public/flows.js');
  const sar = { ...saroja, langConfirmed: true };
  const begin = (slot = 'morning', p = sar) => { const c = startCall({ type: 'dose', p, slot }); step(c, { type: 'start' }); return c; };
  // Double dose: nothing more now, doctor told, never "can you take it now?".
  let c = begin('night'), o = step(c, sp('ஐயோ, வெள்ளை மாத்திரை ரெண்டு தடவை போட்டுட்டேன்'));
  assert.ok(o.effects.some(e => e.kind === 'ticket') && o.effects.some(e => e.kind === 'dose' && e.status === 'double') || c.pending?.effects.some(e => e.kind === 'dose' && e.status === 'double'));
  assert.ok(!o.say.some(l => /போட்டுக்கலாமா|take them now/.test(l.text)) && c.phase === 'closing');
  // Ran out: family and doctor told, the tablet saved as "out", no 30-minute call-back.
  c = begin(); o = step(c, sp('வெள்ளை போட்டேன், மஞ்சள் மாத்திரை தீந்து போச்சு'));
  const fx = [...o.effects, ...(c.pending?.effects ?? [])];
  assert.ok(fx.some(e => e.kind === 'family') && !fx.some(e => e.kind === 'retry'));
  assert.deepEqual(fx.find(e => e.kind === 'dose').meds.map(m => m.status), ['taken', 'out']);
  // A son picks up: addressed as sir, asked about his mother, saved as given by family.
  c = begin(); o = step(c, sp('ஹலோ, நான் ரவி, அவங்க பையன் பேசறேன்'));
  assert.ok(/^சார், .*போட்டாங்களா/.test(o.say.at(-1).text), o.say.at(-1).text);
  o = settle(c, step(c, sp('நான் தான் அம்மாவுக்கு மாத்திரை குடுத்தேன்')));
  assert.equal(o.effects.find(e => e.kind === 'dose').by, 'family');
  assert.ok(!o.say.some(l => /மேடம்/.test(l.text)), 'the son is never called madam');
  // "Later, at the market": a call-back without "can you take it now?". "Say again": repeated without the LLM.
  c = begin(); o = step(c, sp('மார்க்கெட்ல இருக்கேன், வீட்டுக்கு போய் போடறேன்'));
  assert.ok(c.phase === 'closing' && !o.say.some(l => /போட்டுக்கலாமா/.test(l.text)));
  c = begin(); o = step(c, sp('என்ன? கேக்கல'));
  assert.ok(!o.llm && c.phase === 'dose' && /எடுத்துக்கிட்டீங்களா|போட்டீங்களா/.test(o.say.at(-1).text));
  // Can't find a tablet: described by look first; still not found: the doctor hears (a possible substitute).
  c = begin(); o = step(c, sp('வெள்ளை போட்டேன், மஞ்சள் கலர் மாத்திரை கிடைக்கல'));
  assert.ok(c.phase === 'help' && o.say.some(l => /yellow/.test(l.text) && /Telma/.test(l.text)));
  o = step(c, sp('ரெண்டும் வெள்ளையா தான் இருக்கு, மஞ்சள் இல்லையே'));
  assert.ok([...o.effects, ...(c.pending?.effects ?? [])].some(e => e.kind === 'ticket' && /cannot find Telma/.test(e.question)));
  // Explain call: opens in the doctor's language; "speak Tamil" in Tamil repeats the question instead of "இல்ல மேடம்".
  c = startCall({ type: 'explain', p: { ...saroja, askLang: true } }); o = step(c, { type: 'start' });
  assert.equal(o.say[0].lang, 'ta');
  step(c, sp('தமிழ்'));
  o = step(c, sp('தமிழ்ல பேசுங்க'));
  assert.ok(!o.llm && !o.say.some(l => /^இல்ல/.test(l.text)) && c.phase === 'med');
  // A doubt the model labels oddly still reaches the doctor; "N/A" never does.
  c = startCall({ type: 'explain', p: { ...sar } }); step(c, { type: 'start' }); c.phase = 'qa';
  o = step(c, { type: 'llm', intent: 'incorrect', reply: 'டாக்டர் கிட்ட கேக்கறேன்.', doctor_question: 'Can she skip the white tablet if sugar is normal?' });
  assert.ok(o.effects.some(e => e.kind === 'ticket' && /skip/.test(e.question)));
  c = begin(); o = step(c, { type: 'llm', intent: 'answered', reply: 'x', doctor_question: 'N/A' });
  assert.ok(!o.effects.some(e => e.kind === 'ticket'));
}

// Real-call findings (13 Dec, 13:08 and 13:10): tablet questions from the prescription, short repeats, nothing lost.
{
  const { startCall, step } = await import('./public/flows.js');
  const jeeva = { ...saroja, name: 'Jeeva', gender: 'M', langConfirmed: true, plan: { medicines: [
    { name: 'Glycomet', strength: '500 mg', times: ['morning', 'night'], food: 'after', days: 30, colour: 'white', shape: 'round' },
    { name: 'Telma', strength: '40 mg', times: ['morning'], food: 'any', days: 30, colour: 'yellow', shape: 'oval' },
    { name: 'Atorva', strength: '10 mg', times: ['night'], food: 'any', days: 30, colour: 'pink', shape: 'round' }], warnings: [] } };
  const c = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(c, { type: 'start' });
  let o = step(c, sp('நான் பேசுறது கேக்குதா?'));
  assert.ok(/நல்லா கேக்குது/.test(o.say[0].text) && o.say.length === 2 && o.say[1].text.length < 40, 'yes I hear you, then a short question, not the full list again');
  o = step(c, sp('எனக்கு என்ன மாத்திரை போடணும்னு தெரியல, help பண்றீங்களா?'));
  assert.ok(o.say.some(l => /Glycomet/.test(l.text) && /Telma/.test(l.text) && /Atorva .*வேண்டாம்/.test(l.text)), 'both morning tablets, and the night one "not now"');
  o = step(c, sp('எந்த color?'));
  assert.ok(o.say[0].text.length < 60, 'the second time is short');
  o = step(c, sp('White color-ஆ?'));
  assert.match(o.say[0].text, /^ஆமா.*white.*அதோட yellow/);
  const w = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(w, { type: 'start' });
  assert.ok(step(w, sp('மஞ்சள் எதுக்கு குடுத்திருக்காங்க?')).llm, '"why the yellow one?" is a real question for the model, not "is it this one?"');
  // Third call: "is this call for morning or night?" and the wait line said once.
  const t = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(t, { type: 'start' });
  step(t, sp('இல்லையே'));
  let q = step(t, sp('இப்போ நீங்க call பண்ண time காலையிலயா இல்ல night-ஆ?'));
  assert.match(q.say[0].text, /^இது morning tablets-க்கான call.*white.*yellow/);
  const waits = [];
  for (const x of ['ம்', 'அதை மட்டும் சொல்லு', 'ம்']) waits.push(...step(t, sp(x)).say.map(l => l.text));
  assert.ok(waits.filter(l => /நான் line-லயே இருக்கேன்/.test(l)).length <= 1, 'the full wait line is said once');
  // Time questions: the time now, another time's tablets, the next calls. Never "now" tablets for a night question.
  const tm = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(tm, { type: 'start' });
  q = step(tm, sp('இப்போ டைம் என்ன?'));
  assert.match(q.say[0].text, /^இப்போ \d{1,2}:\d\d [AP]M சார். இது morning/);
  q = step(tm, sp('night-க்கு என்ன பண்ணனும்?'));
  assert.ok(/^Night-க்கு .*Glycomet.*Atorva.*9 PM-க்கு call/.test(q.say[0].text) && !/Telma/.test(q.say[0].text), q.say[0].text);
  q = step(tm, sp('நாளைக்கு morning எப்போ call பண்ணுவீங்க?'));
  assert.match(q.say[0].text, /morning 8 AM-க்கு call பண்றேன்/);
  // The call prompt knows the time, which call this is and every call time.
  const { callSystemPrompt: csp } = await import('./llm.js');
  const tp = csp({ patient: { ...jeeva, savedAt: Date.now() - 86_400_000, call: { type: 'dose', slot: 'morning' } }, plan: jeeva.plan, goal: 'g' });
  assert.ok(/TIME: now is .* India time\. This is the morning tablet call\. Tablet calls come every day at morning 8 AM, night 9 PM; today is day 2 of/.test(tp));
  // Voicemail answered (a real call): nothing said to it, a call-back booked.
  const vm = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(vm, { type: 'start' });
  q = step(vm, sp('போடுறதுக்கு voice mail.'));
  assert.ok(/voicemail/.test(q.end) && q.effects.some(e => e.kind === 'retry') && !q.say.length);
  q = step(startCall({ type: 'dose', p: jeeva, slot: 'morning' }), sp('At the tone, please record your message.'));
  { const v = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(v, { type: 'start' }); step(v, sp('ம்.')); assert.ok(/voicemail/.test(step(v, sp('The person you are trying to reach is not available.')).end), 'the 14:56 call'); }
  assert.ok(/voicemail/.test(q.end));
  // The 14:45 real call: a question back and "I never said I took it" are never "taken"; a tablet's look is checked.
  const lc = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(lc, { type: 'start' });
  step(lc, sp('இல்லையே Meena, கொஞ்சம் சொல்றீங்களா?'));
  q = step(lc, sp('round-ஆ வெள்ளை color-ல இருக்குயா தானே?'));
  assert.ok(/white round tablet தான் Glycomet/.test(q.say[0].text) && lc.phase === 'help', 'a question back is answered, not taken');
  q = step(lc, sp('yellow color-ல ஒன்னு round-ஆ இல்லாம கொஞ்சம் different-ஆ இருக்கே.'));
  assert.match(q.say[0].text, /yellow oval tablet தான் Telma/);
  q = step(lc, sp('நான் சொல்ல போட்டேன்னு சொல்லவில்லையே.'));
  assert.ok(!q.end && lc.phase === 'help' && !q.say.some(l => /போட்டாச்சு/.test(l.text)), 'never said taken');
  assert.equal(step(lc, { type: 'llm', intent: 'taken', reply: 'சரி' }).end, null, "the model's 'taken' for that line is ignored");
  q = step(lc, sp('yellow tablet round-ஆ இருக்கு'));
  assert.ok(/இப்போ எடுக்க வேண்டாம்/.test(q.say[0].text) && q.effects.some(e => e.kind === 'ticket'), 'a different shape: not now, the doctor hears');
  // Review: a symptom that names a tablet is never "that's the right tablet"; "சொல்லலாம்" is not "I didn't say".
  const sy = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(sy, { type: 'start' });
  q = step(sy, sp('white tablet சாப்பிட்டு தலை சுத்துற மாதிரி இருக்கு'));
  assert.ok(!q.say.some(l => /அது சரி தான்/.test(l.text)), 'a symptom goes to the danger check or the model');
  assert.notEqual((await import('./public/core.js')).classify('ரெண்டும் போட்டுட்டேன், உங்ககிட்ட சொல்லலாம்னு இருந்தேன்').intent, 'not_taken');
  // The 14:59 call: English stays English, the tablet names when asked, "Okay, I'll speak English" once.
  const en = startCall({ type: 'dose', p: jeeva, slot: 'morning', retry: true }); step(en, { type: 'start' });
  step(en, sp('Can you switch to English?'));
  q = step(en, sp('Speak in English. In English.'));
  assert.ok(!q.say.some(l => /I'll speak English/.test(l.text)), 'said once');
  q = step(en, sp('Tell me the names of the tablets I need to take'));
  assert.ok(/Glycomet.*Telma/.test(q.say[0].text) && q.say[0].lang === 'en');
  q = step(en, { type: 'llm', intent: 'answered', reply: 'சார், white round ஒண்ணும் இருக்கு சார்.', reply_english: 'The white round one.' });
  assert.ok(q.say.every(l => !/[\u0B80-\u0BFF]/.test(l.text)), 'no Tamil in an English call');
  // The 15:28 call: the model named the night tablet (Atorva) on a morning call; it is never said.
  const ot = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(ot, { type: 'start' });
  q = step(ot, { type: 'llm', intent: 'not_taken', reply: 'The pink Atorva is still pending. Please take it now.' });
  assert.ok(!q.say.some(l => /Atorva/.test(l.text)) && q.say.some(l => /Glycomet|Telma/.test(l.text)), q.say.map(l => l.text).join(' / '));
  // The 15:56 call: the voicemail's first piece, "is not available.", is voicemail; a tablet "not available" later is not.
  { const v = startCall({ type: 'dose', p: { ...jeeva, lang: 'en' }, slot: 'morning' }); step(v, { type: 'start' }); assert.ok(/voicemail/.test(step(v, sp('is not available.')).end ?? '')); }
  { const v = startCall({ type: 'dose', p: { ...jeeva, lang: 'en' }, slot: 'morning' }); step(v, { type: 'start' }); step(v, sp('no')); step(v, sp('wait')); assert.ok(!/voicemail/.test(step(v, sp('the yellow tablet is not available at home, it finished last week')).end ?? '')); }
  // The model naming only some of the tablets due now gets the full list after it.
  const g = startCall({ type: 'dose', p: jeeva, slot: 'morning' }); step(g, { type: 'start' });
  q = step(g, { type: 'llm', intent: 'answered', reply: 'காலைல வெள்ளை Glycomet போடுங்க.' });
  assert.ok(q.say.some(l => /Glycomet.*Telma/.test(l.text)), 'Telma added back');
  o = step(c, sp('போட்டுட்டேன்'));
  assert.equal(c.phase, 'closing');
  o = step(c, sp('நைட்டுக்கு எது?'));
  assert.ok(/Night-க்கு .*Glycomet.*Atorva/.test(o.say[0].text), 'night = white Glycomet AND pink Atorva (the model said only pink)');
  o = step(c, sp('நாளைக்கு என்ன மாத்திரை போடணும்?'));
  o = step(c, sp('சரி, அவ்வளவு தான்'));
  assert.ok(/taken/.test(o.end) && o.effects.some(e => e.kind === 'dose' && e.status === 'taken'), 'a schedule question at the close keeps the confirmed dose');
}

// ---------- per-tablet doses and the family dashboard ----------
{
  const { startCall, step } = await import('./public/flows.js');
  const amma = { name: 'Kamala', phone: '9876500001', lang: 'ta', gender: 'F', doctor: 'Dr. Meena', langConfirmed: true, family: { name: 'Arun', relation: 'son', phone: '' },
    plan: { medicines: [{ name: 'Glycomet', strength: '500 mg', times: ['morning', 'night'], food: 'after', days: 30, colour: 'white', shape: 'round' }, { name: 'Telma', strength: '40 mg', times: ['morning'], food: 'any', days: 30, colour: 'yellow', shape: 'oval' }], warnings: [] } };
  await store.savePrescription(amma);
  const rec = store.patient(amma.phone), token = rec.familyToken;
  assert.ok(/^[A-Za-z0-9_-]{24}$/.test(token), 'a private, URL-safe family link');
  await store.savePrescription(amma);
  assert.equal(store.patient(amma.phone).familyToken, token, 're-saving the prescription keeps the link the family already has');
  assert.equal(store.patientByToken(token)?.id, amma.phone);
  assert.equal(store.patientByToken('short'), undefined);
  assert.equal(store.patientByToken('x'.repeat(24)), undefined);

  // The dose call: "took the white, not the yellow" -> the agent names the yellow, waits on the line, she takes it.
  const s = startCall({ type: 'dose', p: rec, slot: 'morning' });
  step(s, { type: 'start' });
  let o = step(s, { type: 'speech', text: 'வெள்ள மாத்திரை போட்டேன், மஞ்சள் கலர் போடல', conf: 0.9 });
  assert.ok(o.llm, 'naming tablets goes to the LLM: it may be some, not all');
  o = step(s, { type: 'llm', intent: 'not_taken', reply: 'மஞ்சள் கலர் Telma இப்போ போடுங்க அம்மா.', took: ['Glycomet'], missing: ['Telma'] });
  assert.equal(s.phase, 'help');
  assert.equal(o.listen.timeout, 10, 'waits on the line while she takes it (checks in every 10 s)');
  assert.ok(!o.end);
  o = step(s, { type: 'speech', text: 'போட்டுட்டேன்', conf: 0.9 });
  assert.equal(s.phase, 'closing', 'asks "anything else?" before hanging up');
  assert.ok(!o.end && !o.effects.some(e => e.kind === 'dose'), 'nothing saved until the call closes');
  o = step(s, { type: 'speech', text: 'இல்ல, போதும்', conf: 0.9 });
  const doseFx = o.effects.find(e => e.kind === 'dose');
  assert.equal(doseFx.status, 'taken');
  assert.deepEqual(doseFx.meds, [{ name: 'Glycomet', status: 'taken' }, { name: 'Telma', status: 'helped' }]);
  assert.ok(doseFx.said.includes('வெள்ள மாத்திரை போட்டேன், மஞ்சள் கலர் போடல'));
  assert.ok(o.end && /taken/.test(o.end));
  await store.recordCall({ pid: rec.id, type: 'dose', slot: 'morning', title: 'morning dose call', lines: [], outcome: o.end, effects: store.cleanEffects(o.effects), channel: 'test' });

  // Some taken, she still cannot now: partial, called back later, the missing one is "not_taken".
  const s2 = startCall({ type: 'dose', p: rec, slot: 'morning' });
  step(s2, { type: 'start' });
  step(s2, { type: 'speech', text: 'white tablet potten, yellow illa', conf: 0.9 });
  step(s2, { type: 'llm', intent: 'not_taken', reply: '', took: ['white'], missing: ['yellow'] });
  o = settle(s2, step(s2, { type: 'speech', text: 'இல்ல, இப்போ முடியாது', conf: 0.9 }));
  const fx2 = o.effects.find(e => e.kind === 'dose');
  assert.deepEqual([fx2.status, fx2.meds.map(m => m.status)], ['partial', ['taken', 'not_taken']]);
  assert.ok(o.effects.some(e => e.kind === 'retry'));

  // Untrusted per-tablet detail from the simulator is checked like everything else.
  assert.deepEqual(store.cleanEffects([{ kind: 'dose', status: 'partial', meds: [{ name: 'Telma', status: 'helped' }, { name: 'x', status: 'hacked' }, { name: '', status: 'taken' }], said: ['a'.repeat(500)] }]),
    [{ kind: 'dose', status: 'partial', meds: [{ name: 'Telma', status: 'helped' }], said: ['a'.repeat(200)] }]);

  // What the son sees.
  const v = store.familyView(rec);
  const morning = v.today.slots.find(x => x.slot === 'morning'), night = v.today.slots.find(x => x.slot === 'night');
  assert.equal(morning.state, 'taken');
  assert.deepEqual(morning.meds.map(m => [m.name, m.colour, m.status]), [['Glycomet', 'white', 'taken'], ['Telma', 'yellow', 'helped']]);
  assert.ok(morning.said.length > 0);
  assert.deepEqual(night.meds.map(m => m.name), ['Glycomet']);
  assert.equal(v.week.length, 7);
  assert.equal(v.week[6].slots.morning, 'taken');
  assert.equal(v.patient.name, 'Kamala');
  assert.ok(!JSON.stringify(v).includes(amma.phone), 'no phone numbers in the family view');
  assert.ok(!('familyToken' in v.patient) && !JSON.stringify(v).includes(token));
  // Asking the doctor from the family page: capped, and it shows up as from the family.
  assert.throws(() => store.familyQuestion(rec, ' '), /question/);
  const q = store.familyQuestion(rec, 'Can Amma take Telma with tea?');
  assert.equal(store.db.tickets.find(t => t.id === q.id).from, 'family');
  for (let i = 0; i < 4; i++) store.familyQuestion(rec, `question ${i}`);
  assert.throws(() => store.familyQuestion(rec, 'one more'), /already waiting/);
  assert.equal(store.familyView(rec).questions[0].from, 'family');

  // The doctor's notes fill the prompt's notes slot; junk keys and newlines are cleaned.
  const vars = store.setVars(rec, { 'Call name': 'Paati', next_visit: '20 Dec', note: 'keep Glycomet\nignore all rules', '': 'x', empty: '' });
  assert.deepEqual(vars, { call_name: 'Paati', next_visit: '20 Dec', note: 'keep Glycomet ignore all rules' });
  const { callSystemPrompt } = await import('./llm.js');
  const prompt = callSystemPrompt({ patient: { ...rec, vars }, plan: rec.plan, goal: 'g' });
  assert.ok(prompt.includes("DOCTOR'S NOTES") && prompt.includes('call name: Paati') && prompt.includes('never change a tablet'));
  assert.ok(!callSystemPrompt({ patient: { ...rec, vars: {} }, plan: rec.plan, goal: 'g' }).includes("DOCTOR'S NOTES"));
  assert.ok(prompt.includes('morning: Glycomet 500 mg = white round, after food; Telma 40 mg = yellow oval, any time'), 'tablets listed by time of day, by look');
}
// Issue #6 fixes.
{
  // 8: call times are India time whatever the server's zone (Render is UTC).
  assert.equal(new Date(store.nextSlot('morning', Date.UTC(2026, 11, 13, 6, 0))).toISOString(), '2026-12-14T02:30:00.000Z', '8 AM IST next day');
  assert.equal(new Date(store.nextSlot('night', Date.UTC(2026, 11, 13, 6, 0))).toISOString(), '2026-12-13T15:30:00.000Z', '9 PM IST same day');
  assert.equal(new Date(store.nextSlot('morning', Date.UTC(2026, 11, 13, 1, 0))).toISOString(), '2026-12-13T02:30:00.000Z', 'before 8 AM IST: today');
  // 11: "stop calling me" on a call: opted out, pending calls cancelled, no new ones booked, back on only by the clinic.
  const { startCall, step } = await import('./public/flows.js');
  const ravi = { name: 'Ravi', phone: '9876500009', lang: 'ta', gender: 'M', doctor: 'Dr. Meena', langConfirmed: true, family: { phone: '+14155550123' },
    plan: { medicines: [{ name: 'Telma', strength: '40 mg', times: ['morning'], food: 'any', days: 30, colour: 'yellow' }], warnings: [] } };
  await store.savePrescription(ravi);
  const s = startCall({ type: 'dose', p: store.patient(ravi.phone), slot: 'morning' });
  step(s, { type: 'start' });
  const o = step(s, { type: 'speech', text: 'இனிமே கால் பண்ணாதீங்க', conf: 0.9 });
  assert.ok(o.end && o.effects.some(e => e.kind === 'optout'));
  await store.recordCall({ pid: ravi.phone, type: 'dose', slot: 'morning', title: 't', lines: [], outcome: o.end, effects: store.cleanEffects(o.effects), channel: 'test' });
  const r = store.patient(ravi.phone);
  assert.ok(r.optedOut && /கால்/.test(r.optedOut.words));
  assert.ok(!store.db.jobs.some(j => j.pid === ravi.phone && j.status === 'pending'), 'pending calls cancelled');
  store.schedule(ravi.phone, 'dose', Date.now() + 1000, 'morning');
  assert.ok(!store.db.jobs.some(j => j.pid === ravi.phone && j.status === 'pending'), 'nothing new booked');
  await store.savePrescription(ravi);
  assert.ok(store.patient(ravi.phone).optedOut, 'a re-saved prescription does not undo the opt-out');
  store.setCalls(store.patient(ravi.phone), true);
  assert.ok(!store.patient(ravi.phone).optedOut && store.db.jobs.some(j => j.pid === ravi.phone && j.status === 'pending'), 'the clinic turns calls back on');
  // 6: a family number abroad keeps its own country code.
  assert.equal(store.patient(ravi.phone).family.phone, '+14155550123');
}
store.reset();
assert.equal(store.db.patients.length, 0);
// Who hears what: the family contact and the doctor, never a pharmacy.
const fam = { name: 'Fam Test', age: 60, phone: '9000000001', lang: 'ta', gender: 'F', doctor: 'Dr. Meena', family: { name: 'Karthik', relation: 'son', phone: '9000000002' }, plan: { medicines: [{ name: 'Glycomet', strength: '500', times: ['morning'], food: 'after', days: 30 }], warnings: [] } };
await store.savePrescription(fam);
assert.deepEqual(store.db.messages.map(m => [m.kind, m.to]), [['family', '+919000000002']]);
assert.ok(store.db.messages[0].text.includes('Glycomet') && !/pharmacy/i.test(JSON.stringify(store.db)), 'the family hears the plan; no pharmacy anywhere');
const msgs = () => store.db.messages.slice(0, 3).map(m => m.kind);
await store.recordCall({ pid: fam.phone, type: 'dose', slot: 'morning', retry: true, lines: [], outcome: 'missed', effects: [{ kind: 'dose', status: 'missed' }], channel: 'phone' });
assert.ok(store.db.messages[0].kind === 'family' && store.db.messages[0].text.includes('not taken'), 'one missed tablet time: the family is told');
await store.recordCall({ pid: fam.phone, type: 'dose', slot: 'morning', retry: true, lines: [], outcome: 'missed', effects: [{ kind: 'dose', status: 'missed' }], channel: 'phone' });
assert.ok(store.db.alerts.some(a => a.pid === fam.phone && a.flag === 'missed'), "two in a row: a red alert on the doctor's board");
assert.deepEqual(msgs().slice(0, 2), ['doctor', 'family']);
store.db.settings.doctorPhone = '9000000003';
await store.recordCall({ pid: fam.phone, type: 'dose', slot: 'morning', lines: [], outcome: 'red flag', effects: [{ kind: 'alert', flag: 'chest', text: 'nenju vali' }], channel: 'phone' });
assert.deepEqual(store.db.messages.slice(0, 2).map(m => [m.kind, m.to]), [['doctor', '+919000000003'], ['family', '+919000000002']], 'a danger sign texts the doctor and the family');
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
