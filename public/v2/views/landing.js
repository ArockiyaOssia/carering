// Public landing page. One story, told with motion: the doctor speaks, the patient's phone rings,
// the call plays out in Tamil, and the doctor and family see the result. Everything is readable with motion off.
import { icon } from '../ui.js';

const PILLS = [ // floating tablets in the background: [colour, shape, left %, top %, size, delay s]
  ['#ffffff', 'round', 6, 18, 34, 0], ['#f6d33c', 'oval', 88, 12, 46, 2], ['#f4a3c0', 'round', 80, 70, 30, 4],
  ['#7aa7f0', 'capsule', 12, 76, 52, 1], ['#f29a3a', 'round', 48, 6, 24, 3], ['#ffffff', 'long', 62, 88, 44, 5],
];
const pillSvg = (c, s, w) => {
  const body = { round: `<circle cx="22" cy="15" r="11" fill="${c}" stroke="#335" stroke-opacity=".25" stroke-width="1.5"/>`, oval: `<ellipse cx="22" cy="15" rx="16" ry="10" fill="${c}" stroke="#335" stroke-opacity=".25" stroke-width="1.5"/>`,
    long: `<rect x="4" y="8" width="36" height="14" rx="7" fill="${c}" stroke="#335" stroke-opacity=".25" stroke-width="1.5"/>`, capsule: `<rect x="4" y="7" width="36" height="16" rx="8" fill="${c}" stroke="#335" stroke-opacity=".25" stroke-width="1.5"/><path d="M22 7h10a8 8 0 0 1 0 16H22z" fill="#fff" fill-opacity=".6"/>` }[s];
  return `<svg width="${w}" viewBox="0 0 44 30" aria-hidden="true">${body}</svg>`;
};

