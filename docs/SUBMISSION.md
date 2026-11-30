# Round 2 submission kit

Everything for the submit form, plus the script for the 3-minute demo video.

## The form

| Field | What to put |
|---|---|
| This build is | An extension of the Round 1 idea, or a new idea (pick what's true for your team) |
| Project name | CareRing |
| Theme | The health theme on the list |
| State | Your team's state |
| 1 · Code on GitHub | https://github.com/ArockiyaOssia/carering (public, `docker compose up --build`, starts with no keys) |
| 2 · YouTube demo | Your unlisted YouTube link, 3:00 or less |
| 3 · Pitch deck | `docs/CareRing-pitch.pdf` |
| 4 · Live link | https://carering.onrender.com (open it once a minute before submitting, because the free plan sleeps) |

## Demo video (3 minutes or less)

Record the screen at 1080p with system audio and your mic on. Open the app (local or live link) and click **Reset demo data** on the Follow-ups tab first. Use Chrome or Edge.

| Time | Show | Say |
|---|---|---|
| 0:00–0:10 | The Prescribe screen | "Most of India's chronic patients can't read their prescription. With CareRing the doctor speaks it, and the patient's keypad phone rings." |
| 0:10–0:40 | Put the cursor in the dictation box and **speak with Wispr Flow** (Flow bar visible): "Saroja, 62, Tamil. Glycomet 500 BD after food, Telma 40 OD morning, Atorva 10 HS, three months. Warn giddiness, leg swelling." The medicine cards fill in. CareRing asks out loud for the phone number. Say it. | "The doctor never types. Wispr Flow turns clinical shorthand into a plan. Anything missing, CareRing asks for by voice. It never guesses." |
| 0:40–0:50 | Click **Save & send**. The checklist shows the pharmacy SMS, the explain call in 1 minute, and the daily dose calls. | "One click texts the pharmacy and schedules every call." |
| 0:50–1:40 | Follow-ups, then **Simulate** the explain call. Answer. Choose Tamil. It explains Glycomet. Say a wrong time and let it correct you, then say the right time. Ask something off topic ("will it rain today?") and let it steer back. Ask "can I increase the dose?" | "First call: the patient picks the language, and it's saved. One tablet at a time, by colour, and the patient says it back. It listens to what they actually say, stays on the prescription, and sends medical questions to the doctor." |
| 1:40–2:00 | A dose call: say "eduthutten" (taken). Then a night dose call: say "thalai suthuthu" (I feel giddy). Show the red alert. | "At every dose time it calls. Danger signs in any language raise an alert, text the family, and tell the patient to call 108." |
| 2:00–2:35 | Doubts for the doctor: click **Answer by voice** on "can I increase the dose?" and dictate with Wispr Flow: "No, keep the same dose, check sugar on Monday." Click **Translate & check**, show the Tamil and its English back-translation, click **Approve & call patient back**, then play the **Doctor's answer call**. | "The doctor answers by voice too. They see exactly what the patient will hear before it goes out, and the doubt is closed." |
| 2:35–2:50 | The Follow-ups dashboard: doses, the doctor ticket, alerts, messages, the ASHA list. If you have it, a 10-second clip of a real phone ringing and speaking Tamil. | "The clinic sees adherence, doubts and alerts in one place. It works on a real phone call too, no smartphone needed." |
| 2:50–3:00 | The GitHub page | "Open source, one Docker command, runs even without keys. CareRing: the doctor speaks, the patient's phone rings." |

Upload it to YouTube as **Unlisted** and check that it plays when you're logged out.

## How we used Wispr Flow

> Edit this so it matches exactly what your team did.

- **In the product:** the doctor never types. They dictate the prescription with Flow in Indian-English clinical shorthand straight into CareRing, and Flow's shorthand transcription is what makes a 20-second prescription possible.
- **In building it:** we dictated our build prompts, the feature spec and the Tamil and Hindi test phrases with Flow instead of typing, in the mixed language patients actually use.
