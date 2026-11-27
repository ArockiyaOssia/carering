# CareRing

**The doctor speaks the prescription. The patient's phone rings.**

CareRing is a voice-first follow-up for patients in India who can't read their prescription. The doctor dictates the prescription with Wispr Flow instead of handwriting it. An AI voice agent then calls the patient's ordinary keypad phone (no smartphone, app or WhatsApp needed). It explains every tablet in Tamil or Hindi until the patient can say it back, calls at each dose time, answers doubts from a free missed call, and alerts family and the ASHA worker when something goes wrong.

Built for the Scaler × Wispr Flow hackathon *India Runs on Voice*, Round 2.

## What the prototype does

| Screen | What happens |
|---|---|
| **1. Doctor Console** | The doctor dictates in clinical shorthand ("Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months. Warn giddiness, leg swelling.") with Wispr Flow, or with the browser mic as a fallback. It becomes one card per medicine with name, dose, times, food and days, plus tablet colours. Anything unclear is **yellow and blocks Approve**: CareRing never guesses. |
| **2. Keypad phone** | A simulator of the patient's phone with ring, answer, decline and keypad 1/2/9. The patient replies by voice (Web Speech API, `ta-IN` / `hi-IN`), by keypad, or with demo reply chips. |
| **3. Live call** | A transcript in the patient's language with an English gloss, plus the detected intent and confidence for each reply. |
| **4. Clinic Dashboard** | Adherence %, missed doses in a row, teach-back status, red alerts, doubt tickets for the doctor, family and ASHA notifications, and the call log. |

### The six call flows
1. **Explain call** (30 s after Approve). Greets the patient from the doctor's clinic, explains each tablet by colour, time and food, and gives the warning signs. Then comes **teach-back**: "tell me how you'll take them". The agent corrects only the tablets the patient got wrong, at most twice, and otherwise asks the ASHA worker to visit.
2. **Dose call** at 8 AM, 2 PM or 9 PM. Replies like "eduthutten", "saapten", "le liya" or key 1 mean *taken*. "Innum illa" or key 2 means it calls back in 30 minutes.
3. **Doubt line**. The patient gives a missed call and gets a free call-back. The answer comes **only from the approved plan**, for example "the yellow tablet ran out, should I buy more?". Anything else, like "can I stop Glycomet?", becomes a ticket for the doctor.
4. **Red flags**. Giddiness, chest pain, breathlessness, swelling or fainting, in any language, override everything. The agent says "go to hospital or call 108", the dashboard shows a red alert, and the family gets an SMS.
5. **Escalation**. After two missed doses in a row, the agent calls the family contact and notifies the ASHA worker.
6. **Someone else answers** ("Amma illa"). The agent shares no medical details and calls back later.

### Built for real phone lines
- **Noise.** An unclear reply gets "please say that again", and two unclear replies switch to keypad: "press 1 if you took it, 2 if not".
- **Mishearing.** A *taken* heard at low confidence is confirmed out loud ("Glycomet saapteenga, sariya?") before anything is saved.
- **Mixed languages and scripts.** Intents are matched by meaning lists in Tamil script, Devanagari and romanised text, never exact sentences. Drug names match across scripts by consonant skeleton: *Glycomet*, கிளைகோமெட் and ग्लाइकोमेट are all the same drug.
- **Silence.** The agent asks "can you hear me?" once, retries the call after 10 minutes, and logs a missed dose after two failed calls.
- **Negation.** "Nenju vali illa" ("no chest pain") triggers a confirmation question instead of a false alarm.

## Run it

```bash
npm install
cp .env.example .env      # optional: add ANTHROPIC_API_KEY for Claude
npm start                 # http://localhost:3000
npm test                  # self-checks for parsing, intents, teach-back, doubts
```

- **Browser:** use **Microsoft Edge** for the demo. It has natural Tamil and Hindi voices (Pallavi, Swara), while Chrome has no Tamil voice and shows those lines as text. Allow the microphone when asked.
- **Without an API key** everything still works on offline rules: the dictation parser, the intent lists and plan-only doubt answers. **With a key**, Claude (`claude-opus-5-5`, structured outputs) structures free-form dictation and answers doubts in natural Tamil or Hindi, restricted to the approved plan.
- Time is compressed for the demo: 1 simulated minute = 0.3 s.

## How it's built
- `public/core.js`: pure logic shared by the browser, server and tests. Covers the shorthand parser (OD/BD/TDS/HS/AC/PC), Tamil and Devanagari transliteration, intent classification, teach-back checking and the Tamil/Hindi call scripts.
- `public/app.js`: the UI, call flows, the Web Speech API (`speechSynthesis` and `SpeechRecognition`) and the dashboard. State is saved in `localStorage`.
- `llm.js` + `server.js`: a tiny Node server with `/api/parse` and `/api/doubt` calling Claude. It returns 503 when Claude is unavailable, and the browser then falls back to rules.
- No framework and no build step. The only dependencies are `@anthropic-ai/sdk` and `zod`.

## Next steps
- Real outbound calls through Exotel or Twilio, with `<Gather>` for speech and DTMF on the same flows.
- Indian-language speech with Sarvam or Bhashini for dialects the browser recogniser misses.
- Answering doctor tickets: the doctor speaks the answer, and CareRing calls the patient back with it.
