// Call flows as one small state machine, shared by the browser simulator and real phone calls.
// step(session, input) -> { say: [{text, en} | {system}], listen: null | {mode, chips, timeout, label}, end: null | outcome, effects: [] }
// input: {type:'start'} | {type:'speech', text, conf} | {type:'key', key} | {type:'silence'}
import { classify, teachBack, line, infoRequest, medMentions, FLAG_EN } from './core.js';

export function startCall({ type, p, slot = null, retry = false }) {
  const meds = type === 'dose' ? p.plan.medicines.filter(m => m.times.includes(slot)) : p.plan.medicines;
  return { type, p, slot, retry, meds, phase: 'new', attempt: 0, misses: 0, silences: 0, infos: 0, flag: null };
}

const lineFor = (s, key, ctx = {}) => line(s.p.lang, key, { p: s.p, doctor: s.p.doctor, slot: s.slot, meds: s.meds, ...ctx });

// What happens when nobody picks up, twice.
export function noAnswer(s) {
  return s.type === 'dose'
    ? { end: 'missed: no answer twice', effects: [{ kind: 'dose', status: 'missed' }] }
    : { end: 'not answered twice: ASHA asked to visit', effects: [{ kind: 'teach', status: 'no answer' }, { kind: 'asha', text: `${s.p.name} did not answer the explain call twice. Please explain the new prescription on your visit.` }] };
}

