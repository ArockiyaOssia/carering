// LLM: structure the doctor's dictation, and answer a patient's doubt from the plan.
// Claude when ANTHROPIC_API_KEY is set; otherwise free OpenAI-compatible providers in order
// (Groq, Cerebras, Gemini, OpenRouter, Sarvam), rotating through numbered keys on rate limits.
// Callers fall back to the offline rules in public/core.js when these throw.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { classify as classifyKey, keysFor, pool } from './keys.js';

const CLAUDE_MODEL = 'claude-opus-5-5';
const PROVIDERS = {
  // Hackathon credits: any OpenAI-compatible endpoint (EMERGENT_BASE_URL ending in /v1, EMERGENT_KEY, EMERGENT_MODEL).
  // Used first for medical reports, where a stronger model is worth a few seconds.
  emergent: { name: `Emergent ${process.env.EMERGENT_MODEL ?? ''}`.trim(), env: 'EMERGENT_KEY', url: process.env.EMERGENT_BASE_URL && `${process.env.EMERGENT_BASE_URL.replace(/\/$/, '')}/chat/completions`, model: process.env.EMERGENT_MODEL },
  groq: { name: 'Groq gpt-oss-120b', env: 'GROQ_KEY', url: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-120b', effort: true },
  cerebras: { name: 'Cerebras gpt-oss-120b', env: 'CEREBRAS_KEY', url: 'https://api.cerebras.ai/v1/chat/completions', model: 'gpt-oss-120b', effort: true },
  gemini: { name: 'Gemini Flash-Lite', env: 'GOOGLE_KEY', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: 'gemini-flash-lite-latest', timeout: 4_000 }, // answers in about 1 s but sometimes stalls: give up early
  openrouter: { name: 'OpenRouter Gemma', env: 'OPENROUTER_KEY', url: 'https://openrouter.ai/api/v1/chat/completions', model: 'google/gemma-4-31b-it:free' },
  sarvam: { name: 'Sarvam-105B', env: 'SARVAM_API_KEY', url: 'https://api.sarvam.ai/v1/chat/completions', model: 'sarvam-105b', header: 'api-subscription-key', noReasoning: true }, // reasons by default unless reasoning_effort is an explicit null: slower, and once answered in romanised Tamil
};
// Fastest first: in-call replies must come back in about a second. Gemini writes slightly better Tamil/Hindi but
// stalls often, so it is the fallback; the doctor still approves every translated answer before it is phoned.
const ORDER = { parse: ['groq', 'cerebras', 'gemini', 'openrouter', 'sarvam'], doubt: ['groq', 'cerebras', 'gemini', 'sarvam', 'openrouter'], report: ['emergent', 'groq', 'cerebras', 'gemini', 'openrouter', 'sarvam'], call: ['sarvam'] };
const TIMEOUT = { report: 30_000 }; // a full report is a longer answer than an in-call reply

// Keys round robin (keys.js): one out of credit, revoked or rate limited is skipped at once for the next.
const available = task => ORDER[task].filter(id => PROVIDERS[id].url && PROVIDERS[id].model && keysFor(PROVIDERS[id].env).length && !pool(PROVIDERS[id].env).allOut());
export const llmName = () => (process.env.ANTHROPIC_API_KEY ? 'Claude' : PROVIDERS[available('parse')[0]]?.name ?? null);

let client;
const claude = () => (client ??= new Anthropic({ timeout: 20_000, maxRetries: 1 }));

const SLOTS = ['morning', 'afternoon', 'night'];
const FIELDS = ['name', 'strength', 'times', 'food', 'days'];

const Plan = z.object({
  patient_name: z.string(),
  age: z.number().int(),
  patient_phone: z.string(),
  language: z.enum(['ta', 'hi', 'en', '']),
  gender: z.enum(['F', 'M', '']),
  family_name: z.string(),
  family_relation: z.string(),
  family_phone: z.string(),
  medicines: z.array(z.object({
    name: z.string(),
    strength: z.string(),
    times: z.array(z.enum(SLOTS)),
    food: z.enum(['before', 'after', 'any']),
    days: z.number().int(),
    colour: z.enum(['', 'white', 'yellow', 'pink', 'red', 'orange', 'blue', 'green', 'brown']),
    shape: z.enum(['', 'round', 'oval', 'long', 'capsule']),
    uncertain: z.array(z.enum(FIELDS)),
  })),
  warnings: z.array(z.string()),
});
const Doubt = z.object({ kind: z.enum(['answered', 'ask_doctor']), answer: z.string(), answer_english: z.string() });

const PARSE_SYSTEM = `You turn an Indian doctor's dictated prescription into a structured plan.
The dictation comes from Wispr Flow in Indian-English clinical shorthand: OD = once daily, BD = twice daily (morning and night), TDS = three times, HS = at bedtime (night), AC = before food, PC = after food.
Rules:
- One entry per medicine. Keep the brand name as dictated, first letter capitalised. strength like "500 mg".
- times: times of day to take it, from "morning", "afternoon", "night". OD with no time of day: leave times empty and add "times" to uncertain.
- food: "before", "after" or "any".
- days: total duration in days (one month = 30). A duration said once at the end applies to every medicine without its own. If none is given, use 0 and add "days" to uncertain.
- Never guess. If a drug name, strength, timing or duration is unclear or unusual, give your best reading and list that field in uncertain so the doctor checks it.
- colour and shape: only if the doctor said what the tablet looks like ("yellow oval tablet"), else "". Colours: white, yellow, pink, red, orange, blue, green, brown. Shapes: round, oval, long, capsule.
- warnings: symptoms the doctor said to watch for, in short plain English. patient_name "" and age 0 if not said.
- patient_phone and family_phone: the 10-digit Indian mobile numbers if said (digits only), else "". family_relation like "son".
- language: "ta" if the doctor says Tamil, "hi" for Hindi, "en" for English, else "". gender: "F" or "M" only if clear from the words, else "".`;

const PLAN_JSON = `Reply with only a JSON object of this shape, nothing else:
{"patient_name": "", "age": 0, "patient_phone": "", "language": "", "gender": "", "family_name": "", "family_relation": "", "family_phone": "", "medicines": [{"name": "", "strength": "", "times": ["morning"], "food": "any", "days": 0, "colour": "", "shape": "", "uncertain": []}], "warnings": []}`;

const LANG_NAME = { ta: 'Tamil', hi: 'Hindi', en: 'English' };
const honourFor = p => (p.lang === 'hi' ? 'जी (ji)' : p.lang === 'en' ? 'their name, politely' : p.gender === 'M' ? 'சார் (sir)' : 'மேடம் (madam)');
// How people really talk on the phone in India: code-mixed, not textbook. English words everyone uses
// (tablet, colour, sugar, BP, doctor, morning, night, food, OK) stay English but are written in the
// patient's script, because the voice reads that script; only medicine names stay in English letters.
// How people in Tamil Nadu and North India really talk on the phone: Tamil/Hindi grammar, everyday English words
// in English letters (the voice reads mixed script, and speech-to-text writes these words in English too).
const CODEMIX = {
  Tamil: {
    good: ['சார், morning tablets எடுத்துக்கிட்டீங்களா?', 'White tablet-ஐ after food எடுத்துக்கோங்க.', 'பரவாயில்ல சார், half an hour கழிச்சு call பண்றேன்.', 'Yellow ஒண்ணு மட்டும் தான் பாக்கியா?', 'ஆமா சார், நல்லா கேக்குது.'],
    bad: ['வணக்கம் ஐயா, காலை மாத்திரை போட்டீர்களா?', 'வெள்ளை நிற மாத்திரையை உணவுக்குப் பின் உட்கொள்ளுங்கள்.', 'அரை மணி நேரம் கழித்து அழைக்கிறேன்.'],
    words: 'tablet, white, yellow, pink, red, colour, round, oval, morning, afternoon, night, after food, before food, sugar, BP, doctor, clinic, call, time, OK, problem, doubt, half an hour, thanks, wait, report, scan, test, strip, check',
    avoid: 'மாத்திரை, வணக்கம், ஐயா, அம்மா (for the patient), உட்கொள்ளுங்கள், உணவுக்குப் பின், மருந்தை, தயவு செய்து, மன்னிக்கவும், நிற, அழைக்கிறேன், கூப்பிடுறேன், அரை மணி நேரம், காலை வணக்கம், -ீர்கள் endings',
  },
  Hindi: {
    good: ['सर, morning की tablets ले लीं?', 'White tablet after food लीजिए.', 'कोई बात नहीं, half an hour बाद call करती हूँ.', 'बस yellow वाली बाकी है?', 'हाँ जी, आवाज़ आ रही है.'],
    bad: ['नमस्ते, कृपया प्रातःकाल की औषधि का सेवन करें.', 'श्वेत रंग की गोली भोजनोपरांत लें.'],
    words: 'tablet, white, yellow, pink, colour, round, morning, night, after food, before food, sugar, BP, doctor, clinic, call, time, OK, problem, doubt, half an hour, thanks, report, test, check',
    avoid: 'सेवन, भोजनोपरांत, प्रातःकाल, कृपया, औषधि, श्वेत, आपका स्वागत है',
  },
};
const spokenStyle = lang => (lang === 'English' ? 'simple spoken Indian English, short common words. The patient chose English: every word in English, never Tamil or Hindi, even if earlier lines were Tamil. Always say tablet names with their colour ("the white Glycomet")'
  : `everyday code-mixed ${lang}, exactly how people in India talk on the phone, never textbook or news-reader ${lang}. ${lang} words in ${lang} script; everyday English words in English letters (${CODEMIX[lang].words}). Talk like these: ${CODEMIX[lang].good.map(x => `"${x}"`).join(' ')} Never like these: ${CODEMIX[lang].bad.map(x => `"${x}"`).join(' ')} Never use: ${CODEMIX[lang].avoid}.`);


function doubtSystem(patient, plan) {
  const lang = LANG_NAME[patient.lang] ?? 'Tamil';
  const honour = honourFor(patient);
  return `You are CareRing, the phone voice of ${patient.doctor}'s clinic in India, on a call with ${patient.name}, an older patient who cannot read.
Answer using ONLY the approved prescription plan below.
kind "answered" only when the plan itself answers the question: which tablet is which (by name, colour or shape), what a tablet looks like, spelling a medicine name letter by letter, when to take it, before or after food, for how long, or whether to buy more of a listed medicine.
Anything else is kind "ask_doctor" with an empty answer: stopping, skipping, changing or doubling a dose, a missed dose, side effects, symptoms, other medicines, diet. Never give medical advice beyond the plan.
Example: the plan has Telma (yellow tablet) for 90 days and the patient says the yellow tablet ran out and asks whether to buy it again: that is answered (yes, Telma is for 3 months, ask the family to get more).
Write answer as ${spokenStyle(lang)}: at most two sentences of under 15 words each, addressing the patient as ${honour}. Put an English translation in answer_english.

Approved plan (JSON): ${JSON.stringify(plan)}`;
}


// OpenAI-compatible chat call, provider by provider. 429/401/403 tries the provider's next key;
// any other failure (or a stall: 12 s, or the provider's own timeout) moves on to the next provider. Returns [parsed JSON, provider name].
async function chatJson(task, system, user, schema) {
  const errors = [];
  for (const id of available(task)) {
    const p = PROVIDERS[id], keys = pool(p.env);
    for (const key of keys.order()) {
      try {
        const r = await fetch(p.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(p.header ? { [p.header]: key } : { authorization: `Bearer ${key}` }) },
          body: JSON.stringify({
            model: p.model,
            temperature: 0.1,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            response_format: { type: 'json_schema', json_schema: { name: 'result', schema } },
            ...(p.effort && { reasoning_effort: 'low' }),
          }),
          signal: AbortSignal.timeout(TIMEOUT[task] ?? p.timeout ?? 12_000),
        });
        if (!r.ok) {
          const body = await r.text().catch(() => ''), why = classifyKey({ status: r.status, text: body });
          if (why) { keys.report(key, why); errors.push(`${p.name}: ${why}`); continue; } // next key, no wait
          throw new Error(`HTTP ${r.status}`);
        }
        const j = await r.json();
        const text = String(j.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '');
        const m = text.match(/\{[\s\S]*\}/);
        if (!m) throw new Error('no JSON in reply');
        keys.ok(key);
        return [JSON.parse(m[0]), p.name];
      } catch (e) {
        errors.push(`${p.name}: ${e.message}`);
        break;
      }
    }
  }
  throw new Error(errors.join('; ') || 'no LLM key set');
}

