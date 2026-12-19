// Drawing: the car map (SVG built from the layout geometry) and the route timeline (HTML grid).
import { overall, FREE, TAKEN, HELD, BLOCKED } from './occupancy.js';
import { t } from './i18n.js';

export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const hhmm = ts => (ts || '').slice(11, 16);

const GLYPH = { free: '✓', taken: '✕', held: '◷', blocked: '–', partial: '◐', pending: '…', unknown: '?' };
export const glyph = st => GLYPH[st] || '?';

// ---------------------------------------------------------------- car map
/**
 * A seat's states along the trip, in trip order and weighted by the minutes of each stretch:
 * [[state, from, to]] with from/to as fractions of the trip; equal neighbouring states are merged.
 */
export function tripRuns(row, segs) {
  const tot = segs.reduce((m, g) => m + (g.mins || 1), 0) || 1;
  const out = [];
  let at = 0;
  row.states.forEach((st, i) => {
    const f = (segs[i]?.mins || 1) / tot;
    const last = out[out.length - 1];
    if (last && last[0] === st) last[2] = at + f; else out.push([st, at, at + f]);
    at += f;
  });
  return out;
}
const STOP_CLASS = { [FREE]: 'st-free', [TAKEN]: 'st-taken', [HELD]: 'st-held', [BLOCKED]: 'st-blocked' };

// Small pictograms (32x32 box) for signs without a short text label. Stroke-drawn, language-neutral.
const PICTO = {
  restaurant: '<path d="M8 7v5q0 3 3 3t3-3V7M11 7v18M21 25V7q5 3 4 11h-4"/>', // fork and knife
  family: '<circle cx="11" cy="8" r="2.5"/><path d="M11 11v8m-4-5h8m-6 11 2-6 2 6"/><circle cx="22" cy="15" r="2"/><path d="M22 17v5m-3-3h6m-5 6 2-3 2 3"/>',
  quiet: '<path d="M6 13h4l5-4v14l-5-4H6z"/><path d="M20 12l7 8m0-8-7 8"/>', // loudspeaker, crossed out
  baby: '<path d="M7 12h17q0 8-8.5 8T7 12zM7 12q0-6 7-6v6M24 12l3-4"/><circle cx="11" cy="24" r="2.5"/><circle cx="21" cy="24" r="2.5"/>', // pram
};
const MIN_SCALE = 0.95; // horizontal map: at least 0.95 px per drawing unit, so a seat cushion is >= 32 px
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const tr = (key, vars, fallback) => { const v = t(key, vars); return v === key ? fallback : v; }; // t() with a fallback for a missing key

/**
 * Car map.
 * opts: { layout, matrix, segs, own, rels: Map(nr->rel), pinned: Set, vertical, crop, focus }
 * `focus`: seat number that should get tabindex=0 (roving tabindex); default: the user's own seat.
 * Ghost places (not sold on this run) are drawn hatched with "×", are not focusable and have no data-nr.
 * The own seat has data-own, so the caller can scroll it into view.
 */
