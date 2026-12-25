# Credits & Hinweise zu Drittanbietern

RookyCMS selbst — PHP, JavaScript, CSS, Dokumentation und Demo-Daten — ist für
dieses Projekt geschrieben und steht unter der
[GNU AGPL v3.0 oder neuer](LICENSE). Versionen bis 1.1.0 sind unter der
MIT-Lizenz erschienen und bleiben unter ihr erhältlich.

## Mitgeliefert

RookyCMS bindet keine Bibliotheken, Frameworks oder Icon-Sätze ein. Von
Dritten stammt eine Schrift:

- **DM Sans** (`public/fonts/dm-sans.woff2`), Copyright 2014 The DM Sans Project
  Authors, unter der [SIL Open Font License 1.1](public/fonts/OFL.txt). Die Stile
  Energie und Prisma sowie die Standby-Uhr nutzen sie; sie liegt bei und wird nie von
  fremden Servern geladen. Sonst gelten die Systemschriften des Geräts.
- **Icons, Logo und Himmel:** eigene Zeichnungen in `public/Category.php`,
  `public/index.php`, `public/js/app.js` und `public/js/himmel.js`.
- **Demo-Bilder** (`demo-data/uploads/`): für das Projekt erzeugte Farbflächen,
  Verläufe und Muster.

## Dienste zur Laufzeit

Ab Werk keine. Erst wenn du die Live-Daten einschaltest, fragt dein Server bei
diesen Stellen nach — jeweils nur, wenn eine Kachel darauf verweist oder du es
einrichtest:

| Dienst | wofür | Bedingungen |
|---|---|---|
| [Open-Meteo](https://open-meteo.com/) | Wetter, Ortssuche | Daten unter [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), freier Zugang für nichtkommerzielle Nutzung; im Lagezentrum genannt |
| [warnung.bund.de](https://warnung.bund.de/) (BBK) | Warnungen für deinen Kreis | amtliche Meldungen |
| [NOAA SWPC](https://www.swpc.noaa.gov/) | Kp-Index | gemeinfrei (US-Behörde) |
| öffentliche Statusseiten | Zustand der Dienste, die du verlinkst | jeweiliger Anbieter |

Was dabei übertragen wird, steht in [docs/SECURITY.md](docs/SECURITY.md#live-daten-seit-20).
Die Links in den Kacheln öffnet weiterhin erst dein Browser, wenn du sie anklickst.

## Vorbilder der Stile

Die Stile sind eigene Entwürfe. **Energie** folgt der Gestaltung des
[Energietrackers](https://github.com/Bingerminger/energietracker), eines
Schwesterprojekts desselben Autors: Farbwelt, Schrift und Strichführung der
Grafiken. Der Herzschlag-Balken im Kachelfuß folgt der Darstellung in
[Uptime Kuma](https://github.com/louislam/uptime-kuma); Code oder Grafiken sind
von dort nicht übernommen. Zu den Namen siehe [TRADEMARKS.md](TRADEMARKS.md).
