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
  return { add: (w) => added(w), workspace };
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

test('Reentrancy-Schutz verhindert Endlosrekursion bei gegensätzlichen skipTaskbarChanged-Handlern', () => {
  const w = stash('helium');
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
  assert.doesNotThrow(() => run([w]));
  assert.ok(flips < 10, `zu viele skipTaskbar-Wechsel (${flips})`);
});

// ---------------------------------------------------------------- Update vom Fenstertausch (#306)

test('Vom Skript bis 0.3.91 unsichtbar oder versteckt zurückgelassene Fenster kommen zurück (#306)', () => {
  const gone = { skipTaskbar: true, skipSwitcher: true, skipPager: true, minimized: true };
  // Mitten im Tausch neu geladen: W noch durchsichtig, M schon versteckt und ohne Ablage-Seite
  const W = kwinWindow('helium', 'B – Helium', { opacity: 0, keepBelow: true });
  const M = kwinWindow('helium', 'A – Helium', { ...gone, opacity: 0 });
  // Eine Ablage bleibt versteckt, ist aber nicht mehr durchsichtig, wenn sie zurückkommt
  const S = kwinWindow('helium', `HWS-Ablage ${TOKEN} · C – Helium`, { ...gone, opacity: 0 });
  const other = kwinWindow('org.kde.yakuake', 'Yakuake', { ...gone, opacity: 0 });
  run([W, M, S, other]);
  for (const w of [W, M]) assert.ok(!w.skipTaskbar && !w.skipSwitcher && !w.skipPager && w.opacity === 1, w.caption);
  assert.ok(!W.keepBelow && isHidden(S) && S.opacity === 1);
  assert.ok(isHidden(other) && other.opacity === 0, 'fremdes Fenster verändert');
});

test('Eine Erweiterung bis 0.3.91 tauscht noch: Das zurückgeholte Fenster kommt nach vorn (#306)', () => {
  const M = kwinWindow('helium', 'A – Helium', { pid: 1 });
  const W = kwinWindow('helium', `HWS-Ablage ${TOKEN} · B – Helium`, { pid: 1 });
  const k = run([M, W]);
  const swap = (from, to, name) => {
    k.workspace.activeWindow = from;
    to.caption = `${name} – Helium`;
    to.captionChanged.emit();
    assert.ok(!to.skipTaskbar && to.minimized, 'allein zurückgeholt bleibt es minimiert');
    from.caption = `HWS-Ablage ${TOKEN} · ${name} – Helium`;
    from.captionChanged.emit();
    assert.ok(isHidden(from) && !to.minimized && !to.skipTaskbar);
    assert.equal(k.workspace.activeWindow, to);
  };
  swap(M, W, 'B');
  swap(W, M, 'A');
  // Ein geschlossenes Fenster, eins eines anderen Browsers oder ein nicht aktives holt nichts nach vorn
  for (const [pid, active, closed] of [[2, true, false], [1, false, false], [1, true, true]]) {
    const main = kwinWindow('helium', 'A – Helium', { pid: 1, internalId: 'a' });
    const back = kwinWindow('helium', `HWS-Ablage ${TOKEN} · B – Helium`, { pid, internalId: 'b' });
    const { workspace } = run([main, back]);
    workspace.activeWindow = active ? main : null;
    back.caption = 'B – Helium';
    back.captionChanged.emit();
    if (closed) back.closed.emit();
    main.caption = `HWS-Ablage ${TOKEN} · A – Helium`;
    main.captionChanged.emit();
    assert.ok(isHidden(main) && back.minimized);
  }
});
