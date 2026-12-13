// Stand-in for the v2 backend while it is being built: answers every route in docs/api-contract.md
// with the same shapes, from sample data kept in this browser. Nothing is called, texted or sent.
const KEY = 'carering.v2.mock';
const DAY = 86_400_000;
const IST = 'Asia/Kolkata';
const ymd = (t = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date(t));
const D = n => ymd(Date.now() + n * DAY);
const at = (n, hm) => new Date(`${D(n)}T${hm}:00+05:30`).toISOString();
const SLOT_TIME = { morning: '08:00', afternoon: '14:00', night: '21:00' };
const id = p => `${p}${Math.random().toString(36).slice(2, 8)}`;
const TAKEN = ['took', 'took_after_help', 'family_confirmed', 'given_by_guardian'];

function med(o) { return { generic: '', qty: 1, food: 'any', sos: null, critical: false, dispense: 'given', ...o }; }

function seed() {
  const consent = (voice, limits = []) => ({ visit: { at: at(-8, '10:06'), by: 'Dr. Meena' }, voice, limits });
  const ravi = { id: 'g1', name: 'Ravi', relation: 'son', phone: '+971501234567', channel: 'whatsapp', timeZone: 'Asia/Dubai', status: 'joined' };
  const patients = [
    { id: 'p1', name: 'Saroja', age: 68, gender: 'F', language: 'Tamil', phone: '+919000000168', town: 'Madurai', conditions: 'Type 2 diabetes, hypertension',
      sharedPhoneWith: [{ id: 'p2', name: 'Raman' }], consent: consent('confirmed'), hearingMode: false, guardians: [ravi],
      pharmacy: { name: 'City Pharmacy', state: 'substituted' }, warnings: 'Giddiness, leg swelling', advice: 'Walk 30 minutes daily, less salt', followUp: D(82),
      medicines: [
        med({ id: 'm1', brand: 'Glycomet', generic: 'Metformin', strength: '500 mg', colour: 'white', shape: 'round', times: ['morning', 'night'], food: 'after', days: 90 }),
        med({ id: 'm2', brand: 'Telmikind', generic: 'Telmisartan', strength: '40 mg', colour: 'white', shape: 'oval', times: ['morning'], days: 90, critical: true, dispense: 'substitute', prescribedBrand: 'Telma' }),
        med({ id: 'm3', brand: 'Atorva', generic: 'Atorvastatin', strength: '10 mg', colour: 'pink', shape: 'round', times: ['night'], days: 90 }),
        med({ id: 'm4', brand: 'Dolo', generic: 'Paracetamol', strength: '650 mg', colour: 'white', shape: 'long', times: [], days: 5, sos: { maxPerDay: 3, reason: 'fever or body pain' } }),
      ], courseStart: D(-8), days: 90, delivery: { sms: 'delivered', explainCall: 'done' }, approvedAt: at(-8, '10:06') },
    { id: 'p2', name: 'Raman', age: 72, gender: 'M', language: 'Tamil', phone: '+919000000168', town: 'Madurai', conditions: 'Hypertension',
      sharedPhoneWith: [{ id: 'p1', name: 'Saroja' }], consent: consent('pending'), hearingMode: true, guardians: [{ ...ravi, id: 'g2' }],
      pharmacy: { name: 'City Pharmacy', state: 'dispensed' }, warnings: 'Chest pain, fainting', advice: '',
      medicines: [med({ id: 'm5', brand: 'Amlong', generic: 'Amlodipine', strength: '5 mg', colour: 'white', shape: 'round', times: ['morning'], days: 30 })],
      courseStart: D(-2), days: 30, delivery: { sms: 'delivered', explainCall: 'done' }, approvedAt: at(-2, '11:40') },
    { id: 'p3', name: 'Murugan', age: 54, gender: 'M', language: 'English', phone: '+919000000354', town: 'Chennai', conditions: 'Heart failure',
      sharedPhoneWith: [], consent: consent('limited', ['no_family_updates']), hearingMode: false,
      guardians: [{ id: 'g3', name: 'Priya', relation: 'daughter', phone: '+919000000454', channel: 'sms', timeZone: IST, status: 'joined' }],
      pharmacy: { name: 'Sri Balaji Medicals', state: 'dispensed' }, warnings: 'Breathlessness, leg swelling, weight gain over 2 kg',
      medicines: [
        med({ id: 'm6', brand: 'Lasix', generic: 'Furosemide', strength: '40 mg', colour: 'white', shape: 'round', times: ['morning'], days: 60, critical: true }),
        med({ id: 'm7', brand: 'Cardivas', generic: 'Carvedilol', strength: '6.25 mg', colour: 'yellow', shape: 'oval', times: ['morning', 'night'], food: 'after', days: 60 }),
      ], courseStart: D(-12), days: 60, delivery: { sms: 'failed', explainCall: 'done' }, approvedAt: at(-12, '17:20') },
    { id: 'p4', name: 'Lakshmi', age: 61, gender: 'F', language: 'Hindi', phone: '+919000000461', town: 'Hosur', conditions: 'Hypothyroidism',
      sharedPhoneWith: [], consent: consent('confirmed'), hearingMode: false, guardians: [],
      pharmacy: null, warnings: 'Fast heartbeat, chest pain',
      medicines: [
        med({ id: 'm8', brand: 'Thyronorm', generic: 'Levothyroxine', strength: '50 mcg', colour: 'white', shape: 'round', times: ['morning'], food: 'before', days: 90 }),
        med({ id: 'm9', brand: 'Pan', generic: 'Pantoprazole', strength: '40 mg', colour: 'yellow', shape: 'oval', times: ['morning'], food: 'before', days: 30 }),
      ], courseStart: D(-5), days: 90, delivery: { sms: 'delivered', explainCall: 'unsure' }, approvedAt: at(-5, '12:15') },
    { id: 'p5', name: 'Kamala', age: 67, gender: 'F', language: 'Tamil', phone: '+919000000567', town: 'Trichy', conditions: 'After angioplasty',
      sharedPhoneWith: [], consent: consent('confirmed'), hearingMode: false,
      guardians: [{ id: 'g5', name: 'Senthil', relation: 'son', phone: '+16475550123', channel: 'email', email: 'senthil@example.com', timeZone: 'America/Toronto', status: 'invited' }],
      pharmacy: { name: 'City Pharmacy', state: 'dispensed' }, warnings: 'Chest pain, bleeding',
      medicines: [med({ id: 'm10', brand: 'Ecosprin', generic: 'Aspirin', strength: '75 mg', colour: 'orange', shape: 'round', times: ['night'], food: 'after', days: 30 })],
      courseStart: D(-25), days: 30, delivery: { sms: 'whatsapp', explainCall: 'done' }, approvedAt: at(-25, '09:30') },
    { id: 'p6', name: 'Arjun', age: 45, gender: 'M', language: 'English', phone: '+919000000645', town: 'Madurai', conditions: 'Chest infection',
      sharedPhoneWith: [], consent: consent('confirmed'), hearingMode: false, guardians: [], pharmacy: { name: 'City Pharmacy', state: 'dispensed' }, warnings: 'High fever, breathlessness',
      medicines: [med({ id: 'm11', brand: 'Azithral', generic: 'Azithromycin', strength: '500 mg', colour: 'white', shape: 'long', times: ['morning'], days: 5 })],
      courseStart: D(-20), days: 5, delivery: { sms: 'delivered', explainCall: 'done' }, approvedAt: at(-20, '16:00') },
  ];

  // Seven days of doses; special cases follow the workflow story.
  const doses = [];
  const special = {
    'p1|-6|night': ['given_by_guardian', 'Not answered twice. Ravi called her, then marked it given.'],
    'p1|0|morning': [{ m1: 'took', m2: 'took_after_help' }, 'She said she could not find the second one; found it by colour.'],
    'p1|-1|night': ['unclear', 'Call turned into a red flag: giddiness.'],
    'p2|0|morning': ['family_confirmed', 'Ravi answered and confirmed.'],
    'p3|-1|night': ['missed', 'Not answered after the call back.'],
    'p3|0|morning': ['missed', 'Not answered after the call back.'],
    'p4|-3|morning': ['unclear', 'Too noisy; keys offered, no answer.'],
    'p4|-2|morning': ['double_dose', 'Took the white one twice by mistake.'],
  };
  for (const p of patients.filter(p => p.id !== 'p6')) {
    const start = Math.max(-6, -Math.floor((Date.now() - new Date(`${p.courseStart}T00:00:00+05:30`)) / DAY));
    for (let n = start; n <= 0; n++) for (const slot of ['morning', 'afternoon', 'night']) {
      const ms = p.medicines.filter(m => m.times.includes(slot));
      if (!ms.length) continue;
      const due = new Date(`${D(n)}T${SLOT_TIME[slot]}:00+05:30`).getTime() > Date.now();
      const sp = special[`${p.id}|${n}|${slot}`];
      const per = sp?.[0];
      const tablets = ms.map(m => ({ mid: m.id, status: due ? 'scheduled' : typeof per === 'object' ? per[m.id] ?? 'took' : per ?? 'took' }));
      const st = tablets.map(t => t.status);
      const outcome = st.includes('missed') ? 'missed' : st.includes('double_dose') ? 'double_dose' : st.includes('unclear') ? 'unclear'
        : st.includes('scheduled') ? 'scheduled' : st.find(s => s !== 'took') ?? 'took';
      doses.push({ id: `d-${p.id}-${n}-${slot}`, pid: p.id, date: D(n), slot, time: SLOT_TIME[slot], tablets, outcome, note: sp?.[1], callId: due ? undefined : `c-${p.id}-${n}-${slot}` });
    }
  }

  const flags = [
    { id: 'f1', pid: 'p1', kind: 'Giddiness', quote: 'தலை சுத்துது, கொஞ்சம் மயக்கமா இருக்கு', translation: 'My head is spinning, I feel a little faint.',
      toldPatient: 'Go to hospital now, or call 108 now. I am telling Dr. Meena and Ravi. Ravi was offered on the line and joined the call.', raisedAt: at(-1, '21:04'), callId: 'c-p1--1-night', status: 'new' },
    { id: 'f2', pid: 'p3', kind: 'Critical medicine missed', quote: '', translation: 'Lasix (white round, critical) not confirmed at 9 PM yesterday or 8 AM today after call backs.',
      toldPatient: 'No answer on either call. Priya was not told the details: Murugan asked to keep updates private, so she got a check-on-him message only.', raisedAt: at(0, '08:35'), callId: 'c-p3-0-morning', status: 'new' },
    { id: 'f3', pid: 'p4', kind: 'Double dose', quote: 'सफ़ेद वाली गोली दो बार ले ली', translation: 'I took the white tablet twice.',
      toldPatient: 'I am telling Dr. Meena right now. If you feel unwell, go to hospital or call 108.', raisedAt: at(-2, '08:06'), callId: 'c-p4--2-morning',
      status: 'handled', note: 'Called her. Single extra dose of thyroxine, no action. Asked her to keep the strip by the kettle.', handledAt: at(-2, '10:30') },
  ];
  const questions = [
    { id: 'q1', pid: 'p1', askedBy: 'patient', language: 'Tamil', text: 'சுகர் நார்மலா இருந்தா மாத்திரை ஸ்கிப் பண்ணலாமா?', translation: 'Can I skip the tablet if my sugar is normal?',
      askedAt: at(0, '11:20'), replyBy: at(0, '18:00'), status: 'waiting', assignedTo: 'doctor', callId: 'c-p1-0-morning' },
    { id: 'q2', pid: 'p4', askedBy: 'patient', language: 'Hindi', text: 'क्या मैं थायरॉइड की गोली चाय के साथ ले सकती हूँ?', translation: 'Can I take the thyroid tablet with tea?',
      askedAt: at(-1, '09:10'), replyBy: at(-1, '17:00'), status: 'waiting', assignedTo: 'covering', callId: 'c-p4--1-morning' },
    { id: 'q3', pid: 'p3', askedBy: 'guardian', language: 'English', text: 'Can he take the water tablet at night instead? He travels early in the morning.', translation: '',
      askedAt: at(0, '07:45'), replyBy: at(0, '19:45'), status: 'waiting', assignedTo: 'doctor' },
    { id: 'q4', pid: 'p5', askedBy: 'patient', language: 'Tamil', text: 'பல் டாக்டர் கிட்ட போறேன், ஆஸ்பிரின் நிறுத்தணுமா?', translation: 'I am going to the dentist. Should I stop the aspirin?',
      askedAt: at(-3, '10:00'), replyBy: at(-3, '18:00'), status: 'called_back', assignedTo: 'doctor',
      answer: { doctorText: 'Do not stop it. Tell the dentist you take Ecosprin 75.', spoken: 'நிறுத்தாதீங்க. பல் டாக்டர் கிட்ட Ecosprin 75 சாப்பிடுறேன்னு சொல்லுங்க.', back: 'Do not stop. Tell the dentist "I take Ecosprin 75".', lang: 'Tamil', at: at(-3, '13:10') } },
  ];

  const t = (who, text, en, intent, tech) => ({ who, text, en, intent, tech });
  const calls = [
    { id: 'c-p1--8-explain', pid: 'p1', type: 'explain', startedAt: at(-8, '11:05'), language: 'Tamil', attempt: 1, durationS: 232, identity: 'patient', result: 'completed', outcomes: ['took'],
      turns: [
        t('agent', '[Dr. Meena\'s recorded voice] வணக்கம், நான் டாக்டர் மீனா. CareRing உங்க மாத்திரைகளை விளக்கும்; கவனமா கேளுங்க.', 'Namaste, this is Dr. Meena. CareRing will explain your tablets; please listen.'),
        t('agent', 'நான் சரோஜா அம்மா கிட்ட பேசுறேனா?', 'Am I speaking with Saroja amma?'),
        t('patient', 'ஆமா, சரோஜா தான்.', 'Yes, this is Saroja.', 'identity_confirmed'),
        t('agent', 'தமிழ், ஹிந்தி, இங்கிலீஷ், எதுல பேசலாம்?', 'Tamil, Hindi or English?'),
        t('patient', 'தமிழ்', 'Tamil', 'language: ta'),
        t('agent', 'உங்க மாத்திரை நேரத்துக்கு கூப்பிடுவோம், உங்க மகன் ரவிக்கும் சொல்லுவோம். சரியா?', 'We will call you at your tablet times and tell your son Ravi how you are doing. Is that all right?'),
        t('patient', 'சரி, பரவாயில்ல.', 'Okay, that is fine.', 'consent: confirmed'),
        t('agent', 'வெள்ளை உருண்டை மாத்திரை, Glycomet. காலையிலும் ராத்திரியும், சாப்பிட்ட அப்புறம். எப்போ சாப்பிடுவீங்க?', 'The white round tablet, Glycomet: morning and night, after food. When will you take it?'),
        t('patient', 'காலையில மட்டும்', 'Only in the morning', 'teach-back: wrong', { stt: 'saaras', llm: 'rules', tts: 'bulbul', ms: 640 }),
        t('agent', 'இல்ல அம்மா, காலையும் ராத்திரியும். இன்னொரு தடவை சொல்லுங்க?', 'Not quite: morning and night. Once more?'),
        t('patient', 'காலையிலும் ராத்திரியும், சாப்பிட்டு', 'Morning and night, after eating', 'teach-back: correct', { stt: 'saaras', llm: 'rules', tts: 'bulbul', ms: 590 }),
      ] },
    { id: 'c-p1-0-morning', pid: 'p1', type: 'dose', slot: 'morning', startedAt: at(0, '08:00'), language: 'Tamil', attempt: 1, durationS: 96, identity: 'patient', result: 'completed', outcomes: ['took', 'took_after_help', 'question'],
      turns: [
        t('agent', 'நான் சரோஜா அம்மா கிட்ட பேசுறேனா?', 'Am I speaking with Saroja amma?'), t('patient', 'ஆமா', 'Yes', 'identity_confirmed'),
        t('agent', 'காலை மாத்திரை நேரம்: வெள்ளை உருண்டை, வெள்ளை முட்டை வடிவம். சாப்டீங்களா?', 'Morning tablets: the white round one and the white oval one. Have you taken them?'),
        t('patient', 'உருண்டை சாப்டேன், இன்னொன்னு எது தெரியல', 'I took the round one, I do not know which the other is', 'took_partial', { stt: 'saaras', llm: 'gpt-oss-120b', tts: 'bulbul', ms: 910 }),
        t('agent', 'முட்டை வடிவ வெள்ளை மாத்திரை, Telmikind. கவர்ல நீளமா இருக்கும். கிடைச்சுதா?', 'The white oval one, Telmikind; it is the longer strip. Found it?'),
        t('patient', 'கிடைச்சுது, சாப்டேன். சுகர் நார்மலா இருந்தா ஸ்கிப் பண்ணலாமா?', 'Found it, took it. Can I skip if my sugar is normal?', 'ask_doctor', { stt: 'saaras', llm: 'gpt-oss-120b', tts: 'bulbul', ms: 1040 }),
        t('agent', 'அதை டாக்டர் மீனா கிட்ட கேட்டு இன்னைக்கு சாயங்காலத்துக்குள்ள சொல்றேன்.', 'I will ask Dr. Meena and tell you by this evening.'),
      ] },
    { id: 'c-p1--1-night', pid: 'p1', type: 'dose', slot: 'night', startedAt: at(-1, '21:00'), language: 'Tamil', attempt: 1, durationS: 141, identity: 'patient', result: 'completed', outcomes: ['red_flag'],
      turns: [
        t('agent', 'நான் சரோஜா அம்மா கிட்ட பேசுறேனா?', 'Am I speaking with Saroja amma?'), t('patient', 'ஆமா', 'Yes', 'identity_confirmed'),
        t('agent', 'ராத்திரி மாத்திரை நேரம். சாப்டீங்களா?', 'Night tablet time. Have you taken them?'),
        t('patient', 'தலை சுத்துது, கொஞ்சம் மயக்கமா இருக்கு', 'My head is spinning, I feel a little faint', 'red_flag: giddy', { stt: 'saaras', llm: 'rules', tts: 'bulbul', ms: 380 }),
        t('agent', 'உடனே ஹாஸ்பிட்டலுக்கு போங்க, இல்லனா இப்பவே 108-க்கு கூப்பிடுங்க. டாக்டர் மீனாவுக்கும் ரவிக்கும் சொல்றேன். ரவியை இந்த கால்ல சேர்க்கட்டுமா?', 'Go to hospital now, or call 108 now. I am telling Dr. Meena and Ravi. Shall I add Ravi to this call?'),
        t('patient', 'சரி', 'Yes', 'connect_family'),
        t('family', 'Amma, I am calling Selvi aunty to take you now.', '', 'family_joined'),
      ] },
    { id: 'c-p3-0-morning', pid: 'p3', type: 'dose', slot: 'morning', startedAt: at(0, '08:30'), language: 'English', attempt: 2, durationS: 0, identity: 'not_confirmed', result: 'not_answered', outcomes: ['missed'], turns: [] },
    { id: 'c-p2-0-morning', pid: 'p2', type: 'dose', slot: 'morning', startedAt: at(0, '08:02'), language: 'Tamil', attempt: 1, durationS: 64, identity: 'guardian', result: 'answered_by_family', outcomes: ['family_confirmed'],
      turns: [
        t('agent', 'இது ராமன் ஐயா மாத்திரை பத்தி. நான் ராமன் ஐயா கிட்ட பேசுறேனா?', 'This is about Raman ayya\'s tablets. Am I speaking with Raman ayya?'),
        t('family', 'No, this is Ravi, his son. I am with him this week.', '', 'guardian_identified'),
        t('agent', 'Thank you Ravi. Has he taken the white round tablet, Amlong, this morning?', ''),
        t('family', 'Yes, I gave it after breakfast.', '', 'family_confirmed'),
      ] },
    { id: 'c-p4--5-explain', pid: 'p4', type: 'explain', startedAt: at(-5, '13:15'), language: 'Hindi', attempt: 1, durationS: 205, identity: 'patient', result: 'completed', outcomes: ['unclear'],
      turns: [
        t('agent', 'क्या मैं लक्ष्मी जी से बात कर रही हूँ?', 'Am I speaking with Lakshmi ji?'), t('patient', 'हाँ', 'Yes', 'identity_confirmed'),
        t('agent', 'पीली अंडाकार गोली, Pan, कब लेंगी?', 'When will you take the yellow oval tablet, Pan?'),
        t('patient', 'रात को खाने के बाद', 'At night after food', 'teach-back: wrong'),
        t('agent', 'नहीं जी, सुबह खाने से पहले। एक बार फिर बताइए?', 'Not quite: morning before food. Once more?'),
        t('patient', 'पता नहीं, बेटी को पूछूँगी', 'I am not sure, I will ask my daughter', 'teach-back: unsure'),
      ] },
  ];

  const settings = {
    doctor: { name: 'Dr. Meena', qualification: 'MBBS, MD (General Medicine)', regNo: 'TNMC 84213', clinic: 'Government OPD, Madurai', address: 'Goripalayam, Madurai 625002' },
    defaults: { language: 'Tamil', callTimes: { ...SLOT_TIME } }, pharmacies: ['City Pharmacy', 'Sri Balaji Medicals'],
    messages: {
      refill: 'CareRing: {name}, your {tablet} tablets will run out in {days} days. Please buy more. - {clinic}',
      outOfStock: 'CareRing: {tablet} is not available at {pharmacy} today. - {clinic}',
      missed: 'CareRing: {name} has not confirmed the {time} tablets after two calls. Please check on them. - {clinic}',
      courseEnd: 'CareRing: {name}, your course with {doctor} is complete. Next visit: {followUp}. - {clinic}',
    },
    instructions: [
      { id: 'i1', situation: 'A tablet is late, within 4 hours', says: 'Take it now, then the next one at the usual time.' },
      { id: 'i2', situation: 'A tablet is more than 4 hours late', says: 'Skip it. Take the next one at the usual time. Do not take two together.' },
    ],
    covering: { name: 'Dr. Arul', phone: '+919000000999' }, replyWithinHours: 8, intro: { at: at(-30, '18:00') }, summary: { on: true, time: '07:30' },
  };
  const saved = [
    { id: 's1', title: 'Do not stop before tests', text: 'Do not stop any tablet before your blood test. Take them as usual.' },
    { id: 's2', title: 'Tea and thyroid tablet', text: 'Take the thyroid tablet with plain water on an empty stomach. Have tea after 30 minutes.' },
  ];
  // Every past tablet time has its call, so each cell and row in the calendar opens a real transcript.
  const LANG_ASK = { Tamil: ['மாத்திரை நேரம். சாப்டீங்களா?', 'Tablet time. Have you taken them?'], Hindi: ['दवाई का समय। ले ली?', 'Tablet time. Have you taken them?'], English: ['It is your tablet time. Have you taken them?', ''] };
  const REPLY = { took: ['Yes, taken', 'took'], took_after_help: ['Found it by colour, taken now', 'took_after_help'], family_confirmed: ['Yes, I gave it to her', 'family_confirmed'], missed: null, unclear: ['…mm', 'unclear'], double_dose: ['I took the white one twice', 'double_dose'], given_by_guardian: null };
  for (const d of doses) {
    if (!d.callId || calls.some(c => c.id === d.callId)) continue;
    const p = patients.find(x => x.id === d.pid), ask = LANG_ASK[p.language], r = REPLY[d.outcome];
    calls.push({ id: d.callId, pid: d.pid, type: 'dose', slot: d.slot, startedAt: new Date(`${d.date}T${d.time}:00+05:30`).toISOString(), language: p.language, attempt: r ? 1 : 2,
      durationS: r ? 40 + (d.date.charCodeAt(9) % 30) : 0, identity: r ? (d.outcome === 'family_confirmed' ? 'guardian' : 'patient') : 'not_confirmed',
      result: r ? (d.outcome === 'family_confirmed' ? 'answered_by_family' : 'completed') : 'not_answered', outcomes: [d.outcome],
      turns: r ? [{ who: 'agent', text: ask[0], en: ask[1] }, { who: d.outcome === 'family_confirmed' ? 'family' : 'patient', text: r[0], intent: r[1] }] : [] });
  }
  return { patients, doses, flags, questions, calls, settings, saved };
}

