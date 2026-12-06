/* Fotos: verkleinern, Vorschaubilder, Vollbild-Ansicht, Umwandlung für die Sicherung. */
'use strict';

const PHOTO_MAX = 1280;      // längste Kante des gespeicherten Bildes (px) → ca. 100–200 KB pro Foto
const PHOTO_QUALITY = 0.7;   // JPEG-Qualität
const THUMB_MAX = 360;       // längste Kante des Vorschaubildes (px)
const THUMB_QUALITY = 0.7;

/* Foto-IDs sind zeitlich sortierbar → Fotos erscheinen in Aufnahme-Reihenfolge. */
let photoSeq = 0;
function newPhotoId() {
  const seq = (photoSeq++ % 1296).toString(36).padStart(2, '0');
  return `p${Date.now().toString(36)}${seq}-${uuid().slice(0, 8)}`;
}

/* ---------- Bild einlesen und verkleinern ---------- */

/* Über <img> dekodieren: Browser drehen das Bild dabei gemäß EXIF-Ausrichtung. */
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, release: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`„${file.name || 'Bild'}“ kann nicht gelesen werden (Format nicht unterstützt?).`));
    };
    img.src = url;
  });
}

function drawScaled(source, width, height, max) {
  const scale = Math.min(1, max / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // transparente PNGs bekommen weißen statt schwarzen Hintergrund
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function canvasToJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Bild konnte nicht umgewandelt werden.'))), 'image/jpeg', quality);
  });
}

/* Datei → { blob, thumb, width, height } (verkleinert, als JPEG). */
async function processImage(file) {
  if (file.type && !file.type.startsWith('image/')) throw new Error(`„${file.name}“ ist kein Bild.`);
  const { img, release } = await loadImage(file);
  let full;
  let small;
  try {
    full = drawScaled(img, img.naturalWidth, img.naturalHeight, PHOTO_MAX);
    small = drawScaled(full, full.width, full.height, THUMB_MAX);
    const [blob, thumb] = await Promise.all([canvasToJpeg(full, PHOTO_QUALITY), canvasToJpeg(small, THUMB_QUALITY)]);
    return { blob, thumb, width: full.width, height: full.height };
  } finally {
    release();
    // Canvas-Speicher sofort freigeben (iOS hat ein enges Limit).
    for (const c of [full, small]) if (c) { c.width = 0; c.height = 0; }
  }
}

/* ---------- Vorschaubilder (Object-URLs, im Speicher zwischengespeichert) ---------- */

const thumbUrls = new Map(); // photoId → Promise<url|null>

function thumbUrl(id) {
  if (!thumbUrls.has(id)) {
    thumbUrls.set(id, DB.get('photos', id).then((rec) => (rec ? URL.createObjectURL(rec.thumb || rec.blob) : null)));
  }
  return thumbUrls.get(id);
}

function rememberThumbUrl(id, url) {
  thumbUrls.set(id, Promise.resolve(url));
}

function forgetPhotoUrls(ids) {
  for (const id of ids) {
    const p = thumbUrls.get(id);
    if (p) p.then((url) => url && URL.revokeObjectURL(url)).catch(() => {});
    thumbUrls.delete(id);
  }
}

function forgetAllPhotoUrls() {
  forgetPhotoUrls([...thumbUrls.keys()]);
}

/* Setzt src für alle <img data-thumb="id"> unterhalb von root. */
function hydrateThumbs(root) {
  for (const img of root.querySelectorAll('img[data-thumb]:not([src])')) {
    thumbUrl(img.dataset.thumb)
      .then((url) => { if (url) img.src = url; else img.closest('.photo')?.classList.add('missing'); })
      .catch(() => img.closest('.photo')?.classList.add('missing'));
  }
}

/* ---------- Vollbild-Ansicht ---------- */

