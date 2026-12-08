# CareRing

**The doctor speaks the prescription. The patient's phone rings.**

CareRing is voice-first medicine follow-up for patients in India who can't read their prescription. The doctor dictates the prescription with Wispr Flow instead of handwriting it. An AI voice agent then calls the patient's ordinary keypad phone (no smartphone, app or WhatsApp needed). It explains every tablet in Tamil or Hindi until the patient can say it back, calls at each dose time, answers doubts from a free missed call, and alerts family and the ASHA worker when something goes wrong.

Built for the Scaler × Wispr Flow hackathon *India Runs on Voice*, Round 2.

**Try it live: https://carering.onrender.com** (free hosting, so the first visit can take a minute to wake up). Click "Use the demo prescription", say or type any 10-digit mobile number (the hosted demo never dials it), then Save & send, then Follow-ups and "Simulate explain". The pitch deck is in [`docs/CareRing-pitch.pdf`](docs/CareRing-pitch.pdf).

```mermaid
flowchart LR
  D["Doctor dictates<br/>(Wispr Flow)"] --> P["Plan: medicines, times,<br/>food, days, warnings<br/>(Sarvam-105B / Claude, or rules)"]
  P -->|doctor approves| E["Call engine<br/>public/flows.js"]
  E --> S["Browser phone simulator<br/>Web Speech + Sarvam voice"]
  E --> T["Real phone call<br/>Twilio + Sarvam Bulbul audio"]
  S --> B["Clinic dashboard<br/>adherence · alerts · doubts"]
  T --> B
  B --> F["Family call / SMS<br/>ASHA visit list"]
```

## What the prototype does

| Screen | What happens |
|---|---|
| **1. Doctor speaks** | The doctor dictates in clinical shorthand with Wispr Flow, for example "Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months. Warn giddiness, leg swelling." It becomes one card per medicine with tablet colour, times, food and days. Anything unclear is **yellow and blocks Approve**: CareRing never guesses. |
| **2. Patient's phone rings** | A keypad-phone simulator rings, or a **real phone** rings through Twilio. The agent speaks natural Tamil or Hindi (Sarvam Bulbul). The patient answers by voice, keypad 1/2/9, or the demo reply chips, and the live transcript shows an English gloss, the detected intent and its confidence. |
| **3. Clinic sees** | KPI tiles, per-patient dose history, teach-back status, red alerts, doubt tickets for the doctor, family and ASHA notifications, and the full call log. |

### The calls are conversations
1. **Explain call** (1 minute after Save & send). **On the first call the patient chooses the language**: Tamil or Hindi, by voice or keypad 1/2. The choice is saved for every later call. Then the agent goes **one tablet at a time**: it explains the tablet, asks "when will you take the white tablet?", checks the answer, and corrects only if it is wrong. After the warning signs it asks "any doubt?" and answers up to three questions.
2. **Dose call** at 8 AM, 2 PM or 9 PM. Replies like "eduthutten", "le liya" or key 1 mean *taken*. "Innum illa" or key 2 means it calls back later.
3. **Doubt line**. The patient gives a missed call, gets a free call-back, and asks anything about their tablets in their own words. Questions only a doctor should answer go to the doctor as a ticket.
4. **Red flags**. Danger signs in any language (giddiness, chest pain, breathlessness, swelling, fainting) override everything. The agent says "go to hospital or call 108", raises a red alert, and texts the family.
5. **Escalation**. After two missed doses in a row, the family is texted and the ASHA worker is told.
6. **Someone else answers** ("Amma illa"). The agent shares no medical details and calls back later.
7. **The doctor answers a doubt.** A question only the doctor can answer becomes a ticket. The doctor clicks **Answer by voice**, dictates the reply with Wispr Flow, and CareRing puts it into the patient's language word for word (the LLM only translates, it adds nothing). The doctor sees the translation and its word-for-word English back-translation, approves it, and only then is the patient phoned back with exactly that text. If nobody picks up, the ASHA worker gets the answer to pass on. The ticket shows *patient told* once the call is done.

### Pill chart for the fridge door
Every patient card has **Print pill chart**: each tablet drawn in its own colour and shape, a big tick under the sun or the moon, food timing and days, and the warning signs in a red box, in the patient's language and English. The pharmacy prints it with the tablets, so a patient who can't read still has the plan on paper. The dashboard also shows how many days of each tablet are left and flags refills due within a week.

