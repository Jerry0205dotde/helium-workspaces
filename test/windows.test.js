'use strict';
// Mehrere Hauptfenster: eigene Workspaces je Fenster, derselbe Workspace in zwei
// Fenstern, Schließen einzelner Fenster und des letzten Fensters per X

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, check, ok, url, where, shows, tabIds, openTabs, NEWTAB } = require('./harness');

const SPEC = {
  pinned: ['p1'],
  workspaces: {
    A: ['a1', { url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }],
    B: [{ url: 'b1', group: 'Lesen', color: 'red' }, 'b2'],
    C: ['c1', 'c2'],
  },
};
const ALL = { ...SPEC.workspaces, pinned: SPEC.pinned };

// Neues Fenster wie mit Strg+N; gibt seine ID zurück, sobald es zugeordnet ist
async function newWindow(env) {
  const win = await env.b.chrome.windows.create({ focused: true });
  await env.w.settle();
  return win.id;
}

test('Strg+N zeigt den zuletzt benutzten Workspace, jedes Fenster wechselt für sich', async () => {
  const env = await setup(SPEC);
  const { w, win, ids } = env;
  const before = tabIds(env);
  const win2 = await newWindow(env);
  assert.equal(shows(env, win2), 'A');

  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.C }));
  assert.equal(shows(env, win), 'C');
  assert.equal(shows(env, win2), 'B');
  assert.equal(where(env, 'b1').win.id, win2);
  assert.equal(where(env, 'c1').win.id, win);
  check(env, ALL);

  // Beide zurück zu A: die Tabs kommen dorthin, wo zuerst gewechselt wird
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.A }));
  assert.equal(where(env, 'a1').win.id, win2);
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  assert.equal(where(env, 'a1').win.id, win2, 'Tabs von A wurden aus dem anderen Fenster weggenommen');
  check(env, ALL);
  for (const [u, id] of Object.entries(before)) assert.equal(tabIds(env)[u], id, `${u} wurde neu angelegt`);
});

test('Strg+N und Wechsel: die leere neue Tab-Seite wird geschlossen, nicht im alten Workspace abgelegt (#219)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = await newWindow(env);
  assert.equal(shows(env, win2), 'A');
  const blank = b.windows.find((x) => x.id === win2).tabs.find((t) => t.url === NEWTAB).id;

  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  assert.equal(shows(env, win2), 'B');
  assert.deepEqual(b.tabsByUrl(NEWTAB), [], 'neue Tab-Seite ist geblieben');
  assert.ok(!b.calls.some((c) => c.name === 'tabs.move' && [c.args[0]].flat().includes(blank)), 'neue Tab-Seite wurde verschoben');
  check(env, ALL, { allowNewTab: false });

  // Fenster 1 wechselt weiter: A kommt ohne zusätzlichen Tab in die Ablage
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.C }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  assert.deepEqual(b.tabsByUrl(NEWTAB), []);
  check(env, ALL, { allowNewTab: false });
});

test('Wechsel weg von einem leeren Workspace: seine neue Tab-Seite wird geschlossen (#219)', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  env.ids.E = (await ok(w.request({ type: 'create', name: 'E' }))).id;
  await ok(w.request({ type: 'switch', windowId: win, wsId: env.ids.E }));
  assert.equal(b.tabsByUrl(NEWTAB).length, 1);
  await ok(w.request({ type: 'switch', windowId: win, wsId: env.ids.A }));
  assert.deepEqual(b.tabsByUrl(NEWTAB), []);
  assert.equal(b.windows.some((x) => b.stashOf(x) === env.ids.E), false, 'Ablage für den leeren Workspace entstanden');
  // Die Sicherung vergisst die geschlossene Seite, das Popup zeigt 0 Tabs (#288)
  assert.deepEqual(b.local.data.backup[env.ids.E], { stash: [], shown: [] });
  const st = await ok(w.request({ type: 'state', windowId: win }));
  assert.equal(st.workspaces.find((x) => x.id === env.ids.E).count, 0);
  check(env, { ...ALL, E: [] });
  // Zurück zu E: wieder genau eine neue Tab-Seite
  await ok(w.request({ type: 'switch', windowId: win, wsId: env.ids.E }));
  assert.equal(b.tabsByUrl(NEWTAB).length, 1);
  check(env, { ...ALL, E: [] });
});

test('Alle Tabs bis auf eine neue Tab-Seite geschlossen und sofort weg: sie kommen nicht wieder (#288)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  // E hatte noch nie eine Ablage
  ids.E = (await ok(w.request({ type: 'create', name: 'E' }))).id;
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.E }));
  await openTabs(b, win, ['e1', 'e2']);
  await w.settle();
  await b.chrome.tabs.remove(['e1', 'e2'].map((u) => where(env, u).tab.id));
  // Vor der verzögerten Sicherung weg
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  assert.deepEqual(b.local.data.backup[ids.E], { stash: [], shown: [] });
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.E }));
  assert.equal(b.tabsByUrl(NEWTAB).length, 1);
  check(env, { ...ALL, E: [] });
});

test('Service Worker endet gleich nach dem Schließen der neuen Tab-Seite: die Sicherung des leeren Workspace bleibt leer (#288)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  ids.E = (await ok(w.request({ type: 'create', name: 'E' }))).id;
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.E }));
  const blank = b.tabsByUrl(NEWTAB)[0].id;
  let removed = false;
  b.during('tabs.remove', () => (removed = true), { when: (id) => [id].flat().includes(blank) });
  const f = b.fail('storage.local.get', { when: () => removed, stop: true });
  w.send({ type: 'switch', windowId: win, wsId: ids.A });
  await w.settle();
  assert.equal(f.hits, 1);
  await b.startWorker(null).settle();
  assert.equal(shows(env, win), 'A');
  assert.deepEqual(b.tabsByUrl(NEWTAB), []);
  assert.deepEqual(b.local.data.backup[ids.E], { stash: [], shown: [] });
  check(env, { ...ALL, E: [] }, { allowNewTab: false });
});

