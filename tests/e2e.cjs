// Live end-to-end check: serves nothing itself; expects the app at BASE (default http://localhost:8765/).
// usage: node tests/e2e.cjs "<query string>" out.png [desktop]
const { chromium, devices } = require('playwright');
(async () => {
  const [qs, out, mode] = process.argv.slice(2);
  const base = process.env.BASE || 'http://localhost:8765/';
  const b = await chromium.launch();
  const ctx = mode === 'desktop'
    ? await b.newContext({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 })
    : await b.newContext({ ...devices['Pixel 7'] });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  let calls = 0; p.on('request', r => { if (r.url().includes('bilkom.pl')) calls++; });
  const t0 = Date.now();
  await p.goto(base + '?' + qs);
  await p.waitForFunction(() => {
    const s = document.getElementById('status');
    return s && (s.classList.contains('err') || /as of|Stan rezerwacji/.test(s.textContent));
  }, null, { timeout: 120000 }).catch(() => errors.push('timeout waiting for result'));
  const txt = id => p.$eval('#' + id, el => el.innerText.trim()).catch(() => '');
  console.log(JSON.stringify({
    secs: Math.round((Date.now() - t0) / 1000), bilkomCalls: calls,
    status: await txt('status'), stub: await txt('stub'), verdict: await txt('verdict'), banners: await txt('banners'),
    carLine: await txt('carLine'), seats: await txt('seatList'), free: await txt('freeOpts'),
    timelineCols: await p.$$eval('.tl .th', els => els.length).catch(() => 0),
    mapSeats: await p.$$eval('svg.car .seat', els => els.length).catch(() => 0),
    errors,
  }, null, 1));
  await p.screenshot({ path: out, fullPage: true });
  await b.close();
})();
