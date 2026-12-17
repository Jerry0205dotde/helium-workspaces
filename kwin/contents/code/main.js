// Versteckt Ablage-Fenster ("HWS-Ablage <Schlüssel>") und tauscht sie unter Wayland atomar (#188, #216, #306)
const PREFIX = "HWS-Ablage ";
const STASH = /HWS-Ablage ([0-9a-f]{24} )?· /;
const splitCsv = (s) => String(s).split(",").map((x) => x.trim()).filter(Boolean);
const MARKS = splitCsv(readConfig("token", "")).map((token) => PREFIX + token + " ");
const DEFAULT_BROWSERS = "helium,google-chrome,chromium,chromium-browser,google-chrome-beta,google-chrome-unstable,brave-browser,vivaldi-stable,microsoft-edge";
const BROWSERS = splitCsv((readConfig("browsers", "") || DEFAULT_BROWSERS).toLowerCase());

const CANDIDATE_MS = 250;
const REVEAL_SAME_MS = 40;
const REVEAL_RESIZE_MS = 180;
const GEOM_TOLERANCE = 6;

const hidden = {};
const candidates = {};
const inCheck = {};
const timers = []; // verhindert GC laufender QTimer in QJSEngine
let activeSwap = null;

const isBrowser = (w) => BROWSERS.includes((w.resourceClass || "").toLowerCase());
const markOf = (caption) => MARKS.find((m) => caption.includes(m)) || null;
const safe = (fn) => { try { fn(); } catch (e) {} };
const noop = () => {};

function timer(ms, fn) {
    if (typeof QTimer !== "function") return noop;
    const t = new QTimer();
    t.singleShot = true;
    t.interval = ms;
    timers.push(t);
    const drop = () => {
        const i = timers.indexOf(t);
        if (i !== -1) timers.splice(i, 1);
    };
    t.timeout.connect(() => { drop(); fn(); });
    t.start();
    return () => { drop(); safe(() => t.stop()); };
}

function setSkip(w, on, lazy) {
    ["skipTaskbar", "skipSwitcher", "skipPager"].forEach((k) => { if (!lazy || !w[k] !== !on) w[k] = on; });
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
    c.cancel();
    if (restore) {
        delete hidden[id];
        safe(() => { if (!c.w.deleted) unhide(c.w); });
    }
}

function startCandidate(w, id, mark) {
    const existing = Object.keys(candidates);
    if (existing.length > 0 && !(existing.length === 1 && existing[0] === id)) {
        existing.forEach((k) => abortCandidate(k, true));
        delete hidden[id];
        return unhide(w);
    }
    if (candidates[id]) return;
    candidates[id] = { w, id, mark, pid: w.pid, cancel: timer(CANDIDATE_MS, () => abortCandidate(id, true)) };
}

function findCandidate(mark, pid, excludeId) {
    const hits = Object.keys(candidates)
        .map((id) => candidates[id])
        .filter((c) => c.id !== excludeId && c.mark === mark && (pid === undefined || c.pid === undefined || c.pid === pid));
    return hits.length === 1 ? hits[0] : null;
}

function geomMatches(w, target, tol) {
    const g = w.frameGeometry;
    return !target || !g ? !target : Math.abs(g.width - target.width) <= tol && Math.abs(g.height - target.height) <= tol;
}

function disconnectSwap(swap) {
    [["damaged", "onDamaged"], ["frameGeometryChanged", "onGeom"]].forEach(([sigName, prop]) => {
        safe(() => {
            const sig = swap.W[sigName];
            if (swap[prop] && sig && typeof sig.disconnect === "function") sig.disconnect(swap[prop]);
        });
        swap[prop] = null;
    });
}

function finishSwap(swap) {
    if (!swap || swap.done) return;
    swap.done = true;
    swap.cancel();
    disconnectSwap(swap);
    const { W, M } = swap;
    safe(() => {
        if (W.deleted) return;
        W.keepBelow = false;
        W.opacity = 1;
        if (swap.wasActive) workspace.activeWindow = W;
    });
    safe(() => {
        if (M.deleted) return;
        hidden[swap.mId] = swap.mMark;
        M.opacity = 0;
        setSkip(M, true);
        M.minimized = true;
        timer(50, () => safe(() => {
            if (!M.deleted && M.minimized && M.opacity === 0 && (!activeSwap || activeSwap.wId !== swap.mId)) M.opacity = 1;
        }));
    });
    if (activeSwap === swap) activeSwap = null;
    safe(() => { if (!M.deleted) check(M); });
    safe(() => { if (!W.deleted) check(W); });
}

