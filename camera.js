'use strict';

/* Eigene Videokamera in der App: 720p mit Ton, höchstens 3 Minuten.
 * Läuft komplett auf dem Gerät (getUserMedia + MediaRecorder), nichts wird hochgeladen.
 *
 * Camera.open() → Promise<{ blob, duration, width, height } | null>
 * null = abgebrochen. */

const Camera = (() => {
  const MAX_SECONDS = 180;
  const VIDEO_BITRATE = 2_500_000; // ≈ 19 MB pro Minute bei 720p
  const AUDIO_BITRATE = 96_000;

  let el;
  let preview;
  let review;
  let timerEl;
  let msgEl;
  let recBtn;
  let switchBtn;
  let torchBtn;
  let liveBar;
  let reviewBar;

  let stream = null;
  let recorder = null;
  let chunks = [];
  let facing = 'environment';
  let startedAt = 0;
  let ticker = null;
  let wakeLock = null;
  let torchOn = false;
  let result = null;      // fertige Aufnahme im Prüf-Modus
  let reviewUrl = null;
  let resolver = null;
  let historyPushed = false;

  const isSupported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);

  function pickMime() {
    const types = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    return types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  }

  const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

  function ensure() {
    if (el) return;
    el = document.getElementById('camera');
    el.innerHTML = `
      <video class="cam-preview" playsinline muted autoplay></video>
      <video class="cam-review" playsinline controls hidden></video>
      <div class="cam-top">
        <button type="button" class="icon-btn cam-btn" data-cam="close" aria-label="Kamera schließen">${ICON.close}</button>
        <span class="cam-timer" aria-live="polite">0:00 / ${fmt(MAX_SECONDS)}</span>
        <button type="button" class="icon-btn cam-btn" data-cam="torch" aria-label="Licht ein" hidden>${ICON.flash}</button>
      </div>
      <p class="cam-msg" role="alert" hidden></p>
      <div class="cam-bottom cam-live">
        <button type="button" class="icon-btn cam-btn" data-cam="switch" aria-label="Kamera wechseln">${ICON.switchCam}</button>
        <button type="button" class="cam-rec" data-cam="rec" aria-label="Aufnahme starten"><span></span></button>
        <span class="cam-spacer"></span>
      </div>
      <div class="cam-bottom cam-review-bar" hidden>
        <button type="button" class="btn secondary" data-cam="retry">Nochmal</button>
        <button type="button" class="btn primary" data-cam="take">Übernehmen</button>
      </div>`;
    preview = el.querySelector('.cam-preview');
    review = el.querySelector('.cam-review');
    timerEl = el.querySelector('.cam-timer');
    msgEl = el.querySelector('.cam-msg');
    recBtn = el.querySelector('[data-cam="rec"]');
    switchBtn = el.querySelector('[data-cam="switch"]');
    torchBtn = el.querySelector('[data-cam="torch"]');
    liveBar = el.querySelector('.cam-live');
    reviewBar = el.querySelector('.cam-review-bar');

    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cam]');
      if (!btn || btn.disabled) return;
      const a = btn.dataset.cam;
      if (a === 'close') finish(null);
      else if (a === 'rec') (recorder ? stopRecording() : startRecording());
      else if (a === 'switch') { facing = facing === 'environment' ? 'user' : 'environment'; startStream(); }
      else if (a === 'torch') toggleTorch();
      else if (a === 'retry') { clearReview(); startStream(); }
      else if (a === 'take') finish(result);
    });
    // Esc bzw. Zurück-Taste
    el.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    window.addEventListener('popstate', () => {
      if (el.open) { historyPushed = false; finish(null); }
    });
    document.addEventListener('visibilitychange', () => {
      // App im Hintergrund: Aufnahme sauber beenden statt sie zu verlieren
      if (document.hidden && recorder) stopRecording();
    });
  }

  function message(text) {
    msgEl.textContent = text || '';
    msgEl.hidden = !text;
  }

  function stopStream() {
    if (stream) for (const t of stream.getTracks()) t.stop();
    stream = null;
    preview.srcObject = null;
    torchOn = false;
  }

  async function startStream() {
    stopStream();
    message('');
    recBtn.disabled = true;
    const video = { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video, audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (err) {
        if (err.name !== 'NotAllowedError' && err.name !== 'NotFoundError') throw err;
        // Mikrofon verweigert/fehlt: notfalls ohne Ton aufnehmen
        stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
        message('Ohne Ton: Das Mikrofon ist nicht freigegeben.');
      }
    } catch (err) {
      const text = {
        NotAllowedError: 'Kamerazugriff ist nicht erlaubt. Bitte in den Browser-Einstellungen für diese App freigeben.',
        NotFoundError: 'Keine Kamera gefunden.',
        NotReadableError: 'Die Kamera wird gerade von einer anderen App benutzt.',
      }[err.name] || `Kamera konnte nicht gestartet werden (${err.message || err.name}).`;
      message(text);
      return;
    }
    if (!el.open) { stopStream(); return; } // inzwischen geschlossen
    preview.srcObject = stream;
    preview.play().catch(() => {});
    const track = stream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    torchBtn.hidden = !caps.torch;
    torchBtn.classList.remove('on');
    recBtn.disabled = false;
  }

  async function toggleTorch() {
    const track = stream && stream.getVideoTracks()[0];
    if (!track) return;
    try {
      torchOn = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      torchBtn.classList.toggle('on', torchOn);
      torchBtn.setAttribute('aria-label', torchOn ? 'Licht aus' : 'Licht ein');
    } catch (_) {
      torchOn = false;
      torchBtn.hidden = true;
    }
  }

  function updateTimer() {
    const sec = (performance.now() - startedAt) / 1000;
    timerEl.textContent = `${fmt(sec)} / ${fmt(MAX_SECONDS)}`;
    timerEl.classList.toggle('ending', MAX_SECONDS - sec <= 10);
    if (sec >= MAX_SECONDS) stopRecording();
  }

  function startRecording() {
    if (!stream) return;
    const mimeType = pickMime();
    try {
      recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: VIDEO_BITRATE,
        audioBitsPerSecond: AUDIO_BITRATE,
      });
    } catch (err) {
      message(`Aufnahme nicht möglich (${err.message}).`);
      recorder = null;
      return;
    }
    chunks = [];
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = onRecorded;
    recorder.start(1000);
    startedAt = performance.now();
    ticker = setInterval(updateTimer, 250);
    updateTimer();
    el.classList.add('recording');
    recBtn.setAttribute('aria-label', 'Aufnahme beenden');
    switchBtn.style.visibility = 'hidden'; // Platz behalten, damit der Aufnahmeknopf mittig bleibt
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then((l) => { wakeLock = l; }, () => {});
  }

  function stopRecording() {
    if (!recorder || recorder.state === 'inactive') return;
    recorder.stop();
  }

  function cleanupRecording() {
    clearInterval(ticker);
    ticker = null;
    el.classList.remove('recording');
    switchBtn.style.visibility = '';
    recBtn.setAttribute('aria-label', 'Aufnahme starten');
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }

  function onRecorded() {
    const rec = recorder;
    recorder = null;
    cleanupRecording();
    const duration = Math.min(MAX_SECONDS, (performance.now() - startedAt) / 1000);
    if (!el.open || rec.discard) { chunks = []; return; }
    const type = (rec.mimeType || 'video/webm').split(';')[0];
    const blob = new Blob(chunks, { type });
    chunks = [];
    const width = preview.videoWidth;
    const height = preview.videoHeight;
    stopStream(); // Kamera aus, solange geprüft wird (Akku)
    if (!blob.size) { message('Die Aufnahme ist leer. Bitte erneut versuchen.'); startStream(); return; }
    result = { blob, duration, width, height };
    reviewUrl = URL.createObjectURL(blob);
    review.src = reviewUrl;
    review.hidden = false;
    preview.hidden = true;
    liveBar.hidden = true;
    reviewBar.hidden = false;
    torchBtn.hidden = true;
    timerEl.textContent = `${fmt(duration)} · ${(blob.size / 1024 / 1024).toFixed(1)} MB`;
  }

  function clearReview() {
    review.pause();
    review.removeAttribute('src');
    review.load();
    if (reviewUrl) URL.revokeObjectURL(reviewUrl);
    reviewUrl = null;
    result = null;
    review.hidden = true;
    preview.hidden = false;
    liveBar.hidden = false;
    reviewBar.hidden = true;
    timerEl.textContent = `0:00 / ${fmt(MAX_SECONDS)}`;
    timerEl.classList.remove('ending');
  }

  function finish(value) {
    if (recorder) { recorder.discard = true; stopRecording(); }
    stopStream();
    const res = resolver;
    resolver = null;
    if (value) result = null; // gehört jetzt dem Aufrufer
    clearReview();
    message('');
    if (el.open) el.close();
    if (historyPushed) { historyPushed = false; history.back(); }
    if (res) res(value || null);
  }

  function open() {
    ensure();
    if (!isSupported()) return Promise.reject(new Error('Dieser Browser kann keine Videos aufnehmen. Bitte „Video aus Galerie“ verwenden.'));
    if (resolver) finish(null);
    clearReview();
    el.showModal();
    history.pushState({ camera: true }, '');
    historyPushed = true;
    startStream();
    return new Promise((resolve) => { resolver = resolve; });
  }

  return { open, isSupported, MAX_SECONDS };
})();