let db;
const load = () => { try { db = JSON.parse(localStorage.getItem(KEY)); } catch { db = null; } if (!db || db.v !== 2) { db = { v: 2, ...seed() }; save(); } }; // v2: every dose has its call
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* storage blocked: changes last until reload */ } };
export function resetMock() { db = { v: 2, ...seed() }; save(); }

// ---------- derived views ----------
const P = pid => db.patients.find(p => p.id === pid);
function course(p) {
  const start = new Date(`${p.courseStart}T00:00:00+05:30`).getTime();
  const dayNo = Math.min(p.days, Math.floor((Date.now() - start) / DAY) + 1);
  const ends = ymd(start + (p.days - 1) * DAY);
  const left = p.days - dayNo;
  const status = Date.now() >= start + p.days * DAY ? 'completed' : p.days > 14 && left <= 7 ? 'ending_soon' : 'active'; // only long courses get "renew or stop?"
  return { start: p.courseStart, days: p.days, dayNo, ends, status };
}
const doseOf = pid => db.doses.filter(d => d.pid === pid);
function adherence(pid) {
  const ts = doseOf(pid).flatMap(d => d.tablets).filter(t => t.status !== 'scheduled' && t.status !== 'not_yet');
  return ts.length ? Math.round((100 * ts.filter(t => TAKEN.includes(t.status)).length) / ts.length) : null;
}
function nextCall(p) {
  const slots = ['morning', 'afternoon', 'night'].filter(s => p.medicines.some(m => m.times.includes(s)));
  for (let n = 0; n < 2; n++) for (const s of slots) {
    const t = new Date(`${D(n)}T${SLOT_TIME[s]}:00+05:30`);
    if (t > Date.now()) return { when: n ? 'tomorrow' : 'today', time: SLOT_TIME[s], at: t.toISOString() };
  }
  return null;
}
const qStatus = q => (q.status === 'waiting' && new Date(q.replyBy) < Date.now() ? 'overdue' : q.status);
const withName = x => ({ ...x, patientName: P(x.pid)?.name ?? '?' });
const fullPatient = p => ({ ...p, course: course(p), callTimes: { ...SLOT_TIME } });
function row(p) {
  const last = db.calls.filter(c => c.pid === p.id).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  return { id: p.id, name: p.name, age: p.age, town: p.town, language: p.language, course: course(p), delivery: p.delivery, pharmacy: p.pharmacy, guardians: p.guardians,
    approvedAt: p.approvedAt, adherence7d: adherence(p.id), lastCall: last ? { outcomes: last.outcomes } : null, nextCall: nextCall(p) };
}
function attention() {
  const misses = [], unsure = [], ending = [];
  for (const p of db.patients) {
    const c = course(p);
    if (c.status === 'completed') continue;
    const ds = doseOf(p.id).filter(d => d.outcome !== 'scheduled').sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const last2 = ds.slice(-2);
    const critMissed = ds.slice(-3).some(d => d.tablets.some(t => t.status === 'missed' && p.medicines.find(m => m.id === t.mid)?.critical));
    if ((last2.length === 2 && last2.every(d => d.outcome === 'missed')) || critMissed)
      misses.push({ id: p.id, name: p.name, detail: critMissed ? 'Missed a critical medicine' + (last2.every(d => d.outcome === 'missed') ? ', two times in a row' : '') : 'Two missed tablet times in a row' });
    if (p.delivery.explainCall === 'unsure') unsure.push({ id: p.id, name: p.name, detail: 'Could not say back how to take a tablet' });
    if (c.status === 'ending_soon') ending.push({ id: p.id, name: p.name, detail: `Day ${c.dayNo} of ${c.days}`, ends: c.ends });
  }
  return { misses, unsure, ending };
}

