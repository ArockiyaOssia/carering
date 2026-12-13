// Call flows as one small state machine, shared by the browser simulator and real phone calls.
// Clear replies are handled by fast rules (keys, "eduthutten", times of day, danger words, "spell it").
// Anything else (a question, chit-chat, "can you hang up?") goes to the LLM, grounded on the prescription,
// which replies in the patient's language and tells the engine what the patient meant.
//
// step(session, input) -> { say: [{text, en, lang} | {system}], listen, end, effects, llm }
//   input: {type:'start'} | {type:'speech', text, conf} | {type:'key', key} | {type:'silence'} | {type:'llm', intent, reply, ...}
//   out.llm set: the transport asks the LLM (converse) and feeds the answer back as {type:'llm'}; drive() does that loop.
import { classify, isQuestionBack, line, infoRequest, medMentions, timesSaid, langChoice, langAsked, langOfReply, medsFor, FLAG_EN, isBackchannel, YES_WORDS, signals } from './core.js';

// answer: for type 'answer', the doctor's reply to a patient's doubt, already in the patient's language { text, en, lang }.
// intro: version of the doctor's recorded voice intro, played at the start of the explain call (null: none).
export function startCall({ type, p, slot = null, retry = false, answer = null, intro = null, at = Date.now() }) {
  const meds = type === 'dose' ? medsFor(p, slot, at) : p.plan.medicines; // a finished course is not asked about
  return { type, p: { ...p }, home: p.lang, slot, retry, answer, intro, meds, phase: 'new', i: 0, fixed: false, wrong: [], misses: 0, repeats: 0, silences: 0, infos: 0, chats: 0, questions: 0, flag: null, history: [], lastText: '' };
}

const lineFor = (s, key, ctx = {}, lang = s.p.lang) => line(lang, key, { p: s.p, doctor: s.p.doctor, slot: s.slot, meds: s.meds, retry: s.retry, ...ctx });

// What happens when nobody picks up, twice.
export function noAnswer(s) {
  if (s.type === 'answer') return s.answer?.report
    ? { end: 'not answered twice: family told the report summary', effects: [{ kind: 'family', text: `${s.p.name} did not answer ${s.p.doctor}'s call about their report. Summary: ${s.answer.en ?? ''}`.slice(0, 200) }] }
    : { end: "not answered twice: family told the doctor's answer", effects: [{ kind: 'family', text: `${s.p.name} did not answer ${s.p.doctor}'s call-back. The doctor's answer: ${s.answer?.en ?? ''}`.slice(0, 200) }] };
  return s.type === 'dose'
    ? { end: 'missed: no answer twice', effects: [{ kind: 'dose', status: 'missed', meds: s.meds.map(m => ({ name: m.name, status: 'missed' })) }] }
    : { end: 'not answered twice: family asked to help', effects: [{ kind: 'teach', status: 'no answer' }, { kind: 'family', text: `We could not reach ${s.p.name} to explain the new tablets from ${s.p.doctor}. Please help them with it, or ask them to call the clinic.` }] };
}

// What the LLM is told the agent is waiting for, per phase.
function goal(s) {
  const fam = s.p.proxy ? `You are talking with the patient's family member (their ${s.p.family?.relation || 'son or daughter'}), not the patient: talk about ${s.p.name} in the third person. ` : '';
  return fam + goalFor(s);
}
function goalFor(s) {
  const med = s.meds[s.i];
  if (s.phase === 'med') return `You explained ${med.name} (${med.colour || ''} ${med.shape || ''} tablet) and asked when the patient will take it. Correct answer: ${med.times.join(' and ')}${med.food !== 'any' ? `, ${med.food} food` : ''}. Use intent "correct" if their answer matches, "incorrect" if it does not.`;
  const list = s.meds.map(m => `${m.name} (${[m.colour, m.shape].filter(Boolean).join(' ') || 'tablet'})`).join(', ');
  if (s.phase === 'closing') return `The call's business is done (${s.pending?.outcome ?? ''}) and you asked if there is anything else. Use intent "end_call" if they have nothing else or say goodbye, "not_taken" if they now say they did NOT take the tablets, "answered" or "ask_doctor" for a question, "red_flag" for danger signs.`;
  if (s.phase === 'help') return `The patient had not taken ${s.missing.map(m => m.name).join(', ')} and you asked them to take it now; you are waiting on the line. Use intent "taken" when they say they took it, "not_taken" if they cannot or will not now. If they cannot find it, it looks different (another colour or shape), or it has run out: intent "ask_doctor" with Q saying exactly that.`;
  if (s.phase === 'dose' || s.phase === 'confirm') return `You asked whether the patient has taken the ${s.slot} tablets: ${list}. Use intent "taken" if they took all of them, "not_taken" if they did not take one or more (also "later", "not at home", "after I reach home"); then also fill TOOK and MISSING with the tablet names. If they ask you to repeat or did not hear, intent "answered" and say the question again simply.`;
  return 'You asked whether the patient has any doubt about the tablets. Use intent "no_more_questions" if they have none. A question the plan does not answer (skipping, stopping or changing a tablet, side effects, diet, other medicines) is "ask_doctor": never answer it yourself, say you will ask the doctor.';
}

// A model reply that names another time's tablet as if it were due now (a real call: "the pink Atorva is still
// pending" on a morning call). Saying it is for another time ("night", "not now") is fine.
// "wait 2 seconds" / "ஒரு 5 செகண்ட்" / "एक मिनट": how long to wait before checking in (10 s when no number).
const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10, ஒரு: 1, ரெண்டு: 2, மூணு: 3, அஞ்சு: 5, பத்து: 10, एक: 1, दो: 2, तीन: 3, पांच: 5, पाँच: 5, दस: 10 };
export function waitSeconds(text) {
  const t = String(text ?? '').toLowerCase();
  const m = t.match(/(\d+|one|two|three|four|five|ten|ஒரு|ரெண்டு|மூணு|அஞ்சு|பத்து|एक|दो|तीन|पांच|पाँच|दस)\s*(sec|second|செகண்ட்|நொடி|सेकंड|min|minute|நிமிஷ|நிமிட|मिनट)/i);
  if (!m) return 10;
  const n = Number(m[1]) || NUM[m[1]] || 1, minutes = /min|நிமி|मिनट/i.test(m[2]);
  return Math.min(120, Math.max(2, minutes && !/\d/.test(m[1]) && n === 1 ? 10 : minutes ? n * 60 : n)); // "a minute" said loosely: check in at 10 s
}

