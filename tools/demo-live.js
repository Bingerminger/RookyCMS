/**
 * RookyCMS — erfundenes Lagebild für die öffentliche Demo.
 *
 * Nur tools/build-demo.sh bindet diese Datei ein; eine echte Installation
 * bekommt ihr Lagebild vom eigenen Server (public/Live.php). Das Format ist
 * dasselbe wie bei `api.php?action=live`. Alle Werte sind Beispiele, die
 * fremden Dienste stehen deshalb immer auf „Alles in Betrieb".
 */
window.RookyDemo = {
    stoerung: false,

    ort: { name: 'Leipzig', lat: 51.34, lon: 12.37 },

    lage(entries) {
        const jetzt = new Date();
        const links = {}, ok = { s: 'ok', art: 'extern', text: 'Alles in Betrieb' };
        const kachel = (id) => entries.find(e => e.id === id);
        const merke = (url, q) => { if (url) links[url] = { name: '', kachel: '', ...q }; };

        // Statusseiten fremder Dienste: alle Links der Kachel „Monitoring extern"
        const box = document.createElement('div');
        box.innerHTML = kachel('aa10c007')?.html || '';
        box.querySelectorAll('a[href]').forEach(a => {
            const url = a.getAttribute('href');
            if (/status/.test(url)) merke(url, { ...ok, name: a.textContent.trim() });
        });

        // Uptime Kuma mit acht erfundenen Diensten
        const aus = this.stoerung;
        const reihe = (luecken = []) => Array.from({ length: 50 }, (_, i) => (luecken.includes(i) ? '0' : '1')).join('');
        const dienste = [
            ['Internet', 9.4, 100], ['Router', 1.2, 100], ['NAS', 0.8, 100], ['Smart Home', 14.1, 99.9],
            ['Drucker', 22.7, 97.4, [18, 19, 20]], ['Telefonanlage', 3.6, 100], ['Photovoltaik', 41.3, 99.6, [33]], ['Kamera Garten', 28.9, 100],
        ].map(([name, ms, up, luecken]) => {
            const da = !(aus && name === 'Photovoltaik');
            return { name, s: da ? 'ok' : 'down', ms: da ? ms : null, up: da ? up : 96.2, beats: da ? reihe(luecken) : reihe([47, 48, 49]) };
        });
        const gut = dienste.filter(d => d.s === 'ok').length, n = dienste.length;
        const beats = Array.from({ length: 50 }, (_, i) => (dienste.some(d => d.beats[i] === '0') ? '0' : '1')).join('');
        const kuma = 'https://uptime.kuma.pet';
        merke(kuma, { s: aus ? 'down' : 'ok', art: 'kuma', kurz: `${gut}/${n}`, text: aus ? `${gut} von ${n} Diensten laufen` : `Alle ${n} Dienste laufen`, name: 'Uptime Kuma' });

        merke('https://warnung.bund.de/meldungen', { s: 'ok', art: 'warnung', text: 'Keine Warnung' });
        merke('https://www.spaceweatherlive.com/de.html', { s: 'ok', art: 'kp', text: 'Kp 2,3, ruhige Sonne' });

        // Wetter passend zu Jahreszeit und Uhrzeit
        const mittel = [1, 2, 6, 10, 15, 18, 20, 20, 15, 10, 5, 2][jetzt.getMonth()];
        const temp = (stunde) => Math.round((mittel + 4.5 * Math.cos((stunde - 15) / 24 * 2 * Math.PI)) * 10) / 10;
        const kurve = Array.from({ length: 25 }, (_, i) => {
            const h = (jetzt.getHours() + i) % 24;
            return { h: String(h).padStart(2, '0') + ' Uhr', t: temp(h), r: i > 9 && i < 14 ? [0.3, 0.9, 1.4, 0.4][i - 10] : 0 };
        });

        return {
            success: true, on: true, t: Math.floor(jetzt / 1000), ort: this.ort, links,
            kuma: [{ url: kuma, titel: 'Beispielhaus', s: aus ? 'down' : 'ok', ok: gut, n, beats, dienste }],
            wetter: { temp: kurve[0].t, code: 2, text: 'wolkig', wolken: 45, wind: 11, boeen: 24, kurve },
            warnungen: [],
            kp: { jetzt: 2.3, text: 'ruhige Sonne' },
            lage: aus ? { s: 'down', text: '1 Störung', satz: 'Gestört: Photovoltaik' } : { s: 'ok', text: 'Alles läuft', satz: 'Alles läuft' },
        };
    },

    einstellungen() {
        return {
            success: true,
            settings: { on: true, ort: this.ort, region: '', hosts: ['nas.internal:3001'] },
            hosts: [
                { host: 'nas.internal:3001', wofuer: 'Uptime Kuma', an: true },
                { host: 'energie.internal', wofuer: 'Energie-Dashboard', an: false },
            ],
        };
    },

    orte(name) {
        const bekannt = [
            { name: 'Leipzig', region: 'Sachsen, DE', lat: 51.34, lon: 12.37 },
            { name: 'Hamburg', region: 'Hamburg, DE', lat: 53.55, lon: 9.99 },
            { name: 'München', region: 'Bayern, DE', lat: 48.14, lon: 11.58 },
        ];
        const s = String(name || '').trim().toLowerCase();
        return { success: true, orte: s ? bekannt.filter(o => o.name.toLowerCase().startsWith(s)) : [] };
    },
};
