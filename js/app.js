import * as api from './api.js';
import { loadStations, searchStations, resolveStation, stationByEva, stationByEpa } from './stations.js';
import { parseLayoutSvg, mergeSpotProps, detectCompartments, neighbours, numberingNeighbours, guessCarKind, isBerthType, CLOSE_RELS } from './layout.js';
import { FREE, TAKEN, HELD, BLOCKED, warsawNow, findCar, carNumbers, segmentsOf, initMatrix, applySegment, overall, freeOptions,
  reservationMode, missingStretches, intervals, HOLD_LABEL_KEYS } from './occupancy.js';
import { carMapSvg, timelineHtml, describeSeat, esc, hhmm, glyph, tripRuns } from './render.js';
import { t, tn, setLang, getLang, locale, applyI18n } from './i18n.js';

const $ = id => document.getElementById(id);
const K = { recent: 'kto-obok.recent', last: 'kto-obok.last', prefs: 'kto-obok.prefs', layout: 'kto-obok.layout.v2.', oldLayout: 'kto-obok.layout.v1.' };
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
let prefs = { moreRels: false, autoDetail: false, ...store.get(K.prefs, {}) };

class UserError extends Error { constructor(key, vars) { super(key); this.key = key; this.vars = vars; } }
const cancelled = () => new api.ApiError('aborted', 'Cancelled');
const isAbort = e => e instanceof api.ApiError && e.kind === 'aborted';
const alive = signal => { if (signal.aborted) throw cancelled(); };

// ------------------------------------------------------------------ state
let S = null;          // current result (plain data, also saved for offline viewing)
let loading = null;    // {ctrl, kind: 'check' | 'sweep'} while something is being fetched
let crop = true;
let mapFocus = null;   // seat that holds the map's single tab stop (roving tabindex)
let mapActive = false; // the user is working on the map: keep it in place when the list above it grows or shrinks
let lastPinned = null; // seat picked last, named in the hint under the map
const pinned = new Set();

const stationLabel = epa => S?.names?.[epa] || stationByEpa(epa)?.label || String(epa);
const tripKey = r => [r.train, r.date, r.from.eva, r.to.eva, r.car, r.seat].join('|');
const sameTrip = (a, b) => !!(a && b && a.from && b.from && a.to && b.to && tripKey(a) === tripKey(b));
const today = () => warsawNow().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
// The earliest travel date accepted: an overnight train that left yesterday may still be under way.
const minDate = () => addDays(today(), -1);
const validDate = d => { const t = /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? Date.parse(d + 'T12:00:00Z') : NaN; return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === d; };
const isBerth = car => isBerthType(car?.serviceType);

// ------------------------------------------------------------------ form + autocomplete
const combos = new Map();
function setupAutocomplete(input, list) {
  let items = [], active = -1, blurTimer = 0;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const choose = st => {
    input.value = st.label; input.dataset.eva = st.eva; clearFieldError(input.id); close();
  };
  const draw = () => {
    list.innerHTML = items.map((s, i) => `<li role="option" id="${list.id}-${i}" aria-selected="${i === active}" data-i="${i}">`
      + `<span>${esc(s.label)}</span>${s.full && s.full !== s.name ? `<small>${esc(s.name)}</small>` : s.cc && s.cc !== 'PL' ? `<small>${esc(s.cc)}</small>` : ''}</li>`).join('');
    list.hidden = !items.length;
    input.setAttribute('aria-expanded', String(!!items.length));
    if (active >= 0 && items.length) input.setAttribute('aria-activedescendant', `${list.id}-${active}`); else input.removeAttribute('aria-activedescendant');
  };
  const open = () => { clearTimeout(blurTimer); items = searchStations(input.value, 8); active = items.length ? 0 : -1; draw(); };
  input.addEventListener('input', () => { delete input.dataset.eva; open(); });
  input.addEventListener('focus', () => { if (input.value && !input.dataset.eva) open(); });
  input.addEventListener('keydown', e => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { active = (active + 1) % items.length; draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; draw(); e.preventDefault(); }
    else if (e.key === 'Enter' && active >= 0) { choose(items[active]); e.preventDefault(); }
    else if (e.key === 'Escape') close();
  });
  list.addEventListener('pointerdown', e => { const li = e.target.closest('li'); if (li) { e.preventDefault(); choose(items[+li.dataset.i]); } });
  input.addEventListener('blur', () => { blurTimer = setTimeout(close, 120); });
  combos.set(input.id, { open });
}

function setStation(input, eva) {
  const st = stationByEva(eva);
  if (st) { input.value = st.label; input.dataset.eva = st.eva; }
}

