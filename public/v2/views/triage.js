// Red-flag and question cards (doctor's Today and the patient page), the "mark handled" note
// dialog, and the answer dialog: speak or type, translate, check the back-translation, approve.
import { api, can, gap } from '../api.js';
import { esc, icon, badge, when, inHours, openDialog, dlgHead, toast, fail } from '../ui.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const LANGS = ['Tamil', 'Hindi', 'English'];

// onPatient: the card sits on that patient's own page, so it does not repeat their name.
export function flagCard(f, { onPatient } = {}) {
  const open = f.status !== 'handled';
  return `<article class="alert-card${open ? (f.status === 'new' ? ' is-new' : '') : ' done'}" data-flag="${esc(f.id)}">
    ${icon('alert')}
    <div style="min-width:0">
      <div class="meta">${onPatient ? '' : `<a href="#/patients/${esc(f.pid)}"><b>${esc(f.patientName)}</b></a>`}<span class="kind">${esc(f.kind)}</span><span class="mono tiny muted">${esc(when(f.raisedAt))}</span>${badge(f.status)}</div>
      ${f.quote ? `<p class="said">“${esc(f.quote)}”</p>` : ''}${f.translation ? `<p class="en">${esc(f.translation)}</p>` : ''}
      ${f.toldPatient ? `<p class="told"><b>CareRing:</b> ${esc(f.toldPatient)}</p>` : ''}
      ${f.note ? `<p class="told"><b>Your note:</b> ${esc(f.note)}</p>` : ''}
      <div class="actions">
        ${f.callId ? `<a class="btn sm" href="#/calls/${esc(f.callId)}">${icon('play')} View call</a>` : ''}
        ${open && can('handleFlags') ? `<button class="btn sm" data-handle="${esc(f.id)}">${icon('check')} Mark handled</button>` : ''}
        ${open && !can('handleFlags') ? `<span class="tiny muted">${esc(gap('handleFlags'))}</span>` : ''}
      </div>
    </div></article>`;
}

export function questionCard(q, { onPatient } = {}) {
  const waiting = ['waiting', 'overdue'].includes(q.status);
  return `<article class="alert-card q${waiting ? (q.status === 'overdue' ? ' is-overdue' : '') : ' done'}" data-question="${esc(q.id)}">
    ${icon('question')}
    <div style="min-width:0">
      <div class="meta">${onPatient ? '' : `<a href="#/patients/${esc(q.pid)}"><b>${esc(q.patientName)}</b></a>`}<span class="kind">${q.askedBy === 'guardian' ? 'From guardian' : esc(q.language)}</span>
        <span class="mono tiny muted">${esc(when(q.askedAt))}</span>${badge(q.status)}${q.assignedTo === 'covering' && waiting ? badge('covering', 'With covering doctor') : ''}</div>
      <p class="said">${esc(q.text)}</p>${q.translation ? `<p class="en">${esc(q.translation)}</p>` : ''}
      ${waiting ? `<p class="tiny ${q.status === 'overdue' ? 'tone-warn' : 'muted'}" style="margin:6px 0 0">Promised an answer by ${esc(when(q.replyBy))}${q.status === 'overdue' ? ` · ${esc(inHours(q.replyBy).replace(' overdue', ' late'))}` : ''}</p>` : ''}
      ${q.answer ? `<div class="answer-box"><b>You said:</b> ${esc(q.answer.doctorText)}${q.answer.lang !== 'English' ? `<br><span class="muted">Patient heard (${esc(q.answer.lang)}): ${esc(q.answer.spoken)}</span>` : ''}</div>` : ''}
      <div class="actions">
        ${waiting ? `<button class="btn sm primary" data-answer="${esc(q.id)}">${icon('mic')} Answer</button>` : ''}
        ${q.callId ? `<a class="btn sm" href="#/calls/${esc(q.callId)}">${icon('play')} View call</a>` : ''}
      </div>
    </div></article>`;
}

// Wire both card kinds inside `root`. find(id) returns the flag/question object; after() refreshes the page.
export function wireTriage(root, { flags, questions, after }) {
  root.removeEventListener('click', root._triage); // a page re-render must not stack handlers
  root._triage = e => {
    const h = e.target.closest('[data-handle]'), a = e.target.closest('[data-answer]');
    if (h) handleDialog(flags.find(f => f.id === h.dataset.handle), after);
    if (a) answerDialog(questions.find(q => q.id === a.dataset.answer), after);
  };
  root.addEventListener('click', root._triage);
}

function handleDialog(f, after) {
  openDialog(`${dlgHead(`Mark ${f.patientName}'s ${f.kind.toLowerCase()} handled`, 'A note is required: it stays on the patient page and in the alert history.')}
    <label class="field">What you did<textarea id="note" class="textarea" rows="3" placeholder="Called her; she is at Rajaji Hospital with her neighbour."></textarea></label>
    <div class="dlg-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="save" disabled>${icon('check')} Mark handled</button></div>`, (d, close) => {
    const note = d.querySelector('#note'), save = d.querySelector('#save');
    note.focus();
    note.addEventListener('input', () => { save.disabled = !note.value.trim(); });
    save.addEventListener('click', async () => {
      save.disabled = true;
      try { await api(`/flags/${f.id}/handle`, { method: 'POST', body: { note: note.value } }); close(); toast('Marked handled'); after(); } catch (e) { fail(e); save.disabled = false; }
    });
  });
}