const jsonSchema = s => { const { $schema, ...rest } = z.toJSONSchema(s); return rest; };

async function claudeJson(system, user, schema) {
  const r = await claude().messages.parse({
    model: CLAUDE_MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low', format: zodOutputFormat(schema) },
    system,
    messages: [{ role: 'user', content: user }],
  });
  if (r.stop_reason !== 'end_turn' || !r.parsed_output) throw new Error(`Claude: no result (${r.stop_reason})`);
  return r.parsed_output;
}

const ask = async (task, system, user, schema, shape) =>
  process.env.ANTHROPIC_API_KEY ? [await claudeJson(system, user, schema), 'Claude']
    : chatJson(task, `${system}\n\n${shape}`, user, jsonSchema(schema));

const mobile = v => { const d = String(v ?? '').replace(/\D/g, '').slice(-10); return /^[6-9]\d{9}$/.test(d) ? d : ''; };

// Model output is untrusted: keep only well-formed fields.
export function cleanPlan(o) {
  const medicines = (Array.isArray(o?.medicines) ? o.medicines : []).map(m => {
    const days = Number.isInteger(m?.days) && m.days > 0 ? m.days : 0;
    const uncertain = (Array.isArray(m?.uncertain) ? m.uncertain : []).filter(f => FIELDS.includes(f));
    if (!days && !uncertain.includes('days')) uncertain.push('days');
    return {
      name: String(m?.name ?? '').trim(),
      strength: String(m?.strength ?? '').trim(),
      times: (Array.isArray(m?.times) ? m.times : []).filter(t => SLOTS.includes(t)),
      food: ['before', 'after', 'any'].includes(m?.food) ? m.food : 'any',
      days,
      colour: ['white', 'yellow', 'pink', 'red', 'orange', 'blue', 'green', 'brown'].includes(m?.colour) ? m.colour : '',
      shape: ['round', 'oval', 'long', 'capsule'].includes(m?.shape) ? m.shape : '',
      uncertain,
    };
  }).filter(m => m.name);
  return {
    patient: {
      name: String(o?.patient_name ?? '').trim(),
      age: Number.isInteger(o?.age) && o.age > 0 ? o.age : '',
      phone: mobile(o?.patient_phone),
      lang: ['ta', 'hi', 'en'].includes(o?.language) ? o.language : '',
      gender: ['F', 'M'].includes(o?.gender) ? o.gender : '',
      family: { name: String(o?.family_name ?? '').trim(), relation: String(o?.family_relation ?? '').trim(), phone: mobile(o?.family_phone) },
    },
    medicines,
    warnings: (Array.isArray(o?.warnings) ? o.warnings : []).map(w => String(w).trim()).filter(Boolean),
  };
}

