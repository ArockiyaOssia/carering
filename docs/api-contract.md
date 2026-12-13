# CareRing v2 API contract (frontend ↔ backend)

## Status on main (13 Dec 2026)

The backend kept the original API instead of adding `/api/v2`. The frontend now runs on it today: `public/v2/live.js` maps every route below onto `/api/state`, `/api/prescriptions`, `/api/tickets/answer`, `/api/patients/:id/calls` and `/api/settings`. Use `?api=live`. Sign-in is the clinic PIN (`CLINIC_PIN`); after sign-in the server sends you to `/`, so open `/v2/` again.

What live mode cannot do until the server stores it (the screens hide the control or say so):

| Missing on the server | Where the frontend needs it |
|---|---|
| Alert status and a handling note (`new / seen / handled`, `note`) | "Mark handled" on red flags |
| Medicine fields `sos {maxPerDay, reason}`, `critical`, `qty` | New prescription; calls and escalation |
| More than one guardian; guardian channel (WhatsApp / email) and time zone | New prescription, patient page, family view |
| `hearingMode`, `advice`, `diagnosis`, `followUp` on the patient | New prescription, pill chart, last-day message |
| Consent record (`visit`, `voice`, `limits`) | Patient page; who gets alerts |
| Who answered each call (`identity`), call duration | Calls, patient page |
| Promised reply time per doubt, covering doctor | Today (the UI assumes 8 hours today) |
| Pharmacy copy, dispensing, substitutes | Pharmacy screen |
| Saved answers | Answer dialog (kept in the browser for now) |
| More than the latest 30 calls in `/api/state` | Calls list and transcripts |
| Several patients on one number (`id` is the phone today) | New prescription, shared-phone notice |

The family link the server texts (`/family/<token>`) now opens the v2 family view: `server.js` serves `public/v2/index.html` there and lets `/family/<token>`, the `/v2/` scripts and `core.js` load without the clinic PIN (code only; the data still comes from the token-checked `/api/family/:token`). A family link always uses live mode.

Renew and stop-a-medicine work today by re-saving the prescription with `explainCall: false` (the course day restarts at 1); stopping a whole course turns calls off with `/api/patients/:id/calls`.


The new frontend in `public/v2/` talks only to these routes. Until a route exists, the frontend serves it from `public/v2/mock.js`, which returns exactly these shapes. Switch a browser to the real server with `?api=live` (remembered), back with `?api=mock`.

