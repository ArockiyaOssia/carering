// Call flows as one small state machine, shared by the browser simulator and real phone calls.
// Clear replies are handled by fast rules (keys, "eduthutten", times of day, danger words, "spell it").
// Anything else (a question, chit-chat, "can you hang up?") goes to the LLM, grounded on the prescription,
// which replies in the patient's language and tells the engine what the patient meant.
//
// step(session, input) -> { say: [{text, en, lang} | {system}], listen, end, effects, llm }
//   input: {type:'start'} | {type:'speech', text, conf} | {type:'key', key} | {type:'silence'} | {type:'llm', intent, reply, ...}
//   out.llm set: the transport asks the LLM (converse) and feeds the answer back as {type:'llm'}; drive() does that loop.
import { classify, line, infoRequest, medMentions, timesSaid, langChoice, langAsked, langOfScript, FLAG_EN } from './core.js';

// answer: for type 'answer', the doctor's reply to a patient's doubt, already in the patient's language { text, en, lang }.
export function startCall({ type, p, slot = null, retry = false, answer = null }) {
  const meds = type === 'dose' ? p.plan.medicines.filter(m => m.times.includes(slot)) : p.plan.medicines;
  return { type, p: { ...p }, slot, retry, answer, meds, phase: 'new', i: 0, fixed: false, wrong: [], misses: 0, silences: 0, infos: 0, chats: 0, questions: 0, flag: null, history: [], lastText: '' };
}

const lineFor = (s, key, ctx = {}, lang = s.p.lang) => line(lang, key, { p: s.p, doctor: s.p.doctor, slot: s.slot, meds: s.meds, ...ctx });

// What happens when nobody picks up, twice.
export function noAnswer(s) {
  if (s.type === 'answer') return s.answer?.report
    ? { end: 'not answered twice: family told the report summary', effects: [{ kind: 'family', text: `${s.p.name} did not answer ${s.p.doctor}'s call about their report. Summary: ${s.answer.en ?? ''}`.slice(0, 200) }] }
    : { end: "not answered twice: family told the doctor's answer", effects: [{ kind: 'family', text: `${s.p.name} did not answer ${s.p.doctor}'s call-back. The doctor's answer: ${s.answer?.en ?? ''}`.slice(0, 200) }] };
  return s.type === 'dose'
    ? { end: 'missed: no answer twice', effects: [{ kind: 'dose', status: 'missed' }] }
    : { end: 'not answered twice: family asked to help', effects: [{ kind: 'teach', status: 'no answer' }, { kind: 'family', text: `We could not reach ${s.p.name} to explain the new tablets from ${s.p.doctor}. Please help them with it, or ask them to call the clinic.` }] };
}

// What the LLM is told the agent is waiting for, per phase.
function goal(s) {
  const med = s.meds[s.i];
  if (s.phase === 'med') return `You explained ${med.name} (${med.colour || ''} ${med.shape || ''} tablet) and asked when the patient will take it. Correct answer: ${med.times.join(' and ')}${med.food !== 'any' ? `, ${med.food} food` : ''}. Use intent "correct" if their answer matches, "incorrect" if it does not.`;
  if (s.phase === 'dose' || s.phase === 'confirm') return `You asked whether the patient has taken the ${s.slot} tablets (${s.meds.map(m => m.name).join(', ')}). Use intent "taken" or "not_taken" if they answered that.`;
  return 'You asked whether the patient has any doubt about the tablets. Use intent "no_more_questions" if they have none.';
}

