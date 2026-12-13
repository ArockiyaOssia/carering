// One place for everything about one patient (workflow §4.5 "patient page").
import { api } from '../api.js';
import { esc, icon, pill, badge, word, cap, phone, date, day, time, when, FOOD, SLOTS, weekStrip, openDialog, dlgHead, toast, fail } from '../ui.js';
import { flagCard, questionCard, wireTriage } from './triage.js';
import { renewDialog } from './today.js';

const tone = p => (p == null ? 'tone-none' : p >= 85 ? 'tone-good' : p >= 70 ? 'tone-warn' : 'tone-bad');
const channel = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'Email' };

export async function render(el, [pid]) {
  const { patient: p, adherence7d, doses, flags, questions, calls, nextCall } = await api(`/patients/${pid}`);
  const meds = Object.fromEntries(p.medicines.map(m => [m.id, m]));
  const needs = [...flags.filter(f => f.status !== 'handled'), ...questions.filter(q => ['waiting', 'overdue'].includes(q.status))];
  const done = [...questions.filter(q => !['waiting', 'overdue'].includes(q.status)), ...flags.filter(f => f.status === 'handled')];
  const sos = p.medicines.filter(m => m.sos);
  const card = x => (x.kind ? flagCard(x, { onPatient: true }) : questionCard(x, { onPatient: true }));
  // The doctor thinks in drug names: lead with the name, the look the patient hears comes second.
  const tabRow = m => `<li class="tab-row">${pill(m)}<div class="t"><span class="drug">${esc(m.brand)} ${esc(m.strength)}</span>${m.critical ? ' <span class="chip b-missed">Critical</span>' : ''}
    <span class="look" style="display:block">${esc(cap(m.colour))} ${esc(m.shape)} · ${m.qty === 0.5 ? 'half' : m.qty} · ${esc(FOOD[m.food] ?? '')}${m.days ? ` · ${m.days} days` : ''}${m.dispense ? ` · ${esc(word(m.dispense))}` : ''}</span>
    ${m.prescribedBrand ? `<span class="tiny" style="color:#1e4f9a;display:block">Substitute for ${esc(m.prescribedBrand)}: calls describe this strip</span>` : ''}</div>
    <button class="btn sm" data-stopmed="${esc(m.id)}" data-name="${esc(m.brand)}" aria-label="Stop ${esc(m.brand)}">Stop</button></li>`;

  el.innerHTML = `<div class="page">
    <header class="rise">
      <a href="#/" class="small" style="display:inline-flex;gap:6px;align-items:center;font-weight:650;text-decoration:none">${icon('back')} Today</a>
      <div class="page-head" style="margin-top:8px">
        <div style="min-width:0">
          <h1>${esc(p.name)}</h1>
          <p class="muted" style="margin:4px 0 0">${[p.age, { F: 'female', M: 'male', O: 'other' }[p.gender], p.town, `speaks ${p.language}`].filter(Boolean).map(esc).join(' · ')}${p.conditions ? ` · ${esc(p.conditions)}` : ''}</p>
          <p style="margin:6px 0 0;font-weight:650">${esc(word(p.course.status))} · day ${p.course.dayNo} of ${p.course.days} · next call: ${nextCall ? `${esc(nextCall.when)} ${esc(nextCall.time)}` : 'none'}</p>
          <div class="facts">
            <span>${icon('phone')} ${esc(phone(p.phone))}${p.sharedPhoneWith.length ? ` · shared with ${p.sharedPhoneWith.map(x => `<a href="#/patients/${esc(x.id)}">${esc(x.name)}</a>`).join(', ')}` : ''}</span>
            <span>${icon('store')} ${p.pharmacy ? `${esc(p.pharmacy.name)} · ${esc(word(p.pharmacy.state))}` : 'No pharmacy'}</span>
            ${p.hearingMode ? `<span>${icon('ear')} Hearing-friendly calls</span>` : ''}
            ${p.callsOff ? `<span class="chip b-withdrawn">Calls stopped</span>` : ''}
          </div>
          <div class="toggles" style="margin-top:10px">
            ${badge(p.consent.visit ? 'confirmed' : 'not_yet', p.consent.visit ? `Agreed at visit ${day(p.consent.visit.at)}` : 'No consent at visit')}
            ${badge(p.consent.voice, `Voice consent: ${word(p.consent.voice).toLowerCase()}`)}
            ${p.consent.limits.includes('no_family_updates') ? badge('limited', 'Family gets danger alerts only') : ''}
          </div>
        </div>
        <div class="glass stat"><b class="${tone(adherence7d)}" style="font-size:30px">${adherence7d ?? '–'}%</b><span>tablets taken, 7 days</span></div>
      </div>
    </header>

    ${needs.length ? `<section class="rise"><div class="sec-head"><h2>Needs you</h2><span class="count">${needs.length}</span></div><div class="grid g2" style="align-items:start">${needs.map(card).join('')}</div></section>` : ''}

    <section class="rise"><div class="sec-head"><h2>Prescription</h2>
      <span class="act toggles"><button class="btn sm soft" id="renew">Renew</button><a class="btn sm" href="#/new?pid=${esc(p.id)}">${icon('edit')} Change by voice</a><a class="btn sm" href="#/chart/${esc(p.id)}">${icon('file')} Tablet chart</a><a class="btn sm" href="#/family/${esc(p.id)}">${icon('heart')} Family view</a></span></div>
      <div class="grid g2">${SLOTS.filter(s => p.medicines.some(m => m.times.includes(s))).map(s => `<div class="glass slot-card"><div style="display:flex;justify-content:space-between"><h3 class="ink">${cap(s)}</h3><span class="mono small muted">${esc(p.callTimes[s])}</span></div>
        <ul>${p.medicines.filter(m => m.times.includes(s)).map(tabRow).join('')}</ul></div>`).join('')}
        ${sos.length ? `<div class="glass slot-card"><div style="display:flex;justify-content:space-between"><h3 class="ink">Only when needed</h3><span class="small muted">never asked daily · weekly check</span></div>
          <ul>${sos.map(m => tabRow(m).replace('</b>', `</b><span class="small">For ${esc(m.sos.reason || 'when needed')}, at most ${m.sos.maxPerDay} a day</span>`)).join('')}</ul></div>` : ''}
      </div>
      ${p.advice || p.warnings ? `<p class="small" style="margin:12px 0 0">${p.advice ? `<b>Advice:</b> ${esc(p.advice)} &nbsp;` : ''}${p.warnings ? `<span style="color:var(--crit)"><b>Warning signs:</b> ${esc(p.warnings)}</span>` : ''}</p>` : ''}
    </section>

    <section class="rise"><div class="sec-head"><h2>Guardians</h2><span class="count">${p.guardians.length}</span></div>
      ${p.guardians.length ? `<div class="glass rows">${p.guardians.map(g => `<div class="row"><div class="who"><b>${esc(g.name)}${g.relation ? ` (${esc(g.relation)})` : ''}</b><span class="small muted">${esc(phone(g.phone))}</span></div>
        ${badge(g.status)} ${badge(g.channel === 'whatsapp' ? 'whatsapp' : 'none', `Alerts by ${channel[g.channel]}`)}
        ${g.timeZone && g.timeZone !== 'Asia/Kolkata' ? `<span class="small muted">${icon('globe')} Their time now: ${esc(time(new Date().toISOString(), g.timeZone))} (${esc(g.timeZone.split('/')[1].replace('_', ' '))})</span>` : ''}</div>`).join('')}</div>` : '<div class="empty">No guardian.</div>'}
    </section>

    <section class="rise"><div class="sec-head"><h2>Tablet calendar</h2></div>${weekStrip(doses, { linkCalls: true })}</section>

    <section class="rise"><div class="sec-head"><h2>Last 7 days</h2><span class="count">${doses.length}</span></div>
      ${doses.length ? `<div class="glass rows">${[...doses].reverse().map(d => `<div class="row"><span class="mono tiny muted" style="width:140px">${esc(date(d.date))} · ${cap(d.slot)}</span>
        <span>${d.tablets.map(t => meds[t.mid] ? pill(meds[t.mid], { status: t.status }) : '').join('')}</span>
        <span class="small" style="flex:1;min-width:180px">${d.tablets.map(t => `${esc(meds[t.mid]?.brand ?? '?')}: ${esc(word(t.status).toLowerCase())}`).join(' · ')}${d.note ? `<br><span class="tiny muted">${esc(d.note)}</span>` : ''}</span>
        ${badge(d.outcome)}${d.callId ? ` <a class="small" href="#/calls/${esc(d.callId)}">Call</a>` : ''}</div>`).join('')}</div>` : '<div class="empty">No doses recorded.</div>'}
    </section>

    <section class="rise"><div class="sec-head"><h2>Calls</h2><span class="count">${calls.length}</span></div>
      ${calls.length ? `<div class="glass rows">${calls.map(c => `<a class="row" href="#/calls/${esc(c.id)}"><span class="mono tiny muted" style="width:140px">${esc(when(c.startedAt))}</span><span class="small">${esc(cap(c.type))}${c.slot ? ` · ${esc(c.slot)}` : ''}</span>
        ${badge(c.result)} ${c.identity ? badge(c.identity === 'patient' ? 'confirmed' : c.identity === 'guardian' ? 'family_confirmed' : 'unclear', word(c.identity)) : ''}<span class="toggles" style="flex:1">${c.outcomes.map(o => badge(o)).join(' ')}</span><span class="chev">${icon('chev')}</span></a>`).join('')}</div>` : '<div class="empty">No calls yet.</div>'}
    </section>

    ${done.length ? `<section class="rise"><div class="sec-head"><h2>Answered and handled</h2><span class="count">${done.length}</span></div><div class="grid g2" style="align-items:start">${done.map(card).join('')}</div></section>` : ''}
  </div>`;

  const refresh = () => render(el, [pid]);
  wireTriage(el, { flags, questions, after: refresh });
  el.onclick = e => {
    if (e.target.closest('#renew')) renewDialog(p.id, p.name, refresh);
    const s = e.target.closest('[data-stopmed]');
    if (s) openDialog(`${dlgHead(`Stop ${s.dataset.name}?`, `Calls stop mentioning it from the next tablet time, and ${esc(p.name)} is told on the next call. The pharmacy and guardians get the update.`)}
      <div class="dlg-foot"><button class="btn" data-close>Keep it</button><button class="btn danger" id="ok">Stop ${esc(s.dataset.name)}</button></div>`, (d, close) => {
      d.querySelector('#ok').addEventListener('click', async () => { try { await api(`/prescriptions/${p.id}/change`, { method: 'POST', body: { change: 'stop', medicineId: s.dataset.stopmed } }); close(); toast(`${s.dataset.name} stopped`); refresh(); } catch (err) { fail(err); } });
    });
  };
}
