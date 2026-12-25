# Architektur

## Überblick

```
public/                    ← Webroot
├── index.php              HTML-Shell + Initialdaten (rendert keine Kacheln)
├── api.php                AJAX-API (entries, verify, preview, save, delete, reorder, live…)
├── config.load.php        lädt config.php, legt sie ggf. aus der Vorlage an
├── config.example.php     Konfigurations-Vorlage (im Repo)
├── config.php             echte Konfiguration (pro Instanz, nicht im Repo)
├── CmsManager.php         Persistenz & Geschäftslogik
├── Category.php, Size.php Enums
├── Tone.php               Farbton (OKLCH) einer Kachel aus Bild oder Kategorie
├── Live.php               Live-Daten: Abfragen, Zwischenspeicher, Lagebild
├── css/styles.css         Gerüst, Masonry-Bento, Aurora Nacht
├── css/themes.css         Aurora Tag, Energie, Himmel, Prisma
├── css/live.css           Leuchten, Lagezentrum, Schnellstart, Standby
├── js/app.js              CMS-Klasse (Zustand, Rendern, Modal, DnD, Polling, Demo-Modus)
├── js/live.js             Live-Klasse (Lagebild anzeigen, Lagezentrum, Standby)
├── js/himmel.js           Sonnen- und Mondstand, malt den Himmel auf ein Canvas
├── fonts/                 DM Sans (OFL) für Energie, Prisma und die Standby-Uhr
├── manifest.webmanifest   „Zum Home-Bildschirm" als Vollbild-App
├── .htaccess              Apache: data/, backup/ und Punktdateien → 404
├── uploads/               hochgeladene Bilder (pro Instanz)
└── data/
    ├── entries.json       der komplette Datenbestand
    ├── entries.json.lock  Lock-Datei für serialisierte Schreibzugriffe
    ├── auth-throttle.json Fehlversuche je Client (nur Hashes der Adresse)
    ├── live.json          Einstellungen der Live-Daten (fehlt = ausgeschaltet)
    ├── live-cache.json    letzte Antworten der Quellen
    ├── tones.json         gemessene Farbtöne der Kachelbilder (Zwischenspeicher)
    └── backups/           automatische Rotation (max. 15)
demo-data/                 versionierte Demo-Kacheln + -Bilder (Seed beim Erststart)
tools/selftest.php         Selbsttest ohne Abhängigkeiten (Markdown, Links, Persistenz, HTTP-API)
tools/build-demo.sh        rendert die öffentliche Demo als statische Seite
tools/demo-live.js         erfundenes Lagebild für die Demo
VERSION                    Release-Version (meta generator, Fußzeile, Quellcode-Link)
```

## Rendering-Modell: Server liefert Zustand, Client rendert

`index.php` liefert nur die **Shell** (Topbar, Filter-Chips, leeres Grid, universelles Modal) plus die Initialdaten als JSON (`window.cmsEntries`, `window.cmsConfig`). Alle Kacheln rendert der Client (`js/app.js`, eine `CMS`-Klasse) aus seinem Zustand — per Template-String mit Event-Delegation am Grid.

Jede Mutation (`save`, `delete`, `reorder`) antwortet mit dem **kompletten neuen Zustand** `{version, entries}`; der Client übernimmt ihn und rendert neu. Es gibt keinen Seiten-Reload im Betrieb: kein Flackern, keine verlorenen Formulareingaben, keine Scroll-Sprünge.

**Markdown wird ausschließlich serverseitig geparst.** Jeder Eintrag geht mit vier zusätzlichen Feldern an den Client: `html` (XSS-sicher gerendertes Markdown), `plain` (Klartext für Suche und Tooltips), `href` (geprüftes Linkziel) und `tone` (Farbton). Der Client injiziert nur dieses Server-HTML und escaped alle übrigen Interpolationen selbst (`esc()`).

## Leises Polling

Der Client fragt alle `AUTO_REFRESH_SECONDS` den Endpoint `api.php?action=entries&since=<version>` ab. `version` ist ein **Content-Hash** (`xxh128`) der Datendatei — nicht die mtime, die nur Sekundenauflösung hat. Ist nichts passiert, antwortet der Server winzig mit `{changed:false}` und es wird nichts gerendert.