test('Popup: beim eigenen Workspace steht die Tab-Zahl, auch wenn ein zweites Fenster ihn zeigt (#220)', async () => {
  const env = await setup(SPEC);
  const { w, win, ids } = env;
  const win2 = await newWindow(env);
  assert.equal(shows(env, win2), 'A');
  const of = (st, id) => st.workspaces.find((x) => x.id === id);
  for (const id of [win, win2]) {
    const st = await ok(w.request({ type: 'state', windowId: id }));
    assert.equal(st.current, ids.A);
    assert.equal(of(st, ids.A).elsewhere, false, `Fenster ${id} zeigt A selbst`);
  }

  // Zeigt Fenster 2 dann B, ist A dort „anderes Fenster“ und B der eigene
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  const st = await ok(w.request({ type: 'state', windowId: win2 }));
  assert.equal(of(st, ids.A).elsewhere, true);
  assert.equal(of(st, ids.B).elsewhere, false);
  assert.equal(of((await ok(w.request({ type: 'state', windowId: win }))), ids.B).elsewhere, true);
});

test('Wechsel zu einem Workspace, der schon in einem anderen Fenster offen ist, verdoppelt nichts', async () => {
  const env = await setup(SPEC);
  const { w, win, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  // Fenster 1 wechselt zu B, dessen Tabs lebend in Fenster 2 liegen: keine Kopie aus der Sicherung
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  assert.equal(shows(env, win), 'B');
  assert.equal(where(env, 'b1').win.id, win2);
  const own = env.b.windows.find((x) => x.id === win).tabs.filter((t) => !t.pinned);
  assert.deepEqual(own.map((t) => t.url), [NEWTAB]);
  check(env, ALL);

  // Ein Tab, der in einem der beiden Fenster dazukommt, gehört zu B
  await openTabs(env.b, win, ['b3']);
  await w.settle();
  check(env, { ...ALL, B: [...SPEC.workspaces.B, 'b3'] });
});

test('Popup: Workspace, den ein anderes Fenster zeigt, holt dieses Fenster nach vorn (#190)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await b.chrome.windows.update(win2, { state: 'minimized' });
  await b.chrome.windows.update(win, { focused: true });
  await w.settle();
  const before = tabIds(env);

  // Fenster 1 zeigt A, Fenster 2 zeigt B: Klick auf B im Popup von Fenster 1
  await ok(w.request({ type: 'show', windowId: win, wsId: ids.B }));
  const w2 = b.windows.find((x) => x.id === win2);
  assert.equal(w2.focused, true);
  assert.notEqual(w2.state, 'minimized');
  assert.equal(shows(env, win), 'A');
  assert.equal(shows(env, win2), 'B');
  assert.deepEqual(tabIds(env), before, 'Tabs wurden verschoben oder neu angelegt');
  assert.equal(b.windows.find((x) => x.id === win).tabs.some((t) => t.url === NEWTAB), false);
  check(env, ALL);

  // Zeigt kein anderes Fenster den Workspace, wechselt das Fenster wie bisher
  await ok(w.request({ type: 'show', windowId: win, wsId: ids.C }));
  assert.equal(shows(env, win), 'C');
  assert.equal(where(env, 'c1').win.id, win);
  check(env, ALL);
});

// Fenster 1 und 2 zeigen A, Fenster 1 wechselt nach B: Die Tabs von A aus Fenster 1 liegen
// in der Ablage, während Fenster 2 A weiter zeigt
async function strandedInStash(env) {
  const { b, w, win, ids } = env;
  const win2 = await newWindow(env);
  assert.equal(shows(env, win2), 'A');
  await openTabs(b, win2, ['a4']);
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  for (const n of ['a1', 'a2', 'a3']) assert.equal(where(env, n).stash, true, `${n} liegt nicht in der Ablage`);
  assert.equal(where(env, 'a4').win.id, win2);
  return win2;
}

test('Popup: Workspace in einem anderen Fenster holt seine Tabs aus der Ablage dorthin (#382)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = await strandedInStash(env);
  await b.chrome.windows.update(win, { focused: true });
  await w.settle();
  const before = tabIds(env);

  await ok(w.request({ type: 'show', windowId: win, wsId: ids.A }));
  assert.equal(b.windows.find((x) => x.id === win2).focused, true);
  assert.equal(shows(env, win), 'B');
  assert.equal(shows(env, win2), 'A');
  for (const n of ['a1', 'a2', 'a3', 'a4']) assert.equal(where(env, n).win.id, win2, `${n} ist nicht in Fenster 2`);
  assert.deepEqual(tabIds(env), before, 'Tabs wurden neu angelegt');
  check(env, { ...ALL, A: [...SPEC.workspaces.A, 'a4'] });
});

test('Popup: Klick auf den eigenen Workspace holt seine Tabs aus der Ablage (#382)', async () => {
  const env = await setup(SPEC);
  const { w, ids } = env;
  const win2 = await strandedInStash(env);
  const before = tabIds(env);
  const activeIn = () => env.b.windows.find((x) => x.id === win2).tabs.find((t) => t.active).id;
  const active = activeIn();

  // In Fenster 2 zählt A die Tabs der Ablage mit, die dort nicht zu sehen sind
  const st = await ok(w.request({ type: 'state', windowId: win2 }));
  assert.equal(st.current, ids.A);
  assert.equal(st.workspaces.find((x) => x.id === ids.A).stashed, 3);

  await ok(w.request({ type: 'show', windowId: win2, wsId: ids.A }));
  assert.equal(shows(env, win2), 'A');
  for (const n of ['a1', 'a2', 'a3', 'a4']) assert.equal(where(env, n).win.id, win2, `${n} ist nicht in Fenster 2`);
  assert.equal(activeIn(), active, 'der aktive Tab hat gewechselt');
  assert.deepEqual(tabIds(env), before, 'Tabs wurden neu angelegt');
  assert.equal((await ok(w.request({ type: 'state', windowId: win2 }))).workspaces.find((x) => x.id === ids.A).stashed, 0);
  check(env, { ...ALL, A: [...SPEC.workspaces.A, 'a4'] });
});