export function carMapSvg({ layout, matrix, segs, own, rels, pinned, vertical, crop, focus }) {
  const W = layout.width, H = layout.height;
  const me = layout.seats.find(s => s.nr === own && !s.ghost);
  let x0 = 0, x1 = W;
  if (crop && me) {
    const R = 220;
    x0 = Math.max(0, me.cx - R); x1 = Math.min(W, me.cx + R);
    if (x1 - x0 < 2 * R) { if (x0 === 0) x1 = Math.min(W, 2 * R); else x0 = Math.max(0, W - 2 * R); }
    // never cut a seat in half at the edges: widen the window to every seat it touches
    for (let again = true; again;) {
      again = false;
      for (const s of layout.seats) {
        if (s.x >= x1 || s.x + s.w <= x0) continue;
        const a = Math.max(0, Math.min(x0, s.x)), b = Math.min(W, Math.max(x1, s.x + s.w));
        if (a < x0 || b > x1) { x0 = a; x1 = b; again = true; }
      }
    }
  }
  const pad = 6;
  // P maps car coordinates to screen coordinates (vertical = transposed: x runs down the screen).
  const P = vertical ? (x, y) => [y, x - x0] : (x, y) => [x - x0, y];
  const rect = (x, y, w, h) => { const [a, b] = P(x, y); return vertical ? [a, b, h, w] : [a, b, w, h]; };
  const VW = vertical ? H : x1 - x0, VH = vertical ? x1 - x0 : H;
  const minW = vertical ? '' : ` style="min-width:${Math.round((VW + 2 * pad) * MIN_SCALE)}px"`;
  const out = [];
  out.push(`<svg class="car" viewBox="${-pad} ${-pad} ${VW + 2 * pad} ${VH + 2 * pad}"${minW} role="group" aria-label="${esc(t('map_aria'))}">`);
  const defs = [];
  for (const k of ['blocked', 'held']) defs.push(`<pattern id="hatch-${k}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" class="h-bg ${k}"/><line x1="0" y1="0" x2="0" y2="8" class="h-ln"/></pattern>`);
  defs.push(`<clipPath id="clip"><rect x="0" y="0" width="${VW}" height="${VH}"/></clipPath>`);
  out.push(`<rect class="body" x="${-pad / 2}" y="${-pad / 2}" width="${VW + pad}" height="${VH + pad}" rx="14"/>`);
  out.push(`<g clip-path="url(#clip)">`);
  const inView = (x, w) => x + w >= x0 && x <= x1;
  const seatInView = s => s.x < x1 && s.x + s.w > x0;
  out.push('<g class="decor" aria-hidden="true">');
  for (const d of layout.decor) {
    if (d.kind === 'wall') {
      if (!inView(Math.min(d.x1, d.x2), Math.abs(d.x2 - d.x1))) continue;
      const [a, b] = P(d.x1, d.y1), [c, e] = P(d.x2, d.y2);
      out.push(`<line class="wall" x1="${a}" y1="${b}" x2="${c}" y2="${e}"/>`);
    } else if (d.kind === 'table') {
      if (!inView(d.x, d.w)) continue;
      const [a, b, w, h] = rect(d.x + 6, d.y + 6, d.w - 12, d.h - 12);
      out.push(`<rect class="table" x="${a}" y="${b}" width="${w}" height="${h}" rx="5"/>`);
    } else if (d.kind === 'sign') {
      if (!inView(d.x, d.w)) continue;
      const [a, b, w, h] = rect(d.x + 4, d.y + 4, d.w - 8, d.h - 8);
      out.push(`<g class="sign"><rect x="${a}" y="${b}" width="${w}" height="${h}" rx="6"/>`);
      if (PICTO[d.sign]) {
        const k = Math.min(w, h) / 32;
        out.push(`<g class="picto" transform="translate(${a + (w - 32 * k) / 2} ${b + (h - 32 * k) / 2}) scale(${k})">${PICTO[d.sign]}</g>`);
      } else {
        const label = { wc: 'WC', luggage: t('sign_luggage'), bike: t('sign_bike'), wheelchair: '♿', staff: t('sign_staff') }[d.sign] || '';
        const fit = label.length > 5 ? ` textLength="${w - 4}" lengthAdjust="spacingAndGlyphs"` : '';
        out.push(`<text x="${a + w / 2}" y="${b + h / 2 + 4}"${fit}>${esc(label)}</text>`);
      }
      out.push('</g>');
    }
  }
  out.push('</g>');
  const tab0 = layout.seats.some(s => !s.ghost && s.nr === focus && s.nr !== own && seatInView(s)) ? focus
    : me && seatInView(me) ? own : layout.seats.find(s => !s.ghost && seatInView(s))?.nr;
  const backrest = s => {
    // backrest on the side the passenger's back is (face +1 looks to +x, so the back is at -x)
    if (Math.abs(s.face) !== 1) return '';
    const bx = s.face === 1 ? s.x + 3 : s.x + s.w - 9;
    const [c, d, bw, bh] = rect(bx, s.y + 3, 6, s.h - 6);
    return `<rect class="back" x="${c}" y="${d}" width="${bw}" height="${bh}" rx="3"/>`;
  };
  for (const s of layout.seats) {
    if (!seatInView(s)) continue;
    const [a, b, w, h] = rect(s.x + 3, s.y + 3, s.w - 6, s.h - 6);
    if (s.ghost) {
      // a place that is not sold on this run: not a seat anyone can be in, so not interactive
      out.push(`<g class="ghost" aria-hidden="true"><rect class="cushion" x="${a}" y="${b}" width="${w}" height="${h}" rx="7" fill="url(#hatch-blocked)"/>`
        + `${backrest(s)}<text x="${a + w / 2}" y="${b + h / 2 + 5}" class="num">×</text></g>`);
      continue;
    }
    const row = matrix.get(s.nr);
    const isMe = s.nr === own;
    const st = isMe ? 'me' : row ? overall(row) : 'unknown';
    const rel = rels.get(s.nr);
    const isPinned = !!pinned?.has(s.nr);
    let fill = '';
    if (st === 'partial') {
      // fill in the order of the trip, each stretch as long as its share of the travel time
      const gid = 'g' + s.nr;
      const [gx2, gy2] = vertical ? ['0', '1'] : ['1', '0'];
      const stops = tripRuns(row, segs).map(([st2, a0, b0]) => {
        const sc = STOP_CLASS[st2] || 'st-unknown';
        return `<stop offset="${a0.toFixed(4)}" class="${sc}"/><stop offset="${b0.toFixed(4)}" class="${sc}"/>`;
      });
      defs.push(`<linearGradient id="${gid}" x1="0" y1="0" x2="${gx2}" y2="${gy2}">${stops.join('')}</linearGradient>`);
      fill = ` fill="url(#${gid})"`;
    } else if (st === HELD || st === BLOCKED) fill = ` fill="url(#hatch-${st})"`;
    const cls = ['seat', 's-' + st, rel ? 'nb' : '', isPinned ? 'pin' : '', !isMe && !rel && !isPinned ? 'dim' : ''].filter(Boolean).join(' ');
    // "Your seat 83" / "Seat 81, next to you, booked"
    const name = isMe ? tr('your_seat', { nr: s.nr }, `${cap(t('st_me'))} ${s.nr}`)
      : [tr('seat_n', { nr: s.nr }, `${t('seat')} ${s.nr}`), rel ? t('rel_' + rel) : '', t('st_' + st)].filter(Boolean).join(', ');
    const attrs = isMe ? 'data-own="" role="img"' : `role="button" aria-pressed="${isPinned}"`;
    out.push(`<g class="${cls}" data-nr="${s.nr}" ${attrs} tabindex="${s.nr === tab0 ? 0 : -1}" aria-label="${esc(name)}"><title>${esc(name)}</title>`);
    out.push(`<rect class="cushion" x="${a}" y="${b}" width="${w}" height="${h}" rx="7"${fill}/>`);
    out.push(backrest(s));
    if (st === 'partial') {
      // not by colour alone: a small half-filled disc (the ◐ of the legend) in the top right corner
      const bx = a + w - 5, by = b + 5;
      out.push(`<g class="badge"><circle cx="${bx}" cy="${by}" r="6"/><path d="M${bx} ${by - 6}a6 6 0 0 0 0 12z"/></g>`);
    }
    out.push(`<text x="${a + w / 2}" y="${b + h / 2 + (isMe ? 0 : 5)}" class="num">${esc(isMe ? t('you_short') : String(s.nr))}</text>`);
    if (isMe) out.push(`<text x="${a + w / 2}" y="${b + h / 2 + 12}" class="num small">${s.nr}</text>`);
    out.push('</g>');
  }
  out.push('</g>');
  out.splice(1, 0, `<defs>${defs.join('')}</defs>`);
  out.push('</svg>');
  return out.join('');
}