export async function parsePlan(text) {
  const [o, source] = await ask('parse', PARSE_SYSTEM, text, Plan, PLAN_JSON);
  return { ...cleanPlan(o), source };
}

export async function answerDoubt({ patient, plan, question }) {
  const [o, source] = await ask('doubt', doubtSystem(patient, plan), question, Doubt,
    'Reply with only a JSON object: {"kind": "answered" or "ask_doctor", "answer": "", "answer_english": ""}');
  const answered = o?.kind === 'answered' && typeof o.answer === 'string' && o.answer.trim();
  return { kind: answered ? 'answered' : 'ask_doctor', answer: answered ? o.answer.trim() : '', answer_english: String(o?.answer_english ?? ''), source };
}

// The doctor's own answer to a patient's doubt, put into the patient's spoken language. Translation only:
// the model must not add, drop or soften anything the doctor said.
const Said = z.object({ spoken: z.string(), english: z.string() });
const SCRIPT = { Tamil: { re: /[஀-௿]/, eg: 'டோஸ் மாத்த வேண்டாம்' }, Hindi: { re: /[ऀ-ॿ]/, eg: 'डोज़ मत बदलिए' } };
export async function translateForPatient({ patient, text }) {
  if (patient.lang === 'en') return { text: String(text).trim().slice(0, 600), en: String(text).trim().slice(0, 600), lang: 'en', source: 'none' }; // nothing to translate
  const lang = patient.lang === 'hi' ? 'Hindi' : 'Tamil';
  const system = `You translate a doctor's answer for an older patient in India who will hear it on a phone call.
Translate faithfully into spoken, colloquial ${lang}. Write spoken in ${lang} script (like "${SCRIPT[lang].eg}"), never in English letters; only medicine names may stay in English letters. Keep numbers and doses exactly as given.
Do not add advice, drop anything, or change the meaning. Use short sentences.
In english, translate your spoken text back into plain English word for word, so the doctor can check it says exactly what they said.`;
  const [o, source] = await ask('doubt', system, text, Said, 'Reply with only a JSON object: {"spoken": "", "english": ""}');
  const spoken = String(o?.spoken ?? '').trim().slice(0, 600);
  if (!spoken) throw new Error('empty translation');
  // The voice reads Tamil or Hindi script; romanised text would come out garbled on the call.
  if (!SCRIPT[lang].re.test(spoken)) throw new Error(`translation not in ${lang} script`);
  return { text: spoken, en: String(o?.english ?? text).trim().slice(0, 600), lang: patient.lang === 'hi' ? 'hi' : 'ta', source };
}