**How a reply is understood.** Clear answers go through fast rules in Tamil, Hindi and English: keys, "eduthutten", times of day, danger words, "spell it", "which tablet is which". Everything else goes to the LLM with one default system prompt (`callSystemPrompt` in `llm.js`). That prompt covers anything off topic, a question, or "can you hang up?". The LLM:
- listens to what the patient actually said and answers that, kindly and in two short sentences in their language;
- **stays on the prescription**, steering any off-topic talk back with one warm sentence;
- **never gives advice beyond the prescription**: dose changes, side effects, symptoms and diet questions get "I'll ask the doctor", and the question is logged for the doctor;
- flags danger signs, ends politely if the patient is busy, and never asks for money, OTPs or ID numbers.

The LLM returns an *intent* (taken, correct, off-topic, ask-doctor, end-call…) and the call engine (`public/flows.js`) decides what happens next. So the LLM makes the call feel human, but it never decides on its own to skip a dose or send an alert.

### A real voice agent, not a chatbot with a speaker
| | Browser phone simulator | Real phone call (Twilio) |
|---|---|---|
| Echo cancellation, noise suppression, auto gain | Browser microphone processing (`getUserMedia` constraints) | Carrier and Twilio line processing |
| Voice activity detection | Energy VAD with an adaptive noise floor: speech starts after 120 ms and ends after 800 ms of quiet. A live meter shows the mic level against the threshold. | Twilio end-of-speech detection (`speechTimeout="auto"`) |
| Interruption (barge-in) | A stricter VAD keeps listening while the agent talks. When the patient speaks, the agent stops mid-sentence and listens. | Questions play inside `<Gather>`, so the patient can answer or press 1 while the agent is still speaking. |
| Speech recognition | Sarvam Saaras (Tamil, Hindi, mixed speech) on 16 kHz audio with 0.5 s of pre-roll | Twilio recognition in `ta-IN` / `hi-IN`, with hints (tablet names, common replies) |
| Unclear audio | A low signal-to-noise ratio means the agent confirms before saving, then falls back to the keypad. | Same engine: say it again, then the keypad |

Small touches make it feel like a person: short pauses between sentences, "one moment, let me check" while a doubt is looked up, and "can you hear me?" when the line is silent.