// ---------- routes ----------
const ROUTES = [
  ['GET', /^\/dashboard$/, () => {
    const flags = db.flags.map(withName).sort((a, b) => b.raisedAt.localeCompare(a.raisedAt));
    const questions = db.questions.map(q => ({ ...withName(q), status: qStatus(q) })).sort((a, b) => a.askedAt.localeCompare(b.askedAt));
    const att = attention();
    const open = questions.filter(q => ['waiting', 'overdue'].includes(q.status));
    const all = db.patients.filter(p => course(p).status !== 'completed').map(p => adherence(p.id)).filter(x => x != null);
    return { day: ymd(), flags, questions, attention: att, roster: db.patients.map(row),
      stats: { flags: flags.filter(f => f.status !== 'handled').length, questions: open.length,
        attention: new Set([...att.misses, ...att.unsure, ...att.ending].map(a => a.id)).size, adherence7d: all.length ? Math.round(all.reduce((s, x) => s + x, 0) / all.length) : null },
      summary: { time: db.settings.summary.time, on: db.settings.summary.on } };
  }],
  ['GET', /^\/patients\/lookup\?phone=(.*)$/, m => {
    const digits = decodeURIComponent(m[1]).replace(/\D/g, '').slice(-10);
    return { patients: digits.length < 10 ? [] : db.patients.filter(p => p.phone.replace(/\D/g, '').endsWith(digits))
      .map(p => ({ id: p.id, name: p.name, age: p.age, lastPrescription: { medicines: p.medicines, approvedAt: p.approvedAt } })) };
  }],
  ['GET', /^\/patients\/([\w-]+)$/, m => {
    const p = P(m[1]);
    if (!p) throw Object.assign(new Error('We could not find this patient.'), { status: 404 });
    return { patient: fullPatient(p), adherence7d: adherence(p.id), doses: doseOf(p.id), nextCall: nextCall(p),
      flags: db.flags.filter(f => f.pid === p.id).map(withName), questions: db.questions.filter(q => q.pid === p.id).map(q => ({ ...withName(q), status: qStatus(q) })),
      calls: db.calls.filter(c => c.pid === p.id).map(({ turns, ...c }) => withName(c)).sort((a, b) => b.startedAt.localeCompare(a.startedAt)) };
  }],
  ['POST', /^\/prescriptions$/, (m, b) => {
    const pid = id('p');
    const shared = db.patients.filter(p => p.phone.replace(/\D/g, '').slice(-10) === String(b.phone).replace(/\D/g, '').slice(-10));
    const p = { ...b, id: pid, sharedPhoneWith: shared.map(s => ({ id: s.id, name: s.name })), courseStart: ymd(), days: Math.max(...b.medicines.map(x => x.days)),
      medicines: b.medicines.map(x => ({ ...x, id: id('m'), dispense: 'pending' })), guardians: b.guardians.map(g => ({ ...g, id: id('g'), status: 'invited' })),
      consent: { visit: b.consent.visit, voice: 'pending', limits: [] }, pharmacy: b.pharmacy ? { name: b.pharmacy, state: 'received' } : null,
      delivery: { sms: 'pending', explainCall: 'booked' }, approvedAt: new Date().toISOString(), hearingMode: Boolean(b.hearingMode) };
    for (const s of shared) s.sharedPhoneWith.push({ id: pid, name: p.name });
    db.patients.unshift(p);
    save();
    return { id: pid, name: p.name, explainCallAt: new Date(Date.now() + 3600_000).toISOString(),
      sent: { patient: `SMS in ${p.language} to ${p.phone}`, pharmacy: p.pharmacy?.name ?? null, guardians: p.guardians.map(g => `${g.name} (${g.relation || 'guardian'}) by ${g.channel === 'whatsapp' ? 'WhatsApp' : g.channel === 'email' ? 'email' : 'SMS'}`) } };
  }],
  ['POST', /^\/prescriptions\/([\w-]+)\/change$/, (m, b) => {
    const p = P(m[1]);
    if (b.change === 'renew') { p.days += Number(b.days) || 30; for (const x of p.medicines) if (!x.sos) x.days = p.days; }
    if (b.change === 'stop') p.medicines = p.medicines.filter(x => x.id !== b.medicineId);
    if (b.change === 'stop_all') p.days = Math.max(1, course(p).dayNo - 1);
    save();
    return { ok: true };
  }],
  ['POST', /^\/flags\/([\w-]+)\/handle$/, (m, b) => {
    const f = db.flags.find(x => x.id === m[1]);
    if (!String(b.note ?? '').trim()) throw new Error('Add a short note on what you did.');
    Object.assign(f, { status: 'handled', note: b.note.trim(), handledAt: new Date().toISOString() });
    save();
    return withName(f);
  }],
  ['POST', /^\/questions\/([\w-]+)\/translate$/, (m, b) => {
    // The real server asks the LLM for a translation only. The mock keeps the doctor's words and marks them.
    const known = { 'no, keep taking it every day. we will check your sugar at the next visit.': ['வேண்டாம், தினமும் சாப்பிடுங்க. அடுத்த தடவை வரும்போது சுகர் பார்க்கலாம்.', 'No, eat it every day. We will check your sugar when you come next time.'] };
    const hit = known[String(b.text).trim().toLowerCase()];
    if (b.lang === 'English') return { spoken: b.text, back: b.text };
    return hit ? { spoken: hit[0], back: hit[1] } : { spoken: `(${b.lang} translation appears here once the server is connected) ${b.text}`, back: b.text };
  }],
  ['POST', /^\/questions\/([\w-]+)\/answer$/, (m, b) => {
    const q = db.questions.find(x => x.id === m[1]);
    if (b.action) q.status = b.action;
    else { q.status = 'answered'; q.answer = { doctorText: b.doctorText, spoken: b.spoken, back: b.back, lang: b.lang, at: new Date().toISOString() }; }
    save();
    return { ...withName(q), status: qStatus(q) };
  }],
  ['GET', /^\/saved-answers$/, () => db.saved],
  ['POST', /^\/saved-answers$/, (m, b) => { const s = { id: id('s'), title: b.title, text: b.text }; db.saved.push(s); save(); return s; }],
  ['GET', /^\/calls(\?.*)?$/, m => {
    const q = new URLSearchParams(m[1] ?? '');
    const s = (q.get('q') ?? '').toLowerCase();
    return db.calls.map(withName).filter(c => (!s || c.patientName.toLowerCase().includes(s))
      && (!q.get('language') || c.language === q.get('language')) && (!q.get('result') || c.result === q.get('result'))
      && (!q.get('outcome') || c.outcomes.includes(q.get('outcome'))))
      .map(({ turns, ...c }) => c).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }],
  ['GET', /^\/calls\/([\w-]+)$/, m => {
    const c = db.calls.find(x => x.id === m[1]);
    if (!c) throw new Error('We could not find this call.');
    return withName(c);
  }],
  ['GET', /^\/settings$/, () => db.settings],
  ['PUT', /^\/settings$/, (m, b) => {
    const { voice, noise, ...rest } = b; // the screen sends the chosen voice name and the noise numbers
    db.settings = { ...db.settings, ...rest, ...(voice && { voice: { ...(db.settings.voice ?? { available: { cartesia: true, sarvam: true, elevenlabs: true } }), choice: voice } }), ...(noise && { noise: { on: true, ...db.settings.noise, ...noise } }) };
    save(); return db.settings;
  }],
  ['POST', /^\/intro$/, () => { db.settings.intro = { at: new Date().toISOString() }; save(); return db.settings.intro; }],
  ['DELETE', /^\/intro$/, () => { db.settings.intro = null; save(); return { ok: true }; }],
  ['POST', /^\/summary\/send$/, () => ({ status: 'sample', note: 'Sample data: the summary is not texted.' })],

  // ----- family ("Amma today"): the same shape as the server's /api/family/:token -----
  ['GET', /^\/family\/([\w-]+)$/, m => familyView(P(m[1]) ?? fail('This link is not valid any more. Ask the clinic for a new one.'))],
  ['POST', /^\/family\/([\w-]+)\/question$/, (m, b) => {
    const text = String(b.question ?? '').trim();
    if (text.length < 3) fail('Write your question first');
    db.questions.unshift({ id: id('q'), pid: m[1], askedBy: 'guardian', language: 'English', text, translation: '', askedAt: new Date().toISOString(), replyBy: new Date(Date.now() + db.settings.replyWithinHours * 3600_000).toISOString(), status: 'waiting', assignedTo: 'doctor' });
    save(); return { ok: true };
  }],
  ['POST', /^\/family\/([\w-]+)\/given$/, (m, b) => {
    const d = db.doses.find(x => x.pid === m[1] && x.date === ymd() && x.slot === b.slot);
    if (!d) fail('There is no tablet time to mark.');
    d.tablets.forEach(t => { if (!['took', 'took_after_help', 'family_confirmed'].includes(t.status)) t.status = 'given_by_guardian'; });
    d.outcome = 'given_by_guardian'; d.note = 'Marked given by the family.'; save(); return { ok: true };
  }],

  // ----- pharmacy -----
  ['GET', /^\/pharmacy(\?.*)?$/, m => {
    const q = (new URLSearchParams(m[1] ?? '').get('q') ?? '').toLowerCase().replace(/\s/g, '');
    return db.patients.filter(p => p.pharmacy && course(p).status !== 'completed' && (!q || p.name.toLowerCase().includes(q) || p.phone.includes(q)))
      .map(p => ({ id: p.id, name: p.name, age: p.age, phone: p.phone, pharmacy: p.pharmacy, approvedAt: p.approvedAt, medicines: p.medicines, course: course(p) }));
  }],
  ['PATCH', /^\/pharmacy\/([\w-]+)\/([\w-]+)$/, (m, b) => {
    const p = P(m[1]), x = p.medicines.find(y => y.id === m[2]);
    if (b.state === 'substitute') { x.prescribedBrand = x.prescribedBrand || x.brand; x.brand = b.brand; x.colour = b.colour; x.shape = b.shape; }
    x.dispense = b.state;
    const st = p.medicines.map(y => y.dispense);
    p.pharmacy.state = st.includes('not_available') ? 'out_of_stock' : st.includes('substitute') ? 'substituted' : st.every(s => s === 'given' || s === 'substitute') ? 'dispensed' : 'received';
    save(); return { ok: true };
  }],

  // ----- reports -----
  ['GET', /^\/reports$/, () => db.reports ?? []],
  ['POST', /^\/reports\/draft$/, (m, b) => ({ report: offlineReport(b.text, b.type), source: 'offline rules (sample)' })],
  ['POST', /^\/reports$/, (m, b) => {
    const r = { ...b, id: id('r'), at: new Date().toISOString(), link: `${location.origin}/r/sample`, sent: [b.patient?.phone && `SMS with the link to ${b.patient.phone}`].filter(Boolean) };
    db.reports = [r, ...(db.reports ?? [])]; save(); return r;
  }],
  ['GET', /^\/reports\/([\w-]+)$/, m => (db.reports ?? []).find(r => r.id === m[1]) ?? fail('No such report')],
  ['POST', /^\/reports\/([\w-]+)\/call$/, (m, b) => {
    const r = db.reports.find(x => x.id === m[1]);
    if (!b.approved) return { spoken: b.summary, back: b.summary, lang: 'English', note: 'Sample data: the server translates this into the patient\'s language.' };
    r.call = { at: new Date().toISOString() }; save(); return { ok: true };
  }],
];
function fail(msg) { throw new Error(msg); }

