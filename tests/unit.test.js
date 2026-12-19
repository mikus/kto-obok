import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLayoutSvg, mergeSpotProps, detectCompartments, neighbours, numberingNeighbours, guessCarKind, isBerthType, CLOSE_RELS, REL_ORDER } from '../js/layout.js';
import { carMapSvg, timelineHtml, tripRuns } from '../js/render.js';
import { spotState, findCar, segmentsOf, commercialStops, initMatrix, applySegment, overall, intervals, freeOptions, reservationMode, missingStretches, FREE, TAKEN, HELD, BLOCKED } from '../js/occupancy.js';
import { setStations, searchStations, resolveStation, stationByEpa } from '../js/stations.js';

const fx = f => readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8');
const journey = JSON.parse(fx('journey_IC15112.json'));
const night = JSON.parse(fx('journey_TLK53170.json'));
const rel = (list, nr) => list.find(x => x.nr === nr)?.rel;

function carLayout(file, carNo) {
  const car = findCar(journey, carNo).car;
  const l = parseLayoutSvg(fx(file));
  mergeSpotProps(l, car.spots);
  detectCompartments(l.seats, car.compartmentType, l.decor);
  return { l, car };
}

test('layout SVG seats match the seat list of the same car', () => {
  for (const [file, carNo] of [['w11.svg', 11], ['w12.svg', 12], ['w13.svg', 13], ['w14.svg', 14], ['w17.svg', 17]]) {
    const { l, car } = carLayout(file, carNo);
    const svgNrs = new Set(l.seats.map(s => s.nr));
    const jsonNrs = new Set(car.spots.map(s => Number(s.number)));
    const missing = [...jsonNrs].filter(n => !svgNrs.has(n));
    assert.deepEqual(missing, [], `${file}: seats in JSON but not in drawing`);
  }
});

test('6-seat compartment car (schema 1070): seat 83', () => {
  const { l } = carLayout('w12.svg', 12);
  assert.ok(l.seats.every(s => s.compartment != null), 'all seats in compartments');
  const n = neighbours(l.seats, 83);
  assert.equal(rel(n, 81), 'NEXT_TO');
  assert.equal(rel(n, 85), 'NEXT_TO');
  assert.equal(rel(n, 84), 'FACING');
  assert.equal(rel(n, 82), 'DIAGONAL');
  assert.equal(rel(n, 86), 'DIAGONAL');
  assert.equal(n.length, 5, 'only the compartment');
  // geometry agrees with the numbering rule for every seat of this car
  for (const s of l.seats.filter(s => !s.unnumbered)) {
    const geo = neighbours(l.seats, s.nr).map(x => `${x.nr}:${x.rel}`).sort();
    const num = numberingNeighbours(s.nr, 'comp6').map(x => `${x.nr}:${x.rel}`).sort();
    assert.deepEqual(geo, num, `seat ${s.nr}`);
  }
});

test('window seat in a compartment sees whole compartment', () => {
  const { l } = carLayout('w12.svg', 12);
  const n = neighbours(l.seats, 15);
  assert.deepEqual(n.map(x => x.nr).sort(), [11, 12, 13, 14, 16]);
  assert.equal(rel(n, 16), 'FACING');
  assert.equal(rel(n, 13), 'NEXT_TO');
  assert.equal(rel(n, 11), 'SAME_COMPARTMENT');
});

test('open 2+2 car (schema 1356): aisle seat has an across-aisle neighbour, no compartments', () => {
  const { l } = carLayout('w14.svg', 14);
  assert.ok(l.seats.every(s => s.compartment == null));
  const n47 = neighbours(l.seats, 47);
  assert.equal(rel(n47, 45), 'NEXT_TO');
  assert.equal(rel(n47, 43), 'ACROSS_AISLE');
  const n45 = neighbours(l.seats, 45);
  assert.equal(rel(n45, 47), 'NEXT_TO');
  assert.equal(rel(n45, 43), undefined, 'window seat: the aisle seat beside it is in between');
});

