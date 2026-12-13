// CareRing v2 shell: landing page, separate doctor and patient sign-in, and a shell per role.
//   signed out  -> landing (#/), #/login/doctor, #/login/patient
//   doctor      -> first page with tabs Today / Prescriptions / Reports / Pharmacy, a notification bell, Calls, Settings
//   patient     -> Today (their family view) / Tablet chart / Pharmacy, for their own patient only
// A guardian's private link /family/<token> signs them in to that patient automatically.
import { esc, icon, $, fail } from './ui.js';
import { api, apiMode } from './api.js';
import { resetMock } from './mock.js';
import { session, signIn, signOut } from './session.js';

const PUBLIC = [
  [/^\/$/, () => import('./views/landing.js')],
  [/^\/login\/(doctor|patient)$/, () => import('./views/login.js')],
];
const DOCTOR = [
  [/^\/(?:prescriptions|reports|pharmacy)?$/, () => import('./views/today.js')],
  [/^\/new$/, () => import('./views/newrx.js')],
  [/^\/patients\/([\w~-]+)$/, () => import('./views/patient.js')],
  [/^\/calls(?:\/([\w-]+))?$/, () => import('./views/calls.js')],
  [/^\/reports\/(new|[\w-]+)$/, () => import('./views/reports.js')],
  [/^\/settings$/, () => import('./views/settings.js')],
  [/^\/family\/([\w-]+)$/, () => import('./views/family.js')], // preview what the family sees
  [/^\/chart\/([\w-]+)$/, () => import('./views/chart.js')],
];
const PATIENT = key => [ // the key is captured so the view gets it as its first parameter
  [new RegExp(`^/family/(${key})$`), () => import('./views/family.js')],
  [new RegExp(`^/chart/(${key})$`), () => import('./views/chart.js')],
  [new RegExp(`^/mypharmacy/(${key})$`), () => import('./views/mypharmacy.js')],
];
const DOC_NAV = [
  ['#/', 'Home', 'today', p => ['/', '/prescriptions', '/reports', '/pharmacy'].includes(p) || p.startsWith('/patients') || p.startsWith('/reports/')],
  ['#/new', 'New prescription', 'mic', p => p === '/new', 'New'],
  ['#/calls', 'Calls', 'phone', p => p.startsWith('/calls')],
  ['#/settings', 'Settings', 'settings', p => p.startsWith('/settings')],
];

const familyLink = location.pathname.match(/^\/family\/([\w-]{20,40})\/?$/)?.[1];
const reportLink = location.pathname.match(/^\/r\/([\w-]{16})\/?$/)?.[1]; // a patient's report from their SMS: no sign-in
if (familyLink) signIn({ role: 'patient', key: familyLink, name: '' }); // the link is the sign-in

const sizeKey = role => `carering.v2.size.${role}`;
const getSize = role => { try { return localStorage.getItem(sizeKey(role)) || (role === 'patient' ? 'large' : 'normal'); } catch { return 'normal'; } };
const setSize = (role, s) => { try { localStorage.setItem(sizeKey(role), s); } catch { /* not kept */ } };
const textSize = size => `<div class="seg" role="group" aria-label="Text size">${[['normal', 13], ['large', 15], ['xl', 17]].map(([s, px]) => `<button data-size="${s}" aria-pressed="${size === s}" aria-label="Text size ${s}" style="font-size:${px}px">A</button>`).join('')}</div>`;
const sample = () => (apiMode() === 'mock' ? '<span class="sample" title="Every patient, call and transcript here is made up. Nothing is called or sent. Add ?api=live to the address to use the real server.">Sample</span>' : '');

let cleanup = null;

