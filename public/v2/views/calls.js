// Every call, as a transcript in the patient's words and in English (workflow rule 10).
import { api } from '../api.js';
import { esc, icon, badge, word, cap, when } from '../ui.js';

const OUTCOMES = ['red_flag', 'question', 'missed', 'double_dose', 'unclear', 'took_after_help', 'family_confirmed', 'took'];
const RESULTS = ['completed', 'answered_by_family', 'not_answered', 'busy_called_back', 'stopped_by_patient'];
const WHO = { agent: 'CareRing', patient: 'Patient', family: 'Family member' };
let filters = { q: '', language: '', outcome: '', result: '' };
let showTech = false;

const callRow = (c, on) => `<a class="row${on ? ' on' : ''}" href="#/calls/${esc(c.id)}" style="display:block">
  <div style="display:flex;justify-content:space-between;gap:10px"><b>${esc(c.patientName)}</b><span class="mono tiny muted">${esc(when(c.startedAt))}</span></div>
  <span class="small muted">${esc(c.language)} · ${esc(cap(c.type))} call${c.slot ? ` · ${esc(c.slot)}` : ''} · ${esc(word(c.result))}</span>
  <div class="toggles" style="margin-top:6px">${c.outcomes.map(o => badge(o)).join(' ')}</div></a>`;

async function transcript(id) {
  const c = await api(`/calls/${id}`);
  const idBadge = { patient: 'confirmed', guardian: 'family_confirmed', not_confirmed: 'unclear', someone_else: 'missed' }[c.identity]; // null: not recorded
  return `<a href="#/calls" class="small hide-lg" style="display:inline-flex;gap:6px;align-items:center;font-weight:650;text-decoration:none;margin-bottom:10px">${icon('back')} All calls</a>
    <div class="glass card"><div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;align-items:baseline">
      <a href="#/patients/${esc(c.pid)}" style="font-size:1.25em;font-weight:800;text-decoration:none" class="ink">${esc(c.patientName)}</a>
      <span class="mono tiny muted">${esc(when(c.startedAt))} IST</span></div>
      <p class="small muted" style="margin:4px 0 0">${esc(c.language)} · ${esc(cap(c.type))} call${c.slot ? ` · ${esc(c.slot)}` : ''} · attempt ${c.attempt}${c.durationS ? ` · ${Math.floor(c.durationS / 60)}m ${String(c.durationS % 60).padStart(2, '0')}s` : c.turns.length ? '' : ' · no conversation'}</p>${c.outcomeText ? `<p class="small" style="margin:4px 0 0">Result: ${esc(c.outcomeText)}</p>` : ''}
      <div class="toggles" style="margin-top:10px">${c.identity ? badge(idBadge, word(c.identity)) : ''} ${badge(c.result)} ${c.outcomes.map(o => badge(o)).join(' ')}
        <label class="check tiny" style="margin-left:auto;font-weight:600"><input type="checkbox" id="tech"${showTech ? ' checked' : ''}> Technical details</label></div></div>
    <div class="bubbles">${c.turns.length ? c.turns.map(t => `<div class="bubble ${esc(t.who)}"><span class="who">${WHO[t.who]}</span><p>${esc(t.text)}</p>${t.en ? `<p class="en">${esc(t.en)}</p>` : ''}
      ${showTech && t.intent ? `<span class="intent">${esc(t.intent)}</span>` : ''}${showTech && t.tech ? `<div class="tech">${t.tech.stt ? `<span>ears: ${esc(t.tech.stt)}</span>` : ''}<span>brain: ${esc(t.tech.llm)}</span><span>voice: ${esc(t.tech.tts)}</span><b>${t.tech.ms} ms</b></div>` : ''}</div>`).join('')
      : `<div class="empty">${c.result === 'not_answered' ? 'Nobody picked up. A call back was tried; the guardian was told after it.' : 'No conversation recorded.'}</div>`}</div>`;
}

export async function render(el, [id]) {
  const draw = async () => {
    const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
    const calls = await api(`/calls${qs ? `?${qs}` : ''}`);
    el.innerHTML = `<div class="page"><h1 class="rise${id ? ' hide-sm' : ''}">Calls</h1>
      <div class="calls-layout${id ? ' has-call' : ''}">
        <div class="call-list">
          <label class="field">Search patient<input class="input" id="q" value="${esc(filters.q)}" placeholder="Name"></label>
          <div class="filters">
            <select class="select" data-f="language" aria-label="Language"><option value="">All languages</option>${['Tamil', 'Hindi', 'English'].map(l => `<option${filters.language === l ? ' selected' : ''}>${l}</option>`).join('')}</select>
            <select class="select" data-f="outcome" aria-label="Outcome"><option value="">All outcomes</option>${OUTCOMES.map(o => `<option value="${o}"${filters.outcome === o ? ' selected' : ''}>${esc(word(o))}</option>`).join('')}</select>
            <select class="select" data-f="result" aria-label="Pick-up"><option value="">Any pick-up</option>${RESULTS.map(o => `<option value="${o}"${filters.result === o ? ' selected' : ''}>${esc(word(o))}</option>`).join('')}</select>
          </div>
          <p class="mono tiny muted">${calls.length} call${calls.length === 1 ? '' : 's'}</p>
          <div class="glass rows">${calls.map(c => callRow(c, c.id === id)).join('') || '<div class="empty" style="margin:12px">No calls match these filters.</div>'}</div>
        </div>
        <div class="call-view" id="cv">${id ? '<p class="muted">Loading…</p>' : '<div class="empty">Pick a call to read the transcript.</div>'}</div>
      </div></div>`;
    if (id) el.querySelector('#cv').innerHTML = await transcript(id);
    const q = el.querySelector('#q');
    let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => { filters.q = q.value.trim(); await draw(); const n = el.querySelector('#q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); }); // search as you type
  };
  await draw();
  el.oninput = e => {
    if (e.target.dataset.f) { filters[e.target.dataset.f] = e.target.value; draw(); }
    if (e.target.id === 'tech') { showTech = e.target.checked; transcript(id).then(h => { el.querySelector('#cv').innerHTML = h; }); }
  };
}