const FIELDS = ['train', 'date', 'time', 'from', 'to', 'car', 'seat'];
function fieldErrorEl(id) {
  let el = $('err-' + id);
  if (!el) {
    el = document.createElement('small');
    el.id = 'err-' + id; el.className = 'ferr';
    $(id).insertAdjacentElement('afterend', el);
  }
  return el;
}
function describedBy(input, id, on) {
  const ids = new Set((input.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
  if (on) ids.add(id); else ids.delete(id);
  if (ids.size) input.setAttribute('aria-describedby', [...ids].join(' ')); else input.removeAttribute('aria-describedby');
}
function clearFieldError(id) {
  const input = $(id);
  input.removeAttribute('aria-invalid');
  const el = $('err-' + id);
  if (el) { el.textContent = ''; el.hidden = true; delete el.dataset.i18n; }
  describedBy(input, 'err-' + id, false);
}
function showFieldErrors(errs) {
  for (const id of FIELDS) clearFieldError(id);
  for (const [id, key, vars] of errs) {
    const input = $(id), el = fieldErrorEl(id);
    if (el.textContent) continue;
    el.textContent = t(key, vars); el.hidden = false;
    if (!vars) el.dataset.i18n = key; // redrawn by applyI18n() after a language switch
    input.setAttribute('aria-invalid', 'true');
    describedBy(input, el.id, true);
  }
}

function readForm() {
  const errs = [];
  const trainTxt = $('train').value.trim();
  const train = Number((trainTxt.match(/\d{2,6}/) || [])[0]);
  if (!train) errs.push(['train', 'err_train']);
  const date = $('date').value;
  if (!validDate(date)) errs.push(['date', 'err_date']);
  else if (date < minDate()) errs.push(['date', 'err_past']);
  const rawTime = $('time').value.trim();
  const time = /^\d{2}:\d{2}/.test(rawTime) ? rawTime.slice(0, 5) : '';
  if (rawTime && !time) errs.push(['time', 'err_time']);
  const ambiguous = [];
  const pick = id => {
    const el = $(id);
    let st = el.dataset.eva ? stationByEva(el.dataset.eva) : null;
    if (!st && el.value.trim()) { st = resolveStation(el.value); if (st) setStation(el, st.eva); else ambiguous.push(id); }
    if (!st) errs.push([id, id === 'from' ? 'err_station_from' : 'err_station_to']);
    return st;
  };
  const from = pick('from'), to = pick('to');
  if (from && to && from.eva === to.eva) errs.push(['to', 'err_same']);
  const car = Number($('car').value.replace(/\D/g, ''));
  if (!car) errs.push(['car', 'err_car']);
  const seat = Number($('seat').value.replace(/\D/g, ''));
  if (!seat) errs.push(['seat', 'err_seat']);
  showFieldErrors(errs);
  if (errs.length) {
    const first = $(errs[0][0]);
    first.focus();
    first.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (ambiguous.includes(errs[0][0]) && first.value.trim()) combos.get(errs[0][0])?.open();
    throw new UserError(errs[0][1], errs[0][2]);
  }
  return { train, trainTxt, date, time, from: { eva: from.eva, label: from.label }, to: { eva: to.eva, label: to.label }, car, seat };
}

function fillForm(inp) {
  $('train').value = inp.trainTxt || (inp.train ? String(inp.train) : '');
  if (inp.date) $('date').value = inp.date;
  $('time').value = inp.time || '';
  if (inp.from?.eva) setStation($('from'), inp.from.eva);
  if (inp.to?.eva) setStation($('to'), inp.to.eva);
  $('car').value = inp.car || ''; $('seat').value = inp.seat || '';
  for (const id of FIELDS) clearFieldError(id);
}

// ------------------------------------------------------------------ status line
// The status is kept as a function so that it can be redrawn in the other language.
let statusNow = null;
function drawStatus() {
  const el = $('status');
  el.className = 'status' + (statusNow?.kind ? ' ' + statusNow.kind : '');
  el.innerHTML = statusNow ? statusNow.html() : '';
}
function setStatus(html, kind = '') { statusNow = { html, kind }; drawStatus(); }
/**
 * Message vars may hold raw times, formatted only when the text is drawn, so that a language switch
 * also changes the dates: {d: 'YYYY-MM-DD'} -> date, {dt: ts} -> date and time, {when: ts} -> time (date too when not today).
 */
const fmtVars = v => v && Object.fromEntries(Object.entries(v).map(([k, x]) => [k,
  x && typeof x === 'object' ? (x.d ? fmtDate(x.d) : x.dt ? fmtDateTime(x.dt) : x.when ? fmtWhen(x.when) : '') : x]));
const tv = (key, vars) => t(key, fmtVars(vars));
const say = (key, vars, kind = '') => setStatus(() => esc(tv(key, vars)), kind);
const clearStatus = () => { statusNow = null; drawStatus(); };
function progress(done, total) {
  setStatus(() => `${esc(t('loading_segments', { done, total }))}<span class="bar"><i style="width:${Math.round(100 * done / Math.max(1, total))}%"></i></span>`, 'busy');
}
function sayAsOf() {
  if (S) say(navigator.onLine === false ? 'offline_last' : 'as_of', { time: { when: S.asOf } }, 'quiet');
}
function errorKey(e) {
  if (e instanceof UserError) return [e.key, e.vars];
  if (e instanceof api.ApiError) {
    if (e.kind === 'aborted') return null;
    if (e.kind === 'network' && navigator.onLine === false) return ['err_offline'];
    return [{ timeout: 'err_timeout', 'bad-request': 'err_bad_request', format: 'err_format' }[e.kind] || 'err_network'];
  }
  console.error(e);
  return ['err_network'];
}
function sayError(e) {
  const k = errorKey(e);
  if (!k) return;
  if (!S || e instanceof UserError) return say(k[0], k[1], 'err');
  // A result is on screen and could not be refreshed: say how old it is.
  const when = { time: { when: S.asOf } };
  if (k[0] === 'err_offline') return say('offline_last', when, 'err');
  if (k[0] === 'err_network' || k[0] === 'err_timeout') return say('refresh_failed', when, 'err');
  setStatus(() => esc(`${tv(k[0], k[1])} ${tv('result_from', when)}`), 'err');
}

// ------------------------------------------------------------------ loading (one thing at a time)
function setBusy(on) {
  const a = document.activeElement?.id; // read first: Chrome drops the focus of a button as soon as it is hidden or disabled
  $('go').disabled = on; $('againBtn').disabled = on;
  if (on) $('detailBtn').hidden = true; // shown again by renderResult() when loading ends
  $('stopBtn').hidden = !on;
  $('status').setAttribute('aria-busy', String(on));
  // the button that was used hides or disables itself: keep the keyboard focus on the button that takes its place
  if (on && ['go', 'againBtn', 'detailBtn'].includes(a)) $('stopBtn').focus({ preventScroll: true });
  if (!on && a === 'stopBtn') (!$('stub').hidden ? $('againBtn') : $('go')).focus({ preventScroll: true });
}
function begin(kind) {
  loading?.ctrl.abort();
  const ctrl = new AbortController();
  loading = { ctrl, kind };
  setBusy(true);
  return ctrl;
}
function end(ctrl) {
  if (loading?.ctrl !== ctrl) return;
  loading = null;
  setBusy(false);
  if (S) renderResult();
}
/** Stop whatever is loading and leave the screen in a sane state. */
function stop() {
  if (!loading) return;
  const hadFocus = document.activeElement === $('stopBtn');
  loading.ctrl.abort();
  loading = null;
  setBusy(false);
  if (S) { S.sweeping = false; say('stopped', { time: { when: S.asOf } }, 'quiet'); renderResult(); }
  else clearStatus();
  // the Stop button hides itself: move the focus to the button that starts the check again
  if (hadFocus) (!$('stub').hidden ? $('againBtn') : $('go')).focus();
}

// ------------------------------------------------------------------ the check
const hasData = j => j && Array.isArray(j.stops) && j.stops.length > 1 && Array.isArray(j.carriages) && j.carriages.length;
const firstDep = j => j.stops[0].epaDepartureDate || j.stops[0].skrjDepartureDate;
const lastArr = j => { const s = j.stops[j.stops.length - 1]; return s.epaArrivalDate || s.skrjArrivalDate; };
const hm = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const nearTime = (ts, time) => { const d = Math.abs(hm(ts.slice(11, 16)) - hm(time)); return Math.min(d, 1440 - d) <= 5; };

async function findJourney(inp, signal) {
  const q = (dep, arr) => api.fetchJourney({ train: inp.train, fromEva: inp.from.eva, toEva: inp.to.eva, dep, arr }, { signal });
  // A query for one instant returns any run whose trip includes it, so check that the run leaves on the chosen day and time.
  const at = async (date, time) => {
    const ts = `${date}T${time}:00`;
    try { return await q(ts, ts); } catch (e) { if (isAbort(e) || !['bad-request', 'server', 'http', 'format'].includes(e.kind)) throw e; return null; }
  };
  const onDate = j => hasData(j) && firstDep(j).slice(0, 10) === inp.date;
  const ok = j => onDate(j) && (!inp.time || nearTime(firstDep(j), inp.time));
  let first = null;
  if (inp.time) {
    first = await at(inp.date, inp.time);
    if (ok(first)) return { j: first };
  }
  const j = await q(`${inp.date}T00:00:00`, `${inp.date}T23:59:00`);
  if (!hasData(j)) return { j: null };
  if (ok(j)) return { j };
  // The window also catches a run that left the day before and arrives on this date (night trains).
  // Ask for the run that leaves on the chosen date at that run's clock time (once; not the time already asked).
  const tm = firstDep(j).slice(11, 16);
  const j2 = onDate(j) ? null : inp.time === tm ? first : await at(inp.date, tm);
  const pickJ = [j, j2, first].find(onDate) || j;
  if (ok(pickJ)) return { j: pickJ };
  const dep = firstDep(pickJ);
  return { j: pickJ, warn: { key: 'warn_run', vars: { station: inp.from.label, date: { d: dep.slice(0, 10) }, time: hhmm(dep) } } };
}

// EPA numbers of Polish stations are 51xxxxx; the bundled list knows the country of most others.
const isPolishEpa = n => { const st = stationByEpa(n); return st ? st.cc === 'PL' : n >= 5100000 && n < 5200000; };

/** The car drawing is only served for a trip inside Poland; for an international trip use its Polish part. */
function layoutTrip(inp, j) {
  const plFrom = stationByEva(inp.from.eva)?.cc === 'PL', plTo = stationByEva(inp.to.eva)?.cc === 'PL';
  const own = { fromEva: inp.from.eva, toEva: inp.to.eva, dep: firstDep(j), arr: lastArr(j) };
  if (plFrom && plTo) return own;
  const pl = j.stops.map(s => ({ s, st: stationByEpa(s.stationNumber) })).filter(x => x.st && x.st.cc === 'PL');
  if (pl.length < 2) return own;
  const a = pl[0], b = pl[pl.length - 1];
  return { fromEva: a.st.eva, toEva: b.st.eva, dep: a.s.epaDepartureDate || a.s.skrjDepartureDate, arr: b.s.epaArrivalDate || b.s.skrjArrivalDate };
}

/** A cached drawing fits when it has a numbered place for your seat and for every seat in the seat list
 *  that can be sold (some drawings leave out the numbers of seats that are never for sale). */
function fits(layout, spots, seat) {
  const nrs = new Set((layout?.seats || []).filter(s => !s.ghost).map(s => s.nr));
  return nrs.has(Number(seat)) && spots.every(sp => nrs.has(Number(sp.number)) || (sp.status === 'BLOCKED' && Number(sp.number) !== Number(seat)));
}

async function getLayout(inp, j, car, spots, signal) {
  if (!car.schema || isBerth(car)) return null;
  const key = `${K.layout}${car.schema}|${car.epaType ?? ''}`;
  const cached = store.get(key, null);
  if (cached && fits(cached, spots, inp.seat)) return cached;
  say('loading_layout');
  try {
    const svg = await api.fetchLayoutSvg({ train: inp.train, car: inp.car, ...layoutTrip(inp, j) }, { signal });
    alive(signal);
    const layout = parseLayoutSvg(svg);
    if (fits(layout, spots, inp.seat)) store.set(key, layout);
    return layout;
  } catch (e) {
    if (isAbort(e)) throw e;
    return null;
  }
}

async function check(inp, opts = {}) {
  const ctrl = begin('check');
  const signal = ctrl.signal;
  if (!sameTrip(S?.inp, inp)) { pinned.clear(); mapFocus = null; lastPinned = null; hideResult(); S = null; }
  say('loading_train');
  try {
    const { j, warn } = await findJourney(inp, signal);
    alive(signal);
    if (!j) throw new UserError('err_no_train', { train: inp.trainTxt || inp.train, date: { d: inp.date }, from: inp.from.label, to: inp.to.label });
    const found = findCar(j, inp.car);
    if (found.error) {
      const key = { NO_CAR: 'err_no_car', OTHER_PORTION: 'err_other_portion', TURNED_OFF: 'err_turned_off', NO_SEATS: 'err_no_seats' }[found.error];
      throw new UserError(key, { car: inp.car, cars: carNumbers(j).join(', ') || t('none') });
    }
    const car = found.car;
    const spots = car.spots;
    if (!spots.some(s => Number(s.number) === inp.seat)) {
      const nums = spots.map(s => Number(s.number));
      throw new UserError('err_no_seat', { seat: inp.seat, car: inp.car, range: `${Math.min(...nums)}–${Math.max(...nums)}` });
    }
    const now = warsawNow();
    const warnings = warn ? [warn] : [];
    const dep = firstDep(j), arr = lastArr(j);
    const past = arr < now;
    if (past) warnings.push({ key: 'warn_arrived', vars: { station: inp.to.label, date: { d: arr.slice(0, 10) }, time: hhmm(arr) } });
    else if (dep < now) warnings.push({ key: 'warn_departed', vars: { station: inp.from.label, date: { d: dep.slice(0, 10) }, time: hhmm(dep) } });
    if (j.stops.some(s => !isPolishEpa(s.stationNumber))) warnings.push({ key: 'warn_intl' });
    // Extra cars that are not in the published composition (no baseOrder) and fully free may not be on sale yet.
    if (car.baseOrder == null && spots.every(s => s.status === 'AVAILABLE')) warnings.push({ key: 'warn_newcar', vars: { car: inp.car } });

    // car drawing (geometry only; cached per layout id)
    let layout = await getLayout(inp, j, car, spots, signal);
    if (layout) {
      mergeSpotProps(layout, spots);
      detectCompartments(layout.seats, car.compartmentType, layout.decor);
      if (!layout.seats.some(s => s.nr === inp.seat && !s.ghost)) layout = null;
    }
    if (!layout && !isBerth(car)) warnings.push({ key: 'warn_layout' });

    const relsAll = layout
      ? neighbours(layout.seats, inp.seat)
      : numberingNeighbours(inp.seat, guessCarKind(spots, car.compartmentType), new Set(spots.map(s => Number(s.number))));

    const segs = segmentsOf(j.stops);
    const matrix = initMatrix(spots, segs.length, now);

    const names = {};
    for (const s of j.stops) names[s.stationNumber] = stationByEpa(s.stationNumber)?.label || '';

    const next = {
      inp, asOf: now, vehicle: j.vehicle || {}, firstDep: dep, lastArr: arr, past,
      car: { number: car.carriageNumber, schema: car.schema || '', compartmentType: car.compartmentType || '', serviceType: car.serviceType,
        services: car.additionalServices || [], cls: spotClass(spots.find(s => Number(s.number) === inp.seat)) },
      seatProps: spots.find(s => Number(s.number) === inp.seat)?.properties || [],
      layout, relsAll, segs, matrix, names, warnings, failedIdx: [], sweeping: false,
    };
    next.detail = missingStretches(matrix, segs.length).length === 0;
    await fillMissingNames(next, signal);
    alive(signal);
    S = next;
    showResult();
    if (opts.focus) $('verdictHead')?.focus(); // now, not after the stretch detail: renderResult() keeps it there
    saveRecent(inp, arr);
    saveLast();

    if (!S.detail && !past && (prefs.autoDetail || wantedSeats().some(needsDetail))) await sweep(S, signal, missingStretches(S.matrix, S.segs.length));
    alive(signal);
    sayAsOf();
  } catch (e) {
    if (isAbort(e)) return;
    sayError(e);
    if (!S) { $('formCard').hidden = false; }
  } finally {
    end(ctrl);
  }
}

async function fillMissingNames(cur, signal) {
  const missing = cur.segs.flatMap(g => [g.from, g.to]).filter((e, i, a) => !cur.names[e] && a.indexOf(e) === i);
  for (const epa of missing.slice(0, 6)) {
    try { cur.names[epa] = await api.fetchEpaName(epa, { signal }); } catch (e) { if (isAbort(e)) throw e; /* keep the number */ }
  }
}

/** Seats the user is looking at: the visible neighbours and the seats picked on the map. */
const wantedSeats = () => [...visibleRels().map(r => r.nr), ...pinned];
const needsDetail = nr => overall(S?.matrix.get(nr)) === 'pending';

/** Consecutive runs in a sorted list of indexes: [1,2,5] -> [[1,2],[5]]. */
function runsOf(idx) {
  const out = [];
  for (const i of idx) { const r = out[out.length - 1]; if (r && r[r.length - 1] === i - 1) r.push(i); else out.push([i]); }
  return out;
}

/**
 * Load the seat states of each stretch in `idxs` (one request per stretch).
 * A stop where the train only waits and passengers cannot board makes both stretches next to it answer empty.
 * Such empty stretches are asked again together, as one stretch, and the stop between them is then dropped
 * from the route. A single empty stretch is not that case: it counts as failed and can be retried.
 */
async function sweep(cur, signal, idxs) {
  if (cur.sweeping || !idxs.length) return;
  cur.sweeping = true;
  let total = idxs.length, done = 0;
  const failed = new Set(), empty = [], merged = [];
  const now = warsawNow();
  const show = () => { if (S === cur) { progress(done, total); scheduleRender(); } };
  const load = async (a, b) => {
    const r = await api.fetchSegment({ train: cur.inp.train, fromEpa: cur.segs[a].from, toEpa: cur.segs[b].to, dep: cur.segs[a].dep, arr: cur.segs[b].arr }, { signal });
    alive(signal);
    return r;
  };
  /** Write the answer for stretches a..b; false when it has no usable data for the car. */
  const apply = (r, a, b) => {
    const idx = Array.from({ length: b - a + 1 }, (_, k) => a + k);
    const f = findCar(r, cur.inp.car);
    if (f.error) { idx.forEach(i => failed.add(i)); return false; }
    applySegment(cur.matrix, idx, f.car.spots, now);
    idx.forEach(i => failed.delete(i));
    return true;
  };
  show();
  try {
    await Promise.all(idxs.map(async i => {
      try {
        const r = await load(i, i);
        if (!r?.carriages?.length) empty.push(i); else apply(r, i, i);
      } catch (e) {
        if (isAbort(e)) throw e;
        failed.add(i);
      }
      done++; show();
    }));
    // Runs of empty stretches, split at stops with timetable times (those are real passenger stops).
    const pieces = [];
    for (const run of runsOf(empty.sort((a, b) => a - b))) {
      let piece = [];
      for (const i of run) { piece.push(i); if (!cur.segs[i].soft) { pieces.push(piece); piece = []; } }
      if (piece.length) pieces.push(piece);
    }
    for (const piece of pieces) {
      const a = piece[0], b = piece[piece.length - 1];
      if (a === b) { failed.add(a); continue; }
      total++; show();
      try {
        const r = await load(a, b);
        if (r?.carriages?.length && apply(r, a, b)) merged.push([a, b]);
        else piece.forEach(i => failed.add(i));
      } catch (e) {
        if (isAbort(e)) throw e;
        piece.forEach(i => failed.add(i));
      }
      done++; show();
    }
    // Drop the stops inside merged stretches from the route (right to left, so earlier indexes stay valid).
    for (const [a, b] of merged.sort((x, y) => y[0] - x[0])) {
      const k = b - a, g = cur.segs;
      g.splice(a, k + 1, { ...g[a], to: g[b].to, arr: g[b].arr, soft: g[b].soft, mins: g.slice(a, b + 1).reduce((m, x) => m + x.mins, 0) });
      for (const row of cur.matrix.values()) row.states.splice(a + 1, k);
      const moved = [...failed].map(i => (i > b ? i - k : i));
      failed.clear(); moved.forEach(i => failed.add(i));
    }
    if (S === cur) {
      cur.failedIdx = [...failed].sort((x, y) => x - y);
      cur.detail = !cur.failedIdx.length && missingStretches(cur.matrix, cur.segs.length).length === 0;
      // cur.asOf stays the time of the whole-trip check: a retry of some stretches does not make the rest newer
      cur.sweeping = false;
      renderResult(); saveLast();
      sayAsOf();
    }
  } finally {
    cur.sweeping = false;
  }
}

function startSweep() {
  if (!S || loading || S.sweeping) return;
  const cur = S;
  const idx = cur.failedIdx.length ? cur.failedIdx : missingStretches(cur.matrix, cur.segs.length);
  const ctrl = begin('sweep');
  sweep(cur, ctrl.signal, idx).catch(e => { if (!isAbort(e)) sayError(e); }).finally(() => end(ctrl));
}

// ------------------------------------------------------------------ rendering
let rafPending = false;
function scheduleRender() { if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; renderResult(); }); } }

