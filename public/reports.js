// Reports screen: the doctor speaks a report, checks CareRing's draft (every changed word is listed and can be
// undone), approves it, and shares it: a link for the patient and the department, and for CareRing patients a
// phone call that reads a plain-language summary in Tamil or Hindi.
const DEMOS = {
  radiology: ['radiology', 'MRI lumbar spine for Saroja, 62 year old female, with low back pain radiating to the left leg. Findings: straightening of the lumbar lordosis. At L for L five there is a diffuse disc bulge with a posterior annular tear causing mild spinal canal stenosis and bilateral neural foramenal narrowing. The L4 vertebra shows mild anterolistesis, grade one. L5 S1 disc desication with no nerve root compression. Rest of the discs are normal. Impression: L4-L5 disc bulge with annular tear and mild canal stenosis. Grade one anterolisthesis of L4 over L5. Advice: physiotherapy and orthopaedic review.'],
  xray: ['radiology', 'X-ray right leg AP and lateral view for Murugan, 45 year old male, fell from a two wheeler. There is an oblique fracture of the middle third of the tibial shaft, undisplaced. The fibula is intact. No dislocation at the knee or the ankle. Soft tissue swelling noted. Impression: undisplaced oblique fracture of the mid shaft of the tibia. Advice: above knee POP cast and review after two weeks with a repeat X-ray.'],
  opd: ['opd', 'OPD note. Lakshmi, 58, female, complains of giddiness and headache for one week. Known case of type 2 diabetes melitus and hypertention on glycomed 500 twice daily and telmisartin 40 once daily. On examination BP 160 by 100, pulse 88, random blood sugar 240. CVS and RS normal. Diagnosis: uncontrolled hypertension with type 2 diabetes. Plan: increase Telma to 80 mg once daily, continue Glycomet, add Amlong 5 at night. Check HbA1c and serum creatinin. Review after one week.'],
  lab: ['lab', 'Blood test report for Ravi, 50, male. Haemoglobin 10.2 grams per dL, reference 13 to 17, low. Total leucocyte count 11,500 per cubic mm, reference 4,000 to 11,000, high. Platelet count 2.1 lakh, normal. HbA1c 8.4 percent, high. Serum creatinine 1.1 mg per dL, normal. Remarks: mild anaemia and poorly controlled diabetes, correlate clinically.'],
  discharge: ['discharge', 'Discharge summary. Kamala, 67, female, admitted on 8th December with fever and breathlessness for three days. Diagnosis: community acquired pneumonia of the right lower lobe, with type 2 diabetes. Treated with IV ceftriaxone and azithromycin, nebulisation and insulin. Improved, afebrile for 48 hours, saturation 97 percent on room air. Discharged on 13th December in stable condition on Augmentin 625 twice daily for five days and Glycomet 500 twice daily. Review in OPD after one week with a chest X-ray.'],
};

