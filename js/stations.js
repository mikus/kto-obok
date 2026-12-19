// Station list: [ticketName, fullName, eva, epa, country] from data/stations.json.
// Search folds diacritics and matches abbreviations both ways ("Gdańsk Gł." <-> "Gdansk Glowny").

let list = [], byEva = new Map(), byEpa = new Map();

export function fold(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l');
}
const tokens = s => fold(s).split(/[^a-z0-9]+/).filter(Boolean);
// Ticket abbreviations: "W-wa Centr.", "Wwa Wsch." for Warsaw; "Hbf" for a German main station ("Berlin Hbf").
const queryTokens = s => tokens(fold(s).replace(/\bw\s*-\s*wa\b|\bwwa\b/g, 'warszawa').replace(/\bhbf\b/g, 'hauptbahnhof'));
// Main stations rank first among stations of the same city.
const MAIN = /\bgl\b|glowny|centr|\bhbf\b|hauptbahnhof|\bhl\b|fabryczna|kaliska|wschodnia|zachodnia|\bwsch\b|\bzach\b/;

export function setStations(rows) {
  list = rows.map(([name, full, eva, epa, cc]) => ({
    name, full, eva, epa, cc,
    label: full || name,
    toks: tokens(name), ftoks: full ? tokens(full) : [],
    // tokens written with a dot on the ticket ("Gł.", "Wsch.") may be expanded by the query ("glowny")
    abbr: new Set((fold(name).match(/[a-z0-9]+(?=\.)/g) || [])),
    main: MAIN.test(fold(name)) || MAIN.test(fold(full || '')),
  }));
  byEva = new Map(list.map(s => [s.eva, s]));
  byEpa = new Map(list.map(s => [s.epa, s]));
}

export async function loadStations(url = 'data/stations.json') {
  const res = await fetch(url);
  if (!res.ok) throw new Error('stations ' + res.status);
  setStations(await res.json());
  return list.length;
}

export const stationByEva = eva => byEva.get(Number(eva));
export const stationByEpa = epa => byEpa.get(Number(epa));

// Every query token must prefix-match (in either direction) a distinct station token, in order.
function matchScore(q, st) {
  let best = 0;
  for (const t of [st.toks, st.ftoks]) {
    if (!t.length) continue;
    let j = 0, ok = true, exact = 0;
    for (const [qi, w] of q.entries()) {
      // A longer query word may expand a shorter station word ("glowny" for "Gł."), but not as the first word,
      // so "Słupsk" does not match "Wodzisław Śl." and "Nasielsk" does not match "... na Moravě".
      const expands = tj => qi > 0 && w.startsWith(tj) && ((tj.length >= 2 && st.abbr.has(tj)) || tj.length >= 4);
      while (j < t.length && !(t[j].startsWith(w) || expands(t[j]))) j++;
      if (j === t.length) { ok = false; break; }
      if (t[j] === w) exact++;
      j++;
    }
    if (!ok) continue;
    let s = 10 + exact * 3 + (q.length === t.length ? 4 : 0);
    if (t[0] === q[0]) s += 5;
    best = Math.max(best, s);
  }
  if (!best) return 0;
  if (st.cc === 'PL') best += 2;
  if (st.main) best += 2;
  return best;
}

export function searchStations(query, limit = 8) {
  const q = queryTokens(query);
  if (!q.length) return [];
  return list
    .map(s => [matchScore(q, s), s])
    .filter(([sc]) => sc > 0)
    .sort((a, b) => b[0] - a[0] || a[1].label.length - b[1].label.length || a[1].label.localeCompare(b[1].label, 'pl'))
    .slice(0, limit)
    .map(([, s]) => s);
}

/**
 * Station for free text the user typed without picking from the list: an exact name, or the only match.
 * Returns null when the text is ambiguous ("Łódź", "Kraków"), so the caller asks the user to pick.
 */
export function resolveStation(text) {
  const f = fold(text).trim().replace(/\s+/g, ' ');
  const exact = list.find(s => fold(s.label) === f || fold(s.name) === f);
  if (exact) return exact;
  const hits = searchStations(text, 2);
  return hits.length === 1 ? hits[0] : null;
}
