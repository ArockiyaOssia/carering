// Reports (workflow §4.4): speak it the way you would tell a report writer; check the corrections; approve;
// the patient gets a private link and, if they are in CareRing, a call that explains the summary.
import { api } from '../api.js';
import { esc, icon, when, toast, fail, openDialog, dlgHead } from '../ui.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const TYPES = { radiology: 'Radiology report', opd: 'OPD consultation note', discharge: 'Discharge summary', lab: 'Lab / pathology report', procedure: 'Procedure / operation note', other: 'Medical report' };
const SAMPLE = 'MRI lumbar spine for Saroja, 62 year old female, with low back pain radiating to the left leg. Findings: straightening of the lumbar lordosis. At L for L five there is a diffuse disc bulge indenting the thicker sac with mild canal stenosis. L5 S1 disc desication. Impression: L4-L5 disc bulge with mild canal stenosis. Advice: physiotherapy and orthopaedic review.';

export async function render(el, [id], path, { embedded } = {}) {
  if (path === '/reports/new') return editor(el);
  if (id) return view(el, id);
  const list = await api('/reports');
  el.innerHTML = `<div class="${embedded ? 'grid' : 'page narrow'}">
    ${embedded ? `<div class="toggles" style="justify-content:space-between"><p class="small muted" style="margin:0">Dictated, checked and shared reports. Speak one the way you would tell a report writer.</p><a class="btn primary" href="#/reports/new">${icon('mic')} New report</a></div>` : `<div class="page-head rise"><div><p class="eyebrow">Under two minutes</p><h1>Reports</h1></div><a class="btn primary lg" href="#/reports/new">${icon('plus')} New report</a></div>`}
    ${list.length ? `<div class="card rows">${list.map(r => `<a class="row" href="#/reports/${esc(r.id)}"><div class="who" style="flex:1"><b>${esc(r.title)}</b><span class="small muted">${esc(r.patient?.name || 'No name')} · ${esc(when(r.at))}</span></div>${r.call ? '<span class="chip b-done">Explained on a call</span>' : '<span class="chip b-delivered">Shared</span>'}<span class="chev">${icon('chev')}</span></a>`).join('')}</div>`
      : `<div class="empty">No reports yet. Dictate one the way you would tell a report writer: CareRing puts it into the right sections, lists every word it corrected, and writes a plain summary for the patient.</div>`}
  </div>`;
}

