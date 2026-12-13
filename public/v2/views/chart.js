// Printable pill chart for the fridge door (patient-materials skill): tablets drawn by colour and shape,
// a big tick under each time, the patient's language first and English second, warning signs in a red box.
import { api } from '../api.js';
import { esc, icon, pill, cap, date } from '../ui.js';

const L = {
  Tamil: { morning: 'காலை', afternoon: 'மதியம்', night: 'ராத்திரி', after: 'சாப்பிட்ட அப்புறம்', before: 'சாப்பாட்டுக்கு முன்னாடி', any: '', sos: 'தேவைப்பட்டா மட்டும்', days: 'நாள்', warn: 'இது இருந்தா உடனே ஹாஸ்பிட்டல் போங்க, இல்லனா 108-க்கு கூப்பிடுங்க', tablets: 'மாத்திரைகள்', next: 'அடுத்த விசிட்' },
  Hindi: { morning: 'सुबह', afternoon: 'दोपहर', night: 'रात', after: 'खाने के बाद', before: 'खाने से पहले', any: '', sos: 'सिर्फ़ ज़रूरत पर', days: 'दिन', warn: 'ये हो तो तुरंत अस्पताल जाएँ, या 108 पर फ़ोन करें', tablets: 'दवाइयाँ', next: 'अगली विज़िट' },
};
const EN = { morning: 'Morning', afternoon: 'Afternoon', night: 'Night', after: 'after food', before: 'before food', any: '', sos: 'Only when needed', days: 'days', warn: 'Go to hospital now, or call 108 now, if you have', tablets: 'tablets', next: 'Next visit' };
const TIME = { morning: '8:00 AM', afternoon: '2:00 PM', night: '9:00 PM' };
const SUN = {
  morning: '<svg viewBox="0 0 48 48" width="40" height="40" aria-hidden="true"><circle cx="24" cy="24" r="9" fill="#f6b73c"/><g stroke="#f6b73c" stroke-width="3" stroke-linecap="round"><path d="M24 4v6M24 38v6M4 24h6M38 24h6M10 10l4 4M34 34l4 4M10 38l4-4M34 14l4-4"/></g></svg>',
  afternoon: '<svg viewBox="0 0 48 48" width="40" height="40" aria-hidden="true"><circle cx="24" cy="20" r="11" fill="#f29a3a"/><path d="M6 36h36M12 42h24" stroke="#14202e" stroke-width="3" stroke-linecap="round"/></svg>',
  night: '<svg viewBox="0 0 48 48" width="40" height="40" aria-hidden="true"><path d="M30 6a18 18 0 1 0 12 28A15 15 0 0 1 30 6z" fill="#3b4a8c"/></svg>',
};

export async function render(el, [key]) {
  const f = await api(`/family/${key}`);
  const p = f.patient, t = L[p.language] ?? null, both = k => (t && t[k] ? `${esc(t[k])}<span class="en-sub">${esc(EN[k])}</span>` : esc(EN[k]));
  const daily = f.plan.filter(m => !m.sos && m.times?.length), sos = f.plan.filter(m => m.sos || !m.times?.length);
  const slots = ['morning', 'afternoon', 'night'].filter(s => daily.some(m => m.times.includes(s)));
  el.innerHTML = `<div class="page narrow chart-page">
    <div class="no-print toggles"><button class="btn" onclick="history.back()">${icon('back')} Back</button><button class="btn primary lg" onclick="print()" style="margin-left:auto">${icon('file')} Print the chart</button></div>
    <article class="chart">
      <header><div><h1>${esc(p.name)}${t ? ` <span class="en-sub" style="display:inline">${esc(t.tablets)}</span>` : ''}</h1><p class="muted" style="margin:2px 0 0">${esc(p.doctor)}${p.days ? ` · ${p.days} ${esc(EN.days)}` : ''}</p></div>
        <p class="small muted" style="margin:0;text-align:right">CareRing calls at every tablet time</p></header>
      <table>
        <thead><tr><th scope="col" style="text-align:left">${t ? esc(t.tablets) : 'Tablet'}</th>${slots.map(s => `<th scope="col">${SUN[s]}<span class="slot-name">${both(s)}</span><span class="mono small">${TIME[s]}</span></th>`).join('')}</tr></thead>
        <tbody>${daily.map(m => `<tr><td><div class="medcell">${pill(m, { big: true })}<div><b class="chart-name">${esc(cap(m.colour))} ${esc(m.shape)}</b><span>${esc(m.name)} ${esc(m.strength)}</span>${m.food !== 'any' ? `<span class="food">${both(m.food)}</span>` : ''}${m.days ? `<span class="small muted">${m.days} ${esc(EN.days)}</span>` : ''}</div></div></td>
          ${slots.map(s => `<td class="tick-cell">${m.times.includes(s) ? '<span class="tick" aria-label="take">✓</span>' : '<span class="no" aria-label="no">–</span>'}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
      ${sos.length ? `<div class="sos-box"><b>${both('sos')}</b>${sos.map(m => `<div class="medcell">${pill(m)}<span><b>${esc(cap(m.colour))} ${esc(m.shape)}, ${esc(m.name)}</b>${m.sos?.maxPerDay ? ` · at most ${m.sos.maxPerDay} a day` : ''}${m.sos?.reason ? ` · for ${esc(m.sos.reason)}` : ''}</span></div>`).join('')}</div>` : ''}
      ${f.warnings ? `<div class="warn-box"><b>⚠ ${t ? esc(t.warn) : esc(EN.warn)}</b><span class="en-sub">${esc(EN.warn)}: ${esc(f.warnings)}</span><p style="margin:6px 0 0;font-size:1.15em;font-weight:700">${esc(f.warnings)}</p></div>` : ''}
      ${f.advice || f.followUp ? `<p class="small" style="margin:14px 0 0">${f.advice ? `<b>Advice:</b> ${esc(f.advice)}. ` : ''}${f.followUp ? `<b>${t ? `${esc(t.next)} / ` : ''}${esc(EN.next)}:</b> ${esc(/^\d{4}-\d{2}-\d{2}$/.test(f.followUp) ? date(f.followUp) : f.followUp)}` : ''}</p>` : ''}
    </article>
  </div>`;
}