const FAMILY_STATE = { took: 'taken', took_after_help: 'taken', family_confirmed: 'taken', given_by_guardian: 'taken', missed: 'missed', unclear: 'unclear', double_dose: 'double', not_yet: 'due', scheduled: 'due' };
function familyView(p) {
  const today = ymd(), c = course(p);
  const slots = ['morning', 'afternoon', 'night'].filter(s => p.medicines.some(m => m.times.includes(s))).map(slot => {
    const d = db.doses.find(x => x.pid === p.id && x.date === today && x.slot === slot);
    return { slot, time: SLOT_TIME[slot], state: d ? FAMILY_STATE[d.outcome] ?? 'due' : 'due', outcome: d?.outcome ?? 'scheduled', note: d?.note ?? '',
      meds: p.medicines.filter(m => m.times.includes(slot)).map(m => ({ name: m.brand, strength: m.strength, colour: m.colour, shape: m.shape, food: m.food, status: d?.tablets.find(t => t.mid === m.id)?.status ?? 'scheduled' })) };
  });
  const lim = p.consent.limits.includes('no_family_updates');
  return {
    patient: { name: p.name, doctor: db.settings.doctor.name, language: p.language, phone: p.phone, relation: p.guardians[0]?.relation ?? '', day: c.dayNo, days: c.days, explained: p.delivery.explainCall, limited: lim },
    today: { date: today, slots: lim ? [] : slots }, nextCall: nextCall(p),
    week: lim ? [] : db.doses.filter(d => d.pid === p.id).map(d => ({ date: d.date, slot: d.slot, outcome: d.outcome })),
    adherence: lim ? null : adherence(p.id),
    // "Don't tell my son": the family still hears danger signs, nothing else.
    alerts: db.flags.filter(f => f.pid === p.id && f.status !== 'handled' && (!lim || !/missed|double/i.test(f.kind))).map(f => ({ kind: f.kind, told: f.toldPatient, at: f.raisedAt })),
    questions: lim ? [] : db.questions.filter(q => q.pid === p.id).map(q => ({ question: q.translation || q.text, from: q.askedBy === 'guardian' ? 'family' : 'patient', status: qStatus(q), answer: q.answer?.doctorText ?? null, at: q.askedAt })),
    plan: p.medicines.map(m => ({ name: m.brand, strength: m.strength, colour: m.colour, shape: m.shape, times: m.times, food: m.food, days: m.days, qty: m.qty, sos: m.sos, dispense: m.dispense, prescribedBrand: m.prescribedBrand })), warnings: p.warnings, advice: p.advice, followUp: p.followUp,
    pharmacy: p.pharmacy, approvedAt: p.approvedAt,
    can: { given: true, ask: true },
  };
}

