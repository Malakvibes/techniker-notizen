// Erzeugt das Offline-Adressverzeichnis für die App (einmalig bzw. zum Aktualisieren).
// Die App selbst stellt NIE eine Anfrage nach außen – nur dieses Skript lädt beim Bauen Daten.
//
// Aufruf:  node tools/build-address-data.mjs
//
// Quellen:
//   • Hausadressen: OpenStreetMap über die Overpass-API  – © OpenStreetMap-Mitwirkende, ODbL
//   • PLZ → Ort (ganz Deutschland): GeoNames             – CC BY 4.0
//
// Ergebnis:
//   data/adressen-muenchen.json   Straßen, Hausnummern, PLZ, Koordinaten
//   data/plz-orte.json            PLZ → Ortsname
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// ---------- Einstellungen ----------
const AREA_NAME = 'München und Umgebung';
// Gebiet als Rechteck (Süd, West, Nord, Ost): Stadt München plus direkte Nachbarorte.
const BBOX = { s: 48.055, w: 11.355, n: 48.255, e: 11.735 };
const TILES = 4; // 4×4 Kacheln → kleine Anfragen
const OUT_ADDR = 'adressen-muenchen.json';
// Öffentliche Overpass-Server; bei Fehlern („open64“, 502/504) kurz warten und den nächsten probieren.
const SERVERS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const UA = 'techniker-notizen-build/1.0';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'data');
const cacheDir = join(root, 'tools', '.cache'); // Zwischenspeicher, damit Abbrüche nicht alles neu laden
mkdirSync(dataDir, { recursive: true });
mkdirSync(cacheDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Overpass ----------
async function overpass(query, label) {
  let wait = 3000;
  for (let attempt = 1; attempt <= 40; attempt++) {
    const server = SERVERS[(attempt - 1) % SERVERS.length];
    try {
      const res = await fetch(server, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(240000),
      });
      const text = await res.text();
      const looksLikeError = !res.ok || text.startsWith('<?xml') || text.startsWith('#') || /runtime error|rate_limited/i.test(text.slice(0, 500));
      if (!looksLikeError) return text;
      console.log(`  ${label}: ${new URL(server).host} → HTTP ${res.status}, neuer Versuch in ${wait / 1000} s`);
    } catch (err) {
      console.log(`  ${label}: ${new URL(server).host} → ${err.message}, neuer Versuch in ${wait / 1000} s`);
    }
    await sleep(wait);
    wait = Math.min(Math.round(wait * 1.5), 60000);
  }
  throw new Error(`${label}: kein Overpass-Server erreichbar`);
}

async function loadTile(i, j) {
  const file = join(cacheDir, `tile-${i}-${j}.tsv`);
  if (existsSync(file)) return readFileSync(file, 'utf8');
  const dLat = (BBOX.n - BBOX.s) / TILES;
  const dLon = (BBOX.e - BBOX.w) / TILES;
  const s = BBOX.s + i * dLat;
  const w = BBOX.w + j * dLon;
  const bbox = `${s.toFixed(5)},${w.toFixed(5)},${(s + dLat).toFixed(5)},${(w + dLon).toFixed(5)}`;
  const query = `[out:csv(::type,::id,::lat,::lon,"addr:street","addr:place","addr:housenumber","addr:postcode","addr:city";false;"\t")][timeout:90];
nwr["addr:housenumber"](${bbox});
out center;`;
  const text = await overpass(query, `Kachel ${i * TILES + j + 1}/${TILES * TILES}`);
  writeFileSync(file, text);
  return text;
}

// ---------- GeoNames (PLZ → Ort) ----------
function unzipEntry(buf, wanted) {
  // Minimaler ZIP-Leser: Zentralverzeichnis suchen, gewünschte Datei entpacken.
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('ZIP: Ende nicht gefunden');
  let p = buf.readUInt32LE(eocd + 16);
  const count = buf.readUInt16LE(eocd + 10);
  for (let k = 0; k < count; k++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === wanted) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      return method === 8 ? inflateRawSync(raw) : raw;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`ZIP: ${wanted} nicht gefunden`);
}

