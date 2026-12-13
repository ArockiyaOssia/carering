// Smoke test for a running CareRing server: npm run smoke -- https://carering.onrender.com
// Checks the page, prescription reading, voice, speech-to-text, doubt answers and the whole doubt round trip,
// with the time each step takes. It never places a call or sends an SMS: the round trip runs only when the
// server has phone and SMS off, and only on a hosted server, where Reset clears just the test patient.
const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(base);
let failures = 0;

async function req(path, body, type = 'application/json') {
  const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': type }, body: type === 'application/json' ? JSON.stringify(body) : body };
  const r = await fetch(base + path, { ...init, signal: AbortSignal.timeout(90_000) }); // 90 s: a sleeping free-plan server wakes up
  const isJson = r.headers.get('content-type')?.includes('json');
  const out = isJson ? await r.json() : Buffer.from(await r.arrayBuffer());
  if (!r.ok) throw new Error(`${path} HTTP ${r.status} ${isJson ? JSON.stringify(out).slice(0, 120) : ''}`);
  return out;
}
async function check(name, fn) {
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`ok    ${name.padEnd(22)} ${String(Date.now() - t).padStart(5)} ms  ${note ?? ''}`);
  } catch (e) {
    failures++;
    console.log(`FAIL  ${name.padEnd(22)} ${String(Date.now() - t).padStart(5)} ms  ${e.message}`);
  }
}
const expect = (ok, why) => { if (!ok) throw new Error(why); };
const skip = (name, why) => console.log(`skip  ${name.padEnd(22)}           ${why}`);

console.log(`CareRing smoke test: ${base}`);
let config = {};
await check('config', async () => { config = await req('/api/config'); return JSON.stringify(config); });
await check('page', async () => { expect(String(await req('/')).includes('/v2/main.js'), 'the home page is not the v2 app'); await req('/v2/main.js'); await req('/v2/views/landing.js'); });

const plan = { medicines: [{ name: 'Glycomet', strength: '500 mg', times: ['morning', 'night'], food: 'after', days: 30 }], warnings: ['giddiness'] };
await check('read prescription', async () => {
  const p = await req('/api/parse', { text: 'Saroja, 62, Tamil. Glycomet 500 mg after breakfast and dinner for 30 days. Amlodipine 5 mg morning for 30 days.' });
  expect(p.medicines?.length === 2, `expected 2 medicines, got ${p.medicines?.length}`);
  return p.source;
});

if (config.voice) {
  let audio;
  await check('voice (Tamil)', async () => {
    const { id } = await req('/api/tts', { text: 'வணக்கம், மாத்திரை சாப்பிட்டீங்களா?', lang: 'ta' });
    audio = await req(`/tts/${id}.mp3`);
    expect(audio.length > 1000, 'empty audio');
    return `${audio.length} bytes`;
  });
  if (audio) await check('speech-to-text', async () => { // that same clip, heard back
    const { transcript } = await req('/api/stt?lang=ta', audio, 'audio/wav');
    expect(transcript.includes('வணக்கம்'), `heard "${transcript}"`);
    return `"${transcript}"`;
  });
} else skip('voice, speech-to-text', 'no Sarvam key on the server');

await check('doubt answer', async () => {
  const d = await req('/api/doubt', { patient: { name: 'Saroja', lang: 'ta' }, plan, question: 'Should I take Glycomet before or after food?' });
  expect(['answered', 'ask_doctor'].includes(d.kind), `kind ${d.kind}`);
  return `${d.kind} by ${d.source}`;
});