test('mixed car (schema 2124): compartment and table bay', () => {
  const { l } = carLayout('w13.svg', 13);
  const n25 = neighbours(l.seats, 25);
  assert.equal(rel(n25, 23), 'NEXT_TO');
  assert.equal(rel(n25, 26), 'FACING');
  const n57 = neighbours(l.seats, 57);
  assert.equal(rel(n57, 55), 'NEXT_TO');
  assert.equal(rel(n57, 54), 'FACING');
  assert.equal(rel(n57, 53), 'ACROSS_AISLE');
});

test('open table bays without walls are not compartments; walled family compartments are (EIP, schema 1355, MIXED)', () => {
  const l = parseLayoutSvg(fx('eip_w2.svg'));
  detectCompartments(l.seats, 'MIXED', l.decor);
  const comp = nr => l.seats.find(s => s.nr === nr).compartment;
  for (const s of l.seats.filter(q => q.nr < 70)) assert.equal(s.compartment, null, `table bay seat ${s.nr}`);
  // 7x/8x/9x: closed by walls 38B/38T, 26B and 37B/37T
  for (const g of [7, 8, 9]) for (const d of [1, 2, 3, 8]) assert.equal(comp(g * 10 + d), g, `seat ${g * 10 + d}`);
  assert.deepEqual([...new Set(l.seats.map(s => s.compartment).filter(c => c != null))].sort(), [7, 8, 9]);
  const n73 = neighbours(l.seats, 73);
  assert.deepEqual(n73.map(x => `${x.nr}:${x.rel}`), ['71:NEXT_TO', '78:FACING', '72:DIAGONAL']);
});

test('fixtures from PKP IC directly parse the same way', () => {
  const l = parseLayoutSvg(fx('eip_w2.svg'));
  detectCompartments(l.seats, 'WITHOUT_COMPARTMENTS');
  const n = neighbours(l.seats, 43);
  assert.equal(rel(n, 41), 'NEXT_TO');
  assert.equal(rel(n, 48), 'FACING');
  for (const f of ['wagon-ic134-272.svg', 'wagon-ic3816-13.svg', 'wagon-tlk53171-14.svg']) assert.ok(parseLayoutSvg(fx(f)).seats.length > 20, f);
});

test('walls, tables and signs are extracted', () => {
  const l = parseLayoutSvg(fx('w13.svg'));
  assert.ok(l.decor.some(d => d.kind === 'wall'));
  assert.ok(l.decor.some(d => d.kind === 'table'));
  assert.ok(l.decor.some(d => d.kind === 'sign' && d.sign === 'wc'));
});

// Saved Bilkom drawings with their car's seat list (compartmentType + spots only).
function savedLayout(schema) {
  const car = JSON.parse(fx(`layout_${schema}.car.json`));
  const l = parseLayoutSvg(fx(`layout_${schema}.svg`));
  mergeSpotProps(l, car.spots);
  detectCompartments(l.seats, car.compartmentType, l.decor);
  return { l, car };
}
const relList = (seats, nr) => neighbours(seats, nr).map(x => `${x.nr}:${x.rel}`);

test('unlabelled places are kept as ghosts and block neighbours (8-seat compartments, schema 2279)', () => {
  const { l, car } = savedLayout(2279);
  const ghosts = l.seats.filter(s => s.ghost);
  assert.equal(ghosts.length, 46, 'all 88 place icons are kept');
  assert.equal(l.seats.length - ghosts.length, car.spots.length);
  assert.ok(ghosts.every(s => s.nr < 0), 'ghosts have negative numbers');
  assert.equal(new Set(ghosts.map(s => s.nr)).size, ghosts.length, 'ghost numbers are unique');
  for (const s of l.seats.filter(q => !q.ghost)) assert.ok(neighbours(l.seats, s.nr).every(r => r.nr > 0), `seat ${s.nr} lists a ghost`);
  // 13 faces a ghost; the ghost at y=40 sits between 13 and 15
  assert.deepEqual(relList(l.seats, 13), ['11:NEXT_TO', '12:DIAGONAL', '14:DIAGONAL', '15:SAME_COMPARTMENT', '16:SAME_COMPARTMENT']);
  assert.deepEqual(relList(l.seats, 14), ['16:NEXT_TO', '13:DIAGONAL', '15:DIAGONAL', '11:SAME_COMPARTMENT', '12:SAME_COMPARTMENT']);
  // each sold compartment holds its 6 seats and its 2 unsold places; all-unsold compartments stay unassigned
  for (const g of [1, 2, 3, 4, 5, 9, 10]) {
    assert.equal(l.seats.filter(s => !s.ghost && s.compartment === g).length, 6, `compartment ${g}`);
    assert.equal(ghosts.filter(s => s.compartment === g).length, 2, `ghosts in compartment ${g}`);
  }
  assert.ok(l.seats.filter(s => !s.ghost).every(s => s.compartment != null));
  assert.throws(() => parseLayoutSvg('<svg viewBox="0 0 80 40"><g aria-label="Niedostepne , niewybrane"><image class="place" x="0" y="0" width="40" height="40"/></g></svg>'), /no seats/);
});

