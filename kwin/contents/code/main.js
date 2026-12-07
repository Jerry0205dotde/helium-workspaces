// Versteckt die Ablage-Fenster der Workspaces-Erweiterung in Helium, Google Chrome,
// Chromium und weiteren Browsern aus kwinrc: nicht in Taskleiste, Alt+Tab, Übersicht
// oder Pager und immer minimiert. Erkannt werden sie am Titel "HWS-Ablage <Schlüssel>"; der geräteeigene
// Schlüssel steht in kwinrc (von install.sh gesetzt), damit Webseiten sich nicht als
// Ablage ausgeben können. Verliert ein Fenster die Markierung (z. B. Erweiterung
// deaktiviert), taucht es wieder in der Taskleiste auf, damit keine Tabs unsichtbar
// verloren gehen. Ohne Schlüssel (install.sh --uninstall löscht ihn zuerst) holt das
// Skript alle Ablagen zurück.
//
// Fenstertausch (#306): Verliert genau eine minimierte Ablage die Markierung (Kandidat) und
// erhält kurz darauf ein sichtbares Fenster desselben Prozesses und Schlüssels die Markierung
// (Bestätigung), tauscht das Skript beide Fenster an exakt derselben Geometrie, Arbeitsfläche
// und Aktivität: Das neue Fenster wird unsichtbar (Deckkraft 0) entminimiert, wartet auf den
// ersten frisch gezeichneten Frame bzw. die passende Größe und ersetzt das alte in einem Zug.
const PREFIX = "HWS-Ablage ";
// Titel jeder Ablage, auch mit fremdem Schlüssel oder sichtbar gemacht ("HWS-Ablage · <Name>").
// Nur solche Fenster holt das Skript zurück, nicht jedes mit "HWS-Ablage " im Titel (#188).
const STASH = /HWS-Ablage ([0-9a-f]{24} )?· /;
const MARKS = String(readConfig("token", "")).split(",")
    .map(function (s) { return s.trim(); }).filter(Boolean)
    .map(function (token) { return PREFIX + token + " "; });
const hidden = {};
// Fensterklasse (X11) bzw. App-ID (Wayland) der Browser, deren Ablagen versteckt werden.
// install.sh --browsers setzt die Liste in kwinrc, kommagetrennt; ohne Eintrag gilt die
// Standardliste mit allen Browsern, bei denen install.sh native-host.sh anmeldet. Versteckt
// wird ohnehin nur ein Fenster mit eingetragenem Schlüssel. Groß-/Kleinschreibung zählt nicht.
const BROWSERS = String(readConfig("browsers", "") || "helium,google-chrome,chromium,chromium-browser,google-chrome-beta,google-chrome-unstable,brave-browser,vivaldi-stable,microsoft-edge")
    .toLowerCase().split(",").map(function (s) { return s.trim(); }).filter(Boolean);

const CANDIDATE_MS = 250;
const REVEAL_SAME_MS = 40;
const REVEAL_RESIZE_MS = 180;
const SWAP_WATCHDOG_MS = 400;
const GEOM_TOLERANCE = 6;

const candidates = {};
const inCheck = {};
const activeTimers = [];
let activeSwap = null;

function isBrowser(w) {
    return BROWSERS.indexOf((w.resourceClass || "").toLowerCase()) !== -1;
}

function markOf(caption) {
    for (let i = 0; i < MARKS.length; i++) {
        if (caption.indexOf(MARKS[i]) !== -1) return MARKS[i];
    }
    return null;
}

function dropTimer(t) {
    const i = activeTimers.indexOf(t);
    if (i !== -1) activeTimers.splice(i, 1);
}

function makeTimer(ms, fn) {
    if (typeof QTimer !== "function") return null;
    const t = new QTimer();
    t.singleShot = true;
    t.interval = ms;
    activeTimers.push(t);
    t.timeout.connect(function () {
        dropTimer(t);
        fn();
    });
    t.start();
    return t;
}

function stopTimer(t) {
    if (!t) return;
    dropTimer(t);
    try { t.stop(); } catch (e) {}
}

function unhide(w) {
    if (!w) return;
    w.skipTaskbar = false;
    w.skipSwitcher = false;
    w.skipPager = false;
    if (w.keepBelow) w.keepBelow = false;
    if (w.opacity === 0) w.opacity = 1;
}

function abortCandidate(id, restore) {
    const c = candidates[id];
    if (!c) return;
    delete candidates[id];
    stopTimer(c.timer);
    if (restore) {
        delete hidden[id];
        try {
            if (!c.w.deleted) unhide(c.w);
        } catch (e) {}
    }
}

function abortAllCandidates() {
    const ids = Object.keys(candidates);
    for (let i = 0; i < ids.length; i++) abortCandidate(ids[i], true);
}

