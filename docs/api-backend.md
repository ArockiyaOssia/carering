# CareRing backend: what the v2 frontend can use now

Answer to the "Missing on the server" table in `api-contract.md` (13 Dec 2026). Everything stays on the existing
`/api/...` routes (no `/api/v2`), JSON in and out, errors as `{ "error": "Plain sentence" }`. Times are epoch
milliseconds, as in `/api/state`. Patient ids are the 10-digit mobile, or `<mobile>-2`, `-3` for more patients on one phone.

| Was missing | Now |
|---|---|
| Alert status and note | Every alert in `/api/state` has `id`, `status` (`new` / `seen` / `handled`), `note`, `handledAt`, `callId`. `POST /api/alerts/:id/seen`, `POST /api/alerts/:id/handle { note }` (note required, else 400). |
| Medicine `sos`, `critical`, `qty` | Accepted in `POST /api/prescriptions` and stored with an `id` (`m1`, `m2`...). `sos: { maxPerDay, reason }` makes `times` empty (no call for it); `critical: true` alerts the doctor on the first missed dose; `qty` is tablets per dose (0.5 to 10, halves allowed). The call agent knows all three. |
| More than one guardian, channel, time zone | `patient.guardians: [{ name, relation, phone, channel: sms/whatsapp/email, email, timeZone }]`, up to 3. Phone: Indian mobile or E.164; bad time zones become `Asia/Kolkata`. `patient.family` (old form) still works and is kept in step with the first guardian. Family texts go to every guardian (WhatsApp and email sending are not wired yet: they get SMS). |
| `hearingMode`, `advice`, `diagnosis`, `followUp` | Stored on the patient. Hearing mode makes the call voice 20% slower and the agent use short sentences; diagnosis, advice and follow-up go to the agent as the doctor's notes. Also `town`, `conditions`. |
| Consent record | `patient.consent = { visit: { at, by } or null, voice: 'pending', limits: [] }`. Send `consent: { visit: true, limits: ['no_family_updates'] }`. With `no_family_updates` the family only gets danger alerts. (Spoken consent on the first call is not built yet: `voice` stays `pending`.) |
| Who answered each call, duration | Each call has `identity` (`patient` / `guardian` / `someone_else` / `not_confirmed`), `durationS` (from answer to hang-up), `attempt`, `lang`. |
| Promised reply time, covering doctor | Questions have `replyBy`, `overdue`, `assignedTo`. `POST /api/settings { replyWithinHours, covering: { name, phone } }` (default 8 hours). |
| Pharmacy copy, dispensing, substitutes | `GET /api/pharmacy?q=` (name or mobile). `POST /api/patients/:id/medicines/:mid/dispense { state: given / substitute / not_available / pending, brand, colour, shape, backInStock }`. A substitute renames the medicine (keeps `prescribedBrand`) and changes its colour and shape, so calls describe the tablet the patient actually has; the family is told. |
| Saved answers | `GET /api/saved-answers`, `POST /api/saved-answers { title, text }`, `DELETE /api/saved-answers/:id`. Also in `/api/state` as `savedAnswers`. |
| More than 30 calls | `GET /api/calls?pid=&q=&type=&limit=&before=` returns `{ calls (no transcript), more, next }`; pass `next` as `before` for the next page. `GET /api/calls/:id` gives one call with its transcript. The server keeps the latest 1,000. |
| Several patients on one number | Saving a different name on a number that already has a patient creates `<mobile>-2`. The response has `sharedPhoneWith: [{ id, name }]`. `GET /api/patients/lookup?phone=` lists everyone on that number. To re-save a specific one, send `patient.id`. |
| Sign-in sends you to `/` | The PIN page now returns you to the page you opened (`/v2/?api=live`). Only same-site paths are accepted. |

Also new: `POST /api/patients/:id/care { callTimes: { morning: '07:30' }, hearingMode, pausedUntil }` re-books that
patient's calls at their own times, or after a pause (an ISO date). The call agent tells the patient those times.

Not built yet: WhatsApp and email sending, the guardian's own sign-in (`/family` uses the private link), roles,
spoken consent on the first call, the identity check, the weekly reports routes listed under "next screens".

Tests: `test-api.js` (runs with `npm test`).