test('ghosts in an open car: no facing or across-the-aisle seat through an unsold place (ED74, schema 1390)', () => {
  const { l } = savedLayout(1390);
  assert.equal(l.seats.filter(s => s.ghost).length, 51);
  const close = nr => neighbours(l.seats, nr).filter(r => CLOSE_RELS.has(r.rel)).map(r => `${r.nr}:${r.rel}`);
  assert.deepEqual(close(55), [], '55 looks at the back of an unsold place, 65 is behind the table');
  assert.deepEqual(close(51), ['53:NEXT_TO']);
  assert.deepEqual(close(53), ['51:NEXT_TO']);
  assert.deepEqual(close(12), [], 'window seat whose aisle-side mate is unsold');
});

test('a numbered seat missing from the seat list becomes a ghost', () => {
  const car = JSON.parse(fx('layout_1390.car.json'));
  const l = parseLayoutSvg(fx('layout_1390.svg'));
  mergeSpotProps(l, car.spots.filter(s => s.number !== 53));
  assert.ok(!l.seats.some(s => s.nr === 53));
  assert.equal(l.seats.filter(s => s.ghost).length, 52);
  assert.deepEqual(neighbours(l.seats, 51).filter(r => CLOSE_RELS.has(r.rel)), []);
});

test('wall codes 26, 36, 37, 38 close compartments; small tables (20) are tables (SN84, schema 1360, MIXED)', () => {
  const { l } = savedLayout(1360);
  const members = g => l.seats.filter(s => !s.ghost && s.compartment === g).map(s => s.nr).sort((a, b) => a - b);
  assert.deepEqual(members(1), [11, 12, 13, 14, 15, 16]);
  assert.deepEqual(members(2), [21, 22, 23, 24, 25, 26]);
  assert.ok(l.seats.filter(s => s.nr > 30).every(s => s.compartment == null), 'open part');
  assert.deepEqual(relList(l.seats, 25), ['23:NEXT_TO', '26:FACING', '24:DIAGONAL', '21:SAME_COMPARTMENT', '22:SAME_COMPARTMENT']);
  // 26B: an 80-wide wall icon with its line in the middle (x=1380) and a stub half the icon wide
  assert.ok(l.decor.some(d => d.kind === 'wall' && d.x1 === 1380 && d.x2 === 1380));
  for (const d of l.decor.filter(q => q.kind === 'wall' && q.y1 === q.y2)) assert.ok(d.x2 - d.x1 <= 40, 'stub at most half an 80-wide icon');
  assert.equal(l.decor.filter(d => d.kind === 'table').length, 9);
  assert.ok(l.decor.some(d => d.kind === 'sign' && d.sign === 'staff'), 'conductor pictogram 313');
});

