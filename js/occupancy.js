// Seat states per route segment, built from Bilkom /grm responses.
// A seat that is free on a whole A->D query is free on every sub-segment; a seat taken on any
// sub-segment is not free on A->D (verified live: full trip == OR of segments).

export const FREE = 'free', TAKEN = 'taken', HELD = 'held', BLOCKED = 'blocked';

/** Current Warsaw local time as 'YYYY-MM-DDTHH:MM:SS' (API times are Warsaw local, without zone). */
export function warsawNow(d = new Date()) {
  const s = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(d);
  return s.replace(' ', 'T');
}

/** Quotas still held for special passengers (MPs, families, reduced mobility) on a spot. */
export function activeHolds(spot, now) {
  return (spot?.specialProperties || []).filter(p => p && p.property && (!p.validTo || p.validTo > now));
}

export function spotState(spot, now) {
  if (!spot) return null;
  if (spot.status === 'RESERVED') return TAKEN;
  if (spot.status === 'BLOCKED' || (spot.properties || []).includes('BLOCKED')) return BLOCKED;
  if (spot.status === 'AVAILABLE') return activeHolds(spot, now).length ? HELD : FREE;
  return null;
}

/** Find car `carNo` in a response. Split trains list the other portion's cars as DIFFERENT_TRAVEL_PLAN. */
export function findCar(resp, carNo) {
  const all = (resp?.carriages || []).filter(c => Number(c.carriageNumber) === Number(carNo));
  const good = all.find(c => c.status?.code !== 'DIFFERENT_TRAVEL_PLAN' && c.status?.code !== 'TURNED_OFF' && c.spots?.length);
  if (good) return { car: good };
  if (all.some(c => c.status?.code === 'DIFFERENT_TRAVEL_PLAN')) return { error: 'OTHER_PORTION', car: all[0] };
  if (all.some(c => c.status?.code === 'TURNED_OFF')) return { error: 'TURNED_OFF', car: all[0] };
  if (all.length) return { error: 'NO_SEATS', car: all[0] };
  return { error: 'NO_CAR' };
}

/** Car numbers that have seats for this trip, ascending. */
export function carNumbers(resp) {
  const set = new Set((resp?.carriages || [])
    .filter(c => c.spots?.length && c.status?.code !== 'DIFFERENT_TRAVEL_PLAN' && c.status?.code !== 'TURNED_OFF')
    .map(c => Number(c.carriageNumber)));
  return [...set].sort((a, b) => a - b);
}

// A stop counts as a passenger stop when it has commercial (skrj*) times, or when the train waits there.
// Bilkom leaves skrj* empty on some whole route sections (e.g. south of Kalwaria on the Zakopane line,
// or abroad), while pure pass-through points have equal arrival and departure times.
const dwells = s => !!(s.epaArrivalDate && s.epaDepartureDate && s.epaDepartureDate > s.epaArrivalDate);
const isCommercial = s => !!(s.skrjDepartureDate || s.skrjArrivalDate) || dwells(s);

/** Stops where passengers can board or alight (the first and last stop of the query always count). */
export function commercialStops(stops = []) {
  return stops.filter((s, i) => i === 0 || i === stops.length - 1 || isCommercial(s));
}

const minutes = t => Date.parse(t + 'Z') / 60000;

export function segmentsOf(stops) {
  const cs = commercialStops(stops);
  const segs = [];
  for (let i = 0; i < cs.length - 1; i++) {
    const a = cs[i], b = cs[i + 1];
    const dep = a.epaDepartureDate || a.skrjDepartureDate || a.epaArrivalDate;
    const arr = b.epaArrivalDate || b.skrjArrivalDate || b.epaDepartureDate;
    // soft: the stop at the end of this stretch has no timetable times, only a wait, so it may be a stop
    // where passengers cannot board (the stretches on both sides of such a stop answer empty)
    const soft = !(b.skrjDepartureDate || b.skrjArrivalDate);
    segs.push({ i, from: a.stationNumber, to: b.stationNumber, dep, arr, mins: Math.max(1, minutes(arr) - minutes(dep)), soft });
  }
  return segs;
}

/** Per-seat timeline: Map(nr -> {spot, states: Array(nSeg) of state|null}). */
export function initMatrix(fullSpots, nSeg, now) {
  const m = new Map();
  for (const spot of fullSpots) {
    const st = spotState(spot, now);
    const states = new Array(nSeg).fill(null);
    // Free, held for a quota, or not for sale on the whole trip means the same on every stretch
    // (seen in every cached answer); only seats booked somewhere need the stretch-by-stretch detail.
    if (st === FREE || st === HELD || st === BLOCKED || nSeg === 1) states.fill(st);
    m.set(Number(spot.number), { spot, full: st, states, holds: activeHolds(spot, now) });
  }
  return m;
}

