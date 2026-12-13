// Doctor settings (workflow §4.1): one narrow column, one card per topic, each with its own Save.
import { api, can, gap, apiMode } from '../api.js';
import { esc, icon, openDialog, dlgHead, toast, fail, day } from '../ui.js';
import { Mic } from '../../voice-io.js';

const SLOTS = ['morning', 'afternoon', 'night'];
const MSG = { refill: 'Refill reminder', outOfStock: 'Out of stock', missed: 'Missed tablets (to family)', courseEnd: 'Course finished' };

export async function render(el) {
  const s = await api('/settings');
  const more = can('settingsMore'), lock = more ? '' : ` disabled title="${esc(gap('settingsMore'))}"`;
  const lockNote = more ? '' : `<p class="notice small" style="margin:0">${esc(gap('settingsMore'))}</p>`;
  const card = (id, title, sub, body, save = true, locked = false) => `<section class="card settings-card" id="${id}"><div class="sec-head"><h2>${title}</h2></div>${sub ? `<p class="small muted" style="margin:-6px 0 12px">${sub}</p>` : ''}
    ${locked ? lockNote : ''}<fieldset${locked ? lock : ''} class="plainset">${body}</fieldset>${save ? `<div class="actions"><button class="btn primary" data-save="${id}"${locked ? lock : ''}>Save</button></div>` : ''}</section>`;
  const d = s.doctor ?? {};

  el.innerHTML = `<div class="page narrow settings">
    <div class="page-head rise"><div><p class="eyebrow">Once, then rarely</p><h1>Settings</h1></div></div>

    ${card('profile', 'You and your clinic', 'Shown on every prescription and report.', `<div class="form-grid">
      <label class="field s3">Name<input class="input" name="name" value="${esc(d.name ?? '')}"></label>
      <label class="field s3">Your mobile (morning summary, urgent alerts)<input class="input" name="doctorPhone" inputmode="numeric" maxlength="10" value="${esc(s.doctorPhone ?? '')}" placeholder="10 digits"></label>
      ${more ? `<label class="field s3">Qualification<input class="input" name="qualification" value="${esc(d.qualification ?? '')}"></label>
      <label class="field s3">Registration number<input class="input" name="regNo" value="${esc(d.regNo ?? '')}"></label>
      <label class="field s3">Clinic<input class="input" name="clinic" value="${esc(d.clinic ?? '')}"></label>
      <label class="field s3">Address<input class="input" name="address" value="${esc(d.address ?? '')}"></label>` : ''}</div>`)}

    ${card('intro', 'Your voice on the first call', 'Patients pick up for a voice they know. Record 5 to 15 seconds, for example: "Vanakkam, I am Dr. Meena. My clinic will call you about your tablets. Please listen carefully."', `
      <div class="toggles"><button class="btn primary" id="rec">${icon('mic')} ${s.intro ? 'Record again' : 'Record'}</button>
        ${s.intro ? `<button class="btn" id="play"${apiMode() === 'mock' ? ' disabled title="Sample data has no recording"' : ''}>${icon('play')} Play</button><button class="btn" id="delIntro">${icon('trash')} Remove</button><span class="small muted">Recorded ${esc(day(s.intro.at))}</span>` : '<span class="small muted">No recording yet.</span>'}</div>
      <p class="small muted" id="recNote" role="status" style="margin:8px 0 0"></p>`, false)}

    ${card('summary', 'Morning summary', `One SMS at ${esc(s.summary?.time ?? '07:30')}: red flags, questions waiting, and who needs you today. It goes to your mobile above.`, `
      <div class="toggles"><button class="btn" id="sendNow">${icon('phone')} Text it to me now</button></div>`, false)}

    ${card('calls', 'Calls', 'Defaults for new patients. Each patient can change their own times on a call.', `<div class="form-grid">
      <label class="field s2">Call language<select class="select" name="language">${['Tamil', 'Hindi', 'English'].map(l => `<option${s.defaults?.language === l ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      ${SLOTS.map(t => `<label class="field s2">${t[0].toUpperCase() + t.slice(1)} call<input class="input" type="time" name="t-${t}" value="${esc(s.defaults?.callTimes?.[t] ?? '')}"></label>`).join('')}
      <label class="field s3">Answer questions within (hours)<input class="input" type="number" min="1" max="48" name="replyWithinHours" value="${esc(s.replyWithinHours ?? 8)}"></label>
    </div>`, true, true)}

    ${card('instructions', 'Standing instructions', 'Rules you approve once. Calls repeat them word for word as "Dr. Meena says…"; anything else goes to you as a question.', `
      <div class="grid" id="instr">${(s.instructions ?? []).map((x, i) => instrRow(x, i)).join('') || '<div class="empty">None yet. Without one, late or doubled tablets always come to you.</div>'}</div>
      <div class="toggles" style="margin-top:10px"><button class="btn" id="addInstr" type="button">${icon('plus')} Add an instruction</button></div>`, true, true)}

    ${card('covering', 'Covering doctor', 'Gets questions that pass their promised time, and everything while you are on leave.', `<div class="form-grid">
      <label class="field s3">Name<input class="input" name="cname" value="${esc(s.covering?.name ?? '')}"></label>
      <label class="field s3">Mobile<input class="input" name="cphone" value="${esc(s.covering?.phone ?? '')}"></label></div>`, true, true)}

    ${card('messages', 'Messages you approve once', 'These go out without asking you again. {name}, {tablet}, {days}, {clinic} and similar are filled in.', `<div class="grid">
      ${Object.entries(MSG).map(([k, label]) => `<label class="field">${label}<textarea class="textarea" rows="2" name="m-${k}">${esc(s.messages?.[k] ?? '')}</textarea></label>`).join('')}</div>`, true, true)}

    ${card('pharmacies', 'Linked pharmacies', 'They receive the typed prescription.', `<label class="field">One per line<textarea class="textarea" rows="3" name="pharmacies">${esc((s.pharmacies ?? []).join('\n'))}</textarea></label>`, true, true)}
  </div>`;

  const val = n => el.querySelector(`[name="${n}"]`)?.value.trim() ?? '';
  const gather = id => ({
    profile: () => ({ doctor: { ...d, name: val('name'), ...(more && { qualification: val('qualification'), regNo: val('regNo'), clinic: val('clinic'), address: val('address') }) }, doctorPhone: val('doctorPhone') }),
    calls: () => ({ defaults: { language: val('language'), callTimes: Object.fromEntries(SLOTS.map(t => [t, val(`t-${t}`)])) }, replyWithinHours: Number(val('replyWithinHours')) || 8 }),
    instructions: () => ({ instructions: [...el.querySelectorAll('[data-instr]')].map(r => ({ id: r.dataset.instr, situation: r.querySelector('[data-k=situation]').value.trim(), says: r.querySelector('[data-k=says]').value.trim() })).filter(x => x.situation && x.says) }),
    covering: () => ({ covering: val('cname') ? { name: val('cname'), phone: val('cphone') } : null }),
    messages: () => ({ messages: Object.fromEntries(Object.keys(MSG).map(k => [k, val(`m-${k}`)])) }),
    pharmacies: () => ({ pharmacies: val('pharmacies').split('\n').map(x => x.trim()).filter(Boolean) }),
  })[id]();

  let mic = null, stop = null, timer = null;
  el.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.save) {
      if (b.dataset.save === 'profile' && val('doctorPhone') && !/^[6-9]\d{9}$/.test(val('doctorPhone'))) return toast('Your mobile must be 10 digits.', 'err');
      b.disabled = true;
      try { await api('/settings', { method: 'PUT', body: gather(b.dataset.save) }); toast('Saved'); } catch (err) { fail(err); } finally { b.disabled = false; }
    } else if (b.id === 'addInstr') {
      const box = el.querySelector('#instr'); box.querySelector('.empty')?.remove();
      box.insertAdjacentHTML('beforeend', instrRow({ id: `i${Date.now()}`, situation: '', says: '' }, box.children.length));
      box.lastElementChild.querySelector('input').focus();
    } else if (b.dataset.delinstr) b.closest('[data-instr]').remove();
    else if (b.id === 'sendNow') {
      try { const r = await api('/summary/send', { method: 'POST', body: {} }); if (r.note) { toast(r.note); return; } toast(r.status && !['failed', 'not sent'].includes(r.status) ? 'Texted to you' : `Not sent: ${r.error ?? r.status}`, r.status && !['failed', 'not sent'].includes(r.status) ? '' : 'err'); } catch (err) { fail(err); }
    } else if (b.id === 'play') new Audio(`/intro.wav?v=${Date.now()}`).play().catch(() => toast('Could not play the recording.', 'err'));
    else if (b.id === 'delIntro') {
      openDialog(`${dlgHead('Remove your voice intro?', 'First calls will start with CareRing\'s voice instead.')}<div class="dlg-foot"><button class="btn" data-close>Keep it</button><button class="btn danger" id="ok">Remove</button></div>`, (dl, close) => {
        dl.querySelector('#ok').addEventListener('click', async () => { try { await api('/intro', { method: 'DELETE' }); close(); toast('Removed'); render(el); } catch (err) { fail(err); } });
      });
    } else if (b.id === 'rec') {
      const note = el.querySelector('#recNote');
      if (stop) { // stop and save
        clearTimeout(timer);
        const wav = stop(); stop = null;
        b.classList.remove('danger'); note.textContent = 'Saving…';
        try { await api('/intro', { method: 'POST', body: wav }); toast('Saved. First calls start with your voice.'); render(el); } catch (err) { fail(err); note.textContent = ''; }
        return;
      }
      try { mic ??= new Mic(); await mic.start(); } catch (err) { return toast(`Microphone unavailable: ${err.message}`, 'err'); }
      stop = mic.record();
      b.classList.add('danger'); b.innerHTML = `${icon('check')} Stop and save`;
      note.textContent = 'Recording… speak now. It stops by itself after 15 seconds.';
      timer = setTimeout(() => stop && b.click(), 15_000);
    }
  };
  return () => { clearTimeout(timer); stop?.(); };
}

const instrRow = (x, i) => `<div class="instr" data-instr="${esc(x.id)}"><label class="field">When<input class="input" data-k="situation" value="${esc(x.situation)}" placeholder="A tablet is late, within 4 hours"></label>
  <label class="field">The call says<input class="input" data-k="says" value="${esc(x.says)}" placeholder="Take it now, then the next one at the usual time."></label>
  <button class="btn sm" type="button" data-delinstr="${i}" aria-label="Remove this instruction">${icon('trash')}</button></div>`;