function visibleRels() {
  return (S?.relsAll || []).filter(r => prefs.moreRels || CLOSE_RELS.has(r.rel));
}
const spotClass = sp => ((sp?.properties || []).includes('CLASS_1') ? 1 : 2);

function hideResult() {
  $('result').hidden = true; $('stub').hidden = true; $('formCard').hidden = false;
  document.body.classList.remove('has-result');
}
function showResult() {
  $('formCard').hidden = true;
  $('stub').hidden = false;
  $('result').hidden = false;
  document.body.classList.add('has-result');
  renderStub();
  renderResult();
  centreOwnSeat();
}
/** On a wide screen the whole car may be wider than the card: scroll so that the user's seat is in view. */
function centreOwnSeat() {
  const mapEl = $('map');
  const own = mapEl.querySelector('[data-own]');
  if (!own || mapEl.scrollWidth <= mapEl.clientWidth) return;
  const r = own.getBoundingClientRect(), m = mapEl.getBoundingClientRect();
  mapEl.scrollLeft += (r.left + r.width / 2) - (m.left + m.width / 2);
}

function renderStub() {
  const { inp, vehicle } = S;
  const name = vehicle.name ? ` ${vehicle.name}` : '';
  $('stubTrain').textContent = `${inp.trainTxt && /\D/.test(inp.trainTxt) ? inp.trainTxt.toUpperCase() : inp.train}${name}`;
  const nextDay = S.lastArr.slice(0, 10) > S.firstDep.slice(0, 10) ? ' (+1)' : '';
  $('stubRoute').textContent = `${fmtDate(S.firstDep.slice(0, 10))} · ${inp.from.label} ${hhmm(S.firstDep)} → ${inp.to.label} ${hhmm(S.lastArr)}${nextDay}`;
  const berth = isBerth(S.car);
  const pl = berth ? '' : S.seatProps.includes('WINDOW') ? t('pl_okno') : S.seatProps.includes('AISLE') ? t('pl_korytarz') : S.seatProps.includes('MIDDLE') ? t('pl_srodek') : '';
  $('stubSeat').textContent = `${t('car')} ${inp.car} · ${t(berth ? 'berth' : 'seat')} ${inp.seat}${pl ? ' (' + pl + ')' : ''} · ${t('cls_' + S.car.cls)}`;
}

