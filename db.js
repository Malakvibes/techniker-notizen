/* IndexedDB-Wrapper für Techniker-Notizen – ohne Bibliothek.
 *
 * Stores:
 *   addresses  (keyPath: id)
 *   notes      (keyPath: id, Index "addressId")
 *   photos     (keyPath: id, Indizes "noteId", "addressId", "noteKind") – Medien: Fotos UND Videos
 *              als Blob + Vorschaubild, Feld kind = 'photo' | 'video' (Name „photos“ historisch)
 *   meta       (keyPath: key) – kleine Einstellungen, z. B. Datum des letzten Exports
 *
 * Alle Operationen einer Funktion laufen in EINER Transaktion. Schlägt etwas fehl,
 * wird die Transaktion abgebrochen und es wird nichts geschrieben.
 */
'use strict';

const DB_NAME = 'techniker-notizen';
const DB_VERSION = 3;      // Version des IndexedDB-Schemas (für Migrationen erhöhen)
const SCHEMA_VERSION = 2;  // Version des Datenformats (steht im Export)

const DB = (() => {
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('Dieser Browser unterstützt keine lokale Datenbank (IndexedDB).'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (event) => {
        const db = req.result;
        const oldVersion = event.oldVersion;
        // Migrationen schrittweise – jede Stufe läuft genau einmal, vorhandene Daten bleiben.
        if (oldVersion < 1) {
          db.createObjectStore('addresses', { keyPath: 'id' });
          const notes = db.createObjectStore('notes', { keyPath: 'id' });
          notes.createIndex('addressId', 'addressId', { unique: false });
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (oldVersion < 2) {
          const photos = db.createObjectStore('photos', { keyPath: 'id' });
          photos.createIndex('noteId', 'noteId', { unique: false });
          photos.createIndex('addressId', 'addressId', { unique: false });
        }
        if (oldVersion < 3) {
          // Medien bekommen einen Typ; vorhandene Einträge sind alle Fotos.
          const media = req.transaction.objectStore('photos');
          media.createIndex('noteKind', ['noteId', 'kind'], { unique: false });
          const cursorReq = media.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) return;
            if (!cursor.value.kind) cursor.update({ ...cursor.value, kind: 'photo' });
            cursor.continue();
          };
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        // Ein anderer Tab hat eine neuere App-Version geöffnet → Verbindung freigeben.
        db.onversionchange = () => {
          db.close();
          location.reload();
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('Die Datenbank ist in einem anderen Tab geöffnet. Bitte andere Tabs schließen.'));
    });
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  }

  /* Führt fn(tx) synchron in einer Transaktion aus. Gibt fn einen IDBRequest zurück,
   * wird dessen Ergebnis geliefert, sonst der Rückgabewert. Erfüllt erst, wenn die
   * Transaktion vollständig geschrieben ist. */
  async function run(storeNames, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeNames, mode);
      let out;
      tx.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
      tx.onabort = () => reject(tx.error || new Error('Speichern abgebrochen.'));
      try {
        out = fn(tx);
      } catch (err) {
        try { tx.abort(); } catch (_) { /* bereits beendet */ }
        reject(err);
      }
    });
  }

  /* Alle Einträge eines Stores löschen, deren Index-Wert = key ist. */
  function deleteByIndex(store, indexName, key) {
    const req = store.index(indexName).openKeyCursor(IDBKeyRange.only(key));
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      }
    };
  }

  const getAll = (store) => run(store, 'readonly', (tx) => tx.objectStore(store).getAll());
  const get = (store, key) => run(store, 'readonly', (tx) => tx.objectStore(store).get(key));
  const put = (store, value) => run(store, 'readwrite', (tx) => { tx.objectStore(store).put(value); });
  const remove = (store, key) => run(store, 'readwrite', (tx) => { tx.objectStore(store).delete(key); });

  /* Adresse samt aller Notizen und Fotos löschen. */
  function deleteAddressCascade(addressId) {
    return run(['addresses', 'notes', 'photos'], 'readwrite', (tx) => {
      tx.objectStore('addresses').delete(addressId);
      deleteByIndex(tx.objectStore('notes'), 'addressId', addressId);
      deleteByIndex(tx.objectStore('photos'), 'addressId', addressId);
    });
  }

  /* Notiz samt Fotos löschen. */
  function deleteNoteCascade(noteId) {
    return run(['notes', 'photos'], 'readwrite', (tx) => {
      tx.objectStore('notes').delete(noteId);
      deleteByIndex(tx.objectStore('photos'), 'noteId', noteId);
    });
  }

  /* Notiz speichern, dabei Fotos hinzufügen und/oder entfernen – alles oder nichts. */
  function saveNote(note, addPhotos = [], removePhotoIds = []) {
    return run(['notes', 'photos'], 'readwrite', (tx) => {
      tx.objectStore('notes').put(note);
      const photos = tx.objectStore('photos');
      for (const p of addPhotos) photos.put(p);
      for (const id of removePhotoIds) photos.delete(id);
    });
  }

  /* Liste [noteId, kind, mediaId] aller Medien – ohne die Dateien selbst zu laden. */
  function mediaIndex() {
    return run('photos', 'readonly', (tx) => {
      const out = [];
      const req = tx.objectStore('photos').index('noteKind').openKeyCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          out.push([cursor.key[0], cursor.key[1], cursor.primaryKey]);
          cursor.continue();
        }
      };
      return out;
    });
  }

  /* Viele Datensätze schreiben; mit replace=true werden vorher alle gelöscht.
   * Alles oder nichts. */
  function writeAll(addresses, notes, photos, replace) {
    return run(['addresses', 'notes', 'photos'], 'readwrite', (tx) => {
      const aStore = tx.objectStore('addresses');
      const nStore = tx.objectStore('notes');
      const pStore = tx.objectStore('photos');
      if (replace) {
        aStore.clear();
        nStore.clear();
        pStore.clear();
      }
      for (const a of addresses) aStore.put(a);
      for (const n of notes) nStore.put(n);
      for (const p of photos) pStore.put(p);
    });
  }

  function clearData() {
    return writeAll([], [], [], true);
  }

  async function getMeta(key) {
    const row = await get('meta', key);
    return row ? row.value : undefined;
  }
  const setMeta = (key, value) => put('meta', { key, value });

  return {
    open, getAll, get, put, remove,
    deleteAddressCascade, deleteNoteCascade, saveNote, mediaIndex,
    writeAll, clearData, getMeta, setMeta,
  };
})();
