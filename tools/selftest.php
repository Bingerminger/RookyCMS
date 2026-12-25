<?php
declare(strict_types=1);

/**
 * RookyCMS — Selbsttest ohne Abhängigkeiten.
 *
 *   php tools/selftest.php
 *
 * Bindet die Zusagen aus README/docs an echte Prüfungen: XSS-sichere
 * Markdown-Pipeline, Zeilenenden, Link-Schemata, Persistenz (Seed, Lock,
 * Normalisierung, korrupte Datei), die HTTP-API samt Passwort-Drosselung
 * und die Release-Stempel (VERSION ↔ CHANGELOG). Die API läuft dafür in
 * einer Wegwerf-Kopie unter `php -S` — die echte Instanz bleibt unberührt.
 *
 * Exit-Code 0 = alles grün. Läuft auch in der CI (.github/workflows/ci.yml).
 */

// Nur Kommandozeile: liegt das Projekt komplett im Web-Pfad (NAS), darf
// niemand den Test samt Testserver per URL anstoßen.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$root = dirname(__DIR__);
require $root . '/public/CmsManager.php';
require $root . '/public/Tone.php';
require $root . '/public/Live.php';
require $root . '/public/Category.php';
require $root . '/public/Size.php';

$fails = 0;
$count = 0;
function check(string $name, bool $ok, string $detail = ''): void
{
    global $fails, $count;
    $count++;
    if (!$ok) {
        $fails++;
    }
    echo ($ok ? '  ok   ' : '  FAIL ') . $name . ($ok || $detail === '' ? '' : " — {$detail}") . "\n";
}

function rrmdir(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($it as $f) {
        $f->isDir() ? rmdir($f->getPathname()) : unlink($f->getPathname());
    }
    rmdir($dir);
}

function rcopy(string $from, string $to, array $skip = []): void
{
    @mkdir($to, 0755, true);
    foreach (scandir($from) ?: [] as $name) {
        if ($name === '.' || $name === '..' || in_array($name, $skip, true)) {
            continue;
        }
        is_dir("$from/$name") ? rcopy("$from/$name", "$to/$name") : copy("$from/$name", "$to/$name");
    }
}

// ---------------------------------------------------------------------------
echo "Markdown & Links\n";

$md = CmsManager::parseMarkdown(...);
check('Text wird escaped', !str_contains($md('<img src=x onerror=alert(1)>'), '<img'));
foreach ([
    'javascript:alert`1`', 'JavaScript:alert`1`', "java\tscript:alert`1`", ' javascript:x',
    'data:text/html;base64,PHNjcmlwdD4=', 'vbscript:msgbox', 'file:///etc/passwd',
] as $evil) {
    $html = $md("[klick]($evil)");
    check('kein href für ' . json_encode($evil), !str_contains($html, 'href') && str_contains($html, 'klick'), $html);
}
check('https-Link bleibt', str_contains($md('[a](https://example.com/x?y=1&z=2)'), 'href="https://example.com/x?y=1&amp;z=2"'));
check('relativer Link bleibt', str_contains($md('[a](/status#oben)'), 'href="/status#oben"'));
check('Link öffnet mit noopener', str_contains($md('[a](https://example.com)'), 'target="_blank" rel="noopener"'));
check('URL kann Attribut nicht verlassen', !str_contains($md('[a](https://x.de/"onmouseover="alert(1))'), '"onmouseover'));

$crlf = $md("# Titel\r\n\r\nErster Absatz\r\nzweite Zeile\r\n\r\n- a\r\n- b");
check('CRLF: Absatz und Zeilenumbruch', str_contains($crlf, "<p>Erster Absatz<br />\nzweite Zeile</p>"), $crlf);
check('CRLF: kein \r im HTML', !str_contains($crlf, "\r"));
check('CRLF: Liste', str_contains($crlf, '<ul class="md-list"><li>a</li>'));
$under = $md("# Kopf\nZeile eins\nZeile zwei");
check('Text direkt unter Überschrift behält Umbrüche', $under === "<h1>Kopf</h1>\n<p>Zeile eins<br />\nZeile zwei</p>", $under);
$after = $md("- a\n- b\nText danach");
check('Text direkt nach Liste wird Absatz', str_ends_with($after, "</ul>\n<p>Text danach</p>"), $after);
check('Fett/Kursiv/Code/Strike', $md('**f** *k* `c` ~~s~~') === '<p><strong>f</strong> <em>k</em> <code>c</code> <del>s</del></p>');
$nul = $md("a \x00LINK7\x00 b [x](https://e.de)");
check('NUL-Platzhalter aus dem Text sind wirkungslos', str_contains($nul, 'LINK7') && str_contains($nul, 'href="https://e.de"'), $nul);
check('stripMarkdown liefert Klartext', CmsManager::stripMarkdown("**fett** [Link](https://e.de)\r\n- a") === "fett Link\n• a");

