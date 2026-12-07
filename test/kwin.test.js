'use strict';
// Das KWin-Skript unverändert gegen eine kleine Nachbildung der KWin-Scripting-API

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', 'kwin', 'contents', 'code', 'main.js'), 'utf8');
const TOKEN = '3f9c0a1b2c3d4e5f60718293';

function signal() {
  const fns = [];
  return { connect: (f) => fns.push(f), emit: () => fns.forEach((f) => f()) };
}

function kwinWindow(resourceClass, caption, extra = {}) {
  return {
    resourceClass,
    caption,
    internalId: `{${resourceClass}-${caption}}`,
    normalWindow: true,
    skipTaskbar: false,
    skipSwitcher: false,
    skipPager: false,
    minimized: false,
    captionChanged: signal(),
    minimizedChanged: signal(),
    skipTaskbarChanged: signal(),
    skipSwitcherChanged: signal(),
    skipPagerChanged: signal(),
    closed: signal(),
    ...extra,
  };
}

function run(windows, token = TOKEN, config = {}) {
  let added;
  const workspace = {
    windowList: () => windows,
    windowAdded: { connect: (f) => (added = f) },
  };
  const values = { token, ...config };
  vm.runInNewContext(SCRIPT, { workspace, readConfig: (key, def) => (key in values ? values[key] : def) });
  return { add: (w) => added(w) };
}

const stash = (cls) => kwinWindow(cls, `HWS-Ablage ${TOKEN} · Uni – ${cls}`);
const isHidden = (w) => w.skipTaskbar && w.skipSwitcher && w.skipPager && w.minimized;

test('Ablagen von Helium, Chrome und Chromium werden versteckt, unter X11 wie unter Wayland', () => {
  // X11-Fensterklassen wie gemessen und Wayland-App-IDs
  const classes = ['helium', 'Google-chrome', 'google-chrome', 'Chromium-browser', 'chromium-browser', 'Chromium', 'chromium'];
  const windows = classes.map(stash);
  const k = run(windows.slice(0, 3));
  for (const w of windows.slice(3)) k.add(w);
  for (const w of windows) assert.ok(isHidden(w), `${w.resourceClass}: Ablage nicht versteckt`);
});

test('Andere Programme, fremde Schlüssel und Dialoge bleiben sichtbar', () => {
  const windows = [
    stash('firefox'),
    stash('konsole'),
    kwinWindow('google-chrome', 'HWS-Ablage 000000000000000000000000 · Uni'),
    kwinWindow('chromium', 'HWS-Ablage  · Uni'),
    kwinWindow('google-chrome', `HWS-Ablage ${TOKEN} · Uni`, { normalWindow: false }),
    kwinWindow('google-chrome', 'Neuer Tab – Google Chrome'),
  ];
  run(windows);
  for (const w of windows) assert.ok(!w.skipTaskbar && !w.minimized, `${w.resourceClass} „${w.caption}“ versteckt`);
});

test('Ohne Schlüssel in kwinrc wird nichts versteckt', () => {
  const w = stash('google-chrome');
  run([w], '');
  assert.ok(!w.skipTaskbar && !w.minimized);
});

test('Ohne Schlüssel holt das Skript alle versteckten Ablagen zurück (install.sh --uninstall)', () => {
  const helium = stash('helium');
  const chrome = stash('google-chrome');
  run([helium, chrome]);
  assert.ok(isHidden(helium) && isHidden(chrome));
  // install.sh --uninstall löscht den Schlüssel und lädt das Skript neu, die Erweiterung markiert weiter
  const k = run([helium, chrome], '');
  for (const w of [helium, chrome]) assert.ok(!w.skipTaskbar && !w.skipSwitcher && !w.skipPager, `${w.resourceClass} bleibt versteckt`);
  // Auch eine Ablage, die erst danach markiert wird, bleibt sichtbar
  const later = stash('chromium');
  k.add(later);
  later.captionChanged.emit();
  assert.ok(!later.skipTaskbar && !later.minimized);
});

test('Verliert eine Chrome-Ablage die Markierung, kommt sie zurück in die Taskleiste', () => {
  const w = stash('google-chrome');
  run([w]);
  assert.ok(isHidden(w));
  w.caption = 'Neuer Tab – Google Chrome';
  w.captionChanged.emit();
  assert.ok(!w.skipTaskbar && !w.skipSwitcher && !w.skipPager);
  // Wieder markiert, z. B. nach dem Neuladen der Erweiterung
  w.caption = `HWS-Ablage ${TOKEN} · Uni`;
  w.captionChanged.emit();
  assert.ok(isHidden(w));
});

