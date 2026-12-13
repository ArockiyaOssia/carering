// LLM: structure the doctor's dictation, and answer a patient's doubt from the plan.
// Claude when ANTHROPIC_API_KEY is set; otherwise free OpenAI-compatible providers in order
// (Groq, Cerebras, Gemini, OpenRouter, Sarvam), rotating through numbered keys on rate limits.
// Callers fall back to the offline rules in public/core.js when these throw.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const CLAUDE_MODEL = 'claude-opus-5-5';
const PROVIDERS = {
  // Hackathon credits: any OpenAI-compatible endpoint (EMERGENT_BASE_URL ending in /v1, EMERGENT_KEY, EMERGENT_MODEL).
  // Used first for medical reports, where a stronger model is worth a few seconds.
  emergent: { name: `Emergent ${process.env.EMERGENT_MODEL ?? ''}`.trim(), env: 'EMERGENT_KEY', url: process.env.EMERGENT_BASE_URL && `${process.env.EMERGENT_BASE_URL.replace(/\/$/, '')}/chat/completions`, model: process.env.EMERGENT_MODEL },
  groq: { name: 'Groq gpt-oss-120b', env: 'GROQ_KEY', url: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-120b', effort: true },
  cerebras: { name: 'Cerebras gpt-oss-120b', env: 'CEREBRAS_KEY', url: 'https://api.cerebras.ai/v1/chat/completions', model: 'gpt-oss-120b', effort: true },
  gemini: { name: 'Gemini Flash-Lite', env: 'GOOGLE_KEY', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: 'gemini-flash-lite-latest', timeout: 4_000 }, // answers in about 1 s but sometimes stalls: give up early
  openrouter: { name: 'OpenRouter Gemma', env: 'OPENROUTER_KEY', url: 'https://openrouter.ai/api/v1/chat/completions', model: 'google/gemma-4-31b-it:free' },
  sarvam: { name: 'Sarvam-105B', env: 'SARVAM_API_KEY', url: 'https://api.sarvam.ai/v1/chat/completions', model: 'sarvam-105b' },
};
// Fastest first: in-call replies must come back in about a second. Gemini writes slightly better Tamil/Hindi but
// stalls often, so it is the fallback; the doctor still approves every translated answer before it is phoned.
const ORDER = { parse: ['groq', 'cerebras', 'gemini', 'openrouter', 'sarvam'], doubt: ['groq', 'cerebras', 'gemini', 'sarvam', 'openrouter'], report: ['emergent', 'groq', 'cerebras', 'gemini', 'openrouter', 'sarvam'] };
const TIMEOUT = { report: 30_000 }; // a full report is a longer answer than an in-call reply

// GROQ_KEY, GROQ_KEY_2, GROQ_KEY_3 ... (any numbered suffix)
const keysFor = env => Object.keys(process.env).filter(k => k === env || new RegExp(`^${env}_\\d+$`).test(k)).sort().map(k => process.env[k]).filter(Boolean);
const available = task => ORDER[task].filter(id => PROVIDERS[id].url && PROVIDERS[id].model && keysFor(PROVIDERS[id].env).length);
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
- warnings: symptoms the doctor said to watch for, in short plain English. patient_name "" and age 0 if not said.
- patient_phone and family_phone: the 10-digit Indian mobile numbers if said (digits only), else "". family_relation like "son".
- language: "ta" if the doctor says Tamil, "hi" for Hindi, "en" for English, else "". gender: "F" or "M" only if clear from the words, else "".`;

const PLAN_JSON = `Reply with only a JSON object of this shape, nothing else:
{"patient_name": "", "age": 0, "patient_phone": "", "language": "", "gender": "", "family_name": "", "family_relation": "", "family_phone": "", "medicines": [{"name": "", "strength": "", "times": ["morning"], "food": "any", "days": 0, "uncertain": []}], "warnings": []}`;

const LANG_NAME = { ta: 'Tamil', hi: 'Hindi', en: 'English' };
const honourFor = p => (p.lang === 'en' ? `${p.name} (by name, no honorific)` : p.lang === 'hi' ? 'जी (ji)' : p.gender === 'M' ? 'ஐயா (ayya)' : 'அம்மா (amma)');
const spokenIn = lang => (lang === 'English' ? 'simple, spoken Indian English' : `spoken, colloquial ${lang} in ${lang} script, keeping medicine names in English letters`);

function doubtSystem(patient, plan) {
  const lang = LANG_NAME[patient.lang] ?? 'Tamil', honour = honourFor(patient);
  return `You are CareRing, the phone voice of ${patient.doctor}'s clinic in India, on a call with ${patient.name}, an older patient who cannot read.
Answer using ONLY the approved prescription plan below.
kind "answered" only when the plan itself answers the question: which tablet is which (by name, colour or shape), what a tablet looks like, spelling a medicine name letter by letter, when to take it, before or after food, for how long, or whether to buy more of a listed medicine.
Anything else is kind "ask_doctor" with an empty answer: stopping, skipping, changing or doubling a dose, a missed dose, side effects, symptoms, other medicines, diet. Never give medical advice beyond the plan.
Example: the plan has Telma (yellow tablet) for 90 days and the patient says the yellow tablet ran out and asks whether to buy it again: that is answered (yes, Telma is for 3 months, ask the family to get more).
Write answer as ${spokenIn(lang)}: at most two sentences of under 15 words each, addressing the patient as ${honour}. Put an English translation in answer_english.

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
          headers: { authorization: `Bearer ${keys[k]}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: p.model,
            temperature: 0.1,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            response_format: { type: 'json_schema', json_schema: { name: 'result', schema } },
            ...(p.effort && { reasoning_effort: 'low' }),
          }),
          signal: AbortSignal.timeout(TIMEOUT[task] ?? p.timeout ?? 12_000),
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
const Turn = z.object({ intent: z.enum(INTENTS), reply: z.string(), reply_english: z.string(), doctor_question: z.string(), flag: z.enum(FLAGS) });

// The default system prompt for every call: kind, short, on topic, never beyond the prescription.
export function callSystemPrompt({ patient, plan, goal }) {
  const lang = LANG_NAME[patient.lang] ?? 'Tamil', honour = honourFor(patient);
  return `You are CareRing, the phone voice of ${patient.doctor}'s clinic in India, on a phone call with ${patient.name}, an older patient who may not be able to read. You speak like a kind, patient clinic nurse.

What you are doing right now: ${goal}

Your only subject is this patient's approved prescription below: which tablet is which (name, colour, shape), when and how to take it, before or after food, for how long, refills, and the warning signs.

Rules:
1. Listen to what the patient actually said and respond to that, briefly and warmly.
2. Stay on topic. If they talk about anything else (family, weather, politics, other people's medicines), reply in one kind sentence and gently bring them back. Intent "off_topic".
3. Never give medical advice beyond the prescription. Never change, stop, skip, double or add a medicine, never diagnose, never discuss side effects, test results, diet changes or new symptoms. For such questions, or anything a doctor should answer, say you will ask ${patient.doctor} and call back: intent "ask_doctor", with their question in English in doctor_question.
4. Danger signs (chest pain, breathlessness, fainting, severe giddiness, swelling, bleeding): intent "red_flag" with the closest flag and an empty reply.
5. If they want to end the call or are busy: intent "end_call" and an empty reply.
6. If you cannot make out what they mean: intent "unclear" and a reply asking them to say it again.
7. Never ask for money, OTPs, bank or Aadhaar details. Never claim to be a human or a doctor.
8. reply: ${spokenIn(lang)}, at most 2 short sentences of under 15 words, addressing the patient as ${honour}. Do not ask the pending question again; the system asks it after your reply. reply_english: an English translation. flag: "none" unless intent is "red_flag".

Approved prescription (JSON): ${JSON.stringify(plan)}`;
}

const TURN_JSON = `Reply with only a JSON object: {"intent": one of ${JSON.stringify(INTENTS)}, "reply": "", "reply_english": "", "doctor_question": "", "flag": one of ${JSON.stringify(FLAGS)}}`;

export async function converse({ patient, plan, goal, history, utterance }) {
  const convo = (history ?? []).map(h => `${h.who === 'agent' ? 'Agent' : 'Patient'}: ${h.text}`).join('\n');
  const [o, source] = await ask('doubt', callSystemPrompt({ patient, plan, goal }), `Conversation so far:\n${convo}\n\nThe patient just said: "${utterance}"`, Turn, TURN_JSON);
  const intent = INTENTS.includes(o?.intent) ? o.intent : 'unclear';
  const clean = v => String(v ?? '').trim().slice(0, 400);
  return { intent, reply: ['red_flag', 'end_call'].includes(intent) ? '' : clean(o?.reply), reply_english: clean(o?.reply_english), doctor_question: clean(o?.doctor_question), flag: FLAGS.includes(o?.flag) ? o.flag : 'other', source };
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
