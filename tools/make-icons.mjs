// Erzeugt die App-Icons (PNG + SVG) ohne externe Abhängigkeiten.
// Aufruf:  node tools/make-icons.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(outDir, { recursive: true });

const BG = [0x1d, 0x5f, 0xd1];
const FG = [0xff, 0xff, 0xff];

// Stecknadel (Einheitskoordinaten 0..1): Kreis + Spitze, mit Loch.
// Liegt komplett in der „Safe Zone“ (80 % Kreis) für maskable Icons.
const C = { x: 0.5, y: 0.40 }, R = 0.19, TIP = { x: 0.5, y: 0.78 }, HOLE = 0.075;
const half = Math.asin(R / (TIP.y - C.y));

function inPin(x, y) {
  const dc = Math.hypot(x - C.x, y - C.y);
  if (dc <= HOLE) return false;
  if (dc <= R) return true;
  const vx = x - TIP.x, vy = y - TIP.y;
  const len = Math.hypot(vx, vy);
  if (len === 0) return true;
  const ang = Math.acos(-vy / len); // Winkel zur Achse Spitze→Mitte
  // Kegel nur bis zu den Berührungspunkten mit dem Kreis
  return ang <= half && -vy <= (TIP.y - C.y) - R * Math.sin(half);
}

function render(size) {
  const ss = 4; // Supersampling für glatte Kanten
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4);
    row[0] = 0; // Filter: none
    for (let px = 0; px < size; px++) {
      let hits = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        if (inPin((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size)) hits++;
      }
      const t = hits / (ss * ss);
      const o = 1 + px * 4;
      for (let c = 0; c < 3; c++) row[o + c] = Math.round(BG[c] + (FG[c] - BG[c]) * t);
      row[o + 3] = 255;
    }
    rows.push(row);
  }
  return png(size, size, Buffer.concat(rows));
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8 bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  writeFileSync(join(outDir, name), render(size));
  console.log('geschrieben:', name);
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect width="100" height="100" rx="22" fill="#1d5fd1"/>
  <path d="M50 78 L33.55 49.5 A19 19 0 1 1 66.45 49.5 Z" fill="#fff"/>
  <circle cx="50" cy="40" r="7.5" fill="#1d5fd1"/>
</svg>
`;
writeFileSync(join(outDir, 'favicon.svg'), svg);
console.log('geschrieben: favicon.svg');
