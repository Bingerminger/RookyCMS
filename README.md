<p align="center">
  <img src=".github/social-preview.png" alt="RookyCMS — das Ein-Seiten-Dashboard fürs Zuhause und kleine Teams" width="100%">
</p>

# RookyCMS

**Das Ein-Seiten-Dashboard fürs Zuhause und kleine Teams.**
Monitoring-, Info- und Link-Kacheln in einem Bento-Grid — auf Wunsch mit Live-Status von allem, was die Kacheln verlinken. Betrieben mit nichts als PHP und einer JSON-Datei: keine Datenbank, kein Composer, kein Build-Schritt.

**▶ [Live-Demo ausprobieren](https://bingerminger.github.io/RookyCMS/)** — mit den 17 Beispiel-Kacheln, allen vier Stilen, Lagezentrum (samt simulierter Störung) und dem Bearbeiten-Modal (Passwort `1234`), ganz ohne Installation. Status und Wetter sind dort Beispielwerte, gespeichert wird nichts.

[![Version](https://img.shields.io/github/v/release/Bingerminger/RookyCMS?label=version&color=blue)](CHANGELOG.md)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-ffdd00.svg)](https://buymeacoffee.com/bingerminger)

![RookyCMS Dashboard](docs/screenshots/dashboard.jpg)

## Warum RookyCMS?

Gebaut für den Dauerbetrieb auf einem **Wand- oder Küchen-Tablet im Intranet** (z. B. auf einem NAS): Eine Übersichtsseite zeigt alles, was der Haushalt oder das Team braucht — Monitoring-Status, Warnmeldungen, Wetter, interne Tools, Links. Bearbeitet wird direkt auf der Seite über ein einziges Modal.

- **Zeigt, wie es steht.** Mit eingeschalteten Live-Daten bekommt jeder Monitoring-Link eine Leuchte: Uptime Kuma mit Herzschlag, Dienste im eigenen Netz, öffentliche Statusseiten, dazu Wetter, Warnungen des Bundes und Sonnenwetter. Das **Lagezentrum** fasst alles auf einem Schirm zusammen. Ab Werk aus.
- **Eine Seite, ein Modal.** Anlegen, Bearbeiten, Löschen, Umsortieren — ohne Seiten-Reload, ohne Adminbereich.
- **JSON statt Datenbank.** Der komplette Bestand lebt in `data/entries.json` — mit exklusivem Lock, atomarem Schreiben und automatischer Backup-Rotation trotzdem robust.
- **Ruhig im Betrieb.** Statische Hintergründe, kein `backdrop-filter`, keine Endlos-Animationen — keine GPU-Dauerlast auf Tablets. Leises Polling aktualisiert nur bei echten Änderungen und ruht, solange der Bildschirm aus ist.
- **Tablet-taugliche Sicherheit.** Kein dauerhaftes Eingeloggt-Sein: Jede Schreibaktion fragt das Passwort frisch ab, es wird nie gespeichert. Wer es durchprobieren will, wird nach fünf Fehlversuchen ausgebremst. Das Wand-Tablet darf öffentlich hängen.
- **Vier Stile, Tag und Nacht von selbst.** Aurora, Energie, Himmel und Prisma, jeder mit eigener Tag- und Nachtansicht. Himmel malt den echten Stand von Sonne und Mond, bei Bedarf mit Wolken, Regen oder Schnee. Jede Kachel ist in jedem Stil gleich groß.
- **Standby fürs Wand-Tablet.** Nach ein paar ruhigen Minuten zeigt der Bildschirm Uhr, Himmel, Wetter und Lage; eine Berührung weckt ihn.
- **Läuft überall, wo PHP läuft.** PHP 8.3+, keine CDNs, die einzige Schrift liegt bei — auch im Intranet ohne Internetzugang.

## Screenshots

| Nacht (Aurora) | Tag (Aurora) |
|---|---|
| ![Aurora, Nachtansicht](docs/screenshots/dashboard.jpg) | ![Aurora, Tagansicht](docs/screenshots/hell.jpg) |

| Energie (Tag) | Energie (Nacht) |
|---|---|
| ![Stil Energie, Tagansicht](docs/screenshots/stil-energie.jpg) | ![Stil Energie, Nachtansicht](docs/screenshots/stil-energie-nacht.jpg) |

| Himmel (Tag) | Himmel (Nacht) |
|---|---|
| ![Stil Himmel, Tagansicht](docs/screenshots/stil-himmel.jpg) | ![Stil Himmel, Nachtansicht](docs/screenshots/stil-himmel-nacht.jpg) |

| Prisma (Tag) | Prisma (Nacht) |
|---|---|
| ![Stil Prisma, Tagansicht](docs/screenshots/stil-prisma.jpg) | ![Stil Prisma, Nachtansicht](docs/screenshots/stil-prisma-nacht.jpg) |

| Lagezentrum (mit simulierter Störung) | Standby |
|---|---|
| ![Lagezentrum: Wetter, Uptime Kuma, Dienste draußen](docs/screenshots/lagezentrum.jpg) | ![Standby mit Uhr, Himmel und Lage](docs/screenshots/standby.jpg) |

| Stil-Auswahl | Bearbeiten-Modal |
|---|---|
| ![Stil-Auswahl mit Vorschau](docs/screenshots/stilwahl.jpg) | ![Bearbeiten-Modal](docs/screenshots/modal.jpg) |

<p align="center">
  <img src="docs/screenshots/mobile.jpg" alt="Smartphone, Aurora" width="280">
  <img src="docs/screenshots/mobile-himmel.jpg" alt="Smartphone, Himmel" width="280">
</p>

### Die Stile

| Stil | Anmutung | Vorbild |
|---|---|---|
| **Aurora** | bunt, Glas-Optik über weichem Farbverlauf — der Standard | — |
| **Energie** | warmes Papier bzw. tiefes Blaugrau, eigene Kategorie-Grafiken, DM Sans | Energietracker |
| **Himmel** | gemalte Landschaft unter dem echten Himmel: Sonne, Mond, Wetter | — |
| **Prisma** | kräftige Farbflächen mit großem Zeichen der Kategorie | — |

Farbe kommt in den neuen Ansichten aus der Kachel selbst: Aus ihrem Bild wird nur der **Farbton** gelesen, Helligkeit und Sättigung bestimmt der Stil. Rot bleibt rot, aber nichts leuchtet mehr grell, und die Schrift hat überall mindestens 4,5:1 Kontrast (gemessen auf dem gemalten Untergrund; die unveränderte Nachtansicht von Aurora liegt an einzelnen Stellen darunter). Echte Fotos erscheinen am unteren Rand der Kachel.

## Schnellstart

```bash
git clone https://github.com/Bingerminger/RookyCMS.git
cd RookyCMS/public
php -S localhost:8000
```

Browser: `http://localhost:8000` — fertig.

Beim ersten Aufruf passiert automatisch:

1. `config.php` wird aus `config.example.php` erzeugt (**Demo-Passwort: `1234`**).
2. Der **Demo-Datenbestand** aus `demo-data/` wird als Startinhalt übernommen (17 Beispiel-Kacheln inkl. Bildern).

Danach: **Passwort in `public/config.php` ändern**, Demo-Kacheln nach Belieben löschen und eigene anlegen. Wer leer starten will, löscht einfach alle Demo-Kacheln — der Seed läuft nur, wenn noch gar keine Datendatei existiert.

## Bedienung

| Aktion | So geht's |
|--------|-----------|
| Neue Kachel | Button **„Neu"** oder Taste `N` |
| Bearbeiten / Löschen | Icons auf der Kachel (bei Hover, auf Touch immer sichtbar) |
| Verschieben | Kachel per Drag & Drop ziehen; Drop im Freiraum hängt ans Ende |
| Mit der Tastatur verschieben | Griff der Kachel anwählen, Pfeiltasten, `Enter` speichert |
| Schnellstart | `Strg`/`⌘` + `K` oder `/`: tippen, mit Pfeilen wählen, `Enter` öffnet — findet Kacheln **und jeden einzelnen Link** darin |
| Lagezentrum | Lage-Anzeige oben links oder Taste `L` |
| Standby | Taste `S`, oder von selbst nach 2, 5 oder 15 Minuten (Palette-Menü) |
| Filtern | Kategorie-Chips in der Topbar, Zähler laufen live mit |
| Stil | Palette-Button: Aurora, Energie, Himmel oder Prisma — mit Farbvorschau |
| Tag / Nacht | Sonne/Mond-Button: **automatisch** (Standard, kleines „A" am Knopf) → immer hell → immer dunkel |
| Modal schließen | `ESC` (nicht bei ungespeicherten Eingaben, dann „Abbrechen") |

Jede Schreibaktion fragt das Passwort ab; nach dem Speichern (oder Abbrechen) ist man automatisch wieder abgemeldet. Stil und Tag/Nacht merkt sich jedes Gerät selbst. Im Automatikmodus folgt das Dashboard dem Hell/Dunkel-Modus des Geräts — auch, während es offen ist; das Symbol zeigt, was gerade gilt.

### Live-Daten einschalten

Palette-Menü → **Live-Daten einrichten** (fragt das Passwort ab):

1. Haken bei „Live-Daten einschalten".
2. Ort suchen — für Wetter, Sonnenstand und Himmel. Der Regionalschlüssel ist optional und schaltet die Warnungen des Bundes für deinen Kreis dazu.
3. Unter „Dienste im eigenen Netz" anhaken, was der Server abfragen darf. Zur Auswahl stehen nur Adressen, die in deinen Kacheln vorkommen.

Mehr ist nicht einzurichten: Was überwacht wird, ergibt sich aus den Links der Kacheln.

| Link in einer Kachel | Was RookyCMS daraus macht |
|---|---|
| Statusseite von **Uptime Kuma** (`…/status/<name>`) | Dienste, Verfügbarkeit und Herzschlag |
| Adresse im eigenen Netz | erreichbar oder nicht, Antwortzeit |
| Statusseiten nach dem Statuspage-Muster (`status.….com`), Google Cloud, Apple, Azure, Microsoft 365 | „Alles in Betrieb" oder was gestört ist |
| `warnung.bund.de` | Warnungen für deinen Kreis |
| `spaceweatherlive.com` | Kp-Index, Chance auf Polarlicht |
| Kachel der Kategorie **Wetter** | Temperatur und Verlauf der nächsten 24 Stunden |

Rot wird die Lage nur bei Störungen im eigenen Haus, und erst nach dem zweiten Fehlversuch. Fremde Dienste und Warnungen färben höchstens gelb. Keine Kachel wird durch Live-Daten höher.

### Kachelgrößen (Bento)

| Größe | Belegung |
|-------|----------|
| Standard | 1×1 |
| Breit | 2×1 |
| Hoch | 1×2 |
| Groß | 2×2 |

Das Grid ist ein **Masonry-Layout**: Jede Kachel zeigt immer ihren kompletten Inhalt (nichts wird abgeschnitten, auch lange Adressen brechen um), die Spaltenzahl wächst mit dem Viewport (1/2/3/4/5/6 Spalten ab 0/640/960/1280/1600/2000 px). Auf dem Smartphone werden alle Kacheln einspaltig.

### Markdown

Im Kacheltext unterstützt (Vorschau im Editor eingebaut):

| Syntax | Ergebnis |
|--------|----------|
| `# H1` … `###### H6` | Überschriften |
| `**fett**` / `*kursiv*` | **fett** / *kursiv* |
| `` `code` `` / `~~strike~~` | `code` / ~~strike~~ |
| `[Text](URL)` | Link (öffnet in neuem Tab) |
| `- Item` | Listen |
| Zeilenumbruch / Leerzeile | Umbruch / Absatz |

Das HTML wird ausschließlich **serverseitig** und XSS-sicher erzeugt — der Client parst kein Markdown. Links (im Text wie im Feld „Link") gehen nur mit `http(s)`, `mailto`, `tel`, `ftp`, `smb`, `ssh`, `vnc`, `rdp` oder als relativer Pfad durch; `javascript:` & Co. bleiben reiner Text.

## Konfiguration

`public/config.php` (entsteht aus `config.example.php`):

| Konstante | Bedeutung |
|-----------|-----------|
| `ADMIN_PASSWORD` | Passwort für alle Schreibaktionen — **unbedingt ändern!** |
| `AUTO_REFRESH_SECONDS` | Polling-Intervall in Sekunden (`0` = aus) |
| `SITE_TITLE` | Titel in Topbar und Browser-Tab |

Akzentfarbe und Raster-Dichte: `public/css/styles.css` (`--accent-h/-s/-l` bzw. Media Queries unter „Bento Grid").

## Installation & Betrieb

Kurzfassung: Webroot auf `public/` zeigen lassen (oder das Projekt in einen Webserver-Ordner legen und `…/public` aufrufen), PHP 8.3+ mit Schreibrecht auf `public/data/` und `public/uploads/` — mehr braucht es nicht. GD ist optional (liest Farbtöne aus Kachelbildern, verkleinert große Uploads), curl braucht es nur für die Live-Daten. Unter Apache sperrt die mitgelieferte `public/.htaccess` den Datenordner; für nginx steht die passende Regel in der Installationsanleitung.

Details für NAS (Synology Web Station), Apache, nginx und Updates: **[docs/INSTALL.md](docs/INSTALL.md)**

## Technik

- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — Rendering-Modell, Persistenz-Robustheit (Lock + atomares Schreiben + Backups), Polling, Masonry-Layout, Demo-Modus, Performance-Prinzipien
- **[docs/API.md](docs/API.md)** — alle AJAX-Endpoints mit Beispielen
- **[docs/SECURITY.md](docs/SECURITY.md)** — Auth-Modell, Drosselung, Live-Daten, Bedrohungsannahmen, Upload-Härtung
- **[CHANGELOG.md](CHANGELOG.md)** — Versionshistorie

Stack: PHP 8.3+ (Enums, Readonly Properties, typed class constants), Vanilla JS, CSS3 mit Custom Properties und OKLCH. Keine Abhängigkeiten.

```
public/                     Webroot: index.php, api.php, CmsManager.php, Live.php, css/, js/, fonts/, .htaccess
demo-data/                  Demo-Kacheln + -Bilder (Startbestand beim Erststart)
tools/selftest.php          Selbsttest ohne Abhängigkeiten: php tools/selftest.php
tools/build-demo.sh         Öffentliche Demo als statische Seite (GitHub Pages)
.github/workflows/ci.yml    Syntax + Selbsttest + Demo-Probebau bei jedem Push
.github/workflows/pages.yml Baut + veröffentlicht die Demo (bei Releases, von Hand)
VERSION                     Release-Version (steht auch im <head> und in der Fußzeile)
```

## Herkunft

RookyCMS ist aus einem privaten Hausinfo-Dashboard („SimpleCMS") hervorgegangen, das seit Jahren auf einem Küchen-iPad im Dauereinsatz ist. Die Demo-Daten zeigen genau diesen Anwendungsfall — ein Haushalt in Leipzig. 😉

## Unterstützen

RookyCMS ist unabhängig: keine Firma dahinter, keine Werbung, kein Cloud-Konto, keine Datensammlung — es läuft bei dir im Heimnetz und fragt draußen nur nach, wenn du die Live-Daten einschaltest. Wenn es dir den Alltag am Küchen-Tablet leichter macht und du etwas zurückgeben möchtest, kannst du mir [einen Kaffee spendieren](https://buymeacoffee.com/bingerminger) — ganz freiwillig. Sterne, Fehlermeldungen und Weitersagen helfen genauso.

## Lizenz

Seit Version 1.2.0 steht RookyCMS unter der [GNU AGPL v3.0 oder neuer](LICENSE). In einfachen Worten:

- **Zu Hause gehört es dir:** kostenlos nutzen, verändern, weitergeben — ohne Bedingungen, ohne Konto, ohne Gebühr.
- **Nur eine Regel:** Wer eine *veränderte* Fassung anderen als Webdienst anbietet, gibt ihnen auch deren Quellcode. So bleibt RookyCMS frei und offen für alle.
- **Nichts versteckt:** Die Fußzeile jeder Installation verlinkt den Quellcode genau der laufenden Version.

Versionen bis 1.1.0 bleiben unter der MIT-Lizenz erhältlich, unter der sie erschienen sind. Beiträge erscheinen unter der Lizenz des Projekts — eine eigene Vereinbarung (CLA) ist nicht nötig.

RookyCMS bringt keine fremden Bibliotheken mit, nur eine freie Schrift (DM Sans, OFL) — Details und Datenquellen in [CREDITS.md](CREDITS.md), Produktnamen in [TRADEMARKS.md](TRADEMARKS.md).