test('Workspace ohne Ablage-Fenster, der schon anderswo offen ist, kommt nicht aus der Sicherung', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  const win2 = await newWindow(env);
  // E hat noch nie eine Ablage gehabt: neu angelegt und nur in Fenster 1 angezeigt
  env.ids.E = (await ok(w.request({ type: 'create', name: 'E' }))).id;
  await ok(w.request({ type: 'switch', windowId: win, wsId: env.ids.E }));
  await openTabs(b, win, ['e1', 'e2']);
  await w.settle();
  assert.equal(b.windows.some((x) => b.stashOf(x) === env.ids.E), false);
  assert.ok(b.local.data.backup[env.ids.E].shown.some((e) => e.url.includes('e1')));
  await ok(w.request({ type: 'switch', windowId: win2, wsId: env.ids.E }));
  assert.equal(where(env, 'e1').win.id, win);
  check(env, { ...ALL, E: ['e1', 'e2'] });
});

// Rechtsklick auf einen Link in einem Tab, dann „Link in Workspace öffnen“
async function openLink(env, name, wsId, from = 'a1') {
  env.b.fire('contextMenus.onClicked', { menuItemId: `link:${wsId}`, linkUrl: url(name), pageUrl: url(from) }, where(env, from).tab);
  await env.w.settle();
}

test('Link in Workspace öffnen: im Fenster, das den Workspace zeigt, sonst in seiner Ablage (#157)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await b.chrome.windows.update(win, { focused: true });
  await w.settle();
  const before = tabIds(env);

  // B ist in Fenster 2 offen: Der Link kommt dort im Hintergrund dazu
  await openLink(env, 'l1', ids.B);
  assert.equal(where(env, 'l1').win.id, win2);
  assert.equal(where(env, 'l1').tab.active, false);

  // C liegt in seiner Ablage: Der Link kommt dorthin, die Ablage-Seite bleibt vorne und
  // Fenster 1 im Vordergrund
  await openLink(env, 'l2', ids.C);
  const at = where(env, 'l2');
  assert.equal(at.ws, ids.C);
  assert.equal(at.stash, true);
  assert.ok(at.win.tabs.find((t) => t.active).url.startsWith(b.origin), 'Ablage-Seite ist nicht mehr aktiv');
  assert.equal(b.windows.find((x) => x.id === win).focused, true);

  // Der eigene Workspace: im Fenster, in dem geklickt wurde
  await openLink(env, 'l3', ids.A);
  assert.equal(where(env, 'l3').win.id, win);
  assert.equal(where(env, 'a1').tab.active, true);

  assert.equal(shows(env, win), 'A');
  assert.equal(shows(env, win2), 'B');
  const expected = { ...ALL, A: [...SPEC.workspaces.A, 'l3'], B: [...SPEC.workspaces.B, 'l1'], C: [...SPEC.workspaces.C, 'l2'] };
  check(env, expected);
  for (const [u, id] of Object.entries(before)) assert.equal(tabIds(env)[u], id, `${u} wurde neu angelegt`);

  // Zeigen zwei Fenster B, kommt der Link in das, in dem geklickt wurde
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await openTabs(b, win, ['b3']);
  await w.settle();
  await openLink(env, 'l4', ids.B, 'b3');
  assert.equal(where(env, 'l4').win.id, win);

  // Beim Wechsel zu C kommt der Link aus der Ablage mit
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.C }));
  assert.equal(where(env, 'l2').win.id, win);
  check(env, { ...expected, B: [...expected.B, 'b3', 'l4'] });
});

test('Link in Workspace öffnen übernimmt nichts aus privaten Fenstern und keine Seiten der Erweiterung (#157)', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const before = tabIds(env);
  const tab = where(env, 'a1').tab;
  b.fire('contextMenus.onClicked', { menuItemId: `link:${ids.C}`, linkUrl: url('privat') }, { ...tab, incognito: true });
  b.fire('contextMenus.onClicked', { menuItemId: `link:${ids.C}`, linkUrl: `${b.origin}stash.html#${ids.B}` }, tab);
  await w.settle();
  assert.deepEqual(tabIds(env), before);
  check(env, ALL);
});

// Auf javascript:-Links lehnt tabs.create ab; vorher legte openLinkInWs für einen Workspace
// ohne Fenster schon eine leere Ablage an (#384)
test('Link in Workspace öffnen gibt es nur auf Links, die ein Tab laden kann (#384)', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const d = (ids.D = (await ok(w.request({ type: 'create', name: 'D' }))).id);
  await w.settle();
  const before = tabIds(env);
  const windows = b.windows.length;
  for (const m of b.menus.filter((x) => x.id === 'link' || x.parentId === 'link')) {
    assert.deepEqual(m.targetUrlPatterns, ['http://*/*', 'https://*/*'], m.id);
  }
  const tab = where(env, 'a1').tab;
  for (const linkUrl of ['javascript:void(0)', 'JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/hosts', 'ftp://example.com/x', 'kein Link']) {
    b.fire('contextMenus.onClicked', { menuItemId: `link:${d}`, linkUrl }, tab);
  }
  await w.settle();
  assert.equal(b.windows.length, windows, 'eine Ablage wurde angelegt');
  assert.equal(b.windows.some((x) => b.stashOf(x) === d), false);
  assert.deepEqual(tabIds(env), before);
  check(env, { ...ALL, D: [] });
});

test('Schließen eines von zwei Fenstern verwirft nur dessen Tabs', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await b.chrome.windows.remove(win2);
  await w.settle();
  check(env, { ...ALL, B: [] });
  assert.equal(shows(env, win), 'A');

  // Zeigen zwei Fenster denselben Workspace, bleibt beim Schließen des einen alles erhalten
  const win3 = await newWindow(env);
  await openTabs(b, win3, ['a4']);
  await w.settle();
  await b.chrome.windows.remove(win3);
  await w.settle();
  check(env, { ...ALL, B: [] });
});

const undoState = async (env) => {
  const s = await ok(env.w.request({ type: 'state', windowId: env.win }));
  return { deleted: s.deleted && [...s.deleted], closed: s.deletedClosed, count: (name) => s.workspaces.find((x) => x.id === env.ids[name]).count };
};

