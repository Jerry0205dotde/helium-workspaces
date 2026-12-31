// Versteckt die Ablage-Fenster der Workspaces-Erweiterung in Helium, Google Chrome,
// Chromium und weiteren Browsern aus kwinrc: nicht in Taskleiste, Alt+Tab, Übersicht
// oder Pager und immer minimiert. Erkannt werden sie am Titel "HWS-Ablage <Schlüssel>"; der geräteeigene
// Schlüssel steht in kwinrc (von install.sh gesetzt), damit Webseiten sich nicht als
// Ablage ausgeben können. Verliert ein Fenster die Markierung (z. B. Erweiterung
// deaktiviert), taucht es wieder in der Taskleiste auf, damit keine Tabs unsichtbar
// verloren gehen. Ohne Schlüssel (install.sh --uninstall löscht ihn zuerst) holt das
// Skript alle Ablagen zurück.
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

function isBrowser(w) {
    return BROWSERS.indexOf((w.resourceClass || "").toLowerCase()) !== -1;
}

const inCheck = {};
// Eine Erweiterung bis 0.3.91 wechselt mit vielen Tabs das Fenster, statt Tabs zu verschieben (#306):
// Die Ablage-Seite geht aus der Ablage des Ziels, dann bekommt das gezeigte Fenster eine. Bis zum
// Update der Erweiterung kommt deshalb die zuletzt zurückgeholte Ablage nach vorn, wenn das
// Skript das aktive Fenster versteckt, sonst wäre keins mehr zu sehen.
let shownLast = null;

function unhide(w) {
    w.skipTaskbar = false;
    w.skipSwitcher = false;
    w.skipPager = false;
    shownLast = w;
}

function hide(w) {
    if (!w.skipTaskbar) w.skipTaskbar = true;
    if (!w.skipSwitcher) w.skipSwitcher = true;
    if (!w.skipPager) w.skipPager = true;
    if (shownLast === w) shownLast = null;
    if (w.minimized) return;
    const next = workspace.activeWindow === w && shownLast && shownLast.pid === w.pid ? shownLast : null;
    w.minimized = true;
    if (!next) return;
    next.minimized = false;
    workspace.activeWindow = next;
}

function check(w) {
    if (!w || !w.normalWindow) return;
    const id = String(w.internalId);
    // Die Änderungen unten lösen check() synchron wieder aus
    if (inCheck[id]) return;
    inCheck[id] = true;
    try {
        const caption = w.caption || "";
        if (isBrowser(w) && MARKS.some(function (mark) { return caption.indexOf(mark) !== -1; })) {
            hidden[id] = true;
            hide(w);
        } else if (hidden[id] || (STASH.test(caption) && w.skipTaskbar)) {
            // Auch Ablagen eines Browsers, der nicht mehr in der Liste steht, und Ablagen mit
            // einem Schlüssel, der nicht mehr eingetragen ist (install.sh --remove), kommen zurück
            delete hidden[id];
            unhide(w);
        }
    } finally {
        delete inCheck[id];
    }
}

function watch(w) {
    // Bis 0.3.91 machte das Skript Fenster beim Wechsel kurz durchsichtig (#306). Was es beim
    // Update so zurückließ, auch ohne Ablage-Seite noch versteckt, kommt zurück.
    if (w && w.normalWindow && isBrowser(w)) {
        if (w.opacity === 0) {
            w.opacity = 1;
            w.keepBelow = false;
        }
        if (w.minimized && w.skipTaskbar && w.skipSwitcher && w.skipPager) hidden[String(w.internalId)] = true;
    }
    check(w);
    w.captionChanged.connect(function () { check(w); });
    w.minimizedChanged.connect(function () { check(w); });
    // Chromium setzt unter X11 beim Wechsel der Arbeitsfläche skipTaskbar zurück (#216)
    w.skipTaskbarChanged.connect(function () { check(w); });
    w.skipSwitcherChanged.connect(function () { check(w); });
    w.skipPagerChanged.connect(function () { check(w); });
    w.closed.connect(function () {
        delete hidden[String(w.internalId)];
        if (shownLast === w) shownLast = null;
    });
}

workspace.windowList().forEach(watch);
workspace.windowAdded.connect(watch);
