// Car layout: parse the seat-map SVG (PKP Intercity "GRM" format, served by Bilkom)
// into seats and fixtures, then work out which seats are the user's neighbours.
//
// SVG conventions: x runs along the car, y across it, 40-unit cells. Each seat is a
// <g aria-label="Miejsce {nr} klasa {k}, ..."> holding <image class="place" x y width height
// xlink:href=".../{status}{R|L}.png">; R = passenger faces +x, L = faces -x.
// Places that are not sold on this run have the same <g> and image but no "Miejsce N" label
// (aria-label "Niedostepne , niewybrane", text "X"). They are kept as "ghost" seats
// ({ghost: true, nr: -(index+1)}): never anyone's neighbour, but they occupy their place, so a
// seat behind a ghost is not "next to" or "facing" you.

export const REL_ORDER = ['NEXT_TO', 'FACING', 'DIAGONAL', 'ACROSS_AISLE', 'SAME_COMPARTMENT', 'IN_FRONT', 'BEHIND', 'BACK_TO_BACK'];
export const CLOSE_RELS = new Set(['NEXT_TO', 'FACING', 'DIAGONAL', 'ACROSS_AISLE', 'SAME_COMPARTMENT']);
/** Sleeper (BED) and couchette (BUNK) cars: berths, no seat drawing. */
export const isBerthType = t => t === 'BED' || t === 'BUNK';

const attrsOf = s => {
  const a = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) a[m[1]] = m[2];
  return a;
};
const num = v => (v == null || v === '' ? NaN : Number(v));

// Wall fixtures: [vertical line position as a fraction of width, stub side].
// 26 (80x80) and 36 (80x40): centre line; 37: right edge; 38: left edge; all with an end stub.
const WALLS = {
  23: [0.5, null], 24: [1, 'end'], 25: [0, 'end'], 26: [0.5, 'end'], 27: [1, 'end'], 28: [0, 'end'], 29: [0.5, null],
  36: [0.5, 'end'], 37: [1, 'end'], 38: [0, 'end'], 39: [0.5, null],
};
const TABLES = new Set([20, 21]); // 20: small 40x40 table, 21: table between two benches
const SIGNS = {
  401: 'wc', 402: 'luggage', 308: 'bike', 309: 'bike', 406: 'bike', 410: 'wheelchair', 306: 'wheelchair',
  411: 'staff', 313: 'staff', 312: 'restaurant', 304: 'family', 310: 'quiet', 407: 'baby',
};