test('Schließen eines von zwei Fenstern: Rückgängig holt die Tabs in den Workspace zurück (#395)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await w.settle();
  // Kurz vor dem Schließen geöffnet: Die Sicherung kennt ihn noch nicht, nur das Abbild des Fensters
  await openTabs(b, win2, ['b3']);
  await b.chrome.windows.remove(win2);
  await w.settle();
  check(env, { ...ALL, B: [] });
  let st = await undoState(env);
  assert.deepEqual(st.deleted, ['B']);
  assert.equal(st.closed, true);
  assert.equal(st.count('B'), 0);

  assert.equal(await ok(w.request({ type: 'undoDelete' })), ids.B);
  st = await undoState(env);
  assert.equal(st.deleted, null, 'Rückgängig wird weiter angeboten');
  assert.equal(st.count('B'), 3);
  assert.deepEqual(b.local.data.workspaces.map((x) => x.name), ['A', 'B', 'C']);
  const B = [...SPEC.workspaces.B, 'b3'];
  check(env, { ...ALL, B });
  assert.equal(shows(env, win), 'A');

  // Beim Wechsel öffnen sich die Tabs aus der Sicherung, mit ihrer Gruppe
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  assert.equal(shows(env, win), 'B');
  check(env, { ...ALL, B });
});

test('Schließen eines von zwei Fenstern, dann Strg+Shift+T: kein Rückgängig mehr, keine doppelten Tabs (#395)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await w.settle();
  await b.chrome.windows.remove(win2);
  await w.settle();
  assert.deepEqual((await undoState(env)).deleted, ['B']);

  b.now += 60000;
  const win3 = b.reopenClosed();
  await w.settle();
  assert.equal(shows(env, win3), 'B');
  assert.equal((await undoState(env)).deleted, null, 'Rückgängig wird angeboten, obwohl B wieder offen ist');
  // Auch ein Rückgängig aus einem noch offenen Popup legt nichts doppelt an
  assert.equal(await ok(w.request({ type: 'undoDelete' })), null);
  await w.settle();
  check(env, ALL);
  assert.equal(shows(env, win), 'A');
});

test('Nach Strg+Shift+T die Tabs einzeln und das Fenster mit neuer Tab-Seite geschlossen: kein überholtes Rückgängig (#395)', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await w.settle();
  await b.chrome.windows.remove(win2);
  await w.settle();
  b.now += 60000;
  const win3 = b.reopenClosed();
  await w.settle();
  assert.equal(shows(env, win3), 'B');
  await b.chrome.tabs.create({ windowId: win3, url: NEWTAB });
  for (const t of b.windows.find((x) => x.id === win3).tabs.filter((t) => t.url !== NEWTAB)) await b.chrome.tabs.remove(t.id);
  await w.settle();
  await b.chrome.windows.remove(win3);
  await w.settle();
  check(env, { ...ALL, B: [] });
  assert.equal((await undoState(env)).deleted, null, 'Rückgängig bietet einen überholten Stand an');
});

test('Schließen eines von zwei Fenstern, während noch zurückgestellte Tabs ausstehen: das Rückgängig fürs Löschen bleibt (#395)', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  await ok(w.request({ type: 'delete', wsId: ids.C }));
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await w.settle();
  // B legt noch Tabs nach: Sie kommen in seine Ablage, der Workspace wird nicht leer
  b.local.data.backup[ids.B].later = [{ url: url('b9') }];
  await b.chrome.windows.remove(win2);
  await w.settle();
  assert.deepEqual(b.local.data.deleted?.map((d) => d.ws.name), ['C'], 'Rückgängig fürs Löschen von C überschrieben');
});

test('Schließen eines von zwei Fenstern ohne Ablage, während noch zurückgestellte Tabs ausstehen: Rückgängig holt auch diese zurück (#395)', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await w.settle();
  const stashB = b.windows.find((x) => b.stashOf(x) === ids.B);
  if (stashB) await b.chrome.windows.remove(stashB.id);
  await w.settle();
  assert.equal(b.windows.some((x) => b.stashOf(x) === ids.B), false, 'Testfehler: B hat eine Ablage');
  b.local.data.backup[ids.B].later = [{ url: url('b9') }];
  await b.chrome.windows.remove(win2);
  await w.settle();
  let st = await undoState(env);
  assert.deepEqual(st.deleted, ['B'], 'kein Rückgängig, die zurückgestellten Tabs sind verloren');
  await ok(w.request({ type: 'undoDelete' }));
  check(env, { ...ALL, B: [...SPEC.workspaces.B, 'b9'] });
});

test('Nach Strg+Shift+T geleert und weggewechselt: kein überholtes Rückgängig (#395)', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await w.settle();
  await b.chrome.windows.remove(win2);
  await w.settle();
  b.now += 60000;
  const win3 = b.reopenClosed();
  await w.settle();
  assert.equal(shows(env, win3), 'B');
  await b.chrome.tabs.create({ windowId: win3, url: NEWTAB });
  for (const t of b.windows.find((x) => x.id === win3).tabs.filter((t) => t.url !== NEWTAB)) await b.chrome.tabs.remove(t.id);
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win3, wsId: ids.C }));
  await w.settle();
  check(env, { ...ALL, B: [] });
  assert.equal((await undoState(env)).deleted, null, 'Rückgängig bietet einen überholten Stand an');
});

test('Schließen eines von zwei Fenstern mit nur einer neuen Tab-Seite: kein Rückgängig (#395)', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'create', name: 'D' }));
  const D = b.local.data.workspaces.find((x) => x.name === 'D').id;
  await ok(w.request({ type: 'switch', windowId: win2, wsId: D }));
  await w.settle();
  await b.chrome.windows.remove(win2);
  await w.settle();
  assert.equal((await undoState(env)).deleted, null);
  assert.equal(shows(env, win), 'A');
});

test('Geschlossenes Zweitfenster mit Strg+Shift+T zurückgeholt: es zeigt wieder seinen Workspace', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  // Neue Tab-Seiten zählen beim Abgleich nicht mit
  for (let i = 0; i < 2; i++) await b.chrome.tabs.create({ windowId: win2, url: NEWTAB });
  await w.settle();
  await b.chrome.windows.remove(win2);
  await w.settle();
  check(env, { ...ALL, B: [] });

  // Etwas später, außerhalb der Frist nach dem Start
  b.now += 60000;
  const win3 = b.reopenClosed();
  await w.settle();
  assert.equal(shows(env, win3), 'B');
  assert.equal(shows(env, win), 'A');
  check(env, ALL);

  // Ein Link aus B in einem neuen Fenster ist kein zurückgeholtes Fenster
  await b.chrome.windows.remove(win3);
  await w.settle();
  const win4 = (await b.chrome.windows.create({ url: url('b2'), focused: true })).id;
  await w.settle();
  assert.equal(shows(env, win4), 'A');
  check(env, { ...ALL, A: [...SPEC.workspaces.A, 'b2'], B: [] });
});