Das Polling pausiert bei offenem Modal, während eines Drags und solange der Tab verdeckt bzw. das Display aus ist; bei `visibilitychange → visible` (Tablet-Wakeup) wird sofort gepollt.

## Persistenz-Robustheit (JSON-Datei, trotzdem sicher)

- **Stabile IDs:** Jeder Eintrag trägt eine dauerhafte 8-Hex-`id`. Reorder/Delete arbeiten über IDs — kein Index-Drift zwischen Client und Server. Alt-Daten ohne `id` werden beim ersten Zugriff einmalig migriert (unter Lock, mit Pre-Migration-Backup).
- **Durchgehendes Locking:** Alle Mutationen laufen als Read-Modify-Write unter einem exklusiven `flock` auf `entries.json.lock` — parallele Schreibzugriffe überholen sich nicht.
- **Konflikte entscheidet der Mensch (seit 2.0):** Das Formular schickt den Stand mit, den es kannte (`basis`). Hat inzwischen ein anderes Gerät dieselbe Kachel gespeichert, antwortet der Server mit 409 und schreibt nichts; erst ein zweites Speichern überschreibt. (Der Stand ist ein Zeitstempel in Sekunden — zwei Änderungen in derselben Sekunde erkennt er nicht.)
- **Atomares Schreiben:** Tempdatei + `rename()`. Die Datendatei ist zu jedem Zeitpunkt vollständig alt oder vollständig neu; ein Stromausfall mitten im Schreiben kann sie nicht zerstören.
- **Backup-Rotation:** Vor Schreibvorgängen entsteht `data/backups/entries-<ts>.json` (gedrosselt auf 1 pro 5 Minuten, die letzten 15 bleiben).
- **Korrupte Daten werden gemeldet, nie „repariert":** Nicht parsebare JSON wirft eine Exception → Fehlerbanner bzw. HTTP 500. Sie wird bewusst **nicht** als leere Liste interpretiert, sonst würde der nächste Save den leeren Zustand persistieren und die Daten wären weg. Dasselbe gilt für eine 0-Byte-Datei und für eine fehlende Datei, solange Backups da sind.
- **Doppelte IDs** (von Hand bearbeitete Datei) werden beim Lesen getrennt, mit Backup vorher.
- **Bilder** werden erst gelöscht, wenn der neue Stand geschrieben ist.
- **Normalisierung beim Schreiben:** `order` wird stets auf `0..n` normalisiert, Kategorien/Größen laufen durch die Enums (`tryFromOrAll` / `tryFromOrNormal`).

## Demo-Seed (Erststart)

`CmsManager::seedIfEmpty()` läuft im Konstruktor: Fehlt `entries.json` **und** existiert `demo-data/entries.json`, wird — unter Lock, mit Double-Check gegen parallele Requests, und nur wenn auch keine Backups existieren — der Demo-Bestand kopiert und die Demo-Bilder wandern nach `public/uploads/` (ohne bestehende Dateien zu überschreiben). Eine Instanz mit vorhandener Datendatei ist nie betroffen; ohne `demo-data/` startet die App wie zuvor leer.

## Uploads

- MIME-Prüfung per `finfo` (nie über den vom Client gemeldeten Typ), erlaubt: JPEG, PNG, GIF, WebP
- Fotos über 2 MB oder 1600 px verkleinert schon der Browser vor dem Hochladen (`shrinkImage()`); der Server prüft trotzdem alles selbst
- Limit 2 MB und 24 Megapixel, Upload-Fehlercodes werden einzeln behandelt, Dateinamen werden generiert (`<time>_<random>.<ext>`)
- Bilder über 1600 px Kantenlänge verkleinert GD in-place, Handyfotos werden dabei nach ihren EXIF-Daten gedreht (JPEG 82 %, PNG Level 6, WebP 82 %; GIFs bleiben wegen Animation unangetastet; ohne GD wird still übersprungen)
- Beim Löschen/Ersetzen eines Eintrags-Bilds wird die alte Datei entfernt (`basename()`-gehärtet)

## Markdown-Pipeline (XSS-sicher by construction)

Reihenfolge in `CmsManager::parseMarkdown()`:

