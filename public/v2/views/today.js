// Doctor's first page (workflow §4.5): notifications on top, then tabs Today / Prescriptions / Reports / Pharmacy.
// Today = what needs me, worst first. Prescriptions = new + Sent / Ongoing / Completed. Reports and Pharmacy embed
// their lists here so the doctor never leaves this page for the common work.
import { api } from '../api.js';
import { esc, icon, badge, date, day, word, ago, openDialog, dlgHead, toast, fail } from '../ui.js';
import { flagCard, questionCard, wireTriage } from './triage.js';

const TABS = [['/', 'Today', 'today'], ['/prescriptions', 'Prescriptions', 'plus'], ['/reports', 'Reports', 'file'], ['/pharmacy', 'Pharmacy', 'pillIcon']];
let sub = 'ongoing'; // Prescriptions sub-list
const tone = p => (p == null ? 'tone-none' : p >= 85 ? 'tone-good' : p >= 70 ? 'tone-warn' : 'tone-bad');
const chev = `<span class="chev">${icon('chev')}</span>`;

// Everything that should interrupt the doctor, danger first. Also used by the header bell.
export function notifications(data) {
  const out = [];
  for (const f of data.flags.filter(x => x.status !== 'handled')) out.push({ level: 'crit', icon: 'alert', at: f.raisedAt, pid: f.pid, text: `${f.patientName}: ${f.kind}`, sub: f.translation || f.quote || '' });
  for (const q of data.questions.filter(x => x.status === 'overdue')) out.push({ level: 'warn', icon: 'question', at: q.replyBy, pid: q.pid, text: `${q.patientName}: question overdue`, sub: q.translation || q.text });
  for (const m of data.attention.misses) out.push({ level: 'warn', icon: 'x', at: null, pid: m.id, text: `${m.name}: ${m.detail.toLowerCase()}`, sub: '' });
  const waiting = data.questions.filter(x => x.status === 'waiting').length;
  if (waiting) out.push({ level: 'info', icon: 'question', at: null, pid: null, text: `${waiting} question${waiting > 1 ? 's' : ''} waiting for your answer`, sub: '' });
  return out;
}
export const noteRow = n => `<a class="note-row lvl-${n.level}" href="${n.pid ? `#/patients/${esc(n.pid)}` : '#/'}">${icon(n.icon)}<span class="nt"><b>${esc(n.text)}</b>${n.sub ? `<span>${esc(n.sub)}</span>` : ''}</span>${n.at ? `<span class="tiny muted">${esc(ago(n.at))}</span>` : ''}${chev}</a>`;

function attentionList(title, items, empty, extra = () => '') {
  return `<section><div class="sec-head"><h2>${title}</h2><span class="count">${items.length}</span></div>
    ${items.length ? `<div class="card rows">${items.map(it => `<div class="row"><a href="#/patients/${esc(it.id)}" class="who" style="text-decoration:none;color:inherit;flex:1"><b>${esc(it.name)}</b><span class="small muted">${esc(it.detail)}${it.ends ? ` · ends ${esc(date(it.ends))}` : ''}</span></a>${extra(it)}</div>`).join('')}</div>` : `<div class="empty">${empty}</div>`}</section>`;
}
const rowLink = (p, inner) => `<a class="row" href="#/patients/${esc(p.id)}"><div class="who"><b>${esc(p.name)}</b><span class="small muted">${p.age} · ${esc(p.town || p.language)}</span></div>${inner}${chev}</a>`;
const sentRow = p => rowLink(p, `<div class="toggles" style="flex:1"><span class="tiny muted">${esc(day(p.approvedAt))}</span>
  ${p.delivery.sms ? badge(p.delivery.sms) : ''} ${badge(p.delivery.explainCall === 'done' ? 'done' : p.delivery.explainCall === 'unsure' ? 'not_yet' : 'booked', word(p.delivery.explainCall))}
  ${p.pharmacy ? badge(p.pharmacy.state === 'out_of_stock' ? 'missed' : 'done', `${p.pharmacy.name}: ${word(p.pharmacy.state)}`) : ''}
  ${p.guardians.map(g => badge(g.status, `${g.name}: ${word(g.status)}`)).join(' ')}</div>`);
