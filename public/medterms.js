// Finds medical words a dictation probably meant: spoken spine levels ("L for" -> L4), and words a letter or two
// away from a known term ("tibial" -> tibia? "glycomed" -> Glycomet). Returns suggestions only; the AI model
// weighs them against the context and the doctor accepts or rejects each one.
import { TERMS, LEXICON } from './lexicon.js';
import { skeleton, FORMULARY } from './core.js';

// Up to 50 words (Sarvam's limit) speech-to-text should expect while a doctor dictates, by screen or report kind.
// Spine levels are left out: spineLevels() below fixes those.
const PICK = { rx: ['medicine'], radiology: ['finding', 'anatomy'], lab: ['test'], opd: ['diagnosis', 'medicine'], discharge: ['diagnosis', 'procedure', 'medicine'], procedure: ['procedure', 'anatomy'], other: ['word', 'diagnosis'], auto: ['finding', 'diagnosis', 'test', 'word'] };
export function dictationTerms(kind) {
  const ok = t => t.length >= 3 && t.length <= 64 && !/^[A-Z]\d{1,2}(-[A-Z]?\d{1,2})?$/.test(t);
  const lists = (PICK[kind] ?? PICK.auto).map(k => LEXICON[k].filter(ok));
  const out = kind === 'rx' ? ['BD', 'OD', 'TDS', 'HS', 'SOS', 'after food', 'before food', 'giddiness', 'leg swelling', 'chest pain', 'breathlessness', ...Object.keys(FORMULARY).map(k => k[0].toUpperCase() + k.slice(1))] : [];
  for (let i = 0; out.length < 50 && lists.some(l => i < l.length); i++) for (const l of lists) if (i < l.length && out.length < 50) out.push(l[i]);
  return [...new Set(out)].slice(0, 50);
}

const NUM = { one: 1, two: 2, three: 3, four: 4, for: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const n = v => NUM[v.toLowerCase()] ?? Number(v);
const MAX = { C: 7, T: 12, L: 5, S: 5 };
const level = (l, v) => { const x = n(v); return x >= 1 && x <= MAX[l] ? `${l}${x}` : null; };
const W = String.raw`(one|two|three|four|for|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2})`;
// "L4 L5", "L four five", "L4-5", "L5 S1", "L for", "C five six"
const PAIR = new RegExp(String.raw`\b([CTLS])\s*-?\s*${W}\s*(?:-|to|and|,)?\s*(?:([CTLS])\s*-?\s*)?${W}\b`, 'gi');
const ONE = new RegExp(String.raw`\b([CTLS])\s*-?\s*${W}\b`, 'gi');

// Spine levels said in words or split by speech-to-text, written the way reports write them.
export function spineLevels(text) {
  const fixes = [];
  let out = text.replace(PAIR, (all, a, x, b, y) => {
    const A = a.toUpperCase(), B = (b ?? a).toUpperCase(), p = level(A, x), q = level(B, y);
    if (!p || !q || (A === B && n(y) !== n(x) + 1) || (A !== B && !(A === 'L' && B === 'S' && n(x) === 5 && n(y) === 1) && !(A === 'C' && B === 'T') && !(A === 'T' && B === 'L'))) return all;
    const fixed = `${p}-${q}`;
    if (fixed !== all) fixes.push({ heard: all, suggestion: fixed, kind: 'anatomy', sure: true });
    return fixed;
  });
  out = out.replace(ONE, (all, a, x, offset, whole) => {
    if (/^[CTLS]\d{1,2}$/.test(all)) return all;
    // "L for" only when it sits in a spine sentence; "S one" alone is too risky to touch.
    const p = level(a.toUpperCase(), x);
    if (!p || !/spine|disc|vertebr|level|lumbar|cervical|thoracic|canal|foramen|foraminal|root|bulge|herniat|protru/i.test(whole.slice(Math.max(0, offset - 80), offset + 80))) return all;
    fixes.push({ heard: all, suggestion: p, kind: 'anatomy', sure: true });
    return p;
  });
  return { text: out, fixes };
}

function lev(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const allowed = len => (len < 5 ? 0 : len < 8 ? 1 : len < 12 ? 2 : 3);
// Everyday words that look like medical terms: never "corrected".
const COMMON = new Set('the and with that this from have been there their they then than when what which will would could should about after before above below under over into onto also only some same seen mild noted along level right left both side part area small large note found shows show done take taken given gave time times days weeks month months year years pain back neck knee hand foot head chest normal patient doctor tablet daily night morning advice plan review clear stable rest fluid water food meals slight slightly bent broken damaged middle lower upper inner outer front behind near within without further other another evidence features changes change leg legs arm arms eye eyes ear ears nose mouth face skin hip hips first second third fourth fifth half whole sugar fever cough cold vomiting loose motion stools urine blood sleep walking standing sitting lying'.split(' '));
// A heard word may differ from the term's word only if it is long enough and not an everyday word.
const wordClose = (h, t) => h === t || (h.length >= 4 && !COMMON.has(h) && lev(h, t) <= Math.max(1, allowed(t.length)));
const INDEX = TERMS.map(t => ({ ...t, low: t.term.toLowerCase(), words: t.term.split(/\s+/).length, sk: skeleton(t.term) }));
const KNOWN = new Set(INDEX.map(t => t.low));

// Close matches for words of the dictation. Each: { heard, suggestion, kind, sure }.
export function findTerms(text) {
  const words = [...text.matchAll(/[A-Za-z][A-Za-z'-]*/g)].map(m => m[0]);
  const found = [];
  const seen = new Set(), covered = new Set(); // words already part of a known or suggested term
  const cover = (i, size) => { for (let k = i; k < i + size; k++) covered.add(k); };
  for (let size = 3; size >= 1; size--) for (let i = 0; i + size <= words.length; i++) if (KNOWN.has(words.slice(i, i + size).join(' ').toLowerCase())) cover(i, size);
  for (let size = 3; size >= 1; size--) {
    for (let i = 0; i + size <= words.length; i++) {
      const heard = words.slice(i, i + size).join(' '), low = heard.toLowerCase();
      if (seen.has(low) || KNOWN.has(low)) continue;
      if (words.slice(i, i + size).some((_, k) => covered.has(i + k))) continue;
      if (size === 1 && (low.length < 5 || COMMON.has(low))) continue;
      if (words.slice(i, i + size).every(w => COMMON.has(w.toLowerCase()))) continue;
      const sk = skeleton(heard);
      let best = null;
      for (const t of INDEX) {
        if (t.words !== size || t.low[0] !== low[0]) continue;
        const d = lev(low, t.low);
        if (size > 1) { const tw = t.low.split(/\s+/); if (!low.split(' ').every((w, k) => wordClose(w, tw[k]))) continue; }
        if (d <= allowed(t.low.length) && (!best || d < best.d)) best = { d, t };
        else if (!best && t.low.length >= 6 && low.length >= 6 && sk.length >= 3 && sk === t.sk && d <= allowed(t.low.length) + 1) best = { d: 9, t }; // sounds the same
      }
      if (best && best.t.low !== low) { found.push({ heard, suggestion: best.t.term, kind: best.t.kind, sure: false }); seen.add(low); cover(i, size); }
    }
  }
  return found;
}

// Both passes: spine levels rewritten (sure), other close matches offered.
export function checkTerms(text) {
  const levels = spineLevels(text);
  return { text: levels.text, suggestions: [...levels.fixes, ...findTerms(levels.text)] };
}