test('Die Browserliste aus kwinrc ersetzt die Standardliste', () => {
  const brave = stash('Brave-browser');
  const flatpak = stash('com.brave.Browser');
  const helium = stash('helium');
  const chrome = stash('google-chrome');
  run([brave, flatpak, helium, chrome], TOKEN, { browsers: ' Helium, brave-browser,,com.brave.browser ' });
  assert.ok(isHidden(brave) && isHidden(flatpak) && isHidden(helium));
  assert.ok(!chrome.skipTaskbar && !chrome.minimized, 'google-chrome steht nicht in der Liste');
});

test('Ohne oder mit leerer Browserliste gilt die Standardliste', () => {
  // Alle Browser, bei denen install.sh native-host.sh anmeldet, ein unbekannter wie Opera nicht
  const known = ['helium', 'google-chrome', 'chromium', 'chromium-browser', 'google-chrome-beta', 'google-chrome-unstable', 'brave-browser', 'vivaldi-stable', 'microsoft-edge'];
  for (const browsers of [undefined, '']) {
    const windows = known.map((c) => stash(c));
    const opera = stash('opera');
    run([...windows, opera], TOKEN, browsers === undefined ? {} : { browsers });
    for (const w of windows) assert.ok(isHidden(w), `browsers=${browsers}: ${w.resourceClass} nicht versteckt`);
    assert.ok(!opera.skipTaskbar && !opera.minimized, `browsers=${browsers}: Opera versteckt`);
  }
});

test('Fällt ein Browser aus der Liste, kommen seine versteckten Ablagen zurück in die Taskleiste', () => {
  const opera = stash('opera');
  run([opera], TOKEN, { browsers: 'helium,opera' });
  assert.ok(isHidden(opera));
  // install.sh --browsers '' lädt das Skript mit der Standardliste neu, das Fenster bleibt bestehen
  run([opera], TOKEN, { browsers: '' });
  assert.ok(!opera.skipTaskbar && !opera.skipSwitcher && !opera.skipPager);
});

test('Ändert sich der Schlüssel, kommen die mit dem alten Schlüssel versteckten Ablagen zurück', () => {
  const helium = stash('helium');
  const brave = stash('brave-browser');
  run([helium, brave], TOKEN, { browsers: 'helium,brave-browser' });
  assert.ok(isHidden(helium) && isHidden(brave));
  // install.sh trägt einen neuen Schlüssel ein und lädt das Skript neu; die Fenster tragen noch den alten.
  // Brave fällt dabei zugleich aus der Liste.
  run([helium, brave], 'ffffffffffffffffffffffff');
  for (const w of [helium, brave]) assert.ok(!w.skipTaskbar && !w.skipSwitcher && !w.skipPager, `${w.resourceClass} bleibt versteckt`);
});

// Ein zweiter Browser bzw. ein zweites Profil mit eigenem Schlüssel (#155)
const OTHER = 'fedcba9876543210fedcba98';
const otherStash = (cls) => kwinWindow(cls, `HWS-Ablage ${OTHER} · Ich – ${cls}`);

test('Mit mehreren Schlüsseln in kwinrc werden die Ablagen jedes Browsers versteckt (#155)', () => {
  for (const token of [`${TOKEN},${OTHER}`, ` ${OTHER} ,, ${TOKEN} `]) {
    const helium = stash('helium');
    const chromium = otherStash('chromium');
    const k = run([helium], token);
    k.add(chromium);
    assert.ok(isHidden(helium) && isHidden(chromium), token);
  }
  // Ein Schlüssel ist nur als ganzer Eintrag gültig, nicht als Teil der Liste
  const joined = kwinWindow('helium', `HWS-Ablage ${TOKEN},${OTHER} · Uni`);
  const half = kwinWindow('helium', `HWS-Ablage ${TOKEN.slice(0, 12)} · Uni`);
  run([joined, half], `${TOKEN},${OTHER}`);
  for (const w of [joined, half]) assert.ok(!w.skipTaskbar && !w.minimized, w.caption);
});

