<?php
declare(strict_types=1);

/**
 * RookyCMS — Live-Daten: fragt ab, was die Kacheln ohnehin verlinken.
 *
 * Aus den Links der Kacheln wird ein Lagebild: Statusseiten von Uptime Kuma,
 * Erreichbarkeit der Dienste im eigenen Netz, öffentliche Statusseiten
 * (Statuspage, Google, Apple, Azure, Microsoft 365), dazu Wetter
 * (Open-Meteo), Warnungen des Bundes (NINA) und der Kp-Index (NOAA).
 *
 * Grundsätze:
 *  - AUS, bis es jemand mit dem Hauspasswort einschaltet (data/live.json).
 *    Vorher verlässt keine einzige Anfrage den Server.
 *  - Adressen im eigenen Netz nur, wenn sie einzeln freigegeben sind. Aus
 *    einer fremden Kachel-Adresse wird sonst ein Werkzeug, um das Netz
 *    abzutasten (SSRF).
 *  - Nach draußen nur feste, bekannte Endpunkte über HTTPS mit geprüftem
 *    Zertifikat. Weiterleitungen gelten nur innerhalb derselben Domain und
 *    auf denselben Pfad; Antworten von privaten Adressen werden verworfen.
 *  - Nur GET/HEAD, nie mit Query aus dem Link: Eine Abfrage darf nichts
 *    auslösen (…/schalten?licht=aus).
 *  - Ausgeliefert werden nur normalisierte Felder, nie Rohantworten.
 *  - Alles liegt im Zwischenspeicher (data/live-cache.json). Wie viele
 *    Geräte die Seite offen haben, ändert nichts an der Zahl der Abfragen,
 *    und ohne offene Seite fragt niemand.
 */
final class Live
{
    /** So lange gilt eine Antwort, in Sekunden. Kürzer als der Takt der Seite (60 s). */
    private const int TTL_STATUS     = 50;
    private const int TTL_STATUSPAGE = 180;
    private const int TTL_WARNINGS   = 300;
    private const int TTL_WEATHER    = 900;
    private const int TTL_KP         = 1800;
    /** Quelle gibt es nicht (404 …): erst morgen wieder fragen. */
    private const int TTL_ABSENT     = 86400;
    /** Netzfehler draußen: nicht im Minutentakt nachbohren. */
    private const int TTL_RETRY      = 600;

    private const int TIMEOUT_MS   = 5000;
    private const int CONNECT_MS   = 2500;
    private const int MAX_BYTES    = 4 * 1024 * 1024;

    /** Mitte Deutschlands — genügt für Sonnenstand und Himmel, solange kein Ort gesetzt ist. */
    private const array DEFAULT_PLACE = ['name' => '', 'lat' => 51.16, 'lon' => 10.45];

    /** Endungen, die es nur im eigenen Netz gibt. */
    private const array LOCAL_SUFFIXES = ['.internal', '.intern', '.local', '.lan', '.home', '.localdomain', '.home.arpa', '.fritz.box', '.localhost'];

    private const array RANK = ['ok' => 0, 'unknown' => 0, 'warn' => 1, 'down' => 2];

    private string $settingsFile;
    private string $cacheFile;

    public function __construct(private readonly string $dataDir)
    {
        $this->settingsFile = $this->dataDir . '/live.json';
        $this->cacheFile    = $this->dataDir . '/live-cache.json';
    }

    // -------------------------------------------------------------------
    // Einstellungen
    // -------------------------------------------------------------------

    /** @return array{on:bool,ort:array{name:string,lat:float,lon:float},region:string,hosts:list<string>} */
    public function settings(): array
    {
        $s = json_decode((string)@file_get_contents($this->settingsFile), true);
        $s = is_array($s) ? $s : [];
        $ort = is_array($s['ort'] ?? null) ? $s['ort'] : [];
        return [
            'on'     => ($s['on'] ?? false) === true,
            'ort'    => [
                'name' => (string)($ort['name'] ?? self::DEFAULT_PLACE['name']),
                'lat'  => (float)($ort['lat'] ?? self::DEFAULT_PLACE['lat']),
                'lon'  => (float)($ort['lon'] ?? self::DEFAULT_PLACE['lon']),
            ],
            'region' => (string)($s['region'] ?? ''),
            'hosts'  => array_values(array_filter((array)($s['hosts'] ?? []), is_string(...))),
        ];
    }

