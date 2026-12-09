/* Medien (Fotos + Videos): verkleinern, Vorschaubilder, Vollbild-Ansicht, Umwandlung für die Sicherung. */
'use strict';

const PHOTO_MAX = 1280;      // längste Kante des gespeicherten Bildes (px) → ca. 100–200 KB pro Foto
const PHOTO_QUALITY = 0.7;   // JPEG-Qualität
const THUMB_MAX = 360;       // längste Kante des Vorschaubildes (px)
const THUMB_QUALITY = 0.7;

/* Medien-IDs sind zeitlich sortierbar → Dateien erscheinen in Aufnahme-Reihenfolge. */
let photoSeq = 0;
function newMediaId() {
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

/* ---------- Videos: Vorschaubild und Länge ---------- */

const VIDEO_WARN_BYTES = 100 * 1024 * 1024; // ab hier vor dem Hinzufügen nachfragen

function waitForEvent(target, event, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('Zeitüberschreitung')), ms);
    const ok = () => done(null);
    const fail = () => done(new Error('Video kann nicht gelesen werden'));
    function done(err) {
      clearTimeout(timer);
      target.removeEventListener(event, ok);
      target.removeEventListener('error', fail);
      if (err) reject(err); else resolve();
    }
    target.addEventListener(event, ok);
    target.addEventListener('error', fail);
  });
}

/* Dunkles Platzhalterbild, falls der Browser das Videoformat nicht anzeigen kann. */
async function placeholderThumb() {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 240;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#2b3138';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#9ba6b2';
  ctx.beginPath();
  ctx.moveTo(135, 90);
  ctx.lineTo(195, 120);
  ctx.lineTo(135, 150);
  ctx.closePath();
  ctx.fill();
  const blob = await canvasToJpeg(c, THUMB_QUALITY);
  c.width = 0;
  c.height = 0;
  return blob;
}

/* Video-Blob → { kind, blob, thumb, width, height, duration }.
 * Das Video selbst wird nicht verändert; nur ein Standbild als Vorschau entsteht.
 * known: Werte aus der Kamera (z. B. Länge – WebM-Aufnahmen enthalten oft keine). */