// The doubt round trip: a call raises a doubt, the doctor answers, the answer is put into Tamil, approved, and booked as a call.
if (!('phone' in config)) skip('doubt round trip', 'server config not read, so calls may be on');
else if (config.phone || config.sms) skip('doubt round trip', 'the server has real calls or SMS on');
else if (local) skip('doubt round trip', 'Reset on a local server clears every patient');
else {
  const pid = '9999999999'; // test patient, removed at the end
  try {
    await check('save prescription', async () => { await req('/api/prescriptions', { patient: { name: 'Smoke Test', phone: pid, lang: 'ta' }, plan }); });
    await check('call raises a doubt', async () => {
      await req('/api/calls/report', { pid, type: 'dose', slot: 'morning', title: 'Smoke test', lines: [], outcome: 'doubt', effects: [{ kind: 'ticket', question: 'Can I stop the tablet when sugar is normal?' }] });
    });
    let ticket, said;
    await check('doctor sees the doubt', async () => {
      ticket = (await req('/api/state')).tickets.find(t => t.pid === pid && t.status === 'open');
      expect(ticket, 'no open doubt for the test patient');
    });
    if (ticket) await check('answer put into Tamil', async () => {
      ({ said } = await req('/api/tickets/answer', { id: ticket.id, answer: 'Do not stop. Keep taking it every day.' }));
      expect(said?.text, 'no translation');
      return `${said.lang}: ${said.text}`;
    });
    if (said) await check('answer call booked', async () => {
      await req('/api/tickets/answer', { id: ticket.id, answer: 'Do not stop. Keep taking it every day.', approved: true, said });
      const s = await req('/api/state');
      expect(s.tickets.find(t => t.id === ticket.id)?.status === 'answered', 'doubt not marked answered');
      expect(s.jobs.some(j => j.pid === pid && j.type === 'answer'), 'no answer call booked');
    });
  } finally {
    await check('remove test patient', async () => { await req('/api/reset', { pids: [pid] }); });
  }
}

// Supabase: run from a machine whose .env has the keys, so the latest saved copy can be read.
if (process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) {
  await check('Supabase copy', async () => {
    const key = process.env.SUPABASE_SECRET_KEY;
    const r = await fetch(`${process.env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/carering_state?select=id,updated_at&order=updated_at.desc`, { headers: { apikey: key, authorization: `Bearer ${key}` } });
    expect(r.ok, `HTTP ${r.status}`);
    return (await r.json()).map(x => `${x.id} saved ${Math.round((Date.now() - Date.parse(x.updated_at)) / 1000)} s ago`).join(', ') || 'no rows yet';
  });
}

// Phone line: the webhook route is up and refuses calls it did not place. Nothing is dialled.
await check('phone webhook', async () => {
  const r = await fetch(`${base}/plivo/voice?id=smoke`, { method: 'POST', body: 'CallUUID=x', signal: AbortSignal.timeout(15_000) });
  expect(r.status === 404, `expected 404 for an unknown call, got ${r.status}`);
  return config.phone ? `real calls on (${config.provider})` : 'real calls off on this server';
});
// Plivo account, read-only, from a machine whose .env has the keys: credit left and the caller ID can make calls.
if (process.env.PLIVO_AUTH_ID && process.env.PLIVO_AUTH_TOKEN && process.env.PLIVO_FROM) {
  await check('Plivo account', async () => {
    const id = process.env.PLIVO_AUTH_ID, from = process.env.PLIVO_FROM.replace(/\D/g, '');
    const get = async path => {
      const r = await fetch(`https://api.plivo.com/v1/Account/${id}/${path}`, { headers: { authorization: `Basic ${Buffer.from(`${id}:${process.env.PLIVO_AUTH_TOKEN}`).toString('base64')}` }, signal: AbortSignal.timeout(15_000) });
      expect(r.ok, `${path || 'account'} HTTP ${r.status}`);
      return r.json();
    };
    const [acct, num] = await Promise.all([get(''), get(`Number/${from}/`)]);
    expect(Number(acct.cash_credits) >= 1, `only $${acct.cash_credits} credit left`);
    expect(num.voice_enabled, 'the caller ID number cannot make voice calls');
    return `$${Number(acct.cash_credits).toFixed(2)} credit, caller ID ${num.region ?? num.country}, compliance ${num.compliance_status ?? 'n/a'}, renews ${num.renewal_date ?? '?'}`;
  });
}

console.log(failures ? `${failures} check(s) failed` : 'all smoke checks passed');
process.exit(failures ? 1 : 0);