function editor(el) {
  let draft = null, rec = null;
  el.innerHTML = `<div class="page narrow">
    <div class="page-head rise"><div><a href="#/reports" class="small backlink">${icon('back')} Home · Reports</a><h1>New report</h1></div><button class="btn" id="sample">${icon('play')} Use the demo dictation</button></div>
    <section class="card dictate">
      <div class="form-grid">
        <label class="field s2">Report type<select class="select" id="type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        <label class="field s2">Patient's mobile (optional)<input class="input" id="phone" inputmode="numeric" maxlength="10" placeholder="Links to CareRing calls"></label>
        <label class="field s2">Department<input class="input" id="dept" placeholder="Radiology"></label>
      </div>
      <div style="display:flex;gap:14px;align-items:center">
        <button class="mic" id="mic" aria-pressed="false" aria-label="Start speaking"${SR ? '' : ' disabled'}>${icon('mic')}</button>
        <p class="small muted" style="margin:0">Speak freely, numbers as you say them ("HbA1c eight point two", "L4 L5"). Or dictate into the box with Wispr Flow.</p>
      </div>
      <textarea id="dict" class="textarea" rows="5" placeholder="Speak or type here…"></textarea>
      <div class="toggles"><button class="btn primary" id="write">Write the report</button><span class="small muted" id="wnote" role="status"></span></div>
    </section>
    <div id="draft"></div>
  </div>`;
  const $ = s => el.querySelector(s);

  const drawDraft = () => {
    const r = draft;
    $('#draft').innerHTML = `
      ${r.corrections?.length || r.uncertain?.length ? `<section class="checks"><h2>${icon('alert')} Check these first</h2><ul>
        ${(r.corrections ?? []).map((c, i) => `<li>Heard “${esc(c.heard)}”, wrote <b>${esc(c.corrected)}</b>${c.why ? ` (${esc(c.why)})` : ''} <button class="link" data-undo="${i}">Undo</button></li>`).join('')}
        ${(r.uncertain ?? []).map(u => `<li>${esc(u.text)}${u.why ? ` <span class="muted">(${esc(u.why)})</span>` : ''}</li>`).join('')}</ul></section>` : ''}
      <section class="card report-edit">
        <div class="form-grid">
          <label class="field s6">Title<input class="input" data-r="title" value="${esc(r.title)}"></label>
          <label class="field s3">Patient name<input class="input" data-rp="name" value="${esc(r.patient?.name ?? '')}"></label>
          <label class="field">Age<input class="input" data-rp="age" type="number" value="${esc(r.patient?.age ?? '')}"></label>
          <label class="field s2">Sex<select class="select" data-rp="sex"><option value="">–</option><option value="F"${r.patient?.sex === 'F' ? ' selected' : ''}>Female</option><option value="M"${r.patient?.sex === 'M' ? ' selected' : ''}>Male</option></select></label>
        </div>
        ${r.sections.map((s, i) => `<label class="field">${esc(s.heading)}<textarea class="textarea" rows="${Math.min(8, 2 + Math.ceil(s.body.length / 90))}" data-sec="${i}">${esc(s.body)}</textarea></label>`).join('')}
        ${r.results?.length ? `<div class="tbl"><table class="results"><thead><tr><th>Test</th><th>Value</th><th>Unit</th><th>Normal range</th><th></th></tr></thead><tbody>${r.results.map(x => `<tr><td>${esc(x.test)}</td><td><b>${esc(x.value)}</b></td><td>${esc(x.unit)}</td><td>${esc(x.range)}</td><td>${x.flag && x.flag !== 'normal' ? `<span class="chip b-missed">${esc(x.flag)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
        <label class="field">Impression<textarea class="textarea" rows="2" data-r="impression">${esc(r.impression)}</textarea></label>
        <label class="field">Advice<textarea class="textarea" rows="2" data-r="advice">${esc(r.advice)}</textarea></label>
        <label class="field">For the patient, in plain words <span class="muted" style="font-weight:500">(you check this too; it is what the call explains)</span><textarea class="textarea" rows="3" data-r="patientSummary">${esc(r.patientSummary)}</textarea></label>
        <div class="actions"><button class="btn primary lg" id="approve">${icon('check')} Approve and share</button><span class="small muted">Adds your name and the date. The patient gets a private link by SMS.</span></div>
      </section>`;
  };

  el.oninput = e => {
    const t = e.target;
    if (!draft) return;
    if (t.dataset.r) draft[t.dataset.r] = t.value;
    if (t.dataset.rp) draft.patient = { ...draft.patient, [t.dataset.rp]: t.dataset.rp === 'age' ? Number(t.value) || '' : t.value };
    if (t.dataset.sec) draft.sections[t.dataset.sec].body = t.value;
  };
  el.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'sample') { $('#dict').value = SAMPLE; $('#type').value = 'radiology'; $('#dept').value = 'Radiology'; }
    if (b.id === 'mic') {
      if (rec) return rec.stop();
      rec = new SR(); rec.lang = 'en-IN'; rec.continuous = true; rec.interimResults = false;
      rec.onresult = ev => { for (let i = ev.resultIndex; i < ev.results.length; i++) $('#dict').value = `${$('#dict').value} ${ev.results[i][0].transcript}`.trim(); };
      rec.onend = () => { rec = null; b.setAttribute('aria-pressed', 'false'); };
      b.setAttribute('aria-pressed', 'true'); rec.start();
    }
    if (b.id === 'write') {
      if (!$('#dict').value.trim()) return toast('Speak or type the report first.', 'err');
      b.disabled = true; $('#wnote').textContent = 'Writing the report…';
      try { const r = await api('/reports/draft', { method: 'POST', body: { text: $('#dict').value.trim(), type: $('#type').value } }); draft = r.report; $('#wnote').textContent = `Written by ${r.source ?? 'CareRing'}. Check it below.`; drawDraft(); $('#draft').scrollIntoView({ behavior: 'smooth' }); } catch (err) { fail(err); $('#wnote').textContent = ''; } finally { b.disabled = false; }
    }
    if (b.dataset.undo) { // put the word the doctor actually said back
      const c = draft.corrections.splice(Number(b.dataset.undo), 1)[0];
      const back = s => s.split(c.corrected).join(c.heard);
      draft.sections.forEach(s => { s.body = back(s.body); }); draft.impression = back(draft.impression); draft.advice = back(draft.advice);
      drawDraft();
    }
    if (b.id === 'approve') {
      const phone = $('#phone').value.trim();
      if (phone && !/^[6-9]\d{9}$/.test(phone)) return toast('The mobile must be 10 digits.', 'err');
      b.disabled = true;
      try {
        const saved = await api('/reports', { method: 'POST', body: { ...draft, patient: { ...draft.patient, phone }, department: $('#dept').value.trim(), doctor: 'Dr. Meena', dictation: $('#dict').value.trim(), source: 'v2' } });
        toast('Approved and shared');
        location.hash = `#/reports/${saved.id}`;
      } catch (err) { fail(err); b.disabled = false; }
    }
  };
  return () => rec?.abort?.();
}

async function view(el, id) {
  const r = await api(`/reports/${id}`);
  el.innerHTML = `<div class="page narrow">
    <div class="no-print"><a href="#/reports" class="small backlink">${icon('back')} Reports</a></div>
    <article class="card report-doc">
      <header><div><h1 style="font-size:1.6em">${esc(r.title)}</h1><p class="muted" style="margin:4px 0 0">${esc(r.patient?.name || '')}${r.patient?.age ? `, ${esc(r.patient.age)}` : ''}${r.patient?.sex ? ` · ${r.patient.sex === 'F' ? 'female' : 'male'}` : ''}</p></div>
        <p class="small muted" style="text-align:right;margin:0">${esc(r.doctor ?? 'Dr. Meena')}${r.department ? `<br>${esc(r.department)}` : ''}<br>${esc(when(r.at))}</p></header>
      ${(r.sections ?? []).map(s => `<h3>${esc(s.heading)}</h3><p>${esc(s.body)}</p>`).join('')}
      ${r.results?.length ? `<table class="results"><thead><tr><th>Test</th><th>Value</th><th>Unit</th><th>Normal range</th></tr></thead><tbody>${r.results.map(x => `<tr${x.flag && x.flag !== 'normal' ? ' class="abn"' : ''}><td>${esc(x.test)}</td><td><b>${esc(x.value)}</b>${x.flag && x.flag !== 'normal' ? ` (${esc(x.flag)})` : ''}</td><td>${esc(x.unit)}</td><td>${esc(x.range)}</td></tr>`).join('')}</tbody></table>` : ''}
      ${r.impression ? `<h3>Impression</h3><p><b>${esc(r.impression)}</b></p>` : ''}${r.advice ? `<h3>Advice</h3><p>${esc(r.advice)}</p>` : ''}
    </article>
    ${r.patientSummary ? `<section class="card no-print"><div class="sec-head"><h2>For the patient</h2></div><p style="margin:0">${esc(r.patientSummary)}</p>
      <div class="actions">${r.call ? '<span class="chip b-done">Explained on a call</span>' : `<button class="btn primary" id="callSum">${icon('phone')} Call the patient with this summary</button>`}
      ${r.link ? `<span class="small muted">Private link: <span class="mono">${esc(r.link)}</span></span>` : ''}</div>
      ${(r.sent ?? []).length ? `<p class="tiny muted" style="margin:8px 0 0">${r.sent.map(esc).join(' · ')}</p>` : ''}</section>` : ''}
  </div>`;
  el.onclick = e => {
    if (!e.target.closest('#callSum')) return;
    let checked = null;
    openDialog(`${dlgHead('Call the patient with the summary', 'You check exactly what they will hear, then approve.')}
      <label class="field">Summary<textarea class="textarea" id="sum" rows="3">${esc(r.patientSummary)}</textarea></label>
      <div id="prev" class="preview" hidden></div>
      <div class="dlg-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Translate &amp; check</button></div>`, (d, close) => {
      const go = d.querySelector('#go'), prev = d.querySelector('#prev'), sum = d.querySelector('#sum');
      sum.addEventListener('input', () => { checked = null; prev.hidden = true; go.textContent = 'Translate & check'; });
      go.addEventListener('click', async () => {
        go.disabled = true;
        try {
          if (!checked) {
            checked = await api(`/reports/${id}/call`, { method: 'POST', body: { summary: sum.value.trim() } });
            prev.hidden = false;
            prev.innerHTML = `${checked.note ? `<p class="notice" style="margin:0">${esc(checked.note)}</p>` : ''}<span class="lbl">What they will hear (${esc(checked.lang)})</span><p style="margin:0">${esc(checked.spoken)}</p><span class="lbl">Back in English</span><p style="margin:0">${esc(checked.back)}</p>`;
            go.textContent = 'Approve & call';
          } else {
            await api(`/reports/${id}/call`, { method: 'POST', body: { approved: true, summary: sum.value.trim(), ...checked } });
            close(); toast('The summary call is on its way'); view(el, id);
          }
        } catch (err) { fail(err); } finally { go.disabled = false; }
      });
    });
  };
}