export function initReports({ $, esc, note, post, when, cfg, state, mic, ensureMic, transcribe, SR }) {
  let kind = 'auto', draft = null, shared = null, dictating = false, stop = () => {};
  const fields = ['#rSections', '#rImpression', '#rAdvice'];

  $('#repKinds').onclick = e => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    kind = b.dataset.kind;
    for (const x of $('#repKinds').children) x.setAttribute('aria-checked', String(x === b));
  };
  const pickKind = k => $('#repKinds').querySelector(`[data-kind="${k}"]`)?.click();

  // ----- dictation: Sarvam phrase by phrase, else the browser's recogniser; Wispr Flow types into the box -----
  const append = t => { if (t) { const box = $('#repText'); box.value = `${box.value} ${t}`.trim(); box.scrollTop = box.scrollHeight; } };
  const setDictating = on => {
    dictating = on;
    $('#repMic').setAttribute('aria-pressed', String(on));
    $('#repMicHint').textContent = on ? 'Listening… speak the whole report, then tap again.' : 'Tap the mic and speak. Or click the box and dictate with Wispr Flow.';
  };
  $('#repMic').onclick = async () => {
    if (dictating) return stop();
    if (cfg().stt && await ensureMic()) {
      setDictating(true);
      let cancel = () => {}, stopped = false;
      stop = () => { stopped = true; if (!mic.endNow()) cancel(); };
      while (!stopped) {
        const heard = await new Promise(res => { cancel = mic.listen({ timeoutMs: 120000, onEnd: res }); });
        if (heard) try { append(await transcribe(heard.wav, 'en', { ctx: kind })); } catch (e) { note('#repNote', `Speech-to-text failed: ${e.message}`, 'warn'); }
      }
      setDictating(false);
      if ($('#repText').value.trim()) make();
      return;
    }
    if (!SR) return note('#repNote', 'No speech recognition in this browser. Dictate with Wispr Flow into the box, or type.', 'warn');
    const rec = new SR();
    rec.lang = 'en-IN'; rec.continuous = true; rec.interimResults = false;
    rec.onresult = e => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) append(e.results[i][0].transcript); };
    rec.onend = () => { setDictating(false); if ($('#repText').value.trim()) make(); };
    stop = () => rec.stop();
    setDictating(true);
    rec.start();
  };
  document.querySelector('#view-reports').addEventListener('click', e => {
    const d = e.target.closest('[data-demo]');
    if (!d) return;
    const [k, text] = DEMOS[d.dataset.demo];
    pickKind(k);
    $('#repText').value = text;
    make();
  });

  // ----- the draft -----
  $('#repMake').onclick = () => make();
  async function make() {
    const text = $('#repText').value.trim();
    if (!text) return note('#repNote', 'Speak or type the report first.', 'warn');
    $('#repMake').disabled = true;
    note('#repNote', cfg().llm ? `Writing the report with ${cfg().llm}…` : 'Laying out the report…');
    try {
      const r = await post('/api/reports/draft', { text, type: kind });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      draft = { ...j.report, suggestions: j.suggestions, dictation: j.dictation };
      fill();
      note('#repNote', j.report.source === 'offline rules' ? 'AI unavailable: the dictation is laid out as findings. Edit it below.' : `Written by ${j.report.source}. Check it below.`, j.report.source === 'offline rules' ? 'warn' : 'ok');
    } catch (e) { note('#repNote', `Could not write the report: ${e.message}`, 'warn'); }
    $('#repMake').disabled = false;
  }

  const grow = el => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; };
  const section = (s = { heading: '', body: '' }) => `<div class="rsec"><div class="rsec-head"><input value="${esc(s.heading)}" placeholder="Section" aria-label="Section heading"><button type="button" class="link small" data-del aria-label="Remove section">remove</button></div><textarea rows="2" aria-label="${esc(s.heading || 'Section')}">${esc(s.body)}</textarea></div>`;
  function fill() {
    const d = draft;
    $('#rTitle').value = d.title;
    $('#rType').value = d.type;
    $('#rDept').value ||= { radiology: 'Radiology', lab: 'Pathology', discharge: 'General Medicine', opd: 'OPD' }[d.type] ?? '';
    $('#rName').value = d.patient.name; $('#rAge').value = d.patient.age; $('#rSex').value = d.patient.sex;
    $('#rSections').innerHTML = d.sections.map(section).join('');
    $('#rResults').innerHTML = d.results.length ? `<table class="rres"><thead><tr><th>Test</th><th>Result</th><th>Unit</th><th>Reference</th><th>Flag</th></tr></thead><tbody>${d.results.map(x => `<tr>${['test', 'value', 'unit', 'range'].map(k => `<td><input data-k="${k}" value="${esc(x[k])}" aria-label="${k}"></td>`).join('')}<td><select data-k="flag" aria-label="flag">${['', 'normal', 'high', 'low'].map(f => `<option${f === x.flag ? ' selected' : ''}>${f}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>` : '';
    $('#rImpression').value = d.impression; $('#rAdvice').value = d.advice;
    $('#rSummary').value = d.patientSummary;
    $('#rDoctor').value ||= state().settings?.doctorName || 'Dr. Meena';
    renderFixes();
    $('#rUnsureCard').hidden = !d.uncertain.length;
    $('#rUnsure').innerHTML = d.uncertain.map(u => `<li><b>${esc(u.text)}</b><small>${esc(u.why)}</small></li>`).join('');
    $('#repDraft').hidden = false; $('#repShared').hidden = true;
    document.querySelectorAll('#repDraft textarea').forEach(grow);
    note('#rNote', '');
    $('#repDraft').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('#repDraft').addEventListener('input', e => { if (e.target.tagName === 'TEXTAREA') grow(e.target); });
  $('#rAddSec').onclick = () => { $('#rSections').insertAdjacentHTML('beforeend', section()); $('#rSections').lastElementChild.querySelector('input').focus(); };
  $('#rSections').addEventListener('click', e => { if (e.target.closest('[data-del]')) e.target.closest('.rsec').remove(); });

  // Every word the AI or the word list changed, with undo; close matches still in the text as "did you mean".
  const texts = () => [...document.querySelectorAll('#rSections textarea, #rImpression, #rAdvice')];
  const swap = (from, to) => {
    const re = new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
    let n = 0;
    for (const el of texts()) el.value = el.value.replace(re, () => { n++; return to; });
    return n;
  };
  function renderFixes() {
    const d = draft;
    $('#rFixes').innerHTML = d.corrections.map((c, i) => `<li class="${c.undone ? 'undone' : ''}"><s>${esc(c.heard)}</s> → <ins>${esc(c.corrected)}</ins><button type="button" class="tiny ghost" data-fix="${i}">${c.undone ? 'Redo' : 'Undo'}</button>${c.why ? `<small>${esc(c.why)}</small>` : ''}</li>`).join('') || '<li class="sub">No words changed.</li>';
    const all = texts().map(el => el.value).join('\n').toLowerCase();
    const maybe = (d.suggestions ?? []).filter(s => all.includes(s.heard.toLowerCase()) && !d.corrections.some(c => c.heard.toLowerCase() === s.heard.toLowerCase()));
    $('#rMaybe').innerHTML = maybe.length ? `<p class="sub small">From the medical word list, did you mean:</p>${maybe.map((s, i) => `<button type="button" class="chip" data-maybe="${i}" title="${esc(s.kind)}">${esc(s.heard)} → <b>${esc(s.suggestion)}</b></button>`).join('')}` : '';
    $('#rMaybe').onclick = e => {
      const b = e.target.closest('[data-maybe]');
      if (!b) return;
      const s = maybe[Number(b.dataset.maybe)];
      if (swap(s.heard, s.suggestion)) d.corrections.push({ heard: s.heard, corrected: s.suggestion, why: `from the medical word list (${s.kind})` });
      renderFixes();
    };
  }
  $('#rFixes').onclick = e => {
    const b = e.target.closest('[data-fix]');
    if (!b) return;
    const c = draft.corrections[Number(b.dataset.fix)];
    if (c.undone ? swap(c.heard, c.corrected) : swap(c.corrected, c.heard)) c.undone = !c.undone;
    else note('#rNote', `"${c.undone ? c.heard : c.corrected}" is no longer in the text; edit it by hand.`, 'warn');
    renderFixes();
  };

  // ----- approve & share -----
  $('#rApprove').onclick = async () => {
    const report = {
      type: $('#rType').value, title: $('#rTitle').value.trim(),
      patient: { name: $('#rName').value.trim(), age: $('#rAge').value, sex: $('#rSex').value, phone: $('#rPhone').value.trim() },
      sections: [...document.querySelectorAll('#rSections .rsec')].map(x => ({ heading: x.querySelector('input').value.trim(), body: x.querySelector('textarea').value.trim() })),
      results: [...document.querySelectorAll('#rResults tbody tr')].map(tr => Object.fromEntries([...tr.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value.trim()]))),
      impression: $('#rImpression').value.trim(), advice: $('#rAdvice').value.trim(), patientSummary: $('#rSummary').value.trim(),
      corrections: draft.corrections.filter(c => !c.undone), uncertain: draft.uncertain,
      doctor: $('#rDoctor').value.trim(), department: $('#rDept').value.trim(), dictation: draft.dictation, source: draft.source,
    };
    if (draft.uncertain.length && !$('#rApprove').dataset.sure) {
      $('#rApprove').dataset.sure = '1';
      return note('#rNote', `${draft.uncertain.length} thing(s) under "Please check". Press Approve again once you have checked them.`, 'warn');
    }
    $('#rApprove').disabled = true;
    try {
      const r = await post('/api/reports', report);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      shared = { ...j, report };
      showShared();
    } catch (e) { note('#rNote', `Not shared: ${e.message}`, 'warn'); }
    $('#rApprove').disabled = false;
    delete $('#rApprove').dataset.sure;
  };

  const LANG = { ta: 'Tamil', hi: 'Hindi', en: 'English' };
  function showShared() {
    const { id, link, sms, pid, report } = shared;
    $('#rLink').value = link.startsWith('http://localhost') ? `${location.origin}/r/${id}` : link;
    $('#rOpen').href = `/r/${id}`;
    const ok = s => !['failed', 'not sent'].includes(s.status);
    $('#rSent').innerHTML = [
      `<li><span class="tag passed">saved</span> ${esc(report.title)} for ${esc(report.patient.name || 'the patient')}${report.department ? `, shared with ${esc(report.department)}` : ''}</li>`,
      ...sms.map(s => `<li><span class="tag ${ok(s) ? 'sent' : 'failed'}">SMS ${esc(s.status)}</span> link to +91 ${esc(s.to)}${s.error ? ` <small>${esc(s.error)}</small>` : ''}</li>`),
      sms.length ? '' : '<li class="empty">No mobile given, so no SMS: copy the link above to share it.</li>',
    ].join('');
    const p = pid && state().patients.find(x => x.id === pid);
    $('#rCallBox').innerHTML = p
      ? `<b>Phone ${esc(p.name)} the summary in ${LANG[p.lang]}</b><p class="sub small">CareRing translates your summary word for word, you check it, then it calls and takes any doubts.</p><textarea id="rCallText" rows="3">${esc(report.patientSummary)}</textarea><div id="rSaid"></div><div class="row"><button id="rCallBtn" class="primary">Translate &amp; check</button><span id="rCallNote" class="note" role="status"></span></div>`
      : '<p class="sub small">Report calls go to CareRing patients: give the mobile number of a patient already in Follow-ups to phone them the summary.</p>';
    $('#repDraft').hidden = true; $('#repShared').hidden = false;
    $('#repShared').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  $('#rCopy').onclick = async () => { try { await navigator.clipboard.writeText($('#rLink').value); $('#rCopy').textContent = 'Copied'; } catch { $('#rLink').select(); } setTimeout(() => { $('#rCopy').textContent = 'Copy link'; }, 1500); };
  $('#rCallBox').addEventListener('click', async e => {
    if (e.target.id !== 'rCallBtn') return;
    const b = e.target, summary = $('#rCallText').value.trim(), said = b.dataset.said ? JSON.parse(b.dataset.said) : null;
    if (!summary) return note('#rCallNote', 'Write the summary first.', 'warn');
    b.disabled = true;
    try {
      const r = await post(`/api/reports/${shared.id}/call`, said ? { approved: true, summary, said } : { summary });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      if (!said) {
        $('#rSaid').innerHTML = `<div class="said" lang="${esc(j.said.lang)}">${esc(j.said.text)}${j.said.lang !== 'en' ? `<small>Back in English: ${esc(j.said.en)}</small>` : j.said.source === 'none' ? '<small>The patient speaks English: no translation needed.</small>' : '<small>Translation unavailable: the call will speak English.</small>'}</div>`;
        b.dataset.said = JSON.stringify(j.said);
        b.textContent = 'Approve & call';
        note('#rCallNote', 'This is exactly what the patient will hear.');
      } else {
        b.hidden = true;
        note('#rCallNote', `Calling ${cfg().phone ? 'now' : 'in the browser simulation (see Follow-ups)'}.`, 'ok');
      }
    } catch (err) { note('#rCallNote', err.message, 'warn'); }
    b.disabled = false;
  });
  $('#rCallBox').addEventListener('input', e => { if (e.target.id === 'rCallText') { const b = $('#rCallBtn'); delete b.dataset.said; b.textContent = 'Translate & check'; $('#rSaid').innerHTML = ''; } });
  $('#rNew').onclick = () => {
    $('#repText').value = ''; $('#rPhone').value = ''; $('#rDept').value = ''; draft = null; shared = null;
    $('#repShared').hidden = true; $('#repDraft').hidden = true; note('#repNote', '');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const KIND = { radiology: 'Radiology', opd: 'OPD', discharge: 'Discharge', lab: 'Lab', procedure: 'Procedure', other: 'Report' };
  return function render() {
    const list = state().reports ?? [];
    $('#repList').innerHTML = list.map(r => `<li><span class="tag">${esc(KIND[r.type] ?? 'Report')}</span><b>${esc(r.title)}</b> · ${esc(r.patient || 'patient')}${r.department ? ` · ${esc(r.department)}` : ''} <small>${esc(r.doctor)} · ${when(r.at)}${r.call ? ' · phoned' : ''}</small><a class="tiny ghost btnlink" href="/r/${esc(r.id)}" target="_blank" rel="noopener">Open</a></li>`).join('') || '<li class="empty">No reports yet. Try a demo above.</li>';
  };
}
