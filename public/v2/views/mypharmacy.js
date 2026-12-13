// The patient's / family's Pharmacy tab: one card to show at the chemist's counter, and what was given.
import { api } from '../api.js';
import { esc, icon, pill, badge, word, cap, day, FOOD } from '../ui.js';

const howMany = m => (m.sos ? `Only when needed${m.sos.maxPerDay ? `, at most ${m.sos.maxPerDay} a day` : ''}` : `${m.qty === 0.5 ? 'Half' : m.qty ?? 1} · ${m.times.map(cap).join(', ')} · ${FOOD[m.food] ?? ''}`);
// Tablets needed for the whole course (daily tablets only), so the chemist can count the strips.
const total = m => (m.sos || !m.days ? null : Math.ceil((m.qty ?? 1) * m.times.length * m.days));

export async function render(el, [key]) {
  const f = await api(`/family/${key}`);
  const p = f.patient, first = p.name.split(' ')[0];
  el.innerHTML = `<div class="page narrow">
    <div class="page-head rise"><div><p class="eyebrow">Show this at the counter</p><h1>${esc(first)}'s tablets</h1></div>
      <a class="btn" href="#/chart/${esc(key)}">${icon('file')} Tablet chart</a></div>
    <article class="card rx-show">
      <header><div><b style="font-size:1.15em">${esc(p.name)}</b><span class="small muted" style="display:block">${esc(p.doctor)}${f.approvedAt ? ` · ${esc(day(f.approvedAt))}` : ''}${p.days ? ` · ${p.days} days` : ''}</span></div>
        ${f.pharmacy ? badge(f.pharmacy.state === 'dispensed' ? 'done' : f.pharmacy.state === 'out_of_stock' ? 'missed' : f.pharmacy.state === 'substituted' ? 'whatsapp' : 'pending', `${f.pharmacy.name}: ${word(f.pharmacy.state)}`) : ''}</header>
      <ul class="plain">${f.plan.map(m => `<li class="tab-row">${pill(m, { big: false })}<div class="t"><span class="drug">${esc(m.name)} ${esc(m.strength)}</span>
        <span class="look" style="display:block">${esc(cap(m.colour))} ${esc(m.shape)} · ${esc(howMany(m))}${m.days ? ` · ${m.days} days` : ''}${total(m) ? ` · <b>${total(m)} tablets</b>` : ''}</span>
        ${m.prescribedBrand ? `<span class="tiny" style="color:#1e4f9a;display:block">Given instead of ${esc(m.prescribedBrand)}</span>` : ''}</div>
        ${m.dispense ? badge(m.dispense === 'given' ? 'done' : m.dispense === 'substitute' ? 'whatsapp' : m.dispense === 'not_available' ? 'missed' : 'pending', word(m.dispense)) : ''}</li>`).join('')}</ul>
    </article>
    <section class="card"><div class="sec-head"><h2>At the pharmacy</h2></div>
      <ul class="tips">
        <li>${icon('check')}<span>Ask for the <b>same colour and shape</b> shown here. CareRing's calls describe each tablet by its look.</span></li>
        <li>${icon('alert')}<span>If the chemist gives a <b>different brand</b>, tell the clinic or let the next call know, so the calls describe the strip you have.</span></li>
        <li>${icon('question')}<span>If a tablet is <b>not available</b>, do not skip it: <a href="#/family/${esc(key)}">ask the doctor</a> what to take instead.</span></li>
      </ul></section>
  </div>`;
}