foreach (['https://e.de' => true, 'http://192.0.2.1:8080/' => true, 'mailto:a@b.de' => true, 'tel:+49' => true,
          'smb://nas/share' => true, '#anker' => true, 'seite.html' => true, '' => false,
          'javascript:x' => false, 'data:,x' => false, "\x01javascript:x" => false] as $url => $want) {
    check('isSafeUrl(' . json_encode((string)$url) . ') = ' . ($want ? 'ja' : 'nein'), CmsManager::isSafeUrl((string)$url) === $want);
}

// ---------------------------------------------------------------------------
echo "Persistenz\n";

$tmp = sys_get_temp_dir() . '/rookycms-selftest-' . bin2hex(random_bytes(4));
mkdir($tmp);
register_shutdown_function(static function () use ($tmp): void { rrmdir($tmp); });

$cms = new CmsManager("$tmp/data/entries.json", "$tmp/uploads/", $root . '/demo-data');
$demoCount = count(json_decode((string)file_get_contents($root . '/demo-data/entries.json'), true));
check("Erststart übernimmt die Demo-Daten ($demoCount Kacheln)", count($cms->getEntries()) === $demoCount);
check('Demo-Bilder liegen in uploads/', count(glob("$tmp/uploads/*") ?: []) === count(glob($root . '/demo-data/uploads/*') ?: []));

$r = $cms->addEntry(['title' => '  Neu ', 'text' => "a\r\nb", 'category' => 'quatsch', 'size' => 'riesig', 'tags' => [' x ', '']]);
$e = $cms->getEntry($r['id']);
check('neue ID: 8 Hex-Zeichen', (bool)preg_match('/^[0-9a-f]{8}$/', $r['id']));
check('Eintrag normalisiert (Trim, LF, Enum-Fallbacks, Tags)', $e !== null && $e['title'] === 'Neu' && $e['text'] === "a\nb"
    && $e['category'] === 'all' && $e['size'] === 'normal' && $e['tags'] === ['x']);
check('order lückenlos 0..n', array_column($cms->getEntries(), 'order') === range(0, $demoCount));

$ids = array_column($cms->getEntries(), 'id');
$cms->reorderEntries([$r['id'], 'gibt-es-nicht']);
$after = array_column($cms->getEntries(), 'id');
check('Reorder: genannte zuerst, Rest bleibt erhalten', $after[0] === $r['id'] && count($after) === count($ids) && !in_array('gibt-es-nicht', $after, true));

check('Update unbekannter ID scheitert', $cms->updateEntry('ffffffff', ['title' => 'x'])['success'] === false);
check('Delete', $cms->deleteEntry($r['id']) && $cms->getEntry($r['id']) === null);
check('Client-Daten tragen html/plain/href', isset($cms->getEntriesForClient()[0]['html'], $cms->getEntriesForClient()[0]['plain'])
    && array_key_exists('href', $cms->getEntriesForClient()[0]));
check('Backup angelegt, höchstens eins je 5 Minuten', count(glob("$tmp/data/backups/entries-[0-9]*.json") ?: []) === 1);

$k = $cms->addEntry(['title' => 'Konflikt'])['id'];
$stand = $cms->getEntry($k)['created_at'];
check('Speichern mit bekanntem Stand geht', $cms->updateEntry($k, ['title' => 'A'], basis: $stand)['success'] === true);
$c = $cms->updateEntry($k, ['title' => 'B'], basis: '2000-01-01 00:00:00');
check('Speichern mit veraltetem Stand wird abgelehnt', $c['success'] === false && isset($c['basis']) && $cms->getEntry($k)['title'] === 'A');
$cms->deleteEntry($k);

$v1 = $cms->getVersion();
$cms->addEntry(['title' => 'Version']);
check('Version ändert sich mit dem Inhalt', $cms->getVersion() !== $v1);

file_put_contents("$tmp/data/entries.json", '[{"title": kaputt');
try {
    $cms->getEntries();
    check('korrupte Datei wirft Exception', false);
} catch (RuntimeException) {
    check('korrupte Datei wirft Exception', true);
}
check('korrupte Datei bleibt unangetastet', file_get_contents("$tmp/data/entries.json") === '[{"title": kaputt');

$wirft = static function () use ($cms): bool {
    try {
        $cms->getEntries();
        return false;
    } catch (RuntimeException) {
        return true;
    }
};
file_put_contents("$tmp/data/entries.json", '');
check('leere Datei (0 Byte) gilt als Schaden, nicht als leerer Bestand', $wirft());
unlink("$tmp/data/entries.json");
check('fehlende Datei bei vorhandenen Backups gilt als Schaden', $wirft());
new CmsManager("$tmp/data/entries.json", "$tmp/uploads/", $root . '/demo-data');
check('… und die Demo legt sich nicht darüber', !is_file("$tmp/data/entries.json"));

