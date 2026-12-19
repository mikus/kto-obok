# Kto obok? — seat neighbours on PKP Intercity trains

A small web app for your phone. You enter your PKP Intercity ticket (train number, date, start and end station, car and seat). The app shows whether the seats around you are booked, and **between which stations**. It draws your car's real layout and a station-by-station timeline for every neighbouring seat:
- the seat next to you;
- the seat facing you;
- the seat diagonally opposite;
- the seat across the aisle;
- everyone in your compartment.

It runs entirely in the browser and needs no account, no server and no API key. Installed from Chrome on Android, it behaves like an app (its own icon, full screen, last result kept offline).

> *Polski:* Aplikacja pokazuje, czy miejsca obok Twojego w pociągu PKP Intercity są zarezerwowane i na jakim odcinku trasy. Wpisz numer pociągu, datę, stacje, wagon i miejsce z biletu.

---

## Where the data comes from (research summary, December 2026)

There is **no official public API** for seat reservations from PKP Intercity, PKP S.A., PKP PLK, Koleo or Bilkom.
- EU rules (2021/782 Annex II and the TEL TSI) require seat-availability data to be shared only with ticket vendors, under contract.
- PKP Intercity's agent API (UWH) is closed to new applicants until Q4 2027.

| Source | Seat state per seat | Per route segment | Works from a phone browser | Notes |
|---|---|---|---|---|
| **Bilkom seat map** (`POST https://bilkom.pl/grm`) | ✅ | ✅ (query each stop-to-stop stretch) | ✅ (answers any web origin, CORS) | **Used by this app.** PKP Informatyka's backend for Bilkom's graphical seat picker. Read-only, no login, one call returns every car. Unofficial and undocumented, so it may change. |
| PKP Intercity e-IC (`api-gateway.intercity.pl/grm/...`) | ✅ (SVG per car) | ✅ | ❌ (Akamai bot wall + CORS limited to intercity.pl) | Same seat-map system. Works only from a real browser on ebilet.intercity.pl, so an app would need a hidden WebView. |
| Koleo (`api.koleo.pl/v2/main/seats_availability`) | ✅ | ✅ | ❌ | Since mid-2026 it needs a personal Koleo login token. Its CORS allows only koleo.pl, and its terms (§1.6) forbid automated access. |
| PKP PLK Open Data API (`pdp-api.plk-sa.pl`) | ❌ | — | ❌ (key, no CORS) | Official. Timetables, delays and, since Dec 2026, train compositions, but no seats. Needs a free API key. |
| GTFS (mkuran.pl), portalpasazera.pl, Trainline/Omio etc. | ❌ | — | — | Timetables only, or B2B seat maps under contract. |

### How the app works out who sits where and when

1. **Whole trip, one call.** The app asks for your trip, from your station to your destination. The answer lists every stop with times, every car and every seat with a state: `AVAILABLE`, `RESERVED` or `BLOCKED`, plus quota holds such as seats kept for MPs, families or passengers with reduced mobility, with a release time. A seat that is free on the whole trip is free on every part of it.
2. **Car drawing.** The app fetches the official layout SVG of your car (cached per layout). From it, it finds your neighbours geometrically: same bench, facing, diagonal, across the aisle, and same compartment, which needs walls on both sides. Without a drawing it falls back to PKP's seat numbering rules:
   - tens digit = compartment;
   - in compartments, x5/x6 are window seats and x1/x2 are corridor seats;
   - in open 2nd class, 1/2/5/6 are window seats and 3/4/7/8 are aisle seats.
3. **Stretch by stretch.** The app re-asks only if a neighbour (or a seat you tapped) is booked somewhere. It sends one call per stretch between two consecutive passenger stops. A stop counts when it has commercial times or the train waits there; pure pass-through points are skipped. If the stretches on both sides of a stop without timetable times come back empty, they are asked for together as one stretch. A stretch that still comes back empty, or whose call fails, is shown as “?” and can be retried on its own. Each call again covers the whole train. A seat's state on each stretch shows where that passenger boards and leaves. This was verified live: the whole-trip state equals the combination of the stretch states, with 0 mismatches over about 480 seats on 4 trains.
4. **Drawing.** The app shows:
   - a seat map of your car, with neighbours outlined and seats coloured free, booked, booked part of the way, held or not for sale;
   - a vertical route timeline, with one column per neighbour and one row per stretch;
   - a plain-language list, e.g. *"85 · next to you — free Warszawa Centralna → Ciechanów; booked Ciechanów → Gdańsk Główny"*;
   - the seats in your car that are free for your whole trip, and any empty compartments.

A check takes 2–3 requests when every seat around you is free. When the stretch detail is needed, it takes one more request per stretch: about 10–25 for a long day trip. Requests go out at most 2 at a time and at least 350 ms apart. They are sent only when you check a trip, open a check link, or ask for the detail; Stop or Change cancels what is still queued.

### Things to know

