/* Techniker-Notizen – App-Logik (Vanilla JS, kein Build). */
'use strict';

const APP_VERSION = '1.5.0';
const BACKUP_WARN_DAYS = 14;
const MAX_RESULTS = 200;

/* ---------- Zustand (Arbeitskopie der Datenbank im Speicher) ---------- */

const state = {
  addresses: new Map(),     // id → Address
  notes: new Map(),         // id → Note
  notesByAddress: new Map(),// addressId → Note[]
  mediaByNote: new Map(),   // noteId → [{ id, kind }] in Aufnahme-Reihenfolge (Dateien bleiben in der DB)
  pendingMedia: new Map(),  // addressId → noch nicht gespeicherte Medien der neuen Notiz
  expandedNotes: new Set(), // Notizen, deren Medien-Streifen komplett aufgeklappt ist
  query: sessionStorage.getItem('tn-query') || '',
  lastExport: null,         // ISO-String
  listScroll: 0,
  noteEdit: null,           // { id, removed: Set<mediaId>, added: [] } während eine Notiz bearbeitet wird
};

let searchCache = null; // wird bei jeder Änderung verworfen

function reindex() {
  const byAddr = new Map();
  for (const n of state.notes.values()) {
    if (!byAddr.has(n.addressId)) byAddr.set(n.addressId, []);
    byAddr.get(n.addressId).push(n);
  }
  state.notesByAddress = byAddr;
  searchCache = null;
}

async function loadAll() {
  const [addresses, notes, mediaIndex, lastExport] = await Promise.all([
    DB.getAll('addresses'),
    DB.getAll('notes'),
    DB.mediaIndex(),
    DB.getMeta('lastExport'),
  ]);
  state.addresses = new Map(addresses.map((a) => [a.id, a]));
  state.notes = new Map(notes.map((n) => [n.id, n]));
  state.mediaByNote = new Map();
  for (const [noteId, kind, id] of mediaIndex) {
    if (!state.mediaByNote.has(noteId)) state.mediaByNote.set(noteId, []);
    state.mediaByNote.get(noteId).push({ id, kind });
  }
  for (const list of state.mediaByNote.values()) list.sort(byMediaId);
  state.lastExport = lastExport || null;
  reindex();
}

/* Medien-IDs sind zeitlich sortierbar (siehe newMediaId). */
const byMediaId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function mediaOf(noteId) {
  return state.mediaByNote.get(noteId) || [];
}

function mediaIdsOf(noteId) {
  return mediaOf(noteId).map((m) => m.id);
}

/* Alle Medien einer Adresse (optional nur eine Art), neueste zuerst, mit noteId. */
function mediaOfAddress(addressId, kind) {
  const out = [];
  for (const n of notesOf(addressId)) {
    for (const m of mediaOf(n.id)) if (!kind || m.kind === kind) out.push({ ...m, noteId: n.id });
  }
  return out.sort(byMediaId).reverse();
}

function mediaCountOfAddress(addressId, kind) {
  return mediaOfAddress(addressId, kind).length;
}

