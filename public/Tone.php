<?php
declare(strict_types=1);

/**
 * Farbton einer Kachel (OKLCH) — die Grundlage der Themes seit 2.0.
 *
 * Kachelbilder sind oft reine Farbflächen („diese Kachel soll rot sein").
 * Roh ins Theme gesetzt sehen #ff0000 oder #ffff00 am Tag grell aus. Statt
 * das Bild zu zeigen, liest Tone nur seinen FARBTON heraus; Helligkeit und
 * Sättigung bestimmt das Theme (CSS: oklch(… var(--h))). So bleibt Rot rot
 * und passt trotzdem zu allen Nachbarn. Echte Fotos werden als solche
 * erkannt (Textur) und weiterhin gezeigt.
 *
 * OKLCH statt HSL, weil gleiche Helligkeit dort für alle Farbtöne wirklich
 * gleich hell aussieht — nur so lässt sich Lesbarkeit je Theme einmal
 * festlegen und gilt dann für jede Kachel.
 */
final class Tone
{
    /** Kantenlänge des Rasters, auf das ein Bild zum Messen verkleinert wird. */
    private const int GRID = 24;

    /** Mittlerer Unterschied benachbarter Rasterpunkte, ab dem es ein Foto ist. */
    private const float PHOTO_TEXTURE = 0.022;

    /**
     * @return array{h:int,k:float,photo:bool}|null h = Farbton 0–359,
     *         k = Farbigkeit 0–1 (0 = grau), photo = Foto statt Farbfläche;
     *         null, wenn das Bild nicht lesbar ist oder GD fehlt
     */
    public static function ofImage(string $path): ?array
    {
        if (!function_exists('imagecreatefromstring')) {
            return null;
        }
        $info = @getimagesize($path);
        if ($info === false || $info[0] * $info[1] > 24_000_000) {
            return null;
        }
        $raw = @file_get_contents($path);
        $src = $raw !== false ? @imagecreatefromstring($raw) : false;
        if ($src === false) {
            return null;
        }
        $n = self::GRID;
        $dst = imagecreatetruecolor($n, $n);
        imagefill($dst, 0, 0, (int)imagecolorallocate($dst, 255, 255, 255));
        imagecopyresampled($dst, $src, 0, 0, 0, 0, $n, $n, imagesx($src), imagesy($src));

        $lab = [];
        for ($y = 0; $y < $n; $y++) {
            for ($x = 0; $x < $n; $x++) {
                $rgb = (int)imagecolorat($dst, $x, $y);
                $lab[$y][$x] = self::oklab(($rgb >> 16 & 255) / 255, ($rgb >> 8 & 255) / 255, ($rgb & 255) / 255);
            }
        }
        $a = $b = $texture = 0.0;
        for ($y = 0; $y < $n; $y++) {
            for ($x = 0; $x < $n; $x++) {
                $a += $lab[$y][$x][1];
                $b += $lab[$y][$x][2];
                $next = $lab[$y][min($x + 1, $n - 1)];
                $down = $lab[min($y + 1, $n - 1)][$x];
                $texture += self::distance($lab[$y][$x], $next) + self::distance($lab[$y][$x], $down);
            }
        }
        $a /= $n * $n;
        $b /= $n * $n;
        $texture /= 2 * $n * $n;

        return [
            'h' => self::hue($a, $b),
            'k' => round(min(1.0, hypot($a, $b) / 0.12), 2),
            'photo' => $texture > self::PHOTO_TEXTURE,
        ];
    }

    /** Farbton einer Kategorie (HSL-Hue aus Category::hue()) als OKLCH-Farbton. */
    public static function ofHue(int $hslHue): int
    {
        // hsl(h, 80 %, 50 %) → RGB
        $f = static function (float $n) use ($hslHue): float {
            $k = fmod($n + $hslHue / 30, 12);
            return 0.5 - 0.4 * max(-1, min($k - 3, 9 - $k, 1));
        };
        [, $a, $b] = self::oklab($f(0), $f(8), $f(4));
        return self::hue($a, $b);
    }

    private static function hue(float $a, float $b): int
    {
        return ((int)round(rad2deg(atan2($b, $a))) + 360) % 360;
    }

    /** @param array{0:float,1:float,2:float} $p @param array{0:float,1:float,2:float} $q */
    private static function distance(array $p, array $q): float
    {
        return sqrt(($p[0] - $q[0]) ** 2 + ($p[1] - $q[1]) ** 2 + ($p[2] - $q[2]) ** 2);
    }

    /** sRGB (0–1) → OKLab. @return array{0:float,1:float,2:float} */
    private static function oklab(float $r, float $g, float $b): array
    {
        $lin = static fn(float $c): float => $c <= 0.04045 ? $c / 12.92 : (($c + 0.055) / 1.055) ** 2.4;
        [$r, $g, $b] = [$lin($r), $lin($g), $lin($b)];
        $l = (0.4122214708 * $r + 0.5363325363 * $g + 0.0514459929 * $b) ** (1 / 3);
        $m = (0.2119034982 * $r + 0.6806995451 * $g + 0.1073969566 * $b) ** (1 / 3);
        $s = (0.0883024619 * $r + 0.2817188376 * $g + 0.6299787005 * $b) ** (1 / 3);
        return [
            0.2104542553 * $l + 0.7936177850 * $m - 0.0040720468 * $s,
            1.9779984951 * $l - 2.4285922050 * $m + 0.4505937099 * $s,
            0.0259040371 * $l + 0.7827717662 * $m - 0.8086757660 * $s,
        ];
    }
}