function startCandidate(w, id, mark) {
    // Verlieren mehrere Ablagen gleichzeitig ihre Markierung (Erweiterung deaktiviert oder
    // neu geladen), sofort alle wieder in die Taskleiste holen statt zu warten.
    const existing = Object.keys(candidates);
    if (existing.length > 0 && !(existing.length === 1 && existing[0] === id)) {
        abortAllCandidates();
        delete hidden[id];
        unhide(w);
        return;
    }
    if (candidates[id]) return;
    const cand = { w: w, id: id, mark: mark, pid: w.pid, timer: null };
    candidates[id] = cand;
    cand.timer = makeTimer(CANDIDATE_MS, function () {
        abortCandidate(id, true);
    });
}

function findCandidate(mark, pid, excludeId) {
    const ids = Object.keys(candidates);
    let match = null;
    for (let i = 0; i < ids.length; i++) {
        const c = candidates[ids[i]];
        if (c.id === excludeId) continue;
        if (c.mark !== mark) continue;
        if (pid !== undefined && c.pid !== undefined && c.pid !== pid) continue;
        if (match) return null; // mehr als ein passender Kandidat → nicht eindeutig
        match = c;
    }
    return match;
}

function disconnectSwap(swap) {
    try {
        if (swap.onDamaged && swap.W.damaged && typeof swap.W.damaged.disconnect === "function") {
            swap.W.damaged.disconnect(swap.onDamaged);
        }
    } catch (e) {}
    try {
        if (swap.onGeom && swap.W.frameGeometryChanged && typeof swap.W.frameGeometryChanged.disconnect === "function") {
            swap.W.frameGeometryChanged.disconnect(swap.onGeom);
        }
    } catch (e) {}
    swap.onDamaged = null;
    swap.onGeom = null;
}

function geomMatches(w, target) {
    if (!target || !w.frameGeometry) return true;
    const g = w.frameGeometry;
    return Math.abs(g.width - target.width) <= GEOM_TOLERANCE &&
        Math.abs(g.height - target.height) <= GEOM_TOLERANCE;
}

function finishSwap(swap) {
    if (!swap || swap.done) return;
    swap.done = true;
    stopTimer(swap.revealTimer);
    stopTimer(swap.watchdogTimer);
    disconnectSwap(swap);
    if (activeSwap === swap) activeSwap = null;
    try {
        if (!swap.W.deleted) {
            swap.W.keepBelow = false;
            swap.W.opacity = 1;
            if (swap.wasActive) workspace.activeWindow = swap.W;
        }
    } catch (e) {}
    try {
        if (!swap.M.deleted) {
            hidden[swap.mId] = swap.mMark;
            swap.M.opacity = 0;
            swap.M.skipTaskbar = true;
            swap.M.skipSwitcher = true;
            swap.M.skipPager = true;
            swap.M.minimized = true;
            makeTimer(50, function () {
                try {
                    if (!swap.M.deleted && swap.M.minimized && swap.M.opacity === 0 &&
                        (!activeSwap || activeSwap.wId !== swap.mId)) {
                        swap.M.opacity = 1;
                    }
                } catch (e) {}
            });
        }
    } catch (e) {}
    // Während des Tauschs übersprungene Titeländerungen nachholen (M zuerst für schnelle Folgewechsel)
    try {
        if (!swap.M.deleted) check(swap.M);
    } catch (e) {}
    try {
        if (!swap.W.deleted) check(swap.W);
    } catch (e) {}
}

