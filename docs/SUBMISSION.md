# Round 2 submission kit

Paste-ready text for the five Round 2 fields, plus a script for the 3-minute recording.

## 1. The pain point being solved

India's doctors write prescriptions on paper in a two-minute OPD consult, in English shorthand ("BD after food", "HS"). Most chronic patients are older, and many can't read that slip. They get home and guess which tablet goes when. In a 2025 eastern-India study, 36.8% of outpatients poorly understood their prescription. In Delhi, 75.2% of patients couldn't read English. Missed or wrong doses of BP and diabetes medicines then show up later as strokes, kidney damage and emergency visits. Nobody finds out a dose was missed until the next crisis. Families in other cities call every night to ask "did you take your tablet?", and ASHA workers visit homes without knowing who actually needs help. Many of these patients use basic keypad phones, so apps and WhatsApp bots never reach them.

## 2. Your solution's impact in India

CareRing turns the doctor's spoken prescription into phone calls the patient can understand. The doctor dictates with Wispr Flow in about 20 seconds instead of handwriting. That evening the patient's ordinary keypad phone rings. The agent explains every tablet by colour and time in Tamil or Hindi and asks the patient to repeat it back, correcting only what was wrong. Then it calls at each dose time, answers doubts from a free missed call using only the doctor's plan, and alerts family and the ASHA worker after two missed doses or any danger sign.

Who benefits:
- Over 10 crore people with diabetes and over 30 crore with high BP (ICMR-INDIAB).
- About 25 crore keypad-phone users.
- About 10 lakh ASHA workers.
- Doctors in crowded government OPDs.

It runs on a plain phone call, so it reaches people no app can. Our first step is one Madurai NCD clinic, then Tamil Nadu's home-delivery NCD programme (Makkalai Thedi Maruthuvam).

We'll measure a 60-day pilot with 400 patients against these targets:
- 90% pass teach-back on the first call.
- 80% of doses confirmed, cross-checked by ASHA pill counts.
- Better BP and sugar control than a comparison group.
- Under 30 seconds of doctor time per prescription.

## 3. Screen recording (3 minutes): shot list

Record in **Microsoft Edge** so the Tamil and Hindi voices play, at 1080p with system audio on. Click **Reset demo** first.

| Time | Show | Say (voiceover) |
|---|---|---|
| 0:00–0:15 | The app's header | "Most of India's chronic patients can't read their prescription. CareRing lets the doctor speak it, then calls the patient's keypad phone." |
| 0:15–0:45 | Click in the Doctor Console box and **dictate with Wispr Flow**, with the Flow bar visible: "Saroja, 62. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months. Warn giddiness, leg swelling." Click Structure. Optionally dictate one unclear drug to show a yellow field blocking Approve. Enter the phone number and approve. | "Wispr Flow turns doctor-speak into a clear plan. Anything unclear is yellow and blocks approval. We never guess." |
| 0:45–1:35 | Explain call: Answer. Let the Tamil lines play. Use the **one mistake** chip, which corrects only Glycomet, then **all correct**. | "It explains each tablet by colour in Tamil, then asks Saroja to say it back, and corrects only what she got wrong." |
| 1:35–2:05 | 8 AM dose call: **TV noise**, then **took it, noisy line**, then **yes**. Next show key 1 or "innum illa" and the 30-minute call-back. | "On a noisy line it asks again, confirms before saving, and falls back to the keypad." |
| 2:05–2:30 | Doubt line: missed call, then **ran out, buy again?** (answered from the plan), then a second missed call with **can I stop it?**, which becomes a doctor ticket. | "Doubts are answered only from the doctor's plan. Everything else goes to the doctor." |
| 2:30–2:45 | 9 PM dose call: **feeling giddy**. Show the red alert and the family SMS on the dashboard. | "Danger words in any language override everything." |
| 2:45–3:00 | Switch to Ramesh (Hindi) for one dose call, then the dashboard. | "Tamil, Hindi, mixed speech, any phone. Adherence, alerts and the ASHA list in one place." |

Speak a few replies into the mic yourself too, such as "eduthutten" and "thalai suthuthu", so judges see real voice input as well as the chips.

## 4. GitHub project link

https://github.com/ArockiyaOssia/carering

## 5. How we used Wispr Flow to build

> Edit this so it matches exactly what your team did.

Wispr Flow is part of the product as well as the build:
- **In the product:** the doctor never types. They dictate the prescription with Flow in Indian-English clinical shorthand ("Glycomet 500 BD after food, Telma 40 OD morning…") straight into the CareRing console, and Flow's accurate shorthand transcription is what makes a 20-second prescription possible. Flow even works in noisy OPDs.
- **In building it:** we dictated our build prompts, the feature spec and the Tamil and Hindi test phrases to our AI coding tools with Flow instead of typing. Dictating in Hinglish and Tamil-English let us describe call flows the way patients actually talk. We also used Flow to write this README and the submission text.