const Viewer = (() => {
  let el;
  let imgEl;
  let countEl;
  let ids = [];
  let index = 0;
  let url = null;
  let historyPushed = false;
  let startX = null;
  let swiped = false;

  function ensure() {
    if (el) return;
    el = document.getElementById('viewer');
    el.innerHTML = `
      <div class="viewer-stage"><img class="viewer-img" alt="Foto"></div>
      <div class="viewer-bar">
        <span class="viewer-count" aria-live="polite"></span>
        <button type="button" class="icon-btn viewer-btn" data-viewer="close" aria-label="Schließen">${ICON.close}</button>
      </div>
      <button type="button" class="icon-btn viewer-btn viewer-nav viewer-prev" data-viewer="prev" aria-label="Vorheriges Foto">${ICON.back}</button>
      <button type="button" class="icon-btn viewer-btn viewer-nav viewer-next" data-viewer="next" aria-label="Nächstes Foto">${ICON.forward}</button>`;
    imgEl = el.querySelector('.viewer-img');
    countEl = el.querySelector('.viewer-count');

    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-viewer]');
      if (btn) {
        const a = btn.dataset.viewer;
        if (a === 'close') close();
        else show(index + (a === 'next' ? 1 : -1));
      } else if (e.target.closest('.viewer-stage') && !swiped) {
        el.classList.toggle('chrome-hidden'); // Tipp aufs Bild blendet Leiste/Pfeile aus und ein
      }
      swiped = false;
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') show(index + 1);
      if (e.key === 'ArrowLeft') show(index - 1);
    });
    // Wischen nach links/rechts
    el.addEventListener('pointerdown', (e) => { if (e.isPrimary) startX = e.clientX; });
    el.addEventListener('pointerup', (e) => {
      if (startX === null || !e.isPrimary) return;
      const dx = e.clientX - startX;
      startX = null;
      swiped = Math.abs(dx) > 20;
      if (Math.abs(dx) > 60 && ids.length > 1) show(index + (dx < 0 ? 1 : -1));
    });
    el.addEventListener('close', () => {
      if (url) { URL.revokeObjectURL(url); url = null; }
      imgEl.removeAttribute('src');
      if (historyPushed) { historyPushed = false; history.back(); }
    });
    // Zurück-Taste (Android) / Browser-Zurück schließt die Ansicht statt die Seite zu verlassen
    window.addEventListener('popstate', () => {
      if (el.open) { historyPushed = false; el.close(); }
    });
  }

  async function show(i) {
    if (!ids.length) return;
    index = (i + ids.length) % ids.length;
    const id = ids[index];
    countEl.textContent = ids.length > 1 ? `${index + 1} / ${ids.length}` : '';
    el.classList.toggle('single', ids.length < 2);
    const rec = await DB.get('photos', id);
    if (ids[index] !== id || !el.open) return; // inzwischen weitergeblättert
    if (url) URL.revokeObjectURL(url);
    url = rec ? URL.createObjectURL(rec.blob) : null;
    if (url) imgEl.src = url; else imgEl.removeAttribute('src');
  }

  function open(photoIds, start = 0) {
    ensure();
    ids = photoIds.slice();
    el.classList.remove('chrome-hidden');
    if (!el.open) {
      el.showModal();
      history.pushState({ viewer: true }, '');
      historyPushed = true;
    }
    show(start);
  }

  function close() {
    if (el && el.open) el.close();
  }

  return { open, close };
})();

/* ---------- Umwandlung für Export/Import ---------- */

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const DATA_URL_PREFIX = /^data:(image\/(?:jpeg|png|webp|gif));base64,/;

/* Data-URL → Blob. Wirft bei ungültigen Daten. */
function dataUrlToBlob(str) {
  const m = typeof str === 'string' ? DATA_URL_PREFIX.exec(str.slice(0, 40)) : null;
  if (!m) throw new Error('kein gültiges Bild');
  const bin = atob(str.slice(m[0].length));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}