function commitSwap(cand, M, mMark) {
    const W = cand.w;
    const wId = cand.id;
    const mId = String(M.internalId);
    abortCandidate(wId, false);
    delete hidden[wId];
    if (activeSwap) finishSwap(activeSwap);

    const wasActive = workspace.activeWindow === M;
    const fg = M.frameGeometry ? {
        x: M.frameGeometry.x,
        y: M.frameGeometry.y,
        width: M.frameGeometry.width,
        height: M.frameGeometry.height
    } : null;
    const maxMode = M.maximizeMode;
    const sameOutput = M.output === undefined || W.output === undefined || W.output === M.output;
    const sameSize = sameOutput && (!fg || (W.frameGeometry &&
        Math.abs(W.frameGeometry.width - fg.width) <= 2 &&
        Math.abs(W.frameGeometry.height - fg.height) <= 2 &&
        (maxMode === undefined || W.maximizeMode === maxMode)));

    const swap = {
        W: W,
        M: M,
        wId: wId,
        mId: mId,
        mMark: mMark,
        targetGeom: fg,
        wasActive: wasActive,
        geomReady: sameSize,
        done: false,
        revealTimer: null,
        watchdogTimer: null,
        onDamaged: null,
        onGeom: null
    };
    activeSwap = swap;

    try {
        W.opacity = 0;
        W.keepBelow = true;
        if (M.desktops !== undefined) W.desktops = M.desktops;
        if (M.activities !== undefined) W.activities = M.activities;
        W.skipTaskbar = false;
        W.skipSwitcher = false;
        W.skipPager = false;
        W.minimized = false;
        if (maxMode !== undefined && typeof W.setMaximize === "function") {
            if (maxMode === 0) {
                W.setMaximize(false, false);
                if (fg) W.frameGeometry = fg;
            } else {
                // Auf Mehr-Monitor-Setups erst auf M's Bildschirm/Geometrie setzen, dann maximieren
                if (!sameOutput && W.maximizeMode) W.setMaximize(false, false);
                if (fg) W.frameGeometry = fg;
                W.setMaximize((maxMode & 1) !== 0, (maxMode & 2) !== 0);
            }
        } else if (fg) {
            W.frameGeometry = fg;
        }
    } catch (e) {}

    // Ohne damaged-Signal (z. B. minimalistische Testumgebung) sofort einblenden
    if (!W.damaged || typeof W.damaged.connect !== "function") {
        finishSwap(swap);
        return;
    }

    swap.onDamaged = function () {
        if (swap.done) return;
        if (!swap.geomReady && geomMatches(W, fg)) swap.geomReady = true;
        if (swap.geomReady) finishSwap(swap);
    };
    W.damaged.connect(swap.onDamaged);

    if (!sameSize && W.frameGeometryChanged && typeof W.frameGeometryChanged.connect === "function") {
        swap.onGeom = function () {
            if (swap.done) return;
            if (geomMatches(W, fg)) swap.geomReady = true;
        };
        W.frameGeometryChanged.connect(swap.onGeom);
    }

    swap.revealTimer = makeTimer(sameSize ? REVEAL_SAME_MS : REVEAL_RESIZE_MS, function () {
        finishSwap(swap);
    });
    swap.watchdogTimer = makeTimer(SWAP_WATCHDOG_MS, function () {
        finishSwap(swap);
    });
}

function check(w) {
    if (!w || !w.normalWindow) return;
    const id = String(w.internalId);
    if (inCheck[id]) return;
    if (activeSwap && (id === activeSwap.wId || id === activeSwap.mId)) return;
    inCheck[id] = true;
    try {
        const caption = w.caption || "";
        const mark = markOf(caption);
        if (mark && isBrowser(w)) {
            if (!hidden[id] && !w.minimized) {
                const cand = findCandidate(mark, w.pid, id);
                if (cand) {
                    commitSwap(cand, w, mark);
                    return;
                }
            }
            if (candidates[id]) abortCandidate(id, false);
            hidden[id] = mark;
            if (!w.skipTaskbar) w.skipTaskbar = true;
            if (!w.skipSwitcher) w.skipSwitcher = true;
            if (!w.skipPager) w.skipPager = true;
            if (!w.minimized) w.minimized = true;
        } else if (hidden[id] || (STASH.test(caption) && w.skipTaskbar)) {
            // Verliert eine versteckte, minimierte Ablage die Markierung komplett (nicht ?shown#),
            // kurz auf das Gegenstück eines Fenstertauschs warten; bei >1 Kandidaten sofort abbrechen.
            const prevMark = hidden[id];
            if (prevMark && w.minimized && isBrowser(w) && typeof QTimer === "function" && !STASH.test(caption)) {
                startCandidate(w, id, prevMark);
                return;
            }
            // Auch Ablagen eines Browsers, der nicht mehr in der Liste steht, und Ablagen mit
            // einem Schlüssel, der nicht mehr eingetragen ist (install.sh --remove), kommen zurück
            if (candidates[id]) abortCandidate(id, false);
            delete hidden[id];
            unhide(w);
        }
    } finally {
        delete inCheck[id];
    }
}

function watch(w) {
    // Aufräumen nach Skript-Neustart mitten in einem Fenstertausch: nie unsichtbar hängenbleiben
    if (w && w.normalWindow && isBrowser(w) && !w.minimized && w.opacity === 0) {
        if (w.keepBelow) w.keepBelow = false;
        w.opacity = 1;
    }
    check(w);
    w.captionChanged.connect(function () { check(w); });
    w.minimizedChanged.connect(function () {
        const id = String(w.internalId);
        // Externes Entminimieren (z. B. Tab-Suche des Browsers) bricht den Kandidaten sofort ab
        if (candidates[id] && !w.minimized) {
            abortCandidate(id, true);
            return;
        }
        check(w);
    });
    // Chromium setzt unter X11 beim Wechsel der Arbeitsfläche skipTaskbar zurück (#216)
    w.skipTaskbarChanged.connect(function () { check(w); });
    w.skipSwitcherChanged.connect(function () { check(w); });
    w.skipPagerChanged.connect(function () { check(w); });
    w.closed.connect(function () {
        const id = String(w.internalId);
        if (candidates[id]) abortCandidate(id, false);
        if (activeSwap && (id === activeSwap.wId || id === activeSwap.mId)) finishSwap(activeSwap);
        delete hidden[id];
    });
}

workspace.windowList().forEach(watch);
workspace.windowAdded.connect(watch);
