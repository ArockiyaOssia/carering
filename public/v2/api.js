// One door to the server. Routes and shapes: docs/api-contract.md.
// The real server (live.js) by default; ?api=mock answers from sample data in mock.js for demos and tests,
// ?api=live switches back. The choice is remembered in this browser.
import { handle as mock } from './mock.js';
import { handle as live, can as liveCan, GAPS } from './live.js';

const KEY = 'carering.v2.api';
const asked = new URLSearchParams(location.search).get('api');
const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
if (asked === 'live' || asked === 'mock') { try { localStorage.setItem(KEY, asked); } catch { /* private window: this visit only */ } }
// A guardian's family link and a patient's report link always read the real server.
const sharedLink = /^\/(?:family\/[\w-]{20,40}|r\/[\w-]{16})\/?$/.test(location.pathname);
let mode = sharedLink ? 'live' : asked === 'live' || asked === 'mock' ? asked : read() || 'live';

export const apiMode = () => mode;
export const demoMode = () => mode === 'mock' || new URLSearchParams(location.search).has('demo');

// Live mode goes through live.js, which maps these routes onto the backend on main (it has no /api/v2 yet).
export const api = (path, { method = 'GET', body } = {}) => (mode === 'mock' ? mock : live)(method, path, body);
// Features the live backend cannot do yet; screens hide those controls or explain them.
export const can = feature => mode === 'mock' || liveCan(feature);
export const gap = feature => (mode === 'mock' ? '' : GAPS[feature] ?? '');