async function processVideo(blob, known = {}) {
  if (blob.type && !blob.type.startsWith('video/')) throw new Error(`„${blob.name || 'Datei'}“ ist kein Video.`);
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  let width = known.width || 0;
  let height = known.height || 0;
  let duration = known.duration || 0;
  let thumb = null;
  let canvas = null;
  try {
    v.src = url;
    await waitForEvent(v, 'loadedmetadata', 10000);
    width = v.videoWidth || width;
    height = v.videoHeight || height;
    if (Number.isFinite(v.duration) && v.duration > 0) duration = v.duration;
    // Standbild kurz nach dem Anfang (das allererste Bild ist oft schwarz)
    const at = Math.min(0.5, (duration || 1) / 4);
    const seeked = waitForEvent(v, 'seeked', 5000);
    v.currentTime = at;
    await seeked.catch(() => {});
    if (v.readyState < 2) await waitForEvent(v, 'loadeddata', 3000).catch(() => {});
    if (v.videoWidth && v.readyState >= 2) {
      canvas = drawScaled(v, v.videoWidth, v.videoHeight, THUMB_MAX);
      thumb = await canvasToJpeg(canvas, THUMB_QUALITY);
    }
  } catch (_) {
    /* Format kann hier nicht angezeigt werden → Platzhalter, das Video wird trotzdem gespeichert */
  } finally {
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
  return { kind: 'video', blob, thumb: thumb || await placeholderThumb(), width, height, duration };
}

/* ---------- Vorschaubilder (Object-URLs, im Speicher zwischengespeichert) ---------- */

const thumbCache = new Map(); // mediaId → Promise<{ url, duration } | null>

function thumbInfo(id) {
  if (!thumbCache.has(id)) {
    thumbCache.set(id, DB.get('photos', id).then((rec) => (rec
      ? { url: URL.createObjectURL(rec.thumb || rec.blob), duration: rec.duration || 0 }
      : null)));
  }
  return thumbCache.get(id);
}

function rememberThumbUrl(id, url, duration = 0) {
  thumbCache.set(id, Promise.resolve({ url, duration }));
}

function forgetMediaUrls(ids) {
  for (const id of ids) {
    const p = thumbCache.get(id);
    if (p) p.then((info) => info && URL.revokeObjectURL(info.url)).catch(() => {});
    thumbCache.delete(id);
  }
}

function forgetAllMediaUrls() {
  forgetMediaUrls([...thumbCache.keys()]);
}

/* Setzt src für alle <img data-thumb="id"> (und die Videolänge) unterhalb von root. */
function hydrateThumbs(root) {
  for (const img of root.querySelectorAll('img[data-thumb]:not([src])')) {
    const tile = img.closest('.photo');
    thumbInfo(img.dataset.thumb)
      .then((info) => {
        if (!info) { tile?.classList.add('missing'); return; }
        img.src = info.url;
        const dur = tile?.querySelector('[data-dur]');
        if (dur && info.duration) dur.textContent = formatDuration(info.duration);
      })
      .catch(() => tile?.classList.add('missing'));
  }
}

/* ---------- Vollbild-Ansicht (Fotos und Videos) ---------- */

const Viewer = (() => {
  let el;
  let imgEl;
  let videoEl;
  let countEl;
  let captionEl;
  let captionTextEl;
  let noteBtn;
  let items = [];      // [{ id, kind, noteId }]
  let options = {};    // { caption(item) → string, onGoToNote(item) }
  let index = 0;
  let url = null;
  let historyPushed = false;
  let afterClose = null;
  let startX = null;
  let swiped = false;

  function ensure() {
    if (el) return;
    el = document.getElementById('viewer');
    el.innerHTML = `
      <div class="viewer-stage">
        <img class="viewer-img" alt="Foto">
        <video class="viewer-video" controls playsinline preload="metadata" hidden></video>
      </div>
      <div class="viewer-bar">
        <span class="viewer-count" aria-live="polite"></span>
        <button type="button" class="icon-btn viewer-btn" data-viewer="close" aria-label="Schließen">${ICON.close}</button>
      </div>
      <div class="viewer-caption" hidden>
        <span class="viewer-caption-text"></span>
        <button type="button" class="btn small viewer-note-btn" data-viewer="note">Zur Notiz</button>
      </div>
      <button type="button" class="icon-btn viewer-btn viewer-nav viewer-prev" data-viewer="prev" aria-label="Vorherige Datei">${ICON.back}</button>
      <button type="button" class="icon-btn viewer-btn viewer-nav viewer-next" data-viewer="next" aria-label="Nächste Datei">${ICON.forward}</button>`;
    imgEl = el.querySelector('.viewer-img');
    videoEl = el.querySelector('.viewer-video');
    countEl = el.querySelector('.viewer-count');
    captionEl = el.querySelector('.viewer-caption');
    captionTextEl = el.querySelector('.viewer-caption-text');
    noteBtn = el.querySelector('.viewer-note-btn');

    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-viewer]');
      if (btn) {
        const a = btn.dataset.viewer;
        if (a === 'close') close();
        else if (a === 'note') {
          const item = items[index];
          const cb = options.onGoToNote;
          afterClose = () => cb && cb(item);
          close();
        } else show(index + (a === 'next' ? 1 : -1));
      } else if (e.target === imgEl && !swiped) {
        el.classList.toggle('chrome-hidden'); // Tipp aufs Bild blendet Leisten/Pfeile aus und ein
      }
      swiped = false;
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') show(index + 1);
      if (e.key === 'ArrowLeft') show(index - 1);
    });
    // Wischen nach links/rechts (nicht auf dem Video – dort bedient man die Zeitleiste)
    el.addEventListener('pointerdown', (e) => { if (e.isPrimary && e.target !== videoEl) startX = e.clientX; });
    el.addEventListener('pointerup', (e) => {
      if (startX === null || !e.isPrimary) return;
      const dx = e.clientX - startX;
      startX = null;
      swiped = Math.abs(dx) > 20;
      if (Math.abs(dx) > 60 && items.length > 1) show(index + (dx < 0 ? 1 : -1));
    });
    el.addEventListener('close', () => {
      stopVideo();
      if (url) { URL.revokeObjectURL(url); url = null; }
      imgEl.removeAttribute('src');
      const cb = afterClose;
      afterClose = null;
      if (historyPushed) {
        historyPushed = false;
        history.back();
        // erst nach dem Zurückspringen weitermachen, sonst landet der Scroll im falschen Verlauf
        if (cb) window.addEventListener('popstate', () => setTimeout(cb, 30), { once: true });
      } else if (cb) {
        setTimeout(cb, 30);
      }
    });
    // Zurück-Taste (Android) / Browser-Zurück schließt die Ansicht statt die Seite zu verlassen
    window.addEventListener('popstate', () => {
      if (el.open) { historyPushed = false; el.close(); }
    });
    // WebM-Aufnahmen aus Chrome haben oft keine Längenangabe → Zeitleiste wäre unbrauchbar.
    // Trick: ans Ende springen lassen, dann kennt der Browser die Länge, danach zurück an den Anfang.
    videoEl.addEventListener('loadedmetadata', () => {
      if (videoEl.duration !== Infinity) return;
      videoEl.addEventListener('durationchange', () => { videoEl.currentTime = 0; }, { once: true });
      videoEl.currentTime = 1e101;
    });
  }

  function stopVideo() {
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.load();
  }

  async function show(i) {
    if (!items.length) return;
    index = (i + items.length) % items.length;
    const item = items[index];
    countEl.textContent = items.length > 1 ? `${index + 1} / ${items.length}` : '';
    el.classList.toggle('single', items.length < 2);
    const caption = options.caption ? options.caption(item) : '';
    captionTextEl.textContent = caption;
    noteBtn.hidden = !options.onGoToNote;
    captionEl.hidden = !caption && !options.onGoToNote;

    const rec = await DB.get('photos', item.id);
    if (items[index] !== item || !el.open) return; // inzwischen weitergeblättert
    stopVideo();
    if (url) URL.revokeObjectURL(url);
    url = rec ? URL.createObjectURL(rec.blob) : null;
    const isVideo = rec && rec.kind === 'video';
    imgEl.hidden = isVideo;
    videoEl.hidden = !isVideo;
    if (!url) { imgEl.removeAttribute('src'); return; }
    if (isVideo) {
      imgEl.removeAttribute('src');
      videoEl.src = url;
    } else {
      imgEl.src = url;
    }
  }

  /* list: [{ id, kind, noteId }] */
  function open(list, start = 0, opts = {}) {
    ensure();
    items = list.slice();
    options = opts;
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