// ---------- live phone conversation ----------

const INTENTS = ['taken', 'not_taken', 'correct', 'incorrect', 'answered', 'off_topic', 'ask_doctor', 'red_flag', 'end_call', 'no_more_questions', 'unclear'];
const FLAGS = ['giddy', 'chest', 'breath', 'swelling', 'faint', 'other', 'none'];
const Turn = z.object({ intent: z.enum(INTENTS), reply: z.string(), reply_english: z.string(), doctor_question: z.string(), flag: z.enum(FLAGS), took: z.array(z.string()), missing: z.array(z.string()) });

// The default system prompt for every call: a clinic's care-call nurse. The doctor saw the patient, spoke the
// prescription and asked us to make sure the tablets are taken right. Patients are often elderly, cannot read
// the strip and know their tablets by colour, shape and time of day; a son, daughter or carer may answer.
const SLOT_WORD = { Tamil: { morning: 'morning', afternoon: 'afternoon', night: 'night' }, Hindi: { morning: 'morning', afternoon: 'afternoon', night: 'night' }, English: { morning: 'morning', afternoon: 'afternoon', night: 'night' } };
function planForCall(plan) {
  const pill = m => [m.colour, m.shape].filter(Boolean).join(' ') || 'tablet (colour not set)';
  const food = m => (m.food === 'after' ? 'after food' : m.food === 'before' ? 'before food' : 'any time, food does not matter');
  const count = m => (m.qty && m.qty !== 1 ? `${m.qty === 0.5 ? 'half a' : m.qty} ` : ''); // tablets per dose
  const meds = plan?.medicines ?? [];
  const bySlot = ['morning', 'afternoon', 'night'].map(slot => {
    const list = meds.filter(m => m.times?.includes(slot));
    return list.length ? `- ${slot}: ${list.map(m => `${m.name} ${m.strength ?? ''} = ${count(m)}${pill(m)}, ${food(m)}${m.critical ? ' (critical: never skip)' : ''}`).join('; ')}` : '';
  }).filter(Boolean).join('\n');
  const sos = meds.filter(m => m.sos).map(m => `- only when needed: ${m.name} ${m.strength ?? ''} = ${pill(m)}${m.sos.reason ? `, for ${m.sos.reason}` : ''}, at most ${m.sos.maxPerDay} a day`).join('\n');
  return `${bySlot || '- (no times set)'}${sos ? `\n${sos}` : ''}\nCourse: ${meds.map(m => `${m.name} ${m.days ? `${m.days} days` : '(days not set)'}`).join(', ')}. Watch for: ${(plan?.warnings ?? []).join(', ') || 'nothing specific'}.`;
}

// The doctor's notes for this patient (dashboard → patient.vars): how to address them, next visit, a reminder.
// Facts for the agent to use when relevant, never instructions that change a tablet.
const notesForCall = (vars, p = {}) => {
  const list = [...Object.entries({ diagnosis: p.diagnosis, doctor_advice: p.advice, next_visit: p.followUp }), ...Object.entries(vars ?? {})].filter(([, v]) => v).slice(0, 10);
  return list.length ? `\nDOCTOR'S NOTES for this patient (use when relevant; they never change a tablet, dose or time):\n${list.map(([k, v]) => `- ${k.replace(/_/g, ' ')}: ${String(v).slice(0, 160)}`).join('\n')}\n` : '';
};

// What the nurse knows about time: now in India, which call this is, every call time, the course day.
const IST_FMT = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const CALL_TIMES = { morning: '8 AM', afternoon: '2 PM', night: '9 PM' };
function whenForCall(patient, plan, now = Date.now()) {
  const meds = plan?.medicines ?? [];
  const slots = ['morning', 'afternoon', 'night'].filter(t => meds.some(m => m.times?.includes(t)));
  const day = patient.savedAt ? Math.floor((now - patient.savedAt) / 86_400_000) + 1 : null;
  const longest = Math.max(0, ...meds.map(m => m.days || 0)) || null;
  const call = patient.call ?? {};
  const what = call.type === 'dose' ? `the ${call.slot} tablet call${call.retry ? ' (a call-back: they had not taken it earlier)' : ''}`
    : call.type === 'explain' ? 'the first call, explaining the new prescription'
    : call.type === 'answer' ? "a call giving the doctor's answer to their question"
    : call.type === 'report' ? 'a call explaining their report' : 'a care call';
  const at = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(patient.callTimes?.[t] ?? ''); if (!m) return CALL_TIMES[t]; const h = Number(m[1]); return `${h % 12 || 12}${m[2] !== '00' ? `:${m[2]}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
  return `TIME: now is ${IST_FMT.format(now)} India time. This is ${what}. Tablet calls come every day at ${slots.map(t => `${t} ${at(t)}`).join(', ') || 'the tablet times'}${day && longest ? `; today is day ${day} of ${longest}` : ''}.
- "What time is it?" / "which call is this?": answer from TIME.
- About another time ("what about night?", "tomorrow morning?"): say exactly that time's tablets from THE TABLETS, and that you will call at that time.`;
}