async function buildPlzOrte() {
  const file = join(cacheDir, 'geonames-DE.zip');
  if (!existsSync(file)) {
    console.log('Lade PLZ-Liste (GeoNames) …');
    const res = await fetch('https://download.geonames.org/export/zip/DE.zip', { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`GeoNames: HTTP ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  const txt = unzipEntry(readFileSync(file), 'DE.txt').toString('utf8');
  const map = new Map();
  for (const line of txt.split('\n')) {
    const c = line.split('\t');
    if (c.length < 3 || !/^\d{5}$/.test(c[1])) continue;
    if (!map.has(c[1])) map.set(c[1], []);
    if (!map.get(c[1]).includes(c[2])) map.get(c[1]).push(c[2]);
  }
  const obj = {};
  for (const plz of [...map.keys()].sort()) obj[plz] = map.get(plz).join('|');
  const out = {
    attribution: 'GeoNames (geonames.org), CC BY 4.0',
    generated: new Date().toISOString().slice(0, 10),
    plz: obj,
  };
  writeFileSync(join(dataDir, 'plz-orte.json'), JSON.stringify(out));
  console.log(`PLZ-Liste: ${map.size} Postleitzahlen → data/plz-orte.json`);
  return obj;
}

// ---------- Aufbereitung ----------
const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
const normHn = (hn) => hn.trim().replace(/\s+/g, '').toLowerCase();

async function buildAddresses(plzOrte) {
  const rows = [];
  for (let i = 0; i < TILES; i++) {
    for (let j = 0; j < TILES; j++) {
      const text = await loadTile(i, j);
      for (const line of text.split('\n')) {
        const c = line.split('\t');
        if (c.length < 9) continue;
        const [type, id, lat, lon, street, place, hn, postcode, city] = c;
        const name = (street || place || '').trim();
        if (!name || !hn || !lat || !lon) continue;
        rows.push({ key: `${type}${id}`, name, lat: Number(lat), lon: Number(lon), hn: hn.trim(), postcode: postcode.trim(), city: city.trim() });
      }
      console.log(`Kachel ${i * TILES + j + 1}/${TILES * TILES} fertig (${rows.length} Adressen bisher)`);
    }
  }

  // Doppelte (Kachelränder, gleiche Adresse als Knoten + Gebäude) entfernen
  const seenObj = new Set();
  const seenAddr = new Set();
  const points = [];
  for (const r of rows) {
    if (seenObj.has(r.key)) continue;
    seenObj.add(r.key);
    // Mehrfachnummern „12;14“ aufteilen
    for (const hn of r.hn.split(/[;,]/).map((h) => h.trim()).filter(Boolean)) {
      // Lage (Raster ~1 km) gehört zum Schlüssel: gleichnamige Straßen in verschiedenen Orten bleiben getrennt
      const k = `${r.name}|${normHn(hn)}|${Math.round(r.lat * 100)}|${Math.round(r.lon * 100)}`;
      if (seenAddr.has(k)) continue;
      seenAddr.add(k);
      points.push({ ...r, hn });
    }
  }

  // Ungültige PLZ (Tippfehler in OSM, z. B. „01069“ mitten in München) wie fehlende behandeln
  const validPlz = (pc) => /^8[0-5][0-9]{3}$/.test(pc) && !!plzOrte[pc];
  let invalid = 0;
  for (const p of points) if (p.postcode && !validPlz(p.postcode)) { p.postcode = ''; invalid++; }
  console.log(`Ungültige PLZ verworfen: ${invalid}`);

  // Fehlende PLZ: von der nächstgelegenen Adresse derselben Straße übernehmen
  const byStreet = new Map();
  for (const p of points) {
    if (!byStreet.has(p.name)) byStreet.set(p.name, []);
    byStreet.get(p.name).push(p);
  }
  let filled = 0;
  let dropped = 0;
  for (const list of byStreet.values()) {
    const withPc = list.filter((p) => /^\d{5}$/.test(p.postcode));
    for (const p of list) {
      if (/^\d{5}$/.test(p.postcode)) continue;
      let best = null;
      let bestD = Infinity;
      for (const q of withPc) {
        const d = (q.lat - p.lat) ** 2 + ((q.lon - p.lon) * 0.67) ** 2;
        if (d < bestD) { bestD = d; best = q; }
      }
      if (best && bestD < 0.006 ** 2) { p.postcode = best.postcode; filled++; } else { p.postcode = ''; }
    }
  }
  const finalPoints = points.filter((p) => { if (p.postcode) return true; dropped++; return false; });

  // Kompaktes Format: PLZ-Liste + pro Straße Spalten (Koordinaten als Ganzzahl-Deltas, 1e-5° ≈ 1 m)
  const plzList = [...new Set(finalPoints.map((p) => p.postcode))].sort();
  const plzIdx = new Map(plzList.map((p, i) => [p, i]));
  // Ort einer PLZ: häufigste Angabe in den Daten, sonst GeoNames
  const cityVotes = new Map();
  for (const p of finalPoints) {
    if (!p.city) continue;
    const m = cityVotes.get(p.postcode) || new Map();
    m.set(p.city, (m.get(p.city) || 0) + 1);
    cityVotes.set(p.postcode, m);
  }
  const cityOf = (plz) => {
    const m = cityVotes.get(plz);
    const fromData = m ? [...m].sort((a, b) => b[1] - a[1])[0][0] : '';
    return fromData || (plzOrte[plz] || '').split('|')[0] || '';
  };
  const streets = new Map();
  for (const p of finalPoints) {
    if (!streets.has(p.name)) streets.set(p.name, []);
    streets.get(p.name).push(p);
  }
  const streetRows = [];
  for (const name of [...streets.keys()].sort(collator.compare)) {
    const list = streets.get(name).sort((a, b) => collator.compare(a.hn, b.hn));
    const hns = [];
    const pcs = [];
    const lats = [];
    const lons = [];
    let pLat = 0;
    let pLon = 0;
    for (const p of list) {
      const lat = Math.round(p.lat * 1e5);
      const lon = Math.round(p.lon * 1e5);
      hns.push(p.hn);
      pcs.push(plzIdx.get(p.postcode));
      lats.push(lat - pLat);
      lons.push(lon - pLon);
      pLat = lat;
      pLon = lon;
    }
    streetRows.push([name, hns.join('|'), pcs, lats, lons]);
  }
  const out = {
    attribution: '© OpenStreetMap-Mitwirkende, ODbL (openstreetmap.org/copyright)',
    area: AREA_NAME,
    generated: new Date().toISOString().slice(0, 10),
    format: 1,
    plz: plzList.map((p) => [p, cityOf(p)]),
    streets: streetRows,
  };
  const json = JSON.stringify(out);
  writeFileSync(join(dataDir, OUT_ADDR), json);
  console.log(`\nAdressen: ${finalPoints.length} (PLZ ergänzt: ${filled}, ohne PLZ verworfen: ${dropped})`);
  console.log(`Straßen: ${streetRows.length}, PLZ: ${plzList.length}`);
  console.log(`→ data/${OUT_ADDR} (${(json.length / 1024 / 1024).toFixed(2)} MB)`);
}

const plzOrte = await buildPlzOrte();
await buildAddresses(plzOrte);
