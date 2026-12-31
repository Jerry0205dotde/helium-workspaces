'use strict';
// Jede Aktion an jeder Stelle abgebrochen (#247): Endet der Service Worker oder lädt die
// Erweiterung neu, nachdem die Aktion n Aufrufe weit gekommen ist, fehlt danach kein Tab, keiner
// steht doppelt da, und die Sicherung entspricht dem Bestand. Die Aktion ist dann entweder
// ganz ausgeführt oder gar nicht, nur das Ersetzen beim Import darf halb fertig sein.

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, check, ok, url, where, shows, interruptEverywhere } = require('./harness');

const SPEC = {
  pinned: ['p1'],
  workspaces: {
    A: ['a1', { url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }],
    B: [{ url: 'b1', group: 'Lesen', color: 'red' }, 'b2'],
    C: ['c1'],
  },
};
const ALL = { ...SPEC.workspaces, pinned: SPEC.pinned };

// Ein Test je Art des Abbruchs. todo nennt je Art die Issues zu bekannten Fehlern: Solange sie
// offen sind, scheitert der Test, ohne den Lauf scheitern zu lassen. Ist alles behoben, den
// Eintrag streichen, damit der Test wieder zählt.
function everywhere(name, spec, todo = {}) {
  for (const [kind, label] of [['worker', 'Service Worker endet'], ['reload', 'Erweiterung lädt neu']]) {
    test(`${name}, an jeder Stelle: ${label}`, { todo: todo[kind] }, async () => {
      assert.deepEqual(await interruptEverywhere(kind, spec), []);
    });
  }
}

// Ein Tab der Export-Datei
const tab = (name, group) => ({ url: url(name), title: url(name), ...(group ? { group } : {}) });

// Workspace-IDs nach dem aktuellen Stand: Der Import legt neue an
const byName = (env) =>
  Object.defineProperty(env, 'ids', {
    get() {
      return Object.fromEntries(this.b.local.data.workspaces.map((x) => [x.name, x.id]));
    },
  });

const MOVED = { ...ALL, A: SPEC.workspaces.A.slice(1), B: [...SPEC.workspaces.B, 'a1'] };
everywhere('Tab verschieben', {
  make: () => setup(SPEC),
  act: (env) => env.w.send({ type: 'moveTab', tabId: where(env, 'a1').tab.id, wsId: env.ids.B }),
  outcomes: { unverändert: ALL, verschoben: MOVED },
  done: (env) => check(env, MOVED),
});

// In den ersten 20 s nach einem Browserstart ergänzt der Abgleich Tabs, die laut Sicherung
// fehlen (repairFromBackup). Ein verschobener Tab, den die Sicherung noch im alten Workspace
// führt, darf dort nicht neu entstehen (#268).
everywhere('Tab verschieben nach Browserstart', {
  make: async () => {
    const env = await setup(SPEC);
    env.b.restart();
    await env.b.startWorker('startup').settle();
    assert.ok(env.b.now <= env.b.session.data.entriesUntil, 'Testfehler: der Start ist schon vorbei');
    return env;
  },
  act: (env) => env.w.send({ type: 'moveTab', tabId: where(env, 'a1').tab.id, wsId: env.ids.B }),
  outcomes: { unverändert: ALL, verschoben: MOVED },
  done: (env) => check(env, MOVED),
});

