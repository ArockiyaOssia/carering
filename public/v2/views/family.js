// "Amma today" (workflow §6.3): what a son or daughter sees, often abroad, on a phone.
// One question first: is she alright today? Then each tablet time, the week, questions, and what they can do.
import { api, gap } from '../api.js';
import { esc, icon, pill, badge, word, cap, phone, FOOD, time, day, weekStrip, openDialog, dlgHead, toast, fail } from '../ui.js';

const IST = 'Asia/Kolkata';
const myZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return IST; } })();
// Compare clock times, not names: "Asia/Calcutta" and "Asia/Kolkata" are the same zone.
const abroad = time(new Date().toISOString(), myZone) !== time(new Date().toISOString(), IST);
// "8:00 in India · 6:30 your time" when the family member lives in another time zone.
function both(hm, ymd) {
  const at = new Date(`${ymd}T${hm}:00+05:30`).toISOString();
  return abroad ? `${hm} in India <span class="muted">· ${esc(time(at, myZone))} your time</span>` : esc(hm);
}
const STATE = {
  taken: ['took', 'Taken'], missed: ['missed', 'Not taken'], unclear: ['unclear', 'Not clear'], double: ['double_dose', 'Taken twice'],
  calling: ['not_yet', 'Calling now'], due: ['scheduled', 'Call booked'], before_start: ['none', 'Before the course began'], no_call: ['unclear', 'No call made'],
};

function headline(f) {
  const s = f.today.slots, done = s.filter(x => x.state === 'taken').length, bad = s.filter(x => ['missed', 'double'].includes(x.state));
  if (f.alerts.length) return ['crit', `${esc(f.patient.name)} needs attention`, 'See the alert below. The doctor has been told.'];
  if (bad.length) return ['warn', `${cap(bad[0].slot)} tablets: ${STATE[bad[0].state][1].toLowerCase()}`, 'You may want to call her. The doctor sees this too.'];
  if (!s.length) return ['ok', `No tablets due today`, ''];
  return done === s.length ? ['ok', 'All of today\'s tablets are taken', ''] : ['ok', `${done} of ${s.length} tablet times done today`, 'The next call checks the rest.'];
}

