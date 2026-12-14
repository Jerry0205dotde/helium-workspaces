// Versteckt die Ablage-Fenster der Workspaces-Erweiterung (Titel "HWS-Ablage <Schlüssel>", der
// Schlüssel aus kwinrc, damit Webseiten sich nicht als Ablage ausgeben) in den Browsern aus
// kwinrc: nicht in Taskleiste, Alt+Tab, Übersicht oder Pager und immer minimiert. Verliert ein
// Fenster die Markierung oder fehlt der Schlüssel, kommt es zurück in die Taskleiste.
//
// Fenstertausch (#306): Verliert genau eine minimierte Ablage die Markierung (Kandidat) und erhält
// kurz darauf ein sichtbares Fenster desselben Prozesses und Schlüssels sie, tauscht das Skript
// beide an derselben Geometrie, Arbeitsfläche und Aktivität: Das neue wird unsichtbar entminimiert,
// wartet auf den ersten frischen Frame bzw. die passende Größe und ersetzt das alte in einem Zug.
const PREFIX = "HWS-Ablage ";
// Titel jeder Ablage, auch mit fremdem Schlüssel oder sichtbar gemacht ("HWS-Ablage · <Name>").
// Nur solche Fenster holt das Skript zurück, nicht jedes mit "HWS-Ablage " im Titel (#188).
const STASH = /HWS-Ablage ([0-9a-f]{24} )?· /;
const MARKS = String(readConfig("token", "")).split(",")
    .map(function (s) { return s.trim(); }).filter(Boolean)
    .map(function (token) { return PREFIX + token + " "; });
const hidden = {};
// Fensterklassen (X11) bzw. App-IDs (Wayland) der Browser (install.sh --browsers), ohne Eintrag
// alle, bei denen install.sh native-host.sh anmeldet
const BROWSERS = String(readConfig("browsers", "") || "helium,google-chrome,chromium,chromium-browser,google-chrome-beta,google-chrome-unstable,brave-browser,vivaldi-stable,microsoft-edge")
    .toLowerCase().split(",").map(function (s) { return s.trim(); }).filter(Boolean);

const CANDIDATE_MS = 250;
const REVEAL_SAME_MS = 40;
const REVEAL_RESIZE_MS = 180;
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

// Fehler eines Fensters, das gerade verschwindet, sind egal
function safe(fn) {
    try { fn(); } catch (e) {}
}

function stopTimer(t) {
    if (!t) return;
    dropTimer(t);
    safe(function () { t.stop(); });
}

// Taskleiste, Alt+Tab und Pager; lazy: nur, was abweicht
function setSkip(w, on, lazy) {
    ["skipTaskbar", "skipSwitcher", "skipPager"].forEach(function (k) {
        if (!lazy || !w[k] !== !on) w[k] = on;
    });
}

function unhide(w) {
    if (!w) return;
    setSkip(w, false);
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
        safe(function () { if (!c.w.deleted) unhide(c.w); });
    }
}

function abortAllCandidates() {
    const ids = Object.keys(candidates);
    for (let i = 0; i < ids.length; i++) abortCandidate(ids[i], true);
}

function startCandidate(w, id, mark) {
    // Verlieren mehrere Ablagen zugleich die Markierung (Erweiterung aus), sofort alle zurückholen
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
    [["damaged", "onDamaged"], ["frameGeometryChanged", "onGeom"]].forEach(function (p) {
        safe(function () {
            const sig = swap.W[p[0]];
            if (swap[p[1]] && sig && typeof sig.disconnect === "function") sig.disconnect(swap[p[1]]);
        });
        swap[p[1]] = null;
    });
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
    disconnectSwap(swap);
    const W = swap.W;
    const M = swap.M;
    safe(function () {
        if (W.deleted) return;
        W.keepBelow = false;
        W.opacity = 1;
        if (swap.wasActive) workspace.activeWindow = W;
    });
    safe(function () {
        if (M.deleted) return;
        hidden[swap.mId] = swap.mMark;
        M.opacity = 0;
        setSkip(M, true);
        M.minimized = true;
        makeTimer(50, function () {
            safe(function () {
                if (!M.deleted && M.minimized && M.opacity === 0 && (!activeSwap || activeSwap.wId !== swap.mId)) M.opacity = 1;
            });
        });
    });
    // Erst jetzt: Bis hierhin lösen die Änderungen an M und W synchron check() aus, das M sonst
    // als noch nicht minimierte Ablage wieder einblendete
    if (activeSwap === swap) activeSwap = null;
    // Übersprungene Titeländerungen nachholen, M zuerst für schnelle Folgewechsel
    safe(function () { if (!M.deleted) check(M); });
    safe(function () { if (!W.deleted) check(W); });
}

function commitSwap(cand, M, mMark) {
    const W = cand.w;
    const wId = cand.id;
    const mId = String(M.internalId);
    abortCandidate(wId, false);
    delete hidden[wId];
    if (activeSwap) finishSwap(activeSwap);

    const wasActive = workspace.activeWindow === M;
    const g = M.frameGeometry;
    const fg = g ? { x: g.x, y: g.y, width: g.width, height: g.height } : null;
    const maxMode = M.maximizeMode;
    const sameOutput = M.output === undefined || W.output === undefined || W.output === M.output;
    const sameSize = sameOutput && (!fg || (W.frameGeometry &&
        Math.abs(W.frameGeometry.width - fg.width) <= 2 &&
        Math.abs(W.frameGeometry.height - fg.height) <= 2 &&
        (maxMode === undefined || W.maximizeMode === maxMode)));

    const swap = { W: W, M: M, wId: wId, mId: mId, mMark: mMark, targetGeom: fg, wasActive: wasActive, geomReady: sameSize, done: false, revealTimer: null, onDamaged: null, onGeom: null };
    activeSwap = swap;

    safe(function () {
        W.opacity = 0;
        W.keepBelow = true;
        if (M.desktops !== undefined) W.desktops = M.desktops;
        if (M.activities !== undefined) W.activities = M.activities;
        setSkip(W, false);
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
    });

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
            setSkip(w, true, true);
            if (!w.minimized) w.minimized = true;
        } else if (hidden[id] || (STASH.test(caption) && w.skipTaskbar)) {
            // Verliert eine versteckte, minimierte Ablage die Markierung ganz (nicht ?shown#), kurz
            // auf das Gegenstück eines Fenstertauschs warten
            const prevMark = hidden[id];
            if (prevMark && w.minimized && isBrowser(w) && typeof QTimer === "function" && !STASH.test(caption)) {
                startCandidate(w, id, prevMark);
                return;
            }
            // Auch Ablagen eines nicht mehr gelisteten Browsers oder ausgetragenen Schlüssels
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