// Nach Schließen per X stellt Chromium beim Start nur eine Ablage wieder her, der Abgleich baut
// das Hauptfenster neu auf (#341). Abgebrochen darf dabei kein Tab fehlen oder doppelt da sein.
// Ein beim Start übergebener Link landet aktiv in der Ablage und kommt ins neue Fenster. Endet
// der Service Worker, bevor der Plan steht, ist die Ablage-Seite schon wieder aktiv: Der Link
// bleibt dann in der Ablage (B), erhalten wie jeder andere Tab dort.
// Lädt die Erweiterung vor der ersten Sicherung neu, erkennt sie die Ablagen an ihren Tabs (#372).
for (const link of [false, true]) {
  const want = link ? { ...ALL, A: [...SPEC.workspaces.A, 'l1'] } : ALL;
  everywhere(`Neuaufbau nach Schließen per X${link ? ' mit Link vom Start' : ''}`, {
    make: async () => {
      const env = await setup(SPEC);
      await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: env.ids.B }));
      await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: env.ids.A }));
      await env.w.settle();
      await env.b.closeWindowByX(env.win);
      await env.w.settle();
      env.b.restart();
      if (link) {
        const st = env.b.windows[0];
        const t = env.b.newTab(url('l1'));
        st.tabs.push(t);
        for (const x of st.tabs) x.active = x === t;
        // Fertig geladene Tabs stoßen sonst eine Sicherung an, die eine fehlende verdeckt
        env.b.holdLoads = true;
      }
      return env;
    },
    wake: false,
    act: (env) => env.b.startWorker('startup'),
    outcomes: { vollständig: want, ...(link ? { 'Link in der Ablage': { ...ALL, B: [...SPEC.workspaces.B, 'l1'] } } : {}) },
    // Die neue Tab-Seite des neuen Fensters bleibt nicht stehen
    opts: { allowNewTab: false },
    done: (env) => {
      assert.equal(shows(env, env.b.mains()[0].id), 'A');
      check(env, want, { allowNewTab: false });
    },
  });
}

// Der zuletzt aktive Tab entsteht beim Aufbau aus der Sicherung gleich, auch hinter schon
// zurückgestellten Einträgen, also außer der Reihe (#383). Abgebrochen erkennt der Abgleich
// ihn trotzdem als angelegt: Kein Tab fehlt oder steht doppelt da.
const MANY = { A: ['a1'], B: Array.from({ length: 8 }, (_, i) => `m${i + 1}`) };
// B zeigen, m8 aktiv und in der Sicherung markiert
async function lastActive8() {
  const env = await setup({ workspaces: MANY });
  await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: env.ids.B }));
  await env.b.chrome.tabs.update(where(env, 'm8').tab.id, { active: true });
  await env.b.chrome.tabs.create({ windowId: env.win, url: url('x0'), active: false });
  await env.w.settle();
  await env.b.chrome.tabs.remove(where(env, 'x0').tab.id);
  await env.w.settle();
  return env;
}
everywhere('Neuaufbau nach Schließen per X, zuletzt aktiv der achte Tab (#383)', {
  make: async () => {
    const env = await lastActive8();
    await env.b.closeWindowByX(env.win);
    await env.w.settle();
    env.b.restart();
    env.b.holdLoads = true;
    return env;
  },
  wake: false,
  act: (env) => env.b.startWorker('startup'),
  outcomes: { vollständig: MANY },
  opts: { allowNewTab: false },
  done: (env) => {
    assert.equal(shows(env, env.b.mains()[0].id), 'B');
    check(env, MANY, { allowNewTab: false });
  },
});
everywhere('Wechsel aus der Sicherung, zuletzt aktiv der achte Tab (#383)', {
  make: async () => {
    const env = await lastActive8();
    await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: env.ids.A }));
    await env.w.settle();
    env.b.restart({ restore: 'none' });
    await env.b.startWorker('startup').settle();
    env.b.holdLoads = true;
    return env;
  },
  act: (env) => env.w.send({ type: 'switch', windowId: env.b.mains()[0].id, wsId: env.ids.B }),
  outcomes: { 'unverändert oder gewechselt': MANY },
  done: (env) => {
    assert.equal(shows(env, env.b.mains()[0].id), 'B');
    check(env, MANY);
  },
});

const MERGED = { ...ALL, A: [...SPEC.workspaces.A, 'a4', 'a5'], B: [...SPEC.workspaces.B, 'b3'], pinned: ['p1', 'p2'] };
everywhere('Import mit Zusammenführen', {
  // Der eigene Export mit weiteren Tabs
  make: async () => {
    const env = await setup(SPEC);
    const file = JSON.parse(JSON.stringify(await ok(env.w.request({ type: 'export' }))));
    file.workspaces.find((x) => x.name === 'A').tabs.push(tab('a4'), tab('a5'));
    file.workspaces.find((x) => x.name === 'B').tabs.push(tab('b3'));
    file.pinned.push(tab('p2'));
    return Object.assign(env, { text: JSON.stringify(file) });
  },
  act: (env) => env.w.send({ type: 'import', mode: 'merge', text: env.text }),
  outcomes: { unverändert: ALL, zusammengeführt: MERGED },
  done: (env) => check(env, MERGED),
});