    /**
     * @param array<string,mixed> $in Felder des Formulars
     * @param list<array<string,mixed>> $entries nur Adressen aus diesen Kacheln sind freigebbar
     * @throws InvalidArgumentException
     */
    public function save(array $in, array $entries): void
    {
        $lat = filter_var(str_replace(',', '.', trim((string)($in['lat'] ?? ''))), FILTER_VALIDATE_FLOAT, ['options' => ['min_range' => -90, 'max_range' => 90]]);
        $lon = filter_var(str_replace(',', '.', trim((string)($in['lon'] ?? ''))), FILTER_VALIDATE_FLOAT, ['options' => ['min_range' => -180, 'max_range' => 180]]);
        if ($lat === false || $lon === false) {
            throw new InvalidArgumentException('Breite und Länge bitte als Gradzahl angeben, z. B. 51,34 und 12,37');
        }
        if (($in['on'] ?? false) && !self::canFetch()) {
            throw new InvalidArgumentException('Live-Daten brauchen die PHP-Erweiterung curl. Sie ist auf diesem Server nicht eingeschaltet.');
        }
        $region = trim((string)($in['region'] ?? ''));
        if ($region !== '' && preg_match('/^\d{12}$/', $region) !== 1) {
            throw new InvalidArgumentException('Der Regionalschlüssel hat genau 12 Ziffern');
        }
        $known = array_column($this->hosts($entries), 'host');
        $payload = json_encode([
            'on'     => (bool)($in['on'] ?? false),
            'ort'    => ['name' => mb_substr(trim((string)($in['name'] ?? '')), 0, 80), 'lat' => round($lat, 4), 'lon' => round($lon, 4)],
            'region' => $region,
            'hosts'  => array_values(array_intersect($known, (array)($in['hosts'] ?? []))),
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
        if ($payload === false || !$this->write($this->settingsFile, $payload)) {
            throw new RuntimeException('Einstellungen nicht gespeichert — ist data/ beschreibbar?');
        }
    }

    /**
     * Adressen im eigenen Netz, auf die Kacheln verweisen — die Auswahl im Formular.
     *
     * @param list<array<string,mixed>> $entries
     * @return list<array{host:string,wofuer:string,an:bool}>
     */
    public function hosts(array $entries): array
    {
        $allowed = $this->settings()['hosts'];
        $found = [];
        foreach (self::links($entries) as $url => $name) {
            $host = self::hostPort($url);
            if ($host !== null && (self::isLocal($url) || self::kumaSlug($url) !== null)) {
                $found[$host][] = $name;
            }
        }
        $out = [];
        foreach ($found as $host => $names) {
            $names = array_values(array_unique($names));
            $out[] = [
                'host'   => (string)$host,
                'wofuer' => implode(', ', array_slice($names, 0, 3)) . (count($names) > 3 ? ' …' : ''),
                'an'     => in_array((string)$host, $allowed, true),
            ];
        }
        return $out;
    }

    /** Ortssuche fürs Formular (Open-Meteo). @return list<array{name:string,region:string,lat:float,lon:float}> */
    public function findPlace(string $name): array
    {
        $name = mb_substr(trim($name), 0, 80);
        if ($name === '') {
            return [];
        }
        $r = $this->fetch(['ort' => ['url' => 'https://geocoding-api.open-meteo.com/v1/search?count=5&language=de&format=json&name=' . rawurlencode($name)]])['ort'];
        if ($r['code'] !== 200) {
            throw new RuntimeException('Ortssuche nicht erreichbar');
        }
        $d = json_decode($r['body'], true);
        return array_map(static fn(array $o): array => [
            'name'   => (string)($o['name'] ?? ''),
            'region' => implode(', ', array_filter([(string)($o['admin1'] ?? ''), (string)($o['country_code'] ?? '')])),
            'lat'    => round((float)($o['latitude'] ?? 0), 4),
            'lon'    => round((float)($o['longitude'] ?? 0), 4),
        ], array_values(array_filter((array)($d['results'] ?? []), is_array(...))));
    }

    // -------------------------------------------------------------------
    // Lagebild
    // -------------------------------------------------------------------

    /**
     * Das fertige Lagebild für den Client. Fällige Quellen werden vorher
     * parallel abgefragt; läuft das gerade schon in einer anderen Anfrage,
     * gibt es ohne Warten den letzten Stand.
     *
     * @param list<array<string,mixed>> $entries
     * @return array<string,mixed>
     */
    public function report(array $entries): array
    {
        $s = $this->settings();
        // Ohne curl kann niemand fragen — das ist kein Ausfall der Dienste
        if (!$s['on'] || !self::canFetch()) {
            return ['on' => false, 'ort' => $s['ort']];
        }
        $tiles   = [];
        $links   = self::links($entries, $tiles);
        $sources = $this->sources($links, $s);
        $cache   = $this->refresh($sources);
        $report  = self::assemble($links, $sources, $cache, $s);
        foreach ($report['links'] as $url => &$q) {
            $q['kachel'] = $tiles[$url] ?? '';
        }
        unset($q);
        return ['on' => true, 't' => time(), 'ort' => $s['ort']] + $report;
    }

    /**
     * Alle Links der Kacheln mit einem Namen, unter dem man sie wiedererkennt:
     * Linktext, bei „Hier" und beim Hauptlink der Titel der Kachel.
     *
     * @param list<array<string,mixed>> $entries
     * @param array<string,string> $tiles wird gefüllt: URL → Titel der Kachel
     * @return array<string,string> URL → Name
     */
    public static function links(array $entries, array &$tiles = []): array
    {
        $links = [];
        foreach ($entries as $e) {
            $plain = static fn(string $t): string => trim(preg_replace('/[\p{So}\p{Sk}\x{1F000}-\x{1FAFF}\x{FE0F}\x{200D}]+/u', '', $t) ?? $t);
            $title = $plain((string)($e['title'] ?? ''));
            preg_match_all('/<a [^>]*?href="([^"]*)"[^>]*>(.*?)<\/a>/s', (string)($e['html'] ?? ''), $m, PREG_SET_ORDER);
            foreach ($m as [, $href, $text]) {
                $url  = html_entity_decode($href, ENT_QUOTES | ENT_HTML5, 'UTF-8');
                $tiles[$url] ??= $title;
                $text = $plain(html_entity_decode(strip_tags($text), ENT_QUOTES | ENT_HTML5, 'UTF-8'));
                $links[$url] ??= $text === '' || preg_match('/^(hier|link|klick|da|dort|öffnen|here)\b/iu', $text) === 1 ? $title : $text;
            }
            if (($e['href'] ?? '') !== '') {
                $links[(string)$e['href']] ??= $title;
                $tiles[(string)$e['href']] ??= $title;
            }
        }
        return array_filter($links, static fn(string $u): bool => preg_match('#^https?://#i', $u) === 1, ARRAY_FILTER_USE_KEY);
    }

    /** „host" oder „host:port" einer URL, klein geschrieben. */
    public static function hostPort(string $url): ?string
    {
        $p = parse_url($url);
        if (!is_array($p) || ($p['host'] ?? '') === '') {
            return null;
        }
        return strtolower($p['host']) . (isset($p['port']) ? ':' . $p['port'] : '');
    }

    /** Zeigt die URL ins eigene Netz (private Adresse, Name ohne Punkt, lokale Endung)? */
    public static function isLocal(string $url): bool
    {
        $host = strtolower(trim((string)parse_url($url, PHP_URL_HOST), '[]'));
        if ($host === '') {
            return false;
        }
        if (filter_var($host, FILTER_VALIDATE_IP) !== false) {
            return !self::isPublicIp($host);
        }
        if (!str_contains($host, '.')) {
            return true;
        }
        foreach (self::LOCAL_SUFFIXES as $suffix) {
            if (str_ends_with('.' . $host, $suffix)) { // auch fritz.box selbst
                return true;
            }
        }
        return false;
    }

    private static function isPublicIp(string $ip): bool
    {
        return filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) !== false;
    }

    /** Name der Statusseite, wenn die URL eine von Uptime Kuma ist (…/status/<name>). */
    private static function kumaSlug(string $url): ?string
    {
        return preg_match('#^/status/([a-z0-9-]+)/?$#i', (string)parse_url($url, PHP_URL_PATH), $m) === 1 ? $m[1] : null;
    }

    /**
     * Welche Quelle zu welchem Link gehört.
     *
     * @param array<string,string> $links
     * @param array<string,mixed> $s Einstellungen
     * @return array<string,array{art:string,ttl:int,req:array<string,array<string,mixed>>,urls:list<string>}>
     */
    public function sources(array $links, array $s): array
    {
        $src = [];
        $add = static function (string $key, string $art, int $ttl, array $req, ?string $url) use (&$src): void {
            $src[$key] ??= ['art' => $art, 'ttl' => $ttl, 'req' => $req, 'urls' => []];
            if ($url !== null) {
                $src[$key]['urls'][] = $url;
            }
        };
        foreach (array_keys($links) as $url) {
            $url  = (string)$url;
            $hp   = self::hostPort($url);
            if ($hp === null) {
                continue;
            }
            $host   = strtolower((string)parse_url($url, PHP_URL_HOST));
            $scheme = strtolower((string)parse_url($url, PHP_URL_SCHEME));
            $path   = (string)parse_url($url, PHP_URL_PATH);
            $slug   = self::kumaSlug($url);

            if (self::isLocal($url) || $slug !== null) {
                if (!in_array($hp, $s['hosts'], true)) {
                    continue; // nicht freigegeben
                }
                if ($slug !== null) {
                    $api = "{$scheme}://{$hp}/api/status-page/";
                    $add("kuma:{$hp}/{$slug}", 'kuma', self::TTL_STATUS, [
                        'seite' => ['url' => $api . $slug, 'local' => true],
                        'beats' => ['url' => $api . 'heartbeat/' . $slug, 'local' => true],
                    ], $url);
                } else {
                    // Ohne Query und Anker: nur schauen, ob jemand antwortet
                    $probe = "{$scheme}://{$hp}" . ($path === '' ? '/' : $path);
                    $add("http:{$probe}", 'intern', self::TTL_STATUS, ['kopf' => ['url' => $probe, 'local' => true, 'head' => true]], $url);
                }
                continue;
            }

            match (true) {
                $host === 'status.cloud.google.com' => $add('google', 'google', self::TTL_STATUSPAGE, ['d' => ['url' => 'https://status.cloud.google.com/incidents.json']], $url),
                in_array($host, ['www.apple.com', 'apple.com'], true) && str_contains($path, 'systemstatus') => $add('apple', 'apple', self::TTL_STATUSPAGE, ['d' => ['url' => 'https://www.apple.com/support/systemstatus/data/system_status_de_DE.js']], $url),
                $host === 'azure.status.microsoft' => $add('azure', 'azure', self::TTL_STATUSPAGE, ['d' => ['url' => 'https://azure.status.microsoft/en-us/status/feed/']], $url),
                in_array($host, ['status.cloud.microsoft', 'status.office365.com', 'status.office.com'], true) => $add('m365', 'm365', self::TTL_STATUSPAGE, ['d' => ['url' => 'https://status.cloud.microsoft/api/posts/m365Consumer']], $url),
                $host === 'warnung.bund.de' => $s['region'] !== '' ? $add('nina', 'nina', self::TTL_WARNINGS, [], $url) : null,
                in_array($host, ['www.spaceweatherlive.com', 'spaceweatherlive.com', 'www.swpc.noaa.gov'], true) => $add('kp', 'kp', self::TTL_KP, [], $url),
                // Statusseiten nach dem verbreiteten Statuspage-Muster — nur Hosts, die schon so heißen
                str_contains($host, 'status') => $add("sp:{$host}", 'statuspage', self::TTL_STATUSPAGE, ['d' => ['url' => "https://{$host}/api/v2/status.json"]], $url),
                default => null,
            };
        }
        if (isset($src['kp'])) {
            $src['kp']['req'] = ['d' => ['url' => 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json']];
        }
        if ($s['region'] !== '') {
            // Warnungen gibt es je Kreis: die ersten fünf Stellen des Schlüssels
            $add('nina', 'nina', self::TTL_WARNINGS, [], null);
            $src['nina']['req'] = ['d' => ['url' => 'https://warnung.bund.de/api31/dashboard/' . substr($s['region'], 0, 5) . '0000000.json']];
        }
        if ($s['ort']['name'] !== '') {
            $add(sprintf('wetter:%.3f,%.3f', $s['ort']['lat'], $s['ort']['lon']), 'wetter', self::TTL_WEATHER, ['d' => ['url' => sprintf(
                'https://api.open-meteo.com/v1/forecast?latitude=%.3F&longitude=%.3F&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m,wind_gusts_10m&hourly=temperature_2m,precipitation&forecast_hours=25&timezone=auto',
                $s['ort']['lat'], $s['ort']['lon'],
            )]], null);
        }
        return $src;
    }

    // -------------------------------------------------------------------
    // Abfragen & Zwischenspeicher
    // -------------------------------------------------------------------

    /**
     * Zwischenspeicher je Quelle: t = zuletzt gefragt, gut = zuletzt geklappt,
     * n = Fehlversuche in Folge, d = gelesene Daten.
     *
     * @param array<string,array<string,mixed>> $sources
     * @return array<string,array<string,mixed>>
     */
    private function refresh(array $sources): array
    {
        $cache = $this->readCache();
        $due   = $this->due($sources, $cache);
        if ($due === []) {
            return $cache;
        }
        $fp = @fopen($this->dataDir . '/live.lock', 'c');
        if ($fp === false || !flock($fp, LOCK_EX | LOCK_NB)) {
            return $cache; // fragt gerade jemand anderes
        }
        try {
            $cache = $this->readCache();
            $due   = $this->due($sources, $cache);
            $req = [];
            foreach ($due as $key) {
                foreach ($sources[$key]['req'] as $part => $r) {
                    $req[$key . "\n" . $part] = $r;
                }
            }
            $answers = $this->fetch($req);
            $now = time();
            foreach ($due as $key) {
                $parts = [];
                foreach (array_keys($sources[$key]['req']) as $part) {
                    $parts[$part] = $answers[$key . "\n" . $part];
                }
                $data = self::read($sources[$key]['art'], $parts);
                $old  = $cache[$key] ?? ['gut' => 0, 'n' => 0, 'd' => null];
                $cache[$key] = $data !== null
                    ? ['t' => $now, 'gut' => $now, 'n' => 0, 'd' => $data]
                    : ['t' => $now, 'gut' => $old['gut'], 'n' => $old['n'] + 1, 'd' => $old['d'], 'weg' => self::isAbsent($parts)];
            }
            $cache = array_intersect_key($cache, $sources); // Quellen gelöschter Kacheln vergessen
            $this->write($this->cacheFile, (string)json_encode($cache, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE));
        } finally {
            flock($fp, LOCK_UN);
            fclose($fp);
        }
        return $cache;
    }

    private static function canFetch(): bool
    {
        return function_exists('curl_multi_init');
    }

    /** @return list<string> */
    private function due(array $sources, array $cache): array
    {
        $now = time();
        $due = [];
        foreach ($sources as $key => $q) {
            $c = $cache[$key] ?? null;
            $ttl = $q['ttl'];
            if ($c !== null && $c['n'] > 0 && !in_array($q['art'], ['kuma', 'intern'], true)) {
                $ttl = ($c['weg'] ?? false) ? self::TTL_ABSENT : self::TTL_RETRY;
            }
            if ($c === null || $c['t'] + $ttl <= $now || $c['t'] > $now) {
                $due[] = (string)$key;
            }
        }
        return $due;
    }

    /** Hat der Server geantwortet, aber eine solche Schnittstelle nicht (404, HTML …)? */
    private static function isAbsent(array $parts): bool
    {
        foreach ($parts as $p) {
            if ($p['code'] === 0 || $p['code'] === 429 || $p['code'] >= 500) {
                return false;
            }
        }
        return true;
    }

    private function readCache(): array
    {
        $c = json_decode((string)@file_get_contents($this->cacheFile), true);
        return is_array($c) ? array_filter($c, static fn($q) => is_array($q) && isset($q['t'], $q['n'])) : [];
    }

    private function write(string $file, string $payload): bool
    {
        $tmp = $file . '.' . bin2hex(random_bytes(4)) . '.tmp';
        if (@file_put_contents($tmp, $payload) === false) {
            return false;
        }
        if (!@rename($tmp, $file)) {
            @unlink($tmp);
            return false;
        }
        return true;
    }

    /**
     * Parallel abfragen. Interne Ziele (`local`) dürfen http und selbst
     * signierte Zertifikate haben — dort zählt nur, ob jemand antwortet.
     *
     * @param array<string,array{url:string,local?:bool,head?:bool}> $requests
     * @return array<string,array{code:int,body:string,ms:float}>
     */
    private function fetch(array $requests): array
    {
        $none = ['code' => 0, 'body' => '', 'ms' => 0.0];
        $out = array_fill_keys(array_keys($requests), $none);
        if ($requests === [] || !self::canFetch()) {
            return $out;
        }
        $multi = curl_multi_init();
        $handles = [];
        foreach ($requests as $key => $r) {
            $local = $r['local'] ?? false;
            $ch = curl_init();
            curl_setopt_array($ch, [
                CURLOPT_URL               => $r['url'],
                CURLOPT_NOBODY            => $r['head'] ?? false,
                CURLOPT_RETURNTRANSFER    => true,
                CURLOPT_FOLLOWLOCATION    => false,
                CURLOPT_PROTOCOLS         => $local ? CURLPROTO_HTTP | CURLPROTO_HTTPS : CURLPROTO_HTTPS,
                CURLOPT_SSL_VERIFYPEER    => !$local,
                CURLOPT_SSL_VERIFYHOST    => $local ? 0 : 2,
                CURLOPT_CONNECTTIMEOUT_MS => self::CONNECT_MS,
                CURLOPT_TIMEOUT_MS        => self::TIMEOUT_MS,
                CURLOPT_NOSIGNAL          => true,
                CURLOPT_ENCODING          => '',
                CURLOPT_USERAGENT         => 'RookyCMS',
                CURLOPT_HTTPHEADER        => ['Accept: application/json, */*;q=0.5'],
                CURLOPT_NOPROGRESS        => false,
                CURLOPT_XFERINFOFUNCTION  => static fn($c, $total, $got) => $got > self::MAX_BYTES ? 1 : 0,
            ]);
            curl_multi_add_handle($multi, $ch);
            $handles[$key] = $ch;
        }
        do {
            $status = curl_multi_exec($multi, $running);
            if ($running > 0) {
                curl_multi_select($multi, 0.2);
            }
        } while ($running > 0 && $status === CURLM_OK);

        $moved = [];
        foreach ($handles as $key => $ch) {
            $to = (string)curl_getinfo($ch, CURLINFO_REDIRECT_URL);
            if ($to !== '' && ($requests[$key]['moved'] ?? true) && !($requests[$key]['local'] ?? false) && self::isSameSite($requests[$key]['url'], $to)) {
                $moved[$key] = ['url' => $to, 'moved' => false];
            }
            $ip = (string)curl_getinfo($ch, CURLINFO_PRIMARY_IP);
            $foreign = !($requests[$key]['local'] ?? false);
            if (curl_errno($ch) === 0 && !($foreign && $ip !== '' && !self::isPublicIp($ip))) {
                $out[$key] = [
                    'code' => (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE),
                    'body' => (string)curl_multi_getcontent($ch),
                    'ms'   => round(1000 * (float)curl_getinfo($ch, CURLINFO_TOTAL_TIME), 1),
                ];
            }
            curl_multi_remove_handle($multi, $ch);
        }
        curl_multi_close($multi);
        return $moved === [] ? $out : $this->fetch($moved) + $out;
    }

    /** Umgezogene Statusseite (new.example.com → www.example.com): gleiche Domain, gleicher Pfad, HTTPS. */
    public static function isSameSite(string $from, string $to): bool
    {
        $a = parse_url($from);
        $b = parse_url($to);
        $site = static fn(string $h): string => implode('.', array_slice(explode('.', strtolower($h)), -2));
        return is_array($a) && is_array($b)
            && ($b['scheme'] ?? '') === 'https' && ($b['port'] ?? 443) === 443 && !isset($b['user'])
            && ($a['path'] ?? '') === ($b['path'] ?? '')
            && $site($a['host'] ?? '') === $site($b['host'] ?? '');
    }

    // -------------------------------------------------------------------
    // Antworten lesen: je Quelle nur das Nötige, null = nicht lesbar
    // -------------------------------------------------------------------

    /** @param array<string,array{code:int,body:string,ms:float}> $p */
    public static function read(string $art, array $p): ?array
    {
        if ($art === 'intern') {
            return $p['kopf']['code'] === 0 ? null : ['code' => $p['kopf']['code'], 'ms' => $p['kopf']['ms']];
        }
        foreach ($p as $r) {
            if ($r['code'] !== 200) {
                return null;
            }
        }
        if ($art === 'azure') {
            return self::readAzure($p['d']['body']);
        }
        $j = array_map(static fn(array $r) => json_decode($r['body'], true), $p);
        foreach ($j as $d) {
            if (!is_array($d)) {
                return null;
            }
        }
        return match ($art) {
            'kuma'       => self::readKuma($j['seite'], $j['beats']),
            'statuspage' => self::readStatuspage($j['d']),
            'google'     => self::readGoogle($j['d']),
            'apple'      => self::readApple($j['d']),
            'm365'       => self::readM365($j['d']),
            'nina'       => self::readNina($j['d']),
            'kp'         => self::readKp($j['d'], time()),
            'wetter'     => self::readWeather($j['d']),
            default      => null,
        };
    }

    private static function readKuma(array $page, array $beats): ?array
    {
        if (!is_array($page['publicGroupList'] ?? null)) {
            return null;
        }
        $services = [];
        foreach ($page['publicGroupList'] as $group) {
            foreach ((array)($group['monitorList'] ?? []) as $m) {
                $id   = (string)($m['id'] ?? '');
                $list = array_slice((array)($beats['heartbeatList'][$id] ?? []), -50);
                $last = $list === [] ? [] : (array)end($list);
                $up   = $beats['uptimeList'][$id . '_24'] ?? null;
                $services[] = [
                    'name'  => self::text($m['name'] ?? '', 60),
                    's'     => match ($last['status'] ?? null) { 0 => 'down', 1, 3 => 'ok', 2 => 'warn', default => 'unknown' },
                    'ms'    => is_numeric($last['ping'] ?? null) ? round((float)$last['ping'], 1) : null,
                    'up'    => is_numeric($up) ? round(100 * (float)$up, 1) : null,
                    'beats' => implode('', array_map(static fn($b) => in_array($b['status'] ?? null, [0, 1, 2, 3], true) ? (string)$b['status'] : '-', $list)),
                ];
            }
        }
        return ['titel' => self::text($page['config']['title'] ?? '', 60), 'dienste' => $services];
    }

    private static function readStatuspage(array $d): ?array
    {
        $level = $d['status']['indicator'] ?? null;
        if (!is_string($level)) {
            return null;
        }
        return match ($level) {
            'none'              => ['s' => 'ok', 'text' => 'Alles in Betrieb'],
            'maintenance'       => ['s' => 'ok', 'text' => 'Wartung läuft'],
            'minor'             => ['s' => 'warn', 'text' => 'Teilweise gestört'],
            'major', 'critical' => ['s' => 'down', 'text' => 'Größere Störung'],
            default             => ['s' => 'unknown', 'text' => 'Status unklar'],
        };
    }

    private static function readGoogle(array $d): array
    {
        $open = array_filter($d, static fn($i) => is_array($i) && empty($i['end']) && ($i['status_impact'] ?? '') !== 'SERVICE_INFORMATION');
        $outage = array_filter($open, static fn($i) => ($i['status_impact'] ?? '') === 'SERVICE_OUTAGE');
        return $open === []
            ? ['s' => 'ok', 'text' => 'Alles in Betrieb']
            : ['s' => $outage !== [] ? 'down' : 'warn', 'text' => count($open) === 1 ? '1 offene Störung' : count($open) . ' offene Störungen'];
    }

    private static function readApple(array $d): ?array
    {
        if (!is_array($d['services'] ?? null)) {
            return null;
        }
        $hit = [];
        foreach ($d['services'] as $s) {
            foreach ((array)($s['events'] ?? []) as $ev) {
                if (($ev['eventStatus'] ?? '') === 'ongoing' && ($ev['statusType'] ?? '') !== 'Maintenance') {
                    $hit[] = self::text($s['serviceName'] ?? '', 40);
                    break;
                }
            }
        }
        return self::fromNames($hit);
    }

    private static function readM365(array $d): ?array
    {
        $hit = [];
        foreach ($d as $s) {
            if (!is_array($s) || !is_string($s['Status'] ?? null)) {
                return null;
            }
            if ($s['Status'] !== 'Operational') {
                $hit[] = self::text($s['ServiceDisplayName'] ?? '', 40);
            }
        }
        return self::fromNames($hit);
    }

    private static function readAzure(string $xml): ?array
    {
        if (!str_contains($xml, '<rss') || !str_contains($xml, '<channel')) {
            return null;
        }
        preg_match_all('#<item\b.*?<title>(.*?)</title>#s', $xml, $m);
        $titles = array_map(static fn(string $t) => self::text(html_entity_decode(strip_tags(str_replace(['<![CDATA[', ']]>'], '', $t)), ENT_QUOTES | ENT_HTML5, 'UTF-8'), 60), $m[1]);
        return self::fromNames($titles);
    }

    /** @param list<string> $names betroffene Dienste */
    private static function fromNames(array $names): array
    {
        return $names === []
            ? ['s' => 'ok', 'text' => 'Alles in Betrieb']
            : ['s' => 'warn', 'text' => 'Gestört: ' . implode(', ', array_slice($names, 0, 3)) . (count($names) > 3 ? ' …' : '')];
    }

    private static function readNina(array $d): array
    {
        $out = [];
        foreach ($d as $w) {
            $data = $w['payload']['data'] ?? [];
            if (!is_array($w) || in_array($data['msgType'] ?? '', ['Cancel', 'AllClear'], true)) {
                continue;
            }
            $title = self::text($w['i18nTitle']['de'] ?? $data['headline'] ?? '', 160);
            if ($title !== '') {
                $out[$title] = ['titel' => $title, 'stufe' => ['Minor' => 1, 'Moderate' => 2, 'Severe' => 3, 'Extreme' => 4][$data['severity'] ?? ''] ?? 1];
            }
        }
        usort($out, static fn($a, $b) => $b['stufe'] <=> $a['stufe']);
        return array_slice($out, 0, 8);
    }

    private static function readKp(array $d, int $now): ?array
    {
        $current = null;
        foreach ($d as $row) {
            $t = strtotime((string)($row['time_tag'] ?? '') . ' UTC');
            if ($t !== false && $t <= $now && is_numeric($row['kp'] ?? null)) {
                $current = (float)$row['kp'];
            }
        }
        if ($current === null) {
            return null;
        }
        return ['jetzt' => round($current, 1), 'text' => match (true) {
            $current < 4 => 'ruhige Sonne',
            $current < 5 => 'unruhige Sonne',
            $current < 6 => 'leichter Sonnensturm',
            $current < 7 => 'Sonnensturm, Polarlicht möglich',
            default      => 'starker Sonnensturm, Polarlicht wahrscheinlich',
        }];
    }

    private static function readWeather(array $d): ?array
    {
        $c = $d['current'] ?? null;
        if (!is_array($c) || !is_numeric($c['temperature_2m'] ?? null)) {
            return null;
        }
        $hours = [];
        foreach ((array)($d['hourly']['time'] ?? []) as $i => $time) {
            $t = $d['hourly']['temperature_2m'][$i] ?? null;
            if (is_numeric($t)) {
                $hours[] = ['h' => substr((string)$time, 11, 2) . ' Uhr', 't' => (float)$t, 'r' => (float)($d['hourly']['precipitation'][$i] ?? 0)];
            }
        }
        $code = (int)($c['weather_code'] ?? 0);
        return [
            'temp'   => (float)$c['temperature_2m'],
            'code'   => $code,
            'text'   => self::weatherText($code),
            'wolken' => (int)($c['cloud_cover'] ?? 0),
            'wind'   => (float)($c['wind_speed_10m'] ?? 0),
            'boeen'  => (float)($c['wind_gusts_10m'] ?? 0),
            'kurve'  => $hours,
        ];
    }

    /** WMO-Wettercode in Worten. */
    private static function weatherText(int $code): string
    {
        return match (true) {
            $code === 0              => 'klar',
            $code === 1              => 'heiter',
            $code === 2              => 'wolkig',
            $code === 3              => 'bedeckt',
            $code === 45, $code === 48 => 'Nebel',
            $code >= 51 && $code <= 55 => 'Nieselregen',
            $code === 56, $code === 57, $code === 66, $code === 67 => 'gefrierender Regen',
            $code === 61             => 'leichter Regen',
            $code === 63             => 'Regen',
            $code === 65             => 'starker Regen',
            $code === 71             => 'leichter Schneefall',
            $code === 73             => 'Schneefall',
            $code === 75             => 'starker Schneefall',
            $code === 77             => 'Schneegriesel',
            $code >= 80 && $code <= 82 => 'Regenschauer',
            $code === 85, $code === 86 => 'Schneeschauer',
            $code >= 95              => 'Gewitter',
            default                  => 'wechselhaft',
        };
    }

    /** Fremder Text: ohne Steuerzeichen und HTML, gekürzt (escaped wird zusätzlich im Client). */
    private static function text(mixed $v, int $max): string
    {
        $t = is_scalar($v) ? (string)$v : '';
        $t = trim(preg_replace('/[\x00-\x1F\x7F]+/', ' ', strip_tags($t)) ?? '');
        return mb_strlen($t) > $max ? mb_substr($t, 0, $max - 1) . '…' : $t;
    }

    // -------------------------------------------------------------------
    // Zusammenfügen
    // -------------------------------------------------------------------

    /**
     * @param array<string,string> $links
     * @param array<string,array<string,mixed>> $sources
     * @param array<string,array<string,mixed>> $cache
     * @return array<string,mixed>
     */
    public static function assemble(array $links, array $sources, array $cache, array $s): array
    {
        $out = ['links' => [], 'kuma' => [], 'wetter' => null, 'warnungen' => null, 'kp' => null];
        $faults = [];  // im Haus: Name => true
        $outside = []; // draußen schwer gestört
        $watched = 0;

        foreach ($sources as $key => $q) {
            $c = $cache[$key] ?? null;
            if ($c === null) {
                continue;
            }
            $d = $c['d'] ?? null;
            // Alte Antworten verfallen: Ein Stand von gestern ist kein Stand.
            $fresh = $d !== null && time() - $c['gut'] < max(3 * $q['ttl'], 900);
            $mark = static function (array $state) use (&$out, $q, $links): void {
                foreach ($q['urls'] as $url) {
                    $out['links'][$url] = $state + ['name' => $links[$url] ?? ''];
                }
            };

            switch ($q['art']) {
                case 'kuma':
                case 'intern':
                    $watched++;
                    $name = $links[$q['urls'][0]] ?? $key;
                    if ($c['n'] >= 2) {
                        // Einmal ist keinmal: erst der zweite Fehlversuch zählt
                        $mark(['s' => 'down', 'art' => 'intern', 'kurz' => 'antwortet nicht', 'text' => 'Antwortet nicht' . ($c['gut'] > 0 ? ' seit ' . date('H:i', (int)$c['gut']) . ' Uhr' : '')]);
                        $faults[$name] = true;
                    } elseif ($d === null) {
                        $mark(['s' => 'unknown', 'art' => 'intern', 'kurz' => 'wird geprüft', 'text' => 'Noch keine Antwort']);
                    } elseif ($q['art'] === 'kuma') {
                        $n  = count($d['dienste']);
                        $ok = count(array_filter($d['dienste'], static fn($x) => $x['s'] === 'ok'));
                        $state = array_reduce($d['dienste'], static fn($w, $x) => self::RANK[$x['s']] > self::RANK[$w] ? $x['s'] : $w, 'ok');
                        foreach ($d['dienste'] as $x) {
                            if ($x['s'] === 'down') {
                                $faults[$x['name']] = true;
                            }
                        }
                        // Gemeinsamer Herzschlag der Seite: der schlechteste Stand je Prüfung
                        $beats = '';
                        for ($i = 1; $i <= 50; $i++) {
                            $col = array_filter(array_map(static fn($x) => substr($x['beats'], -$i, 1) !== '' && strlen($x['beats']) >= $i ? $x['beats'][strlen($x['beats']) - $i] : '', $d['dienste']), static fn($b) => $b !== '' && $b !== '-');
                            if ($col === []) {
                                break;
                            }
                            $beats = (in_array('0', $col, true) ? '0' : (in_array('2', $col, true) ? '2' : (in_array('1', $col, true) ? '1' : '3'))) . $beats;
                        }
                        foreach ($q['urls'] as $url) {
                            $out['kuma'][] = ['url' => $url, 'titel' => $d['titel'] !== '' ? $d['titel'] : $name, 's' => $state, 'ok' => $ok, 'n' => $n, 'beats' => $beats, 'dienste' => $d['dienste']];
                        }
                        $mark(['s' => $state, 'art' => 'kuma', 'kurz' => "{$ok}/{$n}", 'text' => $ok === $n ? "Alle {$n} Dienste laufen" : "{$ok} von {$n} Diensten laufen"]);
                    } else {
                        $code = (int)$d['code'];
                        $mark(match (true) {
                            $code >= 500                => ['s' => 'warn', 'kurz' => "Fehler {$code}", 'text' => "Antwortet mit Fehler {$code}"],
                            $code === 404, $code === 410 => ['s' => 'warn', 'kurz' => 'Seite fehlt', 'text' => "Seite nicht gefunden ({$code})"],
                            default                     => ['s' => 'ok', 'kurz' => 'erreichbar', 'text' => 'Erreichbar, ' . round((float)$d['ms']) . ' ms'],
                        } + ['art' => 'intern', 'ms' => $d['ms']]);
                    }
                    break;

                case 'wetter':
                    $out['wetter'] = $fresh ? $d : null;
                    break;

                case 'nina':
                    if ($fresh) {
                        $out['warnungen'] = $d;
                        $serious = $d !== [] && $d[0]['stufe'] >= 2;
                        $mark(['s' => $serious ? 'warn' : 'ok', 'art' => 'warnung', 'text' => $d === [] ? 'Keine Warnung' : $d[0]['titel']]);
                    }
                    break;

                case 'kp':
                    if ($fresh) {
                        $out['kp'] = $d;
                        $mark(['s' => $d['jetzt'] >= 6 ? 'warn' : 'ok', 'art' => 'kp', 'text' => 'Kp ' . str_replace('.', ',', (string)$d['jetzt']) . ', ' . $d['text']]);
                    }
                    break;

                default: // öffentliche Statusseiten
                    if ($fresh) {
                        $watched++;
                        $mark(['s' => $d['s'], 'art' => 'extern', 'text' => $d['text']]);
                        if ($d['s'] === 'down') {
                            $outside[$links[$q['urls'][0]] ?? $key] = true;
                        }
                    }
            }
        }
        return $out + ['lage' => self::verdict(array_keys($faults), array_keys($outside), $out['warnungen'] ?? [], $watched, $s)];
    }

    /**
     * Die Gesamtlage in einem Wort und einem Satz. Rot nur für Störungen im
     * eigenen Haus; draußen und Warnungen färben höchstens gelb. Kleine
     * Störungen fremder Dienste gibt es immer irgendwo, sie zählen nicht.
     */
    private static function verdict(array $faults, array $outside, array $warnings, int $watched, array $s): array
    {
        $list = static fn(array $n): string => implode(', ', array_slice($n, 0, 3)) . (count($n) > 3 ? ' und ' . (count($n) - 3) . ' weitere' : '');
        if ($faults !== []) {
            return ['s' => 'down', 'text' => count($faults) === 1 ? '1 Störung' : count($faults) . ' Störungen', 'satz' => 'Gestört: ' . $list($faults)];
        }
        $serious = array_values(array_filter($warnings, static fn($w) => $w['stufe'] >= 2));
        if ($serious !== []) {
            return ['s' => 'warn', 'text' => 'Warnung', 'satz' => $serious[0]['titel']];
        }
        if ($outside !== []) {
            return ['s' => 'warn', 'text' => 'Draußen gestört', 'satz' => 'Im Haus läuft alles. Draußen gestört: ' . $list($outside)];
        }
        return $watched > 0
            ? ['s' => 'ok', 'text' => 'Alles läuft', 'satz' => 'Alles läuft']
            : ['s' => 'ok', 'text' => $s['ort']['name'] !== '' ? $s['ort']['name'] : 'Bereit', 'satz' => 'Noch kein Dienst zu beobachten'];
    }
}