// Ein neues Fenster ordnet der Abgleich erst nach 800 ms zu. Eine Aktion davor zieht ihn vor,
// sonst gälte das Fenster als lastWs und seine Tabs kämen in dessen Ablage (#379)
// busy: Eine andere Aufgabe hält die Warteschlange auf, der Zeitgeber des Abgleichs läuft ab,
// während das Tastenkürzel noch dahinter wartet
for (const busy of [false, true]) {
test(`Mit Strg+Shift+T zurückgeholtes Fenster, sofort per Tastenkürzel gewechselt${busy ? ', Warteschlange belegt' : ''}: seine Tabs bleiben in ihrem Workspace (#379)`, async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  // Fenster 2 zeigt A, das erste Fenster (mit den angehefteten Tabs) zuletzt B
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.A }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.C }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await b.chrome.windows.remove(win2);
  await w.settle();

  b.now += 60000;
  const win3 = b.reopenClosed();
  assert.equal(where(env, 'a1').win.id, win3);
  if (busy) w.eval('serial(() => new Promise((r) => setTimeout(r, 1000)))');
  b.fire('commands.onCommand', 'switch-3', { id: b.windows.find((x) => x.id === win3).tabs[0].id, windowId: win3 });
  await w.settle();
  assert.equal(shows(env, win3), 'C');
  assert.equal(shows(env, win), 'B');
  assert.equal(where(env, 'a1').ws, ids.A);
  check(env, ALL);
});
}

test('Popup gleich nach Strg+Shift+T: der Workspace des zurückgeholten Fensters ist markiert (#379)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = await newWindow(env);
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await b.chrome.windows.remove(win);
  await w.settle();

  b.now += 60000;
  const win3 = b.reopenClosed();
  let reply = null;
  w.send({ type: 'state', windowId: win3 }).then((r) => (reply = r));
  await w.settle({ until: 100 });
  assert.ok(reply, 'keine Antwort vom Service Worker');
  assert.equal(reply.result.current, ids.A);
});

test('Letztes Fenster per X geschlossen: nach dem Start ist alles wieder da', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await b.chrome.windows.remove(win);
  await w.settle();
  assert.equal(b.windows.length, 0, 'Ablage-Fenster wurden nicht geschlossen');

  // Chromium stellt nur das zuletzt geschlossene (Ablage-)Fenster wieder her
  b.restart();
  const w2 = b.startWorker('startup');
  await w2.settle();
  assert.equal(b.mains().length, 1);
  const main = b.mains()[0].id;
  assert.equal(shows(env, main), 'B');
  check(env, ALL);
  for (const name of ['A', 'C', 'B']) {
    await ok(w2.request({ type: 'switch', windowId: main, wsId: ids[name] }));
    check(env, ALL);
  }
});

// Chromium stellt nach Schließen per X nur die zuletzt geschlossene Ablage wieder her (hier B).
// Zuletzt benutzt war C, dessen Tabs in seiner Ablage lagen: Das neue Hauptfenster bekommt sie
// aus der Sicherung, statt dass der nächste Snapshot sie streicht (#341).
test('Letztes Fenster per X geschlossen, die Ablage des zuletzt benutzten Workspace fehlt nach dem Start: seine Tabs kommen aus der Sicherung', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  await w.settle();
  await b.closeWindowByX(win);
  await w.settle();
  // Wie ein Fokuswechsel beim Beenden
  b.local.data.lastWs = ids.C;
  b.restart();
  assert.deepEqual(b.windows.map((x) => b.stashOf(x)), [ids.B], 'Testfehler: Chromium stellt eine andere Ablage wieder her');
  await b.startWorker('startup').settle();
  assert.equal(shows(env, b.mains()[0].id), 'C');
  check(env, ALL);
});

test('Letztes Fenster geschlossen, der Browser läuft weiter: das nächste Fenster baut den Workspace aus der Sicherung auf', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  // Ein Popup-Fenster (z. B. Export/Import) hält den Browser am Leben
  const popup = b.createWindow({ url: url('popup'), type: 'popup' });
  await w.settle();
  await b.closeWindowByX(win);
  await w.settle();
  assert.deepEqual(b.windows.map((x) => x.id), [popup.id], 'Ablage-Fenster wurden nicht geschlossen');

  // Strg+N, etwas später
  b.now += 60000;
  const main = await newWindow(env);
  assert.equal(shows(env, main), 'B');
  await b.chrome.windows.remove(popup.id);
  await w.settle();
  check(env, ALL);
  for (const name of ['A', 'C', 'B']) {
    await ok(w.request({ type: 'switch', windowId: main, wsId: ids[name] }));
    check(env, ALL);
  }
});