// Ersetzen legt erst die neuen Workspaces auf einmal an und löscht dann die alten: Abgebrochen
// bleiben alte neben allen neuen stehen, jeder mit all seinen Tabs. Gelöschte lassen sich
// zurückholen.
const REPLACEMENT = {
  X: ['x1', { url: 'x2', group: 'G', color: 'pink' }, { url: 'x3', group: 'G', color: 'pink' }],
  Y: ['y1'],
};
const REPLACEMENT_FILE = JSON.stringify({
  format: 'helium-workspaces',
  version: 1,
  pinned: [tab('p1'), tab('p9')],
  workspaces: [
    { name: 'X', color: '#abcdef', groups: [{ id: 'g', title: 'G', color: 'pink' }], tabs: [tab('x1'), tab('x2', 'g'), tab('x3', 'g')] },
    { name: 'Y', color: '#fedcba', tabs: [tab('y1')] },
  ],
});
everywhere('Import mit Ersetzen', {
  make: async () => byName(await setup(SPEC)),
  act: (env) => env.w.send({ type: 'import', mode: 'replace', confirmed: true, text: REPLACEMENT_FILE }),
  outcomes: {
    unverändert: ALL,
    'ganz oder teilweise ersetzt': (env) => ({
      ...Object.fromEntries(Object.entries(SPEC.workspaces).filter(([n]) => n in env.ids)),
      ...REPLACEMENT,
      pinned: ['p1', 'p9'],
    }),
  },
  done: (env) => {
    assert.deepEqual(env.b.local.data.workspaces.map((x) => x.name), ['X', 'Y']);
    check(env, { ...REPLACEMENT, pinned: ['p1', 'p9'] });
  },
});

// Das Popup bekommt die Antwort vor der Sicherung (#297): Endet der Service Worker danach,
// holt der Abgleich sie nach
everywhere('Wechsel über das Popup', {
  make: () => setup(SPEC),
  act: (env) => env.w.send({ type: 'show', windowId: env.win, wsId: env.ids.B }),
  outcomes: { 'unverändert oder gewechselt': ALL },
  done: (env) => {
    assert.equal(shows(env, env.win), 'B');
    check(env, ALL);
  },
});

const DELETED = { A: SPEC.workspaces.A, C: SPEC.workspaces.C, pinned: SPEC.pinned };
// B hat eine Gruppe, die beim Löschen vor dem Schließen der Ablage aufgelöst wird
everywhere('Workspace löschen', {
  make: () => setup(SPEC),
  act: (env) => env.w.send({ type: 'delete', wsId: env.ids.B }),
  outcomes: { unverändert: ALL, gelöscht: DELETED },
  done: (env) => {
    assert.deepEqual(env.b.local.data.workspaces.map((x) => x.name), ['A', 'C']);
    check(env, DELETED);
  },
});

const LINKED = { ...ALL, B: [...SPEC.workspaces.B, 'l1'] };
everywhere('Link in Workspace öffnen', {
  make: () => setup(SPEC),
  act: (env) => env.b.fire('contextMenus.onClicked', { menuItemId: `link:${env.ids.B}`, linkUrl: url('l1') }, where(env, 'a1').tab),
  outcomes: { unverändert: ALL, geöffnet: LINKED },
  done: (env) => check(env, LINKED),
});

// Ein neuer Workspace hat noch keine Ablage: Sie entsteht erst für den Link (#289)
const EMPTY = { ...ALL, D: [] };
const LINKED_EMPTY = { ...ALL, D: ['l1'] };
everywhere('Link in leeren Workspace öffnen', {
  make: async () => {
    const env = await setup(SPEC);
    env.ids.D = (await ok(env.w.request({ type: 'create', name: 'D' }))).id;
    return env;
  },
  act: (env) => env.b.fire('contextMenus.onClicked', { menuItemId: `link:${env.ids.D}`, linkUrl: url('l1') }, where(env, 'a1').tab),
  outcomes: { unverändert: EMPTY, geöffnet: LINKED_EMPTY },
  done: (env) => check(env, LINKED_EMPTY),
});

