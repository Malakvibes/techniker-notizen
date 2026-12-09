# Techniker-Notizen

Einfache, private Web-App für unterwegs: Adressen speichern, Notizen dazu ablegen und beim nächsten Einsatz schnell wiederfinden.
Läuft komplett im Browser und offline. Es gibt keinen Server und kein Login, und die Daten bleiben **nur auf dem Gerät**.

Die App ist **nur für das Handy** gebaut (Hochformat, Touch-Bedienung). Am PC wird dieselbe Handy-Ansicht als schmale Spalte in der Mitte angezeigt, das reicht zum Testen.

## Dateien

| Datei | Zweck |
|---|---|
| `index.html` | Grundgerüst der App |
| `style.css` | Aussehen (Mobile first, Dark Mode automatisch) |
| `db.js` | Speicherung in IndexedDB (DB `techniker-notizen`) |
| `photos.js` | Fotos und Videos: verkleinern, Vorschaubilder, Vollbild-Ansicht |
| `camera.js` | eigene Videokamera (720p mit Ton, max. 3 Minuten) |
| `zip.js` | ZIP-Datei für die Sicherung schreiben und lesen (ohne Bibliothek) |
| `addrdata.js` | Eingabehilfe für Adressen (Straßenvorschläge, PLZ, Standort), rechnet nur auf dem Gerät |
| `data/` | Adressbestand München und Umgebung (OpenStreetMap) und PLZ-Liste (GeoNames) |
| `app.js` | Logik: Liste, Suche, Adressen, Notizen, Export/Import |
| `sw.js` | Service Worker: macht die App offline-fähig |
| `manifest.webmanifest`, `icons/` | Installation als App auf dem Startbildschirm |
| `tools/serve.mjs` | kleiner lokaler Webserver (Node.js) |
| `tools/make-icons.mjs` | erzeugt die Icons neu |
| `tools/build-address-data.mjs` | erzeugt `data/` neu (nur beim Entwickeln nötig, siehe unten) |

Es gibt keinen Build-Schritt und keine Abhängigkeiten.

## Lokal starten

Die App muss über `http://localhost` laufen, nicht per Doppelklick auf die Datei, sonst funktioniert der Offline-Modus nicht.

```bash
# mit Python (Windows)
py -m http.server 8000

# mit Python (Mac/Linux)
python3 -m http.server 8000

# oder mit Node.js
node tools/serve.mjs
```

Dann im Browser **http://localhost:8000** öffnen.

## Auf GitHub Pages veröffentlichen

1. Neues Repository auf GitHub anlegen (es darf privat sein, wenn dein GitHub-Tarif Pages für private Repos erlaubt; die Seite selbst ist aber öffentlich erreichbar).
2. Alle Dateien dieses Ordners hochladen (per Web-Upload oder `git push`).
3. Im Repository: **Settings → Pages → Source: „Deploy from a branch“**, Branch `main`, Ordner `/ (root)` → **Save**.
4. Nach ca. 1 Minute ist die App erreichbar unter `https://<benutzername>.github.io/<repo-name>/`.

Die Seite selbst enthält **keine Daten**. Notizen und Adressen liegen ausschließlich im Browser des jeweiligen Geräts.

### Updates ausliefern

Nach jeder Änderung an einer Datei in `sw.js` die Zeile `const VERSION = 'v1';` hochzählen (`'v2'`, `'v3'` …) und hochladen.
Installierte Apps laden die neue Version beim nächsten Start im Hintergrund und zeigen dann den Hinweis „Neue Version installiert – Neu laden“.

## Aufs Handy installieren

**Android (Chrome):** Seite öffnen → Menü ⋮ → **„Zum Startbildschirm hinzufügen“** bzw. **„App installieren“**.

**iPhone (Safari):** Seite öffnen → Teilen-Symbol □↑ → **„Zum Home-Bildschirm“**.
Wichtig: Auf dem iPhone die App danach **immer über das Icon** starten. Safari und die installierte App haben getrennte Speicher.

Nach dem ersten Öffnen funktioniert die App ohne Internet.

## Datensicherung (wichtig!)

Die Daten existieren nur auf dem Gerät. Wenn das Handy verloren geht, kaputtgeht oder die Browserdaten gelöscht werden, sind sie weg. Deshalb:

- **Einstellungen (Zahnrad) → „Sicherung speichern (ZIP)“** speichert eine Datei `techniker-notizen-JJJJ-MM-TT.zip`.
  Gibt es Videos, fragt die App vorher **„Videos mitsichern?“** und nennt die ungefähre Größe mit und ohne Videos.
  Auf dem Handy geht das oft bequemer mit **„Teilen / senden …“**: per E-Mail an dich selbst, in Google Drive, iCloud oder Dateien.