export function render(el) {
  el.innerHTML = `<div class="lp">
    <div class="lp-bg" aria-hidden="true"><i class="blob b1"></i><i class="blob b2"></i><i class="blob b3"></i>
      ${PILLS.map(([c, s, x, y, w, d]) => `<span class="float-pill" style="left:${x}%;top:${y}%;animation-delay:-${d}s">${pillSvg(c, s, w)}</span>`).join('')}</div>

    <section class="lp-hero">
      <div class="lp-copy">
        <p class="lp-eyebrow"><span class="greet"><span>வணக்கம்</span><span>नमस्ते</span><span>Hello</span></span> · voice-first medicine follow-up</p>
        <h1 class="lp-title">The doctor speaks.<br><span class="hl">The patient's phone rings.</span></h1>
        <p class="lp-lead">CareRing turns a spoken prescription into phone calls in Tamil, Hindi or English. Each tablet is explained by its colour and shape, every dose is checked, and the doctor and family hear the moment something is wrong.</p>
        <div class="lp-cta">
          <a class="btn primary lg lift" href="#/login/doctor">${icon('steth')} I'm a doctor</a>
          <a class="btn lg lift" href="#/login/patient">${icon('heart')} I'm a patient or family</a>
        </div>
        <p class="lp-trust">${icon('check')} No app for patients · ${icon('check')} Any keypad phone · ${icon('check')} The doctor approves every word</p>
      </div>

      <div class="lp-stage" aria-label="Example: a CareRing call">
        <div class="phone">
          <div class="phone-top"><span class="ringer">${icon('phone')}<i class="wave w1"></i><i class="wave w2"></i><i class="wave w3"></i></span>
            <div><b>Dr. Meena's clinic</b><small>Calling Saroja · 9:00 PM</small></div></div>
          <div class="bubbles-lp">
            <p class="b-agent s1">ராத்திரி மாத்திரை நேரம். வெள்ளை உருண்டை மாத்திரை சாப்டீங்களா?<small>Night tablet time. Have you taken the white round tablet?</small></p>
            <p class="b-patient s2">எடுத்துட்டேன் 🙏<small>I took it</small></p>
            <p class="b-agent s3">சரி அம்மா, நன்றி. நாளைக்கு காலையில கூப்பிடுறேன்.<small>Thank you. I'll call tomorrow morning.</small></p>
            <span class="took s4">${icon('check')} Took · 9:02 PM</span>
          </div>
        </div>
        <div class="notif n1"><span class="n-ico fam">${icon('heart')}</span><div><b>Ravi · Dubai</b><small>Amma took her night tablets ✓ (7:32 PM your time)</small></div></div>
        <div class="notif n2"><span class="n-ico doc">${icon('steth')}</span><div><b>Dr. Meena</b><small>Saroja: all tablets taken today</small></div></div>
      </div>
    </section>

    <section class="lp-stats">
      <div><b data-count="3">3</b><span>languages, mixed the way people talk</span></div>
      <div><b>&lt; <span data-count="1">1</span> min</b><span>to speak and approve a prescription</span></div>
      <div><b data-count="0">0</b><span>apps for the patient to install</span></div>
      <div><b>Every</b><span>dose checked, every danger sign flagged</span></div>
    </section>

    <section class="lp-section">
      <p class="lp-eyebrow center">How it works</p>
      <h2 class="lp-h2">From the OPD to the patient's home, in one minute</h2>
      <ol class="lp-steps">
        <li><span class="num">1</span><span class="s-ico">${icon('mic')}</span><h3>Speak the prescription</h3><p>"Glycomet 500 BD after food, Telma 40 OD morning, three months." CareRing makes the cards and asks out loud for anything missing.</p></li>
        <li><span class="num">2</span><span class="s-ico">${icon('phone')}</span><h3>The phone rings</h3><p>The first call explains each tablet by its look and checks the patient can say it back. Then a short call at every dose time.</p></li>
        <li><span class="num">3</span><span class="s-ico">${icon('bell')}</span><h3>You see what needs you</h3><p>Red flags, questions and missed tablets come first. The family sees the same day's tablets on their phone.</p></li>
      </ol>
    </section>

    <section class="lp-dark">
      <div class="lp-dark-copy">
        <p class="lp-eyebrow light">Danger comes first</p>
        <h2 class="lp-h2 light">"Thala suththuthu." The doctor knows in seconds.</h2>
        <p>When a patient mentions a danger sign, in any language, the call stops everything: "Go to hospital now, or call 108 now." The doctor and the family are alerted at once, with the patient's own words.</p>
      </div>
      <div class="alert-mock">
        <div class="am-head">${icon('bell')} <b>Notifications</b><span class="am-dot">1</span></div>
        <div class="am-row">${icon('alert')}<div><b>Saroja: Giddiness</b><small>"தலை சுத்துது" · My head is spinning</small><small class="am-told">CareRing told her: go to hospital now, or call 108 now. Ravi joined the call.</small></div><span>now</span></div>
      </div>
    </section>

    <section class="lp-who">
      <a class="who-lp" href="#/login/doctor"><span class="s-ico">${icon('steth')}</span><h3>For doctors</h3><p>Prescriptions and reports by voice, red flags first, the pharmacy and every call's transcript in one place.</p><span class="go">Doctor sign-in ${icon('chev')}</span></a>
      <a class="who-lp" href="#/login/patient"><span class="s-ico">${icon('heart')}</span><h3>For patients and family</h3><p>Today's tablets, the tablet chart, questions to the doctor, and what to show at the pharmacy, even from abroad.</p><span class="go">Patient sign-in ${icon('chev')}</span></a>
    </section>

    <footer class="lp-foot">CareRing · built for <b>India Runs on Voice</b> · தமிழ் · हिन्दी · English</footer>
  </div>`;

  // Count the stats up once they scroll into view (they already show their final values without motion).
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver(es => es.forEach(e => {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      const end = Number(e.target.dataset.count), t0 = performance.now();
      if (!end) return;
      const tick = t => { const k = Math.min(1, Math.max(0, (t - t0) / 900)); /* a frame can be stamped before t0 */ e.target.textContent = Math.round(end * (1 - (1 - k) ** 3)); if (k < 1) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }), { threshold: .6 });
    el.querySelectorAll('[data-count]').forEach(n => io.observe(n));
    return () => io.disconnect();
  }
}