const SW_COLOUR = { [FREE]: 'var(--free-solid)', [TAKEN]: 'var(--taken)', [HELD]: 'var(--held)', [BLOCKED]: 'var(--blocked)' };
const pct = x => `${Math.round(x * 1000) / 10}%`;
/** Swatch for one seat: glyph (hidden from screen readers) plus its state in words. A partly booked seat is
 * filled left to right in the order of the trip, each stretch as wide as its share of the travel time. */
function swatch(cls, st, row) {
  let style = '';
  if (st === 'partial' && row) {
    const g = tripRuns(row, S.segs).map(([s, a, b]) => `${SW_COLOUR[s] || 'var(--unknown)'} ${pct(a)} ${pct(b)}`).join(', ');
    style = ` style="background:linear-gradient(90deg, ${g})"`;
  }
  const g = st === 'partial' ? `<b class="pg">${glyph(st)}</b>` : glyph(st);
  return `<span class="${cls} s-${st}"${style} aria-hidden="true">${g}</span><span class="vh">${esc(t('st_' + st))}: </span>`;
}

function verdictText(states) {
  const n = states.length;
  const c = st => states.filter(s => s === st).length;
  const booked = c('taken') + c('partial') + c('pending');
  if (!n) return t('verdict_none');
  if (c('taken') === n) return tn('verdict_all', n);
  if (booked === n) return tn('verdict_someall', n);
  if (booked) return tn('verdict_some', booked, { k: booked, n });
  if (c('free') === n) return tn('verdict_free', n);
  if (c('unknown') === n) return tn('verdict_unknown', n);
  if (n === 1) return t('verdict_one_' + states[0]); // held or blocked
  const extras = [['held', 'x_held'], ['blocked', 'x_blocked'], ['unknown', 'x_unknown']].filter(([st]) => c(st)).map(([st, key]) => tn(key, c(st), { c: c(st) })).join('; ');
  return tn('verdict_nobook', n, { extras });
}