export function parseLayoutSvg(text) {
  if (!text || !/<svg[\s>]/.test(text)) throw new Error('not an SVG');
  const root = attrsOf((text.match(/<svg\b[^>]*>/) || [''])[0]);
  const vb = (root.viewBox || '').split(/[\s,]+/).map(Number);
  const width = num(root.width) || vb[2] || 1000;
  const height = num(root.height) || vb[3] || 200;
  const seats = [], decor = [];
  const seatImageIds = new Set();

  for (const m of text.matchAll(/<g\b([^>]*)>([\s\S]*?)<\/g>/g)) {
    const ga = attrsOf(m[1]);
    const lab = (ga['aria-label'] || '').match(/Miejsce\s+(\d+)\s+klasa\s+(\d)\s*,?(.*)$/);
    const placeTag = (m[2].match(/<image\b[^>]*class="place"[^>]*>/) || [])[0];
    if (!lab && !placeTag) continue; // signs, toilets etc. sit in label-less groups too
    const ghost = !lab; // a place drawn without a seat number: not sold on this run
    const imgTag = placeTag || (m[2].match(/<image\b[^>]*>/) || [''])[0];
    if (!imgTag) continue;
    const ia = attrsOf(imgTag);
    if (ia.id) seatImageIds.add(ia.id);
    const href = ia['xlink:href'] || ia.href || '';
    const orient = ((ga.id || '').match(/-([RLTB])$/) || href.match(/\d([RLTB])\.png/) || [])[1] || '';
    const label = ((m[2].match(/<text\b[^>]*class="seatNum"[^>]*>([^<]*)</) || [])[1] || '').trim();
    const feats = ghost ? [] : lab[3].split(',').map(f => f.trim().toLowerCase()).filter(Boolean);
    const placement = feats.includes('okno') ? 'okno' : feats.includes('korytarz') ? 'korytarz' : feats.some(f => f.endsWith('rodek')) ? 'srodek' : '';
    const x = num(ia.x), y = num(ia.y), w = num(ia.width) || 40, h = num(ia.height) || 40;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    seats.push({
      nr: ghost ? -(seats.length + 1) : Number(lab[1]), ghost, klass: ghost ? 0 : Number(lab[2]), x, y, w, h,
      cx: x + w / 2, cy: y + h / 2, d: w, wd: h,
      face: { R: 1, L: -1, B: 2, T: -2 }[orient] || 0,
      // drawing text "X" on a numbered seat: blocked on the run the drawing was fetched for (not used for drawing)
      placement, unnumbered: ghost || (label !== '' && !/^\d+$/.test(label)),
      compartment: null,
    });
  }

  for (const m of text.matchAll(/<image\b([^>]*)>/g)) {
    const a = attrsOf(m[1]);
    const cls = a.class;
    if (cls !== 'internal' && cls !== 'sign') continue;
    if (a.id && seatImageIds.has(a.id)) continue;
    const code = ((a['xlink:href'] || a.href || '').match(/\/([0-9A-Za-z_]+)\.png/) || [])[1] || '';
    const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
    if (![x, y, w, h].every(Number.isFinite)) continue;
    const base = parseInt(code, 10);
    if (cls === 'sign') { if (SIGNS[base]) decor.push({ kind: 'sign', sign: SIGNS[base], x, y, w, h }); continue; }
    if (TABLES.has(base)) { decor.push({ kind: 'table', x, y, w, h }); continue; }
    const wall = WALLS[base];
    if (wall) {
      const lx = x + wall[0] * w;
      decor.push({ kind: 'wall', x1: lx, y1: y, x2: lx, y2: y + h });
      if (wall[1]) {
        const atTop = /B$/.test(code); // 'T' walls hang from the top side, their stub is at the bottom end
        const sy = atTop ? y : y + h;
        // the stub is half the icon wide and starts at the wall line (a centre line gets w/4 on each side)
        const sx = lx - wall[0] * w / 2;
        decor.push({ kind: 'wall', x1: sx, y1: sy, x2: sx + w / 2, y2: sy });
      }
    }
  }
  if (!seats.some(s => !s.ghost)) throw new Error('no seats in SVG');
  const schema = root.schema || '';
  return { schema, width, height, seats, decor };
}

/**
 * Fill seat placement and class from the JSON seat list (WINDOW/AISLE/MIDDLE are reliable there).
 * A numbered seat of the drawing that the seat list does not have (a drawing of another run, e.g.
 * from a cache) is turned into a ghost: it still takes up its place, but is nobody's neighbour.
 */
export function mergeSpotProps(layout, spots) {
  const byNr = new Map(spots.map(s => [Number(s.number), s]));
  layout.seats.forEach((s, i) => {
    if (s.ghost) return;
    if (byNr.size && !byNr.has(s.nr)) { s.ghost = true; s.unnumbered = true; s.nr = -(i + 1); return; }
    const p = byNr.get(s.nr)?.properties || [];
    if (p.includes('WINDOW')) s.placement = 'okno';
    else if (p.includes('AISLE')) s.placement = 'korytarz';
    else if (p.includes('MIDDLE')) s.placement = 'srodek';
  });
  return layout;
}

// ---------------------------------------------------------------- geometry
const median = a => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const scale = seats => [median(seats.map(s => s.d)), median(seats.map(s => s.wd))];

/**
 * Mark closed compartments: a tens-digit group forming two benches that face each other with no aisle inside.
 * Ghost places do not take part in the grouping; afterwards each ghost inside a compartment (within its
 * length, and with no aisle between it and the compartment's seats) gets that compartment.
 */