0. **Text vereinheitlichen** (`cleanText()`): CRLF/CR → LF (Browser schicken Textareas mit CRLF), NUL-Bytes raus (NUL ist das Platzhalter-Zeichen)
1. **Links extrahieren** (`[Text](URL)` → Platzhalter `\x00LINKn\x00`)
2. **Alles escapen** (`htmlspecialchars`, ENT_QUOTES, UTF-8)
3. Überschriften (`#`–`######`), Inline-Formate (fett/kursiv/code/strike), Listen
4. **Links wieder einsetzen** — nur mit erlaubtem Schema (`isSafeUrl()`, sonst bleibt der Linktext), Text und URL einzeln escaped, Ziel `target="_blank" rel="noopener"`
5. Absätze zeilenweise: Leerzeile = neuer `<p>`, einfacher Umbruch = `<br>`; Überschriften und Listen bleiben eigene Blöcke — auch Text direkt darunter (ohne Leerzeile) wird ein Absatz

Dadurch kann kein Nutzer-HTML durchrutschen — es gibt keinen Pfad, auf dem unescapeter Text ins DOM gelangt. `tools/selftest.php` prüft die Pipeline samt verschleierter Schemata.

## Masonry-Bento-Layout

Das Grid nutzt `grid-auto-rows: 2px`; **JS misst jede Kachel** (`layoutTiles()`) und setzt ihren `grid-row-end: span n` auf die Inhaltshöhe. Dadurch zeigt jede Kachel immer ihren kompletten Inhalt (kein Clamp, kein Fade, kein Abschneiden) und die Spalten packen sich dicht.

- Die JS-Konstanten `ROW_UNIT`/`GAP` müssen zu `grid-auto-rows`/`--gap` im CSS passen.
- Spalten: 1/2/3/4/5/6 ab 0/640/960/1280/1600/2000 px; Grundgröße `min-height: 220px` (tall/large: 452px), Kachel-Schriftgröße `--tile-fs: 0.875rem`.
- `wide`/`large` belegen 2 Spalten, `tall`/`large` bekommen die doppelte Grundhöhe; auf Mobile wird alles 1×1.
- Spalten sind `minmax(0, 1fr)`, der Kacheltext bricht mit `overflow-wrap: anywhere` um — eine lange URL kann weder eine Spalte über den Viewport drücken noch unter dem `overflow: hidden` der Kachel verschwinden.
- Gemessen wird ohne Zurücksetzen (seit 1.3.0): Das Grid streckt die Kacheln nicht (`align-items: start`), ihre Höhe ist auch mit gesetztem Span die Inhaltshöhe. Bis 1.2 fiel das Grid zum Messen kurz zusammen, der Scrollbalken verschwand und die Kacheln wurden zu niedrig gemessen — bei festen Scrollbalken (Desktop) ragten sie dann einige Pixel ineinander. Ändert sich die Breite durchs Setzen (Scrollbalken kommt), misst `layoutTiles()` ein zweites Mal. Nach jedem Stilwechsel wird neu gemessen.

## Stile und Tag/Nacht

Zwei Attribute an `<html>`: `data-style` (aurora, energie, himmel, prisma) und `data-theme` (light, dark).