/** Warning about the user's own seat: it should be booked on every stretch of the trip entered. */
function ownBanner() {
  const own = S.matrix.get(S.inp.seat);
  const seat = S.inp.seat;
  if (!own || own.full === FREE) return own ? { key: 'warn_own_free', vars: { seat } } : null;
  if (own.full !== TAKEN) return { key: 'warn_own_state', vars: { seat, state: t('st_' + (own.full || 'unknown')) } };
  const runs = intervals(own.states).filter(r => r.state && r.state !== TAKEN);
  if (!runs.length) return null;
  const parts = runs.map(r => `${stationLabel(S.segs[r.from].from)} → ${stationLabel(S.segs[r.to].to)}`).join('; ');
  return { key: 'warn_own_part', vars: { seat, parts } };
}

function renderResult() {
  if (!S) return;
  const rels = visibleRels();
  const relMap = new Map(rels.map(r => [r.nr, r.rel]));
  const busy = !!loading;
  // Everything below is redrawn: remember the focus, and where the map is when the user is working on it,
  // so that a list growing above it does not move the seat under the user's finger.
  const act = document.activeElement;
  const headFocused = act?.id === 'verdictHead';
  const linkFocused = act?.id === 'toTimeline';
  const seatFocused = $('map').contains(act) ? act.closest?.('[data-nr]')?.dataset.nr : null;
  const mapCard = $('mapCard');
  const mapTop = mapActive && !mapCard.hidden ? mapCard.getBoundingClientRect() : null;
  const keepMap = mapTop && mapTop.bottom > 0 && mapTop.top < innerHeight;

  // verdict
  const states = rels.map(r => overall(S.matrix.get(r.nr)));
  const chips = rels.map((r, i) => `<li class="chip">${swatch('g', states[i], S.matrix.get(r.nr))}${r.nr} · ${esc(t('rel_' + r.rel))}</li>`).join('');
  $('verdict').innerHTML = `<h1 id="verdictHead" tabindex="-1">${esc(verdictText(states))}</h1>${chips ? `<ul class="chips">${chips}</ul>` : ''}`;
  if (headFocused) $('verdictHead').focus({ preventScroll: true });

  // banners: warnings above the seat list, the general note on reservations below it
  const mode = reservationMode({ additionalServices: S.car.services });
  const berth = isBerth(S.car);
  const departed = S.firstDep < warsawNow();
  const warns = [...S.warnings, ownBanner()].filter(Boolean);
  const b = warns.map(w => `<div class="banner warn">${esc(tv(w.key, w.vars))}</div>`);
  if (S.failedIdx?.length) b.push(`<div class="banner warn">${esc(tn('warn_segments', S.failedIdx.length))}</div>`);
  $('banners').innerHTML = b.join('');
  $('infoBanners').innerHTML = mode === 'mandatory' || (mode === 'optional' && !berth)
    ? `<div class="banner info">${esc(t(mode === 'optional' ? 'res_optional' : 'res_mandatory'))}${departed ? '' : ' ' + esc(t('res_change'))}</div>` : '';

  // car line
  const lay = S.layout;
  const real = lay ? lay.seats.filter(s => !s.ghost) : [];
  const kind = berth ? 'kind_berths'
    : !lay ? (S.car.compartmentType === 'WITH_COMPARTMENTS' ? 'kind_compartments' : S.car.compartmentType === 'MIXED' ? 'kind_mixed' : 'kind_open')
    : real.every(s => s.compartment != null) ? 'kind_compartments' : real.some(s => s.compartment != null) ? 'kind_mixed' : 'kind_open';
  $('carLine').textContent = t('car_line', { car: S.inp.car, kind: t(kind) });

  // map
  const mapEl = $('map');
  if (lay) {
    const vertical = mapEl.clientWidth < 640;
    const keep = mapEl.scrollLeft;
    mapEl.classList.toggle('vertical', vertical);
    mapEl.innerHTML = carMapSvg({ layout: lay, matrix: S.matrix, segs: S.segs, own: S.inp.seat, rels: relMap, pinned, vertical, crop: vertical && crop, focus: mapFocus });
    mapEl.scrollLeft = keep;
    if (seatFocused) mapEl.querySelector(`[data-nr="${seatFocused}"]`)?.focus({ preventScroll: true });
    $('cropBtn').hidden = !vertical;
    $('cropBtn').textContent = t(crop ? 'whole_car' : 'near_me');
    $('tapHint').innerHTML = lastPinned != null && pinned.has(lastPinned)
      ? `<button type="button" class="link" id="toTimeline">${esc(t('pinned_hint', { nr: lastPinned }))}</button>`
      : esc(t('tap_hint'));
    if (linkFocused) $('toTimeline')?.focus({ preventScroll: true });
    $('mapCard').hidden = false;
  } else {
    $('mapCard').hidden = true;
  }
  const failed = new Set(S.failedIdx || []);
  const showPending = !S.detail && !failed.size || states.includes('pending');
  $('legend').innerHTML = [['s-me', '', 'lg_you'], ['nb', '', 'lg_nb'], ['s-free', '✓', 'st_free'], ['s-taken', '✕', 'st_taken'],
    ['s-partial', '◐', 'st_partial'], ...(showPending ? [['s-pending', '…', 'st_pending']] : []), ['s-held', '◷', 'st_held'], ['s-blocked', '–', 'st_blocked'],
    ...(real.length < (lay?.seats.length || 0) ? [['s-blocked', '×', 'lg_ghost']] : []),
    ...(failed.size ? [['s-unknown', '?', 'st_unknown']] : [])]
    .map(([c, g, key]) => `<li><span class="sw ${c}" aria-hidden="true">${c === 's-partial' ? `<b class="pg">${g}</b>` : g}</span>${esc(t(key))}</li>`).join('');

  // timeline (the seat-by-seat list below has the same facts for screen readers)
  const cols = [{ nr: S.inp.seat, isMe: true }, ...rels.map(r => ({ nr: r.nr, rel: r.rel })),
    ...[...pinned].filter(nr => !relMap.has(nr) && nr !== S.inp.seat).map(nr => ({ nr, rel: null }))];
  $('timeline').innerHTML = S.segs.length
    ? timelineHtml({ segs: S.segs, cols, matrix: S.matrix, stationName: stationLabel, failed })
    : '';
  // an arrived train: the stretch detail of its last bookings is of no use (a failed stretch can still be retried)
  $('detailBtn').hidden = S.detail || S.sweeping || busy || (S.past && !S.failedIdx?.length);
  $('detailBtn').textContent = S.failedIdx?.length ? tn('retry_segments', S.failedIdx.length) : t('load_detail');

  // seat by seat
  $('seatList').innerHTML = cols.filter(c => !c.isMe).map(c => {
    const row = S.matrix.get(c.nr);
    const o = overall(row);
    const holds = o === TAKEN ? [] : (row?.holds || []).map(h => `${t(HOLD_LABEL_KEYS[String(h.property).replace(/_EZT$/, '')] || 'hold_other')}${h.validTo ? ' ' + t('hold_until', { t: fmtDateTime(h.validTo) }) : ''}`);
    const unsure = S.relsAll.find(r => r.nr === c.nr)?.unsure;
    return `<li>${swatch('sw', o, row)}<div class="who">${c.nr} · ${esc(t('rel_' + (c.rel || 'PICKED')))}${unsure ? ` <span class="note">${esc(t('unsure'))}</span>` : ''}</div>`
      + `<div><div class="what">${esc(describeSeat(row, S.segs, stationLabel))}</div>${holds.length ? `<div class="note">${esc(holds.join('; '))}</div>` : ''}</div></li>`;
  }).join('') || `<li>${esc(t('verdict_none'))}</li>`;

  // free options
  const opts = freeOptions(S.matrix, lay, S.inp.seat);
  $('freeTitle').textContent = t('free_title', { car: S.inp.car });
  $('freeOpts').innerHTML = (opts.free.length ? `<ul class="free-list">${opts.free.map(n => `<li>${n}</li>`).join('')}</ul>` : `<p>${esc(t('none'))}</p>`)
    + (real.some(s => s.compartment != null) ? `<p>${esc(t('empty_comps', { list: opts.emptyComps.length ? opts.emptyComps.join(', ') : t('none') }))}</p>` : '');

  if (keepMap) {
    const d = mapCard.getBoundingClientRect().top - mapTop.top;
    if (Math.abs(d) >= 1) window.scrollBy(0, d);
  }
}