const ongoingRow = p => rowLink(p, `<span class="small" style="width:110px">Day ${p.course.dayNo} of ${p.course.days}</span>
  <b class="${tone(p.adherence7d)}" style="width:52px">${p.adherence7d ?? '–'}%</b>
  <div class="toggles" style="flex:1">${p.lastCall ? p.lastCall.outcomes.map(o => badge(o)).join(' ') : '<span class="tiny muted">No calls yet</span>'}</div>
  <span class="tiny muted">Next call: ${p.nextCall ? `${esc(p.nextCall.when)} ${esc(p.nextCall.time)}` : 'none'}</span>`);

export async function render(el, params, path) {
  const tab = TABS.find(([p]) => p === path)?.[0] ?? '/';
  const data = await api('/dashboard');
  const { stats, flags, questions, attention, roster } = data;
  const notes = notifications(data);
  const active = roster.filter(p => p.course.status !== 'completed');
  const hour = new Date().getHours();

  el.innerHTML = `<div class="page">
    <header class="home-head rise"><p class="eyebrow">${esc(date(data.day))}</p><h1>Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, Dr. Meena</h1>
      <div class="home-actions">
        <a class="action-card primary" href="#/new"><span class="ac-ico">${icon('mic')}</span><span><b>New prescription</b><small>Speak it, check it, approve. Under a minute.</small></span></a>
        <a class="action-card" href="#/reports/new"><span class="ac-ico">${icon('file')}</span><span><b>New report</b><small>Dictate it the way you'd tell a report writer.</small></span></a>
      </div></header>

    ${notes.length ? `<section class="notes rise" aria-label="Notifications"><div class="notes-head">${icon('bell')}<b>Notifications</b><span class="count">${notes.length}</span>${data.summary?.on ? `<span class="tiny muted" style="margin-left:auto">Also texted to you at ${esc(data.summary.time)}</span>` : ''}</div>
      ${notes.slice(0, 5).map(noteRow).join('')}${notes.length > 5 ? `<p class="tiny muted" style="margin:6px 14px 10px">+${notes.length - 5} more in Today</p>` : ''}</section>`
      : `<p class="notes-clear rise">${icon('check')} Nothing urgent. No red flags, overdue questions or missed tablets.</p>`}

    <nav class="card page-tabs" aria-label="Sections">${TABS.map(([p, l, ic]) => `<a href="#${p}" aria-current="${p === tab ? 'page' : 'false'}">${icon(ic)}<span>${l}</span>${p === '/' && stats.flags + stats.questions ? `<span class="tab-count">${stats.flags + stats.questions}</span>` : ''}</a>`).join('')}</nav>
    <div id="pane" class="grid" style="gap:30px"></div>
  </div>`;
  const pane = el.querySelector('#pane');
  const refresh = () => render(el, params, path);

  if (tab === '/') {
    const openFlags = flags.filter(f => f.status !== 'handled'), openQs = questions.filter(q => ['waiting', 'overdue'].includes(q.status));
    pane.innerHTML = `
      <div class="grid g2" style="align-items:start">
        <section id="sec-flags"><div class="sec-head"><h2>Red flags</h2><span class="count">${openFlags.length}</span></div><div class="grid">${openFlags.map(f => flagCard(f)).join('') || '<div class="empty">No red flags.</div>'}</div></section>
        <section id="sec-questions"><div class="sec-head"><h2>Questions waiting</h2><span class="count">${openQs.length}</span><span class="act tiny muted">oldest first</span></div><div class="grid">${openQs.map(q => questionCard(q)).join('') || '<div class="empty">No questions waiting.</div>'}</div></section>
      </div>
      <div class="grid g3" style="align-items:start">
        ${attentionList('Repeated misses', attention.misses, 'Nobody missed two tablet times in a row or a critical medicine.')}
        ${attentionList('Unsure patients', attention.unsure, 'Everyone could say back how to take their tablets.')}
        ${attentionList('Ending soon', attention.ending, 'No long course ends this week.', it => `<span class="toggles"><button class="btn sm soft" data-renew="${esc(it.id)}" data-name="${esc(it.name)}">Renew</button><button class="btn sm" data-stop="${esc(it.id)}" data-name="${esc(it.name)}">Stop</button></span>`)}
      </div>
      ${stats.adherence7d != null ? `<p class="small muted" style="margin:0">Across your patients, <b>${stats.adherence7d}%</b> of tablets were taken in the last 7 days.</p>` : ''}`;
    wireTriage(el, { flags, questions, after: refresh });
  } else if (tab === '/prescriptions') {
    const done = roster.filter(p => p.course.status === 'completed');
    const drawSub = () => {
      const lists = { ongoing: active.map(ongoingRow), sent: [...active].sort((a, b) => b.approvedAt.localeCompare(a.approvedAt)).map(sentRow), completed: done.map(p => rowLink(p, `<span class="small" style="flex:1">${word('completed')} · ${p.course.days} days · ended ${esc(date(p.course.ends))}</span>`)) };
      pane.innerHTML = `<div class="toggles" style="justify-content:space-between">
          <div class="seg" role="group" aria-label="Prescriptions">${[['ongoing', `Ongoing (${active.length})`], ['sent', 'Sent'], ['completed', `Completed (${done.length})`]].map(([k, l]) => `<button aria-pressed="${sub === k}" data-sub="${k}">${l}</button>`).join('')}</div>
          <a class="btn primary" href="#/new">${icon('mic')} New prescription</a></div>
        <div class="card rows">${lists[sub].join('') || `<div class="empty" style="margin:12px">${sub === 'completed' ? 'No finished courses yet.' : 'No prescriptions yet. Speak your first one.'}</div>`}</div>`;
    };
    drawSub();
    pane.onclick = e => { const b = e.target.closest('[data-sub]'); if (b) { sub = b.dataset.sub; drawSub(); } };
  } else if (tab === '/reports') {
    await (await import('./reports.js')).render(pane, [], '/reports', { embedded: true });
  } else if (tab === '/pharmacy') {
    await (await import('./pharmacy.js')).render(pane, [], '/pharmacy', { embedded: true });
  }

  el.onclick = e => { // one handler per render: a refresh replaces it instead of stacking another
    const r = e.target.closest('[data-renew]'), s = e.target.closest('[data-stop]');
    if (r) renewDialog(r.dataset.renew, r.dataset.name, refresh);
    if (s) openDialog(`${dlgHead(`Stop ${s.dataset.name}'s course?`, 'Calls stop after today, and the patient and guardian are told on the next call.')}<div class="dlg-foot"><button class="btn" data-close>Keep it</button><button class="btn danger" id="ok">Stop the course</button></div>`, (d, close) => {
      d.querySelector('#ok').addEventListener('click', async () => { try { await api(`/prescriptions/${s.dataset.stop}/change`, { method: 'POST', body: { change: 'stop_all' } }); close(); toast('Course stopped'); refresh(); } catch (err) { fail(err); } });
    });
  };
}

export function renewDialog(pid, name, after) {
  openDialog(`${dlgHead(`Renew ${name}'s course`, 'Same tablets, same times. The patient, guardian and pharmacy get the update.')}
    <div class="toggles">${[30, 60, 90].map((n, i) => `<label class="chip"><input type="radio" name="days" value="${n}"${i === 0 ? ' checked' : ''}> ${n} more days</label>`).join('')}</div>
    <div class="dlg-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Renew</button></div>`, (d, close) => {
    d.querySelector('#ok').addEventListener('click', async () => {
      const days = d.querySelector('input[name=days]:checked').value;
      try { await api(`/prescriptions/${pid}/change`, { method: 'POST', body: { change: 'renew', days: Number(days) } }); close(); toast(`Renewed for ${days} more days`); after(); } catch (e) { fail(e); }
    });
  });
}