All routes are under `/api/v2`, JSON in and out. Times are ISO strings in UTC; the UI shows them in Asia/Kolkata (and in a guardian's own zone where noted). IDs are opaque strings. Errors: HTTP 4xx/5xx with `{ "error": "Plain sentence the user can act on" }`.

Words follow workflow §9 exactly; the enums below are the stored values.

## Shared shapes

```ts
type Slot = 'morning' | 'afternoon' | 'night';
type TabletStatus = 'took' | 'took_after_help' | 'family_confirmed' | 'given_by_guardian'
  | 'not_yet' | 'missed' | 'unclear' | 'double_dose' | 'scheduled';

interface Medicine {
  id: string; brand: string; generic: string; strength: string;     // "500 mg"
  colour: 'white'|'yellow'|'pink'|'red'|'orange'|'blue'|'green'|'brown';
  shape: 'round'|'oval'|'long'|'capsule';
  qty: number;                     // tablets per dose (0.5 allowed)
  times: Slot[];                   // empty for SOS
  food: 'after'|'before'|'any';
  days: number;
  sos: { maxPerDay: number; reason: string } | null;   // "only when needed"
  critical: boolean;               // any missed dose alerts the doctor
  dispense: 'pending'|'given'|'substitute'|'not_available';
  prescribedBrand?: string;        // set when a substitute was given
}

interface Guardian {
  id: string; name: string; relation: string;
  phone: string;                   // E.164, any country: "+971501234567"
  channel: 'sms'|'whatsapp'|'email'; email?: string;
  timeZone: string;                // IANA, "Asia/Dubai"
  status: 'invited'|'joined'|'not_invited';
}

interface Consent {
  visit: { at: string; by: string } | null;              // doctor's tick
  voice: 'pending'|'confirmed'|'limited'|'withdrawn';    // patient's own words on the first call
  limits: ('no_family_updates')[];                        // "don't tell my son": guardians get danger alerts only
}

interface Patient {
  id: string; name: string; age: number; gender: 'F'|'M'|'O';
  language: 'Tamil'|'Hindi'|'English'; phone: string; town?: string;
  sharedPhoneWith: { id: string; name: string }[];       // other patients on the same number
  conditions?: string; diagnosis?: string; advice?: string; warnings: string; followUp?: string;
  consent: Consent; hearingMode: boolean;
  guardians: Guardian[];
  pharmacy: { name: string; state: 'received'|'dispensed'|'substituted'|'out_of_stock'|'none' } | null;
  medicines: Medicine[];
  callTimes: Record<Slot, string>;                      // "08:00"
  course: { start: string; days: number; dayNo: number; status: 'active'|'ending_soon'|'completed'; ends: string };
  delivery: { sms: 'delivered'|'failed'|'whatsapp'|'pending'; explainCall: 'done'|'unsure'|'booked'|'not_answered' };
  approvedAt: string;
}

interface Dose { id: string; pid: string; date: string /* YYYY-MM-DD */; slot: Slot; time: string;
  tablets: { mid: string; status: TabletStatus }[]; outcome: TabletStatus; note?: string; callId?: string; }

interface Flag { id: string; pid: string; patientName: string; kind: string;   // "Chest pain", "Double dose"
  quote: string; translation: string; toldPatient: string; raisedAt: string; callId?: string;
  status: 'new'|'seen'|'handled'; note?: string; handledAt?: string; }

interface Question { id: string; pid: string; patientName: string; askedBy: 'patient'|'guardian';
  language: string; text: string; translation: string; askedAt: string; replyBy: string;   // promised time
  status: 'waiting'|'overdue'|'answered'|'called_back'|'visit'|'doctor_calls';
  assignedTo: 'doctor'|'covering'; callId?: string;
  answer?: { doctorText: string; spoken: string; back: string; lang: string; at: string }; }

interface Call { id: string; pid: string; patientName: string; type: 'explain'|'dose'|'answer'|'report';
  slot?: Slot; startedAt: string; language: string; attempt: number; durationS: number;
  identity: 'patient'|'guardian'|'not_confirmed'|'someone_else';
  result: 'completed'|'answered_by_family'|'not_answered'|'busy_called_back'|'stopped_by_patient';
  outcomes: string[];
  turns: { who: 'agent'|'patient'|'family'; text: string; en?: string; intent?: string;
           tech?: { stt?: string; llm: string; tts: string; ms: number } }[]; }
```

## Routes used now

| Route | Returns / does |
|---|---|
| `GET /dashboard` | `{ day, stats: { flags, questions, attention, adherence7d }, flags: Flag[], questions: Question[], attention: { misses, unsure, ending: {id,name,detail,ends?}[] }, roster: RosterRow[] }`. Flags newest first, questions oldest first; `stats` counts open items only. `RosterRow = Pick<Patient,'id'|'name'|'age'|'town'|'language'|'course'|'delivery'|'pharmacy'|'guardians'|'approvedAt'> & { adherence7d, lastCall?: {outcomes}, nextCall?: {when, time} }` |
| `GET /patients/:id` | `{ patient, doses: Dose[] (last 7 days), flags, questions, calls: Call[] (summary, no turns), nextCall }` |
| `GET /patients/lookup?phone=` | `{ patients: {id, name, age, lastPrescription: {medicines, approvedAt}}[] }`: every patient on that number (shared phones) |
| `POST /prescriptions` | Body: `Patient` fields without ids/status + `medicines`, `guardians`, `consent.visit`. Returns `{ id, name, explainCallAt, sent: { patient, pharmacy, guardians: string[] } }` |
| `POST /prescriptions/:pid/change` | `{ change: 'edit'|'stop'|'renew', medicineId?, medicine?, days? }`: workflow §4.3 |
| `POST /flags/:id/handle` | `{ note }` (required) → updated `Flag` |
| `POST /flags/:id/seen` | marks seen |
| `POST /questions/:id/translate` | `{ text, lang }` → `{ spoken, back }`: translation only, nothing added |
| `POST /questions/:id/answer` | `{ doctorText, spoken, back, lang }` → queues the call back; or `{ action: 'visit'|'doctor_calls' }` |
| `GET /saved-answers` / `POST /saved-answers` | `{ id, title, text }[]` |
| `GET /calls?q=&language=&outcome=&result=` | `Call[]` without turns, newest first |
| `GET /calls/:id` | `Call` with turns |

## Routes for the next screens

| Route | For |
|---|---|
| `GET /family` / `GET /family/:pid` | Guardian's own patients only. Same as `/patients/:id` but flags filtered by `consent.limits`, times also in the guardian's zone |
| `POST /doses/:id/given` | Guardian marks "given by guardian" |
| `POST /patients/:id/questions` | Guardian asks the doctor `{ text }` |
| `PATCH /patients/:id/care` | `{ callTimes?, pausedUntil?, hearingMode? }` (guardian or doctor) |
| `GET /pharmacy?q=` | Prescriptions for this pharmacy, searchable by name or mobile |
| `PATCH /patients/:id/medicines/:mid/dispense` | `{ state, brand?, colour?, shape?, backInStock? }` |
| `GET /settings` / `PUT /settings` | `{ doctor: {name, qualification, regNo, clinic, address, signature?}, defaults: {language, callTimes}, pharmacies: string[], messages: {refill, outOfStock, missed, courseEnd}, instructions: {id, situation, says}[], covering: {name, phone}|null, replyWithinHours, intro: {at}|null, summary: {on, time} }` |
| `GET /reports`, `POST /reports`, `POST /reports/:id/approve` | Workflow §4.4 |

## Auth (workflow rule 11)

Every request carries the signed-in user's session. Roles: `doctor`, `assistant`, `guardian`, `pharmacy`. The server filters by role; the frontend's role switcher exists only in demo mode (`?demo=1`).
