// Claude calls: structure the doctor's dictation, and answer a patient's doubt from the plan.
// Every caller falls back to the offline rules in public/core.js when these throw.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const MODEL = 'claude-opus-5-5';
let client;
const claude = () => (client ??= new Anthropic({ timeout: 20_000, maxRetries: 1 }));

const Plan = z.object({
  patient_name: z.string(),
  age: z.number().int(),
  medicines: z.array(z.object({
    name: z.string(),
    strength: z.string(),
    times: z.array(z.enum(['morning', 'afternoon', 'night'])),
    food: z.enum(['before', 'after', 'any']),
    days: z.number().int(),
    uncertain: z.array(z.enum(['name', 'strength', 'times', 'food', 'days'])),
  })),
  warnings: z.array(z.string()),
});

const PARSE_SYSTEM = `You turn an Indian doctor's dictated prescription into a structured plan.
The dictation comes from Wispr Flow in Indian-English clinical shorthand: OD = once daily, BD = twice daily (morning and night), TDS = three times, HS = at bedtime (night), AC = before food, PC = after food.
Rules:
- One entry per medicine. Keep the brand name as dictated, with its first letter capitalised. strength like "500 mg".
- times: the times of day to take it. OD with no time of day: leave times empty and add "times" to uncertain.
- days: total duration in days (one month = 30). A duration said once at the end applies to every medicine without its own. If none is given, use 0 and add "days" to uncertain.
- Never guess. If a drug name, strength, timing or duration is unclear or unusual, give your best reading and list that field in uncertain so the doctor checks it.
- warnings: the symptoms the doctor said to watch for, in short plain English. patient_name and age: 0 and "" if not said.`;

export async function parseWithClaude(text) {
  const r = await claude().messages.parse({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low', format: zodOutputFormat(Plan) },
    system: PARSE_SYSTEM,
    messages: [{ role: 'user', content: text }],
  });
  if (r.stop_reason !== 'end_turn' || !r.parsed_output) throw new Error(`no plan (${r.stop_reason})`);
  const o = r.parsed_output;
  return { patient: { name: o.patient_name, age: o.age || '' }, medicines: o.medicines, warnings: o.warnings };
}

const Doubt = z.object({
  kind: z.enum(['answered', 'ask_doctor']),
  answer: z.string(),
  answer_english: z.string(),
});

const LANG = { ta: 'Tamil', hi: 'Hindi' };

export async function doubtWithClaude({ patient, plan, question }) {
  const lang = LANG[patient.lang] ?? 'Tamil';
  const honour = patient.lang === 'hi' ? 'जी (ji)' : patient.gender === 'M' ? 'ஐயா (ayya)' : 'அம்மா (amma)';
  const system = `You are CareRing, the phone voice of ${patient.doctor}'s clinic in India, on a call with ${patient.name}, an older patient who cannot read.
Answer using ONLY the approved prescription plan below.
kind "answered" only when the plan itself answers the question: which tablet is which (by name or colour), when to take it, before or after food, for how long, or whether to buy more of a listed medicine.
Anything else is kind "ask_doctor" with an empty answer: stopping, skipping, changing or doubling a dose, a missed dose, side effects, symptoms, other medicines, diet. Never give medical advice beyond the plan.
Write answer as spoken, colloquial ${lang} in ${lang} script, keeping medicine names in English letters: at most two sentences of under 15 words each, addressing the patient as ${honour}. Put an English translation in answer_english.

Approved plan (JSON): ${JSON.stringify(plan)}`;
  const r = await claude().messages.parse({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low', format: zodOutputFormat(Doubt) },
    system,
    messages: [{ role: 'user', content: question }],
  });
  if (r.stop_reason !== 'end_turn' || !r.parsed_output) throw new Error(`no answer (${r.stop_reason})`);
  return r.parsed_output;
}