export function step(s, input) {
  const out = { say: [], listen: null, end: null, effects: [], llm: null };
  const add = (key, ctx, lang) => { const l = lineFor(s, key, ctx, lang); out.say.push(l); s.history.push({ who: 'agent', text: l.text }); };
  const listen = (phase, chips, extra = {}) => { s.phase = phase; out.listen = { mode: 'voice', chips, timeout: 10, sttLang: s.p.lang === 'en' ? 'auto' : s.p.lang, ...extra }; return out; };
  const finish = outcome => { s.phase = 'done'; out.end = outcome; return out; };
  const effect = e => out.effects.push(e);
  const speech = input.type === 'speech' && input.text ? classify(input.text) : null;
  if (input.type === 'speech' && input.text) { s.history.push({ who: 'patient', text: input.text }); s.lastText = input.text; }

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
    if (s.phase === 'lang') { add('chooseLang', {}, 'en'); return listen('lang', 'lang', { timeout: 10, sttLang: 'auto', label: 'language' }); }
    if (s.phase === 'flagConfirm') { add('flagConfirm', { flag: s.flag.flag }); return listen('flagConfirm', 'yesno', { timeout: 8 }); }
    if (s.phase === 'med') { add('checkMed', { med: s.meds[s.i] }); return listen('med', 'teachMed', { label: 'teach-back' }); }
    if (s.phase === 'qa') { add('anyMore'); return listen('qa', 'qa', { label: 'question' }); }
    if (s.phase === 'confirm') { add('doseConfirm'); return listen('confirm', 'yesno'); }
    add('doseAsk'); return listen('dose', 'dose');
  };

  // ----- dose call -----
  const taken = () => { add('doseThanks'); effect({ kind: 'dose', status: 'taken' }); return finish('taken'); };
  const notTaken = who => {
    if (s.retry) { add('bye'); effect({ kind: 'dose', status: 'missed' }); return finish('missed: still not taken'); }
    add(who === 'other_person' ? 'otherPerson' : 'doseLater');
    effect({ kind: 'retry', minutes: 30 });
    return finish(`${who === 'other_person' ? 'someone else answered' : 'not yet'}: calling back later`);
  };
  // Still unclear: ask for a plain yes or no once (never "press 1"), then log it for review.
  const yesNo = () => (s.phase === 'confirm' ? unclearDose('unclear: logged for review') : (add('yesNo'), listen('confirm', 'yesno')));
  const unclearDose = why => { add('bye'); effect({ kind: 'dose', status: 'unclear' }); return finish(why); };
  const endEarly = () => {
    add('endEarly');
    if (s.type === 'dose') effect({ kind: 'dose', status: 'unclear' });
    if (s.type === 'explain') { effect({ kind: 'teach', status: 'partly' }); effect({ kind: 'retry', minutes: 30 }); }
    return finish('patient wanted to end the call: calling back later');
  };

  // ----- the LLM's reading of a free-form reply -----
  if (input.type === 'llm') {
    if (input.intent === 'red_flag') return red(input.flag in FLAG_EN ? input.flag : 'other', s.lastText);
    if (input.reply) { out.say.push({ text: input.reply, en: input.reply_english, lang: s.p.lang }); s.history.push({ who: 'agent', text: input.reply }); }
    if (input.intent === 'ask_doctor') effect({ kind: 'ticket', question: input.doctor_question || s.lastText });
    if (input.intent === 'end_call') return endEarly();
    if (['dose', 'confirm'].includes(s.phase)) {
      if (input.intent === 'taken') return taken();
      if (input.intent === 'not_taken') return notTaken();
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
    return reask(); // answered / off topic / doctor question: back to what we were asking
  }

  // The patient can change language at any point: by asking for one, or by answering in Tamil or Hindi script.
  // (English words inside Tamil or Hindi speech are normal, so English is taken only when asked for.)
  if (input.type === 'speech' && input.text && !['new', 'lang', 'done'].includes(s.phase)) {
    const asked = langAsked(input.text), script = langOfScript(input.text), to = asked || (script !== 'en' ? script : '');
    if (to && to !== s.p.lang) {
      s.p.lang = to; s.p.langConfirmed = true; effect({ kind: 'lang', lang: to }); add('langSet');
      if (asked) return reask(); // "speak Tamil": say the last question again in Tamil
    }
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
    if (s.type === 'explain' && !s.p.langConfirmed) { s.phase = 'lang'; return reask(); }
    if (s.type === 'explain') { add('greet'); add('intro'); return explainMed(); }
    if (s.type === 'answer') { // the doctor's answer to an earlier doubt, then "any other doubt?"
      add('greet'); add(s.answer.report ? 'reportSays' : 'doctorSays');
      out.say.push({ text: s.answer.text, en: s.answer.lang === 'en' ? undefined : s.answer.en, lang: s.answer.lang }); s.history.push({ who: 'agent', text: s.answer.text });
      add('anyDoubt');
      return listen('qa', 'qa', { label: 'question' });
    }
    if (s.type === 'doubt') { add('doubtOpen'); return listen('qa', 'doubt', { label: 'question', timeout: 15 }); }
    add('doseAsk');
    return listen('dose', 'dose');
  }

  if (s.phase === 'lang') {
    const lang = input.type === 'speech' ? langChoice(input.text) : '';
    if (lang) { s.p.lang = lang; s.p.langConfirmed = true; effect({ kind: 'lang', lang }); add('langSet'); }
    else if (++s.misses < 2 && input.type !== 'silence') return reask();
    s.misses = 0; // no clear answer: the language the doctor chose
    if (s.p.lang !== 'en') add('greet'); // the English opening already greeted them
    add('intro');
    return explainMed();
  }

  // silence
  if (input.type === 'silence') {
    if (++s.silences > 1) return s.phase === 'med' ? (s.wrong.push(s.meds[s.i].name), nextMed()) : s.phase === 'qa' ? closeExplain() : unclearDose('no response: logged');
    add('silence');
    return reask();
  }
  // keys
  if (input.type === 'key') {
    if (['dose', 'confirm'].includes(s.phase)) return input.key === '1' ? taken() : input.key === '2' ? notTaken() : reask();
    if (s.phase === 'med' && input.key === '9') return explainMedAgain();
    if (s.phase === 'qa') return closeExplain();
    return reask();
  }
  function explainMedAgain() { add('med', { med: s.meds[s.i] }); add('checkMed', { med: s.meds[s.i] }); return listen('med', 'teachMed', { label: 'teach-back' }); }

  // speech: danger words first, then "spell it / which tablet", then the expected answer, else the LLM
  if (!input.text) { if (++s.misses >= 2) return s.phase === 'med' ? wrongAnswer() : s.phase === 'qa' ? closeExplain() : yesNo(); add('noise'); return listen(s.phase, s.phase === 'med' ? 'teachMed' : s.phase, s.phase === 'med' ? { label: 'teach-back' } : {}); }
  if (speech.intent === 'red_flag') return onFlag(speech);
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
    if (speech.intent === 'taken') return taken();
    if (speech.intent === 'not_taken') return notTaken();
    return yesNo();
  }
  // dose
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
    : ['doseAsk', 'doseThanks', 'doseConfirm', 'doseLater', 'noise', 'yesNo', 'bye', 'otherPerson', 'silence', 'redAction', 'endEarly'];
  const lines = keys.map(k => lineFor(s, k));
  if (s.type === 'answer' && s.answer?.text) lines.push({ text: s.answer.text, en: s.answer.en, lang: s.answer.lang });
  if (s.type === 'explain') {
    lines.push(lineFor(s, 'chooseLang', {}, 'en'));
    for (const med of s.meds) lines.push(lineFor(s, 'med', { med }), lineFor(s, 'checkMed', { med }), lineFor(s, 'fixMed', { med }));
    if (s.p.plan.warnings?.length) lines.push(lineFor(s, 'warn', { warnings: s.p.plan.warnings }));
  }
  for (const med of s.meds) lines.push(lineFor(s, 'describe', { med }), lineFor(s, 'spell', { med }));
  for (const flag of Object.keys(FLAG_EN)) lines.push(lineFor(s, 'flagConfirm', { flag }));
  return lines;
}