function commitSwap(cand, M, mMark) {
    const { w: W, id: wId } = cand;
    const mId = String(M.internalId);
    abortCandidate(wId, false);
    delete hidden[wId];
    if (activeSwap) finishSwap(activeSwap);

    const g = M.frameGeometry;
    const fg = g ? { x: g.x, y: g.y, width: g.width, height: g.height } : null;
    const maxMode = M.maximizeMode;
    const sameOutput = M.output === undefined || W.output === undefined || W.output === M.output;
    const sameSize = sameOutput && (!fg || (geomMatches(W, fg, 2) && (maxMode === undefined || W.maximizeMode === maxMode)));
    const swap = { W, M, wId, mId, mMark, wasActive: workspace.activeWindow === M, geomReady: sameSize, done: false, cancel: noop, onDamaged: null, onGeom: null };
    activeSwap = swap;

    safe(() => {
        W.opacity = 0;
        W.keepBelow = true;
        if (M.desktops !== undefined) W.desktops = M.desktops;
        if (M.activities !== undefined) W.activities = M.activities;
        setSkip(W, false);
        W.minimized = false;
        if (maxMode !== undefined && typeof W.setMaximize === "function") {
            if (maxMode === 0 || (!sameOutput && W.maximizeMode)) W.setMaximize(false, false);
            if (fg) W.frameGeometry = fg;
            if (maxMode !== 0) W.setMaximize((maxMode & 1) !== 0, (maxMode & 2) !== 0);
        } else if (fg) W.frameGeometry = fg;
    });

    if (!W.damaged || typeof W.damaged.connect !== "function") return finishSwap(swap);
    const ready = () => !W.frameGeometry || geomMatches(W, fg, GEOM_TOLERANCE);
    swap.onDamaged = () => {
        if (swap.done) return;
        if (!swap.geomReady && ready()) swap.geomReady = true;
        if (swap.geomReady) finishSwap(swap);
    };
    W.damaged.connect(swap.onDamaged);
    if (!sameSize && W.frameGeometryChanged && typeof W.frameGeometryChanged.connect === "function") {
        swap.onGeom = () => { if (!swap.done && ready()) swap.geomReady = true; };
        W.frameGeometryChanged.connect(swap.onGeom);
    }
    swap.cancel = timer(sameSize ? REVEAL_SAME_MS : REVEAL_RESIZE_MS, () => finishSwap(swap));
}

function check(w) {
    if (!w || !w.normalWindow) return;
    const id = String(w.internalId);
    if (inCheck[id] || (activeSwap && (id === activeSwap.wId || id === activeSwap.mId))) return;
    inCheck[id] = true;
    try {
        const caption = w.caption || "";
        const mark = markOf(caption);
        if (mark && isBrowser(w)) {
            if (!hidden[id] && !w.minimized) {
                const cand = findCandidate(mark, w.pid, id);
                if (cand) return commitSwap(cand, w, mark);
            }
            if (candidates[id]) abortCandidate(id, false);
            hidden[id] = mark;
            setSkip(w, true, true);
            if (!w.minimized) w.minimized = true;
        } else if (hidden[id] || (STASH.test(caption) && w.skipTaskbar)) {
            const prevMark = hidden[id];
            if (prevMark && w.minimized && isBrowser(w) && typeof QTimer === "function" && !STASH.test(caption)) {
                return startCandidate(w, id, prevMark);
            }
            if (candidates[id]) abortCandidate(id, false);
            delete hidden[id];
            unhide(w);
        }
    } finally {
        delete inCheck[id];
    }
}

function watch(w) {
    if (w && w.normalWindow && isBrowser(w) && !w.minimized && w.opacity === 0) {
        if (w.keepBelow) w.keepBelow = false;
        w.opacity = 1;
    }
    check(w);
    ["captionChanged", "skipTaskbarChanged", "skipSwitcherChanged", "skipPagerChanged"].forEach((sig) => w[sig].connect(() => check(w)));
    w.minimizedChanged.connect(() => {
        const id = String(w.internalId);
        if (candidates[id] && !w.minimized) return abortCandidate(id, true);
        check(w);
    });
    w.closed.connect(() => {
        const id = String(w.internalId);
        if (candidates[id]) abortCandidate(id, false);
        if (activeSwap && (id === activeSwap.wId || id === activeSwap.mId)) finishSwap(activeSwap);
        delete hidden[id];
    });
}

workspace.windowList().forEach(watch);
workspace.windowAdded.connect(watch);
