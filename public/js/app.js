/**
 * RookyCMS — Frontend.
 *
 * Architektur: Der Client hält den Zustand (this.entries, vom Server
 * geliefert) und rendert das Grid daraus. Jede Mutation (save/delete/
 * reorder) antwortet mit dem kompletten neuen Zustand — kein
 * location.reload() mehr, kein Flackern, keine verlorenen Eingaben.
 *
 * - Ein Modal für Auth / Create / Edit / Delete.
 * - Passwort wird NICHT gespeichert: jede Schutzaktion (Neu, Bearbeiten,
 *   Löschen, Verschieben) fragt es frisch ab; es lebt nur im RAM für
 *   genau diese eine Aktion und wird nach Abschluss/Abbruch verworfen.
 *   Nach dem Speichern ist man also automatisch wieder abgemeldet.
 * - Einträge haben stabile String-IDs (kein Index-Drift bei Reorder).
 * - Leises Polling: nur bei geänderter Version wird neu gerendert.
 */

// Tag/Nacht seit 1.3.0 in drei Stufen wie im Energietracker: automatisch
// (Standard, folgt dem Gerät — abends dunkel, morgens hell), immer hell,
// immer dunkel. Neuer Schlüssel, damit jedes Gerät nach dem Update auf
// „automatisch" startet; der alte (nur hell/dunkel) wird entfernt.
const THEME_KEY = 'cms-mode';
const LEGACY_THEME_KEY = 'cms-theme';
const MODES = ['system', 'light', 'dark'];
const MODE_LABEL = { system: 'automatisch (wie das Gerät)', light: 'immer hell', dark: 'immer dunkel' };
const STYLE_KEY = 'cms-style';