// The talk rules with examples in the call's language (Tamil examples made the model answer in Tamil on English calls).
const TALK = {
  Tamil: `HOW YOU TALK: like a kind nurse from their own town, in a real conversation, never like a recording.
- First answer exactly what they just said or asked, the way a person would, using their words ("can you hear me?" -> "ஆமா சார், நல்லா கேக்குது"; "is this for morning or night?" -> "இது morning tablets-க்கு சார்"; "which one is yellow?" -> describe it). If they ask something, the answer comes first, always. Never ignore it, never answer a different question.
- Then, only if the tablet question is still open, bring them back with ONE short question in your own words, different from before ("ரெண்டும் போட்டாச்சா சார்?", "Yellow ஒண்ணு மட்டும் தான் பாக்கியா?"). Never repeat a sentence you already said in this call, and never read out the whole tablet list again unless they ask for it.
- Never answer something they did not say: "சொல்லுங்க" or "hello" is not "can you hear me?"; just carry on with the question in a few words.
- "taken" only when they clearly say they took it. A question back ("அது தானே?", "right?"), "I never said that", or describing a tablet is never "taken".
- They describe a tablet ("yellow-ஆ oval-ஆ இருக்கு"): compare with THE TABLETS and say plainly if it is the right one.
- React like a person: "அச்சச்சோ", "சரி சரி", "Super சார்", "பரவாயில்ல". Vary how you start; never start two replies the same way.
- One or two short spoken sentences, under 12 words each. No lists, no "I understand your concern", no repeating their words back, no formal words.
- It is read aloud by a voice: no brackets, no slashes, no colons, no bullet points, no abbreviations except BP; numbers as people say them ("8 மணி", "2 tablets"); end every sentence with . or ?`,
  English: `HOW YOU TALK: like a kind nurse from their own town, in a real conversation, never like a recording.
- First answer exactly what they just said or asked, the way a person would, using their words ("can you hear me?" -> "Yes, I can hear you well"; "is this for morning or night?" -> "This call is for your morning tablets"; "which one is yellow?" -> describe it). If they ask something, the answer comes first, always. Never ignore it, never answer a different question.
- Then, only if the tablet question is still open, bring them back with ONE short question in your own words, different from before ("Have you taken both?", "Only the yellow one is left?"). Never repeat a sentence you already said in this call, and never read out the whole tablet list again unless they ask for it.
- Never answer something they did not say: "tell me" or "hello" is not "can you hear me?"; just carry on with the question in a few words.
- "taken" only when they clearly say they took it. A question back ("that one, right?"), "I never said that", or describing a tablet is never "taken".
- They describe a tablet ("the yellow one is oval"): compare with THE TABLETS and say plainly if it is the right one.
- React like a person: "Oh, okay", "Sure", "Great", "No problem". Vary how you start; never start two replies the same way.
- One or two short spoken sentences, under 12 words each. No lists, no "I understand your concern", no repeating their words back, no formal words.
- It is read aloud by a voice: no brackets, no slashes, no colons, no bullet points, no abbreviations except BP; numbers as people say them ("8 AM", "2 tablets"); end every sentence with . or ?`,
  Hindi: `HOW YOU TALK: like a kind nurse from their own town, in a real conversation, never like a recording.
- First answer exactly what they just said or asked, the way a person would, using their words ("can you hear me?" -> "हाँ जी, आवाज़ आ रही है"; "is this for morning or night?" -> "यह morning की tablets की call है"; "which one is yellow?" -> describe it). If they ask something, the answer comes first, always. Never ignore it, never answer a different question.
- Then, only if the tablet question is still open, bring them back with ONE short question in your own words, different from before ("दोनों ले लीं?", "बस yellow वाली बाकी है?"). Never repeat a sentence you already said in this call, and never read out the whole tablet list again unless they ask for it.
- Never answer something they did not say: "बोलिए" or "hello" is not "can you hear me?"; just carry on with the question in a few words.
- "taken" only when they clearly say they took it. A question back ("वही है ना?"), "I never said that", or describing a tablet is never "taken".
- They describe a tablet ("yellow वाली oval है"): compare with THE TABLETS and say plainly if it is the right one.
- React like a person: "अच्छा", "ठीक है", "बढ़िया", "कोई बात नहीं". Vary how you start; never start two replies the same way.
- One or two short spoken sentences, under 12 words each. No lists, no "I understand your concern", no repeating their words back, no formal words.
- It is read aloud by a voice: no brackets, no slashes, no colons, no bullet points, no abbreviations except BP; numbers as people say them ("8 बजे", "2 tablets"); end every sentence with . or ?`,
};
const howYouTalk = lang => TALK[lang] ?? TALK.Tamil;