export function detectCompartments(seats, compartmentType = '', decor = null) {
  for (const s of seats) s.compartment = null;
  if (compartmentType === 'WITHOUT_COMPARTMENTS') return;
  const [D, W] = scale(seats);
  // Cross walls (constant x) from the drawing. When the drawing has walls, a compartment must have one at each end.
  const walls = (decor || []).filter(d => d.kind === 'wall' && Math.abs(d.x1 - d.x2) < 1);
  const walled = members => {
    if (!walls.length) return compartmentType === 'WITH_COMPARTMENTS'; // an unwalled drawing of a MIXED car: bays, not compartments
    const x0 = Math.min(...members.map(m => m.x)), x1 = Math.max(...members.map(m => m.x + m.w));
    const y0 = Math.min(...members.map(m => m.y)), y1 = Math.max(...members.map(m => m.y + m.wd));
    const near = x => walls.some(w => Math.abs(w.x1 - x) <= 0.75 * D && Math.min(w.y1, w.y2) < y1 && Math.max(w.y1, w.y2) > y0);
    return near(x0) && near(x1);
  };
  const noAisle = members => {
    const lanes = [];
    for (const y of members.map(m => m.cy).sort((p, q) => p - q)) if (!lanes.length || y - lanes[lanes.length - 1] > 0.5 * W) lanes.push(y);
    const gaps = lanes.slice(1).map((y, i) => y - lanes[i]);
    return !gaps.length || Math.max(...gaps) <= 1.8 * W;
  };
  const groups = new Map();
  for (const s of seats) {
    if (s.ghost) continue;
    const g = Math.floor(s.nr / 10);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(s);
  }
  const ghosts = seats.filter(s => s.ghost);
  for (const [g, members] of groups) {
    if (members.length < 2 || members.length > 8) continue;
    const cols = [];
    for (const m of [...members].sort((a, b) => a.cx - b.cx)) {
      const last = cols[cols.length - 1];
      if (last && Math.abs(m.cx - last[last.length - 1].cx) <= 0.5 * D) last.push(m); else cols.push([m]);
    }
    if (cols.length !== 2) continue;
    const [a, b] = cols;
    if (!(a.every(m => m.face === 1) && b.every(m => m.face === -1))) continue;
    if (b[0].cx - a[0].cx > 5 * D) continue;
    if (!noAisle(members)) continue;
    if (!walled(members)) continue;
    for (const m of members) m.compartment = g;
    const x0 = Math.min(...members.map(m => m.x)), x1 = Math.max(...members.map(m => m.x + m.w));
    for (const q of ghosts) if (q.compartment == null && q.cx > x0 && q.cx < x1 && noAisle([...members, q])) q.compartment = g;
  }
}

function lanePitch(seats, colTol) {
  const best = [];
  for (const a of seats) {
    let mn = Infinity;
    for (const b of seats) {
      if (b === a || Math.abs(b.cx - a.cx) > colTol) continue;
      const dy = Math.abs(b.cy - a.cy);
      if (dy > 1e-6 && dy < mn) mn = dy;
    }
    if (mn < Infinity) best.push(mn);
  }
  return best.length ? median(best) : median(seats.map(s => s.wd));
}

const closer = (rel, than) => than == null || REL_ORDER.indexOf(rel) < REL_ORDER.indexOf(than);