function totalMediaCount(kind) {
  let sum = 0;
  for (const list of state.mediaByNote.values()) sum += list.filter((m) => !kind || m.kind === kind).length;
  return sum;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/* „3 Fotos und 1 Video“ */
function mediaLabel(photos, videos) {
  const parts = [];
  if (photos) parts.push(plural(photos, 'Foto', 'Fotos'));
  if (videos) parts.push(plural(videos, 'Video', 'Videos'));
  return parts.join(' und ');
}

/* ---------- Hilfsfunktionen ---------- */

const $ = (sel, root = document) => root.querySelector(sel);
const app = document.getElementById('app');

function uuid() {
  if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Fallback für unsichere Kontexte (z. B. http://192.168.x.x beim Testen)
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const nowIso = () => new Date().toISOString();
const ts = (iso) => Date.parse(iso) || 0;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

const fmtDate = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtTime = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });

function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function daysBetween(a, b) { return Math.round((startOfDay(b) - startOfDay(a)) / 86400000); }

function formatDate(iso) { return iso ? fmtDate.format(new Date(iso)) : ''; }

function formatDateTime(iso) {
  const d = new Date(iso);
  const diff = daysBetween(d, new Date());
  const time = fmtTime.format(d);
  if (diff === 0) return `Heute, ${time}`;
  if (diff === 1) return `Gestern, ${time}`;
  return `${fmtDate.format(d)}, ${time}`;
}

function relativeDays(iso) {
  const diff = daysBetween(new Date(iso), new Date());
  if (diff <= 0) return 'heute';
  if (diff === 1) return 'gestern';
  return `vor ${diff} Tagen`;
}

function localDateStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addressTitle(a) {
  return a.name || a.street || [a.zip, a.city].filter(Boolean).join(' ') || 'Ohne Namen';
}

function addressLine(a) {
  return [a.street, [a.zip, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

function mapsUrl(a) {
  const q = addressLine(a) || a.name;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

function notesOf(addressId) {
  return state.notesByAddress.get(addressId) || [];
}

/* Letzte Aktivität = jüngste Änderung an Adresse oder einer ihrer Notizen. */
function lastActivity(a) {
  let t = ts(a.updatedAt);
  for (const n of notesOf(a.id)) t = Math.max(t, ts(n.updatedAt));
  return t;
}

function lastNoteDate(addressId) {
  let t = 0;
  for (const n of notesOf(addressId)) t = Math.max(t, ts(n.createdAt));
  return t ? new Date(t).toISOString() : null;
}

/* Telefonnummern im Kontaktfeld anklickbar machen. */
function linkifyPhones(text) {
  const re = /\+?\d[\d \/\-()]{4,}\d/g;
  let out = '';
  let last = 0;
  for (const m of String(text).matchAll(re)) {
    const num = m[0].replace(/[^\d+]/g, '');
    if (num.replace('+', '').length < 6) continue;
    out += esc(text.slice(last, m.index)) + `<a href="tel:${esc(num)}">${esc(m[0])}</a>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}

/* ---------- Suche: Normalisierung (Groß/klein, Umlaute, ß, Akzente) ----------
 * Zwei Varianten, damit sowohl „muller“ als auch „mueller“ den „Müller“ finden:
 *   A: ä→a, ö→o, ü→u, ß→ss
 *   B: ä→ae, ö→oe, ü→ue, ß→ss
 * Ein Suchwort passt, wenn es in Variante A ODER in Variante B vorkommt. */

const UMLAUTS = {
  A: { 'ä': 'a', 'ö': 'o', 'ü': 'u', 'ß': 'ss' },
  B: { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss' },
};
const COMBINING = /\p{M}/gu; // kombinierende Zeichen (Akzente) nach NFD-Zerlegung

function fold(str, v) {
  return String(str ?? '').normalize('NFC').toLowerCase()
    .replace(/[äöüß]/g, (c) => UMLAUTS[v][c])
    .normalize('NFD').replace(COMBINING, '');
}

/* Wie fold, merkt sich aber für jedes Zeichen die Position im Originaltext
 * (für die Hervorhebung). Erwartet NFC-Text. */
function foldMapped(s, v) {
  let out = '';
  const map = [];
  for (let i = 0; i < s.length; i++) {
    const lower = s[i].toLowerCase();
    let rep = UMLAUTS[v][lower];
    if (rep === undefined) rep = lower.charCodeAt(0) < 128 ? lower : lower.normalize('NFD').replace(COMBINING, '');
    for (let k = 0; k < rep.length; k++) { out += rep[k]; map.push(i); }
  }
  return { out, map };
}

function parseQuery(q) {
  return String(q).split(/\s+/).filter(Boolean)
    .map((t) => ({ A: fold(t, 'A'), B: fold(t, 'B') }))
    .filter((t) => t.A);
}

function tokenIn(token, folded) {
  return folded.A.includes(token.A) || folded.B.includes(token.B);
}

/* Bereiche [start, end) im Originaltext, in denen ein Suchwort vorkommt. */
function matchRanges(text, tokens) {
  const ranges = [];
  for (const v of ['A', 'B']) {
    const { out, map } = foldMapped(text, v);
    for (const t of tokens) {
      const needle = t[v];
      if (!needle) continue;
      let i = out.indexOf(needle);
      while (i !== -1) {
        ranges.push([map[i], map[i + needle.length - 1] + 1]);
        i = out.indexOf(needle, i + needle.length);
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

/* Text escapen und Treffer mit <mark> hervorheben. */
function highlight(text, tokens) {
  const s = String(text ?? '').normalize('NFC');
  if (!tokens || !tokens.length) return esc(s);
  let out = '';
  let pos = 0;
  for (const [a, b] of matchRanges(s, tokens)) {
    out += esc(s.slice(pos, a)) + '<mark>' + esc(s.slice(a, b)) + '</mark>';
    pos = b;
  }
  return out + esc(s.slice(pos));
}

/* Ausschnitt rund um den ersten Treffer einer Notiz. */
function snippet(text, tokens) {
  const s = String(text).normalize('NFC');
  const ranges = matchRanges(s, tokens);
  const first = ranges.length ? ranges[0][0] : 0;
  let start = Math.max(0, first - 40);
  if (start > 0) {
    const space = s.lastIndexOf(' ', first);
    if (space > start - 15 && space < first) start = space + 1;
  }
  const end = Math.min(s.length, start + 150);
  const part = s.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '… ' : '') + highlight(part, tokens) + (end < s.length ? ' …' : '');
}

function buildSearchCache() {
  const addr = new Map();
  for (const a of state.addresses.values()) {
    const text = [a.name, a.street, a.zip, a.city, a.contact, (a.tags || []).join(' ')].join('\n');
    addr.set(a.id, { A: fold(text, 'A'), B: fold(text, 'B') });
  }
  const notes = new Map();
  for (const n of state.notes.values()) {
    notes.set(n.id, { A: fold(n.text, 'A'), B: fold(n.text, 'B') });
  }
  searchCache = { addr, notes };
}

/* Liefert sortierte Liste { address, matchingNotes } für die Suchanfrage. */
function search(query) {
  const tokens = parseQuery(query);
  const all = [...state.addresses.values()];
  let results;
  if (!tokens.length) {
    results = all.map((address) => ({ address, matchingNotes: [] }));
  } else {
    if (!searchCache) buildSearchCache();
    results = [];
    for (const a of all) {
      const af = searchCache.addr.get(a.id);
      const notes = notesOf(a.id);
      const noteFolds = notes.map((n) => searchCache.notes.get(n.id));
      // UND-Verknüpfung: jedes Wort muss in der Adresse oder einer Notiz vorkommen.
      const ok = tokens.every((t) => tokenIn(t, af) || noteFolds.some((nf) => tokenIn(t, nf)));
      if (!ok) continue;
      const matchingNotes = notes
        .filter((n, i) => tokens.some((t) => tokenIn(t, noteFolds[i])))
        .sort((x, y) => ts(y.createdAt) - ts(x.createdAt));
      results.push({ address: a, matchingNotes });
    }
  }
  const activity = new Map(results.map((r) => [r.address.id, lastActivity(r.address)]));
  results.sort((x, y) => activity.get(y.address.id) - activity.get(x.address.id));
  return { results, tokens };
}

/* ---------- Icons (inline SVG, keine externen Dateien) ---------- */

const svg = (path) => `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICON = {
  back: svg('<path d="M15 18l-6-6 6-6"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/>'),
  trash: svg('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/>'),
  pin: svg('<path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4H6l4-4-1-6z"/>'),
  map: svg('<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>'),
  locate: svg('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  forward: svg('<path d="M9 18l6-6-6-6"/>'),
  chevron: svg('<path d="M6 9l6 6 6-6"/>'),
  play: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>',
  close: svg('<path d="M18 6L6 18M6 6l12 12"/>'),
  undo: svg('<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/>'),
  camera: svg('<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>'),
  image: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>'),
  video: svg('<rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3z"/>'),
  flash: svg('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
  switchCam: svg('<path d="M20 7h-3l-2-3H9L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z"/><path d="M9 13.5a3 3 0 0 1 5.2-2"/><path d="M15 12.5a3 3 0 0 1-5.2 2"/><path d="M14.5 9.5v2h-2M9.5 16.5v-2h2"/>'),
};

/* ---------- Dialog & Toast ---------- */

const dialogEl = document.getElementById('dialog');

/* buttons: [{ label, value, kind: 'primary'|'danger'|'secondary' }] → Promise<value|null> */
function ask({ title, message, buttons }) {
  if (!dialogEl || typeof dialogEl.showModal !== 'function') {
    const main = buttons.find((b) => b.kind !== 'secondary') || buttons[0];
    return Promise.resolve(window.confirm(`${title}\n\n${message}`) ? main.value : null);
  }
  return new Promise((resolve) => {
    dialogEl.innerHTML = `
      <form method="dialog" class="dialog-body">
        <h2>${esc(title)}</h2>
        <div class="dialog-message">${message.split('\n').map((p) => `<p>${esc(p)}</p>`).join('')}</div>
        <div class="dialog-buttons">
          ${buttons.map((b, i) => `<button class="btn ${b.kind || 'secondary'}" value="${i}">${esc(b.label)}</button>`).join('')}
        </div>
      </form>`;
    const onClose = () => {
      dialogEl.removeEventListener('close', onClose);
      const i = Number.parseInt(dialogEl.returnValue, 10);
      resolve(Number.isInteger(i) && buttons[i] ? buttons[i].value : null);
    };
    dialogEl.returnValue = '';
    dialogEl.addEventListener('close', onClose);
    dialogEl.showModal();
    const cancel = dialogEl.querySelector('.btn.secondary');
    if (cancel) cancel.focus();
  });
}

const toastEl = document.getElementById('toast');
let toastTimer;
function toast(message, action) {
  clearTimeout(toastTimer);
  toastEl.innerHTML = `<span>${esc(message)}</span>${action ? `<button class="toast-action">${esc(action.label)}</button>` : ''}`;
  toastEl.classList.add('show');
  if (action) $('.toast-action', toastEl).onclick = () => { toastEl.classList.remove('show'); action.onClick(); };
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), action ? 8000 : 3000);
}

/* ---------- Routing (Hash) ---------- */

function currentHash() {
  const h = location.hash;
  return !h || h === '#' ? '#/' : h;
}

function parseRoute() {
  let parts;
  try {
    parts = currentHash().slice(1).split('?')[0].split('/').filter(Boolean).map(decodeURIComponent);
  } catch (_) {
    return { name: 'notfound' };
  }
  if (parts.length === 0) return { name: 'list' };
  if (parts[0] === 'neu' && parts.length === 1) return { name: 'new' };
  if (parts[0] === 'einstellungen' && parts.length === 1) return { name: 'settings' };
  if (parts[0] === 'adresse' && parts[1]) {
    if (parts.length === 2) return { name: 'detail', id: parts[1] };
    if (parts.length === 3 && parts[2] === 'bearbeiten') return { name: 'edit', id: parts[1] };
  }
  return { name: 'notfound' };
}

/* Eigener Verlauf, damit „Zurück“-Knöpfe in der App den Browser-Verlauf nutzen,
 * statt ihn mit doppelten Einträgen zu füllen. */
const navStack = [currentHash()];
let pendingReplace = false;
let currentRoute = null;

function onHashChange() {
  const h = currentHash();
  if (pendingReplace) {
    navStack[navStack.length - 1] = h;
    pendingReplace = false;
  } else if (navStack.length > 1 && navStack[navStack.length - 2] === h) {
    navStack.pop();
  } else {
    navStack.push(h);
  }
  render();
}

function replaceRoute(hash) {
  if (currentHash() === hash) { render(); return; }
  pendingReplace = true;
  location.replace(hash);
}

function goBack(fallback) {
  if (navStack.length > 1 && navStack[navStack.length - 2] === fallback) history.back();
  else replaceRoute(fallback);
}

const addrHash = (id) => `#/adresse/${encodeURIComponent(id)}`;

function render() {
  if (currentRoute && currentRoute.name === 'list') state.listScroll = window.scrollY;
  const route = parseRoute();
  currentRoute = route;
  endNoteEdit();
  switch (route.name) {
    case 'list': renderList(); break;
    case 'new': renderForm(null); break;
    case 'detail': renderDetail(route.id); break;
    case 'edit': renderForm(route.id); break;
    case 'settings': renderSettings(); break;
    default: renderNotFound();
  }
  if (route.name === 'list') window.scrollTo(0, state.listScroll);
  else window.scrollTo(0, 0);
}

function topbar({ title, back, right = '' }) {
  return `
    <header class="topbar">
      ${back ? `<a class="icon-btn" href="${esc(back)}" data-back="${esc(back)}" aria-label="Zurück">${ICON.back}</a>` : ''}
      <h1 class="topbar-title">${esc(title)}</h1>
      ${right}
    </header>`;
}

/* ---------- Ansicht: Adressliste + Suche ---------- */

function backupBanner() {
  if (state.addresses.size === 0) return '';
  if (sessionStorage.getItem('tn-banner-later')) return '';
  const last = state.lastExport;
  if (last && daysBetween(new Date(last), new Date()) <= BACKUP_WARN_DAYS) return '';
  const text = last
    ? `Letzte Datensicherung ${relativeDays(last)} (${formatDate(last)}).`
    : 'Es wurde noch keine Datensicherung gemacht.';
  return `
    <div class="banner" role="alert">
      <p>${esc(text)} Die Daten liegen nur auf diesem Gerät.</p>
      <div class="banner-actions">
        <a class="btn primary small" href="#/einstellungen">Jetzt sichern</a>
        <button class="btn secondary small" data-action="banner-later">Später</button>
      </div>
    </div>`;
}

function renderList() {
  document.title = 'Techniker-Notizen';
  app.innerHTML = `
    <header class="topbar topbar-list">
      <div class="topbar-row">
        <h1 class="topbar-title">Techniker-Notizen</h1>
        <a class="icon-btn" href="#/einstellungen" aria-label="Einstellungen und Datensicherung">${ICON.gear}</a>
      </div>
      <form class="search" role="search">
        ${ICON.search}
        <input id="search" type="search" value="${esc(state.query)}" placeholder="Suchen: Name, Straße, Ort, Notiz …"
          aria-label="Adressen und Notizen durchsuchen" enterkeyhint="search"
          autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
      </form>
    </header>
    <main class="page">
      ${backupBanner()}
      <p id="result-info" class="result-info" aria-live="polite"></p>
      <ul id="results" class="cards"></ul>
    </main>
    <a class="fab" href="#/neu">${ICON.plus}<span>Adresse</span></a>`;

  const input = $('#search');
  const update = debounce(() => {
    state.query = input.value;
    sessionStorage.setItem('tn-query', state.query);
    renderResults();
  }, 150);
  input.addEventListener('input', update);
  input.form.addEventListener('submit', (e) => { e.preventDefault(); input.blur(); });
  renderResults();
}

function renderResults() {
  const list = $('#results');
  const info = $('#result-info');
  if (!list) return;
  const { results, tokens } = search(state.query);
  const searching = tokens.length > 0;

  if (state.addresses.size === 0) {
    info.textContent = '';
    list.innerHTML = `
      <li class="empty">
        <p><strong>Noch keine Adressen.</strong></p>
        <p>Tippe auf „+ Adresse“, um die erste anzulegen. Eine vorhandene Sicherung kannst du unter
        <a href="#/einstellungen">Einstellungen</a> importieren.</p>
      </li>`;
    return;
  }

  if (searching) {
    info.textContent = results.length === 1 ? '1 Treffer' : `${results.length} Treffer`;
  } else {
    info.textContent = state.addresses.size === 1 ? '1 Adresse' : `${state.addresses.size} Adressen`;
  }

  if (results.length === 0) {
    list.innerHTML = `<li class="empty"><p>Nichts gefunden für „${esc(state.query.trim())}“.</p></li>`;
    return;
  }

  const shown = results.slice(0, MAX_RESULTS);
  list.innerHTML = shown.map(({ address: a, matchingNotes }) => {
    const count = notesOf(a.id).length;
    const photoCount = mediaCountOfAddress(a.id, 'photo');
    const videoCount = mediaCountOfAddress(a.id, 'video');
    const lastNote = lastNoteDate(a.id);
    const place = [a.zip, a.city].filter(Boolean).join(' ');
    const hasName = Boolean(a.name);
    const snippets = matchingNotes.slice(0, 2).map((n) =>
      `<p class="snippet">${n.pinned ? '<span class="pin-dot" title="Angepinnt"></span>' : ''}${snippet(n.text, tokens)}</p>`).join('');
    const more = matchingNotes.length > 2
      ? `<p class="snippet-more">+ ${matchingNotes.length - 2} weitere Notizen mit Treffer</p>` : '';
    return `
      <li>
        <a class="card card-link" href="${addrHash(a.id)}">
          <div class="card-title">${highlight(addressTitle(a), tokens)}</div>
          ${hasName && a.street ? `<div class="card-line">${highlight(a.street, tokens)}</div>` : ''}
          ${place ? `<div class="card-line">${highlight(place, tokens)}</div>` : ''}
          ${searching && a.contact && tokens.some((t) => tokenIn(t, { A: fold(a.contact, 'A'), B: fold(a.contact, 'B') }))
            ? `<div class="card-line muted">${highlight(a.contact, tokens)}</div>` : ''}
          ${tagChips(a.tags, tokens)}
          <div class="card-meta">${count === 0 ? 'Keine Notizen' : plural(count, 'Notiz', 'Notizen')}${photoCount ? ` · ${plural(photoCount, 'Foto', 'Fotos')}` : ''}${videoCount ? ` · ${plural(videoCount, 'Video', 'Videos')}` : ''}${lastNote ? ` · letzte ${formatDate(lastNote)}` : ''}</div>
          ${snippets}${more}
        </a>
      </li>`;
  }).join('') + (results.length > MAX_RESULTS
    ? `<li class="empty"><p>${results.length - MAX_RESULTS} weitere – bitte Suche verfeinern.</p></li>` : '');
}

function tagChips(tags, tokens) {
  if (!tags || !tags.length) return '';
  return `<div class="tags">${tags.map((t) => `<span class="tag">${highlight(t, tokens)}</span>`).join('')}</div>`;
}

/* ---------- Ansicht: Adresse (Detail + Notizen) ---------- */

function renderDetail(id) {
  const a = state.addresses.get(id);
  if (!a) { renderNotFound('Diese Adresse gibt es nicht (mehr).'); return; }
  document.title = `${addressTitle(a)} – Techniker-Notizen`;
  const place = [a.zip, a.city].filter(Boolean).join(' ');
  const draftKey = `tn-draft-${id}`;
  const canMap = Boolean(addressLine(a) || a.name);

  app.innerHTML = `
    ${topbar({
      title: addressTitle(a),
      back: '#/',
      right: `<a class="icon-btn" href="${addrHash(id)}/bearbeiten" aria-label="Adresse bearbeiten">${ICON.edit}</a>`,
    })}
    <main class="page">
      <section class="card address-card">
        ${a.name ? `<div class="addr-name">${esc(a.name)}</div>` : ''}
        ${a.street ? `<div>${esc(a.street)}</div>` : ''}
        ${place ? `<div>${esc(place)}</div>` : ''}
        ${a.contact ? `<div class="addr-contact">${linkifyPhones(a.contact)}</div>` : ''}
        ${tagChips(a.tags)}
        <div class="actions">
          ${canMap ? `<a class="btn primary" href="${esc(mapsUrl(a))}" target="_blank" rel="noopener noreferrer">${ICON.map}<span>In Karten öffnen</span></a>` : ''}
          <a class="btn secondary" href="${addrHash(id)}/bearbeiten">${ICON.edit}<span>Bearbeiten</span></a>
        </div>
      </section>

      <form id="note-form" class="card new-note">
        <label for="note-text" class="label">Neue Notiz</label>
        <textarea id="note-text" rows="3" placeholder="z. B. Zählerschrank im Keller links, Schlüssel bei Nachbar Nr. 5 …"></textarea>
        <div id="pending-photos"></div>
        ${photoPickers()}
        <div class="row">
          <label class="check"><input type="checkbox" id="note-pin"> Anpinnen</label>
          <button class="btn primary" type="submit">Notiz speichern</button>
        </div>
      </form>

      <div id="sections"></div>

      <div class="danger-zone">
        <button class="btn danger-outline" data-action="delete-address" data-id="${esc(id)}">${ICON.trash}<span>Adresse löschen</span></button>
      </div>
    </main>`;

  const textarea = $('#note-text');
  textarea.value = sessionStorage.getItem(draftKey) || '';
  autoGrow(textarea);
  textarea.addEventListener('input', () => {
    autoGrow(textarea);
    if (textarea.value) sessionStorage.setItem(draftKey, textarea.value);
    else sessionStorage.removeItem(draftKey);
  });
  $('#note-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = textarea.value.trim();
    const pending = pendingFor(id);
    if (pending.some((p) => p.busy)) { toast('Bilder werden noch verarbeitet …'); return; }
    if (!text && !pending.length) { textarea.focus(); return; }
    try {
      await createNote(id, text, $('#note-pin').checked, pending);
      state.pendingMedia.delete(id);
      sessionStorage.removeItem(draftKey);
      textarea.value = '';
      $('#note-pin').checked = false;
      autoGrow(textarea);
      renderPendingMedia(id);
      renderSections(id);
      toast('Notiz gespeichert');
    } catch (err) {
      showError(err);
    }
  });

  renderPendingMedia(id);
  renderSections(id);
}

/* ---------- Fotos in Formularen ---------- */

function photoPickers() {
  return `
    <div class="photo-pick">
      <label class="btn secondary small">${ICON.camera}<span>Foto aufnehmen</span>
        <input type="file" accept="image/*" capture="environment" class="sr-only" data-photo-input></label>
      <button type="button" class="btn secondary small" data-action="record-video">${ICON.video}<span>Video aufnehmen</span></button>
      <label class="btn secondary small pick-wide">${ICON.image}<span>Aus Galerie (Fotos und Videos)</span>
        <input type="file" accept="image/*,video/*" multiple class="sr-only" data-photo-input></label>
    </div>`;
}

function pendingFor(addressId) {
  if (!state.pendingMedia.has(addressId)) state.pendingMedia.set(addressId, []);
  return state.pendingMedia.get(addressId);
}

const kindName = (kind) => (kind === 'video' ? 'Video' : 'Foto');

/* Play-Symbol + Dauer über einem Video-Vorschaubild. */
function videoBadge(id, duration) {
  return `<span class="video-badge">${ICON.play}<span class="dur"${id ? ` data-dur="${esc(id)}"` : ''}>${duration ? formatDuration(duration) : ''}</span></span>`;
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* Kachel für eine noch nicht gespeicherte Datei. */
function pendingTile(p) {
  if (p.busy) return '<div class="photo busy" aria-label="Datei wird verarbeitet"><span class="spinner"></span></div>';
  return `
    <div class="photo${p.kind === 'video' ? ' video' : ''}">
      <img src="${esc(p.url)}" alt="Neues ${kindName(p.kind)}">
      ${p.kind === 'video' ? videoBadge(null, p.duration) : ''}
      <button type="button" class="photo-remove" data-action="remove-pending" data-tmp="${esc(p.tmpId)}" aria-label="${kindName(p.kind)} entfernen">${ICON.close}</button>
    </div>`;
}

/* Kachel für eine gespeicherte Datei, die per Tipp im Vollbild öffnet. */
function mediaTile(m, index, scope) {
  return `
    <button type="button" class="photo${m.kind === 'video' ? ' video' : ''}" data-action="view-media" data-scope="${scope}" data-index="${index}"
      aria-label="${kindName(m.kind)} ${index + 1} öffnen">
      <img data-thumb="${esc(m.id)}" alt="">
      ${m.kind === 'video' ? videoBadge(m.id) : ''}
    </button>`;
}

function renderPendingMedia(addressId) {
  const box = $('#pending-photos');
  if (!box) return;
  const list = pendingFor(addressId);
  box.className = list.length ? 'photos' : '';
  box.innerHTML = list.map(pendingTile).join('');
}

/* Fotogitter im Bearbeiten-Modus: vorhandene (entfernbar) + neue. */
function renderEditMedia() {
  const edit = state.noteEdit;
  const box = edit && $(`.note[data-id="${CSS.escape(edit.id)}"] .edit-photos`);
  if (!box) return;
  const existing = mediaOf(edit.id).map((m) => {
    const removed = edit.removed.has(m.id);
    return `
      <div class="photo${removed ? ' removed' : ''}${m.kind === 'video' ? ' video' : ''}">
        <img data-thumb="${esc(m.id)}" alt="${kindName(m.kind)}">
        ${m.kind === 'video' ? videoBadge(m.id) : ''}
        <button type="button" class="photo-remove" data-action="toggle-remove-photo" data-photo="${esc(m.id)}"
          aria-label="${kindName(m.kind)} ${removed ? 'behalten' : 'entfernen'}">${removed ? ICON.undo : ICON.close}</button>
      </div>`;
  }).join('');
  const html = existing + edit.added.map(pendingTile).join('');
  box.className = html ? 'edit-photos photos' : 'edit-photos';
  box.innerHTML = html;
  hydrateThumbs(box);
}

function revokePending(list) {
  for (const p of list) if (p.url) URL.revokeObjectURL(p.url);
}

function endNoteEdit() {
  if (state.noteEdit) revokePending(state.noteEdit.added);
  state.noteEdit = null;
}

/* Wohin kommen neue Dateien? Formular „Neue Notiz“ oder die gerade bearbeitete Notiz. */
function mediaTarget(fromEl) {
  const form = fromEl.closest('form');
  const isEdit = form && form.classList.contains('note-edit');
  const route = currentRoute;
  if (!isEdit && (!route || route.name !== 'detail')) return null;
  const list = isEdit ? (state.noteEdit && state.noteEdit.added) : pendingFor(route.id);
  if (!list) return null;
  return { list, refresh: () => (isEdit ? renderEditMedia() : renderPendingMedia(route.id)) };
}

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|3gp|3g2|mkv|avi)$/i;
const isVideoFile = (file) => (file.type ? file.type.startsWith('video/') : VIDEO_EXT.test(file.name || ''));

/* Eine Datei verarbeiten (Foto verkleinern bzw. Video-Vorschau) und als „neu“ vormerken. */
async function addPendingMedia(target, work) {
  const item = { tmpId: uuid(), busy: true };
  target.list.push(item);
  target.refresh();
  try {
    Object.assign(item, await work(), { busy: false });
    item.url = URL.createObjectURL(item.thumb);
  } catch (err) {
    target.list.splice(target.list.indexOf(item), 1);
    showError(err);
  }
  target.refresh();
}

/* Ausgewählte Fotos/Videos verarbeiten und als „neu“ vormerken. */
async function addPhotoFiles(input) {
  const files = [...input.files];
  input.value = '';
  if (!files.length) return;
  const target = mediaTarget(input);
  if (!target) return;
  for (const file of files) {
    if (isVideoFile(file)) {
      if (file.size > VIDEO_WARN_BYTES) {
        const ok = await ask({
          title: 'Großes Video',
          message: `„${file.name}“ ist ${formatSize(file.size)} groß. Es belegt viel Speicher auf dem Gerät und macht die Sicherung entsprechend größer.\nTipp: Mit „Video aufnehmen“ in der App werden Videos deutlich kleiner.`,
          buttons: [
            { label: 'Nicht hinzufügen', value: false, kind: 'secondary' },
            { label: 'Trotzdem hinzufügen', value: true, kind: 'primary' },
          ],
        });
        if (!ok) continue;
      }
      await addPendingMedia(target, () => processVideo(file));
    } else {
      await addPendingMedia(target, async () => ({ kind: 'photo', ...(await processImage(file)) }));
    }
  }
}

/* Video mit der eigenen Kamera aufnehmen. */
async function recordVideo(btn) {
  const target = mediaTarget(btn);
  if (!target) return;
  const rec = await Camera.open();
  if (!rec) return;
  await addPendingMedia(target, () => processVideo(rec.blob, rec));
}

/* Kompakter Streifen unter einer Notiz: max. 4 Kacheln, sonst 3 + „+N“. */
const STRIP_MAX = 4;
function mediaStrip(note) {
  const list = mediaOf(note.id);
  if (!list.length) return '';
  const expanded = list.length <= STRIP_MAX || state.expandedNotes.has(note.id);
  const visible = expanded ? list : list.slice(0, STRIP_MAX - 1);
  const more = expanded ? '' : `
    <button type="button" class="photo more" data-action="expand-media" aria-label="Alle ${list.length} Dateien zeigen">
      +${list.length - visible.length}</button>`;
  return `<div class="photos strip">${visible.map((m, i) => mediaTile(m, i, 'note')).join('')}${more}</div>`;
}

/* ---------- Akkordeon: Abschnitte einer Adresse ---------- */

const SECTION_DEFAULTS = { pinned: true, notes: true, photos: false, videos: false };

function sectionStates() {
  try { return JSON.parse(localStorage.getItem('tn-sections') || '{}'); } catch (_) { return {}; }
}

function isSectionOpen(addressId, key) {
  const s = sectionStates()[addressId];
  return s && key in s ? s[key] : SECTION_DEFAULTS[key];
}

function saveSectionOpen(addressId, key, open) {
  const all = sectionStates();
  all[addressId] = { ...all[addressId], [key]: open };
  localStorage.setItem('tn-sections', JSON.stringify(all));
}

function forgetSectionStates(addressId) {
  const all = sectionStates();
  delete all[addressId];
  localStorage.setItem('tn-sections', JSON.stringify(all));
}

function renderSections(addressId) {
  const box = $('#sections');
  if (!box) return;
  const notes = notesOf(addressId).slice().sort((x, y) => ts(y.createdAt) - ts(x.createdAt));
  const pinned = notes.filter((n) => n.pinned);
  const others = notes.filter((n) => !n.pinned);
  const photos = mediaOfAddress(addressId, 'photo');
  const videos = mediaOfAddress(addressId, 'video');

  if (notes.length === 0) {
    box.innerHTML = '<p class="empty">Noch keine Notizen zu dieser Adresse.</p>';
    return;
  }
  const section = (key, title, count, body) => `
    <details class="section" data-section="${key}"${isSectionOpen(addressId, key) ? ' open' : ''}>
      <summary>
        <span class="section-name">${title}</span>
        <span class="section-count">${count}</span>
        <span class="section-chevron">${ICON.chevron}</span>
      </summary>
      <div class="section-body">${body}</div>
    </details>`;
  const grid = (list, scope) => `<div class="photos">${list.map((m, i) => mediaTile(m, i, scope)).join('')}</div>`;

  box.innerHTML = [
    pinned.length ? section('pinned', 'Angepinnt', pinned.length, pinned.map(noteHtml).join('')) : '',
    others.length ? section('notes', 'Notizen', others.length, others.map(noteHtml).join('')) : '',
    photos.length ? section('photos', 'Fotos', photos.length, grid(photos, 'photos')) : '',
    videos.length ? section('videos', 'Videos', videos.length, grid(videos, 'videos')) : '',
  ].join('');

  // Vorschaubilder nur für offene Abschnitte laden; beim Aufklappen nachladen.
  for (const d of box.querySelectorAll('details.section')) {
    if (d.open) hydrateThumbs(d);
    d.addEventListener('toggle', () => {
      saveSectionOpen(addressId, d.dataset.section, d.open);
      if (d.open) hydrateThumbs(d);
    });
  }
  renderEditMedia();
}

/* Vollbild für eine Liste von Medien öffnen – mit Datum/Notiz als Beschriftung. */
function openMediaViewer(items, start, withNoteLink) {
  Viewer.open(items, start, {
    caption: (item) => {
      const n = state.notes.get(item.noteId);
      if (!n) return '';
      const firstLine = (n.text || '').split('\n')[0];
      const text = firstLine.length > 60 ? `${firstLine.slice(0, 60)} …` : firstLine;
      return [formatDateTime(n.createdAt), text].filter(Boolean).join(' · ');
    },
    onGoToNote: withNoteLink ? (item) => showNote(item.noteId) : null,
  });
}

/* Zur Notiz springen: Abschnitt aufklappen, hinscrollen, kurz hervorheben. */
function showNote(noteId) {
  const el = $(`.note[data-id="${CSS.escape(noteId)}"]`);
  if (!el) return;
  const details = el.closest('details');
  if (details && !details.open) details.open = true;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash');
  void el.offsetWidth; // Animation neu starten
  el.classList.add('flash');
}

function noteHtml(n) {
  const edited = ts(n.updatedAt) - ts(n.createdAt) > 60000;
  const editing = state.noteEdit && state.noteEdit.id === n.id;
  return `
    <article class="note${n.pinned ? ' pinned' : ''}" data-id="${esc(n.id)}">
      <div class="note-head">
        <time datetime="${esc(n.createdAt)}">${esc(formatDateTime(n.createdAt))}</time>
        ${edited ? `<span class="muted small">· bearbeitet ${esc(formatDateTime(n.updatedAt))}</span>` : ''}
        <span class="spacer"></span>
        ${editing ? '' : `
        <button class="icon-btn small${n.pinned ? ' active' : ''}" data-action="pin-note" aria-pressed="${n.pinned}"
          aria-label="${n.pinned ? 'Nicht mehr anpinnen' : 'Anpinnen'}" title="${n.pinned ? 'Lösen' : 'Anpinnen'}">${ICON.pin}</button>
        <button class="icon-btn small" data-action="edit-note" aria-label="Notiz bearbeiten" title="Bearbeiten">${ICON.edit}</button>
        <button class="icon-btn small" data-action="delete-note" aria-label="Notiz löschen" title="Löschen">${ICON.trash}</button>`}
      </div>
      ${editing ? `
        <form class="note-edit" data-action="save-note">
          <textarea aria-label="Notiztext">${esc(n.text)}</textarea>
          <div class="edit-photos"></div>
          ${photoPickers()}
          <div class="row">
            <button type="button" class="btn secondary" data-action="cancel-edit">Abbrechen</button>
            <button type="submit" class="btn primary">Speichern</button>
          </div>
        </form>` : `${n.text ? `<div class="note-text">${esc(n.text)}</div>` : ''}${mediaStrip(n)}`}
    </article>`;
}

function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight + 2, window.innerHeight * 0.6)}px`;
}

/* ---------- Ansicht: Adresse anlegen / bearbeiten ---------- */

function renderForm(id) {
  const existing = id ? state.addresses.get(id) : null;
  if (id && !existing) { renderNotFound('Diese Adresse gibt es nicht (mehr).'); return; }
  const a = existing || { name: '', street: '', zip: '', city: '', contact: '', tags: [] };
  const backTo = existing ? addrHash(id) : '#/';
  document.title = `${existing ? 'Adresse bearbeiten' : 'Neue Adresse'} – Techniker-Notizen`;

  app.innerHTML = `
    ${topbar({ title: existing ? 'Adresse bearbeiten' : 'Neue Adresse', back: backTo })}
    <main class="page">
      <form id="address-form" class="card form" novalidate>
        <label class="field"><span>Name / Firma <em>(optional)</em></span>
          <input name="name" value="${esc(a.name)}" autocomplete="off" placeholder="z. B. Bäckerei Müller"></label>
        <div class="street-wrap">
          <label class="field"><span>Straße und Hausnummer</span>
            <input name="street" value="${esc(a.street)}" autocomplete="off" placeholder="z. B. Hauptstraße 12"
              role="combobox" aria-autocomplete="list" aria-controls="street-suggest" aria-expanded="false"></label>
          <div id="street-suggest" class="suggest" role="listbox" aria-label="Vorschläge" hidden></div>
          <p id="street-hint" class="field-hint" hidden></p>
        </div>
        <div class="field-row">
          <label class="field field-zip"><span>PLZ</span>
            <input name="zip" value="${esc(a.zip)}" inputmode="numeric" autocomplete="off" maxlength="10"></label>
          <label class="field"><span>Ort</span>
            <input name="city" value="${esc(a.city)}" autocomplete="off"></label>
        </div>
        <div class="geo">
          <button type="button" class="btn secondary small" id="geo-btn">${ICON.locate}<span>Standort übernehmen</span></button>
          <div id="geo-result" class="geo-result" hidden></div>
        </div>
        <label class="field"><span>Ansprechpartner / Telefon <em>(optional)</em></span>
          <input name="contact" value="${esc(a.contact)}" autocomplete="off" placeholder="z. B. Frau Weber, 0171 1234567"></label>
        <label class="field"><span>Stichwörter <em>(optional, mit Komma trennen)</em></span>
          <input name="tags" value="${esc((a.tags || []).join(', '))}" autocomplete="off" placeholder="z. B. Heizung, Wartungsvertrag"></label>
        <p id="form-error" class="form-error" role="alert" hidden></p>
        <div class="row">
          <button type="button" class="btn secondary" data-back="${esc(backTo)}">Abbrechen</button>
          <button type="submit" class="btn primary">Speichern</button>
        </div>
      </form>
    </main>`;

  const form = $('#address-form');
  const autofill = setupAddressAutofill(form, existing);
  if (!existing) form.elements.name.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = form.elements;
    const data = {
      name: f.name.value.trim(),
      street: f.street.value.trim(),
      zip: f.zip.value.trim(),
      city: f.city.value.trim(),
      contact: f.contact.value.trim(),
      tags: parseTags(f.tags.value),
    };
    const coords = autofill.coords(data);
    if (coords) Object.assign(data, coords);
    if (!data.name && !data.street && !data.city) {
      const err = $('#form-error');
      err.textContent = 'Bitte mindestens Name, Straße oder Ort angeben.';
      err.hidden = false;
      f.name.focus();
      return;
    }
    try {
      if (existing) {
        const rec = { ...existing, ...data, updatedAt: nowIso() };
        if (!coords) { delete rec.lat; delete rec.lon; }
        await saveAddress(rec);
        toast('Adresse gespeichert');
        goBack(addrHash(id));
      } else {
        const dup = findDuplicate(data);
        if (dup) {
          const choice = await ask({
            title: 'Adresse schon vorhanden?',
            message: `Es gibt bereits: ${addressTitle(dup)}${dup.name && dup.street ? `, ${dup.street}` : ''}${dup.city ? `, ${dup.city}` : ''}.`,
            buttons: [
              { label: 'Vorhandene öffnen', value: 'open', kind: 'primary' },
              { label: 'Trotzdem anlegen', value: 'create', kind: 'secondary' },
            ],
          });
          if (choice === 'open') { replaceRoute(addrHash(dup.id)); return; }
          if (choice !== 'create') return;
        }
        const now = nowIso();
        const address = { id: uuid(), ...data, createdAt: now, updatedAt: now };
        await saveAddress(address);
        toast('Adresse angelegt');
        replaceRoute(addrHash(address.id));
      }
    } catch (err) {
      showError(err);
    }
  });
}

/* ---------- Eingabehilfe: Straße → PLZ/Ort, Standort → Hausnummern (alles offline) ---------- */

const GEO_GOOD_ACCURACY = 30; // Meter: darüber Hinweis „ungenau“

function setupAddressAutofill(form, existing) {
  const f = form.elements;
  const box = $('#street-suggest');
  const hint = $('#street-hint');
  const geoBtn = $('#geo-btn');
  const geoBox = $('#geo-result');
  let items = [];
  let active = -1;
  let chosen = null;  // { street, city } – zuletzt gewählter Vorschlag
  let gps = null;     // { lat, lon } aus „Standort übernehmen“
  const startStreet = existing ? existing.street : '';
  const startZip = existing ? existing.zip : '';

  AddressData.load().catch(() => {}); // im Hintergrund; ohne Daten bleibt das Formular normal nutzbar

  // PLZ/Ort nur automatisch füllen, wenn leer oder schon automatisch gefüllt
  const canFill = (el) => !el.value.trim() || el.dataset.auto === '1';
  const fill = (el, value, force = false) => {
    if (!value || !(force || canFill(el))) return;
    el.value = value;
    el.dataset.auto = '1';
  };
  for (const el of [f.zip, f.city]) el.addEventListener('input', () => { delete el.dataset.auto; });

  function ownStreets() {
    const out = [];
    for (const a of state.addresses.values()) {
      if (existing && a.id === existing.id) continue;
      const { street } = AddressData.splitStreet(a.street);
      if (street) out.push({ street, zip: a.zip, city: a.city });
    }
    return out;
  }

  function showHint(text) {
    hint.textContent = text || '';
    hint.hidden = !text;
  }

  function closeList() {
    box.hidden = true;
    box.innerHTML = '';
    items = [];
    active = -1;
    f.street.setAttribute('aria-expanded', 'false');
  }

  function renderList() {
    if (!items.length) { closeList(); return; }
    box.innerHTML = items.map((it, i) => `
      <button type="button" class="suggest-item${i === active ? ' active' : ''}" role="option" data-i="${i}" aria-selected="${i === active}">
        <span class="suggest-street">${esc(it.street)}</span>
        <span class="suggest-place">${esc([it.zips.length === 1 ? it.zips[0] : '', it.city].filter(Boolean).join(' '))}${it.own ? ' · eigene' : ''}</span>
      </button>`).join('');
    box.hidden = false;
    hint.hidden = true; // Liste liegt sonst über dem Hinweis
    f.street.setAttribute('aria-expanded', 'true');
  }

  // Eingetippte Hausnummer → PLZ/Ort und Koordinaten aus den Offline-Daten
  function lookup() {
    const { street, hn } = AddressData.splitStreet(f.street.value);
    if (!street) { showHint(''); return; }
    const wantCity = chosen && chosen.street === street ? chosen.city : f.city.value.trim();
    const hit = hn ? AddressData.find(street, hn, wantCity) : null;
    if (hit) {
      fill(f.zip, hit.zip);
      fill(f.city, hit.city);
      showHint('');
      return;
    }
    const si = AddressData.streetInfo(street);
    if (!si) { showHint(''); return; }
    const places = chosen && chosen.street === si.street ? si.cities.filter((c) => c.city === chosen.city) : si.cities;
    if (places.length === 1) {
      fill(f.city, places[0].city);
      if (places[0].zips.length === 1) fill(f.zip, places[0].zips[0]);
    }
    if (!hn) showHint('Jetzt nur noch die Hausnummer eintippen.');
    else showHint(places.length === 1 && places[0].zips.length > 1 ? 'Hausnummer nicht im Adressbestand – PLZ bitte prüfen.' : '');
  }

  function choose(i) {
    const it = items[i];
    if (!it) return;
    chosen = { street: it.street, city: it.city };
    f.street.value = `${it.street} `;
    fill(f.city, it.city, true);
    if (it.zips.length === 1) fill(f.zip, it.zips[0], true);
    else if (f.zip.dataset.auto === '1') { f.zip.value = ''; }
    closeList();
    f.street.focus();
    f.street.setSelectionRange(f.street.value.length, f.street.value.length);
    lookup();
  }

  function onStreetInput() {
    const { street, hn } = AddressData.splitStreet(f.street.value);
    closeList();
    if (!hn && street) {
      items = AddressData.suggest(street, ownStreets());
      // Genau gewählte Straße nicht nochmals vorschlagen
      if (items.length === 1 && chosen && items[0].street === street.trim() && items[0].city === chosen.city) items = [];
      active = -1;
    }
    lookup();
    if (items.length) renderList();
  }

  f.street.addEventListener('input', () => {
    if (AddressData.isReady()) onStreetInput();
    else AddressData.load().then(onStreetInput, () => {});
  });
  f.street.addEventListener('keydown', (e) => {
    if (box.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      renderList();
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      choose(active);
    } else if (e.key === 'Escape') {
      closeList();
    }
  });
  f.street.addEventListener('blur', () => setTimeout(closeList, 150));
  // pointerdown: Fokus im Feld lassen, damit die Tastatur nicht zu- und wieder aufgeht
  box.addEventListener('pointerdown', (e) => e.preventDefault());
  box.addEventListener('click', (e) => {
    const btn = e.target.closest('.suggest-item');
    if (btn) choose(Number(btn.dataset.i));
  });

  f.zip.addEventListener('input', () => {
    const zip = f.zip.value.trim();
    if (!/^\d{5}$/.test(zip)) return;
    const run = () => {
      const cities = AddressData.citiesForZip(zip);
      if (cities.length) fill(f.city, cities[0]);
    };
    AddressData.load().then(run, () => {});
  });

  // ---------- Standort übernehmen ----------

  function geoMessage(html, warn = false) {
    geoBox.innerHTML = html;
    geoBox.classList.toggle('warn', warn);
    geoBox.hidden = !html;
  }

  function position() {
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) { reject(new Error('Dieses Gerät kann keinen Standort bestimmen.')); return; }
      navigator.geolocation.getCurrentPosition(resolve, (err) => {
        const msg = {
          1: 'Standortzugriff ist nicht erlaubt. Bitte in den Browser-Einstellungen für diese App freigeben.',
          2: 'Standort nicht verfügbar. Ist GPS eingeschaltet?',
          3: 'Standort konnte nicht rechtzeitig bestimmt werden. Bitte im Freien erneut versuchen.',
        }[err.code] || 'Standort konnte nicht bestimmt werden.';
        reject(new Error(msg));
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
  }

  geoBtn.addEventListener('click', async () => {
    geoBtn.disabled = true;
    const label = geoBtn.querySelector('span');
    label.textContent = 'Standort wird bestimmt …';
    geoMessage('');
    try {
      const [pos] = await Promise.all([position(), AddressData.load()]);
      const { latitude: lat, longitude: lon, accuracy } = pos.coords;
      gps = { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
      const radius = Math.max(60, Math.min(250, accuracy * 2));
      const near = AddressData.nearest(lat, lon, 6, radius);
      const acc = Math.round(accuracy);
      if (!near.length) {
        geoMessage(`<p>Keine Adresse im Umkreis von ${Math.round(radius)} m gefunden (±${acc} m).
          Die Adressdaten umfassen ${esc((AddressData.info() || {}).area || 'München')}.</p>`, true);
        return;
      }
      const top = near[0];
      chosen = { street: top.street, city: top.city };
      f.street.value = `${top.street} `;
      fill(f.zip, top.zip, true);
      fill(f.city, top.city, true);
      closeList();
      showHint('');
      const chips = near.map((p, i) => `
        <button type="button" class="chip" data-i="${i}">${esc(p.street === top.street ? p.hn : `${p.street} ${p.hn}`)}<small>${p.dist} m</small></button>`).join('');
      geoMessage(`
        <p class="${accuracy > GEO_GOOD_ACCURACY ? 'geo-warn' : 'muted'}">${accuracy > GEO_GOOD_ACCURACY
          ? `Ungenau (±${acc} m) – Hausnummer bitte vor Ort prüfen.`
          : `Genauigkeit ±${acc} m. Hausnummer antippen oder eintippen:`}</p>
        <div class="chips">${chips}</div>`, accuracy > GEO_GOOD_ACCURACY);
      geoBox.querySelectorAll('.chip').forEach((chip) => chip.addEventListener('click', () => {
        const p = near[Number(chip.dataset.i)];
        chosen = { street: p.street, city: p.city };
        f.street.value = `${p.street} ${p.hn}`;
        fill(f.zip, p.zip, true);
        fill(f.city, p.city, true);
        geoBox.querySelectorAll('.chip').forEach((c) => c.classList.toggle('selected', c === chip));
        showHint('');
      }));
      f.street.focus();
      f.street.setSelectionRange(f.street.value.length, f.street.value.length);
    } catch (err) {
      geoMessage(`<p>${esc(err.message || 'Adressdaten konnten nicht geladen werden.')}</p>`, true);
    } finally {
      geoBtn.disabled = false;
      label.textContent = 'Standort übernehmen';
    }
  });

  return {
    /* Koordinaten zum Speichern: Adresspunkt aus den Daten > GPS > bisherige (wenn unverändert). */
    coords(data) {
      const { street, hn } = AddressData.splitStreet(data.street);
      const hit = hn ? AddressData.find(street, hn, data.city) : null;
      if (hit && (!data.zip || hit.zip === data.zip)) return { lat: hit.lat, lon: hit.lon };
      if (gps) return gps;
      if (existing && data.street === startStreet && data.zip === startZip) {
        const c = coordsOf(existing);
        if (c.lat !== undefined) return c;
      }
      return null;
    },
  };
}

function parseTags(value) {
  const seen = new Set();
  const out = [];
  for (const raw of value.split(/[,;]/)) {
    const t = raw.trim();
    if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
  }
  return out;
}

/* Gleiche Straße (Schreibweise egal: „Str.“/„Straße“) und gleiche PLZ oder gleicher Ort. */
function findDuplicate(data) {
  if (!data.street) return null;
  const street = (s) => fold(s, 'B').replace(/strasse/g, 'str').replace(/[\s.\-]/g, '');
  const s = street(data.street);
  for (const a of state.addresses.values()) {
    if (!a.street || street(a.street) !== s) continue;
    const sameZip = data.zip && a.zip && data.zip === a.zip;
    const sameCity = data.city && a.city && fold(data.city, 'B') === fold(a.city, 'B');
    if (sameZip || sameCity || (!data.zip && !data.city)) return a;
  }
  return null;
}

/* ---------- Ansicht: Einstellungen / Datensicherung ---------- */

function renderSettings() {
  document.title = 'Einstellungen – Techniker-Notizen';
  const last = state.lastExport;
  const canShare = shareSupported();
  app.innerHTML = `
    ${topbar({ title: 'Einstellungen', back: '#/' })}
    <main class="page">
      <section class="card">
        <h2>Datensicherung</h2>
        <p>Alle Daten liegen nur auf diesem Gerät. Sichere sie regelmäßig als Datei
          (z. B. per „Teilen“ an dich selbst mailen oder in Google Drive / iCloud ablegen).</p>
        <p class="stat">Bestand: <strong>${state.addresses.size}</strong> Adressen,
          <strong>${state.notes.size}</strong> Notizen, <strong>${totalMediaCount('photo')}</strong> Fotos, <strong>${totalMediaCount('video')}</strong> Videos</p>
        ${totalMediaCount() ? '<p class="muted small">Die Sicherung ist eine ZIP-Datei mit allen Fotos und Videos. Videos kann man beim Speichern weglassen.</p>' : ''}
        <p class="stat">Letzte Sicherung: <strong>${last ? `${formatDate(last)} (${relativeDays(last)})` : 'noch nie'}</strong></p>
        <div class="actions">
          <button class="btn primary" data-action="export">Sicherung speichern (ZIP)</button>
          ${canShare ? '<button class="btn secondary" data-action="share">Teilen / senden …</button>' : ''}
        </div>
      </section>

      <section class="card">
        <h2>Sicherung einspielen</h2>
        <form id="import-form">
          <label class="field"><span>Sicherungsdatei (.zip, ältere auch .json)</span>
            <input type="file" name="file" accept=".zip,.json,application/zip,application/x-zip-compressed,application/json"></label>
          <fieldset class="choices">
            <legend>Wie importieren?</legend>
            <label class="choice"><input type="radio" name="mode" value="merge" checked>
              <span><strong>Zusammenführen</strong> (empfohlen)<br>
              <span class="muted">Vorhandene Daten bleiben. Gibt es einen Eintrag doppelt, gewinnt die neuere Version.</span></span></label>
            <label class="choice"><input type="radio" name="mode" value="replace">
              <span><strong>Ersetzen</strong><br>
              <span class="muted">Alle aktuellen Daten werden gelöscht und durch die Datei ersetzt.</span></span></label>
          </fieldset>
          <button class="btn primary" type="submit">Importieren</button>
        </form>
      </section>

      <section class="card">
        <h2>Speicher</h2>
        <p id="storage-info" class="muted">Wird geprüft …</p>
      </section>

      <section class="card danger-card">
        <h2>Alle Daten löschen</h2>
        <p>Löscht alle Adressen, Notizen und Fotos auf diesem Gerät. Vorher unbedingt exportieren!</p>
        <button class="btn danger-outline" data-action="clear-all">${ICON.trash}<span>Alle Daten löschen</span></button>
      </section>

      <section class="card">
        <h2>Adressdaten</h2>
        <p class="muted small" id="addrdata-info">Straßenvorschläge und „Standort übernehmen“ nutzen Adressdaten, die mit der App
          auf dem Gerät liegen. Dabei wird nichts ins Internet gesendet.</p>
        <p class="muted small">Adressen: © OpenStreetMap-Mitwirkende, Lizenz ODbL (openstreetmap.org/copyright).<br>
          Postleitzahlen: GeoNames (geonames.org), Lizenz CC BY 4.0.</p>
      </section>

      <p class="about muted">Techniker-Notizen ${APP_VERSION} · funktioniert offline · keine Daten verlassen das Gerät</p>
    </main>`;

  AddressData.load().then((info) => {
    const el = $('#addrdata-info');
    if (el && info) el.insertAdjacentHTML('beforeend', ` Gebiet: ${esc(info.area)}, Stand ${esc(formatDate(info.generated))}.`);
  }, () => {});

  $('#import-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const file = form.elements.file.files[0];
    if (!file) { toast('Bitte zuerst eine Backup-Datei auswählen.'); return; }
    const done = await importFile(file, form.elements.mode.value);
    if (done) renderSettings();
  });

  updateStorageInfo();
}

async function updateStorageInfo() {
  const el = $('#storage-info');
  if (!el) return;
  const parts = [];
  try {
    if (navigator.storage && navigator.storage.persisted) {
      const persisted = await navigator.storage.persisted();
      parts.push(persisted
        ? '✔ Dauerhafter Speicher ist aktiv – der Browser löscht die Daten nicht automatisch.'
        : 'Dauerhafter Speicher wurde vom Browser (noch) nicht bestätigt. Tipp: App zum Startbildschirm hinzufügen und regelmäßig exportieren.');
    }
    if (navigator.storage && navigator.storage.estimate) {
      const { usage } = await navigator.storage.estimate();
      if (typeof usage === 'number') parts.push(`Belegt: ca. ${(usage / 1024 / 1024).toFixed(1)} MB`);
    }
  } catch (_) { /* nicht unterstützt */ }
  if ($('#storage-info') === el) el.innerHTML = parts.length ? parts.map((p) => esc(p)).join('<br>') : 'Keine Angaben verfügbar.';
}

/* ---------- Export / Import ---------- */

/* Sicherung als ZIP:
 *   backup.json         Adressen, Notizen, Liste der Medien (schemaVersion 3)
 *   media/<id>.jpg|mp4  Fotos und Videos unverändert
 *   thumbs/<id>.jpg     Vorschaubilder
 * Videos lassen sich weglassen, damit die Datei klein bleibt. */
const MEDIA_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/3gpp': '3gp', 'video/x-matroska': 'mkv' };

async function buildExport({ videos = true } = {}) {
  const all = await DB.getAll('photos');
  const media = all.filter((m) => videos || m.kind !== 'video');
  const entries = [];
  const list = media.map((m) => {
    const type = m.blob.type || (m.kind === 'video' ? 'video/mp4' : 'image/jpeg');
    const file = `media/${m.id}.${MEDIA_EXT[type] || 'bin'}`;
    const thumbFile = m.thumb ? `thumbs/${m.id}.jpg` : undefined;
    entries.push({ name: file, data: m.blob });
    if (thumbFile) entries.push({ name: thumbFile, data: m.thumb });
    return {
      id: m.id,
      noteId: m.noteId,
      addressId: m.addressId,
      kind: m.kind || 'photo',
      type,
      width: m.width,
      height: m.height,
      duration: m.duration || undefined,
      createdAt: m.createdAt,
      file,
      thumbFile,
    };
  });
  const data = {
    app: 'techniker-notizen',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: nowIso(),
    withoutVideos: !videos && all.some((m) => m.kind === 'video') ? true : undefined,
    addresses: [...state.addresses.values()],
    notes: [...state.notes.values()],
    media: list,
  };
  entries.unshift({ name: 'backup.json', data: JSON.stringify(data, null, 2) });
  const blob = await Zip.create(entries);
  return { name: `techniker-notizen-${localDateStamp()}.zip`, blob };
}

/* Gibt es Videos, fragen: mit oder ohne Videos sichern? → { videos } oder null (abgebrochen) */
async function exportOptions() {
  const all = await DB.getAll('photos');
  const videoBytes = all.filter((m) => m.kind === 'video').reduce((s, m) => s + m.blob.size, 0);
  if (!videoBytes) return { videos: true };
  const rest = all.filter((m) => m.kind !== 'video').reduce((s, m) => s + m.blob.size + (m.thumb ? m.thumb.size : 0), 0) + 50 * 1024;
  const choice = await ask({
    title: 'Videos mitsichern?',
    message: `Mit Videos wird die Sicherung ca. ${formatSize(rest + videoBytes)} groß, ohne Videos ca. ${formatSize(rest)}.\nOhne Videos bleiben die Videos nur auf diesem Gerät.`,
    buttons: [
      { label: 'Abbrechen', value: null, kind: 'secondary' },
      { label: 'Ohne Videos', value: 'without', kind: 'secondary' },
      { label: 'Mit Videos', value: 'with', kind: 'primary' },
    ],
  });
  if (!choice) return null;
  return { videos: choice === 'with' };
}

function formatSize(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function shareSupported() {
  try {
    return Boolean(navigator.canShare && navigator.canShare({
      files: [new File(['PK'], 'test.zip', { type: 'application/zip' })],
    }));
  } catch (_) {
    return false;
  }
}

async function markExported() {
  state.lastExport = nowIso();
  sessionStorage.removeItem('tn-banner-later');
  await DB.setMeta('lastExport', state.lastExport);
}

async function exportDownload() {
  const opts = await exportOptions();
  if (!opts) return;
  if (totalMediaCount()) toast('Sicherung wird erstellt …');
  const { name, blob } = await buildExport(opts);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  await markExported();
  toast(`Gespeichert als ${name} (${formatSize(blob.size)})`);
}

async function exportShare() {
  const opts = await exportOptions();
  if (!opts) return;
  if (totalMediaCount()) toast('Sicherung wird erstellt …');
  const { name, blob } = await buildExport(opts);
  const file = new File([blob], name, { type: 'application/zip' });
  const share = async () => {
    await navigator.share({ files: [file], title: 'Techniker-Notizen Sicherung' });
    await markExported();
    if (currentRoute && currentRoute.name === 'settings') renderSettings();
    toast('Sicherung geteilt');
  };
  try {
    await share();
  } catch (err) {
    if (err && err.name === 'AbortError') return; // Nutzer hat abgebrochen
    if (err && err.name === 'NotAllowedError') {
      // Das Zusammenstellen vieler Fotos hat zu lange gedauert – der Browser verlangt einen neuen Tipp.
      toast(`Sicherung bereit (${formatSize(blob.size)})`, {
        label: 'Jetzt teilen',
        onClick: () => share().catch((e) => { if (e.name !== 'AbortError') showError(e); }),
      });
      return;
    }
    showError(err);
  }
}

/* Backup prüfen und bereinigen. Wirft einen Fehler mit verständlicher Meldung. */
/* Optionale Koordinaten einer Adresse: nur übernehmen, wenn beide gültig sind. */
function coordsOf(a) {
  const ok = (v, lim) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim;
  return ok(a.lat, 90) && ok(a.lon, 180) ? { lat: a.lat, lon: a.lon } : {};
}

function validateBackup(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Die Datei enthält keine gültige Sicherung.');
  if (typeof data.schemaVersion !== 'number' || data.schemaVersion < 1) throw new Error('Die Datei ist keine Sicherung dieser App (schemaVersion fehlt).');
  if (data.schemaVersion > SCHEMA_VERSION) throw new Error('Die Sicherung stammt aus einer neueren App-Version. Bitte zuerst die App aktualisieren.');
  if (!Array.isArray(data.addresses) || !Array.isArray(data.notes)) throw new Error('In der Datei fehlen Adressen oder Notizen.');

  const str = (v, what) => {
    if (v === undefined || v === null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return String(v);
    throw new Error(`${what} hat ein ungültiges Format.`);
  };
  const id = (v, what) => {
    if (typeof v !== 'string' || !v.trim()) throw new Error(`${what}: ID fehlt.`);
    return v;
  };
  const date = (v, what) => {
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    if (Number.isNaN(t)) throw new Error(`${what}: ungültiges Datum.`);
    return new Date(t).toISOString();
  };
  const obj = (v, what) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} ist ungültig.`);
    return v;
  };

  // Bei doppelten IDs in der Datei gewinnt die neuere Version.
  const keepNewer = (map, rec) => {
    const ex = map.get(rec.id);
    if (!ex || ts(rec.updatedAt) > ts(ex.updatedAt)) map.set(rec.id, rec);
  };

  const addresses = new Map();
  data.addresses.forEach((raw, i) => {
    const what = `Adresse Nr. ${i + 1}`;
    const a = obj(raw, what);
    if (a.tags !== undefined && a.tags !== null && !Array.isArray(a.tags)) throw new Error(`${what}: Stichwörter ungültig.`);
    keepNewer(addresses, {
      id: id(a.id, what),
      name: str(a.name, what),
      street: str(a.street, what),
      zip: str(a.zip, what),
      city: str(a.city, what),
      contact: str(a.contact, what),
      tags: (a.tags || []).map((t) => str(t, what)).filter(Boolean),
      ...coordsOf(a),
      createdAt: date(a.createdAt, what),
      updatedAt: date(a.updatedAt, what),
    });
  });

  const notes = new Map();
  data.notes.forEach((raw, i) => {
    const what = `Notiz Nr. ${i + 1}`;
    const n = obj(raw, what);
    if (typeof n.text !== 'string') throw new Error(`${what}: Text fehlt.`);
    keepNewer(notes, {
      id: id(n.id, what),
      addressId: id(n.addressId, what),
      text: n.text,
      pinned: n.pinned === true,
      createdAt: date(n.createdAt, what),
      updatedAt: date(n.updatedAt, what),
    });
  });

  // Medien: schemaVersion 3 „media“ (Dateien aus der ZIP), schemaVersion 2 „photos“ (Base64 im JSON).
  // Medien werden nie geändert → bei doppelter ID zählt die erste.
  const rawMedia = data.media !== undefined ? data.media : data.photos;
  if (rawMedia !== undefined && !Array.isArray(rawMedia)) throw new Error('Die Fotos/Videos in der Datei sind ungültig.');
  const photos = new Map();
  (rawMedia || []).forEach((raw, i) => {
    const what = `Datei Nr. ${i + 1}`;
    const p = obj(raw, what);
    const pid = id(p.id, what);
    if (photos.has(pid)) return;
    let blob;
    let thumb;
    if (p.blobData instanceof Blob) {
      blob = p.blobData;
      thumb = p.thumbData instanceof Blob ? p.thumbData : (p.kind === 'video' ? null : blob);
      if (!thumb) throw new Error(`${what}: Vorschaubild fehlt.`);
    } else {
      try {
        blob = dataUrlToBlob(p.image);
        thumb = p.thumb ? dataUrlToBlob(p.thumb) : blob;
      } catch (_) {
        throw new Error(`${what}: Bilddaten sind beschädigt.`);
      }
    }
    photos.set(pid, {
      id: pid,
      noteId: id(p.noteId, what),
      addressId: str(p.addressId, what),
      kind: p.kind === 'video' ? 'video' : 'photo',
      blob,
      thumb,
      width: Number(p.width) || 0,
      height: Number(p.height) || 0,
      duration: Number(p.duration) || 0,
      createdAt: date(p.createdAt, what),
    });
  });

  return {
    addresses: [...addresses.values()],
    notes: [...notes.values()],
    photos: [...photos.values()],
    exportedAt: data.exportedAt,
    withoutVideos: data.withoutVideos === true,
  };
}

/* ZIP-Sicherung öffnen: backup.json lesen und die Mediendateien als Blobs anhängen. */
async function readZipBackup(file) {
  const files = await Zip.read(file);
  const json = files.get('backup.json');
  if (!json) throw new Error('In der ZIP-Datei fehlt backup.json – ist das eine Sicherung dieser App?');
  let data;
  try { data = JSON.parse(await (await json.blob()).text()); } catch (_) { throw new Error('backup.json in der ZIP-Datei ist beschädigt.'); }
  if (data && Array.isArray(data.media)) {
    for (const m of data.media) {
      if (!m || typeof m !== 'object') continue;
      const type = typeof m.type === 'string' ? m.type : '';
      const f = typeof m.file === 'string' && files.get(m.file);
      if (!f) throw new Error(`Datei ${m.file || '?'} fehlt in der Sicherung.`);
      m.blobData = await f.blob(type);
      const t = typeof m.thumbFile === 'string' && files.get(m.thumbFile);
      if (t) m.thumbData = await t.blob('image/jpeg');
    }
  }
  return data;
}

async function importFile(file, mode) {
  let backup;
  try {
    let data;
    if (await Zip.isZip(file)) {
      data = await readZipBackup(file);
    } else {
      const text = await file.text();
      try { data = JSON.parse(text); } catch (_) { throw new Error('Die Datei ist weder eine ZIP-Sicherung noch eine gültige JSON-Datei.'); }
    }
    backup = validateBackup(data);
  } catch (err) {
    await ask({ title: 'Import nicht möglich', message: `${err.message}\nEs wurde nichts verändert.`, buttons: [{ label: 'OK', value: true, kind: 'primary' }] });
    return false;
  }

  const fromDate = backup.exportedAt && !Number.isNaN(Date.parse(backup.exportedAt))
    ? ` vom ${formatDate(backup.exportedAt)}, ${fmtTime.format(new Date(backup.exportedAt))} Uhr` : '';
  const fileInfo = `Die Sicherung${fromDate} enthält ${plural(backup.addresses.length, 'Adresse', 'Adressen')}, `
    + `${plural(backup.notes.length, 'Notiz', 'Notizen')}, ${plural(backup.photos.filter((p) => p.kind !== 'video').length, 'Foto', 'Fotos')} `
    + `und ${plural(backup.photos.filter((p) => p.kind === 'video').length, 'Video', 'Videos')}.`
    + (backup.withoutVideos ? '\nHinweis: Diese Sicherung wurde ohne Videos erstellt.' : '');

  let toAddresses;
  let toNotes;
  let toPhotos;
  let message;
  // Zu welcher Adresse gehört eine Notiz nach dem Import? (Notizen ohne Adresse fallen weg)
  const noteAddress = new Map();
  if (mode === 'replace') {
    const ids = new Set(backup.addresses.map((a) => a.id));
    toAddresses = backup.addresses;
    toNotes = backup.notes.filter((n) => ids.has(n.addressId));
    for (const n of toNotes) noteAddress.set(n.id, n.addressId);
    toPhotos = backup.photos.filter((p) => noteAddress.has(p.noteId));
    message = `${fileInfo}\nAlle aktuellen Daten (${state.addresses.size} Adressen, ${state.notes.size} Notizen, ${totalMediaCount('photo')} Fotos, ${totalMediaCount('video')} Videos) werden GELÖSCHT und durch die Sicherung ersetzt.`;
  } else {
    const ids = new Set([...state.addresses.keys(), ...backup.addresses.map((a) => a.id)]);
    const isNewer = (map) => (rec) => { const ex = map.get(rec.id); return !ex || ts(rec.updatedAt) > ts(ex.updatedAt); };
    toAddresses = backup.addresses.filter(isNewer(state.addresses));
    const validNotes = backup.notes.filter((n) => ids.has(n.addressId));
    toNotes = validNotes.filter(isNewer(state.notes));
    for (const n of state.notes.values()) noteAddress.set(n.id, n.addressId);
    for (const n of validNotes) if (!noteAddress.has(n.id)) noteAddress.set(n.id, n.addressId);
    const existingPhotos = new Set([...state.mediaByNote.values()].flat().map((m) => m.id));
    toPhotos = backup.photos.filter((p) => !existingPhotos.has(p.id) && noteAddress.has(p.noteId));
    const newA = toAddresses.filter((a) => !state.addresses.has(a.id)).length;
    const newN = toNotes.filter((n) => !state.notes.has(n.id)).length;
    message = `${fileInfo}\nNeu: ${newA} Adressen, ${newN} Notizen, ${mediaLabel(toPhotos.filter((p) => p.kind !== 'video').length, toPhotos.filter((p) => p.kind === 'video').length) || '0 Fotos'}.\nAktualisiert: ${toAddresses.length - newA} Adressen, ${toNotes.length - newN} Notizen.\nVorhandene Daten bleiben erhalten.`;
  }
  // Foto immer der Adresse seiner Notiz zuordnen.
  toPhotos = toPhotos.map((p) => ({ ...p, addressId: noteAddress.get(p.noteId) }));
  const fileIds = new Set(backup.addresses.map((a) => a.id));
  const orphans = backup.notes.filter((n) =>
    !fileIds.has(n.addressId) && !(mode !== 'replace' && state.addresses.has(n.addressId))).length;
  if (orphans) message += `\n${orphans} Notizen ohne passende Adresse werden übersprungen.`;

  const ok = await ask({
    title: mode === 'replace' ? 'Daten ersetzen?' : 'Daten zusammenführen?',
    message,
    buttons: [
      { label: 'Abbrechen', value: false, kind: 'secondary' },
      { label: mode === 'replace' ? 'Ersetzen' : 'Importieren', value: true, kind: mode === 'replace' ? 'danger' : 'primary' },
    ],
  });
  if (!ok) return false;

  try {
    await DB.writeAll(toAddresses, toNotes, toPhotos, mode === 'replace');
  } catch (err) {
    await loadAll();
    showError(new Error(`Import fehlgeschlagen, es wurde nichts verändert. (${err.message})`));
    return false;
  }
  forgetAllMediaUrls();
  await loadAll();
  toast(mode === 'replace' ? 'Daten ersetzt'
    : `Import fertig: ${toAddresses.length} Adressen, ${toNotes.length} Notizen, ${toPhotos.length} Fotos/Videos übernommen`);
  return true;
}

/* ---------- Datenänderungen ---------- */

async function saveAddress(address) {
  await DB.put('addresses', address);
  state.addresses.set(address.id, address);
  reindex();
}

/* Vorgemerkte Dateien (Fotos aus processImage, Videos aus Kamera/Galerie) in Datensätze umwandeln. */
function toMediaRecords(pending, note) {
  return pending.map((p) => ({
    id: newMediaId(),
    noteId: note.id,
    addressId: note.addressId,
    kind: p.kind === 'video' ? 'video' : 'photo',
    blob: p.blob,
    thumb: p.thumb,
    width: p.width,
    height: p.height,
    duration: p.duration || 0,
    createdAt: nowIso(),
    previewUrl: p.url, // nur für den Speicher-Cache, wird vor dem Schreiben entfernt
  }));
}

function storeMediaRecords(records) {
  return records.map(({ previewUrl, ...rec }) => rec);
}

function addMediaToState(noteId, records) {
  if (!records.length) return;
  const list = state.mediaByNote.get(noteId) || [];
  for (const r of records) {
    list.push({ id: r.id, kind: r.kind });
    if (r.previewUrl) rememberThumbUrl(r.id, r.previewUrl, r.duration); // Vorschau weiterverwenden
  }
  list.sort(byMediaId);
  state.mediaByNote.set(noteId, list);
}

async function createNote(addressId, text, pinned, pending = []) {
  const now = nowIso();
  const note = { id: uuid(), addressId, text, pinned: Boolean(pinned), createdAt: now, updatedAt: now };
  const records = toMediaRecords(pending, note);
  await DB.saveNote(note, storeMediaRecords(records));
  state.notes.set(note.id, note);
  addMediaToState(note.id, records);
  reindex();
}

async function updateNote(note, changes, pending = [], removeIds = []) {
  const updated = { ...note, ...changes, updatedAt: nowIso() };
  const records = toMediaRecords(pending, updated);
  await DB.saveNote(updated, storeMediaRecords(records), removeIds);
  state.notes.set(updated.id, updated);
  if (removeIds.length) {
    const remove = new Set(removeIds);
    state.mediaByNote.set(note.id, mediaOf(note.id).filter((m) => !remove.has(m.id)));
    forgetMediaUrls(removeIds);
  }
  addMediaToState(note.id, records);
  reindex();
}

async function deleteNote(id) {
  await DB.deleteNoteCascade(id);
  forgetMediaUrls(mediaIdsOf(id));
  state.mediaByNote.delete(id);
  state.notes.delete(id);
  reindex();
}

async function deleteAddress(id) {
  await DB.deleteAddressCascade(id);
  state.addresses.delete(id);
  for (const n of notesOf(id)) {
    forgetMediaUrls(mediaIdsOf(n.id));
    state.mediaByNote.delete(n.id);
    state.notes.delete(n.id);
  }
  revokePending(pendingFor(id));
  state.pendingMedia.delete(id);
  sessionStorage.removeItem(`tn-draft-${id}`);
  forgetSectionStates(id);
  reindex();
}

/* ---------- Klick-Aktionen (Event-Delegation) ---------- */

document.addEventListener('click', async (e) => {
  const backEl = e.target.closest('[data-back]');
  if (backEl) {
    e.preventDefault();
    goBack(backEl.dataset.back);
    return;
  }
  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'FORM') return;
  const action = el.dataset.action;
  const noteEl = el.closest('.note');
  const note = noteEl ? state.notes.get(noteEl.dataset.id) : null;

  try {
    switch (action) {
      case 'banner-later':
        sessionStorage.setItem('tn-banner-later', '1');
        el.closest('.banner').remove();
        break;

      case 'pin-note':
        if (!note) return;
        await updateNote(note, { pinned: !note.pinned });
        renderSections(note.addressId);
        toast(note.pinned ? 'Notiz gelöst' : 'Notiz angepinnt');
        break;

      case 'view-media': {
        const scope = el.dataset.scope;
        const index = Number(el.dataset.index) || 0;
        if (scope === 'note') {
          if (!note) return;
          openMediaViewer(mediaOf(note.id).map((m) => ({ ...m, noteId: note.id })), index, false);
        } else if (currentRoute && currentRoute.name === 'detail') {
          openMediaViewer(mediaOfAddress(currentRoute.id, scope === 'videos' ? 'video' : 'photo'), index, true);
        }
        break;
      }

      case 'expand-media':
        if (!note) return;
        state.expandedNotes.add(note.id);
        el.closest('.photos').outerHTML = mediaStrip(note);
        hydrateThumbs(noteEl);
        break;

      case 'toggle-remove-photo': {
        const edit = state.noteEdit;
        if (!edit) return;
        const pid = el.dataset.photo;
        if (edit.removed.has(pid)) edit.removed.delete(pid); else edit.removed.add(pid);
        renderEditMedia();
        break;
      }

      case 'remove-pending': {
        const list = state.noteEdit && el.closest('.note-edit')
          ? state.noteEdit.added
          : currentRoute && currentRoute.name === 'detail' ? pendingFor(currentRoute.id) : null;
        if (!list) return;
        const i = list.findIndex((p) => p.tmpId === el.dataset.tmp);
        if (i !== -1) revokePending(list.splice(i, 1));
        if (el.closest('.note-edit')) renderEditMedia(); else renderPendingMedia(currentRoute.id);
        break;
      }

      case 'edit-note': {
        if (!note) return;
        endNoteEdit();
        state.noteEdit = { id: note.id, removed: new Set(), added: [] };
        renderSections(note.addressId);
        const ta = $(`.note[data-id="${CSS.escape(note.id)}"] textarea`);
        if (ta) {
          autoGrow(ta);
          ta.addEventListener('input', () => autoGrow(ta));
          ta.form.addEventListener('submit', onSaveNote);
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
        break;
      }

      case 'cancel-edit':
        if (!note) return;
        endNoteEdit();
        renderSections(note.addressId);
        break;

      case 'delete-note': {
        if (!note) return;
        const media = mediaOf(note.id);
        const label = mediaLabel(media.filter((m) => m.kind === 'photo').length, media.filter((m) => m.kind === 'video').length);
        const preview = note.text.length > 120 ? `${note.text.slice(0, 120)} …` : note.text;
        const ok = await ask({
          title: 'Notiz löschen?',
          message: [preview, label ? `Dabei werden auch ${label} gelöscht.` : '']
            .filter(Boolean).join('\n'),
          buttons: [
            { label: 'Abbrechen', value: false, kind: 'secondary' },
            { label: 'Löschen', value: true, kind: 'danger' },
          ],
        });
        if (!ok) return;
        await deleteNote(note.id);
        renderSections(note.addressId);
        toast('Notiz gelöscht');
        break;
      }

      case 'delete-address': {
        const a = state.addresses.get(el.dataset.id);
        if (!a) return;
        const count = notesOf(a.id).length;
        const label = mediaLabel(mediaCountOfAddress(a.id, 'photo'), mediaCountOfAddress(a.id, 'video'));
        const ok = await ask({
          title: 'Adresse endgültig löschen?',
          message: `„${addressTitle(a)}“ und ${count === 1 ? 'die zugehörige Notiz' : `alle ${count} zugehörigen Notizen`}`
            + `${label ? ` mit ${label}` : ''} werden unwiderruflich gelöscht.`,
          buttons: [
            { label: 'Abbrechen', value: false, kind: 'secondary' },
            { label: 'Endgültig löschen', value: true, kind: 'danger' },
          ],
        });
        if (!ok) return;
        await deleteAddress(a.id);
        toast('Adresse gelöscht');
        goBack('#/');
        break;
      }

      case 'record-video':
        await recordVideo(el);
        break;

      case 'export':
        await exportDownload();
        renderSettings();
        break;

      case 'share':
        await exportShare();
        renderSettings();
        break;

      case 'clear-all': {
        const ok = await ask({
          title: 'Wirklich ALLE Daten löschen?',
          message: `${state.addresses.size} Adressen, ${state.notes.size} Notizen, ${totalMediaCount('photo')} Fotos und ${totalMediaCount('video')} Videos werden auf diesem Gerät unwiderruflich gelöscht.\nOhne Sicherung sind sie verloren.`,
          buttons: [
            { label: 'Abbrechen', value: false, kind: 'secondary' },
            { label: 'Alles löschen', value: true, kind: 'danger' },
          ],
        });
        if (!ok) return;
        await DB.clearData();
        forgetAllMediaUrls();
        for (const list of state.pendingMedia.values()) revokePending(list);
        state.pendingMedia.clear();
        await loadAll();
        toast('Alle Daten gelöscht');
        renderSettings();
        break;
      }
      default:
    }
  } catch (err) {
    showError(err);
  }
});

document.addEventListener('change', (e) => {
  if (e.target.matches('[data-photo-input]')) addPhotoFiles(e.target);
});

async function onSaveNote(e) {
  e.preventDefault();
  const form = e.target;
  const note = state.notes.get(form.closest('.note').dataset.id);
  const edit = state.noteEdit;
  if (!note || !edit || edit.id !== note.id) return;
  if (edit.added.some((p) => p.busy)) { toast('Bilder werden noch verarbeitet …'); return; }
  const text = form.querySelector('textarea').value.trim();
  const removeIds = mediaIdsOf(note.id).filter((pid) => edit.removed.has(pid));
  const remaining = mediaIdsOf(note.id).length - removeIds.length + edit.added.length;
  if (!text && !remaining) { toast('Leere Notiz – zum Entfernen bitte „Löschen“ verwenden.'); return; }
  try {
    if (text !== note.text || removeIds.length || edit.added.length) {
      await updateNote(note, { text }, edit.added, removeIds);
      edit.added = []; // Vorschau-URLs gehören jetzt dem Foto-Cache
    }
    endNoteEdit();
    renderSections(note.addressId);
    toast('Notiz gespeichert');
  } catch (err) {
    showError(err);
  }
}

function renderNotFound(message = 'Diese Seite gibt es nicht.') {
  document.title = 'Nicht gefunden – Techniker-Notizen';
  app.innerHTML = `
    ${topbar({ title: 'Nicht gefunden', back: '#/' })}
    <main class="page"><p class="empty">${esc(message)}</p><p><a class="btn primary" href="#/">Zur Übersicht</a></p></main>`;
}

function showError(err) {
  console.warn(err);
  if (err && err.name === 'QuotaExceededError') {
    toast('Speicher voll: Bitte eine Sicherung ohne Videos speichern und alte Videos löschen.');
    return;
  }
  toast(`Fehler: ${err && err.message ? err.message : err}`);
}

/* ---------- Einmaliges Werbe-Popup (Gruß vom Entwickler) ---------- */

const PROMO_KEY = 'tn-promo-wolkenkraft-shown';

function showPromoOnce() {
  try {
    if (localStorage.getItem(PROMO_KEY)) return;
  } catch (_) { return; }
  if (!dialogEl || typeof dialogEl.showModal !== 'function' || dialogEl.open) return;
  // sofort merken, damit es wirklich nur ein einziges Mal erscheint
  try { localStorage.setItem(PROMO_KEY, new Date().toISOString()); } catch (_) { return; }

  dialogEl.classList.add('promo');
  dialogEl.innerHTML = `
    <form method="dialog" class="promo-card">
      <button class="promo-close" value="close" aria-label="Schließen">×</button>
      <span class="promo-badge">Anzeige</span>
      <div class="promo-image">
        <img src="images/wolkenkraft-fx-mini.webp" alt="Wolkenkraft FX Mini Vaporizer in Holzoptik">
        <span class="promo-sticker">TOP<br>DEAL</span>
      </div>
      <p class="promo-brand">WOLKENKRAFT</p>
      <h2 class="promo-title">FX Mini · Holzoptik</h2>
      <p class="promo-price">99&nbsp;€</p>
      <p class="promo-slogan">Einmaliger Preis, endloser Spaß</p>
      <button class="promo-cta" value="cta">Jetzt zuschlagen</button>
      <p class="promo-fine">Nur solange der Vorrat reicht.</p>
    </form>`;
  const onClose = () => {
    dialogEl.removeEventListener('close', onClose);
    dialogEl.classList.remove('promo');
  };
  dialogEl.addEventListener('close', onClose);
  dialogEl.showModal();
}

/* ---------- Start ---------- */

async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch (_) { /* nicht unterstützt */ }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) toast('Neue Version installiert.', { label: 'Neu laden', onClick: () => location.reload() });
  });
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service Worker:', err));
}

async function start() {
  history.scrollRestoration = 'manual';
  try {
    await loadAll();
  } catch (err) {
    app.innerHTML = `<main class="page"><div class="card"><h2>Daten konnten nicht geladen werden</h2>
      <p>${esc(err.message || err)}</p>
      <p>Hinweis: Im privaten Modus mancher Browser ist keine Speicherung möglich.</p></div></main>`;
    return;
  }
  window.addEventListener('hashchange', onHashChange);
  render();
  requestPersistence();
  registerServiceWorker();
  setTimeout(showPromoOnce, 900);
}

start();