- Die App erinnert mit einem Hinweis, wenn die letzte Sicherung **länger als 14 Tage** her ist.
- **Wiederherstellen / auf ein anderes Gerät übertragen:** Einstellungen → Sicherungsdatei (.zip) auswählen →
  - **Zusammenführen**: vorhandene Daten bleiben erhalten. Bei gleichen Einträgen gewinnt die zuletzt geänderte Version.
  - **Ersetzen**: alles auf dem Gerät wird durch die Datei ersetzt.

  Eine fehlerhafte Datei wird abgelehnt, und es wird nichts verändert.

Die Sicherung enthält **alle Fotos** und auf Wunsch **alle Videos** als normale Dateien in einer ZIP.
Größe als Anhaltspunkt: 100 Fotos ca. 10–20 MB, eine Minute Video aus der App-Kamera ca. 19 MB.
Für eine E-Mail sind Sicherungen mit Videos meist zu groß, besser Google Drive, iCloud oder ein USB-Kabel zum PC.
Wird **ohne Videos** gesichert, bleiben die Videos nur auf dem Gerät. Beim Einspielen weist die App darauf hin.
Ältere Sicherungen (`.json` aus früheren Versionen) lassen sich weiterhin einspielen.

Hinweis zum Zusammenführen: Auf einem Gerät gelöschte Einträge kommen zurück, wenn man eine ältere Sicherung zusammenführt, die sie noch enthält.

Beim Start bittet die App den Browser um **dauerhaften Speicher**, damit er die Daten nicht von selbst aufräumt. Ob das geklappt hat, steht unter Einstellungen → Speicher.

## Bedienung kurz

- **Suche** (Startseite) durchsucht Name, Straße, PLZ, Ort, Kontakt, Stichwörter und **alle Notiztexte**.
  Groß-/Kleinschreibung ist egal. „muller“, „mueller“ und „müller“ finden „Müller“, „strasse“ findet „Straße“.
  Bei mehreren Wörtern müssen alle vorkommen.
- **Angepinnte Notizen** (Pin-Symbol) stehen immer oben. Gedacht für Dauerinfos wie Zugang, Schlüssel oder Zählerort.
- **Fotos**: Im Feld „Neue Notiz“ mit **„Foto aufnehmen“** (öffnet direkt die Kamera) oder **„Aus Galerie“** (mehrere auf einmal).
  Eine Notiz darf auch nur aus Fotos bestehen. Antippen öffnet das Foto im Vollbild, immer vollständig auf den Bildschirm eingepasst.
  Zum Blättern wischen oder die Pfeile nutzen. Ein Tipp aufs Bild blendet die Bedienelemente aus und ein, zum Schließen die Zurück-Taste oder ✕.
  Fotos entfernen oder ergänzen geht über **Bearbeiten** (Stift) an der Notiz.
  Die App verkleinert die Bilder vor dem Speichern auf max. 1280 px bei 70 % JPEG-Qualität (ca. 100–200 KB pro Foto). So bleiben Speicher und Sicherung klein.
- **Videos**: **„Video aufnehmen“** öffnet die eigene Kamera der App: 720p mit Ton, höchstens **3 Minuten** (danach stoppt sie von selbst, die letzten 10 Sekunden blinkt die Zeit).
  Umschalten zwischen Front- und Rückkamera, Licht (wenn das Handy es unterstützt). Nach der Aufnahme: ansehen, dann **„Nochmal“** oder **„Übernehmen“**.
  Die Zurück-Taste bricht ohne Speichern ab. Geht die App während der Aufnahme in den Hintergrund, wird die Aufnahme beendet und zum Prüfen angeboten.
  Über **„Aus Galerie“** lassen sich auch vorhandene Videos hinzufügen. Ab **100 MB** fragt die App vorher nach.
  Videos werden unverändert gespeichert, nur ein Vorschaubild entsteht. Kann der Browser ein Format nicht anzeigen (z. B. manche iPhone-Videos auf Android), erscheint ein Platzhalter.
- **Aufbau einer Adresse** in aufklappbaren Abschnitten: **Angepinnt**, **Notizen**, **Fotos** und **Videos**, jeweils mit Anzahl.
  Die App merkt sich pro Adresse, welche Abschnitte offen sind. Unter jeder Notiz stehen höchstens 4 Kacheln, bei mehr Dateien zeigt „+N“ den Rest.
  Im Abschnitt „Fotos“ bzw. „Videos“ liegen alle Dateien der Adresse, die neuesten zuerst. Im Vollbild führt **„Zur Notiz“** zur passenden Notiz.