function shell(path, who) {
  const app = $('#app'), role = who?.role ?? 'public';
  app.className = `app-bg theme-${role === 'patient' ? 'family' : 'doctor'}${role === 'doctor' ? ' with-side' : ''}`;
  app.dataset.size = getSize(role);
  if (role === 'doctor') {
    const links = cls => DOC_NAV.map(([href, label, ic, on, short]) => `<a class="${cls}" href="${href}"${on(path) ? ' aria-current="page"' : ''}>${icon(ic)}<span>${cls === 'navlink' ? label : short || label}</span></a>`).join('');
    app.innerHTML = `<aside class="sidebar"><a class="logo" href="#/"><i></i>CareRing</a><nav aria-label="Doctor">${links('navlink')}</nav>
        <p class="note">${apiMode() === 'mock' ? 'Sample data in this browser. No calls or SMS are sent. <button class="link" id="resetMock">Reset sample data</button>' : 'Connected to the CareRing server.'}</p></aside>
      <header class="topbar"><a class="logo hide-lg" href="#/"><i></i>CareRing</a>
        <div class="right">${sample()}<div class="bell-wrap"><button class="btn icon" id="bell" aria-haspopup="true" aria-expanded="false" aria-label="Notifications">${icon('bell')}<span class="bell-dot" hidden></span></button><div class="bell-panel card" id="bellPanel" hidden></div></div>
          ${textSize(app.dataset.size)}<span class="chip doc-chip">${icon('steth')} Dr. Meena</span><button class="btn sm" id="signOut">${icon('logout')}<span class="hide-sm-text">Sign out</span></button></div></header>
      <main id="view" tabindex="-1"><div class="page"><div class="skeleton"></div><div class="skeleton short"></div></div></main>
      <nav class="tabbar" aria-label="Doctor">${links('')}</nav>`;
    loadBell();
  } else if (role === 'patient') {
    const k = who.key, tabs = [[`#/family/${k}`, 'Today', 'today', '/family/'], [`#/chart/${k}`, 'Tablet chart', 'file', '/chart/'], [`#/mypharmacy/${k}`, 'Pharmacy', 'pillIcon', '/mypharmacy/']];
    const links = cls => tabs.map(([href, label, ic, pre]) => `<a class="${cls}" href="${href}"${path.startsWith(pre) ? ' aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`).join('');
    app.innerHTML = `<header class="topbar"><a class="logo" href="#/family/${esc(k)}"><i></i>CareRing</a><nav class="top-tabs hide-sm" aria-label="Patient">${links('navlink')}</nav>
        <div class="right">${sample()}${textSize(app.dataset.size)}${familyLink ? '' : `<button class="btn sm" id="signOut">${icon('logout')}<span class="hide-sm-text">Sign out</span></button>`}</div></header>
      <main id="view" tabindex="-1"><div class="page narrow"><div class="skeleton"></div></div></main>
      <nav class="tabbar" aria-label="Patient">${links('')}</nav>`;
  } else {
    app.innerHTML = `<header class="topbar public"><a class="logo" href="#/"><i></i>CareRing</a><div class="right">${sample()}<a class="btn sm" href="#/login/patient">Patient sign-in</a><a class="btn sm primary" href="#/login/doctor">Doctor sign-in</a></div></header>
      <main id="view" tabindex="-1"></main>`;
  }
  app.querySelector('.topbar').addEventListener('click', e => {
    const b = e.target.closest('[data-size]');
    if (!b) return;
    setSize(role, b.dataset.size); app.dataset.size = b.dataset.size;
    app.querySelectorAll('[data-size]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  });
  // Signing out from Home: the address is already #/, so no hashchange fires. Route directly.
  $('#signOut')?.addEventListener('click', () => { signOut(); if (location.hash === '#/' || !location.hash) route(); else location.hash = '#/'; });
  $('#resetMock')?.addEventListener('click', () => { resetMock(); route(); });
}

// The bell in the doctor's header: the same notifications as the first page, from any screen.
async function loadBell() {
  const bell = $('#bell'), panel = $('#bellPanel');
  try {
    const { notifications, noteRow } = await import('./views/today.js');
    const notes = notifications(await api('/dashboard'));
    const urgent = notes.filter(n => n.level === 'crit').length;
    bell.querySelector('.bell-dot').hidden = !notes.length;
    bell.querySelector('.bell-dot').textContent = notes.length;
    bell.classList.toggle('urgent', urgent > 0);
    panel.innerHTML = `<div class="notes-head">${icon('bell')}<b>Notifications</b><span class="count">${notes.length}</span></div>${notes.map(noteRow).join('') || '<p class="small muted" style="margin:10px 14px">Nothing urgent right now.</p>'}`;
  } catch { /* the bell is a convenience; the page shows the same list */ }
  bell.addEventListener('click', e => { e.stopPropagation(); const open = panel.hidden; panel.hidden = !open; bell.setAttribute('aria-expanded', String(open)); });
  panel.addEventListener('click', e => { if (e.target.closest('a')) panel.hidden = true; });
}

async function route() {
  if (reportLink) { // the shared report needs no sign-in and shows nothing else
    shell('/', null);
    const view = $('#view');
    try { await (await import('./views/sharedreport.js')).render(view, [reportLink]); } catch (e) { fail(e); }
    return;
  }
  let path = (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const who = session();
  let table;
  if (!who) {
    table = PUBLIC;
    if (!PUBLIC.some(([re]) => re.test(path))) path = '/'; // anything else needs a sign-in first
  } else if (who.role === 'patient') {
    table = PATIENT(who.key);
    if (!table.some(([re]) => re.test(path))) { location.replace(`#/family/${who.key}`); return; } // only their own pages
  } else {
    table = DOCTOR;
    if (/^\/login\//.test(path)) { location.replace('#/'); return; }
  }
  cleanup?.(); cleanup = null;
  shell(path, who);
  const hit = table.map(([re, load]) => [path.match(re), load]).find(([m]) => m);
  const view = $('#view');
  if (!hit) { location.replace('#/'); return; }
  try {
    const mod = await hit[1]();
    cleanup = (await mod.render(view, hit[0].slice(1), path)) ?? null;
    window.scrollTo(0, 0);
  } catch (e) {
    view.innerHTML = `<div class="page"><div class="empty">${esc(e.message || 'This page could not load.')} <button class="link" onclick="location.reload()">Reload</button></div></div>`;
    fail(e);
  }
}
// One listener for the whole app: a click outside the bell closes its panel.
document.addEventListener('click', e => { if (!e.target.closest('.bell-wrap')) { const p = $('#bellPanel'); if (p) p.hidden = true; $('#bell')?.setAttribute('aria-expanded', 'false'); } });
addEventListener('hashchange', route);
route();