// Wie Chromium beim Schließen per X verschwinden die Tabs einzeln. Währenddessen lädt
// eine Seite in der Ablage von B weiter (Tab-Ereignis), und wait lässt Zeit vergehen.
for (const [label, wait] of [
  ['bevor die verzögerte Sicherung läuft', 10],
  ['die verzögerte Sicherung läuft beim Schließen', 400],
]) {
  test(`Letztes Fenster kurz nach einer Tab-Änderung geschlossen (${label}): die Änderung ist nach dem Start da`, async () => {
    const env = await setup(SPEC);
    const { b, w, win } = env;
    // Neuer Tab in der Gruppe „Mathe“, ein neuer angehefteter Tab, und a1 navigiert weiter
    const a4 = await b.chrome.tabs.create({ windowId: win, url: url('a4'), active: false });
    const mathe = where(env, 'a2').tab.groupId;
    await b.chrome.tabs.group({ tabIds: [a4.id], groupId: mathe });
    const p2 = await b.chrome.tabs.create({ windowId: win, url: url('p2'), active: false });
    await b.chrome.tabs.update(p2.id, { pinned: true });
    const nav = { url: url('a5') };
    await b.chrome.tabs.update(where(env, 'a1').tab.id, nav);
    // Navigation durch den Nutzer, nicht durch die Erweiterung (siehe check)
    b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && c.args[1]?.url === nav.url));
    await w.advance(100);
    const b1 = where(env, 'b1').tab;
    await b.closeWindowByX(win, async () => {
      b.fire('tabs.onUpdated', b1.id, { url: b1.url }, { ...b1 });
      await w.advance(wait);
    });
    await w.settle();
    assert.equal(b.windows.length, 0, 'Ablage-Fenster wurden nicht geschlossen');

    const A = ['a5', { url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }, { url: 'a4', group: 'Mathe', color: 'blue' }];
    const expected = { ...ALL, A, pinned: ['p1', 'p2'] };
    b.restart();
    const w2 = b.startWorker('startup');
    await w2.settle();
    assert.equal(shows(env, b.mains()[0].id), 'A');
    check(env, expected);
  });
}

// Eine langsame Antwort (Symbol des neuen Tabs, Gruppenabfrage) darf das Abbild der Tabs
// nicht verzögern: das Fenster schließt, während sie noch aussteht. Eine Adressänderung
// fragt nichts ab (#347), deshalb verschiebt die zweite Variante a1 ans Ende.
for (const [label, api, change] of [
  ['Symbol des neuen Tabs', 'action.setIcon', (b, win) => b.chrome.tabs.create({ windowId: win, url: url('a4'), active: false })],
  ['Gruppenabfrage', 'tabGroups.query', (b, win, env) => b.chrome.tabs.move(where(env, 'a1').tab.id, { index: -1 })],
]) {
  test(`Letztes Fenster geschlossen, während die Antwort „${label}“ aussteht: die Änderung ist nach dem Start da`, async () => {
    const env = await setup(SPEC);
    const { b, w, win } = env;
    await w.settle();
    const held = b.fail(api, { hold: true });
    await change(b, win, env);
    await w.advance(20);
    // Eine zweite Änderung, solange die Antwort noch aussteht
    await b.chrome.tabs.update(where(env, 'a1').tab.id, { url: url('a5') });
    b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && ['a4', 'a5'].map(url).includes(c.args[1]?.url)));
    await w.advance(20);
    assert.equal(held.hits, 1, `${api} wurde nicht aufgerufen`);
    await b.closeWindowByX(win);
    held.release();
    await w.settle();
    assert.equal(b.windows.length, 0, 'Ablage-Fenster wurden nicht geschlossen');

    const A = api === 'action.setIcon'
      ? ['a5', ...SPEC.workspaces.A.slice(1), 'a4']
      : [{ url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }, 'a5'];
    b.restart();
    const w2 = b.startWorker('startup');
    await w2.settle();
    check(env, { ...ALL, A });
  });
}

// Nach dem Wechsel frischt erst snapshot() alle Fenster auf (#345). Schließt das letzte Fenster
// vorher, während noch die Symbole gesetzt werden, zeigt das Abbild schon die Tabs des Ziels
test('Letztes Fenster geschlossen, während nach einem Wechsel die Symbole gesetzt werden: beide Workspaces bleiben', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  // Wie Chromium: Tab-Ereignisse mitten im Verschieben
  b.during(
    'tabs.move',
    (tabIds) => {
      for (const id of [].concat(tabIds)) b.fire('tabs.onMoved', id, { windowId: win, fromIndex: 0, toIndex: 0 });
    },
    { times: Infinity },
  );
  const held = b.fail('action.setIcon', { hold: true });
  w.request({ type: 'switch', windowId: win, wsId: ids.B });
  await w.advance(50);
  assert.equal(held.hits, 1, 'action.setIcon wurde nicht aufgerufen');
  assert.equal(shows(env, win), 'B');
  await b.closeWindowByX(win);
  held.release();
  await w.settle();
  b.restart();
  const w2 = b.startWorker('startup');
  await w2.settle();
  check(env, ALL);
});

// Dasselbe, aber das Fenster schließt schon, während finishSwitch() die alten Tabs ablegt: Die
// Tabs des Ziels gehen nicht verloren
test('Letztes Fenster geschlossen, während der Wechsel die alten Tabs ablegt: die Tabs des Ziels bleiben', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  b.during(
    'tabs.move',
    (tabIds) => {
      for (const id of [].concat(tabIds)) b.fire('tabs.onMoved', id, { windowId: win, fromIndex: 0, toIndex: 0 });
    },
    { times: Infinity },
  );
  // Gelesen, nachdem die alten Tabs in der Ablage sind
  const held = b.fail('storage.session.get', { hold: true, when: (k) => k === 'stashedAt' });
  w.request({ type: 'switch', windowId: win, wsId: ids.B });
  await w.advance(50);
  assert.equal(held.hits, 1, 'stashedAt wurde nicht gelesen');
  await b.closeWindowByX(win);
  held.release();
  await w.settle();
  // Auch die Gruppe des Ziels bleibt samt Titel und Farbe
  const b1 = b.local.data.backup[ids.B].stash.find((e) => e.url === url('b1'));
  assert.deepEqual([b1?.gt, b1?.gc], ['Lesen', 'red']);
  b.restart();
  const w2 = b.startWorker('startup');
  await w2.settle();
  const open = new Set(b.windows.flatMap((x) => x.tabs.map((t) => t.url)));
  for (const x of [...SPEC.workspaces.B, ...SPEC.workspaces.A]) assert.ok(open.has(url(x.url ?? x)), `${x.url ?? x} fehlt`);
});

test('Nach einem Neustart des Service Workers: Tab geöffnet, dann gleich das letzte Fenster geschlossen', async () => {
  const env = await setup(SPEC);
  const { b, win } = env;
  const w = b.startWorker();
  await w.settle();
  await b.chrome.tabs.create({ windowId: win, url: url('a4'), active: false });
  await w.advance(50);
  await b.closeWindowByX(win);
  await w.settle();
  assert.equal(b.windows.length, 0, 'Ablage-Fenster wurden nicht geschlossen');
  b.restart();
  await b.startWorker('startup').settle();
  // Die Gruppe „Mathe“ behält Titel und Farbe
  check(env, { ...ALL, A: [...SPEC.workspaces.A, 'a4'] });
});