file_put_contents("$tmp/data/entries.json", '[{"title":"alt","text":"t","order":0}]');
$migrated = $cms->getEntries();
check('Alt-Daten ohne ID werden migriert', ($migrated[0]['id'] ?? '') !== '' && glob("$tmp/data/backups/entries-pre-migration-*.json"));

file_put_contents("$tmp/data/entries.json", '[{"id":"aaaaaaaa","title":"1","order":0},{"id":"aaaaaaaa","title":"2","order":1}]');
$doppelt = $cms->getEntries();
check('doppelte IDs werden getrennt, keine Kachel geht verloren', count($doppelt) === 2 && $doppelt[0]['id'] !== $doppelt[1]['id']);

// ---------------------------------------------------------------------------
echo "Farbton der Kacheln\n";

if (function_exists('imagecreatetruecolor')) {
    $bild = static function (callable $farbe) use ($tmp): string {
        $img = imagecreatetruecolor(96, 96);
        for ($y = 0; $y < 96; $y++) {
            for ($x = 0; $x < 96; $x++) {
                imagesetpixel($img, $x, $y, imagecolorallocate($img, ...$farbe($x, $y)));
            }
        }
        imagepng($img, "$tmp/ton.png");
        return "$tmp/ton.png";
    };
    $rot = Tone::ofImage($bild(static fn() => [255, 0, 0]));
    check('rote Fläche: Farbton Rot, kein Foto', $rot !== null && abs($rot['h'] - 29) <= 2 && $rot['photo'] === false, json_encode($rot));
    $grau = Tone::ofImage($bild(static fn() => [128, 128, 128]));
    check('graue Fläche: farblos', $grau !== null && $grau['k'] < 0.05, json_encode($grau));
    $foto = Tone::ofImage($bild(static fn($x, $y) => ((intdiv($x, 8) + intdiv($y, 8)) % 2) ? [240, 230, 200] : [30, 60, 40]));
    check('strukturiertes Bild wird als Foto erkannt', ($foto['photo'] ?? false) === true, json_encode($foto));
} else {
    echo "  --   GD fehlt: Farbton-Messung übersprungen\n";
}
check('unlesbares Bild: kein Farbton, kein Fehler', Tone::ofImage($root . '/VERSION') === null);

// ---------------------------------------------------------------------------
echo "Live-Daten (ohne Netz)\n";

foreach (['http://192.168.0.5/' => true, 'http://10.1.2.3:81/' => true, 'http://127.0.0.1/' => true, 'http://169.254.169.254/latest' => true,
          'http://[::1]/' => true, 'http://nas/' => true, 'https://nas.internal/' => true, 'http://fritz.box/' => true, 'http://pi.fritz.box/' => true, 'https://notfritz.box/' => false,
          'https://example.com/' => false, 'https://8.8.8.8/' => false] as $url => $want) {
    check('isLocal(' . $url . ') = ' . ($want ? 'ja' : 'nein'), Live::isLocal($url) === $want);
}
$a = 'https://new.example.com/api/v2/status.json';
foreach (['https://www.example.com/api/v2/status.json' => true, 'https://www.example.com:443/api/v2/status.json' => true,
          'http://www.example.com/api/v2/status.json' => false, 'https://www.example.org/api/v2/status.json' => false,
          'https://www.example.com:8443/api/v2/status.json' => false, 'https://www.example.com/anders' => false,
          'https://x@www.example.com/api/v2/status.json' => false] as $to => $want) {
    check('Weiterleitung nach ' . $to . ': ' . ($want ? 'folgen' : 'verwerfen'), Live::isSameSite($a, $to) === $want);
}

