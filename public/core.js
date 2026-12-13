// CareRing core: pure functions shared by the browser app, the server and the tests.
// No DOM and no network here, so everything can be checked with `npm test`.

export const SLOTS = ['morning', 'afternoon', 'night'];
export const SLOT_TIME = { morning: '8:00 AM', afternoon: '2:00 PM', night: '9:00 PM' };
export const DAY_MS = 86_400_000;

// Is a medicine still in its course at time `at`? Days count from Save & send; 0 days means until the doctor stops it.
export const inCourse = (p, m, at = Date.now()) => !m.days || at < (p.savedAt ?? at) + m.days * DAY_MS;
// The medicines a dose call at `at` is about: due at that slot and not yet finished.
export const medsFor = (p, slot, at = Date.now()) => (p?.plan?.medicines ?? []).filter(m => m.times.includes(slot) && inCourse(p, m, at));
// Slots that still have a tablet to take.
export const activeSlots = (p, at = Date.now()) => SLOTS.filter(slot => medsFor(p, slot, at).length);

// Known medicines -> demo seed colour ('' = doctor must set it). Colours vary by
// brand and pharmacy, so the doctor can always edit them before approving.
export const FORMULARY = {
  glycomet: 'white', telma: 'yellow', atorva: 'pink', amlodipine: 'white', glimepiride: 'pink',
  metformin: '', telmisartan: '', atorvastatin: '', amlong: '', amaryl: '', ecosprin: '',
  aspirin: '', losar: '', losartan: '', thyronorm: '', pan: '', pantoprazole: '', dolo: '',
  paracetamol: '', rosuvas: '', istamet: '', janumet: '', galvus: '', gemer: '', cilacar: '',
  metoprolol: '', clopidogrel: '', insulin: '', azithromycin: '', amoxicillin: '', cetirizine: '',
};

// Demo seed shapes; the doctor can edit them. Patients who can't read the name know the tablet by look.
const SEED_SHAPE = { glycomet: 'round', telma: 'oval', atorva: 'round', amlodipine: 'round', glimepiride: 'oval' };
export const shapeFor = name => SEED_SHAPE[String(name).toLowerCase()] || '';
// The doctor can say the look while dictating ("Telma 40, yellow oval tablet"): it wins over the seed list.
const saidColour = text => Object.keys(COLOURS_EN).find(c => new RegExp(`\\b${c}\\b`, 'i').test(text)) ?? '';
const saidShape = text => ['round', 'oval', 'long', 'capsule'].find(sh => new RegExp(`\\b${sh}\\b`, 'i').test(text)) ?? '';
const COLOURS_EN = { white: 1, yellow: 1, pink: 1, red: 1, orange: 1, blue: 1, green: 1, brown: 1 };
export const SHAPES = {
  round: { en: 'round', ta: 'round', hi: 'round' },
  oval: { en: 'oval', ta: 'oval', hi: 'oval' },
  long: { en: 'long', ta: 'long', hi: 'long' },
  capsule: { en: 'capsule', ta: 'capsule', hi: 'capsule' },
};

export const COLOURS = {
  white: { en: 'white', ta: 'white', hi: 'white', say: ['white', 'vellai', 'வெள்ளை', 'safed', 'सफ़ेद', 'सफेद'] },
  yellow: { en: 'yellow', ta: 'yellow', hi: 'yellow', say: ['yellow', 'manjal', 'மஞ்சள்', 'peeli', 'पीली', 'पीला', 'पीले'] },
  pink: { en: 'pink', ta: 'pink', hi: 'pink', say: ['pink', 'பிங்க்', 'பிங்கு', 'இளஞ்சிவப்பு', 'gulabi', 'गुलाबी'] },
  red: { en: 'red', ta: 'red', hi: 'red', say: ['red', 'sivappu', 'சிவப்பு', 'சிகப்பு', 'laal', 'लाल'] },
  orange: { en: 'orange', ta: 'orange', hi: 'orange', say: ['orange', 'ஆரஞ்சு', 'narangi', 'नारंगी'] },
  blue: { en: 'blue', ta: 'blue', hi: 'blue', say: ['blue', 'neela', 'நீல', 'neeli', 'नीली', 'नीला'] },
  green: { en: 'green', ta: 'green', hi: 'green', say: ['green', 'pachai', 'பச்சை', 'hari', 'हरी', 'हरा'] },
  brown: { en: 'brown', ta: 'brown', hi: 'brown', say: ['brown', 'பழுப்பு', 'bhuri', 'भूरी', 'भूरा'] },
};

const TIME_WORDS = {
  morning: ['morning', 'kaalai', 'காலை', 'மார்னிங்', 'டிபன்', 'tiffin', 'breakfast', 'subah', 'सुबह', 'सवेरे', 'नाश्ते', 'मॉर्निंग'],
  afternoon: ['afternoon', 'lunch', 'madhiyam', 'மதியம்', 'மத்தியானம்', 'லஞ்ச்', 'dopahar', 'दोपहर', 'लंच'],
  night: ['night', 'nite', 'bedtime', 'dinner', 'raathiri', 'raatri', 'ராத்திரி', 'ராத்ரி', 'இரவு', 'நைட்', 'நைட்டு', 'டின்னர்', 'தூங்க', 'raat', 'रात', 'सोने', 'नाइट', 'डिनर'],
};

// ---------- text helpers ----------