- **"Free" means "nobody reserved it".** Since June 2024, reservation is optional on most TLK, IC and EIC trains. There, passengers without a reservation (season tickets, Interrail, conductor sales) can sit in a free seat. The app shows a banner when the car's service codes say so (`REZM1` = optional, `REZO` = mandatory, as on EIP).
- **Your own seat shows as booked**, because it is booked by you. If it shows as free, held or not for sale, the app warns you: wrong car, seat or date, or a ticket without a seat reservation. Once the stretch detail is loaded, it also warns if your seat is free on part of the trip you entered, which usually means a wrong start or end station.
- **Bookings change until departure.** Quota holds are released about 24 h to a few hours before departure. Check again shortly before boarding.
- **Night trains:** if your train leaves around midnight, enter the departure time from your ticket. The app also detects this case and picks the right run itself.
- **Split trains:** if your car runs in the other portion of the train, the app tells you.
- **International trains:** only the Polish part is visible. Reservations made with other railways may be missing, and the app says so in a banner. The car drawing is fetched for the Polish part of the trip.
- **Trains that already left:** the app still shows the result, with a banner, but does not load the stretch detail on its own.
- **Couchettes and sleepers:** there is no car drawing; neighbours are the other berths of your compartment.

### Etiquette and terms

The app is meant for personal use:
- it makes read-only calls only, and only when you check a trip;
- it never adds anything to a cart or holds a seat;
- it never logs in;
- it never uses any credential.

Bilkom's terms forbid actions that disrupt the service (§11.4), so keep it at that. Don't turn it into a polling bot or a public multi-user service. This project is not affiliated with PKP Intercity, PKP Informatyka (Bilkom) or Koleo.

---

## Put it on your Android phone

The app is a set of static files, so any static host works. The easiest is **GitHub Pages**:

1. Create a public GitHub repository. Pages on a private repository needs a paid plan, and nothing here is secret.
2. Upload the contents of this folder (everything except `tests/` and `tools/`, which are optional).
3. In the repository, open **Settings → Pages → Build and deployment**. Set **Source: Deploy from a branch** and **Branch: `main` / root**, then save.
4. After a minute the app is at `https://<your-user>.github.io/<repo>/`.
5. Open that address in **Chrome on Android**. Tap the **⋮ menu**, then **Add to Home screen** (or **Install app**). It now opens like an app.

Other options:
- **Netlify Drop:** drag the folder onto app.netlify.com/drop.
- **Cloudflare Pages.**
- Any web server.

It must be served over **https** for the install and offline features (or from `localhost` while developing). For a quick test on a computer:

```bash
python3 -m http.server 8765
```

Then open http://localhost:8765.

**Tip:** after a check, the address bar holds your ticket (`?train=…&date=…&from=…&to=…&car=…&seat=…`). Bookmark it to re-check with one tap. Opening it shows the last saved result at once, also offline on the train, and refreshes it when there is a connection. The installed app always opens on its start page with your last result. A trip stays under **Recent checks** until its train arrives, so an overnight train can still be checked after midnight.

**Updates:** the app keeps a complete copy of its files for offline use and always starts from one whole copy. After you upload a new version, the app fetches it in the background (when it starts, or when it comes back to the screen after 10 minutes or more) and uses it from the next start.

### If Bilkom stops allowing calls from other sites

`proxy/worker.js` is a ~40-line **Cloudflare Worker**. It forwards only the three seat-map paths to bilkom.pl, and only for your app's address.
1. Deploy it on the free plan.
2. Set `ALLOWED_ORIGIN` in it to your app's address.
3. Enter the worker URL in the app under **Settings → Seat-map service address**.

Another way around that would be a Capacitor/WebView wrapper, which has no CORS limits. It is not included.

---

## Development

```
index.html, styles.css      page and styles (no build step, plain ES modules)
js/api.js                   Bilkom calls, pacing, retries (all URL shapes are here)
js/stations.js              station search (diacritics, abbreviations like "Gł." ↔ "Główny")
js/layout.js                SVG layout parser + neighbour algorithm + numbering fallback
js/occupancy.js             seat states, stretches, per-seat timeline, summaries
js/render.js                car map SVG and timeline HTML
js/i18n.js                  English and Polish
js/app.js                   form, flow, persistence
data/stations.json          588 stations: [ticket name, full name, HAFAS/EVA id, EPA id, country]
sw.js, manifest.webmanifest offline shell and install metadata
proxy/worker.js             optional CORS proxy
tools/build_stations.py     rebuilds data/stations.json
tests/                      unit tests (fixtures are real responses) and a live browser check
```

Run the unit tests:

```bash
npm test
```

Run the live end-to-end check, which needs Playwright and calls bilkom.pl. Start a local server in one terminal:

```bash
python3 -m http.server 8765
```

Then, in another terminal:

```bash
node tests/e2e.cjs "train=IC%2015112&date=2026-12-20&from=5100065&to=5100009&car=12&seat=83" out.png
```

Use a date within the next ~30 days.

`data/stations.json` comes from PKP Intercity's station list (e-IC `Aktualizacja/pobierzStacje`, which has both the EVA and the EPA codes). Koleo's station list supplies the unabbreviated names. See the header of `tools/build_stations.py`. Station codes rarely change.