mkdir("$tmp/live");
$live = new Live("$tmp/live");
$kacheln = [[
    'title' => '🚦 Monitoring', 'href' => 'http://192.168.0.5:3001/status/haus',
    'html' => CmsManager::parseMarkdown('[Hier](https://nas.internal/app?licht=aus#x) [Wolke](https://status.example.com/) [Video](https://example.com/)'),
]];
check('Live-Daten sind ab Werk aus', $live->settings()['on'] === false && $live->report($kacheln) === ['on' => false, 'ort' => ['name' => '', 'lat' => 51.16, 'lon' => 10.45]]);
$links = Live::links($kacheln);
check('Links: „Hier“ heißt wie die Kachel, Emoji entfernt', ($links['https://nas.internal/app?licht=aus#x'] ?? '') === 'Monitoring' && ($links['https://status.example.com/'] ?? '') === 'Wolke');
$alleZiele = static fn(array $src): array => array_merge(...array_values(array_map(static fn($q) => array_column($q['req'], 'url'), $src)) ?: [[]]);
$s = $live->settings();
check('interne Adressen ohne Freigabe werden nicht abgefragt', $alleZiele($live->sources($links, $s)) === ['https://status.example.com/api/v2/status.json']);
$ziele = $alleZiele($live->sources($links, ['hosts' => ['nas.internal', '192.168.0.5:3001']] + $s));
check('mit Freigabe: Kuma-Schnittstelle, und die Seite ohne Query und Anker', in_array('http://192.168.0.5:3001/api/status-page/haus', $ziele, true) && in_array('https://nas.internal/app', $ziele, true) && !preg_grep('/licht/', $ziele), implode(' ', $ziele));
$live->save(['on' => true, 'lat' => '51,34', 'lon' => '12,37', 'hosts' => ['nas.internal', '192.168.0.99']], $kacheln);
check('freigeben lassen sich nur Adressen aus den Kacheln', $live->settings()['hosts'] === ['nas.internal'] && $live->settings()['ort']['lat'] === 51.34);
foreach ([['lat' => '91', 'lon' => '0'], ['lat' => 'x', 'lon' => '0'], ['lat' => '1', 'lon' => '1', 'region' => '123']] as $bad) {
    try {
        $live->save($bad, $kacheln);
        $ok = false;
    } catch (InvalidArgumentException) {
        $ok = true;
    }
    check('ungültige Angabe abgelehnt: ' . json_encode($bad), $ok);
}

$ohneCurl = (string)shell_exec(escapeshellarg(PHP_BINARY) . ' -d disable_functions=curl_multi_init -r ' . escapeshellarg(
    'require ' . var_export($root . '/public/Live.php', true) . '; $l = new Live(' . var_export("$tmp/live", true) . ');'
    . 'echo json_encode($l->report([])["on"]); try { $l->save(["on" => true, "lat" => 1, "lon" => 1], []); echo " gespeichert"; } catch (InvalidArgumentException) { echo " abgelehnt"; }'
));
check('ohne curl: ausgeschaltet statt Fehlalarm, Einschalten abgelehnt', $ohneCurl === 'false abgelehnt', $ohneCurl);

$antwort = static fn(mixed $body, int $code = 200): array => ['code' => $code, 'ms' => 1.0, 'body' => is_string($body) ? $body : (string)json_encode($body)];
$lies = static fn(string $art, mixed $body, int $code = 200): ?array => Live::read($art, ['d' => $antwort($body, $code)]);
$kumaDaten = static fn(int $zuletzt): ?array => Live::read('kuma', [
    'seite' => $antwort(['config' => ['title' => 'Haus'], 'publicGroupList' => [['monitorList' => [['id' => 1, 'name' => '<b>NAS</b>'], ['id' => 2, 'name' => 'Drucker']]]]]),
    'beats' => $antwort(['heartbeatList' => ['1' => [['status' => 1, 'ping' => 2], ['status' => 1, 'ping' => 3]], '2' => [['status' => 1, 'ping' => 9], ['status' => $zuletzt, 'ping' => null]]], 'uptimeList' => ['1_24' => 1, '2_24' => 0.5]]),
]);
$kuma = $kumaDaten(0);
check('Uptime Kuma: Dienste, Verfügbarkeit, Herzschlag, Namen ohne HTML', $kuma !== null && array_column($kuma['dienste'], 'name') === ['NAS', 'Drucker']
    && array_column($kuma['dienste'], 's') === ['ok', 'down'] && $kuma['dienste'][1]['up'] === 50.0 && $kuma['dienste'][1]['beats'] === '10', json_encode($kuma));
