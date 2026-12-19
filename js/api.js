// Data source: Bilkom's seat-map backend (bilkom.pl/grm), the service behind Bilkom's
// graphical seat picker for PKP Intercity trains. It is unofficial and undocumented;
// all URL shapes live in this one file so they are easy to change.
//
// Etiquette: calls run only when the user asks, at most MAX_PARALLEL at a time and
// at least GAP_MS apart. Nothing here reserves, holds or buys anything.

export const DEFAULT_BASE = 'https://bilkom.pl';
const GAP_MS = 350;
const MAX_PARALLEL = 2;
const TIMEOUT_MS = 25000;
const BASE_KEY = 'kto-obok.apiBase';

export function getBase() {
  try { return (localStorage.getItem(BASE_KEY) || DEFAULT_BASE).replace(/\/+$/, ''); }
  catch { return DEFAULT_BASE; }
}
export function setBase(url) {
  try {
    if (!url || url.replace(/\/+$/, '') === DEFAULT_BASE) localStorage.removeItem(BASE_KEY);
    else localStorage.setItem(BASE_KEY, url.trim());
  } catch { /* storage unavailable */ }
}

export class ApiError extends Error {
  constructor(kind, message, detail) { super(message); this.kind = kind; this.detail = detail; }
}

// Simple pacer: limits parallelism and spaces request starts.
// A cancelled request leaves the queue at once, so it never holds up the next check.
let active = 0, lastStart = 0, pumpTimer = null;
const queue = [];
const cancelled = () => new ApiError('aborted', 'Cancelled');
function pump() {
  while (active < MAX_PARALLEL && queue.length) {
    const wait = Math.max(0, lastStart + GAP_MS - Date.now());
    if (wait > 0) { if (!pumpTimer) pumpTimer = setTimeout(() => { pumpTimer = null; pump(); }, wait); return; }
    const job = queue.shift();
    job.detach();
    active++; lastStart = Date.now();
    job.run().finally(() => { active--; pump(); });
  }
}
function paced(fn, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(cancelled()); return; }
    const onAbort = () => {
      const i = queue.indexOf(job);
      if (i >= 0) { queue.splice(i, 1); reject(cancelled()); }
    };
    const job = {
      run: () => fn().then(resolve, reject),
      detach: () => signal?.removeEventListener('abort', onAbort),
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    queue.push(job);
    pump();
  });
}

async function post(path, body, { signal, as = 'json' } = {}) {
  return paced(async () => {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal?.aborted) throw cancelled();
      const ctrl = new AbortController();
      const onAbort = () => ctrl.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      try {
        const res = await fetch(getBase() + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ctrl.signal,
          credentials: 'omit',
          cache: 'no-store',
        });
        if (res.status >= 500 && attempt === 0) { lastErr = new ApiError('server', `HTTP ${res.status}`); await sleep(800); continue; }
        if (!res.ok) throw new ApiError(res.status === 400 ? 'bad-request' : res.status >= 500 ? 'server' : 'http', `HTTP ${res.status}`, await safeText(res));
        const text = await res.text();
        if (as === 'text') return text;
        if (!text.trim()) return {};
        try { return JSON.parse(text); } catch { throw new ApiError('format', 'Unexpected response format', text.slice(0, 200)); }
      } catch (e) {
        if (e instanceof ApiError) throw e;
        if (signal?.aborted) throw cancelled();
        lastErr = new ApiError(ctrl.signal.aborted ? 'timeout' : 'network', ctrl.signal.aborted ? 'Request timed out' : 'Network error', String(e));
        if (attempt === 0) { await sleep(800); continue; }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }
    if (signal?.aborted) throw cancelled();
    throw lastErr;
  }, signal);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function safeText(res) { try { return (await res.text()).slice(0, 300); } catch { return ''; } }

const common = { type: 'CARRIAGE', returnAllSectionsAvailableAtStationFrom: true, returnBGMRecordsInfo: false };

/** Whole train, user's trip. Stations are HAFAS/EVA ids; times are Warsaw local 'YYYY-MM-DDTHH:MM:SS'. */
export function fetchJourney({ train, fromEva, toEva, dep, arr }, opts) {
  return post('/grm', { ...common, stationFrom: fromEva, stationTo: toEva, stationNumberingSystem: 'HAFAS',
    vehicleNumber: train, departureDate: dep, arrivalDate: arr }, opts);
}

/** One segment between two stops of the journey (EPA ids and times copied from the journey's stops). */
export function fetchSegment({ train, fromEpa, toEpa, dep, arr }, opts) {
  return post('/grm', { ...common, stationFrom: fromEpa, stationTo: toEpa, stationNumberingSystem: 'EPA',
    vehicleNumber: train, departureDate: dep, arrivalDate: arr }, opts);
}

/** Car drawing (SVG, same format as PKP Intercity's seat picker). Geometry only; state comes from fetchJourney. */
export function fetchLayoutSvg({ train, fromEva, toEva, dep, arr, car }, opts) {
  return post('/grm/wagon/schemat/svg/availableIC', { stationFrom: fromEva, stationTo: toEva,
    stationNumberingSystem: 'HAFAS', vehicleNumber: train, carriageNumber: car,
    departureDate: dep, arrivalDate: arr, category: 'IC' }, { ...opts, as: 'text' });
}

/** Station name for an EPA id not in the bundled list (short id: 5100137 -> 137). */
export async function fetchEpaName(epa, opts) {
  const short = epa > 5100000 && epa < 5200000 ? epa - 5100000 : epa;
  const text = await post('/grm/epaStationName', { epaId: short }, { ...opts, as: 'text' });
  const t = (text || '').trim();
  return t && !t.startsWith('{') && !t.startsWith('<') ? t : '';
}