// ------------------------------------------------------------------ persistence
/** `until`: the train's arrival; the trip is listed until then (an overnight train runs past midnight). */
function saveRecent(inp, until) {
  const list = store.get(K.recent, []).filter(r => tripKey(r) !== tripKey(inp));
  const { until: _, ...plain } = inp;
  list.unshift(until ? { ...plain, until } : plain);
  store.set(K.recent, list.slice(0, 8));
  renderRecent();
}
function recentList() {
  // trips whose train has arrived are of no use any more
  const list = store.get(K.recent, []);
  const now = warsawNow();
  const fresh = list.filter(r => r && (r.until ? r.until > now : r.date >= minDate()));
  if (fresh.length !== list.length) store.set(K.recent, fresh);
  return fresh;
}
function renderRecent() {
  const list = recentList();
  $('recentCard').hidden = !list.length;
  $('recent').innerHTML = list.map(r => `<li><button type="button" data-key="${esc(tripKey(r))}">${esc(r.trainTxt || r.train)} · ${esc(fmtDate(r.date))} · ${esc(t('car'))} ${r.car}, ${esc(t('seat'))} ${r.seat}`
    + `<small>${esc(r.from.label)} → ${esc(r.to.label)}</small></button></li>`).join('');
}
function saveLast() {
  if (!S) return;
  const { sweeping, ...rest } = S;
  const plain = { ...rest, matrix: [...S.matrix], pinned: [...pinned] };
  if (!store.set(K.last, plain)) { plain.layout = null; store.set(K.last, plain); }
}
function loadLast() {
  const p = store.get(K.last, null);
  if (!p || !p.inp || !Array.isArray(p.matrix)) return null;
  // results saved by the previous version hold a formatted "time" and no "date" in these two warnings
  const at = ts => ({ date: { d: ts.slice(0, 10) }, time: hhmm(ts) });
  const warnings = (p.warnings || []).map(w => (w.key === 'warn_departed' || w.key === 'warn_arrived') && typeof w.vars?.date !== 'object'
    ? { ...w, vars: { ...w.vars, ...at(w.key === 'warn_arrived' ? p.lastArr : p.firstDep) } } : w);
  return { failedIdx: [], ...p, warnings, sweeping: false, matrix: new Map(p.matrix) };
}