export async function render(el, [key]) {
  const f = await api(`/family/${key}`);
  const p = f.patient, [tone, head, sub] = headline(f);
  const first = p.name.split(' ')[0];
  el.innerHTML = `<div class="page narrow family">
    <header class="rise">
      <p class="eyebrow">${esc(p.doctor)} · day ${p.day}${p.days ? ` of ${p.days}` : ''}</p>
      <h1>${esc(first)} today</h1>
      <div class="status-line tone-${tone}">${icon(tone === 'ok' ? 'check' : 'alert')}<div><b>${head}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div></div>
      <div class="fam-actions">
        ${p.phone ? `<a class="btn primary lg" href="tel:${esc(p.phone)}">${icon('phone')} Call ${esc(first)}</a>` : ''}
        ${f.can.ask ? `<button class="btn lg" id="ask">${icon('question')} Ask the doctor</button>` : ''}
        <a class="btn lg" href="#/chart/${esc(key)}">${icon('file')} Tablet chart</a>
      </div>
      ${p.phone ? `<p class="tiny muted" style="margin:6px 0 0">${esc(first)}'s number: ${esc(phone(p.phone))}</p>` : ''}
    </header>

    ${f.alerts.map(a => `<div class="alert-card is-new">${icon('alert')}<div><b>${esc(a.kind)}</b> <span class="tiny muted mono">${esc(day(a.at))} · ${esc(time(a.at))}</span>
      ${a.told ? `<p class="told" style="margin-top:6px">${esc(a.told)}</p>` : ''}<p class="small" style="margin:6px 0 0">The doctor has been told.</p></div></div>`).join('')}

    ${p.limited ? `<div class="notice">${esc(first)} asked the clinic to share only urgent alerts with family. You will still hear at once about any danger sign.</div>` : ''}

    ${f.today.slots.length ? `<section class="rise"><div class="sec-head"><h2>Today's tablets</h2></div><div class="grid">${f.today.slots.map(s => {
      const [b, label] = STATE[s.state] ?? STATE.due;
      return `<article class="glass card dose-card"><div class="dose-head"><h3>${cap(s.slot)} <span class="dose-time">${both(s.time, f.today.date)}</span></h3>${badge(s.outcome === 'family_confirmed' ? 'family_confirmed' : b, s.outcome === 'family_confirmed' ? word('family_confirmed') : label)}</div>
        <ul class="plain">${s.meds.map(m => `<li class="tab-row">${pill(m, { status: m.status === 'scheduled' ? undefined : m.status })}<div class="t"><b>${esc(cap(m.colour))} ${esc(m.shape)}, ${esc(m.name)}</b><span class="small muted">${esc(m.strength)} · ${esc(FOOD[m.food] ?? '')}</span></div>${m.status && m.status !== 'scheduled' ? badge(m.status) : ''}</li>`).join('')}</ul>
        ${s.note ? `<p class="small" style="margin:10px 0 0"><span class="muted">In ${esc(first)}'s words:</span> ${esc(s.note)}</p>` : ''}
        ${['missed', 'unclear', 'due', 'no_call'].includes(s.state) && f.can.given ? `<button class="btn soft" style="margin-top:12px;width:100%" data-given="${esc(s.slot)}">${icon('check')} I gave these tablets myself</button>` : ''}
      </article>`;
    }).join('')}</div>${!f.can.given ? `<p class="tiny muted" style="margin:8px 0 0">${esc(gap('familyGiven'))}</p>` : ''}</section>` : ''}

    ${f.week.length ? `<section class="rise"><div class="sec-head"><h2>This week</h2>${f.adherence != null ? `<span class="act small"><b>${f.adherence}%</b> of tablets taken</span>` : ''}</div>${weekStrip(f.week)}</section>` : ''}

    <section class="rise"><div class="sec-head"><h2>Questions</h2><span class="count">${f.questions.length}</span></div>
      ${f.questions.length ? `<div class="grid">${f.questions.map(q => `<div class="glass card"><p class="tiny muted" style="margin:0">${q.from === 'family' ? 'You asked' : `${esc(first)} asked`} · ${esc(day(q.at))} ${badge(q.status)}</p>
        <p style="margin:6px 0 0;font-weight:650">${esc(q.question)}</p>${q.answer ? `<p class="answer-box" style="margin-top:8px"><b>${esc(p.doctor)}:</b> ${esc(q.answer)}</p>` : ''}</div>`).join('')}</div>`
        : `<div class="empty">No questions yet. Ask the doctor anything about ${esc(first)}'s tablets; the answer reaches you and ${esc(first)}.</div>`}
    </section>

    <section class="rise"><div class="sec-head"><h2>The doctor's plan</h2></div>
      <div class="glass rows">${f.plan.map(m => `<div class="row">${pill(m)}<div class="who" style="flex:1"><b>${esc(cap(m.colour))} ${esc(m.shape)}, ${esc(m.name)}</b>
        <span class="small muted">${m.sos ? 'Only when needed' : m.times.map(cap).join(', ')} · ${esc(FOOD[m.food] ?? '')}${m.days ? ` · ${m.days} days` : ''}</span></div></div>`).join('')}</div>
      <p class="tiny muted" style="margin:8px 0 0">Only ${esc(p.doctor)} can change the tablets.${abroad ? ` Times are shown in India time and yours (${esc(myZone.split('/').pop().replace('_', ' '))}).` : ''}</p>
    </section>
  </div>`;

  el.onclick = async e => {
    const g = e.target.closest('[data-given]');
    if (g) {
      openDialog(`${dlgHead(`Mark the ${g.dataset.given} tablets as given by you?`, `Only if you saw ${esc(first)} take them, or gave them yourself. It shows as "given by guardian".`)}
        <div class="dlg-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">${icon('check')} Yes, I gave them</button></div>`, (d, close) => {
        d.querySelector('#ok').addEventListener('click', async () => { try { await api(`/family/${key}/given`, { method: 'POST', body: { slot: g.dataset.given } }); close(); toast('Marked as given by you'); render(el, [key]); } catch (err) { fail(err); } });
      });
    }
    if (e.target.closest('#ask')) {
      openDialog(`${dlgHead('Ask the doctor', `About ${esc(first)}'s tablets. The answer reaches you here and ${esc(first)} by phone.`)}
        <label class="field">Your question<textarea id="qtext" class="textarea" rows="4" placeholder="Can she take the night tablet earlier? She sleeps at 8."></textarea></label>
        <div class="dlg-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="send" disabled>Send to the doctor</button></div>`, (d, close) => {
        const t = d.querySelector('#qtext'), s = d.querySelector('#send');
        t.focus(); t.addEventListener('input', () => { s.disabled = t.value.trim().length < 3; });
        s.addEventListener('click', async () => { s.disabled = true; try { await api(`/family/${key}/question`, { method: 'POST', body: { question: t.value.trim() } }); close(); toast('Your question is with the doctor'); render(el, [key]); } catch (err) { fail(err); s.disabled = false; } });
      });
    }
  };
}
