"""Build data/stations.json for the app.

Inputs (JSON files you download yourself, read-only):
  1. PKP Intercity station list: the `stacje` array returned by the e-IC method
     Aktualizacja/pobierzStacje (fields nazwa, kodEVA, kodEPA, coordinates).
  2. Koleo station list: GET https://koleo.pl/api/v2/main/stations
     (headers X-KOLEO-Version: 2, X-KOLEO-Client: Nuxt-1), used only to find the
     unabbreviated name of each station ("Gdańsk Gł." -> "Gdańsk Główny").

Output: data/stations.json, an array of
  [ticketName, fullName or "", kodEVA (HAFAS id, used to start a lookup), kodEPA (used for segments), countryCode]

Usage: python3 -I tools/build_stations.py pkpic_stations.json koleo_stations.json data/stations.json
"""
import json
import math
import re
import sys
import unicodedata


def fold(s):
    s = unicodedata.normalize("NFD", s.lower())
    return "".join(c for c in s if unicodedata.category(c) != "Mn").replace("ł", "l")


def toks(s):
    return [t for t in re.split(r"[^a-z0-9]+", fold(s)) if t]


def name_match(abbr, full):
    """Every token of the abbreviated name must prefix-match a later token of the full name."""
    ta, tb = toks(abbr), toks(full)
    if not ta or not tb:
        return False
    j = 0
    for t in ta:
        while j < len(tb) and not (tb[j].startswith(t) or t.startswith(tb[j])):
            j += 1
        if j == len(tb):
            return False
        j += 1
    return True


def main(ic_path, koleo_path, out_path):
    ic = json.load(open(ic_path, encoding="utf-8"))
    ic = ic["stacje"] if isinstance(ic, dict) else ic
    ko = json.load(open(koleo_path, encoding="utf-8"))
    ko = [k for k in ko if k.get("latitude") and k.get("transport_mode") == "rail" and not k.get("is_group")]
    out, seen_epa = [], set()
    for s in sorted(ic, key=lambda s: fold(s["nazwa"])):
        epa, eva = int(s.get("kodEPA") or 0), int(s.get("kodEVA") or 0)
        if not epa or not eva or epa in seen_epa:
            continue  # "(dowolna stacja)" groups have no EPA code
        seen_epa.add(epa)
        name = s["nazwa"].strip()
        lat = float(s.get("szerokoscGeograficzna") or 0)
        lon = float(s.get("dlugoscGeograficzna") or 0)
        best = None
        for k in ko:
            if not name_match(name, k["name"]):
                continue
            d = 0.0
            if lat:
                d = math.hypot((k["latitude"] - lat) * 111, (k["longitude"] - lon) * 111 * math.cos(math.radians(lat)))
                if d > 3:
                    continue
            key = (round(d, 1), -len(toks(k["name"])))
            if best is None or key < best[0]:
                best = (key, k["name"].strip())
        full = best[1] if best and fold(best[1]) != fold(name) else ""
        out.append([name, full, eva, epa, s.get("skrotKraju") or ""])
    json.dump(out, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(f"{len(out)} stations written to {out_path} ({sum(1 for r in out if r[1])} with full names)")


if __name__ == "__main__":
    main(*sys.argv[1:4])
