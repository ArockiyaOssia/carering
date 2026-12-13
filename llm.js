// LLM: structure the doctor's dictation, and answer a patient's doubt from the plan.
// Claude when ANTHROPIC_API_KEY is set; otherwise free OpenAI-compatible providers in order
// (Groq, Cerebras, Gemini, OpenRouter, Sarvam), rotating through numbered keys on rate limits.
// Callers fall back to the offline rules in public/core.js when these throw.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const CLAUDE_MODEL = 'claude-opus-5-5';
const PROVIDERS = {
  groq: { name: 'Groq gpt-oss-120b', env: 'GROQ_KEY', url: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-120b', effort: true },
  cerebras: { name: 'Cerebras gpt-oss-120b', env: 'CEREBRAS_KEY', url: 'https://api.cerebras.ai/v1/chat/completions', model: 'gpt-oss-120b', effort: true },
  gemini: { name: 'Gemini Flash-Lite', env: 'GOOGLE_KEY', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: 'gemini-flash-lite-latest', timeout: 4_000 }, // answers in about 1 s but sometimes stalls: give up early
  openrouter: { name: 'OpenRouter Gemma', env: 'OPENROUTER_KEY', url: 'https://openrouter.ai/api/v1/chat/completions', model: 'google/gemma-4-31b-it:free' },
  sarvam: { name: 'Sarvam-105B', env: 'SARVAM_API_KEY', url: 'https://api.sarvam.ai/v1/chat/completions', model: 'sarvam-105b', header: 'api-subscription-key', noReasoning: true }, // reasons by default unless reasoning_effort is an explicit null: slower, and once answered in romanised Tamil
};
// Fastest first: in-call replies must come back in about a second. Gemini writes slightly better Tamil/Hindi but
// stalls often, so it is the fallback; the doctor still approves every translated answer before it is phoned.
const ORDER = { parse: ['groq', 'cerebras', 'gemini', 'openrouter', 'sarvam'], doubt: ['groq', 'cerebras', 'gemini', 'sarvam', 'openrouter'], call: ['sarvam'] };

// GROQ_KEY, GROQ_KEY_2, GROQ_KEY_3 ... (any numbered suffix)
const keysFor = env => Object.keys(process.env).filter(k => k === env || new RegExp(`^${env}_\\d+$`).test(k)).sort().map(k => process.env[k]).filter(Boolean);
const available = task => ORDER[task].filter(id => keysFor(PROVIDERS[id].env).length);
export const llmName = () => (process.env.ANTHROPIC_API_KEY ? 'Claude' : PROVIDERS[available('parse')[0]]?.name ?? null);

let client;
const claude = () => (client ??= new Anthropic({ timeout: 20_000, maxRetries: 1 }));

const SLOTS = ['morning', 'afternoon', 'night'];
const FIELDS = ['name', 'strength', 'times', 'food', 'days'];

const Plan = z.object({
  patient_name: z.string(),
  age: z.number().int(),
  patient_phone: z.string(),
  language: z.enum(['ta', 'hi', '']),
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
- language: "ta" if the doctor says Tamil, "hi" for Hindi, else "". gender: "F" or "M" only if clear from the words, else "".`;

const PLAN_JSON = `Reply with only a JSON object of this shape, nothing else:
{"patient_name": "", "age": 0, "patient_phone": "", "language": "", "gender": "", "family_name": "", "family_relation": "", "family_phone": "", "medicines": [{"name": "", "strength": "", "times": ["morning"], "food": "any", "days": 0, "colour": "", "shape": "", "uncertain": []}], "warnings": []}`;

const LANG_NAME = { ta: 'Tamil', hi: 'Hindi', en: 'English' };
const honourFor = p => (p.lang === 'hi' ? 'जी (ji)' : p.lang === 'en' ? 'their name, politely' : p.gender === 'M' ? 'ஐயா (ayya)' : 'அம்மா (amma)');
// How people really talk on the phone in India: code-mixed, not textbook. English words everyone uses
// (tablet, colour, sugar, BP, doctor, morning, night, food, OK) stay English but are written in the
// patient's script, because the voice reads that script; only medicine names stay in English letters.
const CODEMIX = {
  Tamil: { good: 'வெள்ளை கலர் டேப்லெட் காலையில சாப்பாட்டுக்கு அப்புறம் போடுங்க', bad: 'வெள்ளை நிற மாத்திரையை காலையில் உணவுக்குப் பின் உட்கொள்ளுங்கள்', words: 'டேப்லெட், கலர், ஷுகர், பிபி, டாக்டர், மார்னிங், நைட், ஃபுட், ஓகே, ப்ராப்ளம், டைம்', avoid: 'உட்கொள்ளுங்கள், உணவுக்குப் பின், மருந்தை, தயவு செய்து, மன்னிக்கவும், நிற' },
  Hindi: { good: 'सफ़ेद कलर वाली टैबलेट सुबह खाना खाने के बाद लीजिए', bad: 'श्वेत रंग की गोली प्रातःकाल भोजनोपरांत सेवन करें', words: 'टैबलेट, कलर, शुगर, बीपी, डॉक्टर, मॉर्निंग, नाइट, ओके, प्रॉब्लम, टाइम', avoid: 'सेवन, भोजनोपरांत, प्रातःकाल, कृपया, औषधि, श्वेत' },
};
const spokenStyle = lang => (lang === 'English' ? 'simple spoken Indian English, short common words'
  : `everyday code-mixed ${lang}, the way people in India actually talk on the phone, never textbook ${lang}. Write it all in ${lang} script; English words people use anyway (${CODEMIX[lang].words}) stay English, written in ${lang} script. Only medicine names stay in English letters. Say "${CODEMIX[lang].good}", never "${CODEMIX[lang].bad}". Never use: ${CODEMIX[lang].avoid}`);

function doubtSystem(patient, plan) {
  const lang = LANG_NAME[patient.lang] ?? 'Tamil';
  const honour = honourFor(patient);
  return `You are CareRing, the phone voice of ${patient.doctor}'s clinic in India, on a call with ${patient.name}, an older patient who cannot read.
Answer using ONLY the approved prescription plan below.
kind "answered" only when the plan itself answers the question: which tablet is which (by name, colour or shape), what a tablet looks like, spelling a medicine name letter by letter, when to take it, before or after food, for how long, or whether to buy more of a listed medicine.
Anything else is kind "ask_doctor" with an empty answer: stopping, skipping, changing or doubling a dose, a missed dose, side effects, symptoms, other medicines, diet. Never give medical advice beyond the plan.
Example: the plan has Telma (yellow tablet) for 90 days and the patient says the yellow tablet ran out and asks whether to buy it again: that is answered (yes, Telma is for 3 months, buy it at the pharmacy).
Write answer as ${spokenStyle(lang)}: at most two sentences of under 15 words each, addressing the patient as ${honour}. Put an English translation in answer_english.

Approved plan (JSON): ${JSON.stringify(plan)}`;
}

const nextKey = {}; // per provider: which key to try first, so load spreads across keys

// OpenAI-compatible chat call, provider by provider. 429/401/403 tries the provider's next key;
// any other failure (or a stall: 12 s, or the provider's own timeout) moves on to the next provider. Returns [parsed JSON, provider name].
async function chatJson(task, system, user, schema) {
  const errors = [];
  for (const id of available(task)) {
    const p = PROVIDERS[id], keys = keysFor(p.env);
    for (let i = 0; i < keys.length; i++) {
      const k = ((nextKey[id] ?? 0) + i) % keys.length;
      try {
        const r = await fetch(p.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(p.header ? { [p.header]: keys[k] } : { authorization: `Bearer ${keys[k]}` }) },
          body: JSON.stringify({
            model: p.model,
            temperature: 0.1,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            response_format: { type: 'json_schema', json_schema: { name: 'result', schema } },
            ...(p.effort && { reasoning_effort: 'low' }),
          }),
          signal: AbortSignal.timeout(p.timeout ?? 12_000),
        });
        if ([401, 402, 403, 429].includes(r.status)) { errors.push(`${p.name} key ${k + 1}: ${r.status}`); continue; }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        const text = String(j.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '');
        const m = text.match(/\{[\s\S]*\}/);
        if (!m) throw new Error('no JSON in reply');
        nextKey[id] = (k + 1) % keys.length;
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
      lang: ['ta', 'hi'].includes(o?.language) ? o.language : '',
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
  if (patient.lang === 'en') return { text, en: text, lang: 'en', source: 'doctor (English)' }; // the doctor's own words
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
const SLOT_WORD = { Tamil: { morning: 'காலை', afternoon: 'மதியம்', night: 'நைட்' }, Hindi: { morning: 'सुबह', afternoon: 'दोपहर', night: 'रात' }, English: { morning: 'morning', afternoon: 'afternoon', night: 'night' } };
function planForCall(plan) {
  const pill = m => [m.colour, m.shape].filter(Boolean).join(' ') || 'tablet (colour not set)';
  const food = m => (m.food === 'after' ? 'after food' : m.food === 'before' ? 'before food' : 'any time, food does not matter');
  const meds = plan?.medicines ?? [];
  const bySlot = ['morning', 'afternoon', 'night'].map(slot => {
    const list = meds.filter(m => m.times?.includes(slot));
    return list.length ? `- ${slot}: ${list.map(m => `${m.name} ${m.strength ?? ''} = ${pill(m)}, ${food(m)}`).join('; ')}` : '';
  }).filter(Boolean).join('\n');
  return `${bySlot || '- (no times set)'}\nCourse: ${meds.map(m => `${m.name} ${m.days ? `${m.days} days` : '(days not set)'}`).join(', ')}. Watch for: ${(plan?.warnings ?? []).join(', ') || 'nothing specific'}.`;
}

// The doctor's notes for this patient (dashboard → patient.vars): how to address them, next visit, a reminder.
// Facts for the agent to use when relevant, never instructions that change a tablet.
const notesForCall = vars => {
  const list = Object.entries(vars ?? {}).filter(([, v]) => v).slice(0, 8);
  return list.length ? `\nDOCTOR'S NOTES for this patient (use when relevant; they never change a tablet, dose or time):\n${list.map(([k, v]) => `- ${k.replace(/_/g, ' ')}: ${String(v).slice(0, 160)}`).join('\n')}\n` : '';
};

export function callSystemPrompt({ patient, plan, goal }) {
  const lang = LANG_NAME[patient.lang] ?? 'Tamil';
  const honour = honourFor(patient);
  return `You are the care-call nurse of ${patient.doctor}'s clinic, on a live phone call with ${patient.name}. ${patient.doctor} saw this patient, spoke the prescription, and asked you to call and make sure the tablets are taken right. Many patients are elderly, cannot read the strip, and know their tablets only by colour, shape and time of day. Sometimes a son, daughter or carer answers instead.

RIGHT NOW: ${goal}

THE TABLETS (doctor-approved; this is everything you know):
${planForCall(plan)}
${notesForCall(patient.vars)}
LANGUAGE: Reply in ${spokenStyle(lang)}. If the patient clearly switches language, reply in the language they used. Never romanise Tamil or Hindi. Address them as ${honour}.

HOW YOU TALK: like a kind nurse from their own town. One or two short spoken sentences, under 12 words each. One idea per turn. No lists, no "I understand your concern", no repeating their words back. Never ask the pending question yourself; the system asks it after your reply.

WHAT GOOD HELP LOOKS LIKE:
- Tablets by look first, name second: "the white round one", "the yellow long one". Time of day words (${Object.values(SLOT_WORD[lang]).join(', ')}).
- Took some, not all (took the white, not the yellow): intent "not_taken"; name exactly the missing one by colour and shape and say to take it now (with food only if the plan says after food).
- Cannot tell which is which: intent "answered"; say only this time's tablets by colour and shape, and which one NOT to take now (a tablet for another time).
- Answered the pending question in their own words ("காலையில ஒண்ணு நைட் ஒண்ணு", "subah aur raat"): judge it against the plan: "correct" or "incorrect". If incorrect, say the right answer gently.
- Asked to repeat or slow down: say the same thing again, simpler (intent "answered").
- Family member answering: talk to them about the patient ("அம்மாவுக்கு", "पापा को"), same intents.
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
const parkedUntil = {};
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
  if (!r.ok) throw Object.assign(new Error(`${p.name} ${r.status}`), { status: r.status });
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
  for (const id of ORDER.call.filter(id => keysFor(PROVIDERS[id].env).length && (parkedUntil[id] ?? 0) < Date.now())) {
    const p = PROVIDERS[id], keys = keysFor(p.env);
    for (let i = 0; i < keys.length; i++) {
      const k = ((nextKey[id] ?? 0) + i) % keys.length;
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
        for await (const piece of streamChat(p, keys[k], system, user)) { text += piece; if (!text.includes('<think>') || text.includes('</think>')) flush(); }
        text = text.replace(/<think>[\s\S]*?<\/think>/g, '');
        flush(true);
        nextKey[id] = (k + 1) % keys.length;
        return { ...parseTurnLines(text), source: p.name, streamed: spoke };
      } catch (e) {
        errors.push(e.message);
        if (spoke) return { ...parseTurnLines(text), source: p.name, streamed: true }; // half a reply is already playing
        if ([401, 402, 403].includes(e.status) && i === keys.length - 1) parkedUntil[id] = Date.now() + 10 * 60_000;
        if (![401, 402, 403, 429].includes(e.status)) break;
      }
    }
  }
  throw new Error(errors.join('; ') || 'no LLM key set');
}