test('Wird ein Schlüssel ausgetragen, kommen nur seine Ablagen zurück in die Taskleiste (#155)', () => {
  const helium = stash('helium');
  const chromium = otherStash('chromium');
  run([helium, chromium], `${TOKEN},${OTHER}`);
  assert.ok(isHidden(helium) && isHidden(chromium));
  // install.sh --remove trägt den Schlüssel von Chromium aus und lädt das Skript neu
  run([helium, chromium], TOKEN);
  assert.ok(isHidden(helium));
  assert.ok(!chromium.skipTaskbar && !chromium.skipSwitcher && !chromium.skipPager);
});

test('Fremde Fenster mit „HWS-Ablage“ im Titel behalten skipTaskbar (#188)', () => {
  // Ein Dropdown-Terminal wie Yakuake zeigt den laufenden Befehl im Titel und steht nicht in der Taskleiste
  const yakuake = kwinWindow('org.kde.yakuake', "grep 'HWS-Ablage ' main.js — Yakuake",
    { skipTaskbar: true, skipSwitcher: true, skipPager: true });
  const k = run([yakuake]);
  yakuake.caption = 'grep -rn "HWS-Ablage ${token}" extension — Yakuake';
  yakuake.captionChanged.emit();
  const echo = kwinWindow('org.kde.yakuake', `echo HWS-Ablage ${TOKEN}x · — Yakuake`, { skipTaskbar: true });
  k.add(echo);
  assert.ok(yakuake.skipTaskbar && yakuake.skipSwitcher && yakuake.skipPager, 'Yakuake in die Taskleiste geholt');
  assert.ok(echo.skipTaskbar, echo.caption);
});

test('Ablagen mit fremdem Schlüssel oder sichtbar gemachte Ablagen kommen weiter zurück (#188)', () => {
  const old = kwinWindow('helium', 'HWS-Ablage ffffffffffffffffffffffff · Uni – Helium', { skipTaskbar: true });
  const shown = kwinWindow('helium', 'HWS-Ablage · Uni – Helium', { skipTaskbar: true });
  run([old, shown]);
  for (const w of [old, shown]) assert.ok(!w.skipTaskbar, w.caption);
});

test('Setzt der Browser skipTaskbar & Co. zurück, versteckt das Skript die Ablage wieder (#216)', () => {
  // Chromium unter X11 nimmt beim Wechsel der Arbeitsfläche _NET_WM_STATE_SKIP_TASKBAR weg
  const w = stash('helium');
  run([w]);
  assert.ok(isHidden(w));
  for (const [prop, changed] of [['skipTaskbar', 'skipTaskbarChanged'], ['skipSwitcher', 'skipSwitcherChanged'], ['skipPager', 'skipPagerChanged']]) {
    w[prop] = false;
    w[changed].emit();
    assert.ok(isHidden(w), `${prop} bleibt false`);
  }
  // Fremde Fenster behalten, was sie selbst setzen
  const konsole = kwinWindow('konsole', 'Konsole', { skipTaskbar: true });
  run([konsole]);
  konsole.skipTaskbar = false;
  konsole.skipTaskbarChanged.emit();
  assert.ok(!konsole.skipTaskbar);
});

// ---------------------------------------------------------------- Fenstertausch (#306)

function swapSignal() {
  const fns = [];
  return {
    connect: (f) => fns.push(f),
    disconnect: (f) => {
      const i = fns.indexOf(f);
      if (i >= 0) fns.splice(i, 1);
    },
    emit: () => [...fns].forEach((f) => f()),
    count: () => fns.length,
  };
}

function swapWindow(resourceClass, caption, extra = {}) {
  const w = {
    resourceClass,
    caption,
    internalId: `{${resourceClass}-${Math.random().toString(36).slice(2)}}`,
    normalWindow: true,
    skipTaskbar: false,
    skipSwitcher: false,
    skipPager: false,
    minimized: false,
    opacity: 1,
    keepBelow: false,
    deleted: false,
    pid: 4242,
    desktops: ['d1'],
    activities: ['act1'],
    maximizeMode: 0,
    frameGeometry: { x: 100, y: 120, width: 1200, height: 800 },
    setMaximize(v, h) {
      w.maximizeMode = (v ? 1 : 0) | (h ? 2 : 0);
    },
    captionChanged: swapSignal(),
    minimizedChanged: swapSignal(),
    skipTaskbarChanged: swapSignal(),
    skipSwitcherChanged: swapSignal(),
    skipPagerChanged: swapSignal(),
    damaged: swapSignal(),
    frameGeometryChanged: swapSignal(),
    closed: swapSignal(),
    ...extra,
  };
  return w;
}

