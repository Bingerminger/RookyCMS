<?php
declare(strict_types=1);

/**
 * Kategorie-Enum.
 * Stellt sicher, dass nur definierte Kategorien gespeichert/gefiltert werden.
 */
enum Category: string
{
    case All      = 'all';
    case News     = 'news';
    case Alarm    = 'alarm';
    case Wetter   = 'wetter';
    case Links    = 'links';
    case Internal = 'internal';
    case Events   = 'events';

    public function label(): string
    {
        return match ($this) {
            self::All      => 'Alle',
            self::News     => 'Neuigkeiten',
            self::Alarm    => 'Alarme',
            self::Wetter   => 'Wetter',
            self::Links    => 'Links',
            self::Internal => 'Intern',
            self::Events   => 'Veranstaltungen',
        };
    }

    /**
     * Eigene Grafik der Kategorie: Inhalt eines <symbol> auf dem 24er-Raster,
     * Strich 1,5 px mit runden Enden, getönte Fläche in Klasse „f" — dieselbe
     * Hand wie die Grafiken im Energietracker. Farben setzt das CSS.
     */
    public function drawing(): string
    {
        $d = match ($this) {
            self::All      => ['M5.5 4h4a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 9.5 13h-4A1.5 1.5 0 0 1 4 11.5v-6A1.5 1.5 0 0 1 5.5 4z', 'M14.5 4h4A1.5 1.5 0 0 1 20 5.5v2A1.5 1.5 0 0 1 18.5 9h-4A1.5 1.5 0 0 1 13 7.5v-2A1.5 1.5 0 0 1 14.5 4zM14.5 11h4a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5v-6a1.5 1.5 0 0 1 1.5-1.5zM5.5 15h4a1.5 1.5 0 0 1 1.5 1.5v2A1.5 1.5 0 0 1 9.5 20h-4A1.5 1.5 0 0 1 4 18.5v-2A1.5 1.5 0 0 1 5.5 15z'],
            self::News     => ['M4 5.5h12v14H6a2 2 0 0 1-2-2z', 'M16 9.5h4v8a2 2 0 0 1-4 0M18 19.5H6M7 9h6M7 12.5h6M7 16h3.5'],
            self::Alarm    => ['M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z', 'M10 21.3h4M12 5V2.8'],
            self::Wetter   => ['M7.5 19.5a4 4 0 0 1-.4-8 5.5 5.5 0 0 1 10.5 1.6 3.3 3.3 0 0 1-.6 6.4z', 'M14 5V3M18.7 7l1.4-1.4M20.5 11.5h1.8M9.6 5.7l-.9-1.7'],
            self::Links    => ['M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z', 'M15.8 8.2l-2.3 5.3-5.3 2.3 2.3-5.3z'],
            self::Internal => ['M5.5 10.2 12 4.3l6.5 5.9v10.3h-13z', 'M3 12.4l9-8.6 9 8.6M10 20.5v-6h4v6'],
            self::Events   => ['M3.5 7.5h17v3a2 2 0 0 0 0 4v3h-17v-3a2 2 0 0 0 0-4z', 'M14.5 8v1.5M14.5 11.5v1.5M14.5 15v1.5'],
        };
        return '<path class="f" d="' . $d[0] . '"/><path d="' . $d[0] . $d[1] . '"/>';
    }

    /** Akzent-Farbton als HSL-Hue (0–360) — wird im CSS für badge-tints verwendet. */
    public function hue(): int
    {
        return match ($this) {
            self::All      => 220,
            self::News     => 200,
            self::Alarm    => 0,
            self::Wetter   => 190,
            self::Links    => 270,
            self::Internal => 150,
            self::Events   => 35,
        };
    }

    /** Derselbe Farbton in OKLCH — die Themes seit 2.0 rechnen damit (siehe Tone). */
    public function tone(): int
    {
        return Tone::ofHue($this->hue());
    }

    public static function tryFromOrAll(?string $value): self
    {
        return self::tryFrom($value ?? '') ?? self::All;
    }

    /** Reihenfolge für die Filterleiste (ohne "all"). */
    public static function selectable(): array
    {
        return [
            self::News,
            self::Alarm,
            self::Wetter,
            self::Events,
            self::Internal,
            self::Links,
        ];
    }
}