// ------------------------------------------------------------------ formatting
function fmtDate(d) {
  try { return new Date(d + 'T12:00:00Z').toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); }
  catch { return d; }
}
const fmtDateTime = ts => `${fmtDate(ts.slice(0, 10))} ${hhmm(ts)}`;
/** Time only when it is today, otherwise date and time. */
const fmtWhen = ts => (ts.slice(0, 10) === today() ? hhmm(ts) : fmtDateTime(ts));
const minutesSince = ts => (Date.parse(warsawNow() + 'Z') - Date.parse(ts + 'Z')) / 60000;

// ------------------------------------------------------------------ boot
function shareParams(inp) {
  const p = new URLSearchParams({ train: inp.trainTxt || inp.train, date: inp.date, from: inp.from.eva, to: inp.to.eva, car: inp.car, seat: inp.seat });
  if (inp.time) p.set('time', inp.time);
  return p;
}

function inputFromUrl() {
  const p = new URLSearchParams(location.search);
  if (!p.get('train')) return null;
  const from = stationByEva(p.get('from')), to = stationByEva(p.get('to'));
  // no date: today; a date as written on Polish tickets (20.12.2026) is accepted too; anything else is an error
  const rawDate = p.get('date');
  const dmy = (rawDate || '').match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  const date = !rawDate ? today() : dmy ? `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}` : rawDate;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(p.get('time') || '') ? p.get('time') : '';
  const inp = {
    trainTxt: p.get('train'), train: Number((p.get('train').match(/\d{2,6}/) || [])[0]), date, time,
    from: from ? { eva: from.eva, label: from.label } : null, to: to ? { eva: to.eva, label: to.label } : null,
    car: Number(p.get('car')), seat: Number(p.get('seat')),
  };
  if (!validDate(date)) return { ...inp, date: '', incomplete: true, error: ['date', 'err_date'] };
  if (inp.from && inp.to && inp.from.eva === inp.to.eva) return { ...inp, incomplete: true, error: ['to', 'err_same'] };
  return inp.train && inp.from && inp.to && inp.car && inp.seat ? inp : { ...inp, incomplete: true };
}

function relabel() {
  applyI18n();
  $('langBtn').textContent = getLang() === 'pl' ? 'EN' : 'PL';
  drawStatus();
  renderRecent();
  if (S) { renderStub(); renderResult(); }
}

function submitForm() {
  let inp;
  try { inp = readForm(); } catch (err) { if (!(err instanceof UserError)) sayError(err); else clearStatus(); return; }
  history.replaceState(null, '', '?' + shareParams(inp));
  check(inp, { focus: true });
}

