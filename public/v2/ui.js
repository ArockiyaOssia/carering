// Small shared helpers: escaping, formatting, the shared words (workflow §9), pills, badges, dialogs, toasts, icons.
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const $ = (sel, root = document) => root.querySelector(sel);
export const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : '');
// "+919000000168" -> "+91 90000 00168"; other countries keep their digits after the code.
export const phone = v => { const s = String(v ?? '').replace(/\s/g, ''); const m = s.match(/^\+91(\d{5})(\d{5})$/); if (m) return `+91 ${m[1]} ${m[2]}`; const cc = ['+971', '+966', '+65', '+44', '+61', '+1'].find(c => s.startsWith(c)); return cc ? `${cc} ${s.slice(cc.length)}` : s; };

// ---------- time (IST, plus a guardian's own zone where asked) ----------
const IST = 'Asia/Kolkata';
const f = (opts, tz = IST) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, ...opts });
export const time = (iso, tz) => f({ hour: '2-digit', minute: '2-digit', hour12: false }, tz).format(new Date(iso));
export const day = (iso, tz) => f({ weekday: 'short', day: 'numeric', month: 'short' }, tz).format(new Date(iso));
export const date = ymd => day(`${ymd}T12:00:00+05:30`);
export const when = iso => `${day(iso)} · ${time(iso)}`;
export const todayYmd = () => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date());
export const ago = iso => {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
export const inHours = iso => {
  const m = Math.round((new Date(iso) - Date.now()) / 60000);
  return m <= 0 ? `${Math.round(-m / 60) || 1} h overdue` : m < 60 ? `in ${m} min` : `by ${time(iso)}${new Date(iso).toDateString() === new Date().toDateString() ? ' today' : `, ${day(iso)}`}`;
};

// ---------- shared words, workflow §9 ----------
export const WORDS = {
  took: 'Took', took_after_help: 'Took after help', family_confirmed: 'Family confirmed', given_by_guardian: 'Given by guardian',
  not_yet: 'Not yet', missed: 'Missed', unclear: 'Unclear', double_dose: 'Double dose', scheduled: 'Call booked', red_flag: 'Red flag', question: 'Question',
  waiting: 'Waiting for doctor', overdue: 'Overdue', answered: 'Answered', called_back: 'Called back', visit: 'Asked to visit', doctor_calls: 'Doctor will call',
  new: 'New', seen: 'Seen', handled: 'Handled',
  completed: 'Completed', answered_by_family: 'Answered by family', not_answered: 'Not answered', busy_called_back: 'Busy, called back', stopped_by_patient: 'Stopped by patient',
  active: 'Active', ending_soon: 'Ending soon',
  pending: 'Waiting', confirmed: 'Confirmed by voice', limited: 'Limited', withdrawn: 'Withdrawn',
  invited: 'Invited', joined: 'Joined', not_invited: 'Not invited',
  delivered: 'SMS delivered', failed: 'SMS failed', whatsapp: 'Sent on WhatsApp', done: 'Explain call done', unsure: 'Unsure about a tablet', booked: 'Explain call booked',
  received: 'Received', dispensed: 'Dispensed', substituted: 'Substitute given', out_of_stock: 'Out of stock', none: 'No pharmacy',
  given: 'Given', substitute: 'Substitute given', not_available: 'Not available',
  patient: 'Patient confirmed', guardian: 'Guardian on the line', not_confirmed: 'Identity not confirmed', someone_else: 'Someone else answered',
};
export const word = k => WORDS[k] ?? cap(String(k ?? '').replace(/_/g, ' '));
export const badge = (k, text) => `<span class="chip b-${esc(k)}">${esc(text ?? word(k))}</span>`;
export const TAKEN = ['took', 'took_after_help', 'family_confirmed', 'given_by_guardian'];
export const SLOTS = ['morning', 'afternoon', 'night'];
export const FOOD = { after: 'after food', before: 'before food', any: 'any time' };

// ---------- tablets drawn by look (colour + shape) ----------
export const COLOURS = { white: '#ffffff', yellow: '#f6d33c', pink: '#f4a3c0', red: '#d94b4b', orange: '#f29a3a', blue: '#7aa7f0', green: '#6cc17a', brown: '#9a6b45' };
export const SHAPES = ['round', 'oval', 'long', 'capsule'];
export const look = m => `${m.colour} ${m.shape}`;
export function pill(m, { status, big } = {}) {
  const fill = COLOURS[m.colour] ?? '#eeeeee', s = '#334155', faded = status === 'missed' ? ' opacity=".4"' : '';
  const body = {
    round: `<circle cx="22" cy="15" r="11" fill="${fill}" stroke="${s}" stroke-width="1.6"/><path d="M11 15h22" stroke="${s}" stroke-opacity=".3"/>`,
    oval: `<ellipse cx="22" cy="15" rx="16" ry="10" fill="${fill}" stroke="${s}" stroke-width="1.6"/>`,
    long: `<rect x="4" y="8" width="36" height="14" rx="6" fill="${fill}" stroke="${s}" stroke-width="1.6"/>`,
    capsule: `<rect x="4" y="7" width="36" height="16" rx="8" fill="${fill}" stroke="${s}" stroke-width="1.6"/><path d="M22 7v16" stroke="${s}" stroke-width="1.6"/><path d="M22 7h10a8 8 0 0 1 0 16H22z" fill="#fff" fill-opacity=".55"/>`,
  }[m.shape] ?? `<ellipse cx="22" cy="15" rx="14" ry="10" fill="${fill}" stroke="${s}" stroke-width="1.6"/>`;
  const mark = TAKEN.includes(status) ? '<circle cx="38" cy="24" r="6" fill="#16a34a"/><path d="M35 24l2 2 4-4" stroke="#fff" stroke-width="1.8" fill="none"/>'
    : status === 'missed' ? '<circle cx="38" cy="24" r="6" fill="#dc2626"/><path d="M35.5 21.5l5 5M40.5 21.5l-5 5" stroke="#fff" stroke-width="1.8"/>'
      : status === 'unclear' ? '<circle cx="38" cy="24" r="6" fill="#64748b"/><text x="38" y="27" font-size="9" text-anchor="middle" fill="#fff" font-weight="700">?</text>'
        : status === 'double_dose' ? '<circle cx="38" cy="24" r="6" fill="#991b1b"/><text x="38" y="27" font-size="9" text-anchor="middle" fill="#fff" font-weight="700">2</text>' : '';
  return `<svg class="pill${big ? ' big' : ''}" width="46" height="32" viewBox="0 0 46 32" role="img" aria-label="${esc(`${look(m)} tablet${status ? `, ${word(status)}` : ''}`)}"><g${faded}>${body}</g>${mark}</svg>`;
}

// ---------- icons (lucide-style strokes) ----------
const P = {
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  question: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>',
  today: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>', plus: '<path d="M12 5v14M5 12h14"/>', file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M12 18v-6M9 15h6"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/>', check: '<path d="M20 6 9 17l-5-5"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>',
  chev: '<path d="m9 18 6-6-6-6"/>', back: '<path d="m15 18-6-6 6-6"/>', search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  store: '<path d="M3 9 4.5 4h15L21 9M3 9v11h18V9M3 9h18M9 20v-6h6v6"/>', settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  heart: '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z"/>',
  pillIcon: '<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7zM8.5 8.5l7 7"/>', steth: '<path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 12 0V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 12 0v-3"/><circle cx="20" cy="10" r="2"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', trash: '<path d="M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
  play: '<path d="m6 3 14 9-14 9z"/>', sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  speaker: '<path d="M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>', globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  ear: '<path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 0 0 4"/>',
};
export const icon = (n, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] ?? ''}</svg>`;

// ---------- dialogs and toasts ----------
// openDialog(html, mount) shows a modal; mount(root, close) wires it. Returns close().
export function openDialog(html, mount) {
  const d = document.createElement('dialog');
  d.innerHTML = `<div class="dlg">${html}</div>`;
  document.body.append(d);
  const close = () => { d.close(); d.remove(); };
  d.addEventListener('cancel', e => { e.preventDefault(); close(); });
  d.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); });
  d.showModal();
  mount?.(d, close);
  return close;
}
export const dlgHead = (title, sub = '') => `<div class="dlg-head"><div style="flex:1"><h2>${esc(title)}</h2>${sub ? `<p class="muted small" style="margin:4px 0 0">${sub}</p>` : ''}</div><button class="btn icon sm" data-close aria-label="Close">${icon('x')}</button></div>`;
export function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 4200);
}
export const fail = e => toast(e?.message || 'Something went wrong. Try again.', 'err');

// Week strip: one column per day, one row per tablet time, coloured by result and marked with a symbol (never colour alone).
const GLYPH = { took: '✓', took_after_help: '✓+', family_confirmed: 'F', given_by_guardian: 'G', not_yet: '…', missed: '✕', unclear: '?', double_dose: '2' };
export function weekStrip(doses, { linkCalls = false } = {}) {
  if (!doses.length) return '<div class="empty">No tablet times yet.</div>';
  const days = [...new Set(doses.map(d => d.date))].sort();
  const slots = SLOTS.filter(s => doses.some(d => d.slot === s));
  const cell = (dd, s) => {
    const d = doses.find(x => x.date === dd && x.slot === s);
    if (!d) return '<span class="cell c-none"></span>';
    const box = `<span class="cell c-${esc(d.outcome)}" title="${esc(`${date(d.date)} ${s}: ${word(d.outcome)}`)}" aria-label="${esc(`${date(d.date)} ${s}: ${word(d.outcome)}`)}">${GLYPH[d.outcome] ?? ''}</span>`;
    return linkCalls && d.callId ? `<a href="#/calls/${esc(d.callId)}" aria-label="${esc(`${date(d.date)} ${s}: ${word(d.outcome)}, open call`)}">${box}</a>` : box;
  };
  const legend = ['took', 'took_after_help', 'family_confirmed', 'given_by_guardian', 'missed', 'unclear', 'double_dose', 'scheduled'];
  return `<div class="glass week"><div class="week-grid" style="grid-template-columns:76px repeat(${days.length},minmax(0,1fr))"><span></span>${days.map(d => `<span class="d">${esc(date(d).split(' ').slice(0, 2).join(' '))}</span>`).join('')}
    ${slots.map(s => `<span class="s">${cap(s)}</span>${days.map(d => cell(d, s)).join('')}`).join('')}</div>
    <div class="legend">${legend.map(k => `<span><i class="cell c-${k}" style="width:20px;height:20px;font-size:10px;border-radius:5px">${GLYPH[k] ?? ''}</i>${esc(word(k))}</span>`).join('')}</div></div>`;
}