test('DIAGONAL is mutual, also at a row end (2+1 car, schema 1313)', () => {
  const { l } = savedLayout(1313);
  assert.equal(rel(neighbours(l.seats, 11), 14), 'DIAGONAL');
  assert.equal(rel(neighbours(l.seats, 14), 11), 'DIAGONAL', 'no seat faces 14, so its own test cannot see 11');
  assert.equal(rel(neighbours(l.seats, 76), 73), 'DIAGONAL');
  assert.equal(rel(neighbours(l.seats, 73), 76), 'DIAGONAL');
  // every DIAGONAL in every saved drawing is answered by DIAGONAL or a closer relation
  const fixtures = [['w11.svg'], ['w12.svg'], ['w13.svg'], ['w14.svg'], ['w17.svg'], ['eip_w2.svg', 'MIXED']];
  const layouts = [...fixtures.map(([f, ct]) => { const q = parseLayoutSvg(fx(f)); detectCompartments(q.seats, ct || '', q.decor); return q; }),
    ...[2279, 1390, 1360, 1313].map(k => savedLayout(k).l)];
  for (const q of layouts) {
    const R = new Map(q.seats.filter(s => !s.ghost).map(s => [s.nr, new Map(neighbours(q.seats, s.nr).map(r => [r.nr, r.rel]))]));
    for (const [a, m] of R) for (const [b, r] of m) {
      if (r !== 'DIAGONAL') continue;
      const back = R.get(b).get(a);
      assert.ok(back && REL_ORDER.indexOf(back) <= REL_ORDER.indexOf('DIAGONAL'), `${a}->${b} DIAGONAL, back ${back}`);
    }
  }
});

test('couchette cars count as berths', () => {
  assert.ok(isBerthType('BED') && isBerthType('BUNK') && !isBerthType('SEAT'));
  assert.equal(guessCarKind([{ number: 11, serviceType: 'BUNK' }, { number: 15, serviceType: 'BUNK' }], 'WITH_COMPARTMENTS'), 'berths');
});