// Nach dem Neustart ist das Abbild leer: die erste Adressänderung füllt es sofort (#347)
test('Nach einem Neustart des Service Workers: Adresse geändert, dann gleich das letzte Fenster geschlossen', async () => {
  const env = await setup(SPEC);
  const { b, win } = env;
  const w = b.startWorker();
  await w.settle();
  const nav = { url: url('a5') };
  await b.chrome.tabs.update(where(env, 'a1').tab.id, nav);
  b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && c.args[1]?.url === nav.url));
  await w.advance(50);
  await b.closeWindowByX(win);
  await w.settle();
  assert.equal(b.windows.length, 0, 'Ablage-Fenster wurden nicht geschlossen');
  b.restart();
  await b.startWorker('startup').settle();
  check(env, { ...ALL, A: ['a5', ...SPEC.workspaces.A.slice(1)] });
});

// Eine Adressänderung, während die Sicherung noch die Gruppen abfragt: deren älterer Stand
// der Fenster überschreibt sie im Abbild nicht (#347)
test('Adresse geändert, während die Sicherung läuft, dann gleich das letzte Fenster geschlossen', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  await w.settle();
  await b.chrome.tabs.create({ windowId: win, url: url('a4'), active: false });
  await w.advance(100);
  const nav = { url: url('a5') };
  const a1 = where(env, 'a1').tab.id;
  // Die nächste Gruppenabfrage ist die der verzögerten Sicherung
  const hit = b.during('tabGroups.query', () => b.chrome.tabs.update(a1, nav));
  await w.advance(250);
  assert.equal(hit.hits, 1, 'die Sicherung hat die Gruppen nicht abgefragt');
  b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && c.args[1]?.url === nav.url));
  await b.closeWindowByX(win);
  await w.settle();
  b.restart();
  await b.startWorker('startup').settle();
  check(env, { ...ALL, A: ['a5', ...SPEC.workspaces.A.slice(1), 'a4'] });
});

test('Eine veraltete Gruppenantwort überschreibt keine neueren Gruppenangaben im Abbild', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  await w.settle();
  // Die Gruppe wird umbenannt; die Gruppenabfrage der Auffrischung bleibt aus, die reguläre
  // Sicherung danach übernimmt den neuen Namen
  b.fail('tabGroups.query', { hold: true });
  await b.chrome.tabGroups.update(where(env, 'a2').tab.groupId, { title: 'Neu', color: 'red' });
  await w.advance(1000);
  b.fail('tabGroups.query', { hold: true });
  await b.chrome.tabs.create({ windowId: win, url: url('a4'), active: false });
  await w.advance(50);
  await b.closeWindowByX(win);
  await w.settle();
  b.restart();
  await b.startWorker('startup').settle();
  const A = ['a1', { url: 'a2', group: 'Neu', color: 'red' }, { url: 'a3', group: 'Neu', color: 'red' }, 'a4'];
  check(env, { ...ALL, A });
});

// Wie die Tab-Suche: aktiviert den Tab in seiner Ablage und holt deren Fenster nach vorn
async function pickInStash(env, name) {
  const at = where(env, name);
  assert.equal(at.stash, true, `${name} liegt nicht in einer Ablage`);
  await env.b.chrome.tabs.update(at.tab.id, { active: true });
  await env.b.chrome.windows.update(at.win.id, { focused: true });
  await env.w.settle();
}

test('Tab in einer Ablage aktivieren: das zuletzt benutzte Fenster wechselt dorthin', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const before = tabIds(env);
  // Das neue Fenster (Strg+N) hat den Fokus, seit es offen ist
  const win2 = await newWindow(env);
  await pickInStash(env, 'c2');
  assert.equal(shows(env, win), 'A');
  assert.equal(shows(env, win2), 'C');
  assert.equal(where(env, 'c2').win.id, win2);
  assert.equal(where(env, 'c2').tab.active, true);
  assert.equal(b.windows.find((x) => x.id === win2).focused, true, 'Fenster 2 ist nicht im Vordergrund');
  check(env, ALL);

  // Nach einem Fensterwechsel gilt das andere Fenster
  await b.chrome.windows.update(win, { focused: true });
  await pickInStash(env, 'b2');
  assert.equal(shows(env, win), 'B');
  assert.equal(shows(env, win2), 'C');
  assert.equal(where(env, 'b2').tab.active, true);
  check(env, ALL);

  // Zeigt das Fenster den Workspace schon (Fenster 1 hat von ihm weggewechselt), kommen
  // die Tabs aus der Ablage dazu
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  await b.chrome.windows.update(win2, { focused: true });
  await pickInStash(env, 'b1');
  assert.equal(shows(env, win), 'A');
  assert.equal(shows(env, win2), 'B');
  assert.equal(where(env, 'b1').win.id, win2);
  assert.equal(where(env, 'b1').tab.active, true);
  check(env, ALL);
  for (const [u, id] of Object.entries(before)) assert.equal(tabIds(env)[u], id, `${u} wurde neu angelegt`);
});

test('Tab im Hauptfenster schließen: kein Abgleich, Symbole bleiben unberührt (#159)', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  await openTabs(b, win, Array.from({ length: 60 }, (_, i) => `x${i}`));
  await w.settle();
  const from = b.calls.length;
  await b.chrome.tabs.remove(where(env, 'x0').tab.id);
  await w.settle();
  const calls = b.calls.slice(from);
  assert.deepEqual(calls.filter((c) => c.name.startsWith('action.')).map((c) => c.name), []);
  // Jeder Abgleich vermerkt seinen Stand in storage.session
  assert.equal(calls.filter((c) => c.name === 'storage.session.set').length, 0, 'Abgleich ist gelaufen');
  // Die Sicherung kennt den geschlossenen Tab nicht mehr
  const { backup } = b.local.data;
  assert.ok(!JSON.stringify(backup).includes(url('x0')));
  assert.ok(JSON.stringify(backup).includes(url('x1')));
});