// Der Wecker entlädt die Tabs der Ablagen. Sie bekommen dabei neue IDs (tabs.onReplaced).
everywhere('Ablagen entladen', {
  make: async () => {
    const env = await setup(SPEC);
    await ok(env.w.request({ type: 'unloadAfter', minutes: 5 }));
    env.b.now += 10 * 60000;
    return env;
  },
  act: (env) => env.b.fire('alarms.onAlarm', { name: 'unload' }),
  outcomes: { unverändert: ALL },
  done: (env) => {
    check(env, ALL);
    const stashed = env.b.windows.filter((x) => env.b.stashOf(x)).flatMap((x) => x.tabs.slice(1));
    assert.ok(stashed.length && stashed.every((t) => t.discarded), 'Tabs der Ablagen sind nicht entladen');
  },
});

// Nach einem Start ohne Sitzungswiederherstellung liegt B nur in der Sicherung. Beim Wechsel
// zu B laden höchstens sechs Tabs zugleich, der Rest wird zurückgestellt und nachgelegt.
const BIG = {
  pinned: ['p1'],
  workspaces: {
    A: ['a1'],
    B: Array.from({ length: 8 }, (_, i) => (i >= 3 && i < 7 ? { url: `b${i + 1}`, group: 'Mathe', color: 'blue' } : `b${i + 1}`)),
  },
};
const BIG_ALL = { ...BIG.workspaces, pinned: BIG.pinned };
everywhere('Wechsel mit Nachlegen aus der Sicherung', {
  make: async () => {
    const env = await setup(BIG);
    env.b.restart({ restore: 'none' });
    await env.b.startWorker('startup').settle();
    return env;
  },
  act: (env) => env.w.send({ type: 'switch', windowId: env.b.mains()[0].id, wsId: env.ids.B }),
  outcomes: { vollständig: BIG_ALL },
  done: (env) => {
    assert.equal(shows(env, env.b.mains()[0].id), 'B');
    assert.equal(env.b.local.data.backup[env.ids.B].later, undefined, 'Tabs sind noch zurückgestellt');
    check(env, BIG_ALL);
  },
});

// Gescheiterte Tabs, auch ein angehefteter, noch einmal versuchen
const FAILED = { A: ['a1'], B: ['b3'], pinned: ['p1'] };
const RETRIED = { ...FAILED, B: [{ url: 'b1', group: 'Lesen', color: 'red' }, { url: 'b2', group: 'Lesen', color: 'red' }, 'b3'], pinned: ['p1', 'p2'] };
everywhere('Erneut versuchen', {
  make: async () => {
    const env = await setup({ pinned: RETRIED.pinned, workspaces: { A: RETRIED.A, B: RETRIED.B } });
    const { b } = env;
    b.restart({ restore: 'none' });
    const gone = ['p2', 'b1', 'b2'].map(url);
    const f = b.fail('tabs.create', { when: (o) => gone.includes(o.url), times: Infinity });
    await b.startWorker('startup').settle();
    await ok(env.w.request({ type: 'switch', windowId: b.mains()[0].id, wsId: env.ids.A }));
    await ok(env.w.request({ type: 'switch', windowId: b.mains()[0].id, wsId: env.ids.B }));
    f.left = 0;
    // Alle drei Einträge unter B
    const { backup } = b.local.data;
    const all = Object.values(backup).flatMap((x) => x.failed || []);
    assert.deepEqual(all.map((e) => e.url).sort(), [...gone].sort(), 'Testfehler: nicht alle gescheitert');
    for (const x of Object.values(backup)) delete x.failed;
    backup[env.ids.B].failed = all;
    return env;
  },
  act: (env) => env.w.send({ type: 'retry', windowId: env.b.mains()[0].id, wsId: env.ids.B }),
  outcomes: { unverändert: FAILED, 'alle angelegt': RETRIED },
  done: (env) => check(env, RETRIED),
});

