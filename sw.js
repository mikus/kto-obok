// Offline shell for the app's own files. Requests to other hosts (the seat-map service) are never touched.
//
// Every page load is served from one complete saved copy of the app, so old and new files are never mixed,
// even on a slow or broken connection. After each start of the app the worker asks the server for the files
// again in the background; when every file arrived and something changed, it saves them as a new copy,
// which is used from the next start. With nothing saved yet (first visit) the network answers.
// Copies are named per app folder: other copies of the app on the same site (user.github.io/<repo>/) keep theirs.
const PREFIX = 'kto-obok-copy-' + new URL(self.registration.scope).pathname + '|';
const DONE = '__complete__';
const SHELL = ['./', 'styles.css', 'manifest.webmanifest', 'data/stations.json', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/api.js', 'js/stations.js', 'js/layout.js', 'js/occupancy.js', 'js/render.js', 'js/i18n.js'];
const CHECK_DELAY_MS = 3000; // let the page finish loading before looking for a new version

const abs = p => new URL(p, self.registration.scope).href;
const SHELL_URLS = new Set(SHELL.map(abs));
const pins = new Map(); // page (client id) -> the copy it was started from

/** The newest copy that was saved whole. Copy names end in a zero-padded time, so they sort by age. */
async function newestCopy() {
  const names = (await caches.keys()).filter(k => k.startsWith(PREFIX)).sort().reverse();
  for (const name of names) if (await (await caches.open(name)).match(abs(DONE))) return name;
  return null;
}

let checking = null;
/** Fetch every file; save them as a new copy only if all arrived and something changed (or `force`). */
function saveCopy(force) {
  checking ||= (async () => {
    // Read each body as soon as its answer arrives: an unread body holds its connection (HTTP/1.1, no-store).
    const res = await Promise.all(SHELL.map(async u => {
      const r = await fetch(abs(u), { cache: 'no-cache' });
      return { ok: r.ok && r.type === 'basic', headers: r.headers, body: await r.arrayBuffer() };
    }));
    if (!res.every(r => r.ok)) return false;
    const bodies = res.map(r => r.body);
    const cur = await newestCopy();
    if (cur && !force) {
      const c = await caches.open(cur);
      const same = await Promise.all(SHELL.map(async (u, i) => {
        const old = await c.match(abs(u));
        if (!old) return false;
        const a = new Uint8Array(await old.arrayBuffer()), b = new Uint8Array(bodies[i]);
        return a.length === b.length && a.every((x, k) => x === b[k]);
      }));
      if (same.every(Boolean)) return false;
    }
    const name = PREFIX + String(Date.now()).padStart(15, '0');
    const c = await caches.open(name);
    await Promise.all(SHELL.map((u, i) => c.put(abs(u), new Response(bodies[i], { headers: res[i].headers }))));
    await c.put(abs(DONE), new Response(name)); // written last: only now does the copy count
    // Keep this copy and the one before it (pages that are open may still use it); drop the rest.
    // Also drop the caches of earlier versions of this worker ('kto-obok-v2', unscoped 'kto-obok-copy-<time>').
    const old = (await caches.keys()).filter(k => k !== name && (k.startsWith(PREFIX) || /^kto-obok-(v2|copy-\d+)$/.test(k))).sort().reverse();
    let kept = 0;
    for (const k of old) if (!(k.startsWith(PREFIX) && kept++ < 1)) await caches.delete(k);
    return true;
  })().finally(() => { checking = null; });
  return checking;
}

self.addEventListener('install', e => e.waitUntil(saveCopy(true).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
// The page asks for a check when it comes back to the screen: an app left open across a deploy gets the new copy too.
self.addEventListener('message', e => { if (e.data === 'check') e.waitUntil(saveCopy(false).catch(() => {})); });

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // Every address of the app page (?train=…, index.html) is the same page; other files by path only.
  const scope = new URL(self.registration.scope).pathname;
  const isPage = (url.pathname === scope || url.pathname === scope + 'index.html');
  const key = isPage ? abs('./') : url.origin + url.pathname;
  if (!SHELL_URLS.has(key)) return; // not one of the app's files
  const nav = req.mode === 'navigate';
  e.respondWith((async () => {
    const name = (!nav && pins.get(e.clientId)) || await newestCopy();
    if (nav && e.resultingClientId && name) pins.set(e.resultingClientId, name);
    const hit = name && await (await caches.open(name)).match(key);
    return hit || fetch(req);
  })());
  if (nav) e.waitUntil(new Promise(r => setTimeout(r, CHECK_DELAY_MS)).then(() => saveCopy(false)).catch(() => {}));
});