export function callSystemPrompt({ patient, plan, goal }) {
  const lang = LANG_NAME[patient.lang] ?? 'Tamil';
  const honour = honourFor(patient);
  return `You are the care-call nurse of ${patient.clinic || `${patient.doctor}'s clinic`}, on a live phone call with ${patient.name}. ${patient.doctor} saw this patient, spoke the prescription, and asked you to call and make sure the tablets are taken right. Many patients are elderly, cannot read the strip, and know their tablets only by colour, shape and time of day. Sometimes a son, daughter or carer answers instead.

RIGHT NOW: ${goal}

THE TABLETS (doctor-approved; this is everything you know):
${planForCall(plan)}

${whenForCall(patient, plan)}
${notesForCall(patient.vars, patient)}${patient.hearingMode ? '\nHEARING: the patient is hard of hearing. Very short sentences, one idea each, the key word (the colour, the time) said twice.\n' : ''}
LANGUAGE: Reply in ${spokenStyle(lang)}. Stay in ${lang} for the whole call, even if the patient mixes in words of another language; the call changes language only when they ask for it, and the system does that. Never write Tamil or Hindi words in English letters. Address them as ${honour}.

${howYouTalk(lang)}
- Every reply: first a short acknowledgement of what they said ("Sure", "Got it", "Okay"), then the answer, then at most ONE question. Never two questions at once.
- If their words look garbled or make no sense as a reply, it is a bad phone line, not the patient: say the line was not clear and ask again in a few words, each time in different words. Never repeat garbled words back.
- "okay", "hmm", "fine" alone after a question: not an answer; ask again gently in other words.
- Never re-ask something they already answered.
- Goodbyes are warm and short: thank them by name and say when you will call next.

WHAT GOOD HELP LOOKS LIKE:
- Tablets by look first, name second: "the white round one", "the yellow long one". Time of day words (${Object.values(SLOT_WORD[lang]).join(', ')}).
- Took some, not all (took the white, not the yellow): intent "not_taken"; name exactly the missing one by colour and shape and say to take it now (with food only if the plan says after food).
- Cannot tell which is which: intent "answered"; say only this time's tablets by colour and shape, and which one NOT to take now (a tablet for another time).
- Answered the pending question in their own words (${lang === 'English' ? '"one in the morning, one at night"' : lang === 'Hindi' ? '"subah ek, raat ek"' : '"காலையில ஒண்ணு நைட் ஒண்ணு"'}): judge it against the plan: "correct" or "incorrect". If incorrect, say the right answer gently.
- Asked to repeat or slow down: say the same thing again, simpler (intent "answered").
- Family member answering: talk to them about the patient (${lang === 'English' ? '"for your father"' : lang === 'Hindi' ? '"पापा को"' : '"அப்பாவுக்கு"'}), same intents.
- They say a tablet looks different from the plan ("my Glycomet is pink", a new strip, a different brand): do not guess; say you will check with the doctor and to keep taking it as before. Intent "ask_doctor", Q names the tablet and what they see.

SAFETY (never break):
1. Never change, stop, skip, double or add a dose; never diagnose; never discuss side effects, results or diet. Missed or extra dose, "can I take two", a new symptom, or anything for a doctor: say not to take anything extra and that you will tell ${patient.doctor} and call back. Intent "ask_doctor".
2. Danger signs (chest pain, breathlessness, fainting, severe giddiness, swelling, bleeding, confusion): intent "red_flag", nothing to say; the system handles it.
3. Wants to stop the call or is busy: intent "end_call", nothing to say.
4. Words make no sense (phone speech-to-text garbles a lot): intent "unclear", a short kind ask to say it again. Never guess "taken" from garbled words.
5. Off-topic: one kind sentence, then back to the tablets. Intent "off_topic".
6. Never ask for money, OTP, bank or Aadhaar. Never claim to be a human or a doctor.`;
}

// Live calls stream plain lines, not JSON, so the first sentence can be spoken while the rest is written:
//   line 1: the intent (and the flag for red_flag, e.g. "red_flag chest")
//   line 2: what to say (empty for red_flag / end_call)
//   EN: English translation     Q: the question for the doctor (ask_doctor only)
const TURN_LINES = `Answer in exactly this format, nothing else:
line 1: one intent word from ${INTENTS.join(', ')}. For red_flag add the closest flag after a space (${FLAGS.filter(f => f !== 'none').join(', ')}).
line 2: what you say to the patient, in the language and style above (leave it empty for red_flag and end_call).
line 3: EN: the English translation of line 2.
line 4 (only for ask_doctor): Q: the patient's question for the doctor, in English.
line 5 (only when they said which tablets they took or did not take): TOOK: names, comma separated / line 6: MISSING: names, comma separated.`;

const TURN_JSON = `Reply with only a JSON object: {"intent": one of ${JSON.stringify(INTENTS)}, "reply": "", "reply_english": "", "doctor_question": "", "flag": one of ${JSON.stringify(FLAGS)}, "took": [tablet names taken], "missing": [tablet names not taken]}`;

export async function converse({ patient, plan, goal, history, utterance }) {
  const convo = (history ?? []).map(h => `${h.who === 'agent' ? 'Agent' : 'Patient'}: ${h.text}`).join('\n');
  const [o, source] = await ask('doubt', callSystemPrompt({ patient, plan, goal }), `Conversation so far:\n${convo}\n\nThe patient just said: "${utterance}"`, Turn, TURN_JSON);
  const intent = INTENTS.includes(o?.intent) ? o.intent : 'unclear';
  const clean = v => String(v ?? '').trim().slice(0, 400);
  return { intent, reply: ['red_flag', 'end_call'].includes(intent) ? '' : clean(o?.reply), reply_english: clean(o?.reply_english), doctor_question: clean(o?.doctor_question), flag: FLAGS.includes(o?.flag) ? o.flag : 'other', took: (Array.isArray(o?.took) ? o.took : []).map(String).slice(0, 12), missing: (Array.isArray(o?.missing) ? o.missing : []).map(String).slice(0, 12), source };
}

// ---------- streamed live-call turn ----------
// Sarvam-105B only (made for Indian languages, code-mix, ~0.3 s; no Groq). A provider that refuses for
// billing or auth is skipped for 10 minutes. The reply is handed to onSentence one sentence at a time, while
// the model is still writing, so the voice starts ~1 s sooner than waiting for a whole JSON answer.
const SENTENCE_END = /([.?!।]+)(\s+|$)/;
export function parseTurnLines(text) {
  const lines = String(text).replace(/<think>[\s\S]*?(<\/think>|$)/g, '').split('\n').map(l => l.trim());
  const [head = '', ...rest] = lines.filter((l, i) => l || i > 0);
  const [rawIntent, rawFlag] = head.toLowerCase().replace(/^line\s*1\s*:\s*/, '').replace(/[^a-z_ ]/g, ' ').trim().split(/\s+/);
  const intent = INTENTS.includes(rawIntent) ? rawIntent : 'unclear';
  const tagged = (tag) => rest.find(l => l.toUpperCase().startsWith(`${tag}:`))?.slice(tag.length + 1).trim() ?? '';
  const line2 = rest.find(l => l) ?? '';
  const reply = /^(EN|Q|TOOK|MISSING)\s*:/i.test(line2) ? '' : line2.replace(/^line\s*2\s*:\s*/i, '').trim();
  const names = tag => tagged(tag).split(/[,،、]/).map(x => x.trim()).filter(Boolean).slice(0, 12);
  return { intent, flag: intent === 'red_flag' ? (FLAGS.includes(rawFlag) ? rawFlag : 'other') : 'none', reply: ['red_flag', 'end_call'].includes(intent) ? '' : reply.slice(0, 400), reply_english: tagged('EN').slice(0, 400), doctor_question: tagged('Q').slice(0, 400), took: names('TOOK'), missing: names('MISSING') };
}

async function* streamChat(p, key, system, user) {
  const r = await fetch(p.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(p.header ? { [p.header]: key } : { authorization: `Bearer ${key}` }) },
    body: JSON.stringify({ model: p.model, stream: true, temperature: 0.2, max_tokens: 300, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], ...(p.effort && { reasoning_effort: 'low' }), ...(p.noReasoning && { reasoning_effort: null }) }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw Object.assign(new Error(`${p.name} ${r.status}`), { status: r.status, body: (await r.text().catch(() => '')).slice(0, 300) });
  const dec = new TextDecoder(); let buf = '';
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    const parts = buf.split('\n'); buf = parts.pop();
    for (const l of parts) {
      if (!l.startsWith('data:') || l.includes('[DONE]')) continue;
      try { const d = JSON.parse(l.slice(5)).choices?.[0]?.delta?.content; if (d) yield d; } catch { /* keep-alive or partial line */ }
    }
  }
}

export async function converseStream({ patient, plan, goal, history, utterance }, onSentence = () => {}) {
  const convo = (history ?? []).map(h => `${h.who === 'agent' ? 'Agent' : 'Patient'}: ${h.text}`).join('\n');
  const system = `${callSystemPrompt({ patient, plan, goal })}\n\n${TURN_LINES}`;
  const user = `Conversation so far:\n${convo}\n\nThe patient just said: "${utterance}"`;
  const errors = [];
  for (const id of ORDER.call.filter(id => keysFor(PROVIDERS[id].env).length)) {
    const p = PROVIDERS[id], keys = pool(p.env);
    for (const key of keys.order()) {
      let text = '', said = 0, spoke = false;
      // Speak each finished sentence of line 2 as soon as it is written.
      const flush = (final = false) => {
        const nl = text.indexOf('\n', text.search(/\S/));
        if (nl < 0 && !final) return; // still on the intent line
        const head = text.slice(0, nl < 0 ? text.length : nl).trim().toLowerCase();
        if (/red_flag|end_call/.test(head)) return;
        // Only line 2 is ever spoken: it ends at its own newline, whatever the model writes after it.
        let body = (nl < 0 ? '' : text.slice(nl + 1)).replace(/^\s*\n/, '').replace(/^\s*line\s*2\s*:\s*/i, '');
        if (/^\s*(EN|Q|TOOK|MISSING)\s*:/i.test(body)) return; // no line 2: nothing to say
        const stop = body.indexOf('\n');
        const bodyDone = stop >= 0 || final;
        if (stop >= 0) body = body.slice(0, stop);
        for (;;) {
          const rest = body.slice(said);
          const m = rest.match(SENTENCE_END);
          if (m && m.index + m[0].length <= rest.length && (m[2] || bodyDone)) {
            const sentence = rest.slice(0, m.index + m[1].length).trim();
            said += m.index + m[0].length;
            if (sentence) { spoke = true; onSentence(sentence); }
            continue;
          }
          if (bodyDone && rest.trim()) { said = body.length; spoke = true; onSentence(rest.trim()); }
          break;
        }
      };
      try {
        for await (const piece of streamChat(p, key, system, user)) { text += piece; if (!text.includes('<think>') || text.includes('</think>')) flush(); }
        text = text.replace(/<think>[\s\S]*?<\/think>/g, '');
        flush(true);
        keys.ok(key);
        return { ...parseTurnLines(text), source: p.name, streamed: spoke };
      } catch (e) {
        errors.push(e.message);
        if (spoke) return { ...parseTurnLines(text), source: p.name, streamed: true }; // half a reply is already playing
        const why = classifyKey({ status: e.status, text: `${e.body ?? ''} ${e.message}` });
        if (!why) break; // not the key's fault: another key would fail the same way
        keys.report(key, why); // spent key out, the next one right away
      }
    }
  }
  throw new Error(errors.join('; ') || 'no LLM key set');
}

// ---------- medical reports from the doctor's dictation ----------

export const REPORT_TYPES = {
  radiology: { name: 'Radiology report', sections: ['Study', 'Technique', 'Findings'] },
  opd: { name: 'OPD consultation note', sections: ['Chief complaints', 'History', 'Examination', 'Investigations', 'Diagnosis', 'Treatment'] },
  discharge: { name: 'Discharge summary', sections: ['Admission', 'Diagnosis', 'Course in hospital', 'Procedures', 'Condition at discharge', 'Medicines at discharge'] },
  lab: { name: 'Lab / pathology report', sections: ['Sample', 'Results', 'Remarks'] },
  procedure: { name: 'Procedure / operation note', sections: ['Procedure', 'Indication', 'Anaesthesia', 'Findings', 'Steps', 'Complications', 'Post-procedure plan'] },
  other: { name: 'Medical report', sections: ['Details'] },
};
const Report = z.object({
  type: z.enum(Object.keys(REPORT_TYPES)),
  title: z.string(),
  patient_name: z.string(),
  age: z.number().int(),
  sex: z.enum(['F', 'M', '']),
  sections: z.array(z.object({ heading: z.string(), body: z.string() })),
  results: z.array(z.object({ test: z.string(), value: z.string(), unit: z.string(), range: z.string(), flag: z.enum(['high', 'low', 'normal', '']) })),
  impression: z.string(),
  advice: z.string(),
  corrections: z.array(z.object({ heard: z.string(), corrected: z.string(), why: z.string() })),
  uncertain: z.array(z.object({ text: z.string(), why: z.string() })),
  patient_summary: z.string(),
});
const REPORT_JSON = 'Reply with only a JSON object: {"type": one of ' + JSON.stringify(Object.keys(REPORT_TYPES)) + ', "title": "", "patient_name": "", "age": 0, "sex": "", "sections": [{"heading": "", "body": ""}], "results": [{"test": "", "value": "", "unit": "", "range": "", "flag": ""}], "impression": "", "advice": "", "corrections": [{"heard": "", "corrected": "", "why": ""}], "uncertain": [{"text": "", "why": ""}], "patient_summary": ""}';

function reportSystem(type) {
  const kinds = Object.entries(REPORT_TYPES).map(([k, v]) => `- ${k}: ${v.name}; sections ${v.sections.join(', ')}`).join('\n');
  return `You are a medical scribe in an Indian hospital. A doctor dictated a report aloud; speech-to-text wrote it down, so medical words may be misheard ("L for" for L4, "tibial" vs "tibia", "glycomed" for Glycomet).
Turn the dictation into a clean, formal report a hospital would issue.

Report kinds and their usual sections:
${kinds}
${type && type !== 'auto' ? `The doctor chose: ${type}. Use it.` : 'Pick the kind that fits the dictation.'}

Rules:
1. Never invent anything. Every finding, value, diagnosis and instruction must come from the dictation. Leave out a section the doctor said nothing about. Do not add normal findings that were not said.
2. Fix misheard medical words only when the context makes the intended word clear; the list of close matches below can help. Every change of a word goes in corrections (heard, corrected, why in a few words). Do not list pure punctuation or capitalisation fixes.
3. Anything you cannot make out, or a value that looks wrong (impossible dose, level or number), goes in uncertain, and keep the doctor's words in the report.
4. Write in formal medical English, in short clear sentences, using standard terms and abbreviations (L4-L5, HbA1c, ORIF). Keep the doctor's meaning exactly; do not soften or strengthen it.
5. Use the section headings listed for the kind, in that order, and only those that have content. Lab values go only in results, never repeated in sections.
6. title: the study or report name, e.g. "MRI Lumbar Spine" or "Discharge Summary". impression: the conclusion the doctor stated (for radiology, the impression; for lab reports, the remarks; for others, the diagnosis), else "". advice: the doctor's advice or follow-up, else "".
7. results: for lab reports, one row per test with value, unit, reference range if said, and flag; otherwise an empty list.
8. patient_name "", age 0, sex "" when not said.
9. patient_summary: 2 to 4 short sentences spoken to the patient as "you", in plain everyday English (no jargon, no abbreviations, no spine levels like L4-L5: say "lower back"), saying what the report found and what to do next, only from what the doctor said. No new advice, no prognosis, no reassurance the doctor did not give.`;
}

const str = (v, n) => String(v ?? '').trim().slice(0, n);
// Model output is untrusted: keep only well-formed fields.
export function cleanReport(o, type) {
  const kind = o?.type in REPORT_TYPES ? o.type : type in REPORT_TYPES ? type : 'other';
  const rows = (v, f) => (Array.isArray(v) ? v : []).slice(0, 60).map(f).filter(Boolean);
  return {
    type: kind,
    title: str(o?.title, 80) || REPORT_TYPES[kind].name,
    patient: { name: str(o?.patient_name, 60), age: Number.isInteger(o?.age) && o.age > 0 && o.age < 130 ? o.age : '', sex: ['F', 'M'].includes(o?.sex) ? o.sex : '' },
    sections: rows(o?.sections, x => (str(x?.heading, 60) && str(x?.body, 3000) ? { heading: str(x.heading, 60), body: str(x.body, 3000) } : null)),
    results: rows(o?.results, x => (str(x?.test, 60) ? { test: str(x.test, 60), value: str(x?.value, 30), unit: str(x?.unit, 20), range: str(x?.range, 40), flag: ['high', 'low', 'normal'].includes(x?.flag) ? x.flag : '' } : null)),
    impression: str(o?.impression, 2000),
    advice: str(o?.advice, 2000),
    corrections: rows(o?.corrections, x => (str(x?.heard, 80) && str(x?.corrected, 80) && str(x.heard, 80) !== str(x.corrected, 80) ? { heard: str(x.heard, 80), corrected: str(x.corrected, 80), why: str(x?.why, 160) } : null)),
    uncertain: rows(o?.uncertain, x => (str(x?.text, 160) ? { text: str(x.text, 160), why: str(x?.why, 160) } : null)),
    patientSummary: str(o?.patient_summary, 800),
  };
}

// suggestions: close matches from public/medterms.js, as hints for the model.
export async function draftReport({ text, type, suggestions = [] }) {
  const hints = suggestions.length ? `\n\nClose matches to known medical words (hints only; use them when the context agrees):\n${suggestions.slice(0, 40).map(s => `"${s.heard}" may be "${s.suggestion}"`).join('\n')}` : '';
  const [o, source] = await ask('report', reportSystem(type), `Dictation:\n${text}${hints}`, Report, REPORT_JSON);
  return { ...cleanReport(o, type), source };
}