- **Aurora Nacht** ist der Standard und bleibt, wie sie ist. Sie steht komplett in `styles.css`; `themes.css` nimmt sie überall mit `:root:not([data-style="aurora"][data-theme="dark"])` aus (der Selbsttest prüft das). Aurora nutzt `--tile-tint-*` auf `:root`, wo es kein `--hue` gibt; diese Tokens lösen sich seit 1.0 zu nichts auf. Das gehört zu ihrer Optik.
- **Alle anderen Ansichten** (Aurora Tag, Energie, Himmel, Prisma) stehen in `themes.css`. Farbe kommt aus der Kachel: `--h` ist ihr Farbton in OKLCH, `--k` ihre Farbigkeit, `--hc` der Farbton der Kategorie. Helligkeit und Sättigung legt allein der Stil fest. Gleiche Helligkeit sieht in OKLCH für jeden Farbton gleich hell aus, deshalb gilt ein einmal geprüfter Kontrast für alle Kacheln.
- **Farbton messen:** `Tone::ofImage()` verkleinert das Kachelbild auf 24×24 Punkte, mittelt den Farbton und erkennt an der Textur, ob es ein Foto ist (dann bleibt es sichtbar) oder eine Farbfläche (dann zählt nur der Ton). Ergebnis je Datei in `data/tones.json`. Ohne GD gilt der Farbton der Kategorie.
- **Tokens mit `var(--h)`** gehören an `.tile` bzw. `.chip`, nie auf `:root` — ein Custom Property wird dort aufgelöst, wo es steht.
- **Kein Stil ändert Maße.** Polster, Schriftgröße, Zeilenhöhe und Rahmenbreite sind überall gleich, damit jede Seite in jedem Stil so hoch ist wie in Aurora Nacht (oder niedriger). Ränder sind deshalb `outline` nach innen: Schon 1 px `border` machte jede Kachel 2 px höher. DM Sans läuft mit `size-adjust: 97%` nicht breiter als die Systemschrift.
- **Himmel** ist ein Canvas hinter der Seite (`himmel.js`): Sonnenhöhe und Mondphase werden aus Ort und Uhrzeit berechnet, Wolken, Regen, Schnee und Polarlicht kommen aus den Live-Daten. Gemalt wird ein Standbild, neu nur alle fünf Minuten, bei neuer Fenstergröße und bei neuen Daten.
- **Tag/Nacht** hat drei Modi: automatisch (Standard, kein Eintrag in `localStorage`), immer hell, immer dunkel (`cms-mode`). Das Vor-Paint-Skript in `index.php` setzt beides vor dem ersten Bild; `bindTheme()` folgt im Automatikmodus dem Gerät live.
- Stile früherer Versionen werden abgebildet (`LEGACY_STYLES`): Klar und Schiefer → Energie, Minze → Prisma. Stil-Liste und Abbildung stehen in `app.js` und im Vor-Paint-Skript; der Selbsttest prüft, dass beide und das CSS übereinstimmen.

## Live-Daten

`Live.php` macht aus den Links der Kacheln ein Lagebild. Es gibt keine Liste von Diensten zu pflegen: `sources()` ordnet jedem Link anhand seiner Adresse eine Quelle zu (Uptime Kuma, Adresse im eigenen Netz, Statuspage, Google, Apple, Azure, Microsoft 365, NINA, Kp-Index), das Wetter hängt am eingestellten Ort.

1. **Anstoß:** Der Client ruft jede Minute `api.php?action=live` auf, nur bei sichtbarer Seite. Ohne offene Seite fragt niemand — es gibt keinen Cronjob.
2. **Fällig?** Jede Quelle hat eine Haltbarkeit (Dienste 50 s, Statusseiten 3 min, Warnungen 5 min, Wetter 15 min, Kp 30 min). Wie viele Geräte die Seite offen haben, ändert nichts an der Zahl der Abfragen. Antwortet eine Quelle draußen nicht, ist zehn Minuten Pause; gibt es die Schnittstelle dort nicht, einen Tag.
3. **Abfragen** laufen parallel (`curl_multi`) mit 5 s Zeitlimit unter einem Lock. Läuft schon eine Abfrage, bekommt der zweite Client ohne Warten den letzten Stand.
4. **Lesen:** Je Quelle ein kleiner Parser (`read()`), der nur die nötigen Felder übernimmt. Unlesbares ergibt „unbekannt", keinen Fehler.
5. **Zusammenfügen** (`assemble()`): Status je Link und die Gesamtlage. Ein einzelner Fehlversuch zählt nicht, der zweite in Folge schon. Rot nur für Störungen im Haus. Ein alter Stand verfällt, statt als aktuell zu gelten.

Der Client (`live.js`) trägt das Ergebnis in die fertigen Kacheln ein: Leuchten am Linkende (absolut positioniert) und eine Zeile im Kachelfuß, die ihre Höhe auch leer hat. So ändert kein Zustand die Höhe einer Kachel. Das letzte Lagebild liegt in `localStorage`, damit die Seite sofort vollständig erscheint; älter als eine Stunde zählt es nicht.

**Größen prüfen:** Nach Änderungen an Stilen oder Live-Anzeige jede Ansicht mit Live-Daten aus, an und unter Störung auf 1180, 820, 390, 1366 und 1920 px messen. Keine Kachel darf höher sein als in Aurora Nacht ohne Live-Daten.

## Bedienung am geteilten Gerät