/** Pair test for one car: pairRel(T, C) = the closest relation of seat C as seen from seat T, or null. */
function pairTester(seats) {
  const [D, W] = scale(seats);
  const colTol = 0.5 * D, laneTol = 0.5 * W;
  const P = lanePitch(seats, colTol);
  // Ghost places are in `seats` on purpose: a ghost between two seats separates them.
  const betweenSameCol = (a, b) => {
    const lo = Math.min(a.cy, b.cy), hi = Math.max(a.cy, b.cy);
    return seats.some(s => s !== a && s !== b && Math.abs(s.cx - a.cx) <= colTol && s.cy > lo + laneTol && s.cy < hi - laneTol);
  };
  const betweenSameLane = (a, b) => {
    const lo = Math.min(a.cx, b.cx), hi = Math.max(a.cx, b.cx);
    return seats.some(s => s !== a && s !== b && Math.abs(s.cy - a.cy) <= laneTol && s.cx > lo + colTol && s.cx < hi - colTol);
  };
  const aisleSide = p => p === 'korytarz' || p === 'single';
  const benchMates = (a, b) => {
    if (a.compartment != null) return 'NEXT_TO';
    const gap = Math.abs(a.cy - b.cy);
    if (aisleSide(a.placement) && aisleSide(b.placement)) return 'ACROSS_AISLE';
    if (gap <= 1.3 * P) return 'NEXT_TO';
    if (gap <= 3.6 * P) return 'ACROSS_AISLE';
    return null;
  };

  return (T, C) => {
    let best = null;
    const put = rel => { if (rel && closer(rel, best)) best = rel; };
    const dx = C.cx - T.cx, dy = C.cy - T.cy;
    if (T.compartment != null && C.compartment === T.compartment) put('SAME_COMPARTMENT');
    if (C.compartment !== T.compartment) return best; // a wall separates them
    if (Math.abs(T.face) !== 2) {
      const sameCol = Math.abs(dx) <= colTol, sameLane = Math.abs(dy) <= laneTol;
      if (sameCol && Math.abs(dy) > laneTol && !betweenSameCol(T, C)) put(benchMates(T, C));
      const looksAt = T.face !== 0 && (dx > 0) === (T.face > 0);
      const looksBack = C.face !== 0 && (dx > 0) === (C.face < 0);
      const inComp = T.compartment != null;
      if (colTol < Math.abs(dx) && (Math.abs(dx) <= 4 * D || inComp) && !betweenSameLane(T, C)) {
        if (sameLane) {
          if (looksAt && looksBack) put('FACING');
          else if (looksAt && C.face === T.face && Math.abs(dx) <= 2.2 * D) put('IN_FRONT');
          else if (!looksAt && C.face === T.face && Math.abs(dx) <= 2.2 * D) put('BEHIND');
          else if (!looksAt && C.face === -T.face && Math.abs(dx) <= 2.2 * D) put('BACK_TO_BACK');
        } else if (looksAt && looksBack && laneTol < Math.abs(dy)) {
          // diagonal: C sits next to the seat facing T (that seat may be a ghost)
          const opp = seats.filter(s => Math.abs(s.cy - T.cy) <= laneTol && Math.abs(s.cx - C.cx) <= colTol && s.compartment === T.compartment);
          if (opp.length && Math.abs(opp[0].cy - C.cy) > laneTol && !betweenSameCol(opp[0], C) && benchMates(opp[0], C) === 'NEXT_TO') put('DIAGONAL');
        }
      }
    } else {
      const sameLane = Math.abs(dy) <= laneTol, sameCol = Math.abs(dx) <= colTol;
      if (sameLane && colTol < Math.abs(dx) && Math.abs(dx) <= 1.6 * Math.max(D, W) && !betweenSameLane(T, C)) put('NEXT_TO');
      if (sameCol && Math.abs(dy) > laneTol && C.face === -T.face && (dy > 0) === (T.face > 0) && Math.abs(dy) <= 6 * W) put('FACING');
    }
    return best;
  };
}

/**
 * Neighbours of seat `target`: [{nr, rel}] sorted by closeness. Relations as in REL_ORDER.
 * Ghost places are never listed, but they still block lines of sight.
 */
export function neighbours(seats, target) {
  const T = seats.find(s => s.nr === target && !s.ghost);
  if (!T) return [];
  const pairRel = pairTester(seats);
  const out = [];
  for (const C of seats) {
    if (C === T || C.ghost) continue;
    let rel = pairRel(T, C);
    // DIAGONAL is mutual. T's own test goes through the seat facing T; at a row end or next to a
    // wheelchair space there is none, while C's test (through the seat facing C) still finds T.
    if (closer('DIAGONAL', rel) && pairRel(C, T) === 'DIAGONAL') rel = 'DIAGONAL';
    if (rel) out.push({ nr: C.nr, rel });
  }
  return out.sort((a, b) => REL_ORDER.indexOf(a.rel) - REL_ORDER.indexOf(b.rel) || a.nr - b.nr);
}

