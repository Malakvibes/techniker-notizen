'use strict';

/* Minimaler ZIP-Schreiber/-Leser für die Sicherung – ohne Bibliothek.
 *
 * Schreiben: Dateien werden unkomprimiert abgelegt („stored“). Fotos und Videos sind
 * ohnehin komprimiert; so bleibt es schnell und die Blobs müssen nicht kopiert werden.
 * Lesen: nur das Inhaltsverzeichnis wird gelesen; jede Datei ist ein Ausschnitt (slice)
 * der Originaldatei – auch große Sicherungen passen so in den Speicher.
 * Unterstützt „stored“ und „deflate“ (z. B. falls die Datei am PC neu gepackt wurde). */

const Zip = (() => {
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crcUpdate(crc, bytes) {
    let c = crc;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return c;
  }

  /* CRC32 eines Blobs, stückweise gelesen (keine Kopie des ganzen Videos im Speicher). */
  async function crcOfBlob(blob) {
    let c = 0xffffffff;
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      c = crcUpdate(c, value);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  const enc = new TextEncoder();

  function dosDateTime(date) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, day };
  }

  /* entries: [{ name, data: Blob | string }] → Blob (application/zip)
   * onProgress(done, total) wird nach jeder Datei aufgerufen. */
  async function create(entries, onProgress) {
    const parts = [];
    const central = [];
    let offset = 0;
    const { time, day } = dosDateTime(new Date());

    for (let i = 0; i < entries.length; i++) {
      const name = enc.encode(entries[i].name);
      const data = typeof entries[i].data === 'string' ? new Blob([entries[i].data]) : entries[i].data;
      const size = data.size;
      const crc = await crcOfBlob(data);
      if (offset + size > 0xfffffff0) throw new Error('Die Sicherung wäre größer als 4 GB. Bitte ohne Videos sichern.');

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);       // benötigte Version 2.0
      local.setUint16(6, 0x0800, true);   // Namen in UTF-8
      local.setUint16(8, 0, true);        // stored
      local.setUint16(10, time, true);
      local.setUint16(12, day, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, size, true);
      local.setUint32(22, size, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      parts.push(local.buffer, name, data);

      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true);
      cen.setUint16(12, time, true);
      cen.setUint16(14, day, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, size, true);
      cen.setUint32(24, size, true);
      cen.setUint16(28, name.length, true);
      cen.setUint32(42, offset, true);
      central.push(cen.buffer, name);

      offset += 30 + name.length + size;
      if (onProgress) onProgress(i + 1, entries.length);
    }

    const cenSize = central.reduce((s, p) => s + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, cenSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
  }

  /* Beginnt die Datei wie ein ZIP? */
  async function isZip(file) {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  }

  /* ZIP öffnen → Map(name → { size, blob() }) ; blob() liefert den Inhalt (bei deflate entpackt). */
  async function read(file) {
    const tailLen = Math.min(file.size, 22 + 0xffff);
    const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Die ZIP-Datei ist unvollständig oder beschädigt.');
    const count = tail.getUint16(eocd + 10, true);
    const cenSize = tail.getUint32(eocd + 12, true);
    const cenOffset = tail.getUint32(eocd + 16, true);
    if (cenOffset === 0xffffffff || cenOffset + cenSize > file.size) throw new Error('Die ZIP-Datei wird nicht unterstützt (zu groß oder beschädigt).');

    const cen = new DataView(await file.slice(cenOffset, cenOffset + cenSize).arrayBuffer());
    const dec = new TextDecoder();
    const out = new Map();
    let p = 0;
    for (let k = 0; k < count; k++) {
      if (cen.getUint32(p, true) !== 0x02014b50) throw new Error('Das Inhaltsverzeichnis der ZIP-Datei ist beschädigt.');
      const method = cen.getUint16(p + 10, true);
      const compSize = cen.getUint32(p + 20, true);
      const size = cen.getUint32(p + 24, true);
      const nameLen = cen.getUint16(p + 28, true);
      const extraLen = cen.getUint16(p + 30, true);
      const commentLen = cen.getUint16(p + 32, true);
      const localOffset = cen.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(cen.buffer, cen.byteOffset + p + 46, nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      if (name.endsWith('/')) continue; // Ordner
      out.set(name, {
        size,
        async blob(type = '') {
          const lh = new DataView(await file.slice(localOffset, localOffset + 30).arrayBuffer());
          if (lh.getUint32(0, true) !== 0x04034b50) throw new Error(`${name}: beschädigt`);
          const start = localOffset + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
          const raw = file.slice(start, start + compSize, type);
          if (method === 0) return raw;
          if (method === 8 && typeof DecompressionStream === 'function') {
            const stream = raw.stream().pipeThrough(new DecompressionStream('deflate-raw'));
            return new Blob([await new Response(stream).arrayBuffer()], { type });
          }
          throw new Error(`${name}: Komprimierung wird nicht unterstützt.`);
        },
      });
    }
    return out;
  }

  return { create, read, isZip, crcOfBlob };
})();