- Ein offenes Formular schließt weder per `ESC` noch per Tipp daneben, solange Ungespeichertes darin steht.
- Bleibt ein Dialog drei Minuten unberührt, meldet sich das Gerät ab: Ohne ungespeicherte Eingaben schließt er, sonst bleibt nur der Text stehen und das Passwort wird vergessen.
- Der Standby (`live.js`) legt Uhr, Himmel, Wetter und Lage über die Seite. Der Inhalt wandert jede Minute um ein paar Pixel (Einbrennschutz), nachts ist er gedimmt. Die weckende Berührung löst sonst nichts aus.

## Öffentliche Demo (GitHub Pages)

GitHub Pages hat kein PHP. `tools/build-demo.sh` startet deshalb den echten Server auf einer Wegwerf-Kopie (frisches `data/`, Seed aus `demo-data/`), speichert die gerenderte Seite als `index.html` mit `data-demo` an `<html>` und kopiert `css/`, `js/`, `fonts/`, Icons, die Demo-Bilder und die Lizenz dazu. Der Bau bricht ab, wenn die API nicht antwortet, die Kachelzahl nicht stimmt, die Seite ein Fehlerbanner zeigt oder eine verlinkte Datei fehlt.

Im Browser erkennt `app.js` den Demo-Modus an `data-demo` und beantwortet die API in `demoFetch()` selbst: Lesen, Filtern, Suchen, Stile, Bearbeiten-Formular (Passwort `1234`) und Verschieben funktionieren, Speichern und Löschen werden mit einem Hinweis abgelehnt, Polling und Markdown-Vorschau entfallen. Das Lagebild erfindet `tools/demo-live.js`, samt Knopf für eine simulierte Störung; die Demo fragt keinen der gezeigten Dienste ab. Eine normale Installation führt diesen Zweig nie aus. Neue API-Actions brauchen dort eine Antwort.

`.github/workflows/pages.yml` baut die Demo aus dem neuesten Release-Tag (bei jedem veröffentlichten Release und von Hand); die Pages-Umgebung erlaubt dafür Deploys von Tags `v*`.

## Selbsttest & Release-Stempel

`php tools/selftest.php` läuft ohne Abhängigkeiten: Markdown- und Link-Sicherheit, Persistenz (Seed, Normalisierung, Reorder, Konflikte, beschädigte und fehlende Datei, Migration), Farbton-Messung, Live-Daten mit nachgestellten Antworten (Freigaben, Weiterleitungen, Parser, Bewertung — ohne Netz), die HTTP-API in einer Wegwerf-Kopie unter `php -S` (Auth, Uploads, 409/422/405, Script-Block, CSP, Drosselung), die CSS-Regeln unten und den Release-Stempel (`VERSION` = oberster Abschnitt in `CHANGELOG.md`). Die CI (`.github/workflows/ci.yml`) führt ihn auf PHP 8.3, 8.4 und 8.5 aus, dazu einen Probebau der Demo.

Die Datei `VERSION` ist die einzige Quelle der Release-Nummer: `index.php` schreibt sie in `<meta name="generator">` und in die Fußzeile, deren Quellcode-Link auf genau diesen Tag zeigt (`…/tree/vX.Y.Z`, AGPL-3.0 §13). Die Deploy-Prüfung vergleicht die ausgelieferte Kennung mit `VERSION`.

## Performance-Prinzipien

Diese Regeln sind der Grund, warum das Dashboard auf Tablets dauerhaft flüssig läuft — nicht rückgängig machen:

- **Kein `backdrop-filter`, nirgends.** Echtzeit-Blur pro Kachel war die Hauptursache für GPU-Dauerlast. Die Glas-Optik entsteht aus halbtransparenten Farbschichten.
- **Statische Hintergründe:** Gradients bzw. ein einmal gemaltes Canvas, keine Animation, kein `filter:blur` — einmal gerastert, kostet danach nichts.
- **Keine Endlos-Animationen;** Übergänge nur auf compositor-freundlichen Eigenschaften (transform, opacity, box-shadow, Farben). Kachel-Einblendung nur beim ersten Render.
- **Keine externen Font-/CDN-Requests** — Systemschriften und eine mitgelieferte; das Intranet läuft ggf. ohne Internet. Der Browser spricht nur mit dem eigenen Server, auch bei Live-Daten.