foreach (['none' => 'ok', 'minor' => 'warn', 'critical' => 'down', 'neu' => 'unknown'] as $ind => $want) {
    check("Statuspage $ind → $want", ($lies('statuspage', ['status' => ['indicator' => $ind]])['s'] ?? '') === $want);
}
check('Google: nur offene Störungen zählen', $lies('google', [['end' => '2020', 'status_impact' => 'SERVICE_OUTAGE']])['s'] === 'ok' && $lies('google', [['status_impact' => 'SERVICE_OUTAGE']])['s'] === 'down');
check('Apple: laufendes Ereignis = gestört', $lies('apple', ['services' => [['serviceName' => 'iCloud', 'events' => [['eventStatus' => 'ongoing']]]]])['s'] === 'warn');
check('Azure: leerer Feed = in Betrieb, HTML = unlesbar', $lies('azure', '<rss><channel></channel></rss>')['s'] === 'ok' && $lies('azure', '<html>') === null);
$nina = $lies('nina', [['payload' => ['data' => ['severity' => 'Minor', 'headline' => 'Frost']]], ['payload' => ['data' => ['severity' => 'Severe']], 'i18nTitle' => ['de' => 'Sturm']], ['payload' => ['data' => ['msgType' => 'Cancel', 'headline' => 'weg']]]]);
check('Warnungen: schwerste zuerst, aufgehobene fehlen', array_column($nina ?? [], 'titel') === ['Sturm', 'Frost']);
check('Kp-Index: letzter vergangener Wert', ($lies('kp', [['time_tag' => '2020-01-01 00:00:00', 'kp' => 6.33], ['time_tag' => '2999-01-01 00:00:00', 'kp' => 1]])['jetzt'] ?? 0) === 6.3);
check('Wetter: Temperatur und Text', ($lies('wetter', ['current' => ['temperature_2m' => -1.5, 'weather_code' => 71]])['text'] ?? '') === 'leichter Schneefall');
check('kaputte oder fremde Antworten ergeben „unbekannt“ statt Fehler', $lies('statuspage', 'kein json') === null && $lies('statuspage', '"x"') === null
    && $lies('statuspage', ['status' => 'x']) === null && $lies('google', [1, 'x'])['s'] === 'ok' && $lies('statuspage', [], 503) === null);

$src = ['k' => ['art' => 'kuma', 'ttl' => 50, 'req' => [], 'urls' => ['http://192.168.0.5:3001/status/haus']], 'i' => ['art' => 'intern', 'ttl' => 50, 'req' => [], 'urls' => ['https://nas.internal/app']],
        'e' => ['art' => 'statuspage', 'ttl' => 180, 'req' => [], 'urls' => ['https://status.example.com/']]];
$namen = ['http://192.168.0.5:3001/status/haus' => 'Kuma', 'https://nas.internal/app' => 'App', 'https://status.example.com/' => 'Wolke'];
$jetzt = time();
$lage = static fn(int $zuletzt, int $fehl, string $draussen, int $alter = 0): array => Live::assemble($namen, $src, [
    'k' => ['t' => $jetzt, 'gut' => $jetzt, 'n' => 0, 'd' => $kumaDaten($zuletzt)],
    'i' => ['t' => $jetzt, 'gut' => $jetzt - 60, 'n' => $fehl, 'd' => ['code' => 200, 'ms' => 4.0]],
    'e' => ['t' => $jetzt, 'gut' => $jetzt - $alter, 'n' => 0, 'd' => ['s' => $draussen, 'text' => 'x']],
], $s);
check('alles in Ordnung → grün', $lage(1, 0, 'ok')['lage']['s'] === 'ok');
check('Dienst im Haus aus → rot, mit Namen', $lage(0, 0, 'ok')['lage'] === ['s' => 'down', 'text' => '1 Störung', 'satz' => 'Gestört: Drucker']);
check('ein einzelner Fehlversuch ist noch keine Störung', $lage(1, 1, 'ok')['lage']['s'] === 'ok');
check('zwei Fehlversuche in Folge sind eine', $lage(1, 2, 'ok')['lage']['s'] === 'down' && $lage(1, 2, 'ok')['links']['https://nas.internal/app']['s'] === 'down');
check('Störung draußen färbt höchstens gelb', $lage(1, 0, 'down')['lage']['s'] === 'warn');
check('veralteter Stand wird nicht mehr gezeigt', !isset($lage(1, 0, 'ok', 86400)['links']['https://status.example.com/']));

// ---------------------------------------------------------------------------
echo "HTTP-API (php -S, Wegwerf-Kopie)\n";

$app = "$tmp/app";
rcopy($root . '/public', "$app/public", ['config.php', 'data', 'uploads', 'backup', '.DS_Store']);
rcopy($root . '/demo-data', "$app/demo-data");
copy($root . '/VERSION', "$app/VERSION");
file_put_contents("$app/public/config.php", "<?php\nconst ADMIN_PASSWORD = 'test-pw';\nconst AUTO_REFRESH_SECONDS = 60;\nconst SITE_TITLE = 'Selbsttest';\n");

