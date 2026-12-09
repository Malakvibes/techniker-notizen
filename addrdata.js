'use strict';

/* Offline-Adressdaten für die Eingabehilfe im Adressformular.
 *
 * Die Daten liegen als Dateien in data/ und werden mit der App ausgeliefert
 * (Service-Worker-Cache). Zur Laufzeit gibt es KEINE Anfrage an fremde Server:
 * Straßensuche, Hausnummer → PLZ und „Standort übernehmen“ rechnen alles auf dem Gerät.
 *
 *   data/adressen-muenchen.json  © OpenStreetMap-Mitwirkende, ODbL
 *   data/plz-orte.json           GeoNames, CC BY 4.0
 *
 * Erzeugt mit tools/build-address-data.mjs. */

const AddressData = (() => {
  const ADDR_URL = 'data/adressen-muenchen.json';
  const PLZ_URL = 'data/plz-orte.json';

  let loading = null;
  let info = null;        // { attribution, area, generated, plzAttribution }
  let plzList = [];       // [[plz, ort]] aus der Adressdatei
  let plzOrte = {};       // plz → "Ort|Ort2" (ganz Deutschland)
  let streets = [];       // [{ name, raw, keys: [[A-Suffixe], [B-Suffixe]], cities: Map(ort → Set(plzIdx)) }]
  let pts = null;         // alle Hausnummern: { street: Int32Array, lat, lon: Int32Array (1e-5°), pc: Int32Array, hn: [] }
  let houseStart = null;  // Int32Array: erster Punkt jeder Straße (+ Ende)

  /* ---------- Normalisieren ---------- */

  const UML = {
    A: { 'ä': 'a', 'ö': 'o', 'ü': 'u', 'ß': 'ss' },
    B: { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss' },
  };
  const MARKS = /\p{M}/gu;

  function foldV(str, v) {
    return String(str ?? '').normalize('NFC').toLowerCase()
      .replace(/[äöüß]/g, (c) => UML[v][c])
      .normalize('NFD').replace(MARKS, '');
  }

  // „Kaiser-Ludwig-Platz“ → ["kaiserludwigplatz", "ludwigplatz", "platz"]
  function suffixes(name, v) {
    const words = foldV(name, v).split(/[\s\-./,()']+/).filter(Boolean);
    const out = [];
    for (let i = 0; i < words.length; i++) out.push(words.slice(i).join(''));
    return out;
  }

  const compact = (q, v) => foldV(q, v).replace(/[\s\-./,()']+/g, '');
  const normHn = (hn) => String(hn).replace(/\s+/g, '').toLowerCase();

  /* „Hauptstr. 12a“ → { street: "Hauptstr.", hn: "12a" } */
  function splitStreet(value) {
    const v = String(value || '').trim();
    const m = v.match(/^(.*?\D)\s*(\d+\s*[a-zA-Z]?(?:\s*[-/]\s*\d*\s*[a-zA-Z]?)?)$/);
    if (m && /[a-zA-ZäöüÄÖÜß]/.test(m[1])) return { street: m[1].trim(), hn: m[2].replace(/\s+/g, '') };
    return { street: v, hn: '' };
  }

  /* ---------- Laden ---------- */

  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
  }

  function load() {
    if (!loading) {
      loading = (async () => {
        const [addr, plz] = await Promise.all([fetchJson(ADDR_URL), fetchJson(PLZ_URL).catch(() => null)]);
        if (!addr || addr.format !== 1 || !Array.isArray(addr.streets)) throw new Error('Adressdaten haben ein unbekanntes Format.');
        plzList = addr.plz;
        plzOrte = (plz && plz.plz) || {};
        info = { attribution: addr.attribution, area: addr.area, generated: addr.generated, plzAttribution: plz && plz.attribution };

        let total = 0;
        for (const s of addr.streets) total += s[2].length;
        pts = { street: new Int32Array(total), lat: new Int32Array(total), lon: new Int32Array(total), pc: new Int32Array(total), hn: new Array(total) };
        houseStart = new Int32Array(addr.streets.length + 1);

        let k = 0;
        streets = addr.streets.map((row, si) => {
          const [name, hns, pcs, dLat, dLon] = row;
          const hnList = hns.split('|');
          const cities = new Map();
          houseStart[si] = k;
          let lat = 0;
          let lon = 0;
          for (let i = 0; i < pcs.length; i++) {
            lat += dLat[i];
            lon += dLon[i];
            pts.street[k] = si;
            pts.lat[k] = lat;
            pts.lon[k] = lon;
            pts.pc[k] = pcs[i];
            pts.hn[k] = hnList[i];
            k++;
            const city = plzList[pcs[i]][1];
            if (!cities.has(city)) cities.set(city, new Set());
            cities.get(city).add(pcs[i]);
          }
          return { name, keys: null, cities };
        });
        houseStart[addr.streets.length] = k;
        return info;
      })();
      loading.catch(() => { loading = null; }); // später erneut versuchen dürfen
    }
    return loading;
  }

  const isReady = () => pts !== null;

  /* ---------- Straßen vorschlagen ---------- */

  function keysOf(s) {
    if (!s.keys) s.keys = [suffixes(s.name, 'A'), suffixes(s.name, 'B')];
    return s.keys;
  }

  /* Rang 0: Straßenname beginnt mit der Eingabe, 1: ein späteres Wort beginnt damit. */
  function rankName(name, keys, qa, qb) {
    let best = -1;
    for (const [list, q] of [[keys[0], qa], [keys[1], qb]]) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].startsWith(q)) { const r = i === 0 ? 0 : 1; if (best < 0 || r < best) best = r; break; }
      }
    }
    return best;
  }

  /* Liefert [{ street, city, zips: [...], own }] – eigene Adressen zuerst. */
  function suggest(query, own = [], limit = 6) {
    const qa = compact(query, 'A');
    const qb = compact(query, 'B');
    if (qa.length < 2) return [];
    const out = [];
    const seen = new Set();
    const push = (item) => {
      const key = `${foldV(item.street, 'B')}|${foldV(item.city, 'B')}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(item);
    };

    // Eigene, schon angelegte Straßen (auch außerhalb Münchens)
    const ownHits = [];
    for (const o of own) {
      const r = rankName(o.street, [suffixes(o.street, 'A'), suffixes(o.street, 'B')], qa, qb);
      if (r >= 0) ownHits.push({ r, o });
    }
    ownHits.sort((x, y) => x.r - y.r || x.o.street.localeCompare(y.o.street, 'de'));
    for (const { o } of ownHits.slice(0, 3)) push({ street: o.street, city: o.city, zips: o.zip ? [o.zip] : [], own: true });

    if (isReady()) {
      const hits = [];
      for (let i = 0; i < streets.length; i++) {
        const r = rankName(streets[i].name, keysOf(streets[i]), qa, qb);
        if (r >= 0) hits.push({ r, i });
      }
      hits.sort((x, y) => x.r - y.r || streets[x.i].name.length - streets[y.i].name.length
        || streets[x.i].name.localeCompare(streets[y.i].name, 'de'));
      for (const { i } of hits) {
        const s = streets[i];
        // München zuerst, dann die Nachbarorte
        const cities = [...s.cities.keys()].sort((x, y) => (y === 'München') - (x === 'München') || x.localeCompare(y, 'de'));
        for (const city of cities) {
          push({ street: s.name, city, zips: [...s.cities.get(city)].map((p) => plzList[p][0]).sort(), own: false });
          if (out.length >= limit) return out;
        }
      }
    }
    return out.slice(0, limit);
  }

  /* ---------- Hausnummer → PLZ ---------- */

  function streetIndex(name) {
    const want = foldV(name, 'B').replace(/[\s\-.]+/g, '');
    // gängige Abkürzung „str.“ → „straße“
    const variants = [want, want.replace(/str$/, 'strasse')];
    for (let i = 0; i < streets.length; i++) {
      const k = foldV(streets[i].name, 'B').replace(/[\s\-.]+/g, '');
      if (variants.includes(k)) return i;
    }
    return -1;
  }

  const point = (k) => ({
    street: streets[pts.street[k]].name,
    hn: pts.hn[k],
    zip: plzList[pts.pc[k]][0],
    city: plzList[pts.pc[k]][1],
    lat: pts.lat[k] / 1e5,
    lon: pts.lon[k] / 1e5,
  });

  /* Genau diese Adresse? → { street, hn, zip, city, lat, lon } oder null.
   * Gibt es die Nummer in mehreren Orten, gewinnt der gewünschte Ort. */
  function find(streetName, hn, city = '') {
    if (!isReady() || !streetName || !hn) return null;
    const si = streetIndex(streetName);
    if (si < 0) return null;
    const want = normHn(hn);
    const wantCity = foldV(city, 'B');
    let first = null;
    for (let k = houseStart[si]; k < houseStart[si + 1]; k++) {
      if (normHn(pts.hn[k]) !== want) continue;
      const p = point(k);
      if (!wantCity || foldV(p.city, 'B') === wantCity) return p;
      if (!first) first = p;
    }
    return first;
  }

  /* Bekannte Straße: Orte und PLZ – um ohne Hausnummer schon den Ort einzutragen. */
  function streetInfo(streetName) {
    if (!isReady()) return null;
    const si = streetIndex(streetName);
    if (si < 0) return null;
    const s = streets[si];
    return {
      street: s.name,
      cities: [...s.cities.entries()].map(([city, set]) => ({ city, zips: [...set].map((p) => plzList[p][0]).sort() })),
    };
  }

  /* ---------- Standort → nächste Hausnummern ---------- */

  const M_PER_DEG_LAT = 111320;

  function distance(lat1, lon1, lat2, lon2) {
    const dy = (lat2 - lat1) * M_PER_DEG_LAT;
    const dx = (lon2 - lon1) * M_PER_DEG_LAT * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
    return Math.sqrt(dx * dx + dy * dy);
  }

  /* Die nächsten Hausnummern im Umkreis (Meter), sortiert nach Entfernung. */
  function nearest(lat, lon, max = 6, radius = 150) {
    if (!isReady()) return [];
    const la = Math.round(lat * 1e5);
    const lo = Math.round(lon * 1e5);
    const dLa = Math.ceil((radius / M_PER_DEG_LAT) * 1e5);
    const dLo = Math.ceil((radius / (M_PER_DEG_LAT * Math.cos(lat * Math.PI / 180))) * 1e5);
    const hits = [];
    for (let k = 0; k < pts.lat.length; k++) {
      if (Math.abs(pts.lat[k] - la) > dLa || Math.abs(pts.lon[k] - lo) > dLo) continue;
      const d = distance(lat, lon, pts.lat[k] / 1e5, pts.lon[k] / 1e5);
      if (d <= radius) hits.push({ k, d });
    }
    hits.sort((x, y) => x.d - y.d);
    return hits.slice(0, max).map(({ k, d }) => ({ ...point(k), dist: Math.round(d) }));
  }

  /* ---------- PLZ → Ort ---------- */

  function citiesForZip(zip) {
    if (!/^\d{5}$/.test(zip)) return [];
    if (plzOrte[zip]) return plzOrte[zip].split('|');
    const hit = plzList.find((p) => p[0] === zip);
    return hit ? [hit[1]] : [];
  }

  return { load, isReady, info: () => info, splitStreet, suggest, find, streetInfo, nearest, citiesForZip, distance };
})();
