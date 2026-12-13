// The report a patient opens from their SMS (/r/<id>): no sign-in, the link is the key.
// Plain words first for the patient, then the full report as approved, printable.
import { api } from '../api.js';
import { esc, icon, when } from '../ui.js';

const SEX = { F: 'Female', M: 'Male' };
const KIND = { radiology: 'Radiology', opd: 'OPD consultation', discharge: 'Discharge summary', lab: 'Lab / pathology', procedure: 'Procedure note', other: 'Medical report' };

export async function render(el, [id]) {
  let r;
  try { r = await api(`/reports/${id}`); } catch (e) {
    el.innerHTML = `<div class="page narrow"><div class="card placeholder">${icon('file')}<h1>Report not found</h1><p class="muted" style="margin:0">${esc(e.message || 'The link may be incomplete.')} Ask the clinic to send it again.</p></div></div>`;
    return;
  }
  document.title = `${r.title} · ${r.patient?.name || 'Patient'}`;
  const flag = f => (f === 'high' ? 'High' : f === 'low' ? 'Low' : '');
  el.innerHTML = `<div class="page narrow">
    <div class="no-print toggles" style="justify-content:space-between">
      <span class="chip b-done">${icon('check')} Final report</span>
      <span class="small muted" style="flex:1;min-width:220px">Dictated by ${esc(r.doctor)}, checked and approved before it was shared.</span>
      <button class="btn" onclick="print()">${icon('file')} Print or save as PDF</button></div>
    ${r.patientSummary ? `<section class="card plain-words"><p class="eyebrow">In simple words</p><p style="margin:0;font-size:1.12em;line-height:1.6">${esc(r.patientSummary)}</p></section>` : ''}
    <article class="card report-doc">
      <header><div><b style="font-size:1.2em" class="ink">${esc(r.department || 'Clinic')}</b><span class="small muted" style="display:block">${esc(r.doctor)}</span></div>
        <p class="small muted" style="text-align:right;margin:0">Report no. ${esc(String(r.id).slice(0, 8).toUpperCase())}<br>${esc(when(r.at))}</p></header>
      <h1 style="font-size:1.6em;margin:14px 0 10px">${esc(r.title)}</h1>
      <div class="pt-grid">
        <div><span>Patient</span>${esc(r.patient?.name || '—')}</div>
        <div><span>Age / sex</span>${esc(r.patient?.age || '—')} / ${esc(SEX[r.patient?.sex] ?? '—')}</div>
        <div><span>Referred by</span>${esc(r.doctor)}</div>
        <div><span>Report type</span>${esc(KIND[r.type] ?? 'Medical report')}</div>
      </div>
      ${(r.sections ?? []).map(s => `<h3>${esc(s.heading)}</h3><p>${esc(s.body)}</p>`).join('')}
      ${r.results?.length ? `<h3>Results</h3><div class="tbl"><table class="results"><thead><tr><th>Test</th><th>Result</th><th>Unit</th><th>Reference range</th><th></th></tr></thead><tbody>
        ${r.results.map(x => `<tr${x.flag && x.flag !== 'normal' ? ' class="abn"' : ''}><td>${esc(x.test)}</td><td><b>${esc(x.value)}</b></td><td>${esc(x.unit)}</td><td>${esc(x.range)}</td><td>${flag(x.flag)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${r.impression ? `<h3>${r.type === 'radiology' ? 'Impression' : 'Diagnosis / impression'}</h3><p><b>${esc(r.impression)}</b></p>` : ''}
      ${r.advice ? `<h3>Advice</h3><p>${esc(r.advice)}</p>` : ''}
      <footer class="sign"><div>Approved electronically<b>${esc(r.doctor)}</b>${esc(when(r.at))}</div><div class="muted small">CareRing · voice to report</div></footer>
    </article>
  </div>`;
}
