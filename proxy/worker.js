// Optional Cloudflare Worker proxy for "Kto obok?".
// Use it only if bilkom.pl stops answering browser requests from other sites (CORS).
// It forwards POST requests for the seat-map paths to bilkom.pl and nothing else.
//
// Deploy: Cloudflare dashboard -> Workers -> Create -> paste this file -> Deploy.
// Set ALLOWED_ORIGIN below to the address you host the app at (e.g. https://yourname.github.io).
// Then in the app: Settings -> "Seat-map service address" -> https://<your-worker>.workers.dev

const UPSTREAM = 'https://bilkom.pl';
const ALLOWED_ORIGIN = 'https://yourname.github.io';
const PATHS = new Set(['/grm', '/grm/wagon/schemat/svg/availableIC', '/grm/epaStationName']);

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': origin === ALLOWED_ORIGIN ? origin : ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '1800',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST' || !PATHS.has(url.pathname) || origin !== ALLOWED_ORIGIN) {
      return new Response('Not allowed', { status: 403, headers: cors });
    }
    const body = await request.text();
    if (body.length > 4000) return new Response('Too large', { status: 413, headers: cors });
    const res = await fetch(UPSTREAM + url.pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*' },
      body,
    });
    const headers = new Headers(cors);
    headers.set('Content-Type', res.headers.get('Content-Type') || 'application/json');
    return new Response(res.body, { status: res.status, headers });
  },
};