async function boot() {
  relabel();
  $('date').value = today();
  $('date').min = minDate();
  // layouts cached by older versions of the parser
  try { for (const k of Object.keys(localStorage)) if (k.startsWith(K.oldLayout)) localStorage.removeItem(k); } catch { /* ignore */ }
  try { await loadStations(); } catch { say('err_network', null, 'err'); }
  setupAutocomplete($('from'), $('fromList'));
  setupAutocomplete($('to'), $('toList'));

  $('f').addEventListener('submit', e => { e.preventDefault(); submitForm(); });
  // Enter in a field moves on to the next field, as the keyboard's "next" key promises, instead of submitting.
  $('f').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.defaultPrevented || !(e.target instanceof HTMLInputElement) || e.target.enterKeyHint !== 'next') return;
    e.preventDefault();
    const order = FIELDS.map($).filter(el => el && !el.disabled);
    order[order.indexOf(e.target) + 1]?.focus();
  });
  for (const id of FIELDS) $(id).addEventListener('input', () => clearFieldError(id));
  $('againBtn').addEventListener('click', () => S && check(S.inp));
  $('stopBtn').addEventListener('click', stop);
  $('editBtn').addEventListener('click', () => {
    stop();
    if (S) fillForm(S.inp);
    $('formCard').hidden = false; $('stub').hidden = true;
    $('train').focus();
  });
  $('detailBtn').addEventListener('click', startSweep);
  $('cropBtn').addEventListener('click', () => { crop = !crop; renderResult(); });
  $('map').addEventListener('click', e => {
    const g = e.target.closest('[data-nr]');
    if (!g || !S) return;
    const nr = Number(g.dataset.nr);
    if (nr === S.inp.seat) return;
    const adding = !pinned.has(nr);
    if (adding) pinned.add(nr); else pinned.delete(nr);
    // a neighbour already has its column: only a seat that gets a new column is named in the hint
    if (adding && !visibleRels().some(r => r.nr === nr)) lastPinned = nr; else if (!adding && lastPinned === nr) lastPinned = null;
    mapFocus = nr;
    mapActive = true;
    renderResult();
    $('map').querySelector(`[data-nr="${nr}"]`)?.focus({ preventScroll: true });
    if (adding) { const tl = $('timeline'); tl.scrollLeft = tl.scrollWidth; }
    saveLast();
    if (adding && needsDetail(nr) && !S.past) startSweep(); // as the detail button: not for a train that has arrived
  });
  $('map').addEventListener('keydown', e => {
    const cur = e.target.closest?.('[data-nr]');
    if (!cur) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cur.dispatchEvent(new MouseEvent('click', { bubbles: true })); return; }
    // arrow keys move between seats by their position on screen (the map has a single tab stop)
    const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key];
    if (!dir) return;
    e.preventDefault(); // at the map's edge too, so the page does not scroll away under the seat
    const mid = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
    const [x, y] = mid(cur);
    let next = null, best = Infinity;
    for (const el of $('map').querySelectorAll('[data-nr][tabindex]')) {
      if (el === cur) continue;
      const [ex, ey] = mid(el), dx = ex - x, dy = ey - y;
      const along = dx * dir[0] + dy * dir[1], across = Math.abs(dx * dir[1] - dy * dir[0]);
      if (along >= 1 && along + 3 * across < best) { best = along + 3 * across; next = el; }
    }
    if (!next) return;
    cur.tabIndex = -1; next.tabIndex = 0; next.focus();
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    mapFocus = Number(next.dataset.nr);
  });
  $('mapCard').addEventListener('click', e => {
    if (!e.target.closest('#toTimeline')) return;
    $('tlCard').scrollIntoView({ block: 'start', behavior: 'smooth' });
    $('tlCard').focus({ preventScroll: true });
  });
  // The user is working on the map while their last tap or focus is in it.
  const noteMap = e => { mapActive = !!e.target.closest?.('#mapCard'); };
  document.addEventListener('pointerdown', noteMap, true);
  document.addEventListener('focusin', noteMap);
  $('recent').addEventListener('click', e => {
    const b = e.target.closest('button[data-key]');
    if (!b) return;
    const entry = recentList().find(r => tripKey(r) === b.dataset.key);
    renderRecent(); // drop trips that arrived while the page was open
    if (!entry) return;
    const { until, ...inp } = entry;
    fillForm(inp);
    history.replaceState(null, '', '?' + shareParams(inp));
    check(inp, { focus: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('clearRecent').addEventListener('click', () => { store.del(K.recent); renderRecent(); });
  $('langBtn').addEventListener('click', () => { setLang(getLang() === 'pl' ? 'en' : 'pl'); relabel(); });

  const dlg = $('settings');
  $('setBtn').addEventListener('click', () => {
    $('setLang').value = getLang(); $('setMore').checked = prefs.moreRels; $('setAuto').checked = prefs.autoDetail; $('setBase').value = api.getBase();
    dlg.showModal();
  });
  $('setReset').addEventListener('click', () => { $('setBase').value = api.DEFAULT_BASE; });
  $('setForm').addEventListener('submit', e => {
    if (e.submitter?.value !== 'save') return; // "Close" leaves without saving
    prefs = { moreRels: $('setMore').checked, autoDetail: $('setAuto').checked };
    store.set(K.prefs, prefs);
    const base = $('setBase').value.trim();
    api.setBase(/^https:\/\/\S+$/.test(base) ? base : api.DEFAULT_BASE);
    setLang($('setLang').value);
    relabel();
  });
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); }); // tap on the backdrop

  let lastW = 0;
  new ResizeObserver(() => { const w = $('map').clientWidth; if (S && Math.abs(w - lastW) > 40) { lastW = w; renderResult(); } }).observe($('map'));
  window.addEventListener('online', () => { if (S && !loading) sayAsOf(); });
  window.addEventListener('offline', () => { if (S && !loading) sayAsOf(); });

  renderRecent();
  const fromUrl = inputFromUrl();
  const last = loadLast();
  if (fromUrl && !fromUrl.incomplete) {
    fillForm(fromUrl);
    if (last && sameTrip(last.inp, fromUrl)) {
      // Reload, restored tab or bookmark of the last trip: show the saved result at once, refresh it when online.
      S = last;
      for (const nr of last.pinned || []) pinned.add(nr);
      showResult();
      sayAsOf();
      if (navigator.onLine !== false && minutesSince(S.asOf) > 2) check(fromUrl);
    } else if (navigator.onLine === false) {
      say('err_offline', null, 'err');
    } else {
      check(fromUrl);
    }
  } else if (fromUrl) {
    fillForm(fromUrl);
    if (!fromUrl.date) $('date').value = '';
    if (fromUrl.error) { say(fromUrl.error[1], null, 'err'); showFieldErrors([fromUrl.error]); }
  } else if (last) {
    S = last;
    for (const nr of last.pinned || []) pinned.add(nr);
    fillForm(S.inp);
    showResult();
    sayAsOf();
  }

  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
  // Look for a new version when the app comes back to the screen (it may have stayed open across a deploy).
  // At most once every 10 minutes; the start of the app already did one.
  let asked = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - asked < 6e5) return;
    asked = Date.now();
    navigator.serviceWorker?.controller?.postMessage('check');
  });
}

boot();
