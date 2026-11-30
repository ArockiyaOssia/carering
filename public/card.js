// Printable pill chart for a patient who can't read: each tablet drawn in its colour and shape,
// a big tick under the sun or the moon, and the warning signs. Labels in the patient's language and English.
import { COLOURS, SHAPES, SLOTS, SLOT_TIME } from './core.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const L = {
  ta: { morning: 'காலை', afternoon: 'மதியம்', night: 'ராத்திரி', after: 'சாப்பிட்ட அப்புறம்', before: 'சாப்பாட்டுக்கு முன்னாடி', days: 'நாள்', warn: 'இது இருந்தா உடனே ஹாஸ்பிட்டல் போங்க / 108', doubt: 'சந்தேகம்னா கிளினிக் நம்பருக்கு மிஸ்டு கால் குடுங்க. அவங்க திரும்ப கூப்பிடுவாங்க.' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', night: 'रात', after: 'खाने के बाद', before: 'खाने से पहले', days: 'दिन', warn: 'ये हो तो तुरंत अस्पताल जाएँ / 108', doubt: 'कोई सवाल हो तो क्लिनिक के नंबर पर मिस्ड कॉल दें। वे वापस फ़ोन करेंगे।' },
};
const CSS_COLOUR = { white: '#ffffff', yellow: '#f6d33c', pink: '#f4a3c0', red: '#d94b4b', orange: '#f29a3a', blue: '#5b8def', green: '#5fb86b', brown: '#9a6b45' };

// Tablet drawn by shape, filled with its colour (outlined so a white tablet still shows on paper).
function pill(m) {
  const fill = CSS_COLOUR[m.colour] ?? '#eeeeee', stroke = '#14202e';
  const body = {
    round: `<circle cx="35" cy="22" r="18" fill="${fill}" stroke="${stroke}" stroke-width="2"/><line x1="17" y1="22" x2="53" y2="22" stroke="${stroke}" stroke-opacity=".35"/>`,
    oval: `<ellipse cx="35" cy="22" rx="28" ry="16" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`,
    long: `<rect x="4" y="10" width="62" height="24" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`,
    capsule: `<rect x="4" y="9" width="62" height="26" rx="13" fill="${fill}" stroke="${stroke}" stroke-width="2"/><path d="M35 9v26" stroke="${stroke}" stroke-width="2"/><path d="M35 9h18a13 13 0 0 1 0 26H35z" fill="#ffffff" fill-opacity=".55"/>`,
  }[m.shape] ?? `<ellipse cx="35" cy="22" rx="24" ry="17" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`;
  return `<svg viewBox="0 0 70 44" role="img" aria-label="${esc(`${COLOURS[m.colour]?.en ?? ''} ${SHAPES[m.shape]?.en ?? ''} tablet`)}">${body}</svg>`;
}

const ICON = {
  morning: '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="9" fill="#f6b73c"/><g stroke="#f6b73c" stroke-width="3" stroke-linecap="round"><path d="M24 4v6M24 38v6M4 24h6M38 24h6M10 10l4 4M34 34l4 4M10 38l4-4M34 14l4-4"/></g></svg>',
  afternoon: '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="20" r="11" fill="#f29a3a"/><path d="M6 36h36" stroke="#14202e" stroke-width="3" stroke-linecap="round"/><path d="M12 42h24" stroke="#14202e" stroke-width="3" stroke-linecap="round"/></svg>',
  night: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M30 6a18 18 0 1 0 12 28A15 15 0 0 1 30 6z" fill="#3b4a8c"/><circle cx="12" cy="12" r="2" fill="#3b4a8c"/></svg>',
};

async function main() {
  const pid = new URLSearchParams(location.search).get('pid');
  const el = document.getElementById('card');
  let S;
  try { S = await (await fetch('/api/state')).json(); } catch { el.innerHTML = '<p class="empty">Could not load the prescription.</p>'; return; }
  const p = S.patients.find(x => x.id === pid);
  if (!p) { el.innerHTML = '<p class="empty">Patient not found. Open this from Follow-ups.</p>'; return; }
  const t = L[p.lang] ?? L.ta;
  document.title = `Pill chart · ${p.name}`;
  const slots = SLOTS.filter(s => p.plan.medicines.some(m => m.times.includes(s)));
  el.innerHTML = `
    <header>
      <div><h1>${esc(p.name)}${p.age ? `, ${esc(p.age)}` : ''}</h1><span class="sub">${esc(p.doctor)} · ${new Date(p.savedAt ?? Date.now()).toLocaleDateString()}</span></div>
      <div class="sub">CareRing calls +91 ${esc(p.phone)} at every tablet time</div>
    </header>
    <table>
      <thead><tr><th scope="col" style="text-align:left">Tablet</th>${slots.map(s => `<th scope="col" class="slot">${ICON[s]}${t[s]}<br><span class="sub">${SLOT_TIME[s]}</span></th>`).join('')}<th scope="col">${t.days} / days</th></tr></thead>
      <tbody>${p.plan.medicines.map(m => `<tr>
        <td class="med"><div class="medcell">${pill(m)}<div><span class="name">${esc(m.name)}</span> <span class="sub">${esc(m.strength)}</span>${m.food !== 'any' ? `<span class="food">${t[m.food]} · ${m.food} food</span>` : ''}</div></div></td>
        ${slots.map(s => `<td>${m.times.includes(s) ? '<span class="yes" aria-label="take">✓</span>' : '<span class="no" aria-label="no">–</span>'}</td>`).join('')}
        <td><b>${m.days || '–'}</b></td></tr>`).join('')}</tbody>
    </table>
    ${p.plan.warnings?.length ? `<div class="warn"><b>⚠ ${t.warn}</b><div>${p.plan.warnings.map(esc).join(' · ')}</div><div class="sub">Go to hospital or call 108 at once if: ${p.plan.warnings.map(esc).join(', ')}.</div></div>` : ''}
    <p class="call">${t.doubt}<br><span class="sub">Any doubt: give a missed call to the clinic number. CareRing calls back.</span></p>`;
}
main();