// localStorage kann blockiert sein (Safari privat, gesperrte Website-Daten)
// und wirft dann schon beim Zugriff — Theme/Stil gelten dann nur bis zum
// Neuladen, die App läuft trotzdem.
const store = {
    ram: {},
    get(key) { try { return localStorage.getItem(key); } catch { return this.ram[key] ?? null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { this.ram[key] = value; } },
    remove(key) { try { localStorage.removeItem(key); } catch { delete this.ram[key]; } },
};

// Öffentliche Demo (GitHub Pages, kein PHP): tools/build-demo.sh rendert
// index.php einmal mit den Demo-Daten vor und setzt data-demo an <html>.
// Dann beantwortet demoFetch() die API lokal: alles lässt sich ausprobieren,
// gespeichert wird nichts. Eine normale Installation läuft hier nie hinein.
const DEMO = document.documentElement.hasAttribute('data-demo');
const DEMO_PASSWORD = '1234';
const DEMO_REPO = 'https://github.com/Bingerminger/RookyCMS';
const DEMO_MSG = 'In der Demo wird nichts gespeichert — RookyCMS selbst installieren: siehe GitHub.';

// Auswählbare Stile, jeder mit Tag- und Nachtansicht (css/themes.css; die
// Vorschaubilder im Menü sind reines CSS, Klasse stil--<id>). Dieselbe Liste
// steht im Vor-Paint-Skript in index.php (tools/selftest.php prüft beides).
const STYLES = [
    { id: 'aurora',  label: 'Aurora' },
    { id: 'energie', label: 'Energie' },
    { id: 'himmel',  label: 'Himmel' },
    { id: 'prisma',  label: 'Prisma' },
];
// Frühere Stile → ihre Nachfolger (gespeicherte Auswahl bleibt sinnvoll)
const LEGACY_STYLES = { mono: 'energie', fluent: 'energie', nord: 'energie', klar: 'energie', schiefer: 'energie', ubuntu: 'prisma', minze: 'prisma' };

class CMS {
    constructor() {
        this.entries = window.cmsEntries || [];
        this.version = window.cmsConfig?.version || '';
        this.filter = 'all';
        this.search = '';
        this.modal = document.getElementById('modal');
        this.grid = document.getElementById('bento');
        this.toasts = document.getElementById('toasts');
        this.pendingAuthFn = null;
        this.pwd = null; // Passwort nur im RAM, nur für die laufende Aktion
        this.draggingId = null;
        this.firstRender = true;
        this.previewSeq = 0;
        this.imageReady = null;  // läuft gerade das Verkleinern eines Fotos?
        this.lastFocus = null;   // wohin der Fokus nach dem Modal zurückgeht
        // Demo: zuletzt „gespeicherte" Reihenfolge, damit ein abgebrochenes
        // Verschieben wie im Echtbetrieb zurückspringt.
        this.demoSaved = this.entries.slice();

        // Altbestand aufräumen: frühere Versionen hielten das Passwort
        // im sessionStorage — auf Bestandsgeräten entfernen.
        try { sessionStorage.removeItem('cms-pwd'); } catch { /* egal */ }

        // Kategorie-Metadaten (Label/Icon/Hue) aus den PHP-gerenderten Chips lesen
        this.categories = {};
        document.querySelectorAll('#filter-chips .chip').forEach(chip => {
            this.categories[chip.dataset.category] = {
                label: chip.querySelector('.chip__label')?.textContent.trim() || chip.dataset.category,
                hue: chip.style.getPropertyValue('--hue').trim() || '220',
                h: chip.style.getPropertyValue('--h').trim() || '262',
            };
        });

        this.init();
    }

    init() {
        if (DEMO) this.showDemoBanner();
        this.live = new Live(this); // Status, Wetter, Himmel, Lagezentrum, Standby (js/live.js)
        this.bindTheme();
        this.bindStyle();
        this.bindSearch();
        this.bindFilters();
        this.bindGrid();
        this.bindNewButtons();
        this.bindModal();
        this.bindMarkdownEditor();
        this.bindFileDrop();
        this.bindKeyboard();
        this.render();
        this.setupPolling();
        this.live.start();
        // Die Schrift der Stile Energie und Prisma trifft nach dem ersten Bild
        // ein und läuft anders — danach neu messen, sonst passen die Höhen nicht.
        document.fonts?.addEventListener?.('loadingdone', () => this.layoutTiles());

        // Bei Größen-/Orientierungswechsel ändern sich Umbrüche → neu messen.
        // WICHTIG: nur auf BREITEN-Änderung reagieren — iOS Safari feuert
        // resize beim Scrollen (Adressleiste minimiert sich), und ein
        // Relayout dabei ließ die Seite zucken und nach oben springen.
        let resizeTimer = null;
        let lastWidth = window.innerWidth;
        window.addEventListener('resize', () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (window.innerWidth !== lastWidth) {
                    lastWidth = window.innerWidth;
                    this.layoutTiles();
                }
            }, 120);
        });
    }

    // ---------- State ----------
    applyState(state) {
        if (!state || !Array.isArray(state.entries)) return;
        this.entries = state.entries;
        this.version = state.version || this.version;
        this.render();
    }

    findEntry(id) {
        return this.entries.find(e => e.id === id) || null;
    }

    // ---------- Rendering ----------
    esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    /** Dateiname für url('…'): encodeURIComponent lässt ' ( ) stehen — die beenden sonst den CSS-String. */
    uploadPath(name) {
        return encodeURIComponent(name).replace(/['()]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    }

    formatDate(iso) {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
        return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
    }

    visibleEntries() {
        return this.entries.filter(e => {
            const matchCat = this.filter === 'all' || e.category === this.filter;
            if (!matchCat) return false;
            if (!this.search) return true;
            const hay = `${e.title}\n${e.plain || ''}\n${(e.tags || []).join(' ')}`.toLowerCase();
            return hay.includes(this.search);
        });
    }

    tileHTML(e) {
        const cat = this.categories[e.category] || this.categories.all || { label: e.category, hue: '220', h: '262' };
        const id = this.esc(e.id);
        const tone = e.tone || { h: 260, k: 1, photo: true };
        const tags = (e.tags || []).slice(0, 4)
            .map(t => `<span class="tag">#${this.esc(t)}</span>`).join('');
        const cover = e.image
            ? `<div class="tile__cover" style="background-image:url('uploads/${this.uploadPath(e.image)}')"></div>`
            : '';
        // href prüft der Server (CmsManager::isSafeUrl) — javascript: & Co. kommen leer an
        const link = e.href
            ? `<a class="tile__link" href="${this.esc(e.href)}" target="_blank" rel="noopener" draggable="false">Öffnen
                 <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg></a>`
            : '<span></span>';

        return `<article
            class="tile size-${this.esc(e.size)} tile--${this.esc(e.category)}${e.image ? ' has-image' : ''}${e.image && tone.photo ? ' is-photo' : ''}"
            data-id="${id}" data-category="${this.esc(e.category)}"
            style="--hue: ${this.esc(cat.hue)}; --h: ${Number(tone.h)}; --k: ${Number(tone.k)}; --hc: ${this.esc(cat.h)}" draggable="true" aria-labelledby="t-${id}">
            ${cover}
            <svg class="ico tile__mark" aria-hidden="true"><use href="#k-${this.esc(e.category)}"/></svg>
            <div class="tile__head">
                <span class="tile__badge"><span class="dot"></span><svg class="ico" aria-hidden="true"><use href="#k-${this.esc(e.category)}"/></svg>${this.esc(cat.label)}</span>
                ${tags ? `<div class="tile__tags">${tags}</div>` : ''}
                ${e.featured ? '<span class="tile__star" title="Hervorgehoben">★</span>' : ''}
                <div class="tile__actions">
                    <button type="button" class="iconbtn iconbtn--ghost js-edit" title="Bearbeiten" aria-label="Bearbeiten" draggable="false">
                        <svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="m13 6 4 4" stroke="currentColor" stroke-width="2"/></svg>
                    </button>
                    <button type="button" class="iconbtn iconbtn--ghost js-delete" title="Löschen" aria-label="Löschen" draggable="false">
                        <svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </button>
                    <button type="button" class="iconbtn iconbtn--ghost js-grip" title="Verschieben" aria-label="Verschieben">
                        <svg viewBox="0 0 24 24"><g fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></g></svg>
                    </button>
                </div>
            </div>
            <h3 class="tile__title" id="t-${id}">${this.esc(e.title)}</h3>
            <div class="tile__body">${e.html || ''}</div>
            <div class="tile__foot">
                ${link}
                <span class="tile__live"></span>
                <span class="tile__date">${this.esc(this.formatDate(e.created_at))}</span>
            </div>
        </article>`;
    }

    render() {
        // Scroll-Position über den Neuaufbau retten — sonst springt die
        // Seite bei Polling-Updates oder nach Save/Delete nach oben.
        const sx = window.scrollX, sy = window.scrollY;

        const visible = this.visibleEntries();
        this.grid.classList.toggle('bento--animate', this.firstRender);
        this.grid.innerHTML = visible.map(e => this.tileHTML(e)).join('');
        this.firstRender = false;

        const empty = document.getElementById('empty');
        if (empty) empty.hidden = this.entries.length > 0;
        const none = document.getElementById('noresults');
        if (none) none.hidden = visible.length > 0 || this.entries.length === 0;

        this.updateCategoryCounts();
        this.live.apply(); // vor dem Messen — ändert aber nie eine Höhe
        this.layoutTiles();
        // instant statt smooth — das CSS hat scroll-behavior: smooth,
        // der Restore darf aber keine sichtbare Scroll-Animation auslösen
        const html = document.documentElement;
        const prevBehavior = html.style.scrollBehavior;
        html.style.scrollBehavior = 'auto';
        window.scrollTo(sx, sy);
        html.style.scrollBehavior = prevBehavior;
    }

    /**
     * Masonry: misst die natürliche Inhaltshöhe jeder Kachel und setzt
     * ihren grid-row-span im 2px-Raster (ROW_UNIT) — so zeigt jede
     * Kachel ihren KOMPLETTEN Inhalt, das Grid packt trotzdem dicht.
     * ROW_UNIT muss zu grid-auto-rows, GAP zu --gap im CSS passen.
     */
    layoutTiles() {
        const ROW_UNIT = 2;
        const GAP = 12; // muss zu --gap im CSS passen
        const tiles = [...this.grid.children];
        if (!tiles.length) return;
        // Das Grid streckt die Kacheln nicht (align-items: start): Ihre Höhe
        // ist auch mit gesetztem Span die Inhaltshöhe, Zurücksetzen ist
        // unnötig. Bis 1.2 wurde vorher alles auf „auto" gesetzt — das Grid
        // fiel kurz zusammen, der Scrollbalken verschwand, die Kacheln wurden
        // breiter und zu niedrig gemessen und ragten danach ineinander.
        // Kommt oder geht der Scrollbalken durchs Setzen, wird einmal nachgemessen.
        for (let pass = 0; pass < 2; pass++) {
            const width = this.grid.clientWidth;
            const heights = tiles.map(t => t.getBoundingClientRect().height);
            tiles.forEach((t, i) => {
                t.style.gridRowEnd = 'span ' + Math.max(1, Math.ceil((heights[i] + GAP) / ROW_UNIT));
            });
            if (this.grid.clientWidth === width) break;
        }
    }

    updateCategoryCounts() {
        const counts = { all: this.entries.length };
        this.entries.forEach(e => {
            // „Alle" ist zugleich eine Kategorie (Vorauswahl) — sonst zählte sie doppelt
            if (e.category !== 'all') counts[e.category] = (counts[e.category] || 0) + 1;
        });
        document.querySelectorAll('[data-count]').forEach(el => {
            el.textContent = counts[el.dataset.count] ?? 0;
        });
    }

    // ---------- Theme ----------
    /**
     * Tag/Nacht: Der Knopf schaltet automatisch → hell → dunkel. Das Symbol
     * zeigt, was gerade gilt (Sonne/Mond), das „A" am Knopf die Automatik;
     * jeder Klick meldet kurz den neuen Modus — der Schritt auf
     * „automatisch" ändert oft nichts Sichtbares. Im Automatikmodus folgt
     * die Ansicht dem Gerät auch während sie offen ist (Wand-Tablet abends).
     */
    bindTheme() {
        store.remove(LEGACY_THEME_KEY);
        const btn = document.getElementById('theme-toggle');
        const badge = document.createElement('span');
        badge.className = 'theme-badge';
        badge.textContent = 'A';
        badge.setAttribute('aria-hidden', 'true');
        btn.appendChild(badge);

        const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
        const mode = () => { const m = store.get(THEME_KEY); return m === 'light' || m === 'dark' ? m : 'system'; };
        const apply = () => {
            const m = mode();
            const theme = m === 'system' ? (mq?.matches ? 'light' : 'dark') : m;
            document.documentElement.setAttribute('data-theme', theme);
            badge.hidden = m !== 'system';
            this.live.paintSky();
            const label = `Darstellung: ${MODE_LABEL[m]}`;
            btn.title = label;
            btn.setAttribute('aria-label', label);
            this.syncBrowserColors();
        };
        let notice = null;
        btn.addEventListener('click', () => {
            const next = MODES[(MODES.indexOf(mode()) + 1) % MODES.length];
            if (next === 'system') store.remove(THEME_KEY); else store.set(THEME_KEY, next);
            apply();
            notice?.remove();
            notice = this.toast(`Darstellung: ${MODE_LABEL[next]}`, 'info', 2500);
        });
        const onSystemChange = () => { if (mode() === 'system') apply(); };
        if (mq?.addEventListener) mq.addEventListener('change', onSystemChange);
        else mq?.addListener?.(onSystemChange); // Safari < 14
        apply();
    }

    /** Statusleiste (theme-color) und Browser-Steuerelemente passend zu Stil + Tag/Nacht. */
    syncBrowserColors() {
        const root = document.documentElement;
        const bg = getComputedStyle(root).getPropertyValue('--bg-0').trim();
        if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
    }

    // ---------- Stil-Umschalter (Popover) ----------
    // Zweite Theming-Dimension: data-style. Die Auswahl schaltet sofort um
    // und bleibt in localStorage; der Tag/Nacht-Schalter kehrt jeden Stil
    // unabhängig um. Das Passwort ist hier nicht im Spiel (reine Ansicht).
    bindStyle() {
        const valid = new Set(STYLES.map(s => s.id));
        let current = store.get(STYLE_KEY) || 'aurora';
        if (LEGACY_STYLES[current]) {
            current = LEGACY_STYLES[current];
            store.set(STYLE_KEY, current);
        }
        if (!valid.has(current)) current = 'aurora';
        document.documentElement.setAttribute('data-style', current);
        this.syncBrowserColors();

        const toggle = document.getElementById('style-toggle');
        const menu = document.getElementById('style-menu');
        if (!toggle || !menu) return;

        menu.innerHTML = `<div class="stile" role="radiogroup" aria-label="Stil">${STYLES.map(s => `
            <button type="button" class="style-opt" role="radio" data-style-id="${s.id}" aria-checked="false">
                <span class="stil stil--${s.id}" aria-hidden="true"><i></i><i></i><i></i></span>
                <span class="style-opt__name">${s.label}</span>
            </button>`).join('')}</div><div class="style-menu__extra"></div>`;
        this.live.menu(menu.querySelector('.style-menu__extra'), () => { close(); toggle.focus({ preventScroll: true }); });

        const opts = Array.from(menu.querySelectorAll('.style-opt'));
        const markActive = (id) => opts.forEach(o => {
            const active = o.dataset.styleId === id;
            o.classList.toggle('is-active', active);
            o.setAttribute('aria-checked', active ? 'true' : 'false');
        });
        markActive(current);

        const open = () => { menu.hidden = false; toggle.setAttribute('aria-expanded', 'true'); };
        const close = () => { menu.hidden = true;  toggle.setAttribute('aria-expanded', 'false'); };

        toggle.addEventListener('click', (e) => {
            e.stopPropagation();
            menu.hidden ? open() : close();
        });

        opts.forEach(o => o.addEventListener('click', () => {
            const id = o.dataset.styleId;
            document.documentElement.setAttribute('data-style', id);
            store.set(STYLE_KEY, id);
            markActive(id);
            // Menü bleibt offen: Stile will man vergleichen. Schriften laufen
            // unterschiedlich → neu messen.
            this.layoutTiles();
            this.live.paintSky();
            this.syncBrowserColors();
        }));

        // Klick außerhalb bzw. Escape schließt das Popover
        document.addEventListener('click', (e) => {
            if (!menu.hidden && !menu.contains(e.target) && !toggle.contains(e.target)) close();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !menu.hidden) { close(); toggle.focus(); }
        });
    }

    // ---------- Search & Filter ----------
    bindSearch() {
        const input = document.getElementById('search');
        this.bindSchnellstart(input);
        let timer = null;
        input.addEventListener('input', (e) => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                this.search = e.target.value.trim().toLowerCase();
                this.render();
            }, 200);
        });
    }

    /**
     * Schnellstart: Unter dem Suchfeld stehen die passenden LINKS aus allen
     * Kacheln — meistbenutzte zuerst, ohne Eingabe die Favoriten dieses
     * Geräts. „unifi", Enter, offen: kein Suchen nach dem richtigen „Hier".
     */
    bindSchnellstart(input) {
        const box = document.getElementById('schnellstart');
        const oft = () => { try { return JSON.parse(store.get('cms-oft') || '{}') || {}; } catch { return {}; } };
        let treffer = [], aktiv = -1;

        const zeigen = (offen) => {
            box.hidden = !offen;
            input.setAttribute('aria-expanded', offen ? 'true' : 'false');
            if (!offen) { aktiv = -1; input.removeAttribute('aria-activedescendant'); }
        };
        const markieren = (i) => {
            aktiv = i;
            box.querySelectorAll('[role=option]').forEach((el, n) => {
                el.setAttribute('aria-selected', n === i ? 'true' : 'false');
                if (n === i) { input.setAttribute('aria-activedescendant', el.id); el.scrollIntoView({ block: 'nearest' }); }
            });
        };
        const suchen = () => {
            const worte = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
            const zaehler = oft();
            treffer = this.linkIndex()
                .filter(l => worte.every(w => l.hay.includes(w)))
                .map(l => ({ ...l, n: zaehler[l.url] || 0, kopf: worte.length && l.label.toLowerCase().startsWith(worte[0]) ? 1 : 0 }))
                .filter(l => worte.length || l.n > 0)
                .sort((a, b) => b.kopf - a.kopf || b.n - a.n)
                .slice(0, 8);
            box.innerHTML = (worte.length ? '' : '<p class="schnellstart__titel">Oft geöffnet</p>') + treffer.map((l, i) => `
                <a role="option" id="ss-${i}" aria-selected="false" class="schnellstart__link" href="${this.esc(l.url)}" target="_blank" rel="noopener" tabindex="-1">
                    ${this.live.ledHTML(l.url)}<span class="schnellstart__name">${this.esc(l.label)}</span><span class="schnellstart__ort">${this.esc(l.ort)}</span></a>`).join('');
            zeigen(treffer.length > 0);
        };

        input.addEventListener('input', suchen);
        input.addEventListener('focus', suchen);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { if (!box.hidden) { e.stopPropagation(); zeigen(false); } else input.blur(); return; }
            if (box.hidden || !treffer.length) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                markieren((aktiv + (e.key === 'ArrowDown' ? 1 : -1) + treffer.length) % treffer.length);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                box.querySelectorAll('[role=option]')[Math.max(aktiv, 0)]?.click();
            }
        });
        document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#search-box')) zeigen(false); });
        // Jeder geöffnete Link zählt für die Reihenfolge (nur auf diesem Gerät)
        document.addEventListener('click', (e) => {
            const a = e.target.closest('.tile__body a, .tile__link, .schnellstart__link, .zentrum a');
            if (!a) return;
            const z = oft(), url = a.getAttribute('href');
            z[url] = (z[url] || 0) + 1;
            store.set('cms-oft', JSON.stringify(Object.fromEntries(Object.entries(z).sort((x, y) => y[1] - x[1]).slice(0, 60))));
            if (a.closest('#schnellstart')) zeigen(false);
        });
    }

    /** Alle Links aller Kacheln. „Hier" & Co. sagen nichts — dann hilft der Kacheltitel. */
    linkIndex() {
        if (this.links?.version === this.version && this.links.count === this.entries.length) return this.links.liste;
        const liste = [], gesehen = new Set();
        const dazu = (url, text, e) => {
            if (!url || gesehen.has(url)) return;
            gesehen.add(url);
            let host = '';
            try { host = new URL(url, location.href).hostname.replace(/^www\./, ''); } catch { /* bleibt leer */ }
            const nichtssagend = !text || /^(hier|öffnen|link|direkt|klick|mehr)$/i.test(text);
            const titel = e.title.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').trim();
            const label = nichtssagend ? titel : text;
            liste.push({ url, label, ort: nichtssagend ? host : titel, hay: `${label} ${titel} ${host} ${(e.tags || []).join(' ')}`.toLowerCase() });
        };
        for (const e of this.entries) {
            dazu(e.href, '', e);
            const t = document.createElement('template');
            t.innerHTML = e.html || '';
            t.content.querySelectorAll('a[href]').forEach(a => dazu(a.getAttribute('href'), a.textContent.trim(), e));
        }
        this.links = { version: this.version, count: this.entries.length, liste };
        return liste;
    }

    bindFilters() {
        document.querySelectorAll('#filter-chips .chip').forEach(chip => {
            chip.addEventListener('click', () => {
                document.querySelectorAll('#filter-chips .chip')
                    .forEach(c => { c.classList.remove('is-active'); c.setAttribute('aria-pressed', 'false'); });
                chip.classList.add('is-active');
                chip.setAttribute('aria-pressed', 'true');
                this.filter = chip.dataset.category;
                this.render();
            });
        });
    }

    // ---------- Grid: Delegation für Edit/Delete + Drag & Drop ----------
    bindGrid() {
        this.grid.addEventListener('click', (e) => {
            const tile = e.target.closest('.tile');
            if (!tile) return;
            if (e.target.closest('.js-edit'))   this.openEdit(tile.dataset.id);
            if (e.target.closest('.js-delete')) this.openDelete(tile.dataset.id);
        });

        this.grid.addEventListener('dragstart', (e) => {
            const tile = e.target.closest('.tile');
            if (!tile) return;
            // Drag nicht von Edit/Delete-Buttons aus starten (Grip ist ok)
            if (e.target.closest('.tile__actions') && !e.target.closest('.js-grip')) {
                e.preventDefault();
                return;
            }
            this.draggingId = tile.dataset.id;
            tile.classList.add('is-dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', this.draggingId);
        });

        this.grid.addEventListener('dragend', () => {
            this.draggingId = null;
            this.grid.querySelectorAll('.is-dragging, .drag-over')
                .forEach(t => t.classList.remove('is-dragging', 'drag-over'));
        });

        // dragover auf dem Grid erlaubt auch Drops in den Freiraum (ans Ende)
        this.grid.addEventListener('dragover', (e) => {
            if (!this.draggingId) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const tile = e.target.closest('.tile');
            this.grid.querySelectorAll('.drag-over').forEach(t => t.classList.remove('drag-over'));
            if (tile && tile.dataset.id !== this.draggingId) {
                tile.classList.add('drag-over');
            }
        });

        this.grid.addEventListener('drop', (e) => {
            if (!this.draggingId) return;
            e.preventDefault();
            const targetTile = e.target.closest('.tile');
            // Vor dem Verschieben freigeben: moveEntry rendert neu, die gezogene
            // Kachel ist dann weg und ihr dragend erreicht das Grid nie. Bis 1.3
            // blieb draggingId gesetzt, und das Polling stand bis zum Neuladen.
            const id = this.draggingId;
            this.draggingId = null;
            this.moveEntry(id, targetTile, e);
        });

        // Tastatur: Griff fokussieren, Pfeiltasten schieben, Enter (oder
        // Verlassen des Griffs) speichert — erst dann kommt die Passwortfrage.
        this.grid.addEventListener('keydown', (e) => {
            const griff = e.target.closest('.js-grip');
            if (!griff) return;
            const id = griff.closest('.tile').dataset.id;
            const schritt = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
            if (e.key === 'Enter' && this.draggingId) { e.preventDefault(); this.draggingId = null; this.persistOrder(); }
            if (!schritt) return;
            e.preventDefault();
            const from = this.entries.findIndex(en => en.id === id), to = from + schritt;
            if (to < 0 || to >= this.entries.length) return;
            this.draggingId = null; // das Neurendern löst focusout aus, das ist kein Verlassen
            this.entries.splice(to, 0, ...this.entries.splice(from, 1));
            this.render();
            this.draggingId = id;
            this.grid.querySelector(`[data-id="${id}"] .js-grip`)?.focus();
        });
        this.grid.addEventListener('focusout', (e) => {
            if (e.target.closest('.js-grip') && this.draggingId && e.relatedTarget) { this.draggingId = null; this.persistOrder(); }
        });
    }

    /**
     * Verschiebt einen Eintrag im Datenmodell und rendert neu — dadurch
     * entspricht die Anzeige immer exakt der gespeicherten Reihenfolge
     * (behebt den Bug beim Verschieben der letzten Kachel: Drop in den
     * Freiraum hängt ans Ende an, und es gibt keinen Index-Drift mehr).
     */
    moveEntry(id, targetTile, event) {
        const from = this.entries.findIndex(en => en.id === id);
        if (from < 0) return;

        // Kurz angefasst und auf sich selbst losgelassen: nichts verschieben
        if (targetTile?.dataset.id === id) return;

        let to;
        if (!targetTile) {
            to = this.entries.length - 1; // Freiraum → ans Ende
        } else {
            const targetId = targetTile.dataset.id;
            const rect = targetTile.getBoundingClientRect();
            const after = (event.clientY - rect.top) > rect.height / 2
                       || (event.clientX - rect.left) > rect.width / 2;
            to = this.entries.findIndex(en => en.id === targetId);
            if (to < 0) return;
            if (after) to += 1;
            if (from < to) to -= 1; // Entnahme verschiebt die Zielposition
        }

        if (to === from) return;
        const [moved] = this.entries.splice(from, 1);
        this.entries.splice(to, 0, moved);
        this.render();
        this.persistOrder();
    }

    persistOrder() {
        const ids = this.entries.map(en => en.id);
        this.requireAuth(async () => {
            try {
                const r = await this.fetchJSON('api.php?action=reorder', {
                    method: 'POST',
                    body: new URLSearchParams({ order: JSON.stringify(ids) }),
                    authed: true,
                });
                if (r && r.success) {
                    this.applyState(r);
                    this.toast(DEMO ? 'Reihenfolge geändert — in der Demo bis zum Neuladen' : 'Reihenfolge gespeichert', 'success');
                }
            } catch (err) {
                this.toast(err.message || 'Sortieren fehlgeschlagen', 'error');
                this.refreshFromServer(true); // Server-Zustand zurückholen statt Reload
            } finally {
                // Auth-Dialog schließen + Passwort verwerfen (Reorder hat
                // keinen eigenen Modal-Slot, der das übernehmen würde)
                this.closeModal();
            }
        });
    }

    bindNewButtons() {
        const open = () => this.openCreate();
        document.getElementById('new-entry')?.addEventListener('click', open);
        document.getElementById('new-entry-empty')?.addEventListener('click', open);
    }

    // ---------- Modal ----------
    bindModal() {
        this.modal.querySelectorAll('[data-close]').forEach(el =>
            // Daneben getippt (Tastatur weg wollen) ist kein „Verwerfen"
            el.addEventListener('click', () => { if (!el.matches('.modal__backdrop') || this.darfZu()) this.closeModal(); })
        );
        ['input', 'pointerdown', 'keydown'].forEach(ev => this.modal.addEventListener(ev, () => this.ruheUhr()));

        document.getElementById('auth-form').addEventListener('submit', (e) => {
            e.preventDefault();
            this.verifyAndContinue(document.getElementById('auth-password').value);
        });

        const form = document.getElementById('entry-form');
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            this.submitEntry(form);
        });

        document.getElementById('confirm-delete').addEventListener('click', () => {
            this.confirmDelete();
        });
    }

    bindKeyboard() {
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !this.modal.hidden) {
                if (this.darfZu()) this.closeModal();
                return;
            }
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && this.modal.hidden) {
                e.preventDefault();
                document.getElementById('search').focus();
                return;
            }
            const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
            if (e.key === '/' && !typing && this.modal.hidden) {
                e.preventDefault();
                document.getElementById('search').focus();
            }
            if (e.metaKey || e.ctrlKey || e.altKey || typing || !this.modal.hidden || this.live.imVordergrund()) return;
            const taste = e.key.toLowerCase();
            if (taste === 'n') { e.preventDefault(); this.openCreate(); }
            if (taste === 'l') { e.preventDefault(); this.live.zentrumOeffnen(); }
            if (taste === 's') { e.preventDefault(); this.live.standby(true); }
        });
    }

    showSlot(name) {
        this.modal.querySelectorAll('.modal__slot').forEach(s => {
            s.classList.toggle('is-active', s.dataset.slot === name);
        });
    }

    openModal(slot) {
        this.showSlot(slot);
        if (this.modal.hidden) this.lastFocus = document.activeElement;
        this.modal.hidden = false;
        // Der Rest der Seite ist solange nicht erreichbar (Tab-Taste, Screenreader)
        this.hinterModal(true);
        this.ruheUhr();
        requestAnimationFrame(() => {
            const focusable = this.modal.querySelector('.modal__slot.is-active input:not([type=hidden]), .modal__slot.is-active textarea, .modal__slot.is-active select, .modal__slot.is-active button.btn--primary, .modal__slot.is-active button.btn--danger');
            focusable?.focus();
        });
    }

    /** Stand des Formulars, um ungespeicherte Eingaben zu erkennen. */
    formStand() {
        return JSON.stringify([...new FormData(document.getElementById('entry-form'))].map(([k, v]) => [k, v instanceof File ? v.name + v.size : v]));
    }

    formOffen() {
        return !this.modal.hidden && !!this.modal.querySelector('.modal__slot.is-active[data-slot=form]');
    }

    /** Esc oder Tipp neben das Formular: bei ungespeicherten Eingaben nicht einfach zumachen. */
    darfZu() {
        if (!this.formOffen() || this.formStand() === this.formAnfang) return true;
        this.toast('Noch nicht gespeichert — „Abbrechen" verwirft die Eingaben', 'info');
        return false;
    }

    /**
     * Drei Minuten ohne Eingabe: Das Wand-Tablet gehört allen, ein offener
     * Dialog darf nicht angemeldet stehen bleiben (und hält das Polling an).
     * Angefangene Eingaben bleiben, nur das Passwort ist dann weg.
     */
    ruheUhr() {
        clearTimeout(this.ruheTimer);
        this.ruheTimer = setTimeout(() => {
            if (this.modal.hidden) return;
            if (this.formOffen() && this.formStand() !== this.formAnfang) this.pwd = null;
            else this.closeModal();
        }, 180000);
    }

    hinterModal(sperren) {
        document.querySelectorAll('.topbar, main.page, .site-foot').forEach(el => { el.inert = sperren; });
    }

    closeModal() {
        // Wurde der Passwort-Dialog abgebrochen (bevor die Aktion lief)?
        const authAborted = this.pendingAuthFn !== null;
        clearTimeout(this.ruheTimer);
        this.modal.hidden = true;
        this.hinterModal(false);
        if (this.lastFocus?.isConnected) this.lastFocus.focus({ preventScroll: true });
        this.lastFocus = null;
        this.pendingAuthFn = null;
        // Abmelden: nach Speichern/Löschen wie auch bei Abbruch wird das
        // Passwort verworfen — die nächste Aktion fragt wieder danach.
        this.pwd = null;
        document.getElementById('auth-password').value = '';
        if (authAborted) {
            // z. B. Drag&Drop lokal umsortiert, aber Passwort abgebrochen:
            // Server-Zustand zurückholen, damit die Anzeige wieder stimmt.
            this.refreshFromServer(true);
        }
    }

    // ---------- Auth: gate ----------
    /**
     * Fragt IMMER das Passwort ab (kein Cache): erst nach erfolgreichem
     * verify läuft fn(). Das Passwort steht dann in this.pwd für die
     * unmittelbar folgende Aktion und wird danach verworfen.
     */
    requireAuth(fn) {
        this.pwd = null;
        this.pendingAuthFn = fn;
        this.openModal('auth');
    }

    /**
     * 401 mitten in einer offenen Aktion (Passwort inzwischen geändert):
     * erneut fragen, dann mit unveränderten Eingaben weitermachen —
     * slot ist der Dialog, zu dem es danach zurückgeht.
     */
    reauth(slot, retry) {
        this.pwd = null;
        this.pendingAuthFn = () => { this.showSlot(slot); retry(); };
        this.showSlot('auth');
        requestAnimationFrame(() => document.getElementById('auth-password').focus());
    }

    async verifyAndContinue(password) {
        if (!password) return;
        try {
            const r = await this.fetchJSON('api.php?action=verify', {
                method: 'POST',
                body: new URLSearchParams({ password }),
            });
            if (r && r.success) {
                this.pwd = password;
                document.getElementById('auth-password').value = '';
                const fn = this.pendingAuthFn;
                this.pendingAuthFn = null;
                if (fn) fn();
            }
        } catch (err) {
            this.pwd = null;
            this.toast(err.message || 'Falsches Passwort', 'error');
            document.getElementById('auth-password').value = '';
            document.getElementById('auth-password').focus();
        }
    }

    // ---------- CRUD ----------
    openCreate() {
        this.requireAuth(() => {
            this.resetForm();
            document.querySelector('[data-form-title]').textContent = 'Neue Kachel';
            document.querySelector('[data-form-sub]').textContent = 'Markdown wird unterstützt.';
            this.formAnfang = this.formStand();
            this.openModal('form');
        });
    }

    openEdit(id) {
        this.requireAuth(() => {
            const entry = this.findEntry(id);
            if (!entry) {
                this.toast('Eintrag nicht gefunden', 'error');
                return;
            }
            this.resetForm();
            const form = document.getElementById('entry-form');
            form.querySelector('[name=id]').value = entry.id;
            form.querySelector('[name=basis]').value = entry.updated_at || entry.created_at || '';
            form.querySelector('[name=title]').value    = entry.title    || '';
            form.querySelector('[name=text]').value     = entry.text     || '';
            form.querySelector('[name=link]').value     = entry.link     || '';
            form.querySelector('[name=category]').value = entry.category || 'all';
            form.querySelector('[name=size]').value     = entry.size     || 'normal';
            form.querySelector('[name=tags]').value     = (entry.tags || []).join(', ');
            form.querySelector('[name=featured]').checked = !!entry.featured;

            if (entry.image) {
                const preview = document.getElementById('filedrop-preview');
                const remove  = document.getElementById('filedrop-remove');
                preview.src = 'uploads/' + encodeURIComponent(entry.image);
                preview.hidden = false;
                remove.hidden = false;
                document.querySelector('.filedrop__hint').style.display = 'none';
            }

            document.querySelector('[data-form-title]').textContent = 'Kachel bearbeiten';
            document.querySelector('[data-form-sub]').textContent = `Zuletzt geändert: ${entry.updated_at || entry.created_at || '?'}`;
            this.formAnfang = this.formStand();
            this.openModal('form');
        });
    }

    resetForm() {
        const form = document.getElementById('entry-form');
        form.reset();
        form.querySelector('[name=id]').value = '';
        form.querySelector('[name=basis]').value = '';
        form.querySelector('[name=delete_image]').value = '0';
        document.getElementById('filedrop-preview').hidden = true;
        document.getElementById('filedrop-preview').src = '';
        document.getElementById('filedrop-remove').hidden = true;
        document.querySelector('.filedrop__hint').style.display = '';
        document.getElementById('md-preview').hidden = true;
        document.getElementById('md-preview').innerHTML = '';
        document.getElementById('md-toggle').textContent = 'Vorschau';
    }

    async submitEntry(form) {
        await this.imageReady; // Foto wird noch verkleinert
        if (!this.pwd && !DEMO) { this.reauth('form', () => this.submitEntry(form)); return; }
        const fd = new FormData(form);
        if (!fd.has('featured')) fd.append('featured', '0');

        const submitBtn = form.querySelector('button[type="submit"]');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Speichere…';

        try {
            const r = await this.fetchJSON('api.php?action=save', {
                method: 'POST',
                body: fd,
                authed: true,
            });
            if (r && r.success) {
                this.applyState(r);
                this.toast('Kachel gespeichert', 'success');
                this.closeModal();
            }
        } catch (err) {
            this.toast(err.message || 'Speichern fehlgeschlagen', 'error');
            if (err.status === 401) this.reauth('form', () => this.submitEntry(form));
            // Auf einem anderen Gerät geändert: der zweite Druck auf „Speichern" gilt
            if (err.status === 409) form.querySelector('[name=basis]').value = err.data?.basis || '';
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Speichern';
        }
    }

    openDelete(id) {
        this.requireAuth(() => {
            const entry = this.findEntry(id);
            const title = entry?.title || id;
            document.querySelector('[data-delete-summary]').textContent =
                `„${title}" wird unwiderruflich entfernt. Zugehörige Bilder werden mitgelöscht.`;
            document.getElementById('confirm-delete').dataset.id = id;
            this.openModal('delete');
        });
    }

    async confirmDelete() {
        const id = document.getElementById('confirm-delete').dataset.id;
        if (!id) return;
        try {
            const r = await this.fetchJSON('api.php?action=delete', {
                method: 'POST',
                body: new URLSearchParams({ id }),
                authed: true,
            });
            if (r && r.success) {
                this.applyState(r);
                this.toast('Kachel gelöscht', 'success');
                this.closeModal();
            }
        } catch (err) {
            this.toast(err.message || 'Löschen fehlgeschlagen', 'error');
            if (err.status === 401) this.reauth('delete', () => this.confirmDelete());
        }
    }

    // ---------- Markdown editor ----------
    bindMarkdownEditor() {
        const ta = document.getElementById('f-text');
        const pv = document.getElementById('md-preview');
        const tg = document.getElementById('md-toggle');
        let timer = null;

        const update = async () => {
            if (pv.hidden) return;
            if (DEMO) {
                pv.textContent = 'Die Vorschau rendert der PHP-Server — in der statischen Demo gibt es keinen.';
                return;
            }
            // Antworten können sich überholen: nur die jüngste Anfrage zählt
            const seq = ++this.previewSeq;
            try {
                const r = await fetch('api.php?action=preview', {
                    method: 'POST',
                    body: new URLSearchParams({ text: ta.value }),
                });
                const html = r.ok ? await r.text() : null;
                if (html !== null && seq === this.previewSeq) pv.innerHTML = html;
            } catch { /* ignore */ }
        };

        ta.addEventListener('input', () => {
            clearTimeout(timer);
            timer = setTimeout(update, 250);
        });

        tg.addEventListener('click', () => {
            pv.hidden = !pv.hidden;
            tg.textContent = pv.hidden ? 'Vorschau' : 'Vorschau ausblenden';
            update();
        });
    }

    // ---------- File drop ----------
    bindFileDrop() {
        const drop    = document.getElementById('filedrop');
        const input   = document.getElementById('f-image');
        const preview = document.getElementById('filedrop-preview');
        const remove  = document.getElementById('filedrop-remove');
        const delFlag = document.getElementById('f-delete-image');
        const hint    = document.querySelector('.filedrop__hint');

        // Abgelehnte Datei aus dem Feld nehmen — sonst ginge sie beim
        // Speichern trotzdem mit hoch.
        const reject = (msg) => {
            input.value = '';
            if (preview.src.startsWith('blob:')) { // Vorschau des Vorgängers, der nicht mehr im Feld steht
                preview.src = ''; preview.hidden = true; remove.hidden = true; hint.style.display = '';
            }
            this.toast(msg, 'error');
        };
        const handleFile = (file) => {
            if (!file) return;
            if (!file.type.startsWith('image/')) {
                reject('Nur Bilder erlaubt');
                return;
            }
            this.imageReady = this.shrinkImage(file).then((fertig) => {
                if (fertig.size > 2 * 1024 * 1024) throw new Error('Datei zu groß (max. 2 MB)');
                if (fertig !== file) {
                    const dt = new DataTransfer();
                    dt.items.add(fertig);
                    input.files = dt.files;
                }
                if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
                preview.src = URL.createObjectURL(fertig);
                preview.hidden = false;
                remove.hidden = false;
                hint.style.display = 'none';
                delFlag.value = '0';
            }).catch((err) => reject(err.message || 'Bild nicht lesbar'));
        };

        input.addEventListener('change', () => handleFile(input.files[0]));

        ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, (e) => {
            e.preventDefault();
            drop.classList.add('is-over');
        }));
        ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, (e) => {
            e.preventDefault();
            drop.classList.remove('is-over');
        }));
        drop.addEventListener('drop', (e) => {
            const file = e.dataTransfer.files[0];
            if (file) {
                input.files = e.dataTransfer.files;
                handleFile(file);
            }
        });

        remove.addEventListener('click', (e) => {
            e.stopPropagation();
            input.value = '';
            preview.src = '';
            preview.hidden = true;
            remove.hidden = true;
            hint.style.display = '';
            delFlag.value = '1';
        });
    }

    /**
     * Fotos vor dem Hochladen auf 1600 px verkleinern. Ein iPad-Foto hat
     * 3–5 MB und fiel bisher durch das 2-MB-Limit. Der Browser dreht es dabei
     * gleich richtig herum. GIFs bleiben unverändert (Animation).
     */
    async shrinkImage(file) {
        if (file.type === 'image/gif') return file;
        const url = URL.createObjectURL(file);
        try {
            const img = new Image();
            img.src = url;
            await img.decode();
            const max = Math.max(img.naturalWidth, img.naturalHeight);
            if (max <= 1600 && file.size <= 2 * 1024 * 1024 && /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
            const f = Math.min(1, 1600 / max);
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.naturalWidth * f);
            canvas.height = Math.round(img.naturalHeight * f);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#fff'; // JPEG kennt keine Transparenz
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.86));
            if (!blob) throw new Error('Bild nicht lesbar');
            return new File([blob], 'foto.jpg', { type: 'image/jpeg' });
        } catch (err) {
            throw new Error(err?.name === 'EncodingError' ? 'Bild nicht lesbar' : (err?.message || 'Bild nicht lesbar'));
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    // ---------- Leises Polling (statt Seiten-Reload) ----------
    setupPolling() {
        if (DEMO) return; // statischer Abzug — es gibt nichts nachzuladen
        const sec = window.cmsConfig?.pollSeconds || 0;
        if (sec > 0) {
            // Im Hintergrund (Tab verdeckt, Display aus) nicht pollen —
            // visibilitychange holt beim Zurückkommen sofort nach.
            setInterval(() => { if (!document.hidden) this.refreshFromServer(); }, sec * 1000);
        }
        // Beim Zurückkehren zum Tab (z. B. Tablet-Wakeup) sofort aktualisieren
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                this.refreshFromServer();
            }
        });
    }

    async refreshFromServer(force = false) {
        // Nicht mitten in einer Interaktion neu rendern
        if (!force && (!this.modal.hidden || this.draggingId)) return;
        try {
            const r = await this.fetchJSON(
                'api.php?action=entries&since=' + encodeURIComponent(force ? '' : this.version)
            );
            if (r && r.success && r.changed) {
                this.applyState(r);
            }
        } catch { /* Netz weg o. ä. — nächster Tick versucht es wieder */ }
    }

    // ---------- Fetch helper ----------
    async fetchJSON(url, opts = {}) {
        if (DEMO) return this.demoFetch(url, opts);
        // Im Formularfeld statt im Header: HTTP-Header übertragen kein UTF-8,
        // ein Passwort mit Umlaut wäre beim Server falsch angekommen.
        if (opts.authed && this.pwd) opts.body.set('password', this.pwd);
        const r = await fetch(url, opts);
        let data = null;
        const ct = r.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
            try {
                data = await r.json();
            } catch { /* kaputte Antwort → generischer Fehler unten */ }
        }
        if (!r.ok) {
            if (r.status === 401) {
                this.pwd = null;
            }
            const err = new Error(data?.error || `HTTP ${r.status}`);
            err.status = r.status;
            err.data = data;
            throw err;
        }
        if (data === null) {
            throw new Error('Unerwartete Server-Antwort');
        }
        return data;
    }

    // ---------- Öffentliche Demo ----------
    /** Beantwortet die API-Aufrufe der Demo lokal (Antwortformat wie api.php). */
    async demoFetch(url, opts) {
        const action = new URL(url, location.href).searchParams.get('action');
        const body = opts.body instanceof URLSearchParams ? opts.body : null;
        switch (action) {
            case 'entries': {
                const since = new URL(url, location.href).searchParams.get('since');
                return since
                    ? { success: true, changed: false, version: this.version }
                    : { success: true, changed: true, version: this.version, entries: this.demoSaved.slice() };
            }
            case 'verify':
                if (body?.get('password') !== DEMO_PASSWORD) {
                    throw new Error(`Falsches Passwort — in der Demo lautet es ${DEMO_PASSWORD}`);
                }
                return { success: true };
            case 'reorder':
                this.demoSaved = this.entries.slice();
                return { success: true, version: this.version, entries: this.demoSaved.slice() };
            // Erfundenes Lagebild, eingebunden von tools/build-demo.sh (tools/demo-live.js)
            case 'live':          return window.RookyDemo.lage(this.entries);
            case 'live-settings': return window.RookyDemo.einstellungen();
            case 'live-ort':      return window.RookyDemo.orte(body?.get('name'));
            default: // save, delete, live-save
                throw new Error(DEMO_MSG);
        }
    }

    showDemoBanner() {
        const bar = document.createElement('div');
        bar.className = 'demo-banner';
        bar.innerHTML = '<strong>Live-Demo</strong> — vier Stile, Lagezentrum (L), Standby (S), Verschieben und Bearbeiten ausprobieren '
            + `(Passwort <code>${DEMO_PASSWORD}</code>). Status und Wetter sind Beispielwerte, gespeichert wird nichts. `
            + '<button type="button" class="demo-banner__knopf" aria-pressed="false">Störung simulieren</button> '
            + `<a href="${DEMO_REPO}" target="_blank" rel="noopener">RookyCMS selbst installieren ›</a>`;
        bar.querySelector('button').addEventListener('click', (e) => {
            window.RookyDemo.stoerung = !window.RookyDemo.stoerung;
            e.target.setAttribute('aria-pressed', String(window.RookyDemo.stoerung));
            e.target.textContent = window.RookyDemo.stoerung ? 'Störung beheben' : 'Störung simulieren';
            this.live.holen();
        });
        document.querySelector('main.page')?.prepend(bar);
    }

    // ---------- Toasts ----------
    toast(message, kind = 'info', ttl = 3500) {
        const t = document.createElement('div');
        t.className = `toast toast--${kind}`;
        t.textContent = message;
        this.toasts.appendChild(t);
        setTimeout(() => {
            t.classList.add('is-leaving');
            setTimeout(() => t.remove(), 300);
        }, ttl);
        return t;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.cms = new CMS();
});