export function offTimeMention(s, text) {
  if (s?.type !== 'dose' || !text) return false;
  const named = medMentions(text, s.p.plan.medicines).map(m => s.p.plan.medicines[m.med]);
  return named.some(m => !s.meds.includes(m)) && !/night|afternoon|morning-க்கு இல்ல|not now|later|இப்போ வேண்டாம்|வேண்டாம்|नहीं|रात|दोपहर|நைட்|மதியம்/i.test(text);
}

export function step(s, input) {
  const out = { say: [], listen: null, end: null, effects: [], llm: null };
  const add = (key, ctx, lang) => { const l = lineFor(s, key, ctx, lang); out.say.push(l); s.history.push({ who: 'agent', text: l.text }); };
  const listen = (phase, chips, extra = {}) => { s.phase = phase; out.listen = { mode: 'voice', chips, timeout: 10, sttLang: s.p.lang === 'en' ? 'auto' : s.p.lang, ...extra }; return out; };
  const finish = outcome => { s.phase = 'done'; out.end = outcome; return out; };
  const effect = e => out.effects.push(e);
  const speech = input.type === 'speech' && input.text ? classify(input.text) : null;
  if (speech?.intent === 'taken' && isQuestionBack(input.text)) speech.intent = 'unknown'; // a question, not a yes: the model answers it
  if (input.type === 'llm' && input.intent === 'taken' && isQuestionBack(s.lastText)) input.intent = 'answered';
  if (input.type === 'llm' && ['not_taken', 'taken'].includes(input.intent) && /did ?n.?o?t catch|didn.?t catch|not clear|say (it )?again|சரியா கேக்கல|கேக்கல|புரியல|समझ नहीं|सुनाई नहीं/i.test(`${input.reply ?? ''} ${input.reply_english ?? ''}`)) input.intent = 'unclear'; // the model said it did not understand: no decision from that turn
  if (input.type === 'llm' && input.reply && offTimeMention(s, input.reply)) { input.reply = ''; input.spoken = false; add('nowTabletsShort', { meds: s.missing?.length ? s.missing : s.meds }); if (input.intent === 'not_taken' && !(input.missing ?? []).length) input.missing = s.meds.map(m => m.name); } // never a tablet that is not due now
  if (input.type === 'llm' && input.reply) { // the call's language only: a reply in another script is replaced by its English line (or dropped)
    const wrong = { en: /[\u0B80-\u0BFF\u0900-\u097F]/, ta: /[\u0900-\u097F]/, hi: /[\u0B80-\u0BFF]/ }[s.p.lang];
    if (wrong?.test(input.reply)) { input.reply = s.p.lang === 'en' && input.reply_english && !wrong.test(input.reply_english) ? input.reply_english : ''; input.spoken = false; }
  } // the model called a question "taken" on a real call
  if (input.type === 'speech' && input.text) { s.history.push({ who: 'patient', text: input.text }); s.lastText = input.text; }

  // Voicemail or a network message answered: say nothing to it, try again later (a dose call is not a miss yet).
  // A voicemail message often arrives in pieces: a lone "... is not available." in the first turns is one of them.
  const vmPiece = t => t.split(/\s+/).length <= 5 && /\bnot available\b|switched off|not reachable/i.test(t);
  if (input.type === 'speech' && input.text && !['done', 'closing'].includes(s.phase) && (signals(input.text).voicemail || (vmPiece(input.text) && s.history.filter(h => h.who === 'patient').length <= 2)) && s.history.filter(h => h.who === 'patient').length <= 5) {
    out.effects.push({ kind: 'retry', minutes: 30 });
    s.phase = 'done'; out.end = 'not answered (voicemail): calling back'; return out;
  }
  // ----- shared moves -----
  const red = (flag, text) => { add('redAction'); effect({ kind: 'alert', flag, text }); return finish(`RED FLAG: ${FLAG_EN[flag] ?? FLAG_EN.other}`); };
  const onFlag = c => { // danger words win; ask once only if the line was unclear or had a "no" in it
    const unsure = (input.conf != null && input.conf < 0.6) || c.hits.some(h => h.intent === 'not_taken');
    if (!unsure) return red(c.flag, input.text);
    s.flag = { flag: c.flag, text: input.text, back: s.phase };
    add('flagConfirm', { flag: c.flag });
    return listen('flagConfirm', 'yesno', { timeout: 8 });
  };
  const askLLM = () => { out.llm = { utterance: input.text, goal: goal(s), history: s.history.slice(-8) }; return out; };

  // ----- explain call: language, then one tablet at a time, then doubts -----
  const explainMed = () => {
    const med = s.meds[s.i];
    add('med', { med });
    add('checkMed', { med });
    s.fixed = false;
    return listen('med', 'teachMed', { label: 'teach-back' });
  };
  const nextMed = () => {
    s.i++;
    if (s.i < s.meds.length) return explainMed();
    if (s.p.plan.warnings?.length) add('warn', { warnings: s.p.plan.warnings });
    add('anyDoubt');
    return listen('qa', 'qa', { label: 'question' });
  };
  const wrongAnswer = () => { // correct once, then move on (no endless repeating)
    if (!s.fixed) { s.fixed = true; add('fixMed', { med: s.meds[s.i] }); add('checkMed', { med: s.meds[s.i] }); return listen('med', 'teachMed', { label: 'teach-back' }); }
    s.wrong.push(s.meds[s.i].name);
    return nextMed();
  };
  const closeExplain = () => {
    if (s.type === 'explain') {
      const ok = !s.wrong.length;
      effect({ kind: 'teach', status: ok ? 'passed' : 'partly' });
      if (!ok) effect({ kind: 'family', text: `${s.p.name} was unsure about ${s.wrong.join(', ')}. Please go over these tablets with them today.` });
      add('close');
      return finish(ok ? 'understood every tablet' : `unsure about ${s.wrong.join(', ')}: family and doctor told`);
    }
    add('bye');
    return finish(s.questions ? `answered ${s.questions} question(s)` : 'no questions');
  };
  const reask = () => {
    if (s.phase === 'lang') { add('chooseLang', {}, s.home); return listen('lang', 'lang', { timeout: 10, sttLang: 'auto', label: 'language' }); }
    if (s.phase === 'flagConfirm') { add('flagConfirm', { flag: s.flag.flag }); return listen('flagConfirm', 'yesno', { timeout: 8 }); }
    if (s.phase === 'med') { add('checkMed', { med: s.meds[s.i] }); return listen('med', 'teachMed', { label: 'teach-back' }); }
    if (s.phase === 'qa') { add('anyMore'); return listen('qa', 'qa', { label: 'question' }); }
    if (s.phase === 'confirm') { add('doseConfirm'); return listen('confirm', 'yesno'); }
    if (s.phase === 'help') return waitOn();
    if (s.p.proxy) add('doseAskFamily'); else if (s.asked) add('doseAskAgain', { n: s.asked }); else add('doseAsk');
    s.asked = (s.asked ?? 0) + 1;
    return listen('dose', 'dose');
  };

  // ----- dose call -----
  // Every dose outcome is saved per tablet: [{ name, status }] with taken | helped (took it during this call,
  // after we found it with them) | not_taken | missed | unclear. The slot status is the summary of those.
  const perMed = fallback => s.meds.map(m => ({ name: m.name, status: s.helped?.includes(m) ? 'helped' : s.took?.includes(m) ? 'taken' : s.missing?.includes(m) ? (fallback === 'taken' ? 'helped' : fallback === 'missed' ? 'missed' : 'not_taken') : fallback }));
  const dose = (status, fallback) => effect({ kind: 'dose', status, meds: perMed(fallback ?? status), said: s.history.filter(h => h.who === 'patient').map(h => h.text).slice(-4) });
  // The call ends only after one "anything else?" that the patient answers (or lets pass): a wrong "yes"
  // heard from noise can still be corrected ("இல்லை, நான் போடல"), and nobody is cut off mid-thought.
  // What the call decided is held until then and saved with the goodbye.
  const closing = outcome => {
    s.pending = { outcome, effects: out.effects.splice(0) };
    s.closes = (s.closes ?? 0) + 1;
    add('anyMore');
    return listen('closing', 'yesno', { timeout: 7, label: 'anything else' });
  };
  const goodbye = () => { const p = s.pending; s.pending = null; out.effects.push(...(p?.effects ?? [])); add('bye'); return finish(p?.outcome ?? 'done'); };
  const taken = () => {
    // A first "yes" is confirmed once, tablet by tablet, before the call closes (a patient said "yes", then
    // "no, I haven't taken the yellow one" after the goodbye).
    if (s.phase === 'dose' && !input.key && !s.missing?.length && !s.confirmTaken) { s.confirmTaken = true; add('doseConfirm'); return listen('confirm', 'yesno'); }
    if (s.missing?.length) { s.helped = s.missing; add('helpDone'); dose('taken', 'taken'); return closing('taken (missing tablet taken during the call)'); }
    if (s.p.proxy) { add('doseThanksFamily'); dose('taken'); out.effects.at(-1).by = 'family'; return closing('taken (given by family)'); }
    add('doseThanks'); dose('taken'); return closing('taken');
  };
  const notTaken = who => {
    // Not taken yet at tablet time: offer to wait on the line while they take it, once, before booking a call-back
    // (a real call went straight to "I'll call back in 30 minutes" and hung up).
    if (who !== 'other_person' && s.phase === 'dose' && !s.offered) {
      s.offered = true; s.missing = s.missing?.length ? s.missing : [...s.meds]; s.took ??= [];
      add('helpNow');
      return listen('help', 'yesno', { timeout: 45, label: 'taking it now' });
    }
    const some = s.took?.length > 0;
    if (s.retry) { add('bye'); dose(some ? 'partial' : 'missed', 'missed'); return finish(some ? 'partly taken: still missing some' : 'missed: still not taken'); }
    add(who === 'other_person' ? 'otherPerson' : 'doseLater');
    if (some) dose('partial', 'not_taken');
    effect({ kind: 'retry', minutes: 30 });
    return closing(`${who === 'other_person' ? 'someone else answered' : some ? 'partly taken' : 'not yet'}: calling back later`);
  };
  // Questions about the tablets themselves are answered from the prescription, never the model (it dropped tablets twice
  // on real calls: "only the white one", "only the pink one at night").
  const isQuestion = t => /\?|எது|என்ன|எந்த|எப்போ|எப்ப|which|what|when|कौन|क्या|कब/i.test(t);
  // A tablet's look ("yellow-ஆ oval-ஆ இருக்கு", "round white one, right?"): yes if it matches the prescription,
  // "don't take it, I'll ask the doctor" if the shape is different. Never a call-back or "take it now?" for this.
  const SHAPE_SAY = { round: /round|உருண்டை|ரவுண்ட்|गोल/i, oval: /oval|ஓவல்|முட்டை|ओवल|अंडाकार/i, long: /long|நீள|लंबी/i, capsule: /capsule|கேப்ஸ்யூல்|कैप्सूल/i };
  const greetBack = text => {
    const t = text.trim().replace(/[.!?,।]+$/g, '');
    if (t.split(/\s+/).length > 4 || !/^(hi|hello|hey|hai|good (morning|afternoon|evening)|vanakkam|வணக்கம்|ஹலோ|ஹாய்|namaste|नमस्ते|नमस्कार|हेलो|हाय)(?=$|[\s,])/i.test(t)) return null;
    if (s.greetedBack) return null; // once; a second "hello" is "are you there?", the model takes it
    s.greetedBack = true; add('greetBack');
    if (s.phase === 'help') return listen('help', 'yesno', { timeout: 45, label: 'taking it now' });
    if (s.phase === 'closing') { add('anyMore'); return listen('closing', 'yesno', { timeout: 7, label: 'anything else' }); }
    s.asked = Math.max(1, s.asked ?? 1); return reask();
  };
  const onlyCheck = text => {
    if (!/\bonly\b|\bjust\b|மட்டும்|மட்டுமா|सिर्फ़|सिर्फ|बस/i.test(text) || s.type !== 'dose') return null;
    const named = [...new Set(medMentions(text, s.p.plan.medicines).map(m => s.p.plan.medicines[m.med]))].filter(m => s.meds.includes(m));
    if (named.length !== 1) return null;
    // "white மட்டும் போட்டேன்" / "I took only the white one": that one taken, the rest still due.
    if (s.inConfirm || (classify(text).intent === 'taken' && !isQuestionBack(text) && !/only that\b|that only|மட்டுமா|सिर्फ़ वो\??$/i.test(text.trim()))) { // at "you took both?", "only the white one" means only that one was taken
      return partly({ took: [named[0].name], missing: s.meds.filter(m => m !== named[0]).map(m => m.name) });
    }
    add('onlyThis', { meds: s.meds, rest: s.meds.filter(m => m !== named[0]) });
    if (s.phase === 'closing') { s.pending = null; s.missing = s.meds.filter(m => m !== named[0]); s.took = [named[0]]; return listen('help', 'yesno', { timeout: 45, label: 'taking it now' }); } // "only that one" after a "taken": the rest is still due
    return s.phase === 'help' ? listen('help', 'yesno', { timeout: 45, label: 'taking it now' }) : reask();
  };
  const lookCheck = text => {
    const c = classify(text);
    if ((c.intent === 'taken' && !isQuestionBack(text)) || c.intent === 'red_flag') return null;
    if (/தலை|வலி|சுத்து|மயக்க|வாந்தி|மூச்சு|வீங்க|pain|dizz|giddy|vomit|faint|breath|swell|चक्कर|दर्द|उल्टी|सांस|सूजन/i.test(text)) return null; // a symptom: the danger-sign path, never "that's the right tablet"
    const shape = Object.keys(SHAPE_SAY).find(k => SHAPE_SAY[k].test(text));
    const looksWord = shape || /different|வேற மாதிரி|வேற colour|looks different|अलग/i.test(text);
    const named = [...new Set(medMentions(text, s.p.plan.medicines).map(m => s.p.plan.medicines[m.med]))];
    if (!looksWord || named.length !== 1) return null;
    const med = named[0], due = s.meds.includes(med);
    // "round-ஆ இல்லாம" / "not round": the shape they deny. The look is wrong only if it contradicts the plan.
    const denied = shape && new RegExp(`(${SHAPE_SAY[shape].source})[^ ]*\\s*(-ஆ)?\\s*(இல்லாம|இல்ல|இல்லை|not|नहीं)|(not|नहीं)\\s*(${SHAPE_SAY[shape].source})`, 'i').test(text);
    const wrong = Boolean(shape && med.shape && (denied ? med.shape === shape : med.shape !== shape));
    if (wrong) { add('looksWrong', { med }); effect({ kind: 'ticket', question: `${s.p.name} says ${med.name} looks different: "${text}" (plan: ${[med.colour, med.shape].filter(Boolean).join(' ')})` }); }
    else add('looksRight', { med });
    if (s.phase === 'closing') { add('anyMore'); return listen('closing', 'yesno', { timeout: 7, label: 'anything else' }); }
    if (s.phase === 'help') return listen('help', 'yesno', { timeout: 45, label: 'taking it now' });
    return due ? reask() : listen(s.phase, 'dose');
  };
  const tabletQuestion = text => {
    const times = timesSaid(text), named = [...new Set(medMentions(text, s.p.plan.medicines).map(m => s.p.plan.medicines[m.med]))];
    const back = () => (s.phase === 'closing' ? (add('anyMore'), listen('closing', 'yesno', { timeout: 7, label: 'anything else' })) : reask());
    if (s.type === 'dose' && /நாளைக்கு|நாளை|tomorrow|कल\b|अगली|next call|அடுத்த call/i.test(text) && /call|கால்|எப்போ|எப்ப|when|कब/i.test(text)) { // "when will you call tomorrow morning?"
      add('nextCall', { times: times.length ? times : null }); return s.phase === 'help' ? listen('help', 'yesno', { timeout: 45, label: 'taking it now' }) : back();
    }
    if (s.type === 'dose' && /எந்த call|என்ன call|which call|what call|कौन सी call|किस की call/i.test(text)) { add('thisCall', { meds: s.missing?.length ? s.missing : s.meds, n: s.thisCallSaid ?? 0 }); s.thisCallSaid = (s.thisCallSaid ?? 0) + 1; return s.phase === 'help' ? listen('help', 'yesno', { timeout: 45, label: 'taking it now' }) : back(); }
    if (s.type === 'dose' && times.length && isQuestion(text) && (times.length > 1 || times.includes(s.slot) || /இப்போ|இப்ப|இது|now|this call|\bcall\b/i.test(text))) { // "is this call for morning or night?"
      add('thisCall', { meds: s.missing?.length ? s.missing : s.meds, n: s.thisCallSaid ?? 0 }); s.thisCallSaid = (s.thisCallSaid ?? 0) + 1;
      return s.phase === 'help' ? listen('help', 'yesno', { timeout: 45, label: 'taking it now' }) : back();
    }
    if (times.length && (isQuestion(text) || signals(text).otherTime)) { add('scheduleAll', { times }); return back(); } // "நைட்டுக்கு எது?"
    const shortCheck = text.trim().split(/\s+/).length <= 3 && !/எதுக்கு|ஏன்|why|what for|क्यों|किस लिए/i.test(text);
    if (named.length === 1 && shortCheck && /\?|ஆ$|ஆ\?|-ஆ|அதுவா|இதுவா|this one|that one|यही|वही/i.test(text.trim()) && s.type === 'dose') { // "White color-ஆ?", never "why the yellow one?"
      const med = named[0], due = s.meds.includes(med);
      add('isItThis', { yes: due, med, meds: s.meds, rest: s.meds.filter(m => m !== med) });
      return due && s.phase === 'help' ? listen('help', 'yesno', { timeout: 45, label: 'taking it now' }) : back();
    }
    return null;
  };
  // "Which tablet do I take?": this time's tablets by look, the others "not now", then wait on the line while they take them.
  const whichNow = () => {
    const notYet = s.missing?.length ? s.missing : s.meds.filter(m => !s.took?.includes(m));
    const others = s.p.plan.medicines.filter(m => !s.meds.some(x => x.name === m.name)); // other times' tablets: "not now"
    s.missing = notYet.length ? notYet : [...s.meds]; s.took ??= [];
    if (signals(s.lastText).otherTime) { add('scheduleAll'); add('anyMore'); return listen(s.phase === 'closing' ? 'closing' : s.phase, 'yesno', { timeout: 10 }); } // tomorrow / at night: the whole day (what the call decided stays)
    if (/^taken/.test(s.pending?.outcome ?? '')) { add('nowTabletsShort', { meds: s.meds }); add('anyMore'); return listen('closing', 'yesno', { timeout: 7, label: 'anything else' }); } // already taken: just say which they were
    s.pending = null; // a help request at "anything else?" reopens the help
    if (s.whichTold) add('nowTabletsShort', { meds: s.missing }); else add('nowTablets', { meds: s.missing, others }); // the long version once
    s.whichTold = true;
    return waitOn();
  };
  // Took a tablet twice: nothing more now, the doctor hears at once (a ticket, which also tells the family).
  const doubleDose = text => {
    const named = [...new Set(medMentions(text, s.meds).map(m => s.meds[m.med]))];
    s.missing = null; s.took = null;
    effect({ kind: 'ticket', question: `${s.p.name} says they took ${named.length ? named.map(m => m.name).join(', ') : 'a tablet'} twice at the ${s.slot} dose ("${text}"). Told not to take anything more until you call.` });
    effect({ kind: 'dose', status: 'double', meds: s.meds.map(m => ({ name: m.name, status: named.includes(m) || !named.length ? 'double' : 'unclear' })), said: [text] });
    add('doubleDose');
    return closing('double dose: doctor told');
  };
  // Tablets ran out: tell the family and the doctor now; no 30-minute call-back (it would not fix it).
  const ranOut = text => {
    const named = [...new Set(medMentions(text, s.meds).map(m => s.meds[m.med]))];
    const out = s.missing?.length ? s.missing : named.length ? named.slice(-1) : s.meds;
    effect({ kind: 'family', text: `${s.p.name}'s ${out.map(m => `${m.name}${m.colour ? ` (${m.colour})` : ''}`).join(', ')} ran out at the ${s.slot} dose. Please arrange more so the course is not broken.` });
    effect({ kind: 'dose', status: out.length === s.meds.length ? 'missed' : 'partial', meds: s.meds.map(m => ({ name: m.name, status: out.includes(m) ? 'out' : s.took?.includes(m) || speech?.intent === 'taken' ? 'taken' : 'unclear' })), said: [text] });
    s.missing = null;
    add('ranOut', { meds: out });
    return closing(`${out.map(m => m.name).join(', ')} ran out: family and doctor told`);
  };
  // Wait on the line while they take it: the full line once, then short and varied.
  // "Take it now, I'm on the line" is said once, right after the agent says what to take; after that it waits
  // quietly (it was said after every answer on a real call).
  const waitOn = (label = 'taking it now') => {
    if (!s.waitSaid) add('helpWait');
    s.waitSaid = (s.waitSaid ?? 0) + 1;
    return listen('help', 'yesno', { timeout: s.waitFor ?? 10, label });
  };
  // Some tablets taken, some not: name the missing one by colour and wait on the line while they take it.
  const medsNamed = list => s.meds.filter(m => (list ?? []).some(n => { const t = String(n).toLowerCase(); return t && (t.includes(m.name.toLowerCase()) || m.name.toLowerCase().includes(t) || (m.colour && t.includes(m.colour))); }));
  const partly = r => {
    const missing = medsNamed(r.missing), took = medsNamed(r.took).filter(m => !missing.includes(m));
    if (!missing.length || missing.length === s.meds.length || s.phase !== 'dose') return null;
    if (!took.length) return null; // "didn't take" with one tablet named is not "took the others": no evidence, so not partial
    s.missing = missing; s.took = took;
    missing.forEach(med => add('describe', { med })); // name the one still to take, by look
    return waitOn();
  };
  const keypad = () => { add('keypad'); s.phase = 'keypad'; out.listen = { mode: 'voice', chips: 'yesno', timeout: 10 }; return out; };
  const unclearDose = why => { add('bye'); dose('unclear'); return finish(why); };
  // Still unclear: one plain yes/no question (never "press 1"); a key still works.
  const yesNo = keypad;
  const endEarly = () => {
    add('endEarly');
    // "Busy, call later" on a dose call: book the call-back; the dose is only marked unclear if the call-back also fails.
    if (s.type === 'dose') { if (s.retry) dose(s.took?.length ? 'partial' : 'unclear', 'unclear'); else effect({ kind: 'retry', minutes: 30 }); }
    if (s.type === 'explain') { effect({ kind: 'teach', status: 'partly' }); effect({ kind: 'retry', minutes: 30 }); }
    return finish('patient wanted to end the call: calling back later');
  };

  // ----- the LLM's reading of a free-form reply -----
  if (input.type === 'llm') {
    if (input.intent === 'red_flag') { if (s.pending) out.effects.push(...s.pending.effects); s.pending = null; return red(input.flag in FLAG_EN ? input.flag : 'other', s.lastText); }
    if (s.phase === 'closing') {
      if (input.reply && !input.spoken) out.say.push({ text: input.reply, en: input.reply_english, lang: s.p.lang });
      if (input.reply) s.history.push({ who: 'agent', text: input.reply });
      if (input.intent === 'ask_doctor') s.pending.effects.push({ kind: 'ticket', question: input.doctor_question || s.lastText });
      if (input.intent === 'not_taken' && /^taken/.test(s.pending?.outcome ?? '')) { s.pending = null; s.took = null; s.missing = null; s.phase = 'dose'; return partly(input) ?? notTaken(); } // "no, I did not take it": the yes was wrong
      if (input.intent !== 'end_call' && input.intent !== 'no_more_questions' && s.closes < 4) { s.closes++; add('anyMore'); return listen('closing', 'yesno', { timeout: 7, label: 'anything else' }); }
      return goodbye();
    }
    // spoken: a streamed call already played the reply sentence by sentence while the model wrote it.
    if (input.reply) { if (!input.spoken) out.say.push({ text: input.reply, en: input.reply_english, lang: s.p.lang }); s.history.push({ who: 'agent', text: input.reply }); }
    // A question for the doctor reaches the doctor: always when the model says ask_doctor, and in the doubts step
    // whenever it wrote one (it once labelled "can I skip it if my sugar is normal?" as "incorrect" and the doubt was lost).
    const dq = /^(n\/?a|none|null|no|-|nil)?$/i.test(String(input.doctor_question ?? '').trim()) ? '' : String(input.doctor_question).trim();
    if (input.intent === 'ask_doctor' || (s.phase === 'qa' && dq)) { effect({ kind: 'ticket', question: dq || s.lastText }); if (s.phase === 'qa' && input.intent !== 'ask_doctor') input.intent = 'answered'; }
    if (input.intent === 'end_call') return endEarly();
    if (s.phase === 'help' && input.intent === 'ask_doctor') return notTaken(); // can't find it / looks different: doctor told, call back
    if (['dose', 'confirm', 'help'].includes(s.phase)) {
      if (input.intent === 'taken') return taken();
      if (input.intent === 'not_taken') return partly(input) ?? notTaken();
    }
    if (s.phase === 'med') {
      if (input.intent === 'correct') { if (!input.reply) add('rightShort'); return nextMed(); }
      if (input.intent === 'incorrect') return wrongAnswer();
    }
    if (s.phase === 'qa') {
      if (input.intent === 'no_more_questions') return closeExplain();
      if (['answered', 'ask_doctor'].includes(input.intent) && ++s.questions >= 3) return closeExplain();
    }
    if (input.intent === 'unclear' || !input.intent) {
      if (++s.misses >= 2) return s.phase === 'med' ? wrongAnswer() : s.phase === 'qa' ? closeExplain() : yesNo();
      if (!input.reply) add('noise');
      return listen(s.phase, s.phase === 'med' ? 'teachMed' : s.phase, s.phase === 'med' ? { label: 'teach-back' } : s.phase === 'qa' ? { label: 'question' } : {});
    }
    if (++s.chats > 4) return s.phase === 'med' ? nextMed() : s.phase === 'qa' ? closeExplain() : yesNo(); // keep the call short
    // answered / off topic / doctor question: the model's own words already brought them back. A scripted
    // re-ask on top of every reply is what made calls sound pre-recorded; only when it said nothing.
    if (s.type === 'dose' && ['dose', 'help', 'confirm', 'closing'].includes(s.phase) && input.reply) {
      const due = s.phase === 'help' && s.missing?.length ? s.missing : s.meds;
      const said = new Set(medMentions(input.reply, s.meds).map(m => s.meds[m.med]));
      if (said.size && due.some(m => !said.has(m))) add('nowTabletsShort', { meds: due }); // the model left a tablet out: say all of them
    }
    if (input.reply && /[?？]/.test(input.reply)) return listen(s.phase, s.phase === 'med' ? 'teachMed' : s.phase, s.phase === 'med' ? { label: 'teach-back' } : s.phase === 'qa' ? { label: 'question' } : {});
    return reask(); // it answered without asking: one short question (the full list is said only once)
  }

  // The patient can change language at any point: by asking for one, or by answering in Tamil or Hindi script.
  // (English words inside Tamil or Hindi speech are normal, so English is taken only when asked for.)
  if (input.type === 'speech' && input.text && !['new', 'lang', 'done'].includes(s.phase)) {
    // The language changes only when the patient asks for one ("speak English", "தமிழ்ல பேசுங்க"), never because
    // they said a few words in another language. Then it stays until they ask again.
    const asked = langAsked(input.text), to = asked;
    if (to && to !== s.p.lang) {
      s.p.lang = to; s.p.langConfirmed = true; s.langSaid = true; effect({ kind: 'lang', lang: to }); add('langSet');
      s.asked = 0; return reask(); // the full question again, tablet names included, in the new language
    } else if (asked && asked === s.p.lang && !s.langSaid && !['closing', 'flagConfirm'].includes(s.phase)) { s.langSaid = true; add('langSet'); return reask(); } // already in it: once, then never again
  }
  if (s.phase === 'closing') {
    if (input.type !== 'speech' || !input.text) return goodbye(); // silence or a key after "anything else?": done
    if (speech.intent === 'red_flag') { out.effects.push(...(s.pending?.effects ?? [])); s.pending = null; return onFlag(speech); }
    if (s.type === 'dose') { const q = greetBack(input.text) ?? onlyCheck(input.text) ?? lookCheck(input.text) ?? tabletQuestion(input.text); if (q) return q; }
    if (s.type === 'dose' && signals(input.text).which) return whichNow(); // "which tablet?" at "anything else?": help again
    if (signals(input.text).hear) { add('canHear'); add('anyMore'); return listen('closing', 'yesno', { timeout: 7, label: 'anything else' }); }
    if (speech.intent === 'stop_calls') { out.effects.push(...(s.pending?.effects ?? [])); s.pending = null; add('optOut'); effect({ kind: 'optout', text: input.text }); return finish('asked not to be called again'); }
    const short = input.text.trim().split(/\s+/).length <= 2;
    // "இல்ல", "no", "bye", "சரி", "ok", "ம்ம்": nothing else. Anything longer may be a question or a correction.
    const bye = /bye|thanks|thank|that'?s all|nothing|போதும்|அவ்வளவு|வச்சிடுங்க|தேங்க்ஸ்|நன்றி|ஒண்ணும் இல்ல|बस|धन्यवाद|थैंक|कुछ नहीं/i.test(input.text);
    const agree = input.text.toLowerCase().replace(/[^\p{L}\p{M}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean).every(w => YES_WORDS.includes(w) || isBackchannel(w));
    if (bye || (short && (agree || ['not_taken', 'taken'].includes(speech.intent)))) return goodbye(); // "ஆ சரிங்க", "ok", "இல்ல": done
    // "இல்லை, நான் போடல" after a "taken": the yes was wrong (noise, or heard too early). Back to the dose.
    if (/^taken/.test(s.pending?.outcome ?? '') && speech.intent === 'not_taken' && input.text.trim().split(/\s+/).length >= 2) { s.pending = null; s.took = null; s.missing = null; s.phase = 'dose'; return notTaken(); }
    out.llm = { utterance: input.text, goal: goal(s), history: s.history.slice(-8) };
    return out;
  }

  if (s.phase === 'flagConfirm') {
    const no = speech?.intent === 'not_taken' || input.key === '2';
    if (!no) return red(s.flag.flag, s.flag.text);
    s.phase = s.flag.back;
    s.flag = null;
    return reask();
  }

  // ----- start -----
  if (s.phase === 'new') {
    // The doctor's own recorded voice first: patients trust a voice they know and stay on the line.
    if (s.type === 'explain' && s.intro) out.say.push({ audio: 'intro', en: `${s.p.doctor}'s recorded message` });
    // The language the doctor chose in the form starts the call; only when none was chosen does it ask.
    if (s.type === 'explain' && s.p.askLang && !s.p.langConfirmed) { s.phase = 'lang'; return reask(); }
    if (s.type === 'explain') { add('greet'); add('intro'); return explainMed(); }
    if (s.type === 'answer') { // the doctor's answer to an earlier doubt, then "any other doubt?"
      add('greet'); add(s.answer.report ? 'reportSays' : 'doctorSays');
      out.say.push({ text: s.answer.text, en: s.answer.lang === 'en' ? undefined : s.answer.en, lang: s.answer.lang }); s.history.push({ who: 'agent', text: s.answer.text });
      add('anyDoubt');
      return listen('qa', 'qa', { label: 'question' });
    }
    if (s.type === 'doubt') { add('doubtOpen'); return listen('qa', 'doubt', { label: 'question', timeout: 15 }); }
    add('doseHello', { retry: s.retry }); add('doseQuestion', { retry: s.retry }); s.asked = 1; // hello and why first, never straight into the question
    return listen('dose', 'dose');
  }

  if (s.phase === 'lang') {
    const lang = input.type === 'speech' ? langChoice(input.text) : '';
    if (lang) { s.p.lang = lang; s.p.langConfirmed = true; effect({ kind: 'lang', lang }); add('langSet'); }
    else if (++s.misses < 2 && input.type !== 'silence') return reask();
    s.misses = 0; // no clear answer: the language the doctor chose
    if (!lang) add('greet'); // the opening already said who is calling; greet again only if no language was chosen
    add('intro');
    return explainMed();
  }

  if (s.phase === 'keypad') { // the last plain yes/no (a key still works if they press one)
    const yes = input.key === '1' || speech?.intent === 'taken', no = input.key === '2' || speech?.intent === 'not_taken';
    return yes ? taken() : no ? notTaken() : unclearDose('still unclear after a plain yes/no: logged for review');
  }

  // silence
  if (input.type === 'silence') {
    if (s.phase === 'help' && (s.checks ?? 0) < 3) { s.checks = (s.checks ?? 0) + 1; s.waitFor = 10; add('helpCheck'); return listen('help', 'yesno', { timeout: 10, label: 'taking it now' }); } // taking the tablet: "are you back?" every 10 s, 3 times, then a call-back
    if (s.phase === 'help') return notTaken();
    if (++s.silences > 1) return s.phase === 'med' ? (s.wrong.push(s.meds[s.i].name), nextMed()) : s.phase === 'qa' ? closeExplain() : s.phase === 'help' ? notTaken() : s.type === 'dose' && !s.retry ? (add('doseLater'), effect({ kind: 'retry', minutes: 30 }), finish('no reply: calling back later')) : unclearDose('no response: logged');
    add('silence');
    return reask();
  }
  // keys
  if (input.type === 'key') {
    if (['dose', 'confirm', 'help'].includes(s.phase)) return input.key === '1' ? taken() : input.key === '2' ? notTaken() : reask();
    if (s.phase === 'med' && input.key === '9') return explainMedAgain();
    if (s.phase === 'qa') return closeExplain();
    return reask();
  }
  function explainMedAgain() { add('med', { med: s.meds[s.i] }); add('checkMed', { med: s.meds[s.i] }); return listen('med', 'teachMed', { label: 'teach-back' }); }

  // speech: danger words first, then "spell it / which tablet", then the expected answer, else the LLM
  if (!input.text) { if (++s.misses >= 2) return s.phase === 'med' ? wrongAnswer() : s.phase === 'qa' ? closeExplain() : yesNo(); add('noise'); return listen(s.phase, s.phase === 'med' ? 'teachMed' : s.phase, s.phase === 'med' ? { label: 'teach-back' } : {}); }
  if (speech.intent === 'red_flag') return onFlag(speech);
  // "Stop calling me": honoured at once, in any phase. The clinic sees it and can turn calls back on.
  if (speech.intent === 'stop_calls') { s.pending = null; add('optOut'); effect({ kind: 'optout', text: input.text }); return finish('asked not to be called again'); }
  // On a dose call, "which tablet now?" gets this time's tablets, the others "not now", and waiting on the line.
  if (s.type === 'dose' && ['dose', 'confirm', 'help'].includes(s.phase) && signals(input.text).which && !signals(input.text).otherTime) { const q = tabletQuestion(input.text); return q ?? whichNow(); } // "night-க்கு என்ன பண்ணனும்?" is about night, not now
  const info = s.infos < 3 ? infoRequest(input.text) : null;
  if (info) {
    s.infos++;
    const named = [...new Set(medMentions(input.text, s.meds).map(m => m.med))];
    const which = s.phase === 'med' && !named.length ? [s.i] : named.length ? named : s.meds.map((_, k) => k);
    for (const k of which) add(info, { med: s.meds[k] });
    return reask();
  }

  if (s.phase === 'med') {
    const med = s.meds[s.i], said = timesSaid(input.text);
    if (said.length) return med.times.every(t => said.includes(t)) && said.every(t => med.times.includes(t)) ? (add('rightShort'), nextMed()) : wrongAnswer();
    return askLLM();
  }
  if (s.phase === 'qa') {
    if (speech.intent === 'not_taken' && input.text.split(/\s+/).length <= 3) return closeExplain(); // "illa", "no", "nahi"
    return askLLM();
  }
  if (s.phase === 'confirm') {
    { s.phase = 'dose'; s.inConfirm = true; const q = onlyCheck(input.text) ?? lookCheck(input.text); s.inConfirm = false; if (q) return q; s.phase = 'confirm'; } // "only the white one": the rest is still due
    if (speech.intent === 'taken') return taken();
    if (speech.intent === 'not_taken') { s.phase = 'dose'; return notTaken(); } // "no, not the yellow": help, as on the first answer
  }
  // dose. Replies the rules settle before the LLM: a family member, a double dose, tablets run out, "later", "say again".
  if (s.type === 'dose' && ['dose', 'confirm', 'help'].includes(s.phase)) {
    const sig = signals(input.text);
    if (sig.timeNow) { add('timeNow'); return s.phase === 'help' ? listen('help', 'yesno', { timeout: 45, label: 'taking it now' }) : reask(); } // "what time is it?"
    if (sig.hear && speech.intent !== 'taken' && speech.intent !== 'not_taken') { add('canHear'); return reask(); } // "can you hear me?": yes, then the question
    if (sig.goingTo) { s.missing = s.missing?.length ? s.missing : s.meds.filter(m => !s.took?.includes(m)); s.took ??= []; s.waiting = true; s.checks = 0; s.waitFor = waitSeconds(input.text); return waitOn(); } // "wait 2 seconds": exactly that long
    { const q = !sig.double && !sig.ranOut ? greetBack(input.text) ?? onlyCheck(input.text) ?? lookCheck(input.text) ?? tabletQuestion(input.text) : null; if (q) return q; }
    if (sig.which && !sig.double && !sig.ranOut) return whichNow();
    if (sig.double) return doubleDose(input.text);
    if (sig.ranOut) return ranOut(input.text);
    if (sig.family && !s.p.proxy) {
      s.p.proxy = /daughter|பொண்ணு|மகள்|बेटी/i.test(`${s.p.family?.relation ?? ''} ${input.text}`) ? 'F' : 'M';
      if (speech.intent === 'taken') return taken(); // "I gave Amma both": given by family
      add('doseAskFamily'); return listen('dose', 'dose');
    }
    if (sig.notFound) { // "took the white, can't find the yellow" counts too
      if (s.phase === 'help') { // looked for it by its look and still no: a substitute or a missing strip
        effect({ kind: 'ticket', question: `${s.p.name} cannot find ${s.missing.map(m => `${m.name} (${[m.colour, m.shape].filter(Boolean).join(' ') || 'tablet'})`).join(', ')} at the ${s.slot} dose ("${input.text}"). The pharmacy may have given another brand or colour, or the strip is missing.` });
        return notTaken();
      }
      const named = [...new Set(medMentions(input.text, s.meds).map(m => s.meds[m.med]))];
      const missing = named.length ? named.slice(-1) : s.meds; // "white one I took, the yellow one I can't find": the last one named
      s.missing = missing; s.took = speech.intent === 'taken' || classify(input.text).hits.some(h => h.intent === 'taken') ? s.meds.filter(m => !missing.includes(m)) : [];
      for (const m of missing) add('describe', { med: m }); // by look: "மஞ்சள் கலர், முட்டை வடிவ மாத்திரை"
      return waitOn('finding it');
    }
    if (sig.repeat && speech.intent !== 'taken') { if (++s.repeats <= 2) { s.asked = 0; return reask(); } } // didn't hear it: the full question again
    if (sig.later && speech.intent !== 'taken') { s.offered = true; return notTaken(); } // out of the house: no "take it now"
  }
  if (s.phase === 'help') {
    // "ஆமா" / "சரி" to "can you take them now?" agrees to take them; "போட்டுட்டேன்" says it is done.
    const agreeOnly = input.text.toLowerCase().replace(/[^\p{L}\p{M}\s]/gu, ' ').trim().split(/\s+/).every(w => YES_WORDS.includes(w) || isBackchannel(w));
    if (agreeOnly && !s.waiting) { s.waiting = true; return waitOn(); }
    if (speech.intent === 'taken') return taken();
    // A plain "no" books the call-back. Anything longer may say why ("both are white, there's no yellow": a substitute
    // or a missing strip), which the doctor must hear: the LLM reads it.
    if (speech.intent === 'not_taken' && input.text.trim().split(/\s+/).length <= 3) return notTaken();
    return askLLM();
  }
  // A reply that names tablets ("வெள்ள மாத்திரை போட்டேன், மஞ்சள் போடல") may be "some, not all": the LLM reads which.
  if (s.meds.length > 1 && medMentions(input.text, s.meds).length && speech.intent !== 'other_person') return askLLM();
  if (speech.intent === 'other_person' || speech.intent === 'not_taken') return notTaken(speech.intent);
  if (speech.intent === 'taken') {
    if (input.conf != null && input.conf < 0.6) { add('doseConfirm'); return listen('confirm', 'yesno'); } // confirm before saving
    return taken();
  }
  if (input.conf != null && input.conf < 0.5) { if (++s.misses >= 2) return yesNo(); add('noise'); return listen('dose', 'dose'); }
  return askLLM();
}

// Run one step, asking the LLM as often as the engine needs. converse(request) -> {intent, reply, ...}.
export async function drive(s, input, converse) {
  let out = step(s, input);
  while (out.llm) {
    let r;
    try { r = await converse(out.llm); } catch { r = { intent: 'unclear' }; }
    const next = step(s, { type: 'llm', ...r });
    out = { say: [...out.say, ...next.say], effects: [...out.effects, ...next.effects], listen: next.listen, end: next.end, llm: next.llm };
  }
  return out;
}

// Every line a call might speak, so a phone call can have its audio ready before it dials.
export function allLines(s) {
  const keys = s.type === 'explain'
    ? ['greet', 'intro', 'langSet', 'rightShort', 'anyDoubt', 'anyMore', 'close', 'otherPerson', 'silence', 'redAction', 'endEarly', 'noise']
    : s.type === 'answer' ? ['greet', s.answer?.report ? 'reportSays' : 'doctorSays', 'anyDoubt', 'anyMore', 'bye', 'otherPerson', 'silence', 'redAction', 'endEarly', 'noise']
    : ['doseHello', 'doseQuestion', 'doseAsk', 'doseThanks', 'doseConfirm', 'doseLater', 'noise', 'keypad', 'bye', 'otherPerson', 'silence', 'redAction', 'endEarly', 'helpWait', 'helpDone', 'anyMore', 'helpNow', 'optOut', 'doseAskFamily', 'doseThanksFamily', 'doubleDose', 'nowTablets', 'doseAskAgain', 'canHear', 'scheduleAll', 'nowTabletsShort', 'isItThis', 'helpWaitShort', 'thisCall', 'timeNow', 'nextCall'];
  const lines = keys.map(k => lineFor(s, k));
  if (s.type === 'answer' && s.answer?.text) lines.push({ text: s.answer.text, en: s.answer.en, lang: s.answer.lang });
  if (s.type === 'explain') {
    lines.push(lineFor(s, 'chooseLang', {}, s.home));
    for (const med of s.meds) lines.push(lineFor(s, 'med', { med }), lineFor(s, 'checkMed', { med }), lineFor(s, 'fixMed', { med }));
    if (s.p.plan.warnings?.length) lines.push(lineFor(s, 'warn', { warnings: s.p.plan.warnings }));
  }
  for (const med of s.meds) lines.push(lineFor(s, 'describe', { med }), lineFor(s, 'spell', { med }));
  for (const flag of Object.keys(FLAG_EN)) lines.push(lineFor(s, 'flagConfirm', { flag }));
  return lines;
}