function runSwap(windows, token = TOKEN, config = {}) {
  let added;
  let now = 0;
  const timers = [];
  class FakeQTimer {
    constructor() {
      this.interval = 0;
      this.singleShot = false;
      this.timeout = swapSignal();
      this._active = false;
    }
    start() {
      this._active = true;
      this._at = now + this.interval;
      if (!timers.includes(this)) timers.push(this);
    }
    stop() {
      this._active = false;
    }
  }
  const workspace = {
    activeWindow: windows.find((x) => !x.minimized) || null,
    windowList: () => windows,
    windowAdded: { connect: (f) => (added = f) },
  };
  const values = { token, ...config };
  vm.runInNewContext(SCRIPT, {
    workspace,
    QTimer: FakeQTimer,
    readConfig: (key, def) => (key in values ? values[key] : def),
  });
  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t._active && t._at <= end).sort((a, b) => a._at - b._at)[0];
      if (!due) break;
      now = due._at;
      due._active = false;
      due.timeout.emit();
    }
    now = end;
  };
  return { add: (w) => added(w), workspace, advance };
}

test('Fenstertausch bei gleicher Größe: Kandidat → Bestätigung wartet auf damaged und tauscht atomar (#306)', () => {
  const M = swapWindow('helium', 'Startseite – Helium', {
    desktops: ['d2'],
    activities: ['act2'],
    frameGeometry: { x: 200, y: 150, width: 1200, height: 800 },
  });
  const W = swapWindow('helium', `HWS-Ablage ${TOKEN} · B – Helium`, {
    frameGeometry: { x: 50, y: 50, width: 1200, height: 800 },
  });
  const k = runSwap([M, W]);
  assert.ok(isHidden(W));
  assert.equal(k.workspace.activeWindow, M);

  // p1: W verliert die Markierung → wird Kandidat, bleibt aber noch versteckt und minimiert
  W.caption = 'Zielseite – Helium';
  W.captionChanged.emit();
  assert.equal(W.minimized, true);
  assert.equal(W.skipTaskbar, true);

  // p5: M erhält die Markierung → Bestätigung: W wird unsichtbar entminimiert und positioniert
  M.caption = `HWS-Ablage ${TOKEN} · A – Helium`;
  M.captionChanged.emit();
  assert.equal(W.minimized, false);
  assert.equal(W.opacity, 0);
  assert.equal(W.keepBelow, true);
  assert.deepEqual(W.desktops, ['d2']);
  assert.deepEqual(W.activities, ['act2']);
  assert.deepEqual({ ...W.frameGeometry }, { x: 200, y: 150, width: 1200, height: 800 });
  // M bleibt sichtbar, bis W seinen frischen Frame gezeichnet hat
  assert.equal(M.minimized, false);

  // W meldet damaged → atomares Einblenden von W und Minimieren von M
  W.damaged.emit();
  assert.equal(W.opacity, 1);
  assert.equal(W.keepBelow, false);
  assert.equal(W.skipTaskbar, false);
  assert.equal(k.workspace.activeWindow, W);
  assert.ok(isHidden(M));
  assert.equal(M.opacity, 0);
  // Nach 50 ms wird M.opacity wieder 1 (sicher gegen späteres Entladen des Skripts)
  k.advance(60);
  assert.equal(M.opacity, 1);
});

