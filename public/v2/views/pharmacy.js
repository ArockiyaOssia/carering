// Pharmacy counter (workflow §7): a dense desktop list. Find the patient, mark each medicine given /
// substitute (with its colour and shape, because calls describe tablets by look) / not available.
import { api, can, gap } from '../api.js';
import { esc, icon, pill, badge, word, cap, day, phone, FOOD, COLOURS, SHAPES, openDialog, dlgHead, toast, fail } from '../ui.js';

let q = '';
export async function render(el, params, path, { embedded } = {}) {
  if (!can('pharmacy')) {
    el.innerHTML = `<div class="page narrow"><div class="card placeholder">${icon('pillIcon')}<h1>Pharmacy</h1><p class="muted" style="margin:0;max-width:56ch">${esc(gap('pharmacy'))} Until then the patient shows the SMS or the tablet chart at any chemist.</p><a class="btn" href="#/">${icon('back')} Back to Today</a></div></div>`;
    return;
  }
  const draw = async () => {
    const list = await api(`/pharmacy${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    el.querySelector('#list').innerHTML = list.map(p => `<article class="card rx">
      <div class="rx-head"><div><h2>${esc(p.name)} <span class="small muted" style="font-weight:500">${p.age} · ${esc(phone(p.phone))}</span></h2>
        <p class="small muted" style="margin:2px 0 0">${esc(p.pharmacy.name)} · approved ${esc(day(p.approvedAt))} · day ${p.course.dayNo} of ${p.course.days}</p></div>
        ${badge(p.pharmacy.state === 'dispensed' ? 'done' : p.pharmacy.state === 'out_of_stock' ? 'missed' : p.pharmacy.state === 'substituted' ? 'whatsapp' : 'pending', word(p.pharmacy.state))}
        <a class="btn sm" href="#/chart/${esc(p.id)}">${icon('file')} Tablet chart</a></div>
      <table class="rx-table"><tbody>${p.medicines.map(m => `<tr>
        <td>${pill(m)}</td><td><b>${esc(m.brand)} ${esc(m.strength)}</b><span class="small muted">${esc(cap(m.colour))} ${esc(m.shape)}${m.prescribedBrand ? ` · prescribed as ${esc(m.prescribedBrand)}` : ''}</span></td>
        <td class="small">${m.sos ? `Only when needed, up to ${m.sos.maxPerDay}/day` : `${m.qty === 0.5 ? 'Half' : m.qty} · ${m.times.map(cap).join(', ')}`} · ${esc(FOOD[m.food] ?? '')} · ${m.days} days</td>
        <td>${badge(m.dispense === 'given' ? 'done' : m.dispense === 'substitute' ? 'whatsapp' : m.dispense === 'not_available' ? 'missed' : 'pending', word(m.dispense))}</td>
        <td class="rx-acts"><button class="btn sm${m.dispense === 'given' ? ' on' : ''}" data-act="given" data-p="${esc(p.id)}" data-m="${esc(m.id)}">Given</button>
          <button class="btn sm${m.dispense === 'substitute' ? ' on' : ''}" data-act="substitute" data-p="${esc(p.id)}" data-m="${esc(m.id)}" data-name="${esc(m.brand)}" data-colour="${esc(m.colour)}" data-shape="${esc(m.shape)}">Substitute</button>
          <button class="btn sm${m.dispense === 'not_available' ? ' on' : ''}" data-act="not_available" data-p="${esc(p.id)}" data-m="${esc(m.id)}">Not available</button></td></tr>`).join('')}</tbody></table>
    </article>`).join('') || `<div class="empty">${q ? 'No prescription matches.' : 'No prescriptions waiting.'}</div>`;
  };
  el.innerHTML = `<div class="${embedded ? 'grid' : 'page'}">
    <div class="page-head${embedded ? '' : ' rise'}"><div>${embedded ? '<p class="small muted" style="margin:0">What each pharmacy has given. Mark it here when the clinic counter dispenses.</p>' : '<p class="eyebrow">Typed, straight from the doctor</p><h1>Prescriptions to dispense</h1>'}</div>
      <label class="field" style="min-width:280px">Find by name or mobile<input class="input" id="q" value="${esc(q)}" placeholder="Saroja or 90000 00168" autocomplete="off"></label></div>
    <div class="grid" id="list"></div></div>`;
  await draw();
  el.querySelector('#q').addEventListener('input', e => { q = e.target.value.trim(); draw(); });
  el.onclick = async e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const save = async body => { await api(`/pharmacy/${b.dataset.p}/${b.dataset.m}`, { method: 'PATCH', body }); toast(`${word(body.state)}`); draw(); };
    if (b.dataset.act !== 'substitute') return save({ state: b.dataset.act }).catch(fail);
    openDialog(`${dlgHead(`Substitute for ${b.dataset.name}`, 'The patient\'s calls describe tablets by their look, so enter the strip you actually gave.')}
      <div class="form-grid"><label class="field s6">Brand given<input class="input" id="brand"></label>
        <label class="field s3">Colour<select class="select" id="colour">${Object.keys(COLOURS).map(c => `<option${c === b.dataset.colour ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
        <label class="field s3">Shape<select class="select" id="shape">${SHAPES.map(c => `<option${c === b.dataset.shape ? ' selected' : ''}>${c}</option>`).join('')}</select></label></div>
      <div class="dlg-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ok" disabled>Save substitute</button></div>`, (d, close) => {
      const brand = d.querySelector('#brand'), ok = d.querySelector('#ok');
      brand.focus(); brand.addEventListener('input', () => { ok.disabled = !brand.value.trim(); });
      ok.addEventListener('click', async () => { try { await save({ state: 'substitute', brand: brand.value.trim(), colour: d.querySelector('#colour').value, shape: d.querySelector('#shape').value }); close(); } catch (err) { fail(err); } });
    });
  };
}
