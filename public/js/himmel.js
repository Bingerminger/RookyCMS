/**
 * RookyCMS — Himmel.
 *
 * Malt ein Bild des Himmels über dem Haus: Sonnenstand und Mondphase
 * rechnet er aus Uhrzeit und Standort, Wolken, Regen, Schnee und Nebel
 * kommen (falls eingeschaltet) aus den Live-Daten. Hintergrund des Stils
 * „Himmel" und Bühne des Standby-Modus.
 *
 * Bewusst KEINE Animation: Das Bild wird einmal gemalt und steht dann —
 * neu gemalt wird alle paar Minuten, wenn sich Licht oder Wetter geändert
 * haben (Dauer-Animationen waren die Ursache der GPU-Dauerlast auf dem
 * Wand-Tablet, siehe docs/ARCHITECTURE.md). Alle „zufälligen" Formen
 * hängen an einem festen Startwert: gleiche Eingaben, gleiches Bild.
 */
const Himmel = (() => {
    const RAD = Math.PI / 180;

    // ---------- Astronomie (auf rund ein Grad genau, das genügt hier) ----------

    /** Höhe und Richtung der Sonne in Grad. Azimut: 90 = Osten, 180 = Süden. */
    function sonne(date, lat, lon) {
        const d = date.getTime() / 86400000 - 10957.5; // Tage seit J2000
        const g = (357.529 + 0.98560028 * d) * RAD;
        const l = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
        const e = (23.439 - 0.00000036 * d) * RAD;
        const dec = Math.asin(Math.sin(e) * Math.sin(l));
        const ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l));
        const gmst = (280.46061837 + 360.98564736629 * d) * RAD;
        const ha = gmst + lon * RAD - ra;
        const hoehe = Math.asin(Math.sin(lat * RAD) * Math.sin(dec) + Math.cos(lat * RAD) * Math.cos(dec) * Math.cos(ha));
        const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(lat * RAD) - Math.sin(lat * RAD) * Math.cos(ha));
        return { hoehe: hoehe / RAD, azimut: ((az / RAD) + 360) % 360 };
    }

    /** Mondphase 0–1: 0 = Neumond, 0.5 = Vollmond. */
    function mond(date) {
        const tage = (date.getTime() - Date.UTC(2000, 0, 6, 18, 14)) / 86400000;
        return ((tage / 29.530588853) % 1 + 1) % 1;
    }

    /** Auf- und Untergang des Tages (Date oder null am Polarkreis) durch Abtasten in 2-Minuten-Schritten. */
    function auf_unter(date, lat, lon) {
        const start = new Date(date); start.setHours(0, 0, 0, 0);
        let auf = null, unter = null, vorher = sonne(start, lat, lon).hoehe;
        for (let m = 2; m <= 1440; m += 2) {
            const t = new Date(start.getTime() + m * 60000);
            const h = sonne(t, lat, lon).hoehe;
            if (vorher < -0.83 && h >= -0.83) auf = t;
            if (vorher >= -0.83 && h < -0.83) unter = t;
            vorher = h;
        }
        return { auf, unter };
    }

    // ---------- Hilfen ----------

    /** Kleiner Zufallsgenerator mit festem Startwert (mulberry32). */
    function zufall(seed) {
        let a = seed >>> 0;
        return () => {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
    const rgb = (c, a = 1) => `rgba(${c.map(v => Math.round(Math.max(0, Math.min(255, v)))).join(',')},${a})`;
    const klemme = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    // Himmelsfarben je Sonnenhöhe: [Grad, oben, Mitte, Horizont]
    const STUFEN = [
        [-18, [4, 6, 20], [9, 14, 42], [24, 32, 74]],
        [-10, [8, 13, 42], [26, 32, 86], [72, 58, 122]],
        [-5, [20, 30, 82], [78, 62, 136], [226, 122, 96]],
        [-1, [40, 66, 134], [160, 116, 168], [255, 160, 104]],
        [4, [70, 124, 198], [178, 188, 222], [255, 212, 158]],
        [12, [64, 142, 222], [146, 200, 242], [244, 236, 220]],
        [30, [38, 122, 218], [110, 184, 244], [214, 238, 255]],
        [60, [24, 104, 206], [86, 168, 240], [200, 232, 255]],
    ];
    function himmelsfarben(hoehe) {
        const h = klemme(hoehe, STUFEN[0][0], STUFEN[STUFEN.length - 1][0]);
        let i = 0;
        while (i < STUFEN.length - 2 && h > STUFEN[i + 1][0]) i++;
        const [a, b] = [STUFEN[i], STUFEN[i + 1]];
        const t = (h - a[0]) / (b[0] - a[0]);
        return [1, 2, 3].map(n => mix(a[n], b[n], t));
    }

    // WMO-Wettercodes (Open-Meteo) → was gemalt wird
    function wetterbild(w) {
        const code = w?.code ?? 0;
        return {
            wolken: klemme((w?.wolken ?? 18) / 100, 0, 1),
            nebel: code === 45 || code === 48,
            regen: (code >= 51 && code <= 67) || (code >= 80 && code <= 82) ? ([55, 65, 67, 82].includes(code) ? 1 : 0.6) : 0,
            schnee: (code >= 71 && code <= 77) || code === 85 || code === 86 ? ([75, 86].includes(code) ? 1 : 0.6) : 0,
            gewitter: code >= 95,
        };
    }

    // ---------- Malen ----------

    function verlauf(ctx, w, h, farben) {
        const g = ctx.createLinearGradient(0, 0, 0, h * 0.92);
        g.addColorStop(0, rgb(farben[0]));
        g.addColorStop(0.55, rgb(farben[1]));
        g.addColorStop(1, rgb(farben[2]));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
    }

    function schein(ctx, x, y, r, farbe, staerke) {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, rgb(farbe, staerke));
        g.addColorStop(0.35, rgb(farbe, staerke * 0.34));
        g.addColorStop(1, rgb(farbe, 0));
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    }

    function sterne(ctx, w, h, dichte) {
        const z = zufall(4711);
        const n = Math.round((w * h) / 2100 * dichte);
        // Milchstraße: ein weiches, schräges Band aus vielen sehr schwachen Flecken
        ctx.save();
        ctx.translate(w * 0.62, h * 0.3); ctx.rotate(-0.55);
        for (let i = 0; i < 46; i++) {
            schein(ctx, (z() - 0.5) * w * 1.3, (z() + z() - 1) * h * 0.16, h * (0.08 + z() * 0.14), [150, 160, 235], 0.05 * dichte);
        }
        ctx.restore();
        for (let i = 0; i < n; i++) {
            const x = z() * w, y = Math.pow(z(), 1.25) * h * 0.86;
            const gross = z();
            const r = (gross > 0.985 ? 1.7 : gross > 0.9 ? 1.05 : 0.6) * (w > 900 ? 1 : 0.85);
            const a = (0.35 + z() * 0.65) * dichte;
            const farbe = z() > 0.8 ? [255, 224, 190] : [214, 226, 255];
            ctx.fillStyle = rgb(farbe, a);
            ctx.beginPath(); ctx.arc(x, y, r, 0, 6.3); ctx.fill();
            if (gross > 0.985) schein(ctx, x, y, r * 9, farbe, 0.32 * dichte);
        }
    }

    function mondscheibe(ctx, x, y, r, phase) {
        schein(ctx, x, y, r * 7, [196, 212, 255], 0.3);
        ctx.save();
        ctx.beginPath(); ctx.arc(x, y, r, 0, 6.3); ctx.clip();
        ctx.fillStyle = 'rgba(58,66,104,.9)'; ctx.fillRect(x - r, y - r, 2 * r, 2 * r); // Erdlicht
        // Beleuchteter Teil: Halbkreis plus Ellipse des Terminators
        const zunehmend = phase < 0.5;
        const k = Math.cos(phase * 2 * Math.PI); // 1 Neumond … -1 Vollmond
        ctx.fillStyle = '#f4f1e4';
        ctx.beginPath();
        ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2, !zunehmend);
        ctx.ellipse(x, y, Math.abs(k) * r, r, 0, Math.PI / 2, -Math.PI / 2, zunehmend === (k > 0));
        ctx.fill();
        const z = zufall(7);
        ctx.fillStyle = 'rgba(150,146,132,.28)';
        for (let i = 0; i < 9; i++) {
            ctx.beginPath(); ctx.arc(x + (z() - 0.5) * r * 1.5, y + (z() - 0.5) * r * 1.5, r * (0.08 + z() * 0.2), 0, 6.3); ctx.fill();
        }
        ctx.restore();
    }

    function wolkenfeld(ctx, w, h, menge, licht, schatten, seed) {
        const z = zufall(seed);
        const n = Math.round(2 + menge * 15 * Math.max(1, w / 1200));
        const wolken = [];
        for (let i = 0; i < n; i++) wolken.push({ x: z() * w * 1.1 - w * 0.05, y: h * (0.06 + z() * 0.52), s: h * (0.055 + z() * 0.11) * (0.8 + menge * 0.7), k: z() });
        wolken.sort((a, b) => a.s - b.s); // kleine, ferne zuerst
        for (const c of wolken) {
            const zz = zufall(Math.round(c.k * 1e6));
            const deck = 0.5 + 0.42 * menge;
            const teile = 9 + Math.round(zz() * 7);
            for (const [lage, farbe, dy, a] of [['schatten', schatten, 0.26, 0.5], ['licht', licht, 0, 0.62]]) {
                const zt = zufall(Math.round(c.k * 1e6) + 1);
                for (let i = 0; i < teile; i++) {
                    const t = i / (teile - 1) * 2 - 1;
                    const px = c.x + t * c.s * 2.5 + (zt() - 0.5) * c.s * 0.6;
                    const huegel = (1 - t * t) * 0.95;
                    const pr = c.s * (0.42 + huegel * 0.62 + zt() * 0.22);
                    const py = c.y - huegel * c.s * 0.42 * (0.6 + zt() * 0.7) + dy * c.s;
                    const g = ctx.createRadialGradient(px, py - pr * 0.18, pr * 0.1, px, py, pr);
                    g.addColorStop(0, rgb(farbe, a * deck));
                    g.addColorStop(0.62, rgb(farbe, a * deck * 0.72));
                    g.addColorStop(1, rgb(farbe, 0));
                    ctx.fillStyle = g;
                    ctx.fillRect(px - pr, py - pr, 2 * pr, 2 * pr);
                }
                void lage;
            }
        }
    }

    function huegelzug(ctx, w, h, basis, amp, seed, farbe) {
        const z = zufall(seed);
        const p = [z() * 6, z() * 6, z() * 6];
        const y = x => h * basis - (Math.sin(x / w * 5.1 + p[0]) * 0.5 + Math.sin(x / w * 11.3 + p[1]) * 0.28 + Math.sin(x / w * 23 + p[2]) * 0.1) * h * amp;
        ctx.fillStyle = farbe;
        ctx.beginPath(); ctx.moveTo(0, h);
        for (let x = 0; x <= w + 8; x += 8) ctx.lineTo(x, y(x));
        ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
        return y;
    }

    function tanne(ctx, x, y, s, farbe) {
        ctx.fillStyle = farbe;
        for (let i = 0; i < 3; i++) {
            const b = s * (0.34 - i * 0.075), o = y - s * (0.16 + i * 0.27);
            ctx.beginPath(); ctx.moveTo(x - b, o); ctx.lineTo(x, o - s * 0.42); ctx.lineTo(x + b, o); ctx.closePath(); ctx.fill();
        }
        ctx.fillRect(x - s * 0.03, y - s * 0.18, s * 0.06, s * 0.2);
    }

    /** Das Haus: Fenster leuchten bei Dämmerung — warm, wenn alles ruhig ist, rot bei Störung. */
    function haus(ctx, x, y, s, wand, dach, dunkel, lage, schnee) {
        ctx.fillStyle = wand;
        ctx.fillRect(x - s * 0.5, y - s * 0.62, s, s * 0.66);
        ctx.fillStyle = dach;
        ctx.fillRect(x + s * 0.2, y - s * 1.16, s * 0.13, s * 0.32);
        ctx.beginPath(); ctx.moveTo(x - s * 0.64, y - s * 0.6); ctx.lineTo(x, y - s * 1.16); ctx.lineTo(x + s * 0.64, y - s * 0.6); ctx.closePath(); ctx.fill();
        if (schnee) {
            ctx.strokeStyle = 'rgba(248,251,255,.95)'; ctx.lineWidth = s * 0.075; ctx.lineJoin = 'round';
            ctx.beginPath(); ctx.moveTo(x - s * 0.62, y - s * 0.62); ctx.lineTo(x, y - s * 1.17); ctx.lineTo(x + s * 0.62, y - s * 0.62); ctx.stroke();
        }
        const licht = lage === 'down' ? [255, 84, 64] : lage === 'warn' ? [255, 178, 58] : [255, 214, 138];
        const fenster = [[-0.3, -0.42], [0.1, -0.42], [-0.1, -0.86]];
        for (const [fx, fy] of fenster) {
            const [px, py, f] = [x + fx * s, y + fy * s, s * 0.19];
            if (dunkel > 0.05) schein(ctx, px + f / 2, py + f / 2, s * 0.85, licht, 0.5 * dunkel);
            ctx.fillStyle = dunkel > 0.05 || lage === 'down' ? rgb(licht, Math.max(dunkel, lage === 'down' ? 0.9 : 0)) : 'rgba(210,232,250,.85)';
            ctx.fillRect(px, py, f, f);
            ctx.strokeStyle = wand; ctx.lineWidth = Math.max(1, s * 0.022);
            ctx.beginPath(); ctx.moveTo(px + f / 2, py); ctx.lineTo(px + f / 2, py + f); ctx.moveTo(px, py + f / 2); ctx.lineTo(px + f, py + f / 2); ctx.stroke();
        }
    }

    /**
     * Malt den Himmel auf ein Canvas-Element (Größe = Elementgröße).
     * @param {object} o  date, lat, lon, nacht (Nachtansicht erzwungen?), wetter, lage, kp, gross (Standby)
     */
    function malen(canvas, o) {
        const cw = canvas.clientWidth || window.innerWidth, ch = canvas.clientHeight || window.innerHeight;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const [w, h] = [cw, ch];

        const date = o.date || new Date();
        const s = sonne(date, o.lat, o.lon);
        // Die Ansicht (Tag/Nacht) gibt den Ton vor: Wer nachts die helle Ansicht
        // wählt, bekommt Vormittagslicht, wer tags die dunkle wählt, die Dämmerung.
        let hoehe = s.hoehe;
        if (o.nacht === false) hoehe = Math.max(hoehe, 5);
        if (o.nacht === true) hoehe = Math.min(hoehe, -5);
        const bild = wetterbild(o.wetter);
        const dunkel = klemme((4 - hoehe) / 12, 0, 1);       // 0 = Tag … 1 = Nacht
        const kalt = (o.wetter?.temp ?? 99) <= 0;
        const monat = date.getMonth();
        const schneeliegt = bild.schnee > 0 || (kalt && [11, 0, 1].includes(monat));

        // Himmel; dichte Wolken nehmen ihm die Farbe
        const grauT = mix([196, 206, 218], [22, 26, 40], dunkel);
        const deck = klemme((bild.wolken - 0.35) / 0.65, 0, 1) * 0.72 + (bild.regen || bild.schnee ? 0.12 : 0);
        const farben = himmelsfarben(hoehe).map((f, i) => mix(f, mix(grauT, f, 0.25 + i * 0.05), klemme(deck, 0, 0.85)));
        verlauf(ctx, w, h, farben);

        const klar = 1 - klemme(bild.wolken * 1.05, 0, 0.94);
        if (dunkel > 0.35) sterne(ctx, w, h, klemme((dunkel - 0.35) / 0.5, 0, 1) * Math.max(klar, 0.12));

        // Polarlicht, wenn der Kp-Wert hoch genug ist (in Mitteleuropa ab etwa 6)
        if (dunkel > 0.6 && (o.kp ?? 0) >= 6) {
            const z = zufall(99);
            for (let i = 0; i < 26; i++) {
                const x = w * (0.1 + z() * 0.8), b = w * (0.02 + z() * 0.05), top = h * (0.12 + z() * 0.2), hh = h * (0.3 + z() * 0.2);
                const g = ctx.createLinearGradient(0, top, 0, top + hh);
                g.addColorStop(0, 'rgba(170,80,220,0)'); g.addColorStop(0.4, 'rgba(90,240,170,.13)'); g.addColorStop(1, 'rgba(90,240,170,0)');
                ctx.fillStyle = g; ctx.fillRect(x - b, top, b * 2, hh);
            }
        }

        // Sonne bzw. Mond
        const horizont = h * 0.84;
        const sx = w * klemme((s.azimut - 55) / 250, 0.06, 0.94);
        const sy = horizont - klemme(hoehe / 62, -0.1, 1) * horizont * 0.86;
        if (dunkel < 0.9) {
            const warm = klemme(1 - hoehe / 18, 0, 1);
            const farbe = mix([255, 248, 224], [255, 172, 96], warm);
            const kraft = (1 - dunkel) * (0.35 + 0.65 * klar);
            schein(ctx, sx, sy, Math.max(w, h) * 0.62, farbe, 0.42 * kraft);
            schein(ctx, sx, sy, h * 0.24, farbe, 0.75 * kraft);
            if (klar > 0.12 && hoehe > -3) {
                ctx.fillStyle = rgb(mix([255, 254, 246], [255, 226, 170], warm), 0.35 + 0.6 * klar);
                ctx.beginPath(); ctx.arc(sx, sy, h * 0.036, 0, 6.3); ctx.fill();
            }
        }
        if (dunkel > 0.5) mondscheibe(ctx, w * (o.gross ? 0.82 : 0.9), h * 0.17, h * (o.gross ? 0.05 : 0.034), mond(date));

        // Wolken, an ihrer Oberseite vom Licht gefärbt
        if (bild.wolken > 0.06) {
            const glut = klemme(1 - Math.abs(hoehe) / 8, 0, 1);              // Sonne nah am Horizont
            const wnacht = klemme((-3 - hoehe) / 6, 0, 1);
            const licht = mix(mix([255, 255, 255], [255, 190, 164], glut), [62, 72, 112], wnacht);
            const schatten = mix(mix([176, 192, 214], bild.regen || bild.gewitter ? [120, 128, 146] : [150, 112, 168], bild.regen || bild.gewitter ? 1 : glut), [18, 22, 44], wnacht);
            wolkenfeld(ctx, w, h, bild.wolken, licht, schatten, date.getDate() * 31 + Math.floor(date.getHours() / 3));
        }

        // Landschaft: drei Hügelketten, nach hinten blasser, in Jahreszeitfarben
        const gruen = schneeliegt ? [236, 242, 250] : monat >= 8 && monat <= 10 ? [150, 122, 62] : monat === 11 || monat <= 1 ? [104, 118, 92] : [92, 146, 84];
        const vorn = mix(gruen, [10, 16, 30], dunkel * (schneeliegt ? 0.72 : 0.9));
        const luft = farben[2];
        huegelzug(ctx, w, h, 0.855, 0.05, 11, rgb(mix(vorn, luft, 0.66)));
        huegelzug(ctx, w, h, 0.9, 0.045, 23, rgb(mix(vorn, luft, 0.38)));
        const boden = huegelzug(ctx, w, h, 0.95, 0.032, 37, rgb(mix(vorn, luft, 0.08)));

        const mass = klemme(Math.min(w, h * 1.5) / 1200, 0.5, 1.25) * h * (o.gross ? 0.1 : 0.07);
        const wald = rgb(mix(mix(schneeliegt ? [96, 120, 116] : [44, 84, 56], [8, 13, 26], dunkel * 0.9), luft, 0.06));
        const zb = zufall(5);
        for (let i = 0; i < Math.round(w / 90); i++) {
            const x = zb() * w;
            if (Math.abs(x - w * 0.77) > mass * 1.1) tanne(ctx, x, boden(x) + 3, mass * (0.45 + zb() * 0.6), wald);
        }
        const hx = w * 0.77;
        haus(ctx, hx, boden(hx) + 2, mass, rgb(mix([246, 238, 226], [38, 42, 66], dunkel * 0.92)), rgb(mix([176, 84, 62], [22, 24, 44], dunkel * 0.92)), dunkel, o.lage, schneeliegt);
        // Im Dezember steht ein geschmückter Baum neben dem Haus
        if (monat === 11) {
            const tx = hx - mass * 1.05, ty = boden(tx) + 3, ts = mass * 0.95;
            tanne(ctx, tx, ty, ts, rgb(mix([36, 92, 58], [12, 34, 34], dunkel * 0.7)));
            const zl = zufall(24), lichter = [[255, 214, 120], [255, 120, 100], [140, 210, 255], [255, 236, 190]];
            for (let i = 0; i < 16; i++) {
                const t = zl(), lx = tx + (zl() - 0.5) * ts * 0.56 * (1 - t), ly = ty - ts * (0.2 + t * 0.7), f = lichter[i % 4];
                schein(ctx, lx, ly, ts * 0.13, f, 0.55 + 0.35 * dunkel);
                ctx.fillStyle = rgb(f); ctx.beginPath(); ctx.arc(lx, ly, Math.max(0.9, ts * 0.016), 0, 6.3); ctx.fill();
            }
            schein(ctx, tx, ty - ts * 1.13, ts * 0.3, [255, 226, 140], 0.9);
        }

        // Niederschlag und Nebel als stehendes Bild
        const zn = zufall(77);
        if (bild.regen || bild.gewitter) {
            ctx.strokeStyle = rgb(mix([255, 255, 255], [150, 176, 230], dunkel), 0.3); ctx.lineWidth = 1;
            const n = Math.round(w * h / 5200 * (bild.regen || 1));
            ctx.beginPath();
            for (let i = 0; i < n; i++) { const x = zn() * w, y = zn() * h, l = 9 + zn() * 16; ctx.moveTo(x, y); ctx.lineTo(x - l * 0.22, y + l); }
            ctx.stroke();
        }
        if (bild.schnee) {
            const n = Math.round(w * h / 4200 * bild.schnee);
            for (let i = 0; i < n; i++) { ctx.fillStyle = `rgba(255,255,255,${0.35 + zn() * 0.6})`; ctx.beginPath(); ctx.arc(zn() * w, zn() * h, 0.8 + zn() * 2.1, 0, 6.3); ctx.fill(); }
        }
        if (bild.gewitter) {
            const zb2 = zufall(3); let x = w * 0.3, y = h * 0.14;
            ctx.strokeStyle = 'rgba(255,250,220,.95)'; ctx.lineWidth = 2.2; ctx.beginPath(); ctx.moveTo(x, y);
            while (y < h * 0.7) { x += (zb2() - 0.45) * 46; y += 18 + zb2() * 26; ctx.lineTo(x, y); }
            ctx.stroke(); schein(ctx, w * 0.3, h * 0.3, h * 0.6, [230, 224, 255], 0.35);
        }
        if (bild.nebel) {
            for (let i = 0; i < 9; i++) {
                const y = h * (0.45 + i * 0.065), g = ctx.createLinearGradient(0, y - h * 0.09, 0, y + h * 0.09);
                const f = mix([244, 247, 250], [70, 78, 104], dunkel);
                g.addColorStop(0, rgb(f, 0)); g.addColorStop(0.5, rgb(f, 0.34)); g.addColorStop(1, rgb(f, 0));
                ctx.fillStyle = g; ctx.fillRect(0, y - h * 0.09, w, h * 0.18);
            }
        }
        return { hoehe: s.hoehe, dunkel };
    }

    return { malen, sonne, mond, auf_unter };
})();