$port = random_int(20000, 45000);
$proc = proc_open([PHP_BINARY, '-S', "127.0.0.1:$port", '-t', "$app/public"], [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes);
register_shutdown_function(static function () use ($proc): void { proc_terminate($proc); });
$base = "http://127.0.0.1:$port";

/** @return array{0:int,1:string,2:array<string>} Status, Body, Header */
function http(string $url, ?array $post = null, array $headers = [], ?array $file = null): array
{
    $opts = ['http' => ['ignore_errors' => true, 'timeout' => 5, 'method' => $post === null ? 'GET' : 'POST']];
    if ($file !== null) { // [Dateiname, Inhalt] als Feld „image“
        $grenze = 'grenze' . bin2hex(random_bytes(8));
        $body = '';
        foreach ($post ?? [] as $k => $v) {
            $body .= "--$grenze\r\nContent-Disposition: form-data; name=\"$k\"\r\n\r\n$v\r\n";
        }
        $body .= "--$grenze\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{$file[0]}\"\r\nContent-Type: image/png\r\n\r\n{$file[1]}\r\n--$grenze--\r\n";
        $headers[] = "Content-Type: multipart/form-data; boundary=$grenze";
        $opts['http']['content'] = $body;
    } elseif ($post !== null) {
        $headers[] = 'Content-Type: application/x-www-form-urlencoded';
        $opts['http']['content'] = http_build_query($post);
    }
    $opts['http']['header'] = implode("\r\n", $headers);
    $body = @file_get_contents($url, false, stream_context_create($opts));
    $hdr = $http_response_header ?? [];
    preg_match('/\s(\d{3})\s/', $hdr[0] ?? '', $m);
    return [(int)($m[1] ?? 0), (string)$body, $hdr];
}

for ($i = 0; $i < 50 && http("$base/api.php?action=entries")[0] !== 200; $i++) {
    usleep(100_000);
}

[$st, $body] = http("$base/api.php?action=entries");
$j = json_decode($body, true);
check('entries: 200 + Demo-Bestand', $st === 200 && count($j['entries'] ?? []) === $demoCount, "Status $st");
[$st, $body] = http("$base/api.php?action=entries&since=" . urlencode($j['version'] ?? ''));
check('entries mit unveränderter Version: changed=false ohne Einträge', $st === 200 && str_contains($body, '"changed":false') && !str_contains($body, '"entries"'));

$auth = ['X-Auth-Password: test-pw'];
[$st] = http("$base/api.php?action=save", ['title' => 'x']);
check('save ohne Passwort: 401', $st === 401, "Status $st");
[$st] = http("$base/api.php?action=save", ['title' => 'x', 'link' => 'javascript:alert(1)'], $auth);
check('save mit javascript:-Link: 422', $st === 422, "Status $st");
[$st] = http("$base/api.php?action=save", ['title' => 'x', 'category[]' => 'a', 'tags[]' => 'b'], $auth);
check('Array-Parameter: kein 500', $st === 200, "Status $st");
[$st, $body] = http("$base/api.php?action=save", ['title' => '<!--<script>', 'text' => "Zeile 1\r\nZeile 2"], $auth);
$saved = json_decode($body, true);
$new = array_values(array_filter($saved['entries'] ?? [], static fn($e) => $e['id'] === ($saved['id'] ?? '')))[0] ?? [];
check('save mit Passwort: 200 + kompletter Zustand', $st === 200 && count($saved['entries'] ?? []) === $demoCount + 2);
check('gespeicherter Text hat LF-Zeilenenden', ($new['text'] ?? '') === "Zeile 1\nZeile 2");

[$st, $page] = http("$base/");
$release = trim((string)file_get_contents($root . '/VERSION'));
check('Seite: 200 + Versionskennung', $st === 200 && str_contains($page, "content=\"RookyCMS $release\""), "Status $st");
$hexed = substr((string)json_encode('<!--<script>', JSON_HEX_TAG), 1, -1); // die \u-Escape-Form
check('Kachelinhalt kann den Script-Block nicht aufbrechen', !str_contains($page, '<!--<script>') && str_contains($page, $hexed),
    'roh: ' . (int)str_contains($page, '<!--<script>') . ', escaped: ' . (int)str_contains($page, $hexed));
check('nosniff-Header', in_array('X-Content-Type-Options: nosniff', http("$base/api.php?action=entries")[2], true));

[$st] = http("$base/api.php?action=delete", ['id' => $saved['id'] ?? ''], $auth);
check('delete: 200', $st === 200, "Status $st");
[$st] = http("$base/api.php?action=reorder", ['order' => '[1,2]'], $auth);
check('reorder mit Nicht-Strings: 422', $st === 422, "Status $st");
[$st] = http("$base/api.php?action=entries", ['x' => 1]);
[$st2] = http("$base/api.php?action=save");
check('falsche Methode: 405', $st2 === 405, "Status $st2");

[$st] = http("$base/api.php?action=entries&since[]=x");
check('entries mit Array-Version: 200 statt Warnung', $st === 200, "Status $st");

// Bild-Upload: Inhalt entscheidet, nicht Name oder gemeldeter Typ
$png = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
$bildVon = static function (string $body): ?string {
    $d = json_decode($body, true);
    return array_column($d['entries'] ?? [], 'image', 'id')[$d['id'] ?? ''] ?? null;
};
[$st, $body] = http("$base/api.php?action=save", ['title' => 'Bild'], $auth, ['../../böse.php', $png]);
$name = $bildVon($body);
check('Upload: Bild angenommen, Dateiname selbst vergeben', $st === 200 && $name !== null && preg_match('/^[\w.-]+\.png$/', $name) && is_file("$app/public/uploads/$name"), "Status $st, " . json_encode($name));
$mitBild = json_decode($body, true)['id'] ?? '';
$vorher = count(glob("$app/public/uploads/*") ?: []);
[$st] = http("$base/api.php?action=save", ['title' => 'Kein Bild'], $auth, ['foto.png', '<?php echo 1;']);
check('Upload: PHP-Code als „foto.png“ abgelehnt', $st === 422 && count(glob("$app/public/uploads/*") ?: []) === $vorher, "Status $st");
if (function_exists('imagecreatetruecolor')) {
    ob_start();
    imagepng(imagecreatetruecolor(3000, 600));
    [$st, $body] = http("$base/api.php?action=save", ['id' => $mitBild, 'title' => 'Bild'], $auth, ['gross.png', (string)ob_get_clean()]);
    $neu = $bildVon($body);
    $dim = $neu !== null ? getimagesize("$app/public/uploads/$neu") : [0, 0];
    check('Upload: großes Bild auf 1600 px verkleinert, altes gelöscht', $st === 200 && $dim[0] === 1600 && $dim[1] === 320 && !is_file("$app/public/uploads/$name"), "Status $st, {$dim[0]}×{$dim[1]}");
}
[$st, $body] = http("$base/api.php?action=save", ['id' => $mitBild, 'title' => 'zu spät', 'basis' => '2000-01-01 00:00:00'], $auth);
check('save mit veraltetem Stand: 409 + aktueller Stand', $st === 409 && isset(json_decode($body, true)['basis']), "Status $st");

// Live-Daten: ab Werk aus, einrichten nur mit Passwort
[$st, $body] = http("$base/api.php?action=live");
check('live: 200, ab Werk ausgeschaltet', $st === 200 && (json_decode($body, true)['on'] ?? null) === false && !is_file("$app/public/data/live-cache.json"));
foreach (['live-settings', 'live-save', 'live-ort'] as $act) {
    [$st] = http("$base/api.php?action=$act");
    [$st2] = http("$base/api.php?action=$act", ['lat' => 1, 'lon' => 1]);
    check("$act: GET 405, ohne Passwort 401", $st === 405 && $st2 === 401, "$st/$st2");
}
[$st] = http("$base/api.php?action=live-save", ['on' => '1', 'lat' => '99', 'lon' => '1'], $auth);
check('live-save mit unmöglicher Breite: 422', $st === 422, "Status $st");
[$st, $body] = http("$base/api.php?action=live-save", ['on' => '0', 'lat' => '51,34', 'lon' => '12,37', 'name' => 'Ort'], $auth);
[, $body] = http("$base/api.php?action=live-settings", [], $auth);
check('live-save → live-settings', $st === 200 && (json_decode($body, true)['settings']['ort'] ?? null) === ['name' => 'Ort', 'lat' => 51.34, 'lon' => 12.37], $body);

$csp = implode("\n", preg_grep('/^Content-Security-Policy:/i', http("$base/")[2]) ?: []);
check('Seite hat eine Content-Security-Policy ohne unsafe-inline für Skripte', $csp !== '' && !preg_match("/script-src[^;]*unsafe-inline/", $csp), $csp);

$codes = [];
for ($i = 0; $i < 6; $i++) {
    $codes[] = http("$base/api.php?action=verify", ['password' => 'falsch'])[0];
}
check('5 Fehlversuche → 401, danach 429', $codes === [401, 401, 401, 401, 401, 429], json_encode($codes));
[$st, , $hdr] = http("$base/api.php?action=verify", ['password' => 'test-pw']);
check('während der Sperre hilft auch das richtige Passwort nicht', $st === 429 && (bool)preg_grep('/^Retry-After: \d+/', $hdr));
check('Drossel-Datei speichert keine Klartext-IP', !str_contains((string)@file_get_contents("$app/public/data/auth-throttle.json"), '127.0.0.1'));

// ---------------------------------------------------------------------------
echo "Release-Stempel\n";

preg_match('/^## \[(\d+\.\d+\.\d+)\] — (\d{4}-\d{2}-\d{2})/m', (string)file_get_contents($root . '/CHANGELOG.md'), $m);
check("VERSION ($release) = oberster CHANGELOG-Abschnitt (" . ($m[1] ?? '–') . ')', ($m[1] ?? '') === $release);
check('LICENSE ist die GNU AGPL v3', str_contains((string)file_get_contents($root . '/LICENSE'), 'GNU AFFERO GENERAL PUBLIC LICENSE'));
check('README nennt die AGPL', str_contains((string)file_get_contents($root . '/README.md'), '[GNU AGPL v3.0 oder neuer](LICENSE)'));
check("Fußzeile verlinkt den Quellcode von v$release (AGPL §13)", str_contains($page, "https://github.com/Bingerminger/RookyCMS/tree/v$release"));
check('Fußzeile: Kaffee-Link öffnet neuen Tab ohne Herkunft', (bool)preg_match('~<a href="https://buymeacoffee\.com/bingerminger" target="_blank" rel="noopener noreferrer"~', $page));
check('FUNDING.yml nennt Buy Me a Coffee', str_contains((string)@file_get_contents($root . '/.github/FUNDING.yml'), 'buy_me_a_coffee: bingerminger'));

// ---------------------------------------------------------------------------
echo "Stile & Tag/Nacht\n";

$js  = (string)file_get_contents($root . '/public/js/app.js');
$css = (string)file_get_contents($root . '/public/css/themes.css');
$php = (string)file_get_contents($root . '/public/index.php');
preg_match('/const STYLES = \[(.*?)\];/s', $js, $mm);
preg_match_all("/id: '([a-z]+)'/", $mm[1] ?? '', $ids);
$styles = $ids[1];
preg_match("/\[('aurora'[^\]]*)\]\.indexOf\(s\)/", $php, $pp);
$prePaint = array_map(static fn($s) => trim($s, " '"), explode(',', $pp[1] ?? ''));
check('Stil-Liste: app.js = Vor-Paint-Skript (' . implode(', ', $styles) . ')', $styles !== [] && $styles === $prePaint, implode(',', $prePaint));
foreach (array_diff($styles, ['aurora']) as $s) {
    check("CSS hat $s mit Tag- und Nachtansicht", str_contains($css, "[data-style=\"$s\"][data-theme=\"light\"]") && str_contains($css, "[data-style=\"$s\"][data-theme=\"dark\"]"));
}
preg_match('/const LEGACY_STYLES = (\{[^}]*\})/', $js, $lj);
preg_match('/var legacy = (\{[^}]*\})/', $php, $lp);
$norm = static fn(string $s): string => preg_replace('/\s+/', '', $s);
check('Abbildung alter Stile: app.js = Vor-Paint-Skript', ($lj[1] ?? 'a') !== '' && $norm($lj[1] ?? 'a') === $norm($lp[1] ?? 'b'));
preg_match_all("/: '([a-z]+)'/", $lj[1] ?? '', $targets);
check('alte Stile zeigen auf existierende', $targets[1] !== [] && array_diff($targets[1], $styles) === []);
check('Tag/Nacht ohne Wahl automatisch (Vor-Paint wertet prefers-color-scheme aus)', str_contains($php, "localStorage.getItem('cms-mode')") && str_contains($php, "prefers-color-scheme: light"));
$ohneNicht = str_replace(':not([data-style="aurora"][data-theme="dark"])', '', $css);
check('Aurora Nacht bleibt, wie sie ist: themes.css greift sie nicht an', !str_contains($ohneNicht, '[data-style="aurora"][data-theme="dark"]') && !preg_match('/\[data-style="aurora"\](?!\[)/', $ohneNicht));

$alleCss = '';
foreach (glob($root . '/public/css/*.css') ?: [] as $f) {
    $alleCss .= preg_replace('~/\*.*?\*/~s', '', (string)file_get_contents($f));
}
check('CSS: kein backdrop-filter', !str_contains($alleCss, 'backdrop-filter'));
check('CSS: keine Endlos-Animation', !str_contains($alleCss, 'infinite'));
check('CSS: keine externen Dateien', !preg_match('~url\(\s*["\']?(https?:)?//~', $alleCss) && !str_contains($alleCss, '@import'));
check('Seite: keine externen Skripte, Stile oder Schriften', !preg_match('~<(script|link|img)[^>]+(src|href)="(https?:)?//~', $page));
foreach (['css/themes.css' => '../fonts/dm-sans.woff2', 'manifest.webmanifest' => 'icon-512.png'] as $in => $ref) {
    check("$ref vorhanden (aus $in)", str_contains((string)file_get_contents("$root/public/$in"), $ref) && is_file(dirname("$root/public/$in") . '/' . $ref));
}

echo "\n" . ($fails === 0 ? "Alles grün: $count Prüfungen." : "$fails von $count Prüfungen rot.") . "\n";
exit($fails === 0 ? 0 : 1);
