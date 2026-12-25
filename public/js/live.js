/**
 * RookyCMS — Live-Daten, Himmel, Lagezentrum und Standby.
 *
 * Der Server fragt Monitoring, Wetter und Warnungen ab (public/Live.php,
 * nur wenn eingeschaltet) und liefert ein fertiges Lagebild. Dieses Modul
 * zeigt es dort, wo der Link schon steht — als Leuchte am Link und als
 * Zeile im Kachelfuß.
 *
 * Eiserne Regel: Nichts hier darf eine Kachel höher machen. Leuchten sind
 * absolut gesetzt, der Kachelfuß hat seine Höhe auch ohne Inhalt, Kurven
 * liegen hinter dem Text. So bleibt die Seite gleich groß, egal ob Daten
 * da sind, fehlen oder gerade eintreffen (geprüft auf allen Breiten).
 *
 * Und keine Endlos-Animation: Eine Störung erkennt man an Farbe, Form und
 * Text, nicht am Blinken.
 */
const LIVE_KEY = 'cms-live';
const STANDBY_KEY = 'cms-standby';
const RANG = { ok: 0, unknown: 0, warn: 1, down: 2 };
const LAGE_ICON = { ok: 'i-haken', warn: 'i-achtung', down: 'i-achtung', unknown: 'i-puls' };

class Live {
    constructor(cms) {
        this.cms = cms;
        this.daten = null;
        this.himmel = document.getElementById('himmel');
        this.pille = document.getElementById('lage');
        this.zentrum = document.getElementById('zentrum');
        this.buehne = document.getElementById('standby');
        this.ruheTimer = null;
        this.uhrTimer = null;

        // Letztes Lagebild dieses Geräts: Seite öffnet sofort mit Leuchten,
        // statt dass sie eine Sekunde später aufspringen. Älter als eine
        // Stunde zählt nicht — ein altes „alles ruhig" wäre gelogen.
        try {
            const alt = JSON.parse(store.get(LIVE_KEY) || 'null');
            if (alt?.t > Date.now() / 1000 - 3600) this.daten = alt;
        } catch { /* egal */ }
    }