// Workflow §4.6: the doctor answers in their own words; CareRing translates; the doctor checks the
// English back-translation of exactly what the patient will hear; only then is the call back queued.
export async function answerDialog(q, after) {
  const saved = await api('/saved-answers').catch(() => []);
  let checked = null;
  openDialog(`${dlgHead(`Answer ${q.patientName}`, `${esc(q.text)}${q.translation ? `<br>${esc(q.translation)}` : ''}`)}
    <label class="field">Your answer, in your own words
      <textarea id="ans" class="textarea" rows="3" placeholder="No, keep taking it every day. We will check your sugar at the next visit."></textarea></label>
    <div class="toggles">${SR ? `<button class="btn sm" id="speak" aria-pressed="false">${icon('mic')} Speak</button>` : '<span class="tiny muted">Dictate into the box with Wispr Flow.</span>'}
      ${saved.length ? `<span class="tiny muted" style="margin-left:6px" title="${esc(gap('savedAnswers'))}">Saved answers:</span><span class="saved">${saved.map(s => `<button class="chip" data-saved="${esc(s.id)}">${esc(s.title)}</button>`).join('')}</span>` : ''}</div>
    <div class="toggles">${can('answerLanguage') ? `<span class="small muted">Call back in</span><select id="lang" class="select" style="width:auto">${LANGS.map(l => `<option${l === q.language ? ' selected' : ''}>${l}</option>`).join('')}</select>` : `<span class="small muted">${esc(gap('answerLanguage'))}</span><input type="hidden" id="lang" value="${esc(q.language)}">`}
      <label class="check small" style="margin-left:auto"><input type="checkbox" id="keep"> Save as a reusable answer</label></div>
    <div id="preview" class="preview" hidden></div>
    <div class="dlg-foot">
      <button class="btn" data-act="visit">Ask them to visit</button><button class="btn" data-act="doctor_calls">${icon('phone')} I'll call them myself</button>
      <button class="btn primary" id="go" disabled>Translate &amp; check</button>
    </div>`, (d, close) => {
    const ans = d.querySelector('#ans'), go = d.querySelector('#go'), lang = d.querySelector('#lang'), prev = d.querySelector('#preview');
    const reset = () => { checked = null; prev.hidden = true; go.textContent = 'Translate & check'; go.disabled = !ans.value.trim(); };
    ans.addEventListener('input', reset); lang.addEventListener('change', reset);
    ans.focus();
    d.querySelectorAll('[data-saved]').forEach(b => b.addEventListener('click', () => { ans.value = saved.find(s => s.id === b.dataset.saved).text; reset(); }));
    d.querySelector('#speak')?.addEventListener('click', e => {
      const b = e.currentTarget, r = new SR();
      r.lang = 'en-IN'; r.interimResults = false;
      b.setAttribute('aria-pressed', 'true');
      r.onresult = ev => { ans.value = `${ans.value} ${ev.results[0][0].transcript}`.trim(); reset(); };
      r.onend = () => b.setAttribute('aria-pressed', 'false');
      r.start();
    });
    d.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', async () => {
      try { await api(`/questions/${q.id}/answer`, { method: 'POST', body: { action: b.dataset.act } }); close(); toast(b.dataset.act === 'visit' ? 'The patient will be asked to visit' : 'Marked: you will call them'); after(); } catch (e) { fail(e); }
    }));
    go.addEventListener('click', async () => {
      go.disabled = true;
      try {
        if (!checked) {
          go.textContent = 'Translating…';
          const r = await api(`/questions/${q.id}/translate`, { method: 'POST', body: { text: ans.value.trim(), lang: lang.value } });
          checked = { ...r, lang: r.lang ?? lang.value, doctorText: ans.value.trim() }; // the language the server actually used
          prev.hidden = false;
          prev.innerHTML = `${r.note ? `<p class="notice" style="margin:0">${esc(r.note)}</p>` : ''}<span class="lbl">What ${esc(q.patientName)} will hear (${esc(checked.lang)})</span><p style="margin:0;font-size:1.05em">${esc(r.spoken)}</p>
            <span class="lbl">Back in English, word for word</span><p style="margin:0">${esc(r.back)}</p><p class="tiny muted" style="margin:0">Check nothing was added or changed. Edit your answer to translate again.</p>`;
          go.textContent = 'Approve & call back';
          go.disabled = false;
          return;
        }
        await api(`/questions/${q.id}/answer`, { method: 'POST', body: checked });
        if (d.querySelector('#keep').checked) await api('/saved-answers', { method: 'POST', body: { title: checked.doctorText.slice(0, 32), text: checked.doctorText } });
        close(); toast(`Approved. ${q.patientName} gets a call back in ${checked.lang}.`); after();
      } catch (e) { fail(e); go.disabled = false; go.textContent = checked ? 'Approve & call back' : 'Translate & check'; }
    });
  });
}