export function norm(s) {
  return ' ' + String(s ?? '').toLowerCase().normalize('NFC')
    .replace(/[.,!?;:'"()[\]।॥\-–—…]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
}

// Index of `entry` starting at a word boundary in normalised text, or -1.
// Indic entries match as word prefixes (Tamil/Hindi add suffixes); short Latin words must be whole.
function findAt(text, entry) {
  const e = entry.toLowerCase().normalize('NFC');
  const whole = /^[a-z]{1,4}$/.test(e);
  let i = text.indexOf(' ' + e);
  while (i !== -1) {
    if (!whole || text[i + 1 + e.length] === ' ') return i + 1;
    i = text.indexOf(' ' + e, i + 1);
  }
  return -1;
}

const TA = {
  c: { 'க': 'k', 'ங': 'ng', 'ச': 's', 'ஞ': 'nj', 'ட': 't', 'ண': 'n', 'த': 'th', 'ந': 'n', 'ப': 'p', 'ம': 'm', 'ய': 'y', 'ர': 'r', 'ல': 'l', 'வ': 'v', 'ழ': 'zh', 'ள': 'l', 'ற': 'r', 'ன': 'n', 'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h' },
  v: { 'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ii', 'உ': 'u', 'ஊ': 'uu', 'எ': 'e', 'ஏ': 'ee', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'oo', 'ஔ': 'au' },
  s: { 'ா': 'aa', 'ி': 'i', 'ீ': 'ii', 'ு': 'u', 'ூ': 'uu', 'ெ': 'e', 'ே': 'ee', 'ை': 'ai', 'ொ': 'o', 'ோ': 'oo', 'ௌ': 'au' },
};
const HI = {
  c: { 'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n', 'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h' },
  v: { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ii', 'उ': 'u', 'ऊ': 'uu', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऋ': 'ri', 'ं': 'n', 'ँ': 'n', 'ः': 'h' },
  s: { 'ा': 'aa', 'ि': 'i', 'ी': 'ii', 'ु': 'u', 'ू': 'uu', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri' },
};

// Rough Tamil/Devanagari -> Latin, good enough to compare drug names across scripts.
export function translit(word) {
  let out = '';
  const chars = [...String(word).normalize('NFC')];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const map = TA.c[ch] ? TA : HI.c[ch] ? HI : null;
    if (map) {
      out += map.c[ch];
      if (chars[i + 1] === '़') i++; // nukta
      const next = chars[i + 1];
      if (map.s[next]) { out += map.s[next]; i++; } else if (next === '்' || next === '्') i++; else out += 'a';
    } else out += TA.v[ch] ?? HI.v[ch] ?? ch;
  }
  return out;
}

// Consonant skeleton: "Glycomet", "கிளைகோமெட்" and "ग्लाइकोमेट" all become "klkmt".
export function skeleton(word) {
  return translit(word).toLowerCase().replace(/ph/g, 'f').replace(/[^a-z]/g, '')
    .replace(/[gcqk]/g, 'k').replace(/d/g, 't').replace(/b/g, 'p').replace(/w/g, 'v')
    .replace(/z/g, 'j').replace(/x/g, 'ks').replace(/h/g, '').replace(/[aeiouy]/g, '')
    .replace(/(.)\1+/g, '$1');
}

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

function nameMatch(a, b) {
  if (!a || !b) return false;
  return a === b || (b.length >= 4 && Math.abs(a.length - b.length) <= 1 && lev(a, b) <= 1);
}

// ---------- prescription parsing (offline fallback; Claude does this when a key is set) ----------

const NUMW = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30 };
const DUR_RE = /\b(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty)\s*(day|week|month)s?\b/i;
const WARN_RE = /\b(?:warn(?:ing)?s?(?:\s+(?:signs?|about|of|for))?|watch\s+(?:out\s+)?for|red\s+flags?|come\s+back\s+if)\b[:\s-]*([\s\S]*)$/i;
const HEADER_RE = /^\s*(?:patient\s*(?:name)?\s*:?\s*)?([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)\s*,?\s*(?:age\s*:?\s*)?(\d{1,3})\s*(?:years?|yrs?|y)?(?:\s*old)?\s*[,.;:-]?/;
const DRUG_RE = /\b([A-Za-z][A-Za-z-]{2,}(?:\s(?:SR|XR|ER|XL|MR|CR|DS|Plus|Forte))?)\s*(\d+(?:\.\d+)?)\s*(mg|mcg|g|iu|units?)?\b/gi;
const PHONE = String.raw`(?:\+?91[\s-]*)?[6-9](?:[\s-]*\d){9}`;
const FAMILY_RE = new RegExp(String.raw`\b(son|daughter|husband|wife|brother|sister|family|caretaker)\b(?:\s+is)?\s*([A-Z][a-z]+)?\s*,?\s*(?:phone|mobile|number)?\s*:?\s*(${PHONE})`, 'i');
const PHONE_RE = new RegExp(String.raw`\b(?:phone|mobile|number|cell|contact)\b(?:\s+number)?(?:\s+is)?\s*:?\s*(${PHONE})`, 'i');
const digits10 = s => s.replace(/\D/g, '').slice(-10);
const PHARMACY_RE = new RegExp(String.raw`\b(?:pharmacy|chemist|medical shop|clinic counter)\b(?:\s+(?:number|phone|mobile))?(?:\s+is)?\s*:?\s*(${PHONE})`, 'i');

// Spoken numbers to digits: "nine eight double four three..." -> "98443...". Only runs that spell 6+ digits
// (phone numbers) are changed, so "three months" or "Telma 40" stay as they are.
const DIGIT_WORDS = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
const NUM_RUN = /\b(?:(?:double|triple)\s+)?(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|\d+)(?:[\s,-]+(?:(?:double|triple)\s+)?(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|\d+))+\b/gi;
export function spokenDigits(text) {
  return String(text).replace(NUM_RUN, run => {
    let out = '', times = 1;
    for (const t of run.toLowerCase().split(/[\s,-]+/)) {
      if (t === 'double') { times = 2; continue; }
      if (t === 'triple') { times = 3; continue; }
      out += (DIGIT_WORDS[t] ?? t).repeat(times);
      times = 1;
    }
    return out.length >= 6 ? out : run;
  });
}
const STOP = new Set(['phone', 'mobile', 'number', 'son', 'daughter', 'age', 'aged', 'for', 'take', 'give', 'tab', 'tablet', 'tablets', 'cap', 'capsule', 'day', 'days', 'week', 'weeks', 'month', 'months', 'year', 'years', 'times', 'dose', 'and', 'then', 'with', 'after', 'before', 'total', 'till', 'upto', 'about']);
const HINT = { morning: /\b(morning|breakfast)\b/, afternoon: /\b(afternoon|lunch|noon)\b/, night: /\b(night|bedtime|bed time|dinner|hs|h\.s)\b/ };

const durationOf = m => (/\d/.test(m[1]) ? +m[1] : NUMW[m[1].toLowerCase()]) * { day: 1, week: 7, month: 30 }[m[2].toLowerCase()];
const cap = s => s[0].toUpperCase() + s.slice(1);

function timesFrom(s) {
  if (/\b(tds|t\.d\.s|tid|thrice|three times)\b/.test(s)) return [['morning', 'afternoon', 'night'], true];
  if (/\b(qid|q\.i\.d|four times)\b/.test(s)) return [['morning', 'afternoon', 'night'], false];
  if (/\b(bd|b\.d|bid|twice|two times)\b/.test(s)) return [['morning', 'night'], true];
  const hint = SLOTS.filter(k => HINT[k].test(s));
  return hint.length ? [hint, true] : [[], false]; // "OD" with no time of day: ask, never guess
}

function foodFrom(s) {
  if (/\b(before (food|meals?|breakfast|lunch|dinner)|empty stomach|ac)\b/.test(s)) return 'before';
  if (/\b(after (food|meals?|breakfast|lunch|dinner)|with food|pc)\b/.test(s)) return 'after';
  return 'any';
}

export function colourFor(name) {
  return FORMULARY[String(name).toLowerCase()] || '';
}

export function parsePrescription(input) {
  let text = String(input || '').replace(/\s+/g, ' ').trim()
    .replace(/\b(once|twice|thrice|(?:one|two|three|four|\d)\s+times?)\s+(?:a|per)\s+day\b/gi, '$1 daily');
  // Spoken details first, so phone numbers are never read as doses: "son Karthik 98765 00011", "phone 98765 12340", "Tamil".
  text = spokenDigits(text);
  const patient = { name: '', age: '', phone: '', lang: '', gender: '', family: { name: '', relation: '', phone: '' } };
  let pharmacy = '';
  const rx = text.match(PHARMACY_RE);
  if (rx) { pharmacy = digits10(rx[1]); text = text.replace(rx[0], ' '); }
  const f = text.match(FAMILY_RE);
  if (f) { patient.family = { relation: f[1].toLowerCase(), name: f[2] || '', phone: digits10(f[3]) }; text = text.replace(f[0], ' '); }
  const ph = text.match(PHONE_RE);
  if (ph) { patient.phone = digits10(ph[1]); text = text.replace(ph[0], ' '); }
  const lg = text.match(/\b(tamil|hindi|english)\b/i);
  if (lg) { patient.lang = { hindi: 'hi', english: 'en' }[lg[1].toLowerCase()] ?? 'ta'; text = text.replace(lg[0], ' '); }
  const gd = text.match(/\b(male|female|man|woman|mr|mrs|ms)\b\.?/i);
  if (gd) { patient.gender = /^(male|man|mr)$/i.test(gd[1]) ? 'M' : 'F'; text = text.replace(gd[0], ' '); }
  text = text.replace(/\s+/g, ' ').replace(/^[\s,.;]+/, '');
  let warnings = [];
  const w = text.match(WARN_RE);
  if (w) {
    // The warning signs end with their sentence: anything dictated after it (another tablet, the guardian) is still read.
    const stop = w[1].search(/\.(\s|$)/), signs = stop === -1 ? w[1] : w[1].slice(0, stop), after = stop === -1 ? '' : w[1].slice(stop + 1);
    warnings = signs.split(/,|;|\band\b|\bor\b/i).map(s => s.trim()).filter(Boolean);
    text = `${text.slice(0, w.index)} ${after}`;
  }
  const h = text.match(HEADER_RE);
  if (h && !(h[1].toLowerCase() in FORMULARY)) {
    patient.name = h[1];
    patient.age = +h[2];
    text = text.slice(h[0].length);
  }
  const found = [];
  for (const m of text.matchAll(DRUG_RE)) if (!STOP.has(m[1].toLowerCase())) found.push(m);

  let globalDays = 0;
  const medicines = found.map((m, i) => {
    const chunk = text.slice(m.index, i + 1 < found.length ? found[i + 1].index : text.length).toLowerCase();
    const rest = chunk.slice(m[0].length);
    const [times, sureTimes] = timesFrom(rest);
    let days = 0;
    const d = rest.match(DUR_RE);
    if (d) {
      const sep = rest.search(/[,.;]/);
      // "..., three months." applies to all; once one is said, a later "..., 14 days" belongs to its own tablet.
      if (sep !== -1 && sep < d.index && !globalDays) globalDays = durationOf(d);
      else days = durationOf(d);
    }
    const raw = m[1].trim();
    const key = raw.toLowerCase();
    const uncertain = [];
    let name = cap(raw);
    if (!(key in FORMULARY)) {
      const near = Object.keys(FORMULARY).find(k => skeleton(k) === skeleton(key));
      if (near) name = cap(near); // a suggestion only: still flagged for the doctor
      uncertain.push('name');
    }
    if (!sureTimes) uncertain.push('times');
    return { name, strength: `${m[2]} ${m[3] ? m[3].toLowerCase() : 'mg'}`, times, food: foodFrom(rest), days, colour: saidColour(rest) || colourFor(name), shape: saidShape(rest) || shapeFor(name), uncertain };
  });
  for (const m of medicines) {
    if (!m.days) m.days = globalDays;
    if (!m.days) m.uncertain.push('days');
  }
  return { patient, medicines, warnings, pharmacy };
}

// ---------- understanding the patient ----------

const RED = {
  giddy: ['thalai suthu', 'thala suthu', 'thalai sutru', 'mayakkam', 'giddy', 'giddiness', 'dizzy', 'dizziness', 'chakkar', 'தலை சுத்து', 'தலைசுத்து', 'தலை சுற்று', 'தலைசுற்று', 'மயக்கம்', 'चक्कर'],
  chest: ['nenju vali', 'nenjuvali', 'chest pain', 'seene mein dard', 'chhati mein dard', 'நெஞ்சு வலி', 'நெஞ்சுவலி', 'நெஞ்சு வலிக்', 'सीने में दर्द', 'छाती में दर्द'],
  breath: ['moochu vaangu', 'moochu thinar', 'breathless', 'short of breath', 'saans phool', 'மூச்சு வாங்கு', 'மூச்சுவாங்கு', 'மூச்சு திணறு', 'மூச்சு முட்டு', 'सांस फूल', 'साँस फूल', 'सांस नहीं', 'साँस नहीं', 'सांस लेने में', 'साँस लेने में'],
  swelling: ['kaal veekkam', 'veekkam', 'swelling', 'swollen', 'soojan', 'கால் வீக்கம்', 'வீக்கம்', 'வீங்கி', 'सूजन'],
  faint: ['fainted', 'fainting', 'unconscious', 'behosh', 'மயங்கி', 'बेहोश'],
};
export const FLAG_EN = { giddy: 'giddiness', chest: 'chest pain', breath: 'breathlessness', swelling: 'leg swelling', faint: 'fainting', other: 'a danger sign' };
export const ALERT_EN = { ...FLAG_EN, missed: 'missed tablets' }; // what the doctor's board shows: danger signs plus missed doses

const OTHER = ['amma illa', 'ayya illa', 'appa illa', 'avanga illa', 'veliya poi', 'wrong number', 'not at home', 'not here', 'ghar pe nahi', 'ghar par nahi',
  'அம்மா இல்ல', 'ஐயா இல்ல', 'அப்பா இல்ல', 'அவங்க இல்ல', 'வெளியே போயிருக்காங்க', 'வெளிய போயிருக்காங்க', 'घर पर नहीं', 'घर पे नहीं', 'वो नहीं है', 'वह नहीं है'];
const TAKEN = ['just now', 'took it just now', 'i took', 'i have taken', 'already took', 'eduthutten', 'eduthuten', 'eduthen', 'saapten', 'saapitten', 'saaptachu', 'saapitaachu', 'pottutten', 'aamaa', 'aama', 'aamam', 'aachu',
  'le liya', 'le li', 'kha liya', 'kha li', 'ho gaya', 'haan', 'yes', 'taken', 'took', 'done',
  'எடுத்துட்டேன்', 'எடுத்துட்டே', 'எடுத்தேன்', 'சாப்டேன்', 'சாப்பிட்டேன்', 'சாப்டாச்சு', 'சாப்பிட்டாச்சு', 'போட்டுட்டேன்', 'போட்டேன்', 'ஆமா', 'ஆமாம்', 'ஆச்சு', 'போட்டாச்சு',
  'போட்டுட்டாங்க', 'போட்டாங்க', 'சாப்டாங்க', 'சாப்பிட்டாங்க', 'எடுத்துட்டாங்க', 'குடுத்தேன்', 'குடுத்துட்டேன்', 'gave her', 'gave him', 'she took', 'he took', 'उन्होंने ले ली', 'दे दी',
  'ले लिया', 'ले ली', 'खा लिया', 'खा ली', 'हाँ', 'हां', 'हो गया', 'ले चुका', 'ले चुकी', 'ली है'];
const NOT_TAKEN = ['नहीं ली', 'नहीं लिया', 'नहीं खाई', 'नहीं खाया', 'अभी नहीं', 'not yet', 'not taken', 'innum illa', 'innum illai', 'illa', 'illai', 'illey', 'maranthutten', 'marandhutten', 'not yet', 'not taken', 'no', 'nahi', 'nahin', 'abhi nahi', 'nahi li', 'bhool', 'forgot',
  'இன்னும் இல்ல', 'இல்ல', 'இல்லை', 'மறந்துட்டேன்', 'சாப்பிடல', 'சாப்டல', 'எடுக்கல',
  'अभी नहीं', 'नहीं ली', 'नहीं', 'नही', 'भूल'];

// "Stop calling me": consent is withdrawn; no more calls or messages until the clinic turns them back on.
const STOP_CALLS = ["don't call", 'dont call', 'stop calling', 'no more calls', 'do not call', 'call pannadheenga', 'call panna vendam', 'koopidadheenga',
  'கால் பண்ணாதீங்க', 'கால் பண்ண வேண்டாம்', 'கூப்பிடாதீங்க', 'கூப்பிட வேண்டாம்', 'போன் பண்ணாதீங்க', 'phone mat karo', 'call mat karo',
  'फोन मत करो', 'फ़ोन मत करो', 'फोन मत कीजिए', 'कॉल मत करो', 'कॉल मत कीजिए', 'फोन मत करना'];

const ENTRIES = [
  ...STOP_CALLS.map(e => ['stop_calls', e]),
  ...Object.entries(RED).flatMap(([flag, list]) => list.map(e => ['red_flag', e, flag])),
  ...OTHER.map(e => ['other_person', e]),
  ...TAKEN.map(e => ['taken', e]),
  ...NOT_TAKEN.map(e => ['not_taken', e]),
].sort((a, b) => b[1].length - a[1].length); // longest first: "innum illa" before "illa"

// Intent of a reply, by meaning-lists in Tamil, Hindi and English (any script mix), never exact sentences.
// What a dose-call reply says beyond taken / not taken. Rules first: these must never wait on (or be lost by) the LLM.
const any = (t, list) => list.some(w => findAt(t, w) !== -1);
const SIGNALS = {
  // A son or daughter picked up: talk about the patient, address the family member, save "given by family".
  family: ['பையன் பேசறேன்', 'பையன் பேசுறேன்', 'மகன் பேசறேன்', 'பொண்ணு பேசறேன்', 'பொண்ணு பேசுறேன்', 'மக பேசறேன்', 'மருமக', 'அவங்க பையன்', 'அவங்க பொண்ணு', 'அவரோட பையன்',
    'பையன் தான்', 'பொண்ணு தான்', "i'm her son", "i'm his son", 'this is her son', 'this is his son', 'her daughter', 'his daughter', 'son here', 'daughter here', 'son speaking', 'daughter speaking',
    'बेटा बोल', 'बेटी बोल', 'उनका बेटा', 'उनकी बेटी', 'beta bol', 'beti bol', 'unka beta', 'unki beti', 'paiyan pesaren', 'ponnu pesaren'],
  // Took it twice: the doctor must know now, and nothing more is taken.
  double: ['ரெண்டு தடவை', 'இரண்டு தடவை', 'ரெண்டு வாட்டி', 'ரெண்டு முறை', '2 தடவை', 'twice', 'two times', 'double dose', 'दो बार', 'do baar', 'rendu thadavai'],
  // The tablets ran out: a call-back in 30 minutes cannot fix that; the family and doctor can.
  ranOut: ['தீந்து போச்சு', 'தீர்ந்து போச்சு', 'தீந்துடுச்சு', 'தீர்ந்துடுச்சு', 'முடிஞ்சு போச்சு', 'காலி ஆயிடுச்சு', 'ran out', 'tablets finished', 'tablet finished', 'finished the tablets', 'no tablets left', 'none left', 'khatam', 'खत्म', 'ख़त्म', 'theernthu', 'mudinju'],
  // Not now, later (out of the house): book the call-back without "can you take it now?".
  later: ['அப்புறம் போடறேன்', 'அப்புறமா', 'வீட்டுக்கு போய்', 'வெளிய இருக்கேன்', 'வெளியே இருக்கேன்', 'மார்க்கெட்ல', 'கோயில்ல', 'later', 'not at home', 'outside now', 'बाद में', 'बाहर हूँ', 'घर जाकर'],
  // Cannot find a tablet ("மஞ்சள் கிடைக்கல"): describe it by look; still not found, it may be a substitute: the doctor hears.
  notFound: ['கிடைக்கல', 'கிடைக்கலை', 'காணோம்', 'காணல', 'இல்லையே', "can't find", 'cannot find', "couldn't find", 'not there', 'not finding', 'मिल नहीं', 'नहीं मिल', 'नहीं मिली', 'kidaikala', 'kaanom'],
  // "Which tablet do I take now?": answered from the prescription by rule, never by the model (it once left a tablet out).
  which: ['என்ன மாத்திரை போடணும்', 'என்ன மாத்', 'என்ன போடணும்', 'அதை மட்டும் சொல்லு', 'எந்த மாத்திரை', 'எது போடணும்', 'எதை போடணும்', 'help பண்ணுங்க', 'help பண்றீங்களா', 'ஹெல்ப்', 'எந்த color', 'எந்த கலர்', 'என்ன color', 'என்ன கலர்',
    'which tablet', 'what tablet', 'which one', 'what should i take', 'what do i take', 'tell me which', 'tell me what to do', 'what to do now', 'what all to take', 'tablet names', 'those names', 'the names', 'tell me the names', 'list the tablets', 'list of tablets', 'which tablets', 'what tablets', 'need to take', 'have to take', 'which ones', 'tell me the tablets', 'என்ன tablet', 'எந்த tablet', 'tablet பேர்', 'कौन सी tablet', 'tablets के नाम', 'क्या लेना है', 'कौन सी लूं', 'which colour', 'which color', 'what colour', 'what color', 'help me', 'कौन सी', 'कौनसी', 'कौन सा', 'मदद', 'enna maathirai', 'endha maathirai'],
  // "Can you hear me?": say yes first.
  // The phone's voicemail or the network's recorded message answered, not a person (a real call hit voicemail).
  voicemail: ['voice mail', 'voicemail', 'record your message', 'at the tone', 'after the tone', 'after the beep', 'leave a message', 'leave your message', 'not reachable', 'switched off', 'please try later', 'please try again later', 'the number you have dialled', 'the number you have dialed', 'the subscriber', 'you are trying to reach', 'you have reached', 'add your message', 'your message', 'when you have finished', 'finished recording', 'you may hang up', 'press the hash', 'beep', 'not available right now', 'unable to take your call', 'cannot take your call', 'நீங்கள் தொடர்பு கொள்ள முயற்சிக்கும்', 'आप जिनसे संपर्क', 'आप जिस व्यक्ति', 'currently busy', 'நீங்கள் அழைக்கும்', 'நீங்கள் டயல் செய்த', 'தொடர்பு கொள்ள முடியவில்லை', 'ஸ்விட்ச் ஆஃப்', 'आप जिस नंबर', 'जिस नंबर पर', 'स्विच ऑफ', 'कृपया थोड़ी देर बाद'],
  timeNow: ['டைம் என்ன', 'டைம் எவ்வளவு', 'மணி என்ன', 'மணி எத்தனை', 'எத்தனை மணி', 'what time is it', "what's the time", 'what is the time', 'कितने बजे', 'टाइम क्या', 'time क्या', 'समय क्या', 'time kya', 'mani enna', 'time enna'],
  hear: ['கேக்குதா', 'கேட்குதா', 'கேக்கறீங்களா', 'can you hear', 'are you there', 'hello hello', 'सुनाई दे रहा', 'सुन रहे', 'sunai de raha', 'kekkutha'],
  // "I'm going to take it now": wait on the line.
  goingTo: ['wait', 'one minute', 'one second', 'give me a minute', 'hold on', 'let me take', 'ஒரு நிமிஷம்', 'ஒரு நிமிடம்', 'ஒரு செகண்ட்', 'இருங்க', 'wait பண்ணுங்க', 'எடுத்துட்டு வரேன்', 'போட்டுட்டு வரேன்', 'एक मिनट', 'रुकिए', 'रुको', 'ले के आता', 'लेकर आता', 'போட போறேன்', 'போடப்போறேன்', 'இப்போ போடறேன்', 'இப்போ போடுறேன்', 'எடுக்கப்போறேன்', 'going to take', 'taking it now', "i'll take it now", 'will take now', 'अभी लेता', 'अभी लेती', 'ले रहा हूँ', 'ले रही हूँ'],
  // Another time than now ("tomorrow", "at night"): the whole schedule, not just this time's tablets.
  otherTime: ['நாளைக்கு', 'நைட்டுக்கு', 'நைட் என்ன', 'ராத்திரிக்கு', 'மதியம் என்ன', 'tomorrow', 'at night', 'in the night', 'kal ', 'कल', 'रात को', 'रात में'],
  // Did not hear: say it again, no LLM round trip.
  repeat: ['கேக்கல', 'கேட்கல', 'என்ன சொன்னீங்க', 'திரும்ப சொல்லுங்க', 'சத்தமா', 'மறுபடியும் சொல்லுங்க', 'pardon', 'say again', 'say that again', "can't hear", 'cannot hear', 'what did you say', 'सुनाई नहीं', 'फिर से बोल', 'क्या बोला', 'दोबारा'],
};
export function signals(text) { const t = norm(text); return Object.fromEntries(Object.entries(SIGNALS).map(([k, list]) => [k, any(t, list)])); }

const SAID_NOT = /சொல்லவில்லை|சொல்லலை|சொல்லல(?![\u0BBE-\u0BCD])|சொல்லவே இல்ல|didn.?t say|did not say|never said|नहीं कहा|नहीं बोला/i; // "சொல்லல" but never "சொல்லலாம்"
// A question back ("it's the white round one, right?") is never a yes, whatever words are in it.
export const isQuestionBack = t => /[?？]\s*$|தானே|தானா|right\s*\?|isn.?t it|है ना|ना\s*\?/i.test(String(t ?? '').trim());
export function classify(text) {
  let t = norm(text);
  const hits = [];
  for (const [intent, e, flag] of ENTRIES) {
    let i;
    while ((i = findAt(t, e)) !== -1) {
      hits.push({ intent, e, flag });
      t = t.slice(0, i) + ' '.repeat(e.length) + t.slice(i + e.length);
    }
  }
  const red = hits.find(h => h.intent === 'red_flag');
  if (red) return { intent: 'red_flag', flag: red.flag, hits };
  if (hits.some(h => h.intent === 'stop_calls')) return { intent: 'stop_calls', hits };
  if (hits.some(h => h.intent === 'other_person')) return { intent: 'other_person', hits };
  // "I never said I took it" (a real call: "நான் போட்டேன்னு சொல்லவில்லையே") is not a yes.
  if (SAID_NOT.test(norm(text))) return { intent: 'not_taken', hits };
  const yes = hits.some(h => h.intent === 'taken');
  const no = hits.some(h => h.intent === 'not_taken');
  return { intent: yes && !no ? 'taken' : no && !yes ? 'not_taken' : 'unknown', hits };
}

// Which medicines (by index) are mentioned, by name in any script or by tablet colour.
export function medMentions(text, meds) {
  const toks = norm(text).trim().split(' ').filter(Boolean);
  const skels = meds.map(m => skeleton(m.name));
  const out = [];
  toks.forEach((tok, i) => {
    const s = skeleton(tok);
    const pair = i + 1 < toks.length ? skeleton(tok + toks[i + 1]) : '';
    meds.forEach((m, k) => {
      const byColour = COLOURS[m.colour]?.say.some(w => tok.startsWith(w.toLowerCase().normalize('NFC')));
      const byName = nameMatch(s, skels[k]) || (pair && nameMatch(pair, skels[k]) && !nameMatch(skeleton(toks[i + 1]), skels[k]));
      if (byColour || byName) out.push({ i, med: k });
    });
  });
  return out;
}

// Teach-back: did the patient say, for every medicine, all of its times of day?
// Handles "white tablet morning and night" and "morning: white and yellow" orders.
export function teachBack(text, meds) {
  const toks = norm(text).trim().split(' ').filter(Boolean);
  const mentions = medMentions(text, meds);
  const timeAt = new Map();
  toks.forEach((tok, i) => {
    for (const slot of SLOTS) if (TIME_WORDS[slot].some(w => tok.startsWith(w.toLowerCase().normalize('NFC')))) timeAt.set(i, slot);
  });
  const heard = meds.map(() => new Set());
  const firstTime = Math.min(...timeAt.keys());
  const timeFirst = mentions.length > 0 && firstTime < mentions[0].i;
  let group = [];
  let lastKind = '';
  toks.forEach((_, i) => {
    const here = mentions.filter(m => m.i === i).map(m => m.med);
    const slot = timeAt.get(i);
    if (timeFirst) {
      if (slot) { if (lastKind !== 'time') group = []; group.push(slot); lastKind = 'time'; }
      if (here.length) { here.forEach(k => group.forEach(s => heard[k].add(s))); lastKind = 'med'; }
    } else {
      if (here.length) { if (lastKind !== 'med') group = []; group.push(...here); lastKind = 'med'; }
      if (slot) { group.forEach(k => heard[k].add(slot)); lastKind = 'time'; }
    }
  });
  const wrong = meds.map((_, k) => k).filter(k => !meds[k].times.every(s => heard[k].has(s)));
  return { pass: wrong.length === 0, wrong };
}

const DOUBT = {
  offplan: ['niruthal', 'nirutha', 'kuraikk', 'maathalaama', 'skip', 'stop', 'reduce', 'double', 'extra', 'instead', 'band kar', 'chhod', 'kam kar', 'marandhutten', 'maranthutten',
    'நிறுத்த', 'குறைக்க', 'மாத்தலாமா', 'மறந்துட்டேன்', 'बंद', 'छोड़', 'कम कर', 'भूल'],
  refill: ['theernth', 'theerndh', 'theerthu', 'vaanganum', 'vaanganuma', 'refill', 'finished', 'ran out', 'khatam', 'dobara',
    'தீர்ந்து', 'தீந்து', 'வாங்கணு', 'வாங்கனு', 'ख़त्म', 'खत्म', 'दोबारा'],
};

// "Spell it" / "what does it look like" / "I didn't get the name": the patient may not know tablet names.
const INFO = {
  spell: ['spell', 'spelling', 'ஸ்பெல்லிங்', 'ஸ்பெல்', 'எழுத்து', 'ezhuthu', 'स्पेलिंग', 'स्पेल', 'अक्षर'],
  describe: ['puriyala', 'puriyalai', 'புரியல', 'புரியலை', 'peru enna', 'per enna', 'பேர் என்ன', 'பெயர் என்ன', 'எப்படி இருக்கும்', 'eppadi irukkum',
    'எந்த மாத்திரை', 'endha maathirai', 'enna maathirai', 'என்ன மாத்திரை', 'which tablet', 'what tablet', 'look like', 'shape', 'name',
    'नाम क्या', 'कैसी दिखती', 'कैसी है', 'कौन सी गोली', 'कौनसी गोली', 'समझ नहीं', 'samajh nahi'],
};
export function infoRequest(text) {
  const t = norm(text);
  for (const kind of ['spell', 'describe']) if (INFO[kind].some(e => findAt(t, e) !== -1)) return kind;
  return null;
}

// Rules answer to a doubt-line question (used when the AI is not available).
// meds: the medicines the answer is about (one when the question names one, else all).
// A listener's "keep going" while the agent talks: "haan", "ji", "ம்ம்", "சரி", "ok". Short and nothing else.
// Used for barge-in: these words over the agent's explanation must not stop it (an older patient says
// "aamaa" after every sentence). Words that ask for the floor ("ruko", "kya?", "hello?", "wait") are not here.
// Listening sounds only: "mm", "uh", "hmm", "ohh", "aah" (and "ok ok", which patients say just to keep the agent going).
// Words like yes, no, ஆமா, ஆமாம், haan, ji, சரி are answers, never listening noises.
const BACKCHANNEL = ['hmm', 'hm', 'mm', 'mmm', 'uh', 'uhh', 'huh', 'um', 'umm', 'ah', 'aah', 'oh', 'ohh', 'ooh', 'aha', 'ok', 'okay', 'ம்ம்', 'ம்', 'ஹ்ம்', 'ஓ', 'ஆ', 'ஓகே', 'हम्म', 'हम', 'ओह', 'आह', 'उह', 'ओके'];
// Yes in the languages patients use: an answer to "shall we talk in Tamil?" and to "have you taken it?".
export const YES_WORDS = ['yes', 'yeah', 'yep', 'haan', 'han', 'ha', 'haa', 'ji', 'aamaa', 'aama', 'amam', 'aamam', 'sari', 'seri', 'achha', 'acha', 'theek', 'ஆமா', 'ஆமாம்', 'ஆம்', 'சரி', 'சரிங்க', 'हाँ', 'हां', 'हा', 'जी', 'अच्छा', 'ठीक'];
// Listening sounds and fillers in any spelling: "mm mm", "hmmm", "ohh", "uhh uhh", "aah", "ம்ம்ம்", "ஓஹோ", "हम्म".
const FILLER = /^(m+|h+m+|u+h+|u+m+|a+h+|o+h+|o+|e+h+|ah+a+|uh-?huh|mm-?hmm|(?:ம்)+|ஹ்(?:ம்)+|ஓ+|ஓஹோ|ஆ+|ஆஹா|ஏ+|(?:உம்)+|हम्+|(?:हम्म)+|ओह+|ओ+|आह+|उह+|अं+)$/;
const isFiller = w => BACKCHANNEL.includes(w) || FILLER.test(w);
// Only listening, not an interruption: up to 4 such words ("ok ok", "haan haan ji", "ம்ம் சரி சரி").
export function isBackchannel(text) {
  const words = norm(text).trim().split(' ').filter(Boolean);
  return words.length > 0 && words.length <= 4 && !/\?/.test(text) && words.every(isFiller);
}

export function classifyDoubt(text, meds) {
  const c = classify(text);
  if (c.intent === 'red_flag') return { kind: 'red_flag', flag: c.flag, hits: c.hits };
  const t = norm(text);
  const has = list => list.some(e => findAt(t, e) !== -1);
  const idx = [...new Set(medMentions(text, meds).map(m => m.med))];
  const med = idx.length === 1 ? meds[idx[0]] : meds.length === 1 ? meds[0] : null;
  if (has(DOUBT.offplan)) return { kind: 'ask_doctor', med };
  if (med && has(DOUBT.refill)) return { kind: 'refill', med };
  const info = infoRequest(text);
  if (info) return { kind: info, med, meds: med ? [med] : meds };
  if (!med) return { kind: 'ask_doctor', med };
  return { kind: 'timing', med };
}

// ---------- what the agent says ----------

const sortSlots = times => SLOTS.filter(s => times.includes(s));
const TA_UM = { morning: 'morning-உம்', afternoon: 'afternoon-உம்', night: 'night-உம்' };
const TA_ONLY = { morning: 'morning மட்டும்', afternoon: 'afternoon மட்டும்', night: 'night மட்டும்' };
const TA_SLOT = { morning: 'morning', afternoon: 'afternoon', night: 'night' };
const TA_SPOKEN = { morning: 'Morning', afternoon: 'Afternoon', night: 'Night' };
// A slot's call time as spoken: the patient's own ("07:30" -> "7:30 AM") or the clinic's ("8 AM").
const callTime = (p, slot) => { const m = /^(\d{1,2}):(\d{2})$/.exec(p?.callTimes?.[slot] ?? ''); if (!m) return SLOT_TIME[slot].replace(':00', ''); const h = Number(m[1]); return `${h % 12 || 12}${m[2] !== '00' ? `:${m[2]}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
// Who is calling: the clinic's name from Settings, or the doctor's clinic ("Dr. Meena clinic").
const clinicOf = (c, lang) => c.p?.clinic || (lang === 'en' ? `${c.doctor}'s clinic` : lang === 'hi' ? `${c.doctor} के clinic` : `${c.doctor} clinic`);
// "1:25 PM" in India time, as the voice says it.
const nowIST = (at = Date.now()) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(at).replace(/\s?([ap])m$/i, (_, x) => ` ${x.toUpperCase()}M`);
const HI_SLOT = { morning: 'सुबह', afternoon: 'दोपहर', night: 'रात' };
const TA_FOOD = { after: 'after food', before: 'before food', any: '' };
const HI_FOOD = { after: 'after food', before: 'before food', any: '' };
const EN_FOOD = { after: 'after food', before: 'before food', any: '' };

const taTimes = t => { const s = sortSlots(t); return s.length === 1 ? TA_ONLY[s[0]] : s.length === 3 ? 'morning, afternoon, night மூணு வேளையும்' : s.map(x => TA_UM[x]).join(' '); };
const hiTimes = t => { const s = sortSlots(t).map(x => HI_SLOT[x]); return s.length === 1 ? `सिर्फ़ ${s[0]}` : `${s.slice(0, -1).join(', ')} और ${s.at(-1)}`; };
const enTimes = t => { const s = sortSlots(t); return s.length === 1 ? `${s[0]} only` : s.join(' and '); };
const durParts = days => !days ? null : days % 30 === 0 ? [days / 30, 'month'] : days % 7 === 0 ? [days / 7, 'week'] : [days, 'day'];
const taDur = days => { const d = durParts(days); return d ? `${d[0]} ${(d[0] > 1 ? { month: 'months', week: 'weeks', day: 'days' } : { month: 'month', week: 'week', day: 'day' })[d[1]]}` : 'டாக்டர் சொல்ற வரைக்கும்'; };
const hiDur = days => { const d = durParts(days); return d ? `${d[0]} ${{ month: 'महीने', week: 'हफ़्ते', day: 'दिन' }[d[1]]} तक` : 'डॉक्टर के कहने तक'; };
const enDur = days => { const d = durParts(days); return d ? `${d[0]} ${d[1]}${d[0] > 1 ? 's' : ''}` : 'until the doctor says'; };

const WARN = [
  [/gidd|dizz|vertigo/i, 'தலை சுத்துறது', 'चक्कर'], [/swell|oedema|edema/i, 'கால் வீக்கம்', 'पैरों में सूजन'],
  [/chest/i, 'நெஞ்சு வலி', 'सीने में दर्द'], [/breath/i, 'மூச்சு வாங்குறது', 'साँस फूलना'], [/sweat/i, 'வியர்வை', 'पसीना'],
  [/faint|unconscious|syncope/i, 'மயக்கம்', 'बेहोशी'], [/vomit/i, 'வாந்தி', 'उल्टी'], [/headache/i, 'தலைவலி', 'सिरदर्द'],
  [/bleed/i, 'ரத்தம் வர்றது', 'खून आना'], [/rash|itch/i, 'அரிப்பு', 'खुजली'], [/low sugar|hypo/i, 'சுகர் குறையறது', 'शुगर कम होना'],
];
const warnWord = (w, lang) => { const hit = WARN.find(([re]) => re.test(w)); return hit ? hit[lang === 'hi' ? 2 : 1] : w; };

function medText(lang, m) {
  const col = COLOURS[m.colour];
  if (lang === 'hi') return `${[m.name, col ? `${col.en} वाली tablet` : 'tablet', hiTimes(m.times), HI_FOOD[m.food]].filter(Boolean).join(', ')}। ${hiDur(m.days)} लेनी है।`;
  return `${[m.name, col ? `${col.en} tablet` : 'tablet', taTimes(m.times), TA_FOOD[m.food]].filter(Boolean).join(', ')}. ${taDur(m.days)} போடணும்.`;
}
const letters = name => [...String(name).toUpperCase()].filter(c => /[A-Z0-9]/.test(c)).join(', ');
function lookText(lang, m) { // "white round tablet" in the patient's language
  const col = COLOURS[m.colour], sh = SHAPES[m.shape];
  return `${col ? `${col.en} ` : ''}${sh ? `${sh.en} ` : ''}tablet`; // "white round tablet": how people say it in Tamil and Hindi too
}
const medEn = m =>`${m.name}, ${COLOURS[m.colour] ? COLOURS[m.colour].en + ' ' : ''}tablet, ${enTimes(m.times)}${m.food !== 'any' ? ', ' + EN_FOOD[m.food] : ''}, for ${enDur(m.days)}.`;

const honour = p => (p.lang === 'hi' ? 'जी' : (p.proxy ?? p.gender) === 'M' ? 'சார்' : 'மேடம்'); // "sir" / "madam" (the family member's, when one answers)
const honourEn = p => (p.lang === 'en' ? '' : p.lang === 'hi' ? 'ji' : p.gender === 'M' ? 'sir' : 'madam');
export const LANG_EN = { ta: 'Tamil', hi: 'Hindi', en: 'English' };
const names = meds => meds.map(m => m.name).join(', ');
// Tablets as an elder knows them: by colour first, then the name ("வெள்ளை கலர் Glycomet").
const looks = (lang, meds) => meds.map(m => { const c = COLOURS[m.colour]; return c ? `${lang === 'hi' ? `${c.en} वाली` : c.en} ${m.name}` : m.name; }).join(lang === 'en' ? ' and ' : lang === 'hi' ? ' और ' : ', ');

const TA_FLAG = { giddy: 'தலை சுத்துதா?', chest: 'நெஞ்சு வலிக்குதா?', breath: 'மூச்சு வாங்குதா?', swelling: 'கால் வீங்கியிருக்கா?', faint: 'மயக்கமா இருக்கா?', other: 'உடம்பு சரியில்லையா?' };
const HI_FLAG = { giddy: 'चक्कर आ रहे हैं?', chest: 'सीने में दर्द है?', breath: 'साँस फूल रही है?', swelling: 'पैरों में सूजन है?', faint: 'बेहोशी जैसा लग रहा है?', other: 'तबीयत ठीक नहीं है?' };
const EN_FLAG = { giddy: 'Are you feeling giddy?', chest: 'Do you have chest pain?', breath: 'Are you breathless?', swelling: 'Is your leg swollen?', faint: 'Do you feel faint?', other: 'Are you feeling unwell?' };

// Each key: [Tamil, Hindi, English gloss]. ctx = { p, doctor, med, meds, slot, flag, warnings }.
const TPL = {
  greet: c => [`Hello ${c.p.name} ${honour(c.p)}, நான் ${clinicOf(c, 'ta')}-ல இருந்து பேசுறேன்.`, `Hello ${c.p.name} जी, मैं ${clinicOf(c, 'hi')} से बोल रही हूँ।`, `Hello ${[c.p.name, honourEn(c.p)].filter(Boolean).join(' ')}, I'm calling from ${clinicOf(c, 'en')}.`],
  intro: () => ['உங்க tablet எப்படி சாப்பிடணும்னு சொல்றேன்.', 'आपकी दवाइयाँ कैसे लेनी हैं, बताती हूँ।', 'Let me explain how to take your tablets.'],
  med: c => [medText('ta', c.med), medText('hi', c.med), medEn(c.med)],
  warn: c => [`${c.warnings.map(w => warnWord(w, 'ta')).join(', ')} இருந்தா உடனே hospital-க்கு போங்க, இல்லனா 108-க்கு call பண்ணுங்க.`, `${c.warnings.map(w => warnWord(w, 'hi')).join(', ')} हो तो तुरंत अस्पताल जाइए या 108 पर फ़ोन कीजिए।`, `If you have ${c.warnings.join(', ')}, go to hospital at once or call 108.`],
  teachAsk: c => [`இப்போ நீங்க எப்படி சாப்பிடுவீங்கன்னு எனக்கு சொல்லுங்க ${honour(c.p)}.`, 'अब आप बताइए, आप दवाइयाँ कैसे लेंगे?', 'Now tell me how you will take them.'],
  correct: c => [`ரொம்ப சரி ${honour(c.p)}!`, 'बिल्कुल सही जी!', 'Exactly right!'],
  fix: () => ['ஒரு சின்ன correction.', 'एक छोटी सी बात।', 'One small thing.'],
  tryAgain: () => ['இன்னொரு தடவை சொல்லுங்க.', 'एक बार फिर बताइए।', 'Please tell me once more.'],
  teachFail: c => [`பரவாயில்ல ${honour(c.p)}, உங்க வீட்டுல இருக்கவங்க கிட்டயும் doctor கிட்டயும் சொல்றேன், அவங்க திரும்ப சொல்லுவாங்க.`, 'कोई बात नहीं जी, मैं आपके घरवालों और डॉक्टर को बता दूँगी, वो फिर से समझा देंगे।', 'No problem, I will tell your family and the doctor; they will go over it with you again.'],
  close: c => [`சரிங்க ${honour(c.p)}, thanks. tablet time-க்கு நானே call பண்றேன். doubt இருந்தா அப்போ கேளுங்க.`, 'ठीक है जी, थैंक यू। दवाई के टाइम पर मैं ख़ुद call करूँगी। कोई डाउट हो तो तब पूछ लीजिए।', "Thank you. I'll call you at each tablet time; ask me any doubt then."],
  // A dose call opens like a person would: hello, who is calling and why, then one gentle question.
  doseHello: c => (c.retry
    ? [`Hello ${honour(c.p)}, ${clinicOf(c, 'ta')}-ல இருந்து திரும்ப call பண்றேன். ${TA_SLOT[c.slot]} tablets பத்தி கேக்க தான்.`, `Hello ${c.p.name} जी, ${clinicOf(c, 'hi')} से फिर से call किया है, ${c.slot} की tablets के लिए।`, `Hello ${c.p.name}, it's ${clinicOf(c, 'en')} again, about your ${c.slot} tablets.`]
    : [`Hello ${c.p.name} ${honour(c.p)}, நான் ${clinicOf(c, 'ta')}-ல இருந்து பேசுறேன். உங்க ${TA_SLOT[c.slot]} tablets reminder-க்காக call பண்ணேன்.`, `Hello ${c.p.name} जी, मैं ${clinicOf(c, 'hi')} से बोल रही हूँ। आपकी ${c.slot} की tablets के reminder के लिए call किया है।`, `Hello ${c.p.name}, this is ${clinicOf(c, 'en')}. I'm calling about your ${c.slot} tablets.`]),
  doseQuestion: c => (c.retry
    ? [`இப்போ ${looks('ta', c.meds)} எடுத்துக்கிட்டீங்களா?`, `अब ${looks('hi', c.meds)} ले लीं?`, `Have you taken the ${looks('en', c.meds)} now?`]
    : [`${looks('ta', c.meds)}${c.meds.length > 1 ? ', ரெண்டும்' : ''} எடுத்துக்கிட்டீங்களா?`, `${looks('hi', c.meds)}${c.meds.length > 1 ? ', दोनों' : ''} ले लीं?`, `Have you taken the ${looks('en', c.meds)}?`]),
  doseAsk: c => [`${honour(c.p)}, ${TA_SLOT[c.slot]} tablets: ${looks('ta', c.meds)}. எடுத்துக்கிட்டீங்களா?`, `${c.p.name} जी, ${c.slot} की tablets: ${looks('hi', c.meds)}। ले लीं?`, `Your ${c.slot} tablets: the ${looks('en', c.meds)}. Have you taken them?`],
  doseThanks: c => [`Super ${honour(c.p)}, ${looks('ta', c.meds)} போட்டாச்சு. thanks.`, `बढ़िया जी, ${looks('hi', c.meds)} ले ली। थैंक यू।`, `Great, you took the ${looks('en', c.meds)}. Thank you.`],
  doseConfirm: c => [`ஒரு confirm-க்கு ${honour(c.p)}: ${looks('ta', c.meds)}${c.meds.length > 1 ? ' ரெண்டும்' : ''} எடுத்துக்கிட்டீங்க, சரியா?`, `बस confirm कर लूँ जी: ${looks('hi', c.meds)}${c.meds.length > 1 ? ', दोनों' : ''} ले लीं, सही है?`, `Just to confirm, you took ${c.meds.length > 1 ? 'both ' : ''}the ${looks('en', c.meds)}?`],
  doseLater: c => [`சரி ${honour(c.p)}, half an hour கழிச்சு call பண்றேன்.`, 'ठीक है जी, half an hour बाद फिर call करूँगी।', "Okay, I'll call you again in half an hour."],
  noise: () => ['கொஞ்சம் noise-ஆ இருக்கு, திரும்ப சொல்லுங்க.', 'आवाज़ साफ़ नहीं आई, फिर से बोलिए।', "It's a bit noisy, please say that again."],
  keypad: c => [`${honour(c.p)}, tablet போட்டீங்களா? ஆமா, இல்லன்னு மட்டும் சொல்லுங்க.`, 'जी, दवाई ले ली? बस हाँ या ना बोलिए।', 'Have you taken them? Just say yes or no.'],
  yesNo: c => [`Sorry ${honour(c.p)}, சரியா கேக்கல. ${looks('ta', c.meds)} எடுத்துக்கிட்டீங்களா?`, `माफ़ कीजिए जी, ठीक से सुनाई नहीं दिया। ${looks('hi', c.meds)} ले लीं?`, `Sorry, I didn't catch that. Have you taken the ${looks('en', c.meds)}?`],
  silence: c => [`${honour(c.p)}, கேக்குதா?`, 'जी, आवाज़ आ रही है?', 'Can you hear me?'],
  otherPerson: c => [`பரவாயில்ல. ${c.p.name} ${honour(c.p)} கிட்ட doctor clinic-ல இருந்து call பண்ணாங்கன்னு சொல்லுங்க. half an hour கழிச்சு call பண்றேன்.`, `कोई बात नहीं। ${c.p.name} जी को बताइए कि डॉक्टर के क्लिनिक से फ़ोन आया था। आधे घंटे बाद फिर करूँगी।`, `No problem. Please tell ${c.p.name} the doctor's clinic called. I'll call back in 30 minutes.`],
  flagConfirm: c => [TA_FLAG[c.flag], HI_FLAG[c.flag], EN_FLAG[c.flag]],
  redAction: () => ['உடனே hospital-க்கு போங்க, இல்லனா 108-க்கு call பண்ணுங்க. உங்க வீட்டுக்கும் inform பண்றேன்.', 'तुरंत अस्पताल जाइए या 108 पर फ़ोन कीजिए। मैं आपके घरवालों को भी बता रही हूँ।', "Go to hospital now or call 108. I'm informing your family too."],
  doubtOpen: c => [`சொல்லுங்க ${honour(c.p)}, என்ன doubt?`, 'बोलिए जी, क्या डाउट है?', "Tell me, what's your doubt?"],
  refill: c => [`ஆமா ${honour(c.p)}, ${c.med.name} ${taDur(c.med.days)} சாப்பிடணும். வீட்டுல சொல்லி வாங்கிக்கோங்க, நானும் சொல்லிடறேன்.`, `हाँ जी, ${c.med.name} ${hiDur(c.med.days)} लेनी है। घरवालों से मँगवा लीजिए, मैं भी उन्हें बता दूँगी।`, `Yes, ${c.med.name} is for ${enDur(c.med.days)}. Ask your family to get more; I will tell them too.`],
  offPlan: c => [`இதை ${c.doctor} கிட்ட கேட்டு சொல்றேன். அதுவரைக்கும் tablet-ஐ நிறுத்தாதீங்க.`, `यह मैं ${c.doctor} से पूछकर बताती हूँ। तब तक दवाई बंद मत कीजिए।`, `I'll ask ${c.doctor} and call you back. Until then, don't stop your tablets.`],
  bye: c => [`சரிங்க ${honour(c.p)}, thanks. வச்சிடறேன்.`, 'ठीक है जी, थैंक यू। रखती हूँ।', 'Thank you, goodbye.'],
  describe: c => [`${c.med.name}-னா ${lookText('ta', c.med)}, ${taTimes(c.med.times)} எடுக்கணும்.`, `${c.med.name} मतलब ${lookText('hi', c.med)}, ${hiTimes(c.med.times)} लेनी है।`, `${c.med.name} is the ${lookText('en', c.med)}, taken ${enTimes(c.med.times)}.`],
  spell: c => [`${c.med.name} spelling: ${letters(c.med.name)}. அது ${lookText('ta', c.med)}.`, `${c.med.name} की स्पेलिंग: ${letters(c.med.name)}। यह ${lookText('hi', c.med)} है।`, `${c.med.name} is spelt ${letters(c.med.name)}. It is the ${lookText('en', c.med)}.`],
  checking: c => [`ஒரு minute ${honour(c.p)}, பார்க்கறேன்.`, 'एक मिनट जी, देखती हूँ।', 'One moment, let me check.'],
  // conversational explain call: one tablet at a time
  // The call opens in English and asks; the patient answers in the language they want (no keypad).
  chooseLang: c => [`Hello ${c.p.name}, நான் ${clinicOf(c, 'ta')}-ல இருந்து பேசுறேன். Tamil, Hindi, English, எதுல பேசலாம்?`, `Hello ${c.p.name} जी, मैं ${clinicOf(c, 'hi')} से बोल रही हूँ। हिंदी, तमिल या इंग्लिश, किसमें बात करें?`, `Hello ${c.p.name}, I'm calling from ${clinicOf(c, 'en')} about your new tablets. Which language would you like, English, Tamil or Hindi?`],
  langSet: c => ['சரி, தமிழ்ல பேசறேன்.', 'ठीक है, हिंदी में बात करती हूँ।', `Okay, I'll speak ${LANG_EN[c.p.lang] ?? 'Tamil'}.`],
  checkMed: c => [`${tabletWord('ta', c.med)}, ${c.med.name}, எப்போ சாப்பிடுவீங்க ${honour(c.p)}?`, `${tabletWord('hi', c.med)}, ${c.med.name}, कब लेंगे जी?`, `When will you take the ${tabletWord('en', c.med)}, ${c.med.name}?`],
  doseAskFamily: c => [`${honour(c.p)}, ${c.p.name} அவங்க ${TA_SLOT[c.slot]} tablet போட்டாங்களா? ${looks('ta', c.meds)}.`, `${honour(c.p)}, क्या ${c.p.name} जी ने ${HI_SLOT[c.slot]} की दवाई ले ली? ${looks('hi', c.meds)}।`, `Has ${c.p.name} taken the ${c.slot} tablets: the ${looks('en', c.meds)}?`],
  doseThanksFamily: c => [`Super ${honour(c.p)}, ${c.p.name} அவங்களுக்கு ${looks('ta', c.meds)} குடுத்தாச்சுன்னு note பண்ணிட்டேன். thanks.`, `बढ़िया ${honour(c.p)}, मैंने लिख लिया कि ${c.p.name} जी को ${looks('hi', c.meds)} दे दी। थैंक यू।`, `Thank you. I've noted that ${c.p.name} has had the ${looks('en', c.meds)}.`],
  doubleDose: c => [`சரி ${honour(c.p)}, இப்போ வேற எந்த tablet-உம் போட வேண்டாம். ${c.doctor} கிட்ட இப்பவே சொல்றேன், clinic-ல இருந்து call பண்ணுவாங்க.`, `ठीक है जी, अभी और कोई दवाई मत लीजिए। मैं ${c.doctor} को अभी बताती हूँ, क्लिनिक से call आएगा।`, `Okay. Please don't take any more tablets now. I'm telling ${c.doctor} right away, and the clinic will call you.`],
  ranOut: c => [`சரி ${honour(c.p)}, ${looks('ta', c.meds)} தீந்துடுச்சுன்னு உங்க வீட்டுக்கும் ${c.doctor} கிட்டயும் இப்பவே சொல்றேன். tablet வந்ததும் போட்டுக்கோங்க.`, `ठीक है जी, ${looks('hi', c.meds)} ख़त्म हो गई है, मैं आपके घरवालों और ${c.doctor} को अभी बताती हूँ। दवाई आते ही ले लीजिए।`, `Okay. I'm telling your family and ${c.doctor} now that the ${looks('en', c.meds)} ran out. Please take it as soon as it arrives.`],
  nowTablets: c => [`இப்போ ${TA_SLOT[c.slot]}-க்கு ${c.meds.length > 1 ? `${c.meds.length} tablets` : 'ஒரு tablet'}: ${c.meds.map(m => `${lookText('ta', m)}, ${m.name}`).join('; ')}.${c.others?.length ? ` ${c.others.map(m => `${lookText('ta', m)} ${m.name}`).join(', ')} இப்போ வேண்டாம்.` : ''}`, `अभी ${HI_SLOT[c.slot]} की ${c.meds.length} tablet: ${c.meds.map(m => `${m.name}, ${lookText('hi', m)}`).join('; ')}।${c.others?.length ? ` ${c.others.map(m => `${lookText('hi', m)} ${m.name}`).join(', ')} अभी नहीं।` : ''}`, `Now, ${c.meds.length} ${c.slot} tablet${c.meds.length > 1 ? 's' : ''}: ${c.meds.map(m => `${m.name}, the ${lookText('en', m)}`).join('; ')}.${c.others?.length ? ` Not the ${c.others.map(m => lookText('en', m)).join(' or the ')} now.` : ''}`],
  // Asked again: short and in other words, never the full tablet list a second time.
  doseAskAgain: c => [[`${looks('ta', c.meds)}, ரெண்டும் போட்டாச்சா ${honour(c.p)}?`, `காலை tablet போட்டாச்சா ${honour(c.p)}?`, `அப்போ, tablet போட்டீங்களா இல்லையா ${honour(c.p)}?`][(c.n ?? 0) % 3].replace('காலை', TA_SLOT[c.slot]).replace(', ரெண்டும்', c.meds.length > 1 ? ', ரெண்டும்' : ''),
    [`दवाई ले ली ${honour(c.p)}?`, `${HI_SLOT[c.slot]} की tablet हो गई ${honour(c.p)}?`, `तो, दवाई ली या नहीं ${honour(c.p)}?`][(c.n ?? 0) % 3],
    [`So, have you taken them?`, `Done with the ${c.slot} tablets?`, `Have you had them yet?`][(c.n ?? 0) % 3]],
  // "When do you call tomorrow?": every call time (or the ones asked about).
  nextCall: c => { const all = activeSlots(c.p), t = (c.times ?? all).filter(x => all.includes(x)); const list = (t.length ? t : all).map(x => `${x} ${callTime(c.p, x)}`);
    return [`தினமும் ${list.join(', ')}-க்கு call பண்றேன் ${honour(c.p)}.`, `रोज़ ${list.join(', ')} पर call करूँगी ${honour(c.p)}।`, `I call every day at ${list.join(', ')}.`]; },
  // "What time is it?": the time now in India, and which call this is.
  timeNow: c => [`இப்போ ${nowIST()} ${honour(c.p)}. இது ${c.slot ? `${TA_SLOT[c.slot]} tablets-க்கான` : 'clinic'} call.`, `अभी ${nowIST()} बजे हैं ${honour(c.p)}। यह ${c.slot ? `${HI_SLOT[c.slot]} की tablets की` : 'clinic की'} call है।`, `It's ${nowIST()} now. This is your ${c.slot ? `${c.slot} tablets` : 'clinic'} call.`],
  canHear: c => [`ஆமா ${honour(c.p)}, நல்லா கேக்குது.`, `हाँ ${honour(c.p)}, अच्छे से सुनाई दे रहा है।`, 'Yes, I can hear you clearly.'],
  nowTabletsShort: c => [`${looks('ta', c.meds)} ${c.meds.length > 1 ? 'ரெண்டும்' : 'இது மட்டும்'} தான் ${honour(c.p)}.`, `बस ${looks('hi', c.meds)} ${honour(c.p)}।`, `Just the ${looks('en', c.meds)}.`],
  // A colour or name she checks ("white one?"): yes or no, from the prescription.
  // "The yellow one is oval, different, right?": checked against the prescription.
  looksRight: c => [`ஆமா ${honour(c.p)}, ${lookText('ta', c.med)} தான் ${c.med.name}. அது சரி தான்.`, `हाँ जी, ${lookText('hi', c.med)} ही ${c.med.name} है। वो सही है।`, `Yes, the ${lookText('en', c.med)} is ${c.med.name}. That's the right one.`],
  looksWrong: c => [`${c.med.name} ${lookText('ta', c.med)}-ஆ இருக்கணும் ${honour(c.p)}. வேற மாதிரி இருந்தா அதை இப்போ எடுக்க வேண்டாம், doctor கிட்ட கேட்டு சொல்றேன்.`, `${c.med.name} ${lookText('hi', c.med)} होनी चाहिए जी। अलग दिखे तो अभी मत लीजिए, मैं doctor से पूछकर बताती हूँ।`, `${c.med.name} should be the ${lookText('en', c.med)}. If yours looks different, don't take it now; I'll check with the doctor.`],
  // The patient greets back ("hey Meena", "வணக்கம்"): a warm hello, then the question in a few words.
  greetBack: c => [`Hello ${honour(c.p)}, நல்லா இருக்கீங்களா?`, `नमस्ते जी, आप कैसे हैं?`, `Hello ${c.p.name}, hope you're doing well.`],
  // "Only that white tablet?": no, all of this time's tablets (or yes, if it is the only one).
  onlyThis: c => (c.rest?.length
    ? [`இல்ல ${honour(c.p)}, அது மட்டும் இல்ல. ${looks('ta', c.meds)}, ரெண்டுமே இப்போ எடுக்கணும்.`, `नहीं जी, सिर्फ़ वो नहीं। ${looks('hi', c.meds)}, दोनों अभी लेनी हैं।`, `No, not only that one. Take the ${looks('en', c.meds)}, both of them, now.`]
    : [`ஆமா ${honour(c.p)}, இப்போ ${looks('ta', c.meds)} மட்டும் தான்.`, `हाँ जी, अभी सिर्फ़ ${looks('hi', c.meds)}।`, `Yes, just the ${looks('en', c.meds)} now.`]),
  isItThis: c => [c.yes ? `ஆமா ${honour(c.p)}, ${looks('ta', [c.med])}.${c.rest?.length ? ` அதோட ${looks('ta', c.rest)}.` : ''}` : `இல்ல ${honour(c.p)}, இப்போ ${looks('ta', c.meds)}.`,
    c.yes ? `हाँ ${honour(c.p)}, ${looks('hi', [c.med])}।${c.rest?.length ? ` साथ में ${looks('hi', c.rest)}।` : ''}` : `नहीं ${honour(c.p)}, अभी ${looks('hi', c.meds)}।`,
    c.yes ? `Yes, the ${looks('en', [c.med])}.${c.rest?.length ? ` And the ${looks('en', c.rest)}.` : ''}` : `No, now it's the ${looks('en', c.meds)}.`],
  // Tablets by time of day, for "which tablets tomorrow / at night?"
  scheduleAll: c => [(c.times ?? ['morning', 'afternoon', 'night']).map(t => [t, (c.p.plan?.medicines ?? c.meds ?? []).filter(m => m.times?.includes(t))]).filter(([, m]) => m.length).map(([t, m]) => `${TA_SPOKEN[t]}-க்கு ${m.map(x => `${lookText('ta', x)} ${x.name}`).join(', ')}`).join('. ') + '.' + (c.times?.length === 1 && c.times[0] !== c.slot ? ` ${c.times[0]} ${callTime(c.p, c.times[0])}-க்கு call பண்ணி remind பண்றேன்.` : ''),
    (c.times ?? ['morning', 'afternoon', 'night']).map(t => [t, (c.p.plan?.medicines ?? c.meds ?? []).filter(m => m.times?.includes(t))]).filter(([, m]) => m.length).map(([t, m]) => `${HI_SLOT[t]}: ${m.map(x => `${lookText('hi', x)} ${x.name}`).join(', ')}`).join('। ') + '।',
    (c.times ?? ['morning', 'afternoon', 'night']).map(t => [t, (c.p.plan?.medicines ?? c.meds ?? []).filter(m => m.times?.includes(t))]).filter(([, m]) => m.length).map(([t, m]) => `${t[0].toUpperCase() + t.slice(1)}: ${m.map(x => `the ${lookText('en', x)}, ${x.name}`).join('; ')}`).join('. ') + '.'],
  // Waiting on the line, said once in full, then short and varied (it was said six times on a real call).
  // Waiting while they take it: a check-in after the wait (every 10 s).
  helpCheck: c => [`${honour(c.p)}, வந்துட்டீங்களா? tablet எடுத்துக்கிட்டீங்களா?`, `जी, आ गए? tablet ले ली?`, 'Are you back? Have you taken it?'],
  helpWaitShort: c => [[`சரி ${honour(c.p)}, நான் wait பண்றேன்.`, `போட்டதும் சொல்லுங்க ${honour(c.p)}.`][(c.n ?? 0) % 2], [`ठीक है ${honour(c.p)}, मैं रुकी हूँ।`, `ले लें तो बताइए ${honour(c.p)}।`][(c.n ?? 0) % 2], ["Take your time, I'm here.", 'Tell me once you have taken it.'][(c.n ?? 0) % 2]],
  // "Is this call for morning or night?"
  // Asked again: say it another way, and that the other time gets its own call.
  thisCall: c => (c.n ? [`${TA_SPOKEN[c.slot]} tablets-க்கு தான் ${honour(c.p)}. மத்த time-க்கு அப்போ தனியா call பண்றேன்.`, `${c.slot} की tablets के लिए ही ${honour(c.p)}। बाकी time के लिए तब अलग से call करूँगी।`, `Only the ${c.slot} tablets, ${c.p.name}. I'll call separately for the other times.`]
    : [`இது ${TA_SLOT[c.slot]} tablets-க்கான call ${honour(c.p)}. இப்போ ${looks('ta', c.meds)}.`, `यह ${HI_SLOT[c.slot]} की tablets की call है ${honour(c.p)}। अभी ${looks('hi', c.meds)}।`, `This call is for your ${c.slot} tablets: the ${looks('en', c.meds)}.`]),
  helpNow: c => [`பரவாயில்ல ${honour(c.p)}. இப்போ போட்டுக்கலாமா? நான் line-லயே இருக்கேன்.`, 'कोई बात नहीं जी। अभी ले लेंगे? मैं लाइन पर ही हूँ।', "No problem. Can you take them now? I'll stay on the line."],
  helpWait: c => [`சரி ${honour(c.p)}, இப்போ எடுத்துக்கோங்க. நான் line-லயே இருக்கேன்.`, 'ठीक है जी, अभी ले लीजिए और बताइए। मैं लाइन पर हूँ।', "Okay, take it now and tell me. I'm on the line."],
  helpDone: c => [`Super ${honour(c.p)}, இப்போ எல்லா tablets-உம் போட்டாச்சு. thanks.`, 'बढ़िया जी, अब सब दवाई ले ली। थैंक यू।', 'Great, now all the tablets are taken. Thank you.'],
  rightShort: c => [`சரி ${honour(c.p)}.`, 'सही जी।', 'Right.'],
  fixMed: c => [`இல்ல ${honour(c.p)}. ${medText('ta', c.med)}`, `नहीं जी। ${medText('hi', c.med)}`, `Not quite. ${medEn(c.med)}`],
  anyDoubt: c => [`tablet பத்தி ஏதாவது doubt இருக்கா ${honour(c.p)}?`, 'दवाइयों के बारे में कोई डाउट है जी?', 'Any doubt about the tablets?'],
  reportSays: c => [`${c.doctor} உங்க report பத்தி சொல்ல சொன்னாங்க ${honour(c.p)}.`, `${c.p.name} जी, ${c.doctor} ने आपकी रिपोर्ट के बारे में बताने को कहा है।`, `${c.doctor} asked me to tell you about your report.`],
  doctorSays: c => [`${c.doctor} உங்க question-க்கு answer சொல்லியிருக்காங்க ${honour(c.p)}.`, `${c.p.name} जी, ${c.doctor} ने आपके सवाल का जवाब दिया है।`, `${c.doctor} has answered your question.`],
  anyMore: () => ['வேற ஏதாவது கேக்கணுமா?', 'और कुछ पूछना है?', 'Anything else?'],
  optOut: c => [`சரிங்க ${honour(c.p)}, இனிமே call பண்ண மாட்டேன். ${c.doctor} கிட்ட சொல்லிடறேன். thanks.`, `ठीक है जी, अब फ़ोन नहीं करूँगी। ${c.doctor} को बता दूँगी। थैंक यू।`, `Alright, I won't call again. I'll let ${c.doctor} know. Thank you.`],
  endEarly: c => [`சரிங்க ${honour(c.p)}, அப்புறம் call பண்றேன். thanks.`, 'ठीक है जी, बाद में call करूँगी। थैंक यू।', "Alright, I'll call again later. Thank you."],
};
export const LINE_KEYS = Object.keys(TPL);

const tabletWord = (lang, m) => { const col = COLOURS[m.colour]; return col ? `${col.en} tablet` : 'tablet'; };

// One agent line in the patient's language plus an English gloss for the screen.
export function line(lang, key, ctx) {
  const [ta, hi, en] = TPL[key]({ doctor: 'Dr. Meena', ...ctx });
  return { text: lang === 'hi' ? hi : lang === 'en' ? en : ta, en, lang };
}

// Words a call's speech-to-text should expect: this patient's tablets, their name, the doctor's, and the language names.
export const sttTerms = p => [...new Set([...(p.plan?.medicines ?? []).map(m => m.name), p.name, p.doctor, 'English', 'Tamil', 'Hindi'])].filter(Boolean);

// Dose shorthand that speech-to-text spells out or mishears in a dictation: "B D" -> BD, "Eau De" -> OD, "T D S" -> TDS.
export const fixDosing = text => String(text)
  .replace(/\beau de\b/gi, 'OD')
  .replace(/\b([tq])\.?\s+([di])\.?\s+([sd])\b\.?/gi, (m, a, b, c) => `${a}${b}${c}`.toUpperCase())
  .replace(/\b([bo])\.?\s+d\b\.?/gi, (m, a) => `${a.toUpperCase()}D`)
  .replace(/\bh\.?\s+s\b\.?/gi, 'HS')
  .replace(/\bs\.?\s+o\.?\s+s\b\.?/gi, 'SOS');

// Numbers a dictation's speech-to-text wrote as words: "nine point eight" -> 9.8, "eleven thousand two hundred" -> 11200,
// "one forty over ninety" -> 140 over 90, "type two" -> type 2, "L four L five" -> L4 L5, "HbA one c" -> HbA1c.
// A lone one to nine stays a word ("the left one", "three months").
const NUM_EN = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUM_WORD = Object.keys(NUM_EN).join('|');
const NUM_RUN_EN = new RegExp(String.raw`\b(?:${NUM_WORD}|point)(?:[\s-]+(?:and[\s-]+)?(?:${NUM_WORD}|hundred|thousand|point))+\b`, 'gi');
function numberRun(run) {
  const toks = run.toLowerCase().split(/[\s-]+/).filter(t => t !== 'and');
  const whole = ts => { let total = 0, cur = 0; for (const t of ts) { if (t === 'hundred') cur = (cur || 1) * 100; else if (t === 'thousand') { total += (cur || 1) * 1000; cur = 0; } else cur = cur && cur < 10 && NUM_EN[t] >= 10 ? cur * 100 + NUM_EN[t] : cur + NUM_EN[t]; } return total + cur; };
  const p = toks.indexOf('point');
  if (p !== -1) {
    const dec = toks.slice(p + 1);
    if (!dec.length || dec.some(t => !(NUM_EN[t] < 10))) return run;
    return `${p ? whole(toks.slice(0, p)) : 0}.${dec.map(t => NUM_EN[t]).join('')}`;
  }
  if (toks.every(t => NUM_EN[t] < 10)) return toks.map(t => NUM_EN[t]).join(''); // digit by digit: a code or a number read out
  return String(whole(toks));
}
export const spokenNumbers = text => String(text)
  .replace(/\bhb\s?a\s?(?:1|one)\s?c\b/gi, 'HbA1c')
  .replace(NUM_RUN_EN, numberRun)
  .replace(new RegExp(String.raw`\b(type|grade|stage|class|level)\s+(${NUM_WORD})\b`, 'gi'), (m, w, n) => `${w} ${NUM_EN[n.toLowerCase()]}`)
  .replace(/\b(ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/gi, w => NUM_EN[w.toLowerCase()])
  .replace(/\b([CTLS])[\s-]?(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g, (m, l, n) => `${l}${NUM_EN[n]}`);

// Times of day the patient mentioned ("kaalaila", "रात", "night").
export function timesSaid(text) {
  const toks = norm(text).trim().split(' ');
  return SLOTS.filter(slot => toks.some(tok => TIME_WORDS[slot].some(w => tok.startsWith(w.toLowerCase().normalize('NFC')))));
}

// A language the patient asks for by name, in any script ("Tamil la pesunga", "इंग्लिश में", "speak English").
// Stems, so suffixed forms count too: தமிழ்ல, தமிழில, இங்கிலீஷ்ல, अंग्रेज़ी में.
const LANG_WORDS = [['en', /english|inglish|இங்கிலீஷ|ஆங்கில|इंग्लिश|अंग्रेज/i], ['ta', /tamil|thamizh|தமிழ|तमिल/i], ['hi', /hindi|ஹிந்தி|இந்தி(?!ய)|हिंदी|हिन्दी/i]]; // இந்தியா is India
// The last one named wins: "I didn't say Tamil, I said Hindi" is Hindi.
export function langAsked(text = '') {
  let best = '', at = -1;
  for (const [lang, re] of LANG_WORDS) for (const m of text.matchAll(new RegExp(re.source, 'gi'))) if (m.index > at) { best = lang; at = m.index; }
  return best;
}
// The language of the script a reply is written in (speech-to-text writes Tamil and Hindi in their own scripts).
export const langOfScript = (text = '') => (/[஀-௿]/.test(text) ? 'ta' : /[ऀ-ॿ]/.test(text) ? 'hi' : /[a-z]/i.test(text) ? 'en' : '');
// Just picking up the phone ("hello?", "yes") says nothing about the language.
// A "hmm" in any script is not a language either (speech-to-text writes it as உம் or हम्म just as easily).
const PICKUP = new Set(['hello', 'helo', 'hallo', 'hi', 'hey', 'yes', 'ya', 'yeah', 'ok', 'okay', 'haan', 'han', 'hmm', 'hm', 'um', 'uh', 'sir', 'madam', 'amma', 'ji',
  'உம்', 'ம்', 'ம்ம்', 'ம்ம்ம்', 'ஹ்ம்', 'ஆ', 'ஓ', 'हम्म', 'हम', 'हूँ', 'हूं', 'उम्', 'अं']);
const noSignal = text => norm(text).trim().split(' ').every(w => PICKUP.has(w));
// The language a reply is in, unless it is only a greeting or a filler sound.
export const langOfReply = (text = '') => (noSignal(text) ? '' : langOfScript(text));

// Which language the patient chose when asked: the name of one, or simply the language they answered in.
export function langChoice(text = '') {
  const asked = langAsked(text);
  if (asked) return asked;
  return langOfReply(text);
}

// What a patient might say back for the whole plan (demo reply chips and tests).
// wrongFirst: get the first medicine's times wrong.
export function spokenPlan(meds, lang, wrongFirst = false) {
  return meds.map((m, i) => {
    let times = sortSlots(m.times);
    if (wrongFirst && i === 0) times = times.length > 1 ? [times[0]] : [SLOTS.find(s => !times.includes(s))];
    const col = COLOURS[m.colour];
    const who = col ? (lang === 'hi' ? `${col.hi} गोली` : lang === 'en' ? `${col.en} tablet` : `${col.ta} மாத்திரை`) : m.name;
    const when = lang === 'hi' ? times.map(s => HI_SLOT[s]).join(' और ') : lang === 'en' ? times.join(' and ') : times.length === 1 ? TA_SPOKEN[times[0]] : times.map(s => TA_UM[s]).join(' ');
    return `${who} ${when}`;
  }).join(', ');
}