test('car map: numbers on blocked seats, ghosts inert, roving tabindex and seat states for screen readers', () => {
  const { l, car } = carLayout('w12.svg', 12); // drawing text of 101-106 is "X": blocked on that run
  const now = '2026-12-18T12:00:00';
  const spots = car.spots.map(s => (Math.floor(Number(s.number) / 10) === 10 ? { ...s, status: 'BLOCKED' } : s));
  const matrix = initMatrix(spots, 1, now);
  const rels = new Map(neighbours(l.seats, 83).map(r => [r.nr, r.rel]));
  const svg = carMapSvg({ layout: l, matrix, segs: [{ mins: 60 }], own: 83, rels, pinned: new Set([101]), vertical: false });
  const seatG = nr => (svg.match(new RegExp(`<g [^>]*data-nr="${nr}"[^>]*>[\\s\\S]*?</g>`)) || [''])[0];
  for (const nr of [101, 102, 103, 104, 105, 106]) {
    assert.match(seatG(nr), new RegExp(`>${nr}</text>`), `seat ${nr} shows its number`);
    assert.doesNotMatch(seatG(nr), />×</);
  }
  assert.match(svg, /^<svg [^>]*role="group"/);
  assert.match(seatG(83), /data-own=""/);
  assert.match(seatG(83), /tabindex="0"/);
  assert.equal((svg.match(/tabindex="0"/g) || []).length, 1, 'one tab stop');
  assert.match(seatG(81), /aria-label="Seat 81, next to you, [^"]+"/);
  assert.match(seatG(81), /aria-pressed="false"/);
  assert.match(seatG(101), /aria-pressed="true"/);
  assert.match(svg, /min-width:\d+px/, 'horizontal map keeps a minimum size');
  const moved = carMapSvg({ layout: l, matrix, segs: [{ mins: 60 }], own: 83, rels, pinned: new Set(), vertical: false, focus: 81 });
  assert.match((moved.match(/<g [^>]*data-nr="81"[^>]*>/) || [''])[0], /tabindex="0"/, 'the tab stop follows the last focused seat');
  assert.equal((moved.match(/tabindex="0"/g) || []).length, 1);

  // ghosts: drawn, but no data-nr, no tab stop, hidden from screen readers
  const g = savedLayout(2279).l;
  const m2 = initMatrix(JSON.parse(fx('layout_2279.car.json')).spots, 1, now);
  const svg2 = carMapSvg({ layout: g, matrix: m2, segs: [{ mins: 60 }], own: 13, rels: new Map(), pinned: new Set(), vertical: true, crop: true });
  const ghostGs = svg2.match(/<g class="ghost"[^>]*>/g) || [];
  assert.ok(ghostGs.length > 0);
  assert.ok(ghostGs.every(x => /aria-hidden="true"/.test(x) && !/data-nr|tabindex/.test(x)));
  assert.ok(!/data-nr="-/.test(svg2));
});

test('car map: partial seats are filled in trip order by travel time, with a non-colour mark', () => {
  const { l, car } = carLayout('w12.svg', 12);
  const now = '2026-12-18T12:00:00';
  const segs = [{ mins: 30 }, { mins: 90 }];
  const matrix = initMatrix(car.spots, 2, now);
  matrix.get(81).states = [HELD, TAKEN]; // held, then booked: never free
  matrix.get(85).states = [TAKEN, FREE]; // booked first, free later: the fill starts with booked
  const svg = carMapSvg({ layout: l, matrix, segs, own: 83, rels: new Map(), pinned: new Set(), vertical: false });
  const grad = nr => (svg.match(new RegExp(`<linearGradient id="g${nr}"[^>]*>([\\s\\S]*?)</linearGradient>`)) || [])[1] || '';
  assert.match(grad(81), /offset="0.0000" class="st-held"\/><stop offset="0.2500" class="st-held"\/><stop offset="0.2500" class="st-taken"\/><stop offset="1.0000" class="st-taken"/);
  assert.match(grad(85), /offset="0.0000" class="st-taken"[\s\S]*offset="0.2500" class="st-free"/);
  assert.equal((svg.match(/class="badge"/g) || []).length, 2);
  assert.deepEqual(tripRuns({ states: [FREE, FREE, TAKEN, FREE] }, [{ mins: 10 }, { mins: 10 }, { mins: 20 }, { mins: 60 }]),
    [[FREE, 0, 0.2], [TAKEN, 0.2, 0.4], [FREE, 0.4, 1]]);
});

test('car map crop never cuts a seat at the edge', () => {
  // a plain ±220 window around these seats ends inside a seat
  for (const [schema, own] of [[2279, 13], [1360, 38], [1360, 101]]) {
    const { l } = savedLayout(schema);
    const svg = carMapSvg({ layout: l, matrix: new Map(), segs: [], own, rels: new Map(), pinned: new Set(), vertical: true, crop: true });
    const len = Number(svg.match(/viewBox="([^"]+)"/)[1].split(' ')[3]) - 12; // window length along the car
    const ys = [...svg.matchAll(/<rect class="cushion" x="[^"]+" y="([^"]+)" width="[^"]+" height="([^"]+)"/g)].map(m => [Number(m[1]), Number(m[2])]);
    assert.ok(ys.length > 0);
    for (const [y, h] of ys) assert.ok(y >= 3 && y + h <= len - 3, `${schema}/${own}: seat at ${y}+${h} inside 0..${len}`);
  }
});

test('numbering fallback', () => {
  const c8 = numberingNeighbours(17, 'comp8');
  assert.equal(rel(c8, 15), 'NEXT_TO'); assert.equal(rel(c8, 13), 'NEXT_TO'); assert.equal(rel(c8, 14), 'FACING');
  const o = numberingNeighbours(43, 'open22');
  assert.equal(rel(o, 41), 'NEXT_TO');
  assert.ok(o.find(x => x.nr === 47).unsure);
  const b = numberingNeighbours(23, 'berths', new Set([21, 22, 23, 24, 25, 26, 31]));
  assert.deepEqual(b.map(x => x.nr), [21, 22, 24, 25, 26]);
  assert.equal(guessCarKind(findCar(journey, 12).car.spots, 'WITH_COMPARTMENTS'), 'comp6');
  assert.equal(guessCarKind(findCar(journey, 21).car.spots, 'WITH_COMPARTMENTS'), 'comp8');
});

test('segments use commercial stops only', () => {
  const cs = commercialStops(journey.stops);
  assert.equal(journey.stops.length, 13);
  assert.equal(cs.length, 12, 'one pass-through point dropped');
  const segs = segmentsOf(journey.stops);
  assert.equal(segs.length, 11);
  assert.equal(segs[0].from, 5100136);
  assert.equal(segs[0].dep, '2026-12-20T08:54:00');
  assert.ok(segs.every(g => g.mins > 0));
  assert.equal(segs[segs.length - 1].to, journey.stops[journey.stops.length - 1].stationNumber);
});

test('seat states and quota holds', () => {
  const now = '2026-12-18T12:00:00';
  assert.equal(spotState({ status: 'RESERVED' }, now), TAKEN);
  assert.equal(spotState({ status: 'BLOCKED' }, now), BLOCKED);
  assert.equal(spotState({ status: 'AVAILABLE' }, now), FREE);
  assert.equal(spotState({ status: 'AVAILABLE', specialProperties: [{ property: 'POLITICIAN', validTo: '2026-12-20T05:31:00' }] }, now), HELD);
  assert.equal(spotState({ status: 'AVAILABLE', specialProperties: [{ property: 'POLITICIAN', validTo: '2026-12-17T05:31:00' }] }, now), FREE);
});

test('matrix: free on the whole trip means free on every segment; detail fills the rest', () => {
  const now = '2026-12-18T12:00:00';
  const spots = [{ number: 1, status: 'AVAILABLE' }, { number: 2, status: 'RESERVED' }, { number: 3, status: 'RESERVED' }];
  const m = initMatrix(spots, 3, now);
  assert.equal(overall(m.get(1)), FREE);
  assert.equal(overall(m.get(2)), 'pending');
  applySegment(m, [0], [{ number: 1, status: 'AVAILABLE' }, { number: 2, status: 'AVAILABLE' }, { number: 3, status: 'RESERVED' }], now);
  applySegment(m, [1], [{ number: 1, status: 'AVAILABLE' }, { number: 2, status: 'RESERVED' }, { number: 3, status: 'RESERVED' }], now);
  applySegment(m, [2], [{ number: 1, status: 'AVAILABLE' }, { number: 2, status: 'RESERVED' }, { number: 3, status: 'RESERVED' }], now);
  assert.equal(overall(m.get(2)), 'partial');
  assert.equal(overall(m.get(3)), TAKEN);
  assert.deepEqual(intervals(m.get(2).states), [{ state: FREE, from: 0, to: 0 }, { state: TAKEN, from: 1, to: 2 }]);
  const mixed = initMatrix([{ number: 9, status: 'RESERVED' }], 2, now);
  applySegment(mixed, [0], [{ number: 9, status: 'AVAILABLE', specialProperties: [{ property: 'POLITICIAN', validTo: '2026-12-20T00:00:00' }] }], now);
  applySegment(mixed, [1], [{ number: 9, status: 'RESERVED' }], now);
  assert.equal(overall(mixed.get(9)), 'partial', 'held then booked is not booked all the way');
  const single = initMatrix(spots, 1, now);
  assert.equal(overall(single.get(2)), TAKEN);
});

test('overall: only a booked stretch makes a seat booked; whole-trip states fill every stretch', () => {
  const now = '2026-12-18T12:00:00';
  const row = states => ({ states, full: null });
  assert.equal(overall(row([FREE, BLOCKED, BLOCKED])), BLOCKED, 'free, then not for sale: nobody booked it');
  assert.equal(overall(row([FREE, HELD])), HELD);
  assert.equal(overall(row([HELD, TAKEN])), 'partial');
  assert.equal(overall(row([FREE, TAKEN, BLOCKED])), 'partial');
  const m = initMatrix([{ number: 1, status: 'BLOCKED' }, { number: 2, status: 'RESERVED' }, { number: 3, status: 'AVAILABLE',
    specialProperties: [{ property: 'POLITICIAN', validTo: '2026-12-20T00:00:00' }] }], 3, now);
  assert.deepEqual(m.get(1).states, [BLOCKED, BLOCKED, BLOCKED]);
  assert.deepEqual(m.get(3).states, [HELD, HELD, HELD]);
  assert.deepEqual(missingStretches(m, 3), [0, 1, 2], 'only the booked seat needs the detail');
  const tl = timelineHtml({ segs: [{ from: 1, to: 2, dep: 'x', mins: 30 }, { from: 2, to: 3, dep: 'x', mins: 30 }, { from: 3, to: 4, dep: 'x', mins: 30 }],
    cols: [{ nr: 1 }, { nr: 2 }], matrix: m, stationName: String, failed: new Set([1]) });
  assert.equal((tl.match(/cell s-blocked/g) || []).length, 3, 'not for sale on the whole trip is shown as such on every stretch');
  assert.equal((tl.match(/cell s-pending/g) || []).length, 2);
  assert.equal((tl.match(/cell s-unknown/g) || []).length, 1, 'the stretch whose request failed is unknown');
});

test('stretches end at soft stops (wait only, no timetable times) are marked', () => {
  const st = (n, a, d, skrj) => ({ stationNumber: n, epaArrivalDate: a, epaDepartureDate: d, ...(skrj ? { skrjArrivalDate: a, skrjDepartureDate: d } : {}) });
  const segs = segmentsOf([st(1, null, '2026-12-21T08:00:00', true), st(2, '2026-12-21T09:00:00', '2026-12-21T09:03:00', false),
    st(3, '2026-12-21T09:10:00', '2026-12-21T09:12:00', true), st(4, '2026-12-21T10:00:00', null, true)]);
  assert.deepEqual(segs.map(g => [g.from, g.to, g.soft]), [[1, 2, true], [2, 3, false], [3, 4, false]]);
});

test('split trains: the other portion is reported, not silently used', () => {
  const cars = night.carriages.map(c => `${c.carriageNumber}:${c.status?.code}`);
  assert.ok(cars.length > 0);
  const ok = findCar(night, 11);
  assert.ok(ok.car && ok.car.spots.length);
  assert.equal(findCar(night, 99).error, 'NO_CAR');
  const fake = { carriages: [{ carriageNumber: 22, status: { code: 'DIFFERENT_TRAVEL_PLAN' } }] };
  assert.equal(findCar(fake, 22).error, 'OTHER_PORTION');
  const dup = { carriages: [{ carriageNumber: 30, status: { code: 'DIFFERENT_TRAVEL_PLAN' } }, { carriageNumber: 30, status: { code: 'TURNED_ON' }, spots: [{ number: 11 }] }] };
  assert.ok(findCar(dup, 30).car.spots.length);
});

test('reservation mode from car services', () => {
  assert.equal(reservationMode(findCar(journey, 12).car), 'optional');
  assert.equal(reservationMode({ additionalServices: ['REZO', 'KLIMA'] }), 'mandatory');
  assert.equal(reservationMode({}), 'unknown');
});

test('free options and empty compartments', () => {
  const { l, car } = carLayout('w12.svg', 12);
  const m = initMatrix(car.spots.map(s => ({ ...s, status: Math.floor(Number(s.number) / 10) === 3 ? 'AVAILABLE' : s.status })), 4, '2026-12-18T12:00:00');
  const o = freeOptions(m, l, 83);
  assert.ok(o.emptyComps.includes(3));
  assert.ok(o.free.includes(31));
});

test('station search handles abbreviations and diacritics', () => {
  setStations(JSON.parse(readFileSync(new URL('../data/stations.json', import.meta.url), 'utf8')));
  assert.equal(searchStations('Gdańsk Główny')[0].name, 'Gdańsk Gł.');
  assert.equal(searchStations('gdansk gl')[0].name, 'Gdańsk Gł.');
  assert.equal(searchStations('Warszawa Centralna')[0].name, 'Warszawa Centr.');
  assert.equal(searchStations('krakow')[0].name, 'Kraków Gł.');
  assert.equal(resolveStation('Warszawa Wschodnia').name, 'Warszawa Wsch.');
  assert.equal(stationByEpa(5100136).label, 'Warszawa Centralna');
  assert.equal(searchStations('xyzzy').length, 0);
});