test('Fenstertausch nach Größenänderung wartet auf passende frameGeometry + damaged (#306)', () => {
  const M = swapWindow('helium', 'A – Helium', {
    frameGeometry: { x: 300, y: 200, width: 900, height: 600 },
  });
  const W = swapWindow('helium', `HWS-Ablage ${TOKEN} · B – Helium`, {
    frameGeometry: { x: 100, y: 100, width: 1200, height: 800 },
  });
  // Simuliert asynchrone Wayland-Größenänderung: frameGeometry-Zuweisung wirkt verzögert
  let curGeom = { x: 100, y: 100, width: 1200, height: 800 };
  let requested = null;
  Object.defineProperty(W, 'frameGeometry', {
    get: () => curGeom,
    set: (v) => (requested = v),
    configurable: true,
  });
  const k = runSwap([M, W]);
  W.caption = 'B – Helium';
  W.captionChanged.emit();
  M.caption = `HWS-Ablage ${TOKEN} · A – Helium`;
  M.captionChanged.emit();

  assert.deepEqual({ ...requested }, { x: 300, y: 200, width: 900, height: 600 });
  // Ein alter Frame in alter Größe blendet W noch NICHT ein (kein Wrong-Size-Flash!)
  W.damaged.emit();
  assert.equal(W.opacity, 0);
  assert.equal(M.minimized, false);

  // Jetzt hat Chromium die neue Größe bestätigt und einen Frame gezeichnet
  curGeom = { x: 300, y: 200, width: 900, height: 600 };
  W.frameGeometryChanged.emit();
  W.damaged.emit();
  assert.equal(W.opacity, 1);
  assert.equal(W.keepBelow, false);
  assert.equal(k.workspace.activeWindow, W);
  assert.ok(isHidden(M));
});

test('Fenstertausch bricht ab bei >1 Kandidat, Timeout, externem Entminimieren und fremdem Prozess/Schlüssel (#306)', () => {
  // 1. Zwei Ablagen verlieren zugleich die Markierung (Erweiterung deaktiviert) → beide sofort sichtbar
  const W1 = swapWindow('helium', `HWS-Ablage ${TOKEN} · B – Helium`);
  const W2 = swapWindow('helium', `HWS-Ablage ${TOKEN} · C – Helium`);
  const k1 = runSwap([W1, W2]);
  W1.caption = 'B – Helium';
  W1.captionChanged.emit();
  assert.equal(W1.skipTaskbar, true);
  W2.caption = 'C – Helium';
  W2.captionChanged.emit();
  assert.equal(W1.skipTaskbar, false);
  assert.equal(W2.skipTaskbar, false);

  // 2. Einzelner Kandidat ohne Bestätigung → nach 250 ms wieder in der Taskleiste
  const W3 = swapWindow('helium', `HWS-Ablage ${TOKEN} · D – Helium`);
  const k2 = runSwap([W3]);
  W3.caption = 'D – Helium';
  W3.captionChanged.emit();
  assert.equal(W3.skipTaskbar, true);
  k2.advance(250);
  assert.equal(W3.skipTaskbar, false);

  // 3. Externes Entminimieren (Tab-Suche) → sofort abgebrochen
  const W4 = swapWindow('helium', `HWS-Ablage ${TOKEN} · E – Helium`);
  runSwap([W4]);
  W4.caption = 'E – Helium';
  W4.captionChanged.emit();
  assert.equal(W4.skipTaskbar, true);
  W4.minimized = false;
  W4.minimizedChanged.emit();
  assert.equal(W4.skipTaskbar, false);

  // 4. Anderer Prozess (pid) oder anderer Schlüssel bestätigt keinen Kandidaten
  const W5 = swapWindow('helium', `HWS-Ablage ${TOKEN} · F – Helium`, { pid: 100 });
  const MOtherPid = swapWindow('helium', 'G – Helium', { pid: 200 });
  const k4 = runSwap([W5, MOtherPid], `${TOKEN},${OTHER}`);
  W5.caption = 'F – Helium';
  W5.captionChanged.emit();
  MOtherPid.caption = `HWS-Ablage ${TOKEN} · G – Helium`;
  MOtherPid.captionChanged.emit();
  assert.equal(W5.minimized, true, 'fremde PID darf W5 nicht tauschen');
  assert.ok(isHidden(MOtherPid));
  k4.advance(260);
  assert.equal(W5.skipTaskbar, false);
});

test('Start-Aufräumen und Schließen mitten im Tausch lassen nie ein unsichtbares Fenster zurück (#306)', () => {
  // Skript neu geladen, während ein sichtbares Fenster noch Deckkraft 0 hatte
  const stuck = swapWindow('helium', 'A – Helium', { opacity: 0, keepBelow: true, minimized: false });
  runSwap([stuck]);
  assert.equal(stuck.opacity, 1);
  assert.equal(stuck.keepBelow, false);

  // M wird mitten im Warten auf damaged geschlossen → W wird sofort eingeblendet
  const M = swapWindow('helium', 'A – Helium');
  const W = swapWindow('helium', `HWS-Ablage ${TOKEN} · B – Helium`);
  runSwap([M, W]);
  W.caption = 'B – Helium';
  W.captionChanged.emit();
  M.caption = `HWS-Ablage ${TOKEN} · A – Helium`;
  M.captionChanged.emit();
  assert.equal(W.opacity, 0);
  M.deleted = true;
  M.closed.emit();
  assert.equal(W.opacity, 1);
  assert.equal(W.keepBelow, false);
});

