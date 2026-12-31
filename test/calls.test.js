'use strict';
// Zahl der Chrome-API-Aufrufe in häufigen Abläufen (#355). Die Obergrenzen sind der Stand,
// mit dem diese Tests entstanden: Mehr Aufrufe sind ein Rückschritt. Die Untertests „Ziel“
// prüfen, was die offenen Issues dazu versprechen, und sind bis dahin todo. Wer eins davon
// umsetzt, nimmt todo weg und senkt die Obergrenze darüber auf den neuen Stand.
// Wechsel und Menüs zählen schon switch.test.js (#299, #305).

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, check, ok, url, where } = require('./harness');

const MIN = 60000;
const many = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i}`);

// Zählt die Aufrufe ab jetzt: n('windows.getAll'), mit pred(...args) nur passende
function counter(b) {
  const from = b.calls.length;
  return (name, pred = () => true) => b.calls.slice(from).filter((c) => c.name === name && pred(...c.args)).length;
}
// Volle Sicherungen (snapshot); keepLater und feedInto schreiben backup auch, aber ohne backupWindows
const backups = (n) => n('storage.local.set', (items) => 'backup' in items && 'backupWindows' in items);

// Zählt die Aufrufe einer Funktion im Service Worker (etwa 'updateAllIcons') und wie viele
// davon höchstens gleichzeitig liefen (peak). when: Quelltext eines Filters auf die Argumente
function spy(w, path, when = '() => true') {
  return w.eval(`{
    const orig = ${path};
    const when = ${when};
    const s = { calls: 0, open: 0, peak: 0 };
    ${path} = async function (...a) {
      if (!when(...a)) return orig.apply(this, a);
      s.calls++;
      s.peak = Math.max(s.peak, ++s.open);
      try {
        return await orig.apply(this, a);
      } finally {
        s.open--;
      }
    };
    s;
  }`);
}

// Jede Zahl in counts höchstens so groß wie in limits
function within(counts, limits) {
  for (const [k, max] of Object.entries(limits)) assert.ok(counts[k] <= max, `${k}: ${counts[k]} statt höchstens ${max}`);
}

test('Tab aktivieren: ein Lese- und ein Schreibzugriff auf storage.session, nur lastTab, und nur bei Änderung (#349)', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2'], B: ['b1'] } });
  const { b, w, win } = env;
  await w.settle();
  const a2 = where(env, 'a2').tab.id;
  assert.equal(where(env, 'a2').tab.active, false, 'Testfehler: a2 ist schon aktiv');
  const count = (n) => ({
    windowsGetAll: n('windows.getAll'),
    sessionGet: n('storage.session.get'),
    sessionSet: n('storage.session.set'),
    local: n('storage.local.get') + n('storage.local.set'),
    tabsGet: n('tabs.get'),
  });
  const from = b.calls.length;
  const first = counter(b);
  await b.chrome.tabs.update(a2, { active: true });
  await w.settle();
  within(count(first), { windowsGetAll: 0, sessionGet: 1, sessionSet: 1, local: 0, tabsGet: 1 });
  assert.equal(b.session.data.lastTab[env.ids.A], a2);
  const written = b.calls.slice(from).filter((c) => c.name === 'storage.session.set').map((c) => Object.keys(c.args[0]).sort());
  // Noch einmal derselbe Tab, wie bei gehaltenem Strg+Tab über wenige Tabs
  const again = counter(b);
  b.fire('tabs.onActivated', { tabId: a2, windowId: win });
  await w.settle();
  within(count(again), { windowsGetAll: 0, sessionGet: 1, sessionSet: 0, local: 0, tabsGet: 0 });
  assert.deepEqual(written, [['lastTab']]);
});

// Die Abläufe dazu prüft windows.test.js: Ein geschlossener Tab im Hauptfenster löst keinen
// Abgleich aus, die geschlossene Ablage-Seite einer Ablage schon
const reads = (n, area, key) => n(`storage.${area}.get`, (k) => [].concat(k ?? []).includes(key));

test('Tabs schließen und anlegen: stashWins und startCopies nicht je Tab gelesen (#349)', async () => {
  const env = await setup({ workspaces: { A: many('a', 12), B: ['b1'] } });
  const { b, w, win } = env;
  await w.settle();
  const n = counter(b);
  const reconcile = spy(w, 'reconcile');
  for (let i = 0; i < 10; i++) {
    await b.chrome.tabs.remove(where(env, `a${i}`).tab.id);
    await b.chrome.tabs.create({ windowId: win, url: url(`n${i}`), active: false });
  }
  await w.advance(MIN);
  within({ stashWins: reads(n, 'local', 'stashWins'), startCopies: reads(n, 'session', 'startCopies'), reconcile: reconcile.calls }, { stashWins: 0, startCopies: 0, reconcile: 0 });
  // Nach einem Neustart des Service Workers liest ein Schub von Ereignissen einmal je Speicher
  const w2 = b.startWorker(null);
  await w2.settle();
  const m = counter(b);
  await b.chrome.tabs.remove([10, 11].map((i) => where(env, `a${i}`).tab.id));
  await Promise.all([0, 1].map((i) => b.chrome.tabs.create({ windowId: win, url: url(`m${i}`), active: false })));
  await w2.advance(MIN);
  within({ stashWins: reads(m, 'local', 'stashWins'), startCopies: reads(m, 'session', 'startCopies') }, { stashWins: 1, startCopies: 1 });
});

test('Service Worker startet ohne Fälliges: die Sicherung nicht gelesen (#349)', async () => {
  const env = await setup({ workspaces: { A: many('a', 3), B: many('b', 3) } });
  const { b } = env;
  // Nach den ersten 20 s (entriesUntil) ist nur noch ein unterbrochener Vermerk fällig
  await env.w.advance(MIN);
  const n = counter(b);
  const w = b.startWorker(null);
  await w.settle();
  within({ backup: reads(n, 'local', 'backup'), windowsGetAll: n('windows.getAll') }, { backup: 0, windowsGetAll: 0 });
});

test('Wechsel legt eine Ablage an: kein Abgleich für das eigene Fenster (#349)', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2'] } });
  const { b, w, win } = env;
  const { id } = await ok(w.request({ type: 'create', name: 'B' }));
  await w.settle();
  const reconcile = spy(w, 'reconcile');
  const windows = b.windows.length;
  await ok(w.request({ type: 'switch', windowId: win, wsId: id }));
  await w.advance(MIN);
  assert.equal(b.windows.length, windows + 1, 'Testfehler: keine neue Ablage');
  within({ reconcile: reconcile.calls }, { reconcile: 0 });
  // Ein Fenster, das jemand anderes öffnet, bekommt den Abgleich weiter
  await b.chrome.windows.create({ url: url('x') });
  await w.advance(MIN);
  assert.equal(reconcile.calls, 1);
});

test('Entladen von 10 Tabs: ein Vermerk für alle, je Tab höchstens ein Speichern (#349)', async () => {
  const env = await setup({ workspaces: { A: many('a', 10), B: ['b1'] } });
  const { b, w, win, ids } = env;
  await ok(w.request({ type: 'unloadAfter', minutes: 5 }));
  // Mit „Ablagen stummschalten“ ändert replaceTabId je Tab stashMuted und stashWins
  await ok(w.request({ type: 'muteStash', on: true }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await w.settle();
  const n = counter(b);
  await w.advance(6 * MIN);
  assert.ok(many('a', 10).every((x) => where(env, x).tab.discarded), 'nicht alle entladen');
  const counts = {
    discardingSet: n('storage.local.set', (o) => 'discarding' in o),
    discardingRemove: n('storage.local.remove', (k) => [].concat(k).includes('discarding')),
    localSet: n('storage.local.set'),
  };
  // Je entladenem Tab mit neuer ID ein Speichern in replaceTabId, dazu Vermerk und Sicherung
  within(counts, { discardingSet: 1, discardingRemove: 1, localSet: 10 + 1 + 1 });
});

test('20 Adressänderungen einer Seite im Abstand von 120 ms: Abbild und Sicherungen (#347)', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2'], B: ['b1'] } });
  const { b, w, ids } = env;
  await w.settle();
  const id = where(env, 'a1').tab.id;
  const n = counter(b);
  // Wie eine Karte, die beim Verschieben laufend ihre Adresse ändert (history.replaceState):
  // schneller, als #347 das Abbild entprellen will (150–250 ms), und länger, als die Sicherung
  // heute höchstens wartet (2 s)
  for (let i = 0; i < 20; i++) {
    await b.chrome.tabs.update(id, { url: url(`a1-${i}`) });
    await w.advance(120);
  }
  const during = { windowsGetAll: n('windows.getAll'), tabGroupsQuery: n('tabGroups.query') };
  within(during, { windowsGetAll: 0, tabGroupsQuery: 0 });
  // Danach ist die letzte Adresse gesichert
  await w.advance(MIN);
  assert.ok(b.local.data.backup[ids.A].shown.some((e) => e.url === url('a1-19')), 'letzte Adresse nicht gesichert');
  const total = backups(n);
  assert.equal(total, 1, 'eine Sicherung erst nach den Adressänderungen');
});

test('Neuer Tab, während eine Seite laufend ihre Adresse ändert: nach höchstens 2 s gesichert (#347)', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2'], B: ['b1'] } });
  const { b, w, win, ids } = env;
  await w.settle();
  const id = where(env, 'a1').tab.id;
  const saved = () => b.local.data.backup[ids.A].shown.map((e) => e.url);
  for (let i = 0; i < 5; i++) {
    await b.chrome.tabs.update(id, { url: url(`a1-${i}`) });
    await w.advance(120);
  }
  await b.chrome.tabs.create({ windowId: win, url: url('a3'), active: false });
  // Die Adressänderungen gehen weiter, die Frist des neuen Tabs bleibt
  for (let i = 5; i < 25; i++) {
    await b.chrome.tabs.update(id, { url: url(`a1-${i}`) });
    await w.advance(120);
  }
  assert.ok(saved().includes(url('a3')), 'neuer Tab nach 2,4 s nicht gesichert');
});

test('Adressänderungen in einer Ablage: die Fenster höchstens alle 2 s abgefragt (#347)', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1', 'b2'] } });
  const { b, w, ids } = env;
  await w.settle();
  const at = where(env, 'b1');
  assert.equal(at.stash, true, 'Testfehler: b1 liegt nicht in einer Ablage');
  const n = counter(b);
  for (let i = 0; i < 20; i++) {
    await b.chrome.tabs.update(at.tab.id, { url: url(`b1-${i}`) });
    await w.advance(120);
  }
  within({ windowsGetAll: n('windows.getAll') }, { windowsGetAll: 2 });
  await w.advance(MIN);
  assert.ok(b.local.data.backup[ids.B].stash.some((e) => e.url === url('b1-19')), 'letzte Adresse nicht gesichert');
  assert.equal(backups(n), 1);
});

test('40 Tabs aus der Sicherung nachlegen: Sicherungen und Symbole (#346)', async (t) => {
  const tabs = many('m', 40);
  const env = await setup({ workspaces: { A: ['a1'], B: tabs } });
  const { b } = env;
  b.restart({ restore: 'none' });
  const w = b.startWorker('startup');
  await w.settle();
  const icons = spy(w, 'updateAllIcons');
  const n = counter(b);
  // B gibt es nur noch in der Sicherung: höchstens 6 Tabs laden gleichzeitig (#158), der Rest
  // wird nachgelegt, sobald einer fertig ist
  await ok(w.request({ type: 'switch', windowId: b.mains()[0].id, wsId: env.ids.B }));
  await w.settle();
  check(env, { A: ['a1'], B: tabs });
  const storage = ['local', 'session'].flatMap((a) => ['get', 'set', 'remove'].map((m) => n(`storage.${a}.${m}`))).reduce((x, y) => x + y);
  const counts = {
    backups: backups(n),
    updateAllIcons: icons.calls,
    windowsGetAll: n('windows.getAll'),
    storage,
    sessionSet: n('storage.session.set'),
    tabsGet: n('tabs.get'),
    action: n('action.setIcon') + n('action.setTitle') + n('action.setBadgeText'),
    discarding: n('storage.local.set', (o) => 'discarding' in o),
  };
  // Vor #389: 59 × windows.getAll, 651 Speicherzugriffe, davon 128 × storage.session.set,
  // 203 × tabs.get, 348 Symbol-Aufrufe und 39 Vermerke 'discarding', einer je entladenem Tab
  within(counts, { backups: 8, updateAllIcons: 6, windowsGetAll: 27, storage: 411, sessionSet: 60, tabsGet: 78, action: 243, discarding: 7 });

  // 7 Wellen zu höchstens 6 Tabs, die erste beim Wechsel: je Welle einmal die Symbole und eine
  // Sicherung, dazu je Welle höchstens eine nach dem Entladen der fertig geladenen (unloadRestored)
  await t.test('Ziel: Sicherung und Symbole einmal je Welle statt je Tab', () => {
    within(counts, { backups: 14, updateAllIcons: 8 });
  });
});

test('Wechsel und Verschieben: höchstens drei volle Abfragen der Fenster (#345)', async () => {
  const N = 20;
  const spec = { A: many('a', N), B: many('b', N), C: ['c1'] };
  const env = await setup({ workspaces: spec });
  const { b, w, win, ids } = env;
  await w.settle();
  // Wie Chromium: Tab-Ereignisse mitten im Verschieben, die sonst das Abbild auffrischen
  b.during(
    'tabs.move',
    (tabIds) => {
      for (const id of [].concat(tabIds)) b.fire('tabs.onMoved', id, { windowId: win, fromIndex: 0, toIndex: 0 });
    },
    { times: Infinity },
  );
  // Was finishSwitch() vor der Sicherung in stashWins und backupWindows schreibt, stimmt mit
  // dem überein, was snapshot() danach aus allen Fenstern liest
  const early = (from) => b.calls.slice(from).filter((c) => c.name === 'storage.local.set' && 'lastWs' in c.args[0]).at(-1).args[0];
  for (const name of ['B', 'A']) {
    const from = b.calls.length;
    const n = counter(b);
    await ok(w.request({ type: 'switch', windowId: win, wsId: ids[name] }));
    await w.settle();
    check(env, spec);
    within({ windowsGetAll: n('windows.getAll') }, { windowsGetAll: 0 });
    const { stashWins, backupWindows } = early(from);
    const saved = b.local.data;
    for (const id of Object.keys(stashWins)) assert.deepEqual(stashWins[id], saved.stashWins[id], `stashWins[${id}]`);
    assert.equal(Object.keys(stashWins).length, Object.keys(saved.stashWins).length);
    assert.deepEqual(backupWindows, saved.backupWindows);
  }
  const n = counter(b);
  await ok(w.request({ type: 'moveTab', tabId: where(env, 'a3').tab.id, wsId: ids.C }));
  await w.settle();
  check(env, { ...spec, A: spec.A.filter((x) => x !== 'a3'), C: ['c1', 'a3'] });
  within({ windowsGetAll: n('windows.getAll') }, { windowsGetAll: 3 });
});

test('Link in Workspace öffnen: Fensterabfragen und kein Symbol für einen Tab in der Ablage (#391)', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const { b, w, ids } = env;
  await w.settle();
  const count = (n) => ({
    windowsGetAll: n('windows.getAll'),
    storage: ['local', 'session'].map((a) => n(`storage.${a}.get`)).reduce((x, y) => x + y),
    action: n('action.setIcon') + n('action.setTitle') + n('action.setBadgeText'),
  });
  const open = async (name, wsId) => {
    const n = counter(b);
    b.fire('contextMenus.onClicked', { menuItemId: `link:${wsId}`, linkUrl: url(name), pageUrl: url('a1') }, where(env, 'a1').tab);
    await w.settle();
    return count(n);
  };
  // In die vorhandene Ablage von B: Vor #391 hier 3 × windows.getAll, 16 Lesezugriffe und drei
  // Symbol-Aufrufe für einen Tab, dessen Symbol niemand sieht
  const toStash = await open('l1', ids.B);
  assert.equal(where(env, 'l1').stash, true);
  within(toStash, { windowsGetAll: 2, storage: 15, action: 0 });
  // In das Fenster, das A zeigt: das Symbol kommt weiter, schon bevor die Seite geladen ist
  // (sonst setzt es auch der onUpdated-Handler beim Laden)
  b.holdLoads = true;
  const toMain = await open('l2', ids.A);
  assert.equal(where(env, 'l2').stash, false);
  assert.ok(toMain.action >= 1, 'Symbol für den Tab im Hauptfenster fehlt');
  b.releaseLoads();
  await w.settle();
  check(env, { A: ['a1', 'l2'], B: ['b1', 'l1'] });
});

test('Wechsel mit „Ablagen stummschalten“: Stummschalten und stashMuted (#344)', async () => {
  const N = 20;
  const env = await setup({ workspaces: { A: many('a', N), B: many('b', N) } });
  const { b, w, win, ids } = env;
  await ok(w.request({ type: 'muteStash', on: true }));
  await w.settle();
  const mute = spy(w, 'chrome.tabs.update', '(id, p) => "muted" in p');
  const n = counter(b);
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await w.settle();
  // A ist in der Ablage stumm, B wieder laut
  assert.ok(many('a', N).every((x) => where(env, x).tab.mutedInfo?.muted));
  assert.ok(many('b', N).every((x) => !where(env, x).tab.mutedInfo?.muted));
  const counts = { muteCalls: mute.calls, windowsGetAll: n('windows.getAll'), stashMuted: n('storage.local.set', (o) => 'stashMuted' in o) };
  within(counts, { muteCalls: 2 * N, windowsGetAll: 0, stashMuted: 1 });
  // Gleich viele Tabs wie vorher, aber andere: stashMuted nennt jetzt die von A
  assert.deepEqual(new Set(b.local.data.stashMuted), new Set(many('a', N).map((x) => where(env, x).tab.id)));
  const peak = mute.peak;
  // Umbenennen ändert an der Stummschaltung nichts
  const rename = counter(b);
  await ok(w.request({ type: 'update', wsId: ids.A, patch: { name: 'X' } }));
  const renamed = { muteCalls: rename('tabs.update'), stashMuted: rename('storage.local.set', (o) => 'stashMuted' in o) };
  within(renamed, { muteCalls: 0, stashMuted: 0 });
  // Alle Tabs einer Ablage gleichzeitig umgeschaltet statt einzeln nacheinander
  assert.ok(peak >= N, `höchstens ${peak} gleichzeitig umgeschaltet statt ${N}`);
});

test('Wechsel: Speicherzugriffe, die Sicherung liest jeden Speicher einmal (#390)', async () => {
  const N = 20;
  const env = await setup({ workspaces: { A: many('a', N), B: many('b', N) } });
  const { b, w, win, ids } = env;
  await w.settle();
  // Der Wechsel sichert gezielt nur die beiden Workspaces (scopedSnapshot, #306)
  const snap = spy(w, 'scopedSnapshot');
  for (const name of ['B', 'A']) {
    const n = counter(b);
    await ok(w.request({ type: 'switch', windowId: win, wsId: ids[name] }));
    await w.settle();
    assert.equal(snap.calls, name === 'B' ? 1 : 2, 'Testfehler: nicht genau eine Sicherung je Wechsel');
    const counts = { localGet: n('storage.local.get'), sessionGet: n('storage.session.get'), sessionSet: n('storage.session.set') };
    // Vor #390: 9 × storage.local.get, 9 × storage.session.get und 5 × storage.session.set
    within(counts, { localGet: 7, sessionGet: 8, sessionSet: 3 });
  }
});

test('Wechsel mit „Ablagen stummschalten“: entladene Tabs nicht umgeschaltet (#390)', async () => {
  const N = 20;
  const env = await setup({ workspaces: { A: many('a', N), B: many('b', N) } });
  const { b, w, win, ids } = env;
  await ok(w.request({ type: 'muteStash', on: true }));
  await ok(w.request({ type: 'unloadAfter', minutes: 5 }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await w.advance(6 * MIN);
  assert.ok(many('a', N).every((x) => where(env, x).tab.discarded), 'Testfehler: nicht alle entladen');
  const n = counter(b);
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  await w.settle();
  // Die Tabs von B stumm, von A nur der gezeigte, der dafür lädt. Vor #390: 2 × N
  within({ muteCalls: n('tabs.update', (id, p) => !!p && 'muted' in p), windowsGetAll: n('windows.getAll') }, { muteCalls: N + 1, windowsGetAll: 4 });
  assert.ok(many('b', N).every((x) => where(env, x).tab.mutedInfo?.muted));
});

test('Entlade-Wecker ohne Fälliges: kein Lauf, bis die erste Ablage fällig ist (#348)', async () => {
  const env = await setup({ workspaces: { A: many('a', 5), B: ['b1'] } });
  const { b, w, win, ids } = env;
  await ok(w.request({ type: 'unloadAfter', minutes: 120 }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await w.settle();
  // Die Ablage von A ist erst in 2 Stunden fällig
  const n = counter(b);
  await w.advance(10 * MIN);
  const counts = {
    windowsGetAll: n('windows.getAll'),
    sessionGet: n('storage.session.get'),
    sessionSet: n('storage.session.set'),
    localGet: n('storage.local.get'),
    localSet: n('storage.local.set'),
    discard: n('tabs.discard'),
  };
  within(counts, { windowsGetAll: 0, sessionGet: 0, sessionSet: 0, localGet: 0, localSet: 0, discard: 0 });
});

test('Fenstertausch (KWin Wayland, geteilte Pins): 0 windows.getAll, höchstens 2 tabs.move, 0 tabGroups.move (#306)', async () => {
  const N = 20;
  const spec = {
    pinned: ['p1', 'p2'],
    workspaces: {
      A: [...many('a', N - 2), { url: 'ag1', group: 'G1', color: 'blue' }, { url: 'ag2', group: 'G1', color: 'blue' }],
      B: [...many('b', N - 2), { url: 'bg1', group: 'G2', color: 'red' }, { url: 'bg2', group: 'G2', color: 'red' }],
    },
  };
  const env = await setup(spec, { sharedPins: true });
  const { b, w, ids } = env;
  b.enableKwin();
  await w.settle();
  const main1 = b.mains()[0].id;
  const n = counter(b);
  await ok(w.request({ type: 'switch', windowId: main1, wsId: ids.B }));
  await w.settle();
  const main2 = b.mains()[0].id;
  assert.notEqual(main2, main1, 'Fenstertausch hat stattgefunden');
  check(env, { ...spec.workspaces, pinned: spec.pinned });
  within(
    {
      windowsGetAll: n('windows.getAll'),
      tabsMove: n('tabs.move'),
      tabGroupsMove: n('tabGroups.move'),
      backups: backups(n),
    },
    { windowsGetAll: 0, tabsMove: 2, tabGroupsMove: 0, backups: 1 },
  );
});

test('Abgleich: jede Fensterabfrage nur einmal, auch ohne angeheftete Ablage-Seite', async () => {
  const count = async (act) => {
    const env = await setup({ workspaces: { A: ['a1', 'a2', 'a3'], B: ['b1', 'b2', 'b3'], C: ['c1'] } });
    await env.w.settle();
    const n = counter(env.b);
    await act(env);
    await env.w.settle();
    return { windowsGetAll: n('windows.getAll'), sessionGet: n('storage.session.get') };
  };
  // Davor 10, 4 und 5 × windows.getAll sowie 25, 15 und 11 × storage.session.get
  within(await count(({ b }) => b.reloadExtension()), { windowsGetAll: 6, sessionGet: 21 });
  within(await count(({ b }) => (b.restart(), b.startWorker('startup'))), { windowsGetAll: 2, sessionGet: 13 });
  within(await count(({ w, ids }) => ok(w.request({ type: 'delete', wsId: ids.B }))), { windowsGetAll: 3, sessionGet: 9 });
});