export function applySegment(matrix, segIndexes, spots, now) {
  const byNr = new Map(spots.map(s => [Number(s.number), s]));
  for (const [nr, row] of matrix) {
    const spot = byNr.get(nr);
    const st = spot ? spotState(spot, now) : null;
    for (const i of segIndexes) row.states[i] = st;
    for (const h of activeHolds(spot, now)) if (!row.holds.some(x => x.property === h.property)) row.holds.push(h);
  }
}

/** One word for a seat over the whole trip. 'pending' = booked somewhere, but where is not known yet. */
export function overall(row) {
  if (!row) return 'unknown';
  const s = row.states;
  if (s.every(x => x === FREE)) return FREE;
  if (s.some(x => x === null)) {
    // Some stretches not loaded (yet, or their request failed). Use what is known plus the whole-trip state.
    const known = s.filter(x => x !== null);
    if (row.full === FREE) return FREE;
    if (known.includes(FREE) && (known.includes(TAKEN) || row.full === TAKEN)) return 'partial';
    if (row.full === TAKEN) return 'pending';
    if (row.full === HELD || row.full === BLOCKED) return known.every(x => x === row.full) ? row.full : 'unknown';
    return 'unknown';
  }
  if (s.every(x => x === TAKEN)) return TAKEN;
  if (s.every(x => x === BLOCKED)) return BLOCKED;
  if (s.every(x => x === HELD)) return HELD;
  if (s.includes(TAKEN)) return 'partial'; // booked on some stretches only
  // free on some stretches and held or not for sale on the others: nobody has booked it
  return s.includes(HELD) ? HELD : BLOCKED;
}

/** Share of the trip (by minutes) that a seat is free, held and booked: {free, held, taken, other} in 0..1. */
export function shares(row, segs) {
  const out = { free: 0, held: 0, taken: 0, other: 0 };
  if (!row || !segs?.length) return out;
  let total = 0;
  segs.forEach((g, i) => {
    const st = row.states[i];
    const m = g.mins || 1;
    total += m;
    if (st === FREE) out.free += m; else if (st === HELD) out.held += m; else if (st === TAKEN) out.taken += m; else out.other += m;
  });
  for (const k in out) out[k] /= total;
  return out;
}

/** Stretch indexes whose state is still unknown for at least one seat. */
export function missingStretches(matrix, nSeg) {
  const out = [];
  for (let i = 0; i < nSeg; i++) {
    for (const row of matrix.values()) if (row.states[i] === null && row.full !== null) { out.push(i); break; }
  }
  return out;
}

/** Merge consecutive equal states: [{state, from, to}] with inclusive segment indexes. */
export function intervals(states) {
  const out = [];
  states.forEach((st, i) => {
    const last = out[out.length - 1];
    if (last && last.state === st) last.to = i; else out.push({ state: st, from: i, to: i });
  });
  return out;
}

/** Seats free for the user's whole trip, and fully free compartments (tens-digit groups). */
export function freeOptions(matrix, layout, ownSeat) {
  const free = [...matrix].filter(([nr, r]) => nr !== ownSeat && overall(r) === FREE).map(([nr]) => nr).sort((a, b) => a - b);
  const comps = new Map();
  for (const s of layout?.seats || []) if (s.compartment != null && !s.ghost && s.nr > 0) {
    if (!comps.has(s.compartment)) comps.set(s.compartment, []);
    comps.get(s.compartment).push(s.nr);
  }
  const emptyComps = [...comps].filter(([, nrs]) => nrs.every(n => overall(matrix.get(n)) === FREE)).map(([c]) => c).sort((a, b) => a - b);
  return { free, emptyComps };
}

/** True when the car is "reservation optional" (unreserved passengers may also sit in free seats). */
export function reservationMode(car) {
  const s = car?.additionalServices || [];
  if (s.includes('REZO')) return 'mandatory';
  if (s.some(x => /^REZM/.test(x))) return 'optional';
  return 'unknown';
}

export const HOLD_LABEL_KEYS = {
  POLITICIAN: 'hold_mp', PERSON_WITH_CHILD: 'hold_child', HANDICAPPED_WITHOUT_WHEELCHAIR: 'hold_prm',
  HANDICAPPED_WITH_WHEELCHAIR: 'hold_wheelchair', HANDICAPPED_GUARDIAN: 'hold_carer', HANDICAPPED_CARER: 'hold_carer',
};
