// Separate sign-in for doctors and for patients / family.
// Sample data: mobile number + one-time code (the demo code is shown on screen).
// Real server: doctors use the clinic PIN (server.js /api/login); patients and family use the private link
// or code from their SMS, because the server has no patient accounts yet.
import { api, apiMode } from '../api.js';
import { signIn } from '../session.js';
import { esc, icon, toast } from '../ui.js';

const DEMO_CODE = '123456';

export async function render(el, [who]) {
  const doctor = who === 'doctor', live = apiMode() === 'live';
  el.innerHTML = `<div class="login-wrap"><div class="card login-card rise">
    <a href="#/" class="small backlink">${icon('back')} CareRing</a>
    <span class="step-ico">${icon(doctor ? 'steth' : 'heart')}</span>
    <h1>${doctor ? 'Doctor sign-in' : 'Patient and family sign-in'}</h1>
    <p class="muted" style="margin:0">${doctor ? 'Your patients, prescriptions, reports and alerts.' : 'Today\'s tablets, the tablet chart, questions to the doctor, and what to show at the pharmacy.'}</p>
    <form id="f" class="grid" style="gap:12px;margin-top:6px" novalidate>${live ? liveForm(doctor) : sampleForm(doctor)}</form>
    <p class="small muted" style="margin:0">${doctor ? 'Patient or family? <a href="#/login/patient">Sign in here</a>' : 'Doctor? <a href="#/login/doctor">Sign in here</a>'}</p>
  </div></div>`;
  const f = el.querySelector('#f'), note = t => { el.querySelector('#note').textContent = t; };

  let open = false;
  if (live && doctor) {
    // A server without CLINIC_PIN is open: say so instead of asking for a PIN that does not exist.
    open = await fetch('/api/state', { credentials: 'same-origin' }).then(r => r.ok).catch(() => false);
    if (open) el.querySelector('#open').hidden = false;
  }

  f.addEventListener('submit', async e => {
    e.preventDefault();
    const b = f.querySelector('button[type=submit]');
    b.disabled = true;
    try {
      if (live && doctor) {
        if (open) { signIn({ role: 'doctor' }); location.hash = '#/'; return; }
        await fetch('/api/login', { method: 'POST', body: new URLSearchParams({ pin: f.pin.value }), redirect: 'manual', credentials: 'same-origin' });
        // The server answers a good PIN with a cookie and a redirect; the sure test is whether patient data now loads.
        const ok = await fetch('/api/state', { credentials: 'same-origin' }).then(x => x.ok).catch(() => false);
        if (!ok) return note('That PIN is not right. Ask the clinic admin.');
        signIn({ role: 'doctor' }); location.hash = '#/';
      } else if (live) {
        const key = (f.link.value.match(/family\/([\w-]{20,40})/)?.[1] ?? f.link.value.trim()).replace(/[^\w-]/g, '');
        if (key.length < 20) return note('Paste the whole link from the SMS, or the long code at its end.');
        const v = await api(`/family/${key}`);
        signIn({ role: 'patient', key, name: v.patient.name }); location.hash = `#/family/${key}`;
      } else if (!f.code) { // sample: step 1, mobile number
        const ph = f.phone.value.replace(/\D/g, '').slice(-10);
        if (!/^[6-9]\d{9}$/.test(ph)) return note('Enter a 10-digit mobile number.');
        let choices = [];
        if (!doctor) {
          choices = (await api(`/patients/lookup?phone=${ph}`)).patients;
          if (!choices.length) return note('No patient with this number. Try 90000 00168 (Saroja and Raman share it).');
        }
        f.insertAdjacentHTML('beforeend', `<label class="field">Code sent to +91 ${esc(ph)}<input class="input" name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 digits"></label>
          ${choices.length > 1 ? `<fieldset class="plainset"><legend class="field" style="margin-bottom:6px">This number is shared. Whose tablets?</legend>${choices.map((c, i) => `<label class="check"><input type="radio" name="who" value="${esc(c.id)}" data-name="${esc(c.name)}"${i ? '' : ' checked'}> ${esc(c.name)}, ${c.age}</label>`).join('')}</fieldset>`
            : choices.length ? `<input type="hidden" name="who" value="${esc(choices[0].id)}" data-name="${esc(choices[0].name)}">` : ''}
          <p class="notice small" style="margin:0">Sample data: the code is <b>${DEMO_CODE}</b>. Nothing is texted.</p>`);
        f.phone.readOnly = true; b.textContent = 'Sign in'; f.code.focus();
      } else { // sample: step 2, the code
        if (f.code.value.trim() !== DEMO_CODE) return note('That code is not right.');
        if (doctor) { signIn({ role: 'doctor' }); location.hash = '#/'; return; }
        const w = f.querySelector('[name=who]:checked') ?? f.querySelector('[name=who]');
        signIn({ role: 'patient', key: w.value, name: w.dataset.name }); location.hash = `#/family/${w.value}`;
        toast(`Signed in for ${w.dataset.name}`);
      }
    } catch (err) { note(err.message); } finally { b.disabled = false; }
  });
}

const sampleForm = doctor => `<label class="field">Mobile number<input class="input" name="phone" inputmode="numeric" maxlength="10" autocomplete="tel" placeholder="${doctor ? 'Your 10-digit mobile' : 'The number CareRing calls'}" autofocus></label>
  <p class="small" id="note" role="alert" style="margin:0;color:var(--crit)"></p><button class="btn primary lg" type="submit">Send the code</button>`;
const liveForm = doctor => (doctor
  ? `<label class="field">Clinic PIN<input class="input" name="pin" type="password" inputmode="numeric" autocomplete="current-password" autofocus></label>
     <p class="notice small" id="open" hidden style="margin:0">This server has no clinic PIN set, so any PIN signs you in. Set CLINIC_PIN before real patients use it.</p>
     <p class="small" id="note" role="alert" style="margin:0;color:var(--crit)"></p><button class="btn primary lg" type="submit">Sign in</button>`
  : `<label class="field">The link or code from your SMS<input class="input" name="link" autocomplete="off" placeholder="https://…/family/… or the code at its end" autofocus></label>
     <p class="small muted" style="margin:0">CareRing texted this link when the doctor started the calls. Lost it? Ask the clinic to send it again.</p>
     <p class="small" id="note" role="alert" style="margin:0;color:var(--crit)"></p><button class="btn primary lg" type="submit">Open</button>`);