// Pfad 2 (E1 + D): Aktiver Tab in der Mitte mit Gruppen davor und dahinter
const MID_SPEC = {
  pinned: ['p1'],
  workspaces: {
    A: ['a1', { url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }],
    B: ['b0', { url: 'b1', group: 'G1', color: 'red' }, 'b2', 'b2b', { url: 'b3', group: 'G2', color: 'green' }, 'b4'],
  },
};
const MID_ALL = { ...MID_SPEC.workspaces, pinned: MID_SPEC.pinned };
everywhere('Wechsel mit aktivem Tab in der Mitte (E1)', {
  make: async () => {
    const env = await setup(MID_SPEC);
    await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: env.ids.B }));
    await env.b.chrome.tabs.update(where(env, 'b2').tab.id, { active: true });
    await env.w.settle();
    await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: env.ids.A }));
    await env.w.settle();
    return env;
  },
  act: (env) => env.w.send({ type: 'show', windowId: env.win, wsId: env.ids.B }),
  outcomes: { 'unverändert oder gewechselt': MID_ALL },
  done: (env) => {
    assert.equal(shows(env, env.win), 'B');
    assert.equal(where(env, 'b2').tab.active, true);
    assert.deepEqual(
      env.b.windows.find((x) => x.id === env.win).tabs.map((t) => t.url),
      ['p1', 'b0', 'b1', 'b2', 'b2b', 'b3', 'b4'].map(url),
    );
    check(env, MID_ALL);
  },
});

// Bis 0.3.91 tauschte ein Wechsel mit vielen Tabs zwei Fenster statt Tabs (#306): W, die Ablage des
// Ziels, wurde Hauptfenster, M die Ablage der Quelle, E, deren leere Ablage, die des Ziels. Lädt
// das Update mittendrin, hat KWin M oder W versteckt, und der Vermerk (swap) steht noch da.
for (const [name, { pinsMoved = false, noted = false, sharedPins = false }] of Object.entries({
  'gerade begonnen': {},
  'angeheftete Tabs schon im anderen Fenster': { pinsMoved: true },
  'Ablagen schon vermerkt': { pinsMoved: true, noted: true },
  'geteilte Pins': { sharedPins: true },
})) {
  test(`Update mitten in einem Fenstertausch, ${name}: kein Tab fehlt, ein Fenster ist vorn (#306)`, async () => {
    const env = await setup(SPEC, { sharedPins });
    const { b, w, win: M, ids } = env;
    await w.settle();
    const of = (id) => b.windows.find((x) => b.stashOf(x) === id);
    const [W, E] = [of(ids.B), of(ids.A)];
    const mark = (x) => x.tabs.find((t) => t.url.startsWith(b.origin)).id;
    const [stTo, stFrom] = [mark(W), mark(E)];
    const main = b.findWin(M);
    const tabs = (x) => x.tabs.filter((t) => !t.pinned && !t.url.startsWith(b.origin)).map((t) => t.id);
    const pins = sharedPins ? [] : main.tabs.filter((t) => t.pinned).map((t) => t.id);
    const active = main.tabs.find((t) => t.active).id;
    w.kill();
    b.local.data.pendingSwitch = {
      windowId: M, from: ids.A, to: ids.B, oldTabs: tabs(main),
      swap: { into: W.id, spare: E.id, stTo, stFrom, state: 'maximized', pins, show: tabs(W)[0], fromActive: active },
    };
    await b.chrome.tabs.update(tabs(W)[0], { active: true });
    await b.chrome.tabs.move(stTo, { windowId: E.id, index: -1 });
    await b.chrome.tabs.update(stTo, { active: true });
    await b.chrome.tabs.move(stFrom, { windowId: M, index: main.tabs.filter((t) => t.pinned).length });
    await b.chrome.tabs.update(stFrom, { active: true });
    if (pinsMoved) await b.chrome.tabs.move(pins, { windowId: W.id, index: 0 });
    if (noted) {
      Object.assign(b.local.data, {
        lastWs: ids.B,
        stashWins: { [M]: { ws: ids.A, tabs: tabs(main) }, [E.id]: { ws: ids.B, tabs: [] } },
        backupWindows: [{ id: W.id, ws: ids.B, urls: W.tabs.filter((t) => !t.pinned).map((t) => t.url) }],
      });
    }
    await b.chrome.windows.update(M, { state: 'minimized' });

    b.reloadExtension();
    await b.worker.settle();
    check(env, ALL);
    assert.deepEqual(b.mains().map((x) => [x.id, x.state, x.focused]), [[noted ? W.id : M, 'maximized', true]]);
    assert.equal(shows(env, b.mains()[0].id), noted ? 'B' : 'A');
    for (const n of ['A', 'B', 'A']) {
      await ok(b.worker.request({ type: 'show', windowId: b.mains()[0].id, wsId: ids[n] }));
      await b.worker.settle();
      check(env, ALL);
    }
  });
}
