// API keys per provider, for free plans that run out: KEY, KEY_2, KEY_3 ... in .env, used round robin.
// A key that fails is taken out at once and the next key is tried in the same request, with no wait:
//   revoked        (401/403, "invalid key")         out for 6 h: it will not come back by itself
//   out_of_credit  (402, "credits", "quota")        out for 1 h: free credits do not refill within a call
//   rate_limited   (429, "rate limit")              out for Retry-After, else 20 s
// Anything else (500s, timeouts, bad requests) is not the key's fault: the key stays in.
// When every key of a provider is out, the one that comes back first is tried (better than nothing).
const OUT_MS = { revoked: 6 * 3600_000, out_of_credit: 3600_000, rate_limited: 20_000 };
const CREDIT = /credit|quota|insufficient[ _-]?(credit|quota|balance|funds)|(account|low|your) balance|billing|payment|exceeded your|top[ -]?up|recharge/i;
// The key is fine, the voice or model is not open to this plan: every key would fail the same way, so no key is taken out.
const RESOURCE = /plan_required|voice_not_found|model_not_found|\b(voice|model)\b.*\b(not found|not available|does not exist|requires)/i;
const RATE = /\brate[ _-]?limit|too many requests|concurrency/i;
const AUTH = /invalid[ _-]?(api[ _-]?)?key|unauthori[sz]ed|forbidden|authentication|not allowed|invalid_subscription_key|auth_error/i;

export function classify({ status = 0, text = '' } = {}) {
  const t = String(text ?? '');
  if (RESOURCE.test(t)) return null;
  if (status === 429 || RATE.test(t)) return 'rate_limited';
  if (status === 402 || CREDIT.test(t)) return 'out_of_credit';
  if (status === 401 || status === 403 || AUTH.test(t)) return 'revoked';
  return null;
}

// ELEVENLABS_API_KEY, ELEVENLABS_API_KEY_2 ... (blank and placeholder values are ignored)
const PLACEHOLDER = /^(|x+|your[_-].*|<.*>|todo|changeme|placeholder|\.\.\.)$/i;
export const keysFor = env => Object.keys(process.env)
  .filter(k => k === env || new RegExp(`^${env}_\\d+$`).test(k))
  .sort((a, b) => (Number(a.split('_').pop()) || 1) - (Number(b.split('_').pop()) || 1))
  .map(k => String(process.env[k] ?? '').trim()).filter(v => v && !PLACEHOLDER.test(v));

const pools = new Map();
class Pool {
  constructor(env) { this.env = env; this.turn = 0; this.out = new Map(); } // key -> { until, why }
  keys() { return keysFor(this.env); }
  live(now = Date.now()) { return this.keys().filter(k => (this.out.get(k)?.until ?? 0) <= now); }
  // Keys in the order to try for one request: live keys round robin, then the ones that come back soonest.
  order(now = Date.now()) {
    const all = this.keys(), live = this.live(now);
    const start = live.length ? this.turn++ % live.length : 0;
    const rr = [...live.slice(start), ...live.slice(0, start)];
    const resting = all.filter(k => !live.includes(k)).sort((a, b) => this.out.get(a).until - this.out.get(b).until);
    return [...rr, ...resting];
  }
  report(key, why, retryAfterMs = null) {
    if (!why || !key) return;
    const ms = why === 'rate_limited' && retryAfterMs ? Math.min(retryAfterMs, 120_000) : OUT_MS[why];
    this.out.set(key, { until: Date.now() + ms, why });
    console.warn(`${this.env} key ${this.keys().indexOf(key) + 1}: ${why.replace('_', ' ')}, using the next key`);
  }
  ok(key) { this.out.delete(key); }
  allOut(now = Date.now()) { return this.keys().length > 0 && !this.live(now).length; }
}
export const pool = env => { if (!pools.has(env)) pools.set(env, new Pool(env)); return pools.get(env); };

// Run fn(key) on the pool's keys until one works. A key problem moves to the next key at once; any other
// error is thrown (another key would fail the same way). err.status / err.body are read for the verdict.
export async function withPool(env, fn) {
  const p = pool(env), order = p.order();
  if (!order.length) throw Object.assign(new Error(`${env}: no key set`), { status: 0 });
  let last;
  for (const key of order) {
    try {
      const out = await fn(key);
      p.ok(key);
      return out;
    } catch (e) {
      last = e;
      const why = e.keyProblem ?? classify({ status: e.status, text: `${e.body ?? ''} ${e.message ?? ''}` });
      if (!why) throw e;
      p.report(key, why, e.retryAfterMs);
    }
  }
  throw last;
}

export const _test = { pools, classify };