### Tablet help for patients who can't read names
Every tablet has a **colour and a shape** (round, oval, long or capsule), set by the doctor. If the patient says "peru puriyala" (I didn't get the name), "spelling sollunga", or "which tablet is which?", during any call or on the doubt line, the agent describes the tablet ("Glycomet: white, round tablet, morning and night") or spells it letter by letter ("G, L, Y, C, O, M, E, T"). Then it asks its question again.

### Built for real phone lines
- **Noise.** An unclear reply gets "please say that again", and two unclear replies switch to keypad: "press 1 if you took it, 2 if not".
- **Mishearing.** A *taken* heard at low confidence is confirmed out loud before anything is saved.
- **Mixed languages and scripts.** Intents are matched by meaning lists in Tamil script, Devanagari and romanised text, never exact sentences. Drug names match across scripts by consonant skeleton: *Glycomet*, கிளைகோமெட் and ग्लाइकोमेट are all the same drug.
- **Silence.** The agent asks "can you hear me?" once, retries the call after 10 minutes, and logs a missed dose after two failed calls.
- **Negation.** "Nenju vali illa" ("no chest pain") asks a confirmation question instead of raising a false alarm.

## Run it

**One command, no keys needed:**
```bash
docker compose up --build      # then open http://localhost:3000
```
Without keys the app runs on offline rules and the browser's voices, and the top bar shows which keys are not set. To turn on Sarvam voice, the LLM or real calls, copy `.env.example` to `.env`, fill it in, and run the command again.

**Without Docker** (Node 22+):
```bash
npm install
cp .env.example .env      # add the keys you have (all optional)
npm start                 # http://localhost:3000
npm test                  # parsing, intents, teach-back, whole conversations, Twilio signatures
```

| Key in `.env` | What it turns on | Cost |
|---|---|---|
| `SARVAM_API_KEY` | Natural Tamil and Hindi voice (Bulbul v3) in the browser and on real calls. Also the Sarvam-105B LLM for structuring dictation and answering doubts. | ₹100 free credits on signup, enough for the demo. Audio is cached in `.cache/tts`, so each line is generated once. |
| `ANTHROPIC_API_KEY` | Uses Claude instead of Sarvam-105B as the LLM. | Paid |
| `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN`, `PLIVO_FROM` | Real calls from an Indian number (used instead of Twilio when set). | About ₹0.4/min to Indian mobiles; needs an India-region Plivo account with KYC. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | The "Ring a real phone" switch, and SMS. | Trial credit. Calls go only to numbers verified in the Twilio console. |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Keeps patients, calls and doubts in Supabase (table SQL in `.env.example`), so a hosted server keeps them across restarts and deploys. Each Render service uses its own row, a local run the row `local`. | Supabase free plan |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Keeps patients, calls and doubts in Supabase (table SQL in `.env.example`), so a hosted server keeps them across restarts and deploys. Each Render service uses its own row, a local run the row `local`. | Supabase free plan |

Without any keys, everything still runs on offline rules and the browser's voices. Use Microsoft Edge in that case, because Chrome has no Tamil voice.

### Host it (live link)
`render.yaml` deploys the same Dockerfile to Render's Starter plan in Singapore, the closest region to India: open `https://render.com/deploy?repo=https://github.com/ArockiyaOssia/carering`, paste the keys you want (all optional), and deploy. Starter never sleeps. On the free plan (change `plan: free`) the first visit after 15 idle minutes takes about a minute, and without the Supabase keys the data is lost on every restart. Real phone calls stay off on the hosted demo; the phone simulator runs the same call engine. The hosted demo is shared by every visitor, so **Reset demo data** there clears only the patients your browser added.

### Real phone calls
Twilio has to reach your laptop, so the app needs a public HTTPS URL:
1. Install the free tunnel: `winget install --id Cloudflare.cloudflared`
2. Start CareRing (`npm start`), then start the tunnel, which writes the URL to its log:
   `Start-Process cloudflared -ArgumentList 'tunnel','--url','http://localhost:3000' -RedirectStandardError tunnel.log`
3. Open the `https://….trycloudflare.com` URL from `tunnel.log` in your browser. Use the app from there and tick **Ring a real phone**. (When CareRing runs in Docker or the tunnel runs on another machine, put the tunnel URL in `PUBLIC_URL` in `.env` instead.)

On a real call the patient answers with the keypad (1 = taken, 2 = not yet, 9 = repeat) or by voice. Twilio's speech recognition is confirmed for Hindi; Tamil may fall back to the keypad. Before dialling, the server generates the audio for every line in the call, because trial webhooks time out after 5 seconds. Every Twilio webhook's signature is checked.

## How it's built
- `public/core.js`: language logic. Covers the shorthand parser (OD/BD/TDS/HS/AC/PC), Tamil and Devanagari transliteration, intent lists, teach-back checking and the Tamil/Hindi call scripts.
- `public/flows.js`: **one call engine** (a small state machine) used by both the browser simulator and real Twilio calls.
- `public/app.js`: the UI, the simulator, speech (Sarvam audio or `speechSynthesis`, plus `SpeechRecognition`) and the dashboard.
- `server.js`, `llm.js`, `voice.js`, `phone.js`, `store.js`: a small Node server with no framework. It handles the LLM chain, Sarvam TTS with a disk cache, Twilio calls and webhooks, and the scheduler that places calls on time even when no browser is open. State lives in `data/db.json`. If a provider fails, the app falls back to the rules. Routes that spend API credits are capped per visitor, so a public link can't be drained.

## Safety notes
- Outcomes that the browser simulator reports are checked field by field on the server before anything is stored or texted to family.
- Twilio fetches call instructions only from `PUBLIC_URL`, Render's own address, or a tunnel host (`*.trycloudflare.com`, ngrok, or `ALLOWED_HOSTS=host1,host2`) forwarded by a tunnel agent on the same machine. Headers sent from anywhere else, `X-Forwarded-Host` included, are ignored, so a spoofed header can't redirect a call.
- A call that can't be placed is marked failed without counting as a missed dose, and the next day's dose call is still booked.
- `data/db.json` is written atomically (temp file, then rename). An unreadable file is kept aside as `db.json.corrupt-<time>` instead of being overwritten.

## Next steps
- Indian telephony (Exotel or Plivo) with an Indian caller ID that patients can save as "Doctor clinic".
- Sarvam speech-to-text on the phone line, for Tamil dialects.
- Separate demo workspaces per visitor on the hosted link, so two judges don't see each other's patients (Reset already clears only your own).
- Refill reminder calls and pharmacy SMS a few days before a course runs out.
