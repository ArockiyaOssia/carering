// LLM: structure the doctor's dictation, and answer a patient's doubt from the plan.
// Uses Claude when ANTHROPIC_API_KEY is set, else Sarvam-105B when SARVAM_API_KEY is set.
// Callers fall back to the offline rules in public/core.js when these throw.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const CLAUDE_MODEL = 'claude-opus-5-5';
const SARVAM_MODEL = 'sarvam-105b';
export const llmName = () => (process.env.ANTHROPIC_API_KEY ? 'Claude' : process.env.SARVAM_API_KEY ? 'Sarvam-105B' : null);

let client;
const claude = () => (client ??= new Anthropic({ timeout: 20_000, maxRetries: 1 }));

const SLOTS = ['morning', 'afternoon', 'night'];
const FIELDS = ['name', 'strength', 'times', 'food', 'days'];

const Plan = z.object({
  patient_name: z.string(),
  age: z.number().int(),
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
- warnings: symptoms the doctor said to watch for, in short plain English. patient_name "" and age 0 if not said.`;

const PLAN_JSON = `Reply with only a JSON object of this shape, nothing else:
{"patient_name": "", "age": 0, "medicines": [{"name": "", "strength": "", "times": ["morning"], "food": "any", "days": 0, "uncertain": []}], "warnings": []}`;

function doubtSystem(patient, plan) {
  const lang = patient.lang === 'hi' ? 'Hindi' : 'Tamil';
  const honour = patient.lang === 'hi' ? 'जी (ji)' : patient.gender === 'M' ? 'ஐயா (ayya)' : 'அம்மா (amma)';
  return `You are CareRing, the phone voice of ${patient.doctor}'s clinic in India, on a call with ${patient.name}, an older patient who cannot read.
Answer using ONLY the approved prescription plan below.
kind "answered" only when the plan itself answers the question: which tablet is which (by name or colour), when to take it, before or after food, for how long, or whether to buy more of a listed medicine.
Anything else is kind "ask_doctor" with an empty answer: stopping, skipping, changing or doubling a dose, a missed dose, side effects, symptoms, other medicines, diet. Never give medical advice beyond the plan.
Write answer as spoken, colloquial ${lang} in ${lang} script, keeping medicine names in English letters: at most two sentences of under 15 words each, addressing the patient as ${honour}. Put an English translation in answer_english.

Approved plan (JSON): ${JSON.stringify(plan)}`;
}

async function sarvamJson(system, user) {
  const r = await fetch('https://api.sarvam.ai/v1/chat/completions', {
    method: 'POST',
    headers: { 'api-subscription-key': process.env.SARVAM_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model: SARVAM_MODEL, temperature: 0.1, max_tokens: 4000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`Sarvam chat ${r.status}`);
  const j = await r.json();
  const text = String(j.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Sarvam chat: no JSON in reply');
  return JSON.parse(m[0]);
}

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

const ask = (system, user, schema, sarvamSuffix) =>
  process.env.ANTHROPIC_API_KEY ? claudeJson(system, user, schema)
    : process.env.SARVAM_API_KEY ? sarvamJson(`${system}\n\n${sarvamSuffix}`, user)
      : Promise.reject(new Error('no LLM key set'));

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
    patient: { name: String(o?.patient_name ?? '').trim(), age: Number.isInteger(o?.age) && o.age > 0 ? o.age : '' },
    medicines,
    warnings: (Array.isArray(o?.warnings) ? o.warnings : []).map(w => String(w).trim()).filter(Boolean),
  };
}

export async function parsePlan(text) {
  return { ...cleanPlan(await ask(PARSE_SYSTEM, text, Plan, PLAN_JSON)), source: llmName() };
}

export async function answerDoubt({ patient, plan, question }) {
  const o = await ask(doubtSystem(patient, plan), question, Doubt,
    'Reply with only a JSON object: {"kind": "answered" or "ask_doctor", "answer": "", "answer_english": ""}');
  const answered = o?.kind === 'answered' && typeof o.answer === 'string' && o.answer.trim();
  return { kind: answered ? 'answered' : 'ask_doctor', answer: answered ? o.answer.trim() : '', answer_english: String(o?.answer_english ?? ''), source: llmName() };
}