// ---------------------------------------------------------------- no drawing: numbering rules
// PKP IC numbering: tens digit = compartment/bay. Compartments: bench A = 5,3,1 (window -> corridor),
// bench B = 6,4,2 (8-seat: 5,7,3,1 / 6,4,8,2). Open 2nd class 2+2: 1,2,5,6 window, 3,4,7,8 aisle.
// Open 1st class 2+1: 1,2 single, 3,4 aisle, 5,6 window. Facing pairs in open cars are not knowable
// without the drawing (table bay vs airline rows), so they are flagged uncertain.
export function guessCarKind(spots, compartmentType) {
  const nums = spots.map(s => Number(s.number));
  const isBed = spots.some(s => isBerthType(s.serviceType));
  const groups = new Map();
  for (const n of nums) groups.set(Math.floor(n / 10), (groups.get(Math.floor(n / 10)) || 0) + 1);
  const sizes = [...groups.values()];
  const maxGroup = Math.max(0, ...sizes);
  if (isBed) return 'berths';
  if (compartmentType === 'WITH_COMPARTMENTS') return maxGroup >= 7 ? 'comp8' : maxGroup <= 4 ? 'comp4' : 'comp6';
  const firstClass = spots.some(s => (s.properties || []).includes('CLASS_1')) && !spots.some(s => (s.properties || []).includes('CLASS_2'));
  return firstClass ? 'open21' : 'open22';
}

export function numberingNeighbours(nr, kind, existing) {
  const base = Math.floor(nr / 10) * 10, dg = nr % 10;
  const has = n => !existing || existing.has(n);
  const rel = [];
  const add = (n, r, unsure = false) => { if (n !== nr && has(n) && !rel.some(x => x.nr === n)) rel.push({ nr: n, rel: r, unsure }); };
  if (kind === 'berths') {
    for (let d = 1; d <= 9; d++) add(base + d, 'SAME_COMPARTMENT');
    return rel;
  }
  if (kind.startsWith('comp')) {
    const A = { comp6: [5, 3, 1], comp8: [5, 7, 3, 1], comp4: [5, 1] }[kind];
    const B = { comp6: [6, 4, 2], comp8: [6, 4, 8, 2], comp4: [6, 2] }[kind];
    if (![...A, ...B].includes(dg)) return rel;
    const [mine, other] = A.includes(dg) ? [A, B] : [B, A];
    const i = mine.indexOf(dg);
    for (const j of [i - 1, i + 1]) if (j >= 0 && j < mine.length) add(base + mine[j], 'NEXT_TO');
    add(base + other[i], 'FACING');
    for (const j of [i - 1, i + 1]) if (j >= 0 && j < other.length) add(base + other[j], 'DIAGONAL');
    for (const d of [...A, ...B]) add(base + d, 'SAME_COMPARTMENT');
    return rel;
  }
  const pair = kind === 'open21' ? { 3: 5, 5: 3, 4: 6, 6: 4 } : { 1: 3, 3: 1, 2: 8, 8: 2, 5: 7, 7: 5, 4: 6, 6: 4 };
  const across = kind === 'open21' ? { 3: 1, 1: 3, 4: 2, 2: 4 } : { 3: 7, 7: 3, 8: 4, 4: 8 };
  const opp = kind === 'open21' ? { 1: 2, 2: 1, 3: 4, 4: 3, 5: 6, 6: 5 } : { 1: 2, 2: 1, 3: 8, 8: 3, 5: 6, 6: 5, 7: 4, 4: 7 };
  if (pair[dg]) add(base + pair[dg], 'NEXT_TO');
  if (across[dg]) add(base + across[dg], 'ACROSS_AISLE', true);
  if (opp[dg]) add(base + opp[dg], 'FACING', true);
  return rel;
}