test('Ablage-Seite einer Ablage geschlossen: der Abgleich macht das Fenster wieder zur Ablage (#159)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const stashB = b.windows.find((x) => b.stashOf(x) === ids.B);
  await b.chrome.tabs.remove(stashB.tabs[0].id);
  assert.equal(b.stashOf(stashB), null);
  await w.settle();
  assert.equal(b.stashOf(stashB), ids.B);
  assert.equal(b.mains().length, 1);
  assert.equal(shows(env, win), 'A');
  check(env, ALL);
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  check(env, ALL);
});

// Das benutzte Fenster geht an jeder Stelle des Wechsels von A nach B zu. Danach hat jeder
// Workspace alle Tabs, je einmal, in der Sicherung und in den Fenstern. Bleibt ein anderes Fenster
// offen, dürfen die Tabs des geschlossenen fehlen, aber nur alle von A (vor dem Wechsel zu) oder
// alle von B (danach zu), nie ein Teil. kill: Auch der Service Worker endet dabei, das Ereignis
// weckt den nächsten.
async function closeEverywhere(make, spec, { kill = false, others = false } = {}) {
  const base = await make();
  const allowed = others ? [spec, { ...spec, A: [] }, { ...spec, B: [] }] : [spec];
  const failures = [];
  for (let n = 1; ; n++) {
    const b = base.b.clone();
    const env = Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(base), b: { value: b } });
    await b.startWorker(null).settle();
    let closed;
    const f = b.during('*', () => {
      closed = b.windows.find((x) => x.focused)?.id;
      if (kill) {
        b.removeWindow(closed);
        b.worker.kill();
      } else b.closeWindowByX(closed);
    }, { after: n - 1 });
    env.w.send({ type: 'show', windowId: env.win, wsId: env.ids.B });
    await env.w.settle();
    if (!f.hits) {
      assert.ok(n > 40, `Testfehler: nur ${n - 1} Aufrufe`);
      break;
    }
    if (kill) {
      b.startWorker(null);
      b.fire('windows.onRemoved', closed);
      await env.w.settle();
    }
    // Sichtbar gemachte Ablagen (keepShown) wechseln ihre Adresse, check() hielte das für ein Neuladen
    b.calls = b.calls.filter((c) => !c.args[1]?.url?.includes?.('?shown#'));
    if (!b.mains().length) await b.chrome.windows.create({ focused: true });
    await env.w.settle();
    const errors = [];
    try {
      for (const name of ['A', 'B']) {
        await ok(env.w.request({ type: 'show', windowId: b.mains()[0].id, wsId: env.ids[name] }));
        await env.w.settle();
      }
      for (const want of allowed) {
        try {
          check(env, want);
          errors.length = 0;
          break;
        } catch (e) {
          errors.push(e.message.split('\n')[0]);
        }
      }
    } catch (e) {
      errors.push(e.message);
    }
    if (errors.length) failures.push(`${n}. Aufruf (${f.call}): ${errors[0]}`);
  }
  assert.deepEqual(failures, []);
}

const LONG = Object.fromEntries(['a', 'b'].map((p) => [p.toUpperCase(), Array.from({ length: 16 }, (_, i) => `${p}${i}`)]));
const swapping = async (spec) => {
  const env = await setup({ workspaces: spec });
  env.b.enableKwin();
  await env.w.settle();
  return env;
};
// B gibt es nur in der Sicherung
const onlyShown = async () => {
  const env = await setup(SPEC);
  await env.b.closeWindowByX(env.win);
  await env.w.settle();
  env.b.restart({ restore: 'none', keepPinned: true });
  env.win = env.b.mains()[0].id;
  await env.b.startWorker('startup').advance(60000);
  return env;
};
const twoWindows = (name) => async () => {
  const env = await setup({ workspaces: SPEC.workspaces });
  const win2 = await newWindow(env);
  await ok(env.w.request({ type: 'switch', windowId: win2, wsId: env.ids[name] }));
  await env.b.chrome.windows.update(env.win, { focused: true });
  await env.w.settle();
  return env;
};
for (const [name, make, spec, others] of [
  ['letztes Fenster', () => setup(SPEC), ALL],
  ['letztes Fenster, Ziel aus der Sicherung', onlyShown, ALL],
  ['letztes Fenster, Fenstertausch', () => swapping(LONG), LONG],
  ['eins von zwei, das andere zeigt denselben Workspace', twoWindows('A'), SPEC.workspaces, true],
  ['eins von zwei, das andere zeigt einen dritten', twoWindows('C'), SPEC.workspaces, true],
]) {
  for (const kill of [false, true]) {
    test(`Fenster an jeder Stelle des Wechsels geschlossen, ${name}${kill ? ', Service Worker endet' : ''}`, () => closeEverywhere(make, spec, { kill, others }));
  }
}

test('Letztes Fenster mitten im Wechsel geschlossen, Sicherung scheitert: Es gilt die von davor', async () => {
  const { b, w, win, ids } = await setup(SPEC);
  await w.settle();
  const before = structuredClone(b.local.data.backup);
  const f = b.fail('storage.local.set', { when: (o) => 'backupWindows' in o && 'backup' in o });
  b.during('tabs.move', () => b.removeWindow(win), { after: 1 });
  await w.request({ type: 'show', windowId: win, wsId: ids.B });
  await w.settle();
  assert.equal(f.hits, 1);
  assert.equal(b.windows.length, 0);
  assert.deepEqual(b.local.data.backup, before);
});

test('Link in Workspace öffnen, letztes Fenster sofort zu: der Link steht in der Sicherung', async () => {
  for (const call of ['tabs.create', 'action.setIcon']) {
    const { b, w, win, ids } = await setup(SPEC);
    const f = b.during(call, () => b.removeWindow(win));
    await w.eval('(u, ws, win) => userAction(() => openLinkInWs(u, ws, win))')(url('n1'), ids.A, win).catch(() => {});
    await w.settle();
    assert.equal(f.hits, 1);
    assert.deepEqual(b.local.data.backup[ids.A].shown.map((e) => e.url), ['a1', 'a2', 'a3', 'n1'].map(url));
  }
});
