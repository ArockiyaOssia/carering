# CareRing

**The doctor speaks the prescription. The patient's phone rings.**

CareRing is voice-first medicine follow-up for patients in India who can't read their prescription. The doctor dictates the prescription with Wispr Flow instead of handwriting it. An AI voice agent then calls the patient's ordinary keypad phone (no smartphone, app or WhatsApp needed). It explains every tablet in Tamil or Hindi until the patient can say it back, calls at each dose time, answers doubts from a free missed call, and alerts family and the ASHA worker when something goes wrong.

Built for the Scaler × Wispr Flow hackathon *India Runs on Voice*, Round 2.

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

### The six call flows
1. **Explain call** (30 s after Approve). Explains each tablet by colour, time and food, and gives the warning signs. Then comes **teach-back**: "tell me how you'll take them". The agent corrects only the tablets the patient got wrong, at most twice, and otherwise asks the ASHA worker to visit.
2. **Dose call** at 8 AM, 2 PM or 9 PM. Replies like "eduthutten", "saapten", "le liya" or key 1 mean *taken*. "Innum illa" or key 2 means it calls back in 30 minutes.
3. **Doubt line**. The patient gives a missed call and gets a free call-back. The answer comes **only from the approved plan**, for example "the yellow tablet ran out, should I buy more?". Anything else, like "can I stop Glycomet?", becomes a ticket for the doctor.
4. **Red flags**. Giddiness, chest pain, breathlessness, swelling or fainting, in any language, override everything. The agent says "go to hospital or call 108", the dashboard shows a red alert, and the family gets an SMS.
5. **Escalation**. After two missed doses in a row, the agent calls the family contact and notifies the ASHA worker.
6. **Someone else answers** ("Amma illa"). The agent shares no medical details and calls back later.

### Built for real phone lines
- **Noise.** An unclear reply gets "please say that again", and two unclear replies switch to keypad: "press 1 if you took it, 2 if not".
- **Mishearing.** A *taken* heard at low confidence is confirmed out loud before anything is saved.
- **Mixed languages and scripts.** Intents are matched by meaning lists in Tamil script, Devanagari and romanised text, never exact sentences. Drug names match across scripts by consonant skeleton: *Glycomet*, கிளைகோமெட் and ग्लाइकोमेट are all the same drug.
- **Silence.** The agent asks "can you hear me?" once, retries the call after 10 minutes, and logs a missed dose after two failed calls.
- **Negation.** "Nenju vali illa" ("no chest pain") asks a confirmation question instead of raising a false alarm.

## Run it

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
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | The "Ring a real phone" switch. | Trial credit. Calls go only to numbers verified in the Twilio console. |

Without any keys, everything still runs on offline rules and the browser's voices. Use Microsoft Edge in that case, because Chrome has no Tamil voice.

### Real phone calls
Twilio has to reach your laptop, so the app needs a public HTTPS URL:
1. Install the free tunnel: `winget install --id Cloudflare.cloudflared`
2. Start CareRing (`npm start`), then start the tunnel, which writes the URL to its log:
   `Start-Process cloudflared -ArgumentList 'tunnel','--url','http://localhost:3000' -RedirectStandardError tunnel.log`
3. Open the `https://….trycloudflare.com` URL from `tunnel.log` in your browser. Use the app from there and tick **Ring a real phone**.

On a real call the patient answers with the keypad (1 = taken, 2 = not yet, 9 = repeat) or by voice. Twilio's speech recognition is confirmed for Hindi; Tamil may fall back to the keypad. Before dialling, the server generates the audio for every line in the call, because trial webhooks time out after 5 seconds. Every Twilio webhook's signature is checked.

## How it's built
- `public/core.js`: language logic. Covers the shorthand parser (OD/BD/TDS/HS/AC/PC), Tamil and Devanagari transliteration, intent lists, teach-back checking and the Tamil/Hindi call scripts.
- `public/flows.js`: **one call engine** (a small state machine) used by both the browser simulator and real Twilio calls.
- `public/app.js`: the UI, the simulator, speech (Sarvam audio or `speechSynthesis`, plus `SpeechRecognition`) and the dashboard. State is saved in `localStorage`.
- `server.js`, `llm.js`, `voice.js`, `phone.js`: a small Node server with no framework. It handles the LLM (Claude or Sarvam), Sarvam TTS with a disk cache, and Twilio calls and webhooks. If a provider fails, the browser falls back to the rules.

## Next steps
- Indian telephony (Exotel or Plivo) with an Indian caller ID that patients can save as "Doctor clinic".
- Sarvam speech-to-text on the phone line, for Tamil dialects.
- Answering doctor tickets: the doctor speaks the answer, and CareRing calls the patient back with it.