- **„In Karten öffnen“** startet die Navigation über Google Maps.

## Adresse schnell eingeben

- **Straße tippen**: Schon nach wenigen Buchstaben erscheinen Vorschläge mit Ort, z. B. „leopoldstr“ → „Leopoldstraße · München“.
  Umlaute sind egal („muellerstr“ und „mullerstr“ finden „Müllerstraße“). Eigene, schon angelegte Straßen stehen oben.
  Nach dem Antippen fehlt nur noch die **Hausnummer**. Sobald sie getippt ist, trägt die App die passende **PLZ** ein.
- **PLZ tippen** füllt den Ort.
- Selbst eingetippte PLZ oder Orte überschreibt die App nie.
- **„Standort übernehmen“** trägt Straße, PLZ und Ort ein und zeigt die nächsten **Hausnummern zum Antippen**, mit Entfernung.
  Die Hausnummer wird bewusst **nicht** automatisch gesetzt, weil GPS in der Stadt oft 5–30 m danebenliegt.
  Ist die Messung ungenauer als ±30 m, erscheint ein Warnhinweis.
- Die App speichert zur Adresse die Koordinaten des Hauses aus dem Adressbestand. Bei „Standort übernehmen“ ohne passenden Treffer speichert sie die GPS-Position.

### Datenschutz

Straßenvorschläge, PLZ und die Suche nach Hausnummern rechnen **vollständig auf dem Gerät** mit den Dateien in `data/`.
Dabei sendet die App nichts ins Internet, es gibt keinen Kartendienst und keine Dritten.
Den Standort ermittelt das Handy selbst. Die App liest nur das Ergebnis aus und gibt es nicht weiter.
Hinweis: Android und iOS können für die Ortung zusätzlich WLAN und Mobilfunk nutzen. Das ist eine Einstellung des Betriebssystems, nicht der App.

### Adressdaten aktualisieren (nur Entwicklung)

```
node tools/build-address-data.mjs
```

Das Skript lädt einmalig alle Hausnummern im Gebiet München und Umgebung über die Overpass-API (OpenStreetMap) sowie die PLZ-Liste von GeoNames.
Es schreibt `data/adressen-muenchen.json` und `data/plz-orte.json`. Danach `VERSION` in `sw.js` erhöhen, committen und pushen.
Zwischenergebnisse landen in `tools/.cache/` (nicht im Repo). Zum kompletten Neuladen diesen Ordner löschen.

Quellen: Adressen © OpenStreetMap-Mitwirkende, Lizenz ODbL (openstreetmap.org/copyright). Postleitzahlen: GeoNames (geonames.org), Lizenz CC BY 4.0.

## Datenformat (Sicherung)

Die Sicherung ist eine ZIP-Datei (unkomprimiert, Fotos und Videos sind es schon):

```
backup.json              Adressen, Notizen, Liste aller Medien
media/<id>.jpg | .mp4    Fotos und Videos (unverändert)
thumbs/<id>.jpg          Vorschaubilder
```

`backup.json`:

```json
{
  "app": "techniker-notizen",
  "schemaVersion": 3,
  "exportedAt": "2026-12-09T18:30:00.000Z",
  "withoutVideos": true,
  "addresses": [{ "id": "…", "name": "", "street": "", "zip": "", "city": "", "contact": "", "tags": [], "lat": 48.15, "lon": 11.58, "createdAt": "…", "updatedAt": "…" }],
  "notes": [{ "id": "…", "addressId": "…", "text": "", "pinned": false, "createdAt": "…", "updatedAt": "…" }],
  "media": [{ "id": "…", "noteId": "…", "addressId": "…", "kind": "photo", "type": "image/jpeg", "width": 1280, "height": 960,
              "duration": 12.4, "createdAt": "…", "file": "media/….jpg", "thumbFile": "thumbs/….jpg" }]
}
```

`withoutVideos` steht nur drin, wenn bewusst ohne Videos gesichert wurde. `duration` (Sekunden) gibt es nur bei Videos.
Version 2 war eine einzelne JSON-Datei mit `photos` (Bilder als Base64-Data-URL). Solche Dateien lassen sich weiterhin einspielen.

Es gibt zwei Versionsnummern: `DB_VERSION` in `db.js` (mit schrittweisen Migrationen in `onupgradeneeded`) und `SCHEMA_VERSION` für das Exportformat.
DB-Version 2 hat den Store `photos` ergänzt, Version 3 die Unterscheidung Foto/Video (`kind`). `lat`/`lon` sind optional.
Vorhandene Daten bleiben beim Update erhalten.