test('Reentrancy-Schutz verhindert Endlosrekursion bei gegensätzlichen skipTaskbarChanged-Handlern', () => {
  const w = swapWindow('helium', `HWS-Ablage ${TOKEN} · B – Helium`);
  let skip = false;
  let flips = 0;
  Object.defineProperty(w, 'skipTaskbar', {
    get: () => skip,
    set: (v) => {
      if (skip === v) return;
      skip = v;
      flips++;
      w.skipTaskbarChanged.emit();
    },
    configurable: true,
  });
  // Ein fremdes Skript setzt skipTaskbar synchron zurück, sobald unser Skript es auf true setzt
  w.skipTaskbarChanged.connect(() => {
    if (w.skipTaskbar && flips < 20) w.skipTaskbar = false;
  });
  assert.doesNotThrow(() => runSwap([w]));
  assert.ok(flips < 10, `zu viele skipTaskbar-Wechsel (${flips})`);
});

test('Mehr-Monitor-Tausch verschiebt maximiertes Zielfenster auf den Bildschirm von M, bevor es maximiert (#306)', () => {
  const M = swapWindow('helium', 'A – Helium', {
    output: 'DP-2',
    maximizeMode: 3,
    frameGeometry: { x: 1920, y: 0, width: 1920, height: 1080 },
  });
  const W = swapWindow('helium', `HWS-Ablage ${TOKEN} · B – Helium`, {
    output: 'DP-1',
    maximizeMode: 3,
    frameGeometry: { x: 0, y: 0, width: 1920, height: 1080 },
  });
  const steps = [];
  let geom = { x: 0, y: 0, width: 1920, height: 1080 };
  Object.defineProperty(W, 'frameGeometry', {
    get: () => geom,
    set: (v) => {
      geom = { ...v };
      W.output = v.x >= 1920 ? 'DP-2' : 'DP-1';
      steps.push(`geom:${v.x}`);
    },
    configurable: true,
  });
  W.setMaximize = (v, h) => {
    W.maximizeMode = (v ? 1 : 0) | (h ? 2 : 0);
    steps.push(`max:${W.maximizeMode}@${W.output}`);
  };
  const k = runSwap([M, W]);
  W.caption = 'B – Helium';
  W.captionChanged.emit();
  M.caption = `HWS-Ablage ${TOKEN} · A – Helium`;
  M.captionChanged.emit();
  assert.deepEqual(steps, ['max:0@DP-1', 'geom:1920', 'max:3@DP-2']);
  W.frameGeometryChanged.emit();
  W.damaged.emit();
  assert.equal(W.output, 'DP-2');
  assert.equal(W.maximizeMode, 3);
  assert.equal(k.workspace.activeWindow, W);
  assert.ok(isHidden(M));
});

test('Titeländerungen während eines laufenden Tauschs werden in finishSwap nachgeholt (#306)', () => {
  const M = swapWindow('helium', 'A – Helium');
  const W = swapWindow('helium', `HWS-Ablage ${TOKEN} · B – Helium`);
  const k = runSwap([M, W]);
  // Erster Tausch M ↔ W startet und wartet auf damaged
  W.caption = 'B – Helium';
  W.captionChanged.emit();
  M.caption = `HWS-Ablage ${TOKEN} · A – Helium`;
  M.captionChanged.emit();
  assert.equal(W.opacity, 0);
  // Noch während Swap 1 wartet, dreht ein schneller Folgewechsel die Titel schon zurück
  M.caption = 'A – Helium';
  M.captionChanged.emit();
  W.caption = `HWS-Ablage ${TOKEN} · B – Helium`;
  W.captionChanged.emit();
  // Swap 1 beendet sich → finishSwap prüft M und W nach und startet sofort Swap 2
  W.damaged.emit();
  assert.equal(M.minimized, false, 'M muss durch nachgeholten Folgewechsel wieder entminimiert sein');
  M.damaged.emit();
  assert.equal(M.opacity, 1);
  assert.equal(k.workspace.activeWindow, M);
  assert.ok(isHidden(W));
});