    start() {
        this.pille.addEventListener('click', () => this.zentrumOeffnen());
        this.zentrum.addEventListener('click', (e) => {
            if (e.target === this.zentrum || e.target.closest('[data-zu]')) this.zentrum.close();
        });
        this.bindSettings();
        this.bindStandby();
        this.holen();
        setInterval(() => { if (!document.hidden) this.holen(); }, 60000);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) { this.holen(); this.paintSky(); } });
        // Licht wandert: alle fünf Minuten neu malen (nur, wenn man den Himmel sieht)
        setInterval(() => { if (!document.hidden) this.paintSky(); }, 300000);
        let breite = innerWidth, hoehe = innerHeight, timer = null;
        addEventListener('resize', () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                // iOS meldet beim Scrollen kleine Höhenänderungen (Adressleiste) — kein Grund neu zu malen
                if (innerWidth === breite && Math.abs(innerHeight - hoehe) < 130) return;
                breite = innerWidth; hoehe = innerHeight;
                this.paintSky();
                if (!this.buehne.hidden) this.standbyMalen();
            }, 160);
        });
        this.paintSky();
    }

    async holen() {
        try {
            const r = await this.cms.fetchJSON('api.php?action=live');
            this.daten = r;
            store.set(LIVE_KEY, JSON.stringify(r));
        } catch {
            // Server nicht erreichbar: Lagebild verfällt nach zehn Minuten
            if (this.daten && this.daten.t < Date.now() / 1000 - 600) this.daten = { ...this.daten, on: false };
        }
        this.apply();
        this.paintSky();
        if (this.zentrum.open) this.zentrumFuellen();
        if (!this.buehne.hidden) this.standbyFuellen();
    }

    get an() { return this.daten?.on === true; }
    get ort() { return this.daten?.ort || window.cmsConfig?.ort || { name: '', lat: 51.16, lon: 10.45 }; }
    esc(s) { return this.cms.esc(s); }
    imVordergrund() { return !this.buehne.hidden || this.zentrum.open; }

    // ---------- Leuchten in den Kacheln ----------

    ledHTML(url) {
        const q = this.an ? this.daten.links?.[url] : null;
        return q ? `<span class="led" data-s="${q.s}" title="${this.esc(q.text)}"></span>` : '<span class="led led--leer"></span>';
    }

    /** Trägt das Lagebild in die gerenderten Kacheln ein. Ändert keine Höhe. */
    apply() {
        const links = this.an ? this.daten.links || {} : {};
        for (const tile of this.cms.grid.children) {
            const treffer = [], gezaehlt = new Set(); // „Öffnen" zeigt oft auf denselben Link wie der Text
            for (const a of tile.querySelectorAll('.tile__body a[href], .tile__link')) {
                const q = links[a.getAttribute('href')];
                if (q) {
                    a.dataset.s = q.s;
                    a.title = q.text;
                    a.setAttribute('aria-description', q.text);
                    const url = a.getAttribute('href').replace(/\/$/, '');
                    if (gezaehlt.has(url)) continue;
                    gezaehlt.add(url);
                    treffer.push({ ...q, name: a.classList.contains('tile__link') ? '' : a.textContent.trim(), url: a.getAttribute('href') });
                } else if (a.dataset.s) {
                    delete a.dataset.s; a.removeAttribute('title'); a.removeAttribute('aria-description');
                }
            }
            const zeile = tile.querySelector('.tile__live');
            const info = this.an ? this.kachelInfo(tile, treffer) : null;
            zeile.innerHTML = info?.html || '';
            tile.dataset.lage = info?.s || '';
            tile.querySelector('.tile__kurve')?.remove();
            if (info?.kurve) tile.insertAdjacentHTML('afterbegin', info.kurve);
        }

        const l = this.an ? this.daten.lage : null;
        this.pille.hidden = !l;
        if (l) {
            this.pille.dataset.s = l.s;
            this.pille.querySelector('.led').dataset.s = l.s;
            this.pille.querySelector('.lage__text').textContent = l.text;
            const w = this.daten.wetter;
            this.pille.querySelector('.lage__wetter').textContent = w ? `${Math.round(w.temp)}°` : '';
            this.pille.title = 'Lagezentrum öffnen (L)';
        }
    }

    /** Was im Fuß dieser Kachel steht: das Aussagekräftigste, das ihre Links hergeben. */
    kachelInfo(tile, treffer) {
        const d = this.daten;
        const hat = (art) => treffer.find(q => q.art === art);
        if (tile.dataset.category === 'wetter' && d.wetter) {
            const w = d.wetter;
            return {
                s: 'ok',
                html: `<b>${Math.round(w.temp)}°</b> ${this.esc(w.text)}`,
                kurve: this.kurve(w.kurve, 'tile__kurve'),
            };
        }
        const kuma = treffer.filter(q => q.art === 'kuma').map(q => d.kuma?.find(k => k.url === q.url)).filter(Boolean);
        if (kuma.length) {
            const k = kuma.reduce((a, b) => (b.n > a.n ? b : a));
            return { s: k.s, html: `${this.beats(k.beats, 26)}<b>${k.ok}/${k.n}</b>` };
        }
        if (hat('warnung')) {
            const n = d.warnungen?.length || 0;
            return n ? { s: 'warn', html: `<b>${n === 1 ? 'Warnung' : n + ' Warnungen'}</b> ${this.esc(d.warnungen[0].titel.replace(/^Amtliche\s+(UNWETTER)?WARNUNG\s+vor\s+/i, ''))}` } : { s: 'ok', html: `Keine Warnung${d.ort?.name ? ' für ' + this.esc(d.ort.name) : ''}` };
        }
        if (hat('kp') && d.kp) return { s: d.kp.jetzt >= 6 ? 'warn' : 'ok', html: `<b>Kp ${String(d.kp.jetzt).replace('.', ',')}</b> ${this.esc(d.kp.text)}` };
        if (!treffer.length) return null;
        const wert = treffer.reduce((s, q) => (RANG[q.s] > RANG[s] ? q.s : s), 'ok');
        const gestoert = treffer.filter(q => RANG[q.s] > 0);
        if (treffer.length === 1) {
            const q = treffer[0];
            return { s: q.s, html: this.esc(q.kurz || q.text) };
        }
        return {
            s: wert,
            html: gestoert.length
                ? `<b>${treffer.length - gestoert.length}/${treffer.length}</b> ${this.esc(gestoert.map(q => q.name || 'Hauptlink').join(', '))}`
                : `<b>${treffer.length}/${treffer.length}</b> ok`,
        };
    }

    /** Herzschlag-Balken wie in Uptime Kuma: ein Zeichen je Prüfung (1 ok, 0 aus, 2 wartet, 3 Wartung). */
    beats(folge, n) {
        const f = String(folge || '').slice(-n).padStart(n, '-');
        const aus = (f.match(/0/g) || []).length;
        return `<span class="beats" role="img" aria-label="${aus ? aus + ' Ausfälle in den letzten ' + n + ' Prüfungen' : 'keine Ausfälle in den letzten ' + n + ' Prüfungen'}">${[...f].map(c => `<i data-b="${c}"></i>`).join('')}</span>`;
    }

    /** Temperaturverlauf der nächsten 24 Stunden als Fläche (Regen als Balken). */
    kurve(punkte, klasse, beschriftet = false) {
        if (!punkte?.length) return '';
        const W = 400, H = 90, t = punkte.map(p => p.t);
        const lo = Math.min(...t), hi = Math.max(...t), sp = Math.max(4, hi - lo);
        const x = i => i / (punkte.length - 1) * W;
        const y = v => H - 16 - (v - lo) / sp * (H - 36);
        let d = `M0 ${y(t[0]).toFixed(1)}`;
        for (let i = 1; i < t.length; i++) { const m = (x(i - 1) + x(i)) / 2; d += `C${m.toFixed(1)} ${y(t[i - 1]).toFixed(1)} ${m.toFixed(1)} ${y(t[i]).toFixed(1)} ${x(i).toFixed(1)} ${y(t[i]).toFixed(1)}`; }
        const regen = punkte.map((p, i) => p.r > 0.05 ? `<rect class="regen" x="${(x(i) - 5).toFixed(1)}" y="${(H - Math.min(30, 6 + p.r * 12)).toFixed(1)}" width="10" height="40" rx="2"/>` : '').join('');
        const svg = `<svg class="kurve ${klasse}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${regen}<path class="flaeche" d="${d}L${W} ${H}L0 ${H}Z"/><path class="linie" d="${d}" vector-effect="non-scaling-stroke"/></svg>`;
        if (!beschriftet) return svg;
        const marken = punkte.map((p, i) => ({ ...p, i })).filter(p => p.i % 4 === 0);
        return `<div class="verlauf">${svg}<div class="verlauf__achse">${marken.map(p => `<span><b>${Math.round(p.t)}°</b>${this.esc(p.h)}</span>`).join('')}</div></div>`;
    }

    // ---------- Himmel ----------

    himmelDaten(gross) {
        const w = this.an ? this.daten.wetter : null;
        return {
            date: new Date(), lat: this.ort.lat, lon: this.ort.lon, gross,
            wetter: w ? { code: w.code, wolken: w.wolken, temp: w.temp } : null,
            lage: this.an ? this.daten.lage?.s : 'ok',
            kp: this.an ? this.daten.kp?.jetzt : 0,
        };
    }

    paintSky() {
        const el = document.documentElement;
        if (el.dataset.style !== 'himmel') return;
        Himmel.malen(this.himmel, { ...this.himmelDaten(false), nacht: el.dataset.theme === 'dark' });
    }

    // ---------- Lagezentrum ----------

    zentrumOeffnen() {
        if (!this.an) { this.settings(); return; }
        this.zentrumFuellen();
        if (!this.zentrum.open) this.zentrum.showModal();
    }

    zentrumFuellen() {
        const d = this.daten, e = (s) => this.esc(s);
        const zeit = (t) => new Date(t * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        // …/app und …/app/ sind dieselbe Seite, einmal genügt
        const alle = Object.entries(d.links || {}), da = new Set();
        const haus = alle.filter(([url, q]) => q.art === 'intern' && !da.has(url.replace(/\/$/, '')) && da.add(url.replace(/\/$/, '')))
            .sort((a, b) => RANG[b[1].s] - RANG[a[1].s]);
        const draussen = alle.filter(([, q]) => q.art === 'extern').sort((a, b) => RANG[b[1].s] - RANG[a[1].s]);
        const dienste = (d.kuma || []).reduce((n, k) => n + k.n, 0);
        const nLeute = [dienste ? `${dienste} Dienste im Haus` : '', haus.length ? `${haus.length} interne Seiten` : '', draussen.length ? `${draussen.length} Dienste draußen` : ''].filter(Boolean).join(' · ');
        const w = d.wetter;

        const kuma = (d.kuma || []).map(k => `
            <section class="z-karte z-kuma">
                <h3><a href="${e(k.url)}" target="_blank" rel="noopener">${e(k.titel)}</a><span class="z-zahl" data-s="${k.s}">${k.ok}/${k.n}</span></h3>
                <ul class="z-dienste">${[...k.dienste].sort((a, b) => RANG[b.s] - RANG[a.s]).map(s => `
                    <li data-s="${s.s}"><span class="led" data-s="${s.s}"></span><span class="z-name">${e(s.name)}</span>${this.beats(s.beats, 32)}<span class="z-wert">${s.s === 'down' ? 'gestört' : s.ms != null ? `${s.ms < 10 ? String(s.ms).replace('.', ',') : Math.round(s.ms)} ms` : 'ok'}</span><span class="z-up" title="Verfügbar in den letzten 24 Stunden">${s.up != null ? (s.up >= 99.95 ? '100' : String(s.up).replace('.', ',')) + ' %' : ''}</span></li>`).join('')}</ul>
            </section>`).join('');
        const liste = (titel, eintraege) => eintraege.length ? `
            <section class="z-karte"><h3>${titel}</h3><ul class="z-links">${eintraege.map(([url, q]) => `
                <li><a href="${e(url)}" target="_blank" rel="noopener" data-lage="${q.s}"><span class="led" data-s="${q.s}"></span><span class="z-name">${e(q.name || url)}${q.art === 'intern' && q.kachel && q.kachel !== q.name ? ` <em>${e(q.kachel)}</em>` : ''}</span><span class="z-text">${e(q.kurz || q.text)}</span></a></li>`).join('')}</ul></section>` : '';

        const wetter = w ? `
            <section class="z-karte z-wetter">
                <h3>${e(d.ort?.name || 'Wetter')}</h3>
                <div class="z-jetzt"><strong>${Math.round(w.temp)}°</strong><p>${e(w.text)}<br><span>Wind ${Math.round(w.wind)} km/h, Böen ${Math.round(w.boeen)}</span></p>${this.sonnenbogen()}</div>
                ${this.kurve(w.kurve, 'z-kurve', true)}
            </section>` : '';
        const warn = d.warnungen ? `
            <section class="z-karte"><h3>Warnungen des Bundes</h3>${d.warnungen.length ? `<ul class="z-warn">${d.warnungen.map(x => `<li data-stufe="${x.stufe}"><svg class="ico"><use href="#i-achtung"/></svg><span>${e(x.titel)}</span></li>`).join('')}</ul>` : '<p class="z-ruhig"><svg class="ico"><use href="#i-haken"/></svg>Keine Warnung</p>'}</section>` : '';
        const kp = d.kp ? `
            <section class="z-karte z-kp"><h3>Sonnenwetter</h3><div class="kp-skala" style="--kp:${d.kp.jetzt}"><i></i></div><p><b>Kp ${String(d.kp.jetzt).replace('.', ',')}</b> ${e(d.kp.text)}</p></section>` : '';

        // Namensnennung: Open-Meteo steht unter CC BY 4.0
        const link = (url, t) => `<a href="${url}" target="_blank" rel="noopener">${t}</a>`;
        const quellen = [w && `Wetter: ${link('https://open-meteo.com/', 'Open-Meteo')} (CC BY 4.0)`, d.warnungen && `Warnungen: ${link('https://warnung.bund.de/', 'BBK')}`, d.kp && `Kp-Index: ${link('https://www.swpc.noaa.gov/', 'NOAA SWPC')}`].filter(Boolean);

        this.zentrum.innerHTML = `
            <div class="zentrum__innen" data-s="${d.lage.s}">
                <header class="zentrum__kopf" data-s="${d.lage.s}">
                    <span class="z-ring"><svg class="ico"><use href="#${LAGE_ICON[d.lage.s]}"/></svg></span>
                    <div><h2 id="zentrum-titel">${e(d.lage.satz || d.lage.text)}</h2><p>${nLeute ? nLeute + ' · ' : ''}geprüft um ${zeit(d.t)}</p></div>
                    <button type="button" class="iconbtn" data-zu aria-label="Schließen"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
                </header>
                <div class="zentrum__raster"><div>${wetter}${warn}${kp}</div><div>${kuma}</div><div>${liste('Draußen', draussen)}${liste('Seiten im Haus', haus)}</div></div>
                ${DEMO ? '<p class="z-quellen">Beispielwerte der Demo</p>' : quellen.length ? `<p class="z-quellen">${quellen.join(' · ')}</p>` : ''}
            </div>`;
    }

    /** Tagesbogen der Sonne mit ihrem jetzigen Stand. */
    sonnenbogen() {
        const jetzt = new Date(), { auf, unter } = Himmel.auf_unter(jetzt, this.ort.lat, this.ort.lon);
        if (!auf || !unter) return '';
        const f = (jetzt - auf) / (unter - auf), da = f >= 0 && f <= 1;
        const p = Math.max(0, Math.min(1, f)), a = Math.PI * (1 - p);
        const uhr = (t) => t.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        return `<div class="bogen" role="img" aria-label="Sonnenaufgang ${uhr(auf)}, Sonnenuntergang ${uhr(unter)}">
            <svg viewBox="0 0 120 66" aria-hidden="true"><path class="bahn" d="M10 58a50 50 0 0 1 100 0"/><path class="horizont" d="M2 58h116"/>
            <circle class="sonne${da ? '' : ' unten'}" cx="${(60 + 50 * Math.cos(a)).toFixed(1)}" cy="${(58 - 50 * Math.sin(a)).toFixed(1)}" r="6"/></svg>
            <span>${uhr(auf)}</span><span>${uhr(unter)}</span></div>`;
    }

    // ---------- Standby ----------

    bindStandby() {
        const wach = () => {
            clearTimeout(this.ruheTimer);
            const min = Number(store.get(STANDBY_KEY) || 0);
            if (min > 0) this.ruheTimer = setTimeout(() => {
                if (this.cms.modal.hidden && !document.hidden) this.standby(true);
            }, min * 60000);
        };
        ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach(ev => addEventListener(ev, wach, { passive: true }));
        this.wach = wach;
        // Berührung weckt — und nur das: Der Tipp darf keinen Link darunter treffen
        this.buehne.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); this.standby(false); });
        document.addEventListener('keydown', (e) => {
            if (this.buehne.hidden) return;
            e.preventDefault(); e.stopPropagation();
            this.standby(false);
        }, true);
        wach();
    }

    standby(an) {
        if (an === !this.buehne.hidden) return;
        clearInterval(this.uhrTimer);
        if (an) {
            if (this.zentrum.open) this.zentrum.close();
            this.buehne.innerHTML = '<canvas class="sb-himmel"></canvas><div class="sb-inhalt"><p class="sb-datum"></p><p class="sb-uhr"></p><p class="sb-wetter"></p><p class="sb-lage"></p></div>';
            this.buehne.hidden = false;
            this.standbyMalen();
            this.standbyFuellen();
            this.buehne.focus({ preventScroll: true });
            let minute = -1;
            this.uhrTimer = setInterval(() => {
                const m = new Date().getMinutes();
                if (m === minute) return;
                minute = m;
                this.standbyFuellen();
                if (m % 5 === 0) this.standbyMalen();
            }, 1000);
            // Bildschirm anlassen, wo der Browser das erlaubt (nur über HTTPS)
            navigator.wakeLock?.request?.('screen').then(l => { this.sperre = l; }).catch(() => { /* dann eben nicht */ });
        } else {
            this.buehne.hidden = true;
            this.buehne.innerHTML = '';
            this.sperre?.release?.().catch(() => { /* egal */ });
            this.sperre = null;
            this.wach();
        }
        document.documentElement.classList.toggle('im-standby', an);
    }

    standbyMalen() {
        const c = this.buehne.querySelector('canvas');
        if (c) Himmel.malen(c, this.himmelDaten(true));
    }

    standbyFuellen() {
        const jetzt = new Date(), q = (s) => this.buehne.querySelector(s);
        if (!q('.sb-uhr')) return;
        q('.sb-uhr').textContent = jetzt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        q('.sb-datum').textContent = jetzt.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
        const d = this.an ? this.daten : null, w = d?.wetter;
        q('.sb-wetter').textContent = w ? `${Math.round(w.temp)}° ${w.text}` : '';
        q('.sb-lage').innerHTML = d?.lage ? `<span class="led" data-s="${d.lage.s}"></span>${this.esc(d.lage.satz || d.lage.text)}` : '';
        // Bei einer Störung hebt sich die ganze Zeile ab — das liest man quer durch die Küche
        this.buehne.dataset.s = d?.lage?.s || '';
        // Einbrennschutz: Der Inhalt wandert jede Minute um ein paar Pixel
        const m = jetzt.getHours() * 60 + jetzt.getMinutes();
        q('.sb-inhalt').style.transform = `translate(${Math.round(Math.sin(m / 7) * 14)}px, ${Math.round(Math.cos(m / 11) * 10)}px)`;
        this.buehne.classList.toggle('gedimmt', jetzt.getHours() >= 23 || jetzt.getHours() < 6);
    }

    // ---------- Menü „Aussehen und Anzeige" ----------

    menu(el, zu) {
        const min = Number(store.get(STANDBY_KEY) || 0);
        el.innerHTML = `
            <p class="menue-titel">Standby nach</p>
            <div class="wahl" role="radiogroup" aria-label="Standby nach">${[[0, 'Aus'], [2, '2 min'], [5, '5 min'], [15, '15 min']].map(([v, t]) => `<button type="button" role="radio" data-min="${v}" aria-checked="${v === min}">${t}</button>`).join('')}</div>
            <button type="button" class="menue-zeile" data-tun="standby"><svg class="ico" aria-hidden="true"><use href="#i-standby"/></svg>Standby jetzt<kbd>S</kbd></button>
            <button type="button" class="menue-zeile" data-tun="zentrum"><svg class="ico" aria-hidden="true"><use href="#i-puls"/></svg>Lagezentrum<kbd>L</kbd></button>
            <button type="button" class="menue-zeile" data-tun="live"><svg class="ico" aria-hidden="true"><use href="#i-regler"/></svg>Live-Daten einrichten</button>`;
        el.addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            if (b.dataset.min !== undefined) {
                el.querySelectorAll('[data-min]').forEach(x => x.setAttribute('aria-checked', x === b ? 'true' : 'false'));
                if (b.dataset.min === '0') store.remove(STANDBY_KEY); else store.set(STANDBY_KEY, b.dataset.min);
                this.wach();
                return;
            }
            zu();
            if (b.dataset.tun === 'standby') this.standby(true);
            if (b.dataset.tun === 'zentrum') this.zentrumOeffnen();
            if (b.dataset.tun === 'live') this.settings();
        });
    }

    // ---------- Einrichten (hinter dem Passwort) ----------

    settings() {
        this.cms.requireAuth(async () => {
            const f = document.getElementById('live-form');
            try {
                const r = await this.cms.fetchJSON('api.php?action=live-settings', { method: 'POST', body: new URLSearchParams(), authed: true });
                const s = r.settings;
                f.elements.on.checked = !!s.on;
                f.elements.name.value = s.ort.name || '';
                f.elements.lat.value = s.ort.lat; f.elements.lon.value = s.ort.lon;
                f.elements.region.value = s.region || '';
                document.getElementById('l-treffer').textContent = '';
                document.getElementById('l-hosts').innerHTML = r.hosts.length
                    ? r.hosts.map(h => `<label class="checkbox"><input type="checkbox" name="hosts" value="${this.esc(h.host)}"${h.an ? ' checked' : ''}> <span>${this.esc(h.host)} <em class="muted">${this.esc(h.wofuer)}</em></span></label>`).join('')
                    : '<p class="muted">Keine Kachel verlinkt einen Dienst im eigenen Netz.</p>';
                this.cms.openModal('live');
            } catch (err) {
                this.cms.toast(err.message, 'error');
                this.cms.closeModal();
            }
        });
    }

    bindSettings() {
        const f = document.getElementById('live-form'), treffer = document.getElementById('l-treffer');
        document.getElementById('l-suchen').addEventListener('click', async () => {
            treffer.textContent = 'Suche…';
            try {
                const r = await this.cms.fetchJSON('api.php?action=live-ort', { method: 'POST', body: new URLSearchParams({ name: f.elements.name.value }), authed: true });
                treffer.innerHTML = r.orte.length ? r.orte.map(o => `<button type="button" class="btn btn--ghost btn--sm" data-lat="${o.lat}" data-lon="${o.lon}" data-name="${this.esc(o.name)}">${this.esc(o.name)}${o.region ? ', ' + this.esc(o.region) : ''}</button>`).join('') : 'Nichts gefunden';
            } catch (err) { treffer.textContent = err.message; }
        });
        treffer.addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            f.elements.name.value = b.dataset.name; f.elements.lat.value = b.dataset.lat; f.elements.lon.value = b.dataset.lon;
            treffer.textContent = '';
        });
        f.addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(f);
            const body = new URLSearchParams({ on: fd.get('on') || '0', name: fd.get('name'), lat: fd.get('lat'), lon: fd.get('lon'), region: fd.get('region'), hosts: JSON.stringify(fd.getAll('hosts')) });
            try {
                await this.cms.fetchJSON('api.php?action=live-save', { method: 'POST', body, authed: true });
                this.cms.toast(fd.get('on') ? 'Live-Daten eingeschaltet' : 'Live-Daten ausgeschaltet', 'success');
                this.cms.closeModal();
                this.holen();
            } catch (err) { this.cms.toast(err.message, 'error'); }
        });
    }
}