// The offline report layout the server also falls back to: findings, then the impression.
const REPORT_SECTIONS = { radiology: ['Study', 'Technique', 'Findings'], opd: ['Chief complaints', 'History', 'Examination', 'Diagnosis', 'Treatment'], discharge: ['Admission', 'Diagnosis', 'Course in hospital', 'Condition at discharge', 'Medicines at discharge'], lab: ['Sample', 'Results', 'Remarks'], procedure: ['Procedure', 'Findings', 'Post-procedure plan'], other: ['Details'] };
function offlineReport(text, type) {
  const kind = type in REPORT_SECTIONS ? type : 'other';
  const [findings, rest = ''] = String(text).split(/\bimpression\s*[:\-]?\s*/i);
  const [impression, advice = ''] = rest.split(/\badvice\s*[:\-]?\s*/i);
  const fixes = [];
  const body = findings.replace(/\bL\s*for\s*L\s*five\b/gi, () => (fixes.push({ heard: 'L for L five', corrected: 'L4-L5', why: 'spine level' }), 'L4-L5'))
    .replace(/\bthicker sac\b/gi, () => (fixes.push({ heard: 'thicker sac', corrected: 'thecal sac', why: 'medical term' }), 'thecal sac'))
    .replace(/\bdesication\b/gi, () => (fixes.push({ heard: 'desication', corrected: 'desiccation', why: 'spelling' }), 'desiccation'));
  return { type: kind, title: { radiology: 'Radiology report', opd: 'OPD consultation note', discharge: 'Discharge summary', lab: 'Lab report', procedure: 'Procedure note', other: 'Medical report' }[kind],
    patient: { name: (text.match(/\bfor\s+([A-Z][a-z]+)/) ?? [])[1] ?? '', age: Number((text.match(/(\d{1,3})\s*(?:year|yr)/i) ?? [])[1]) || '', sex: /\bfemale\b/i.test(text) ? 'F' : /\bmale\b/i.test(text) ? 'M' : '' },
    sections: [{ heading: REPORT_SECTIONS[kind].at(-1) === 'Details' ? 'Details' : kind === 'radiology' ? 'Findings' : REPORT_SECTIONS[kind][0], body: body.trim() }],
    results: [], impression: impression.trim(), advice: advice.trim(), corrections: fixes,
    uncertain: /\bmild\b/.test(text) ? [] : [{ text: 'No impression was dictated', why: 'Add one so the patient summary has a conclusion' }].filter(() => !impression.trim()),
    patientSummary: impression.trim() ? `Your report shows: ${impression.trim().replace(/\.$/, '')}. ${advice.trim() ? `The doctor advises: ${advice.trim()}` : 'The doctor will explain at your next visit.'}` : '' };
}

export async function handle(method, path, body) {
  if (!db) load();
  await new Promise(r => setTimeout(r, 120)); // feel like a network call
  for (const [verb, re, fn] of ROUTES) {
    const m = verb === method && path.match(re);
    if (m) return structuredClone(fn(m, body ?? {}));
  }
  throw new Error(`Not in the mock yet: ${method} ${path}`);
}