export function step(s, input) {
  const out = { say: [], listen: null, end: null, effects: [] };
  const add = (key, ctx) => out.say.push(lineFor(s, key, ctx));
  const listen = (phase, chips, extra = {}) => { s.phase = phase; out.listen = { mode: 'voice', chips, timeout: 9, ...extra }; return out; };
  const finish = outcome => { s.phase = 'done'; out.end = outcome; return out; };
  const effect = e => out.effects.push(e);
  const speech = input.type === 'speech' ? classify(input.text) : null;

  // Red-flag words win over everything. Ask once only if the line was unclear or also had a "no"
  // in it ("nenju vali illa"); yes, unclear or silence escalates.
  const red = (flag, text) => { add('redAction'); effect({ kind: 'alert', flag, text }); return finish(`RED FLAG: ${FLAG_EN[flag]}`); };
  const onFlag = c => {
    const unsure = (input.conf != null && input.conf < 0.6) || c.hits.some(h => h.intent === 'not_taken');
    if (!unsure) return red(c.flag, input.text);
    s.flag = { flag: c.flag, text: input.text, back: s.phase };
    add('flagConfirm', { flag: c.flag });
    return listen('flagConfirm', 'yesno', { timeout: 8 });
  };

  // ----- explain call -----
  const askTeach = first => { add(first ? 'teachAsk' : 'tryAgain'); return listen('teach', 'teach', { label: 'teach-back', timeout: 15 }); };
  const teachFail = () => {
    effect({ kind: 'teach', status: 'failed' });
    effect({ kind: 'asha', text: `${s.p.name} could not repeat the prescription back. Please explain the tablets in person.` });
    add('teachFail'); add('close');
    return finish('teach-back failed: ASHA visit');
  };

  // ----- dose call -----
  const askDose = () => { add('doseAsk'); return listen('dose', 'dose'); };
  const taken = () => { add('doseThanks'); effect({ kind: 'dose', status: 'taken' }); return finish('taken'); };
  const notTaken = who => {
    if (s.retry) { add('bye'); effect({ kind: 'dose', status: 'missed' }); return finish('missed: still not taken'); }
    add(who === 'other_person' ? 'otherPerson' : 'doseLater');
    effect({ kind: 'retry', minutes: 30 });
    return finish(`${who === 'other_person' ? 'someone else answered' : 'not yet'}: calling back in 30 min`);
  };
  const keypad = () => { add('keypad'); s.phase = 'keypad'; out.listen = { mode: 'keys', chips: null, timeout: 10 }; return out; };
  const unclear = why => { add('bye'); effect({ kind: 'dose', status: 'unclear' }); return finish(why); };

  if (s.phase === 'flagConfirm') {
    const no = speech?.intent === 'not_taken' || input.key === '2';
    if (!no) return red(s.flag.flag, s.flag.text);
    const back = s.flag.back;
    s.flag = null;
    return back === 'teach' ? askTeach(false) : askDose();
  }

  // "Spell it" / "what does it look like" / "didn't get the name": describe the tablet, then ask again.
  const info = speech && speech.intent !== 'red_flag' && ['teach', 'dose'].includes(s.phase) && s.infos < 3 ? infoRequest(input.text) : null;
  if (info) {
    s.infos++;
    const named = [...new Set(medMentions(input.text, s.meds).map(m => m.med))];
    for (const k of named.length ? named : s.meds.map((_, k) => k)) add(info, { med: s.meds[k] });
    return s.phase === 'teach' ? askTeach(true) : askDose();
  }

  if (s.type === 'explain') {
    if (s.phase === 'new') {
      add('greet'); add('intro');
      for (const med of s.meds) add('med', { med });
      if (s.p.plan.warnings?.length) add('warn', { warnings: s.p.plan.warnings });
      return askTeach(true);
    }
    if (input.type === 'key') { for (const med of s.meds) add('med', { med }); return askTeach(true); } // any key: repeat
    if (input.type === 'silence') { if (++s.silences > 1) return teachFail(); add('silence'); return askTeach(true); }
    if (speech.intent === 'red_flag') return onFlag(speech);
    if (speech.intent === 'other_person') { add('otherPerson'); effect({ kind: 'retry', minutes: 30 }); return finish('someone else answered: calling back in 30 min'); }
    const tb = teachBack(input.text, s.meds);
    out.say.push({ system: tb.pass ? 'Teach-back: every tablet and time correct' : `Teach-back: needs correction for ${tb.wrong.map(k => s.meds[k].name).join(', ')}` });
    if (tb.pass) { effect({ kind: 'teach', status: 'passed' }); add('correct'); add('close'); return finish('understood (teach-back passed)'); }
    if (s.attempt < 2) {
      s.attempt++;
      add('fix');
      for (const k of tb.wrong) add('med', { med: s.meds[k] }); // correct only what was wrong
      return askTeach(false);
    }
    return teachFail();
  }

  // dose call
  if (s.phase === 'new') return askDose();
  if (s.phase === 'keypad') return input.key === '1' ? taken() : input.key === '2' ? notTaken() : unclear('unclear even on keypad: logged for review');
  if (s.phase === 'confirm') {
    if (speech?.intent === 'taken' || input.key === '1') return taken();
    if (speech?.intent === 'not_taken' || input.key === '2') return notTaken();
    return keypad();
  }
  if (input.type === 'key') return input.key === '1' ? taken() : input.key === '2' ? notTaken() : askDose(); // 9: repeat
  if (input.type === 'silence') { if (++s.silences > 1) return unclear('no response: logged'); add('silence'); return askDose(); }
  if (speech.intent === 'red_flag') return onFlag(speech);
  if (speech.intent === 'other_person' || speech.intent === 'not_taken') return notTaken(speech.intent);
  if (speech.intent === 'unknown') { if (++s.misses >= 2) return keypad(); add('noise'); return listen('dose', 'dose'); }
  if (input.conf != null && input.conf < 0.6) { add('doseConfirm'); return listen('confirm', 'yesno'); } // confirm before saving
  return taken();
}

// Every line a call might speak, so a phone call can have its audio ready before it dials.
export function allLines(s) {
  const keys = s.type === 'explain'
    ? ['greet', 'intro', 'teachAsk', 'tryAgain', 'fix', 'correct', 'close', 'teachFail', 'otherPerson', 'silence', 'redAction']
    : ['doseAsk', 'doseThanks', 'doseConfirm', 'doseLater', 'noise', 'keypad', 'bye', 'otherPerson', 'silence', 'redAction'];
  const lines = keys.map(k => lineFor(s, k));
  for (const med of s.meds) lines.push(lineFor(s, 'describe', { med }), lineFor(s, 'spell', { med }));
  if (s.type === 'explain') {
    for (const med of s.meds) lines.push(lineFor(s, 'med', { med }));
    if (s.p.plan.warnings?.length) lines.push(lineFor(s, 'warn', { warnings: s.p.plan.warnings }));
  }
  for (const flag of Object.keys(FLAG_EN)) lines.push(lineFor(s, 'flagConfirm', { flag }));
  return lines;
}
