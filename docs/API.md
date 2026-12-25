# API

Alle Endpoints laufen über `public/api.php?action=<name>`. Antworten sind JSON (`Cache-Control: no-store`), Erfolgsantworten tragen `"success": true`.

## Authentifizierung

Schreibende Actions und die Einstellungen der Live-Daten erwarten das Passwort **bei jedem Request** — als Header `X-Auth-Password` oder POST-Feld `password`. Der Server vergleicht timing-safe mit `hash_equals()`. Es gibt keine Session und keine Tokens; 401 bedeutet „Passwort erneut abfragen".

Nach 5 Fehlversuchen in Folge antwortet jede passwortgeschützte Action (auch `verify`) für 60 s mit `429` und `Retry-After: <Sekunden>`; jede weitere Sperre dauert doppelt so lang (max. 15 min). Details: [SECURITY.md](SECURITY.md#drosselung-von-fehlversuchen-seit-120).

## Übersicht

| Action | Methode | Auth | Zweck |
|--------|---------|------|-------|
| `entries` | GET | – | Bestand lesen / Polling |
| `verify` | POST | Passwort | Passwort prüfen (fürs Modal) |
| `preview` | POST | – | Markdown → HTML (Editor-Vorschau) |
| `save` | POST | ✓ | Eintrag anlegen oder aktualisieren |
| `delete` | POST | ✓ | Eintrag löschen |
| `reorder` | POST | ✓ | Reihenfolge setzen |
| `live` | GET | – | Lagebild: Status, Wetter, Warnungen |
| `live-settings` | POST | ✓ | Einstellungen der Live-Daten lesen |
| `live-save` | POST | ✓ | Einstellungen der Live-Daten speichern |
| `live-ort` | POST | ✓ | Ort suchen (Koordinaten) |

`save`, `delete` und `reorder` antworten mit dem kompletten neuen Zustand `{version, entries}` — der Client rendert daraus ohne Nachladen.

---

### `entries` — Bestand & Polling

```
GET api.php?action=entries[&since=<version>]
```

Ohne `since` (oder bei geänderter Version):

```json
{ "success": true, "changed": true, "version": "a1b2…", "entries": [ … ] }
```

Mit unverändertem `since` bleibt die Antwort winzig:

```json
{ "success": true, "changed": false, "version": "a1b2…" }
```

`version` ist ein Content-Hash (`xxh128`) der Datendatei. Jeder Eintrag enthält zusätzlich `html` (server-gerendertes Markdown), `plain` (Klartext für Suche/Tooltip) und `href` (das geprüfte Linkziel für „Öffnen" — leer, wenn `link` fehlt oder ein unzulässiges Schema trägt; `link` selbst bleibt roh fürs Formular) und `tone` (`h` = Farbton 0–359 in OKLCH, `k` = Farbigkeit 0–1, `photo` = Bild ist ein Foto).

Beispiel-Polling per curl:

```bash
curl 'http://localhost:8000/api.php?action=entries&since=abc123'
```

### `verify` — Passwort prüfen

```
POST api.php?action=verify
password=<pw>
```

`200 {"success":true}` oder `401 {"success":false,"error":"Falsches Passwort"}`.

### `preview` — Markdown-Vorschau

```
POST api.php?action=preview
text=<markdown>
```

Antwortet mit `text/html` (dem fertig escapten Fragment) statt JSON.

### `save` — anlegen / aktualisieren

`multipart/form-data`, Auth erforderlich. Felder:

| Feld | Bedeutung |
|------|-----------|
| `id` | leer = anlegen, sonst = Eintrag aktualisieren |
| `title` | Pflicht (422, wenn leer) |
| `text`, `link`, `category`, `size`, `tags` (komma-getrennt), `featured` (`1`/`0`) | Inhalt |
| `image` | optionaler Datei-Upload (JPEG/PNG/GIF/WebP, max. 2 MB) |
| `delete_image` | `1` = vorhandenes Bild entfernen |
| `basis` | optional: `updated_at` (sonst `created_at`) der Fassung, die das Formular kannte |

Hat sich die Kachel seit `basis` geändert, antwortet der Server mit **409** und `{"success":false,"error":"…","basis":"<aktueller Stand>"}`, ohne zu schreiben. Wer trotzdem überschreiben will, sendet erneut mit dem neuen `basis`.

`link` muss mit einem erlaubten Schema beginnen (`http`, `https`, `mailto`, `tel`, `ftp`, `smb`, `ssh`, `vnc`, `rdp`) oder relativ sein — sonst 422. Zeilenenden in `text` werden auf LF vereinheitlicht. Kommen neues Bild und `delete_image=1` zusammen, ersetzt das neue Bild das alte.

Antwort: `{"success":true,"id":"<id>","version":"…","entries":[…]}`. Fehler: 401 (Auth), 404 (unbekannte id), 409 (inzwischen geändert), 422 (Validierung/Upload), 429 (Drosselung), 500.

### `delete` — löschen

```
POST api.php?action=delete
id=<id>
```

Entfernt den Eintrag samt zugehörigem Upload-Bild. Antwort wie `save` (ohne `id`).

### `reorder` — Reihenfolge setzen

```
POST api.php?action=reorder
order=["id1","id2", …]   (JSON-Array als String)
```

Nicht genannte IDs werden hinten angehängt (nichts geht verloren), unbekannte ignoriert. Ein Array mit Nicht-Strings ergibt 422. Antwort wie `save`.

### `live` — Lagebild

```
GET api.php?action=live
```

Ausgeschaltet: `{"success":true,"on":false,"ort":{…}}`. Eingeschaltet:

| Feld | Inhalt |
|------|--------|
| `t` | Zeitpunkt der Antwort (Unix-Zeit) |
| `lage` | Gesamtlage: `s` (`ok`/`warn`/`down`), `text` (kurz), `satz` (ausführlich) |
| `links` | je Link-URL: `s` (`ok`/`warn`/`down`/`unknown`), `art` (`kuma`/`intern`/`extern`/`warnung`/`kp`), `text`, optional `kurz` und `ms`, `name`, `kachel` |
| `kuma` | je Statusseite: `titel`, `s`, `ok`, `n`, `beats` und `dienste[]` mit `name`, `s`, `ms`, `up` (Verfügbarkeit 24 h in %), `beats` |
| `wetter` | `temp`, `code` (WMO), `text`, `wolken`, `wind`, `boeen`, `kurve[]` (Stunden) — oder `null` |
| `warnungen` | Liste mit `titel` und `stufe` (1–4) — oder `null`, wenn nicht eingerichtet |
| `kp` | `jetzt` und `text` — oder `null` |

`beats` ist ein Zeichen je Prüfung, das neueste rechts: `1` ok, `0` ausgefallen, `2` wartet, `3` Wartung, `-` keine Daten. Der Aufruf fragt nur Quellen ab, deren letzter Stand abgelaufen ist; er kann dann einige Sekunden dauern.

### `live-settings`, `live-save`, `live-ort`

`live-settings` liefert `settings` (`on`, `ort`, `region`, `hosts`) und `hosts[]`, die in Kacheln verlinkten Adressen im eigenen Netz (`host`, `wofuer`, `an`).

`live-save` erwartet `on` (`1`/`0`), `name`, `lat`, `lon` (Punkt oder Komma), `region` (leer oder 12 Ziffern) und `hosts` (JSON-Array als String). Adressen, die in keiner Kachel stehen, werden verworfen. Unmögliche Angaben ergeben 422.

`live-ort` sucht `name` bei Open-Meteo und liefert bis zu fünf `orte[]` mit `name`, `region`, `lat`, `lon`.

---

## Fehlerformat

```json
{ "success": false, "error": "<Meldung>" }
```

| Code | Bedeutung |
|------|-----------|
| 400 | unbekannte Action |
| 401 | Passwort fehlt/falsch |
| 404 | Eintrag nicht gefunden |
| 405 | falsche HTTP-Methode |
| 409 | Kachel wurde inzwischen auf einem anderen Gerät geändert |
| 422 | Validierungs-/Upload-Fehler (auch: Link mit unzulässigem Schema) |
| 429 | zu viele Fehlversuche — `Retry-After` abwarten |
| 500 | Serverfehler (z. B. korrupte Datendatei) |

## Demo-Modus

Die öffentliche Demo auf GitHub Pages hat keinen PHP-Server. `public/js/app.js` beantwortet dort (`data-demo` an `<html>`) dieselben Actions lokal in `demoFetch()`: `entries` liefert den vorgerenderten Bestand, `verify` akzeptiert das Demo-Passwort `1234`, `reorder` gilt bis zum Neuladen, `live`, `live-settings` und `live-ort` antworten mit erfundenen Werten aus `tools/demo-live.js`, `save`/`delete`/`live-save` werden mit einem Hinweis abgelehnt. **Eine neue Action braucht dort ebenfalls eine Antwort.**