/**
 * Route timeline: rows = stretches between stops, columns = seats.
 * cols: [{nr, rel|null, isMe}]; stationName(epa) -> label; failed: Set of stretch indexes that could not be loaded.
 * It repeats the seat-by-seat list in a visual form, so it is hidden from screen readers (aria-hidden on the container).
 */
export function timelineHtml({ segs, cols, matrix, stationName, failed = new Set() }) {
  const n = cols.length;
  const head = cols.map(c => `<div class="th${c.isMe ? ' me' : ''}" title="${esc(c.isMe ? t('you') : t('rel_' + (c.rel || 'PICKED')))}">`
    + `<b>${esc(c.nr)}</b><small>${esc(c.isMe ? t('you') : t('relshort_' + (c.rel || 'PICKED')))}</small></div>`).join('');
  const rows = [];
  segs.forEach((g, i) => {
    const hpx = Math.round(Math.min(96, Math.max(34, g.mins * 0.55)));
    rows.push(`<div class="stn"><time>${esc(hhmm(g.dep))}</time> ${esc(stationName(g.from))}</div>`);
    for (const c of cols) {
      const row = matrix.get(c.nr);
      // a stretch not loaded: free, held or not for sale on the whole trip is the same on every stretch;
      // booked somewhere is "pending" until the detail is loaded; a stretch whose request failed is unknown
      const whole = row && [FREE, HELD, BLOCKED].includes(row.full) ? row.full : null;
      const st = row ? (row.states[i] ?? whole ?? (failed.has(i) || row.full !== TAKEN ? 'unknown' : 'pending')) : 'unknown';
      // your own seat: plain when booked (as it should be), marked where it is not
      const off = c.isMe && row && row.states[i] && row.states[i] !== TAKEN;
      const cl = c.isMe ? `cell me${off ? ' off' : ''}` : `cell s-${st}`;
      const tip = `${c.nr}: ${t(c.isMe && !off ? 'st_me' : 'st_' + st)} · ${stationName(g.from)} → ${stationName(g.to)}`;
      rows.push(`<div class="${cl}" style="height:${hpx}px" title="${esc(tip)}"><span>${c.isMe && !off ? '' : glyph(st)}</span></div>`);
    }
  });
  const last = segs[segs.length - 1];
  if (last) {
    rows.push(`<div class="stn end"><time>${esc(hhmm(last.arr))}</time> ${esc(stationName(last.to))}</div>`);
    for (let k = 0; k < n; k++) rows.push('<div class="cell endcap"></div>');
  }
  return `<div class="tl" style="--n:${n}"><div class="th corner"></div>${head}${rows.join('')}</div>`;
}

/** Plain-language summary of one seat over the trip. */
export function describeSeat(row, segs, stationName) {
  if (!row) return t('st_unknown');
  const o = overall(row);
  if (o === FREE) return t('sum_free_all');
  if (o === TAKEN) return t('sum_taken_all');
  if (o === BLOCKED && row.states.every(x => x === null || x === BLOCKED)) return t('sum_blocked_all');
  if (o === HELD && row.states.every(x => x === null || x === HELD)) return t('sum_held_all');
  if (row.states.every(x => x === null)) return o === 'pending' ? t('sum_pending') : t('st_' + o);
  const parts = [];
  let cur = null;
  row.states.forEach((st, i) => {
    if (cur && cur.st === st) cur.to = i; else { cur = { st, from: i, to: i }; parts.push(cur); }
  });
  return parts.map(p => t('sum_part', {
    state: t('st_' + (p.st ?? 'unknown')),
    from: stationName(segs[p.from].from), to: stationName(segs[p.to].to),
  })).join('; ');
}
