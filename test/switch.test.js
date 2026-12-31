'use strict';
// Workspace-Wechsel mit Gruppen und angehefteten Tabs, Tastenkürzel und Tab verschieben

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, check, ok, url, where, shows, tabIds } = require('./harness');

const SPEC = {
  pinned: ['p1', 'p2'],
  workspaces: {
    A: ['a1', { url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }, 'a4'],
    // b0 ist beim Wechsel aktiv; die eingeklappte Gruppe bleibt so eingeklappt
    B: ['b0', { url: 'b1', group: 'Lesen', color: 'red', collapsed: true }, { url: 'b2', group: 'Lesen', color: 'red', collapsed: true }, 'b3'],
    C: ['c1'],
  },
};

test('Aufbau: jeder Workspace hat seine Tabs, Gruppen und die angehefteten Tabs', async () => {
  const env = await setup(SPEC);
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
  assert.equal(shows(env, env.win), 'A');
  assert.equal(where(env, 'b1').stash, true);
  assert.equal(where(env, 'c1').ws, env.ids.C);
});

test('Wechsel hin und zurück verschiebt Tabs, ohne sie neu zu laden', async () => {
  const env = await setup(SPEC);
  const { w, win, ids } = env;
  const before = tabIds(env);
  for (const name of ['B', 'C', 'A', 'C', 'B', 'A']) {
    await ok(w.request({ type: 'switch', windowId: win, wsId: ids[name] }));
    assert.equal(shows(env, win), name);
    check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
    for (const it of SPEC.workspaces[name]) {
      const u = typeof it === 'string' ? it : it.url;
      const at = where(env, u);
      assert.equal(at.win.id, win, `${u} ist nicht im Hauptfenster`);
      assert.equal(at.tab.pinned, false);
    }
    // Angeheftete Tabs bleiben im Fenster und vorne
    assert.deepEqual(env.b.windows.find((x) => x.id === win).tabs.slice(0, 2).map((t) => t.url), [url('p1'), url('p2')]);
  }
  assert.deepEqual(tabIds(env), before, 'Tabs wurden neu angelegt statt verschoben');
});

test('Der zuletzt aktive Tab eines Workspace ist nach dem Zurückwechseln wieder aktiv', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await b.chrome.tabs.update(where(env, 'a3').tab.id, { active: true });
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  assert.equal(where(env, 'a3').tab.active, true);
});

test('Ein angehefteter Tab überschreibt nicht den zuletzt aktiven Tab des Workspace', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await b.chrome.tabs.update(where(env, 'a3').tab.id, { active: true });
  await w.settle();
  await b.chrome.tabs.update(where(env, 'p1').tab.id, { active: true });
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  assert.equal(where(env, 'a3').tab.active, true);
});

test('Tastenkürzel wechseln reihum zum nächsten und vorherigen Workspace', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  const tab = { id: b.windows.find((x) => x.id === win).tabs[0].id, windowId: win };
  const order = [];
  for (const cmd of ['next-workspace', 'next-workspace', 'next-workspace', 'prev-workspace']) {
    b.fire('commands.onCommand', cmd, tab);
    await w.settle();
    order.push(shows(env, win));
  }
  assert.deepEqual(order, ['B', 'C', 'A', 'C']);
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
});

test('Tastenkürzel wechseln direkt zu Workspace 1–9 und zum zuletzt benutzten', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  const tab = { id: b.windows.find((x) => x.id === win).tabs[0].id, windowId: win };
  const order = [];
  // switch-9 bei drei Workspaces tut nichts
  for (const cmd of ['switch-3', 'switch-9', 'last-workspace', 'last-workspace', 'switch-2', 'last-workspace', 'switch-1']) {
    b.fire('commands.onCommand', cmd, tab);
    await w.settle();
    order.push(shows(env, win));
  }
  assert.deepEqual(order, ['C', 'C', 'A', 'C', 'B', 'C', 'A']);
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
});

test('Auch Workspace 12 lässt sich ein Tastenkürzel geben', async () => {
  const env = await setup({ workspaces: Object.fromEntries([...'ABCDEFGHIJKL'].map((k) => [k, [k.toLowerCase()]])) });
  env.b.fire('commands.onCommand', 'switch-12', env.b.windows.find((x) => x.id === env.win).tabs[0]);
  await env.w.settle();
  assert.equal(shows(env, env.win), 'L');
});

test('Schnell wiederholte Tastenkürzel wechseln einmal gleich zum Ziel (#300)', async () => {
  const env = await setup({ ...SPEC, workspaces: { ...SPEC.workspaces, D: ['d1'] } });
  const { b, w, win } = env;
  const tab = { id: b.windows.find((x) => x.id === win).tabs[0].id, windowId: win };
  const press = async (...cmds) => {
    const before = b.calls.length;
    for (const cmd of cmds) b.fire('commands.onCommand', cmd, tab);
    await w.settle();
    return b.calls.slice(before).filter((c) => c.name === 'tabs.move').length;
  };
  // Drei Schritte vor: einmal von A nach D, „zuletzt benutzt“ führt zurück zu A
  assert.ok((await press('next-workspace', 'next-workspace', 'next-workspace')) > 0);
  assert.equal(shows(env, win), 'D');
  await press('last-workspace');
  assert.equal(shows(env, win), 'A');
  // Mehr als eine Runde rückwärts: 5 Schritte zurück bei vier Workspaces ergeben D
  await press(...Array(5).fill('prev-workspace'));
  assert.equal(shows(env, win), 'D');
  // Hin und zurück heben sich auf: kein Tab wird verschoben
  assert.equal(await press('next-workspace', 'prev-workspace', 'next-workspace', 'prev-workspace'), 0);
  assert.equal(shows(env, win), 'D');
  // Bei 1–9 zählt der letzte Druck, der Weg dorthin geht direkt von D aus
  await press('switch-1', 'switch-3', 'switch-2');
  assert.equal(shows(env, win), 'B');
  await press('last-workspace');
  assert.equal(shows(env, win), 'D');
  // Eine andere Aktion dazwischen: der Druck danach fällt nicht in den Wechsel davor
  await press('next-workspace', 'last-workspace', 'next-workspace');
  assert.equal(shows(env, win), 'A', 'D → A → D → A');
  // Scheitert die Aktion vor dem Wechsel, wechseln spätere Drücke trotzdem
  b.fail('storage.session.get', { when: (k) => k === 'entriesUntil' });
  await press('next-workspace');
  assert.equal(shows(env, win), 'A');
  await press('next-workspace');
  assert.equal(shows(env, win), 'B');
  check(env, { ...SPEC.workspaces, D: ['d1'], pinned: SPEC.pinned });
});

test('Tastenkürzel verschieben den aktiven Tab in den nächsten, vorigen oder n-ten Workspace (#352)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const press = async (cmd, u) => {
    const t = where(env, u).tab;
    await b.chrome.tabs.update(t.id, { active: true });
    await w.settle();
    b.fire('commands.onCommand', cmd, { id: t.id, windowId: win });
    await w.settle();
    return where(env, u).ws;
  };
  assert.equal(await press('move-tab-next', 'a1'), ids.B);
  // Rückwärts über den Anfang der Liste hinaus ans Ende
  assert.equal(await press('move-tab-prev', 'a4'), ids.C);
  assert.equal(await press('move-tab-2', 'a2'), ids.B);
  // In den eigenen oder einen fehlenden Workspace: bleibt
  assert.equal(await press('move-tab-1', 'a3'), ids.A);
  assert.equal(await press('move-tab-9', 'a3'), ids.A);
  assert.equal(shows(env, win), 'A');
  check(env, { A: [SPEC.workspaces.A[2]], B: [...SPEC.workspaces.B, 'a1', 'a2'], C: ['c1', 'a4'], pinned: SPEC.pinned });
});

test('Schnell wiederholte Kürzel zum Verschieben verschieben einmal gleich ins Ziel (#352)', async () => {
  const env = await setup({ ...SPEC, workspaces: { ...SPEC.workspaces, D: ['d1'] } });
  const { b, w, win, ids } = env;
  const press = async (u, ...cmds) => {
    const t = where(env, u).tab;
    await b.chrome.tabs.update(t.id, { active: true });
    await w.settle();
    const before = b.calls.length;
    for (const cmd of cmds) b.fire('commands.onCommand', cmd, { id: t.id, windowId: win });
    await w.settle();
    return b.calls.slice(before).filter((c) => c.name === 'tabs.move').length;
  };
  // Zwei Schritte vor: ein Zug von A direkt nach C, nicht über B
  assert.equal(await press('a1', 'move-tab-next', 'move-tab-next'), 1);
  assert.equal(where(env, 'a1').ws, ids.C);
  // Hin und zurück heben sich auf, eine volle Runde auch
  assert.equal(await press('a4', 'move-tab-next', 'move-tab-prev'), 0);
  assert.equal(await press('a4', ...Array(4).fill('move-tab-prev')), 0);
  assert.equal(where(env, 'a4').ws, ids.A);
  // Bei 1–9 zählt der letzte Druck
  assert.equal(await press('a4', 'move-tab-4', 'move-tab-3', 'move-tab-2'), 1);
  assert.equal(where(env, 'a4').ws, ids.B);
  // Wechseln und Verschieben fallen nicht zusammen
  await press('a2', 'move-tab-next', 'next-workspace');
  assert.equal(shows(env, win), 'B');
  check(env, { A: [SPEC.workspaces.A[2]], B: [...SPEC.workspaces.B, 'a4', 'a2'], C: ['c1', 'a1'], D: ['d1'], pinned: SPEC.pinned });
});

test('Das Kontextmenü erscheint auch auf Links, Bildern, Videos und markiertem Text', async () => {
  const { b, ids } = await setup(SPEC);
  const sub = (kind) => [...Object.values(ids).map((id) => `${kind}:${id}`), `${kind}/sep`, `${kind}/new`];
  assert.deepEqual(b.menus.map((m) => m.id), ['link', ...sub('link'), 'move', ...sub('move'), 'group', ...sub('group'), 'tabMove', ...sub('tabMove'), 'tabGroup', ...sub('tabGroup')]);
  // „Link in Workspace öffnen“ nur auf Links
  for (const m of b.menus.filter((x) => x.id.startsWith('link'))) assert.deepEqual(m.contexts, ['link']);
  assert.equal(b.menus[0].title, 'Link in Workspace öffnen');
  // Die Einträge für die Tab-Leiste nur dort (#309)
  for (const m of b.menus.filter((x) => x.id.startsWith('tab'))) assert.deepEqual(m.contexts, ['tab']);
  for (const m of b.menus.filter((x) => !x.id.startsWith('link') && !x.id.startsWith('tab'))) {
    for (const c of ['page', 'link', 'image', 'video', 'audio', 'selection', 'frame', 'editable', 'action']) {
      assert.ok(m.contexts.includes(c), `${m.id} fehlt im Kontext ${c}`);
    }
  }
});

test('Tab über das Kontextmenü in einen anderen Workspace verschieben', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const tab = where(env, 'a1').tab;
  b.fire('contextMenus.onClicked', { menuItemId: `move:${ids.B}` }, tab);
  await w.settle();
  assert.equal(where(env, 'a1').ws, ids.B);
  const [first, ...rest] = SPEC.workspaces.A;
  check(env, { ...SPEC.workspaces, A: rest, B: [...SPEC.workspaces.B, first], pinned: SPEC.pinned });

  // Auch der letzte Tab eines Workspace lässt sich verschieben, das Fenster bleibt offen
  for (const u of ['a2', 'a3', 'a4']) await ok(w.request({ type: 'moveTab', tabId: where(env, u).tab.id, wsId: ids.C }));
  assert.equal(shows(env, env.win), 'A');
  check(env, {
    A: [],
    B: [...SPEC.workspaces.B, 'a1'],
    C: ['c1', 'a2', 'a3', 'a4'],
    pinned: SPEC.pinned,
  });
});

// Markiert die Tabs mit diesen URLs wie mit Strg+Klick, der erste wird aktiv
async function highlight(env, names) {
  await env.b.chrome.tabs.highlight({ windowId: env.win, tabs: names.map((n) => where(env, n).win.tabs.findIndex((t) => t.url === url(n))) });
  await env.w.settle();
}

const menu = (env, id) => env.b.menus.find((m) => m.id === id);

test('Markierte Tabs gehen gemeinsam in den Workspace, eine ganz markierte Gruppe bleibt erhalten', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const before = tabIds(env);
  // a2 allein aus der Gruppe „Mathe“: verlässt sie, a3 bleibt in A in seiner Gruppe
  await highlight(env, ['a1', 'a2', 'a4']);
  assert.equal(menu(env, 'move').title, '3 markierte Tabs in Workspace verschieben');
  b.fire('contextMenus.onClicked', { menuItemId: `move:${ids.B}` }, where(env, 'a1').tab);
  await w.settle();
  check(env, {
    ...SPEC.workspaces,
    A: [{ url: 'a3', group: 'Mathe', color: 'blue' }],
    B: [...SPEC.workspaces.B, 'a1', 'a2', 'a4'],
    pinned: SPEC.pinned,
  });
  assert.equal(shows(env, env.win), 'A');

  // Über das Popup: die ganze Gruppe markiert, sie kommt samt Titel und Farbe an
  await ok(w.request({ type: 'switch', windowId: env.win, wsId: ids.B }));
  await highlight(env, ['b1', 'b2', 'b3']);
  await ok(w.request({ type: 'moveTab', tabId: where(env, 'b1').tab.id, wsId: ids.C }));
  check(env, {
    A: [{ url: 'a3', group: 'Mathe', color: 'blue' }],
    B: ['b0', 'a1', 'a2', 'a4'],
    C: ['c1', { url: 'b1', group: 'Lesen', color: 'red' }, { url: 'b2', group: 'Lesen', color: 'red' }, 'b3'],
    pinned: SPEC.pinned,
  });
  assert.deepEqual(tabIds(env), before, 'Tabs wurden neu angelegt statt verschoben');
});

test('Markierte angeheftete Tabs kommen in ihrer Reihenfolge an', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  await highlight(env, ['p1', 'p2']);
  b.fire('contextMenus.onClicked', { menuItemId: `move:${ids.C}` }, where(env, 'p1').tab);
  await w.settle();
  assert.deepEqual(where(env, 'c1').win.tabs.slice(1).map((t) => t.url), [url('c1'), url('p1'), url('p2')]);
  assert.equal(where(env, 'p1').tab.pinned, false);
});

test('„Gruppe in Workspace verschieben“ erscheint nur in einer Gruppe und nimmt sie ganz mit', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  await highlight(env, ['a1']);
  assert.equal(menu(env, 'group').visible, false);
  assert.equal(menu(env, 'move').title, 'Tab in Workspace verschieben');
  await highlight(env, ['a2']);
  assert.equal(menu(env, 'group').visible, true);
  assert.ok(menu(env, `group:${ids.C}`), 'Workspace fehlt im Gruppenmenü');

  b.fire('contextMenus.onClicked', { menuItemId: `group:${ids.C}` }, where(env, 'a2').tab);
  await w.settle();
  check(env, {
    ...SPEC.workspaces,
    A: ['a1', 'a4'],
    C: ['c1', { url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }],
    pinned: SPEC.pinned,
  });
  // Der nun aktive Tab ist in keiner Gruppe mehr
  assert.equal(menu(env, 'group').visible, false);

  // Ohne Gruppe verschiebt der Eintrag nur den Tab
  b.fire('contextMenus.onClicked', { menuItemId: `group:${ids.C}` }, where(env, 'a4').tab);
  await w.settle();
  assert.equal(where(env, 'a4').ws, ids.C);
  assert.equal(where(env, 'a1').ws, ids.A);
});

// Rechtsklick auf einen Tab in der Tab-Leiste: Chrome übergibt den rechtsgeklickten Tab, der
// nicht der aktive sein muss (#309)
test('Kontextmenü der Tab-Leiste verschiebt den rechtsgeklickten Tab, auch wenn er nicht aktiv ist', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  await highlight(env, ['a1']);
  // Titel ohne Anzahl und Gruppen-Eintrag immer da, auch wenn der aktive Tab in keiner Gruppe ist
  assert.equal(menu(env, 'tabMove').title, 'In Workspace verschieben');
  assert.equal(menu(env, 'tabGroup').title, 'Gruppe in Workspace verschieben');
  assert.notEqual(menu(env, 'tabGroup').visible, false);
  await highlight(env, ['a1', 'a4']);
  assert.equal(menu(env, 'tabMove').title, 'In Workspace verschieben');

  // Nicht markierter Tab: nur er geht, die markierten bleiben
  b.fire('contextMenus.onClicked', { menuItemId: `tabMove:${ids.C}` }, where(env, 'a2').tab);
  await w.settle();
  check(env, {
    ...SPEC.workspaces,
    A: ['a1', { url: 'a3', group: 'Mathe', color: 'blue' }, 'a4'],
    C: ['c1', 'a2'],
    pinned: SPEC.pinned,
  });
  assert.equal(where(env, 'a1').tab.active, true);

  // Markierter, nicht aktiver Tab: alle markierten gehen gemeinsam
  b.fire('contextMenus.onClicked', { menuItemId: `tabMove:${ids.B}` }, where(env, 'a4').tab);
  await w.settle();
  check(env, {
    ...SPEC.workspaces,
    A: [{ url: 'a3', group: 'Mathe', color: 'blue' }],
    B: [...SPEC.workspaces.B, 'a1', 'a4'],
    C: ['c1', 'a2'],
    pinned: SPEC.pinned,
  });
});

test('„Gruppe in Workspace verschieben“ in der Tab-Leiste nimmt die Gruppe eines nicht aktiven Tabs mit, ohne Gruppe nichts', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  await highlight(env, ['a1']);
  // Ohne Gruppe tut der Eintrag nichts
  b.fire('contextMenus.onClicked', { menuItemId: `tabGroup:${ids.C}` }, where(env, 'a4').tab);
  await w.settle();
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });

  b.fire('contextMenus.onClicked', { menuItemId: `tabGroup:${ids.C}` }, where(env, 'a3').tab);
  await w.settle();
  check(env, {
    ...SPEC.workspaces,
    A: ['a1', 'a4'],
    C: ['c1', { url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }],
    pinned: SPEC.pinned,
  });
  assert.equal(where(env, 'a1').tab.active, true);
});

// Der neue Workspace, den „＋ Neuer Workspace“ zuletzt angelegt hat, unter diesem Namen in env.ids
function adopt(env, name) {
  const known = new Set(Object.values(env.ids));
  const fresh = env.b.local.data.workspaces.filter((x) => !known.has(x.id));
  assert.equal(fresh.length, 1, 'genau ein neuer Workspace erwartet');
  env.ids[name] = fresh[0].id;
  return fresh[0];
}

test('„＋ Neuer Workspace“ im Kontextmenü legt einen an und verschiebt Tab, Gruppe oder Link gleich dorthin (#394)', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  // Unter den Workspaces jedes Untermenüs ein Trenner und der Eintrag, in denselben Kontexten
  for (const kind of ['link', 'move', 'group', 'tabMove', 'tabGroup']) {
    const subs = b.menus.filter((m) => m.parentId === kind);
    assert.deepEqual(subs.slice(-2).map((m) => m.id), [`${kind}/sep`, `${kind}/new`]);
    assert.equal(menu(env, `${kind}/sep`).type, 'separator');
    assert.equal(menu(env, `${kind}/new`).title, '＋ Neuer Workspace');
    assert.deepEqual(menu(env, `${kind}/new`).contexts, menu(env, kind).contexts);
    assert.deepEqual(menu(env, `${kind}/new`).targetUrlPatterns, menu(env, kind).targetUrlPatterns);
  }

  await highlight(env, ['a1']);
  b.fire('contextMenus.onClicked', { menuItemId: 'move/new' }, where(env, 'a1').tab);
  await w.settle();
  const d = adopt(env, 'D');
  assert.equal(d.name, 'Workspace 2');
  // Der neue Workspace steht gleich in den Menüs, das aktuelle Fenster zeigt weiter A
  assert.ok(menu(env, `move:${ids.D}`), 'neuer Workspace fehlt im Menü');
  assert.equal(shows(env, env.win), 'A');
  check(env, { ...SPEC.workspaces, A: SPEC.workspaces.A.slice(1), D: ['a1'], pinned: SPEC.pinned });

  // Die ganze Gruppe über die Tab-Leiste
  b.fire('contextMenus.onClicked', { menuItemId: 'tabGroup/new' }, where(env, 'a3').tab);
  await w.settle();
  adopt(env, 'E');
  // Der Link öffnet sich in der Ablage des neuen Workspace
  b.fire('contextMenus.onClicked', { menuItemId: 'link/new', linkUrl: url('l1') }, where(env, 'a4').tab);
  await w.settle();
  adopt(env, 'F');
  check(env, {
    ...SPEC.workspaces,
    A: ['a4'],
    D: ['a1'],
    E: [{ url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }],
    F: ['l1'],
    pinned: SPEC.pinned,
  });
  assert.deepEqual(names(env).slice(3), ['Workspace 2', 'Workspace 3', 'Workspace 4']);

  // Ohne Gruppe tut „Gruppe in Workspace verschieben“ nichts und legt auch keinen Workspace an
  b.fire('contextMenus.onClicked', { menuItemId: 'tabGroup/new' }, where(env, 'a4').tab);
  await w.settle();
  assert.equal(b.local.data.workspaces.length, 6);
  assert.deepEqual(b.errors, []);
});

test('„＋ Neuer Workspace“ im Kontextmenü hält das Limit wie das Popup und lässt dann alles, wie es war (#394)', async () => {
  const env = await setup(SPEC);
  const { b, w } = env;
  w.eval('EXCHANGE_LIMITS.workspaces = 3');
  b.fire('contextMenus.onClicked', { menuItemId: 'move/new' }, where(env, 'a1').tab);
  await w.settle();
  assert.equal(b.local.data.workspaces.length, 3);
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
  // serial() protokolliert den Grund
  assert.equal(w.logs.filter((l) => l.level === 'error').length, 1);
});

test('„＋ Neuer Workspace“ in einem Popup-Fenster legt keinen leeren Workspace an (#394)', async () => {
  const env = await setup(SPEC);
  const { b, w } = env;
  const popup = b.createWindow({ url: url('popup'), type: 'popup' });
  await w.settle();
  const [tab] = await b.chrome.tabs.query({ windowId: popup.id });
  b.fire('contextMenus.onClicked', { menuItemId: 'move/new' }, tab);
  await w.settle();
  assert.equal(b.local.data.workspaces.length, 3);
  assert.equal((await b.chrome.tabs.get(tab.id)).windowId, popup.id);
  await b.chrome.windows.remove(popup.id);
  await w.settle();
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
  assert.deepEqual(b.errors, []);
});

// Der Workspace, den das Fenster zeigt, ist in den Menüs zum Verschieben ausgegraut wie ↪ im
// Popup; „Link in Workspace öffnen“ bleibt für alle aktiv (#393)
test('Menüs zum Verschieben grauen den Workspace des Fensters aus, auch nach Wechsel und Neustart des Service Workers', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const enabled = () => {
    const out = {};
    for (const kind of ['move', 'group', 'tabMove', 'tabGroup', 'link']) {
      out[kind] = Object.keys(ids).filter((name) => menu(env, `${kind}:${ids[name]}`).enabled !== false).join('');
    }
    return out;
  };
  const without = (off) => ({ move: off, group: off, tabMove: off, tabGroup: off, link: 'ABC' });
  await w.settle();
  assert.deepEqual(enabled(), without('BC'));
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await w.advance(1000);
  assert.deepEqual(enabled(), without('AC'));
  // Ein Klick darauf ändert ohnehin nichts
  b.fire('contextMenus.onClicked', { menuItemId: `move:${ids.B}` }, where(env, 'b0').tab);
  await w.settle();
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
  // Nach einem Neustart des Service Workers ist der gesetzte Stand unbekannt; der nächste
  // Fensterwechsel setzt ihn wieder richtig
  const w2 = b.startWorker();
  await w2.settle();
  b.menus.find((m) => m.id === `move:${ids.C}`).enabled = false;
  b.fire('windows.onFocusChanged', win);
  await w2.advance(1000);
  assert.deepEqual(enabled(), without('AC'));
  await ok(w2.request({ type: 'switch', windowId: win, wsId: ids.C }));
  await w2.advance(1000);
  assert.deepEqual(enabled(), without('AB'));
  // Neu gebaut, etwa nach Umbenennen, gilt dasselbe
  await ok(w2.request({ type: 'update', wsId: ids.A, patch: { name: 'A2' } }));
  await w2.settle();
  assert.deepEqual(enabled(), without('AB'));
});

test('Ohne Kontext „tab“ (vor Chrome 150) entstehen die übrigen Menüs wie bisher', async () => {
  const env = await setup(SPEC);
  const { b, ids } = env;
  // Wie ein älterer Browser nach dem Update der Erweiterung, das ihre Menüs entfernt
  b.tabContext = false;
  b.menus = [];
  await b.startWorker('installed').settle();
  const sub = (kind) => [...Object.values(ids).map((id) => `${kind}:${id}`), `${kind}/sep`, `${kind}/new`];
  assert.deepEqual(b.menus.map((m) => m.id), ['link', ...sub('link'), 'move', ...sub('move'), 'group', ...sub('group')]);
  assert.deepEqual(b.errors, []);
});

test('Löschen eines angezeigten Workspace wechselt vorher weg und entfernt seine Tabs', async () => {
  const env = await setup(SPEC);
  const { w, ids } = env;
  await ok(w.request({ type: 'delete', wsId: ids.A }));
  assert.equal(shows(env, env.win), 'B');
  delete env.ids.A;
  check(env, { B: SPEC.workspaces.B, C: SPEC.workspaces.C, pinned: SPEC.pinned });
  assert.equal(env.b.local.data.workspaces.length, 2);
});

const plain = (v) => JSON.parse(JSON.stringify(v));
const names = (env) => env.b.local.data.workspaces.map((x) => x.name);
const deletedOf = async (env) => (await ok(env.w.request({ type: 'state', windowId: env.win }))).deleted;

test('Rückgängig holt einen gelöschten Workspace samt Tabs und Gruppen an seinen Platz zurück (#80)', async () => {
  const env = await setup(SPEC);
  const { w, win, ids, b } = env;
  const before = plain(b.local.data.workspaces);
  await ok(w.request({ type: 'delete', wsId: ids.B }));
  assert.deepEqual(names(env), ['A', 'C']);
  assert.deepEqual(plain(await deletedOf(env)), ['B']);

  assert.equal(await ok(w.request({ type: 'undoDelete' })), ids.B);
  assert.deepEqual(plain(b.local.data.workspaces), before, 'Name, Farbe, Emoji, ID oder Platz weichen ab');
  assert.equal(await deletedOf(env), null, 'Rückgängig wird weiter angeboten');
  // B hat kein Fenster mehr, check vergleicht mit seiner Sicherung
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
  const state = await ok(w.request({ type: 'state', windowId: win }));
  assert.equal(state.workspaces.find((x) => x.id === ids.B).count, 4);

  // Beim Wechsel öffnen sich die Tabs aus der Sicherung, die Gruppe eingeklappt wie vorher
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  assert.equal(shows(env, win), 'B');
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
});

test('Gelöschter angezeigter Workspace: Rückgängig bringt ihn zurück, das Fenster bleibt beim Ersatz', async () => {
  const env = await setup(SPEC);
  const { w, win, ids } = env;
  await ok(w.request({ type: 'delete', wsId: ids.A }));
  assert.equal(shows(env, win), 'B');
  await ok(w.request({ type: 'undoDelete' }));
  assert.deepEqual(names(env), ['A', 'B', 'C']);
  assert.equal(shows(env, win), 'B');
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
});

test('Rückgängig nimmt die Tabs der Ablage, auch wenn die Sicherung sie noch nicht kennt', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const stashC = b.windows.find((x) => b.stashOf(x) === ids.C);
  // Ohne abzuwarten löschen: Die verzögerte Sicherung ist dann noch nicht gelaufen
  await b.chrome.tabs.create({ windowId: stashC.id, url: url('c2'), active: false });
  assert.equal(JSON.stringify(b.local.data.backup[ids.C]).includes('c2'), false, 'Testfehler: c2 ist schon gesichert');
  await ok(w.request({ type: 'delete', wsId: ids.C }));
  await ok(w.request({ type: 'undoDelete' }));
  check(env, { ...SPEC.workspaces, C: ['c1', 'c2'], pinned: SPEC.pinned });
});

test('Nur das zuletzt Gelöschte lässt sich zurückholen; ✕ verwirft auch das', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  await ok(w.request({ type: 'delete', wsId: ids.B }));
  await ok(w.request({ type: 'delete', wsId: ids.C }));
  assert.deepEqual(plain(await deletedOf(env)), ['C']);
  await ok(w.request({ type: 'undoDelete' }));
  assert.deepEqual(names(env), ['A', 'C']);
  // Ein zweites Rückgängig hat nichts mehr zu tun
  assert.equal(await ok(w.request({ type: 'undoDelete' })), null);
  assert.deepEqual(names(env), ['A', 'C']);

  await ok(w.request({ type: 'delete', wsId: ids.C }));
  await ok(w.request({ type: 'forgetDeleted' }));
  assert.equal(await deletedOf(env), null);
  assert.equal(b.local.data.deleted, undefined);
  assert.equal(await ok(w.request({ type: 'undoDelete' })), null);
  assert.deepEqual(names(env), ['A']);
});

test('Tab in einer Ablage aktivieren (z. B. über die Tab-Suche) wechselt das Hauptfenster dorthin', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  const before = tabIds(env);
  // Die Tab-Suche aktiviert den Tab und holt sein Fenster nach vorn
  const at = where(env, 'b3');
  assert.equal(at.stash, true);
  await b.chrome.tabs.update(at.tab.id, { active: true });
  await b.chrome.windows.update(at.win.id, { focused: true });
  await w.settle();
  assert.equal(shows(env, win), 'B');
  assert.equal(where(env, 'b3').win.id, win);
  assert.equal(where(env, 'b3').tab.active, true);
  assert.equal(b.windows.find((x) => x.id === win).focused, true, 'Hauptfenster ist nicht im Vordergrund');
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
  assert.deepEqual(tabIds(env), before, 'Tabs wurden neu angelegt statt verschoben');
});

// ---------------------------------------------------------------- Symbole (#296)

// Die eigenen Werte des Tabs (fake-browser.js), ohne die für alle Tabs ohne eigene
const ownIcon = (env, id) => env.b.findTab(id).t.action ?? {};
const iconCalls = (env, from) => env.b.calls.slice(from).filter((c) => c.name.startsWith('action.'));

// Entladene Tabs (etwa die Kopien geteilter Pins in Helium) bekommen ihr Symbol erst beim Laden (#389)
function assertIcons(env, windowId, name) {
  for (const t of env.b.windows.find((x) => x.id === windowId).tabs.filter((x) => !x.discarded)) {
    const a = ownIcon(env, t.id);
    assert.equal(a.title, `Workspace: ${name}`, `${t.url} trägt den falschen Titel`);
    assert.equal(a.icon?.label, name, `${t.url} trägt das falsche Symbol`);
    assert.equal(a.badge, '');
  }
}

test('Wechsel setzt Symbol, Titel und Plakette nur bei Tabs, die etwas anderes tragen (#296)', async () => {
  const env = await setup(SPEC);
  const { w, win, ids } = env;
  for (const name of ['B', 'A', 'B', 'C', 'A']) {
    const from = env.b.calls.length;
    await ok(w.request({ type: 'switch', windowId: win, wsId: ids[name] }));
    await w.settle();
    assertIcons(env, win, name);
    // Die geholten Tabs tragen ihr Symbol noch aus der Zeit vor der Ablage: neu gesetzt
    // werden nur die angehefteten Tabs, die beim Wechsel im Fenster bleiben
    const set = new Set(iconCalls(env, from).filter((c) => c.args[0].tabId !== undefined).map((c) => c.args[0].tabId));
    const pinned = env.b.windows.find((x) => x.id === win).tabs.filter((t) => t.pinned).map((t) => t.id);
    assert.deepEqual([...set].sort(), pinned.sort(), `Wechsel nach ${name} setzt mehr als die angehefteten Tabs`);
  }
  // Nichts geändert: kein Aufruf
  const from = env.b.calls.length;
  await w.eval('updateAllIcons()');
  assert.deepEqual(iconCalls(env, from), []);
});

test('Tab lädt in der Ablage eine Seite: nach dem Zurückwechseln trägt er wieder das Symbol (#296)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  // Chromium verwirft dabei die Werte des Tabs
  await b.chrome.tabs.update(where(env, 'a1').tab.id, { url: url('a9') });
  await w.settle();
  assert.deepEqual(ownIcon(env, where(env, 'a9').tab.id), {});
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  await w.settle();
  assertIcons(env, win, 'A');
});

test('Tab lädt im Hauptfenster eine Seite: Symbol wird danach neu gesetzt (#296)', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  await b.chrome.tabs.update(where(env, 'a2').tab.id, { url: url('a9') });
  await w.settle();
  assertIcons(env, win, 'A');
});

test('Umbenennen setzt alle Tabs neu, Neuladen der Erweiterung ebenso (#296)', async () => {
  const env = await setup(SPEC);
  const { b, win, ids } = env;
  await ok(env.w.request({ type: 'update', wsId: ids.A, patch: { name: 'X' } }));
  await env.w.settle();
  assertIcons(env, win, 'X');
  await b.reloadExtension().settle();
  assertIcons(env, win, 'X');
});

test('Tab in einen versteckten Workspace verschieben setzt kein Symbol, der Wechsel dorthin schon (#296)', async () => {
  const env = await setup(SPEC);
  const { w, win, ids } = env;
  const id = where(env, 'a1').tab.id;
  const from = env.b.calls.length;
  await ok(w.request({ type: 'moveTab', tabId: id, wsId: ids.B }));
  await w.settle();
  assert.deepEqual(iconCalls(env, from).filter((c) => c.args[0].tabId === id), []);
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await w.settle();
  assertIcons(env, win, 'B');
});

test('Tab in einen Workspace in einem anderen Fenster verschieben: er trägt dessen Symbol (#296)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const win2 = (await b.chrome.windows.create({ focused: true })).id;
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await ok(w.request({ type: 'moveTab', tabId: where(env, 'a1').tab.id, wsId: ids.B }));
  await w.settle();
  assert.equal(where(env, 'a1').win.id, win2);
  assertIcons(env, win2, 'B');
  assertIcons(env, win, 'A');
});

// Das Popup schließt erst mit der Antwort. Sie kommt, sobald die Tabs gewechselt sind, nicht
// erst nach Symbolen, Sicherung und Stummschalten; die laufen danach weiter (#297)
test('Popup: Die Antwort auf einen Wechsel wartet nicht auf die Sicherung (#297)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  const held = b.fail('storage.local.set', { hold: true, when: (o) => 'backup' in o && !b.session.data.pendingSwitch });
  let reply = null;
  w.send({ type: 'show', windowId: win, wsId: ids.B }).then((r) => (reply = r));
  await w.settle();
  assert.equal(held.hits, 1, 'die Sicherung wurde nicht geschrieben');
  assert.equal(reply?.ok, true, 'keine Antwort, solange die Sicherung aussteht');
  assert.equal(shows(env, win), 'B');
  assert.equal(b.session.data.snapshotDue, true, 'die ausstehende Sicherung ist nicht vermerkt');
  held.release();
  await w.settle();
  assert.equal(b.session.data.snapshotDue, undefined);
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
  assertIcons(env, win, 'B');
});

test('Popup: Ein gescheiterter Wechsel meldet weiter seinen Fehler (#297)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  b.fail('tabs.move', { times: Infinity });
  const r = await w.request({ type: 'show', windowId: win, wsId: ids.B });
  assert.equal(r.ok, false);
  assert.match(r.error, /tabs\.move gescheitert/);
  assert.equal(shows(env, win), 'A');
});

test('Popup: Endet der Service Worker nach der Antwort, holt der Abgleich die Sicherung nach (#297)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  b.fail('storage.local.set', { stop: true, when: (o) => 'backup' in o && !b.session.data.pendingSwitch });
  let reply = null;
  w.send({ type: 'show', windowId: win, wsId: ids.B }).then((r) => (reply = r));
  await w.settle();
  assert.equal(reply?.ok, true);
  assert.ok(w.dead, 'Testfehler: der Service Worker lief bis zur Sicherung durch');
  assert.deepEqual(b.local.data.backup[ids.B].shown, [], 'Testfehler: die Sicherung ist schon geschrieben');
  await b.startWorker(null).settle();
  const urls = (e) => e.map((x) => x.url);
  assert.deepEqual(urls(b.local.data.backup[ids.B].shown), SPEC.workspaces.B.map((x) => url(x.url ?? x)));
  assert.deepEqual(urls(b.local.data.backup[ids.A].stash), SPEC.workspaces.A.map((x) => url(x.url ?? x)));
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned });
});

test('Wechsel mit vielen Tabs: Menüs einmal danach angepasst, Sicherung nur einmal geschrieben (#299)', async () => {
  const many = (p) => Array.from({ length: 40 }, (_, i) => `${p}${i}`);
  const env = await setup({ workspaces: { A: many('a'), B: [...many('b'), { url: 'bg', group: 'Lesen' }] } });
  const { w, win, ids } = env;
  const count = (from, name, pred = () => true) => env.b.calls.slice(from).filter((c) => c.name === name && pred(c.args)).length;
  const backups = (from) => count(from, 'storage.local.set', ([items]) => 'backup' in items);
  // Wie Chromium: je verschobenem Tab ein Markieren und ein Verschieben im Fenster
  const perTab = env.b.during(
    'tabs.move',
    (tabIds, { windowId }) => {
      for (const id of [].concat(tabIds)) {
        env.b.fire('tabs.onHighlighted', { windowId, tabIds: [id] });
        env.b.fire('tabs.onMoved', id, { windowId, fromIndex: 0, toIndex: 0 });
      }
    },
    { times: Infinity },
  );
  for (const name of ['B', 'A']) {
    const from = env.b.calls.length;
    await ok(w.request({ type: 'switch', windowId: win, wsId: ids[name] }));
    await w.advance(5000);
    assert.equal(shows(env, win), name);
    assert.ok(count(from, 'tabs.query', ([q]) => q.highlighted) <= 1, 'Menüs je Tab abgefragt');
    // Titel, Gruppe und je Menü zum Verschieben der Eintrag des alten und des neuen Workspace (#393)
    assert.ok(count(from, 'contextMenus.update') <= 2 + 2 * 4, 'Menüs je Tab gesetzt');
    assert.ok(count(from, 'windows.getAll') < 10, 'Abbild je Tab aufgefrischt');
    assert.equal(backups(from), 1, 'Sicherung mehr als einmal geschrieben');
  }
  perTab.left = 0;
  // Mehrere Tab-Ereignisse über eine eigene Verschiebung verteilt frischen das Abbild erst an
  // ihrem Ende einmal auf. Endet sie ohne snapshot(), sichert die verzögerte Sicherung sie
  let from = env.b.calls.length;
  await w.eval('moving(async () => { for (let i = 0; i < 3; i++) { scheduleSnapshot(); await chrome.storage.session.get(); } })');
  assert.equal(count(from, 'windows.getAll'), 1);
  await w.advance(5000);
  assert.equal(backups(from), 1);
  // Der gesetzte Stand folgt dem aktiven Tab: in der Gruppe ist „Gruppe verschieben“ sichtbar
  const menus = () => env.b.calls.filter((c) => c.name === 'contextMenus.update' && c.args[0] === 'group').at(-1)?.args[1].visible;
  await env.b.chrome.tabs.update(where(env, 'a0').tab.id, { active: true });
  await w.advance(1000);
  assert.notEqual(menus(), true);
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await env.b.chrome.tabs.update(where(env, 'bg').tab.id, { active: true });
  await w.advance(1000);
  assert.equal(menus(), true);
  // Ändert sich nichts, wird nichts gesetzt
  from = env.b.calls.length;
  await w.eval('updateMenus()');
  assert.equal(count(from, 'contextMenus.update'), 0);
  // Ein Tab-Ereignis ohne eigene Verschiebung sichert weiterhin
  const before = env.b.calls.length;
  await env.b.chrome.tabs.move(where(env, 'b0').tab.id, { index: -1 });
  await w.advance(5000);
  assert.equal(backups(before), 1);
});

// Vermerke begonnener Aktionen: snapshot() und resumeSwitch() lesen sie in einem Zugriff je
// Speicher, nicht einzeln nacheinander (#305)
const MARKS = new Set(['pendingSwitch', 'pendingStash', 'pendingMove', 'pendingDelete', 'pendingFeed', 'discarding', 'pendingStart', 'pendingRetry']);
const markReads = (env, from) =>
  env.b.calls
    .slice(from)
    .filter((c) => /^storage\.(local|session)\.get$/.test(c.name) && [c.args[0]].flat().some((k) => MARKS.has(k)))
    .map((c) => c.name);

test('Sicherung und Aktionen lesen die Vermerke gebündelt (#305)', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  let from = b.calls.length;
  await b.chrome.tabs.update(where(env, 'a1').tab.id, { url: url('a9') });
  await w.settle();
  assert.deepEqual(markReads(env, from).sort(), ['storage.local.get', 'storage.session.get']);
  assert.equal(b.local.data.backup[ids.A].shown[0].url, url('a9'));
  // Ein Klick im Popup auf den gezeigten Workspace
  from = b.calls.length;
  await ok(w.request({ type: 'show', windowId: win, wsId: ids.A }));
  assert.deepEqual(markReads(env, from).sort(), ['storage.local.get', 'storage.session.get']);
});

// ---------------------------------------------------------------- Aktiver Tab zuerst (E1) & Fenstertausch (#306)

test('Aktiver Tab in der Mitte (ungruppiert und in einer Gruppe): exakte Tab-Reihenfolge bleibt erhalten', async () => {
  const ORDER_SPEC = {
    pinned: ['p1', 'p2'],
    workspaces: {
      A: ['a0', { url: 'a1', group: 'G1', color: 'blue' }, { url: 'a2', group: 'G1', color: 'blue' }, 'a3', { url: 'a4', group: 'G2', color: 'green', collapsed: true }, 'a5'],
      B: ['b0', { url: 'b1', group: 'H1', color: 'red' }, { url: 'b2', group: 'H1', color: 'red' }, 'b3', { url: 'b4', group: 'H2', color: 'yellow', collapsed: true }, 'b5'],
    },
  };
  const env = await setup(ORDER_SPEC);
  const { b, w, win, ids } = env;
  const orderOf = (id) => b.windows.find((x) => x.id === id).tabs.map((t) => t.url);
  // 1. Ungruppierter Tab in der Mitte von B (b3) aktiv
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await b.chrome.tabs.update(where(env, 'b3').tab.id, { active: true });
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  // 2. Gruppierter Tab in der Mitte von A (a2 in G1) aktiv
  await b.chrome.tabs.update(where(env, 'a2').tab.id, { active: true });
  await w.settle();

  // Wechsel zu B (b3 in der Mitte, H1 davor, H2 eingeklappt dahinter)
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  assert.equal(where(env, 'b3').tab.active, true);
  assert.deepEqual(orderOf(win), ['p1', 'p2', 'b0', 'b1', 'b2', 'b3', 'b4', 'b5'].map(url));
  check(env, { ...ORDER_SPEC.workspaces, pinned: ORDER_SPEC.pinned });

  // Zurück zu A (a2 in Gruppe G1, a0 davor, a3/G2/a5 dahinter)
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  assert.equal(where(env, 'a2').tab.active, true);
  assert.deepEqual(orderOf(win), ['p1', 'p2', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5'].map(url));
  check(env, { ...ORDER_SPEC.workspaces, pinned: ORDER_SPEC.pinned });
});

for (const sharedPins of [false, true]) {
  test(`Fenstertausch unter KWin Wayland (${sharedPins ? 'geteilte Pins / Helium' : 'Chrome-Pins'}): Dreiertausch, Reihenfolge, Symbole und schnelle Kürzel (#306)`, async () => {
    const many = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i}`);
    const SWAP_SPEC = {
      pinned: ['p1', 'p2'],
      workspaces: {
        A: ['a_first', { url: 'ag1', group: 'Mathe', color: 'blue' }, { url: 'ag2', group: 'Mathe', color: 'blue' }, ...many('a', 15)],
        B: ['b_first', { url: 'bg1', group: 'Lesen', color: 'red', collapsed: true }, { url: 'bg2', group: 'Lesen', color: 'red', collapsed: true }, ...many('b', 15)],
        C: ['c_first', ...many('c', 15)],
      },
    };
    const env = await setup(SWAP_SPEC, { sharedPins });
    const { b, w, ids } = env;
    b.enableKwin();
    await w.settle();
    const before = tabIds(env);
    const win0 = b.mains()[0].id;
    const stashB0 = b.windows.find((x) => b.stashOf(x) === ids.B).id;

    // A → B: Fenster tauschen, das alte B-Ablage-Fenster wird zum Hauptfenster
    await ok(w.request({ type: 'show', windowId: win0, wsId: ids.B }));
    await w.settle();
    const win1 = b.mains()[0].id;
    assert.equal(win1, stashB0, 'Zielablage wurde nicht zum Hauptfenster');
    assert.equal(shows(env, win1), 'B');
    assert.equal(b.windows.find((x) => x.id === win1).focused, true);
    assert.equal(b.windows.find((x) => x.id === win0).state, 'minimized');
    assertIcons(env, win1, 'B');
    check(env, { ...SWAP_SPEC.workspaces, pinned: SWAP_SPEC.pinned });
    assert.deepEqual(tabIds(env), before, 'Tabs wurden neu angelegt statt getauscht');

    // Schnelles Tastenkürzel mit veralteter Fenster-ID (win0) wird über swappedTo auf win1 umgeleitet
    b.fire('commands.onCommand', 'next-workspace', { id: where(env, 'b_first').tab.id, windowId: win0 });
    await w.settle();
    const win2 = b.mains()[0].id;
    assert.equal(shows(env, win2), 'C');
    check(env, { ...SWAP_SPEC.workspaces, pinned: SWAP_SPEC.pinned });

    // Zurück zum letzten Workspace (B) auch mit noch älterer ID win0
    b.fire('commands.onCommand', 'last-workspace', { id: where(env, 'c_first').tab.id, windowId: win0 });
    await w.settle();
    assert.equal(shows(env, b.mains()[0].id), 'B');
    check(env, { ...SWAP_SPEC.workspaces, pinned: SWAP_SPEC.pinned });
    assert.deepEqual(tabIds(env), before);
  });
}

test('Fenstertausch-Schranken: Vollbild, unfokussiert und <30 Tabs nutzen Pfad 2; fehlendes KWin löst Sicherheitsnetz aus (#306)', async () => {
  const many = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i}`);
  const env = await setup({ pinned: ['p1'], workspaces: { A: many('a', 16), B: many('b', 16) } });
  const { b, w, ids } = env;
  b.enableKwin();
  await w.settle();
  const win = b.mains()[0].id;

  // Vollbild: kein Fenstertausch, Fenster-ID bleibt gleich
  b.findWin(win).state = 'fullscreen';
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  assert.equal(b.mains()[0].id, win);
  assert.equal(shows(env, win), 'B');

  // Unfokussiert: kein Fenstertausch
  b.findWin(win).state = 'normal';
  b.findWin(win).focused = false;
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.A }));
  assert.equal(b.mains()[0].id, win);
  assert.equal(shows(env, win), 'A');

  // KWin während der Sitzung ausgefallen (kwinSwap noch true, aber KWin reagiert nicht):
  // Sicherheitsnetz blendet das Zielfenster ein und schaltet kwinSwap ab.
  b.findWin(win).focused = true;
  b.kwinSwap = false;
  await ok(w.request({ type: 'show', windowId: win, wsId: ids.B }));
  await w.advance(500);
  const newMain = b.mains()[0];
  assert.notEqual(newMain.id, win);
  assert.equal(newMain.state, 'normal');
  assert.equal(newMain.focused, true);
  assert.equal(b.findWin(win).state, 'minimized');
  assert.equal(b.session.data.kwinSwap, false, 'kwinSwap nach Ausfall nicht abgeschaltet');
  check(env, { A: many('a', 16), B: many('b', 16), pinned: ['p1'] });
});

test('kwinSwap wird nur bei Wayland, laufendem KWin-Skript und passender Version aktiviert (#306)', async () => {
  const env = await setup(SPEC);
  const { b, w } = env;
  const { version } = b.chrome.runtime.getManifest();
  b.nativeHost = (msg) =>
    msg.status ? { ok: true, loaded: true, keyKnown: true, version, session: 'x11' } : { ok: true, loaded: true, version, session: 'x11' };
  await ok(w.request({ type: 'kwinStatus' }));
  assert.equal(!!b.session.data.kwinSwap, false, 'unter X11 darf kwinSwap nicht an sein');

  b.nativeHost = (msg) =>
    msg.status ? { ok: true, loaded: true, keyKnown: true, version: '0.3.85', session: 'wayland' } : { ok: true };
  await ok(w.request({ type: 'kwinStatus' }));
  assert.equal(!!b.session.data.kwinSwap, false, 'bei altem KWin-Skript darf kwinSwap nicht an sein');

  b.nativeHost = (msg) =>
    msg.status ? { ok: true, loaded: true, keyKnown: true, version, session: 'wayland' } : { ok: true };
  await ok(w.request({ type: 'kwinStatus' }));
  assert.equal(b.session.data.kwinSwap, true, 'bei Wayland + aktuellem Skript muss kwinSwap an sein');

  // Fällt das Skript danach weg, schaltet kwinStatus kwinSwap wieder auf false
  b.nativeHost = (msg) =>
    msg.status ? { ok: true, loaded: false, keyKnown: true, version, session: 'wayland' } : { ok: true };
  await ok(w.request({ type: 'kwinStatus' }));
  assert.equal(b.session.data.kwinSwap, false, 'bei entladenem Skript muss kwinSwap wieder aus sein');

  // Nach Ausfall über das Sicherheitsnetz (kwinSwapDisabled) schaltet kwinStatus nicht wieder ein
  await w.eval('setSession({ kwinSwap: false, kwinSwapDisabled: true })');
  b.nativeHost = (msg) =>
    msg.status ? { ok: true, loaded: true, keyKnown: true, version, session: 'wayland' } : { ok: true };
  await ok(w.request({ type: 'kwinStatus' }));
  assert.equal(b.session.data.kwinSwap, false, 'nach Sicherheitsnetz-Ausfall darf kwinStatus kwinSwap nicht wieder aktivieren');
});

test('Gezielte Sicherung nach Wechsel bewahrt ungesicherte Änderungen in einem anderen Fenster (#306)', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2'], B: ['b1', 'b2'], C: ['c1', 'c2'] } });
  const { b, w, ids } = env;
  const win1 = b.mains()[0].id;
  // Zweites Hauptfenster mit Workspace C öffnen
  const win2 = (await b.chrome.windows.create({ url: url('c_live') })).id;
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.C }));
  await w.settle();

  // Änderung in Fenster 2 (C), bevor die verzögerte Sicherung läuft
  const cTab = where(env, 'c1').tab;
  await b.chrome.tabs.update(cTab.id, { url: url('c1_changed') });
  // Sofort Wechsel in Fenster 1 (A → B), während die Änderung in C noch ungesichert ist
  await ok(w.request({ type: 'switch', windowId: win1, wsId: ids.B }));
  const urlsC = b.local.data.backup[ids.C].shown.map((e) => e.url);
  assert.ok(urlsC.includes(url('c1_changed')), 'Änderung in anderem Fenster darf durch scopedSnapshot nicht verloren gehen');
});

test('Wayland-Tausch wiederholt sich auch ohne sofortiges minimized von Chrome und synchronisiert über onFocusChanged (#306)', async () => {
  const many = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i}`);
  const env = await setup({ workspaces: { A: many('a', 16), B: many('b', 16) } });
  const { b, w, ids } = env;
  b.enableKwin();
  await w.settle();
  const win0 = b.mains()[0].id;

  // Swap 1: A → B
  await ok(w.request({ type: 'show', windowId: win0, wsId: ids.B }));
  await w.settle();
  const win1 = b.mains()[0].id;
  assert.notEqual(win1, win0);

  // Wayland-Verhalten simulieren: Chrome meldet win0 weiter als 'normal' (aber unfokussiert)
  b.findWin(win0).state = 'normal';
  b.findWin(win0).focused = false;
  // Swap 2 (B → A) muss trotzdem wieder Pfad 1 (Fenstertausch zurück zu win0) nutzen
  await ok(w.send({ type: 'show', windowId: win1, wsId: ids.A }));
  // Direkt nach dem Tausch (vor Ablauf der 350 ms): Chrome meldet win1 auf Wayland noch 'normal',
  // onFocusChanged für win0 zieht den Zustand sofort auf 'minimized' nach.
  await w.advance(50);
  assert.equal(b.mains()[0].id, win0, 'Folgewechsel auf Wayland muss trotz state=normal wieder tauschen');
  b.findWin(win1).state = 'normal';
  b.findWin(win1).focused = false;
  b.fire('windows.onFocusChanged', win0);
  await w.settle();
  assert.equal(b.findWin(win1).state, 'minimized', 'onFocusChanged muss abgelegtes Fenster auf minimized ziehen');
});

test('swappedTo leitet Befehle nicht mehr um, wenn das frühere Fenster wieder Hauptfenster wird (#306)', async () => {
  const many = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i}`);
  const env = await setup({ workspaces: { A: many('a', 16), B: many('b', 16), C: many('c', 16) } });
  const { b, w, ids } = env;
  b.enableKwin();
  await w.settle();
  const win0 = b.mains()[0].id;

  // A → B: win0 wird Ablage, win1 wird Hauptfenster; swappedTo[win0] = win1
  await ok(w.request({ type: 'show', windowId: win0, wsId: ids.B }));
  await w.settle();
  const win1 = b.mains()[0].id;
  assert.equal(b.session.data.swappedTo[win0], win1);

  // win0 wird wieder ein normales Hauptfenster (z. B. nach reconcile / neuem Fenster mit gleicher ID)
  const stTab = b.findWin(win0).tabs.find((t) => t.url.startsWith('chrome-extension://'));
  await b.chrome.tabs.remove(stTab.id);
  b.findWin(win0).state = 'normal';
  await w.eval(`setSession({ windowWs: ${JSON.stringify({ ...b.session.data.windowWs, [win0]: ids.A })} })`);

  // Wechsel in win0 (A → C) muss win0 wechseln, nicht win1
  await ok(w.request({ type: 'switch', windowId: win0, wsId: ids.C }));
  await w.settle();
  assert.equal(shows(env, win0), 'C', 'win0 muss selbst gewechselt haben');
  assert.equal(shows(env, win1), 'B', 'win1 darf nicht durch altes swappedTo umgeschaltet werden');
});

test('Eigene Schreibzugriffe aktualisieren die Caches sofort, auch ohne vorheriges storage.onChanged (#306)', async () => {
  const many = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i}`);
  const env = await setup({ workspaces: { A: many('a', 16), B: many('b', 16), C: many('c', 16) } });
  const { b, w, ids } = env;
  b.enableKwin();
  await w.settle();
  const win0 = b.mains()[0].id;

  // storage.onChanged unterdrücken (wie in Chromium, wenn set() vor dem onChanged-IPC ankommt)
  const origFire = b.fire.bind(b);
  b.fire = (ev, ...a) => (ev === 'storage.onChanged' ? undefined : origFire(ev, ...a));
  try {
    const from = b.calls.length;
    await ok(w.request({ type: 'show', windowId: win0, wsId: ids.B }));
    await w.settle();
    const win1 = b.mains()[0].id;
    assert.notEqual(win1, win0);
    assert.equal(shows(env, win1), 'B');
    // Sofortiger Folgewechsel mit der alten ID win0 muss swappedTo + stashWins ohne onChanged kennen
    await ok(w.request({ type: 'show', windowId: win0, wsId: ids.C }));
    await w.settle();
    assert.equal(shows(env, b.mains()[0].id), 'C');
    assert.equal(b.calls.slice(from).filter((c) => c.name === 'windows.getAll').length, 0, 'Caches müssen ohne onChanged aktuell bleiben (kein scan-Fallback)');
  } finally {
    b.fire = origFire;
  }
});

test('Erneuter Versuch (retryFailed) legt gescheiterte Tabs auch nach Fenstertausch im neuen Hauptfenster an (#306)', async () => {
  const many = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i}`);
  const env = await setup({ workspaces: { A: many('a', 16), B: many('b', 16) } });
  const { b, w, ids } = env;
  b.enableKwin();
  await w.settle();
  const win0 = b.mains()[0].id;
  const stashB0 = b.windows.find((x) => b.stashOf(x) === ids.B).id;

  // Gescheiterten Tab in Workspace B vermerken
  const backup = structuredClone(b.local.data.backup);
  backup[ids.B].failed = [{ url: url('b_retry'), title: 'Retry' }];
  await b.chrome.storage.local.set({ backup });

  // retry aus win0 (zeigt A) muss per Fenstertausch zu B wechseln und b_retry im neuen Fenster anlegen
  await ok(w.request({ type: 'retry', windowId: win0, wsId: ids.B }));
  await w.settle();
  const newMain = b.mains()[0];
  assert.equal(newMain.id, stashB0, 'Fenstertausch muss das Ziel-Fenster zum Hauptfenster machen');
  assert.equal(shows(env, newMain.id), 'B');
  assert.ok(newMain.tabs.some((t) => t.url === url('b_retry')), 'gescheiterter Tab muss im neuen Hauptfenster angelegt sein');
  assert.equal(b.local.data.backup[ids.B].failed, undefined);
});

// Der Wechsel ist schon zu sehen, räumt aber noch auf: Das Fenster zeigt laut windowWs das Ziel,
// das Abbild muss dann auch dessen Tabs kennen
const savedUrls = (b, id) => ['shown', 'stash', 'later'].flatMap((k) => b.local.data.backup[id]?.[k] || []).map((e) => e.url).sort();
async function closeAtEnd({ b, w, ids }, win) {
  const f = b.during('tabGroups.query', () => b.closeWindowByX(win), { when: (q) => q.windowId === win });
  await ok(w.request({ type: 'show', windowId: win, wsId: ids.B }));
  await w.settle();
  assert.equal(f.hits, 1);
}

test('Letztes Fenster gleich nach dem Wechsel geschlossen: Jeder Workspace behält seine Tabs und Gruppen', async () => {
  const G = { group: 'Lesen', color: 'red' };
  const env = await setup({ workspaces: { A: ['a1', 'a2', 'a3'], B: ['b1', { url: 'b2', ...G }, { url: 'b3', ...G }] } });
  const { b, w, win, ids } = env;
  await w.settle();
  await closeAtEnd(env, win);
  assert.equal(b.windows.length, 0);
  assert.deepEqual([savedUrls(b, ids.A), savedUrls(b, ids.B)], [['a1', 'a2', 'a3'].map(url), ['b1', 'b2', 'b3'].map(url)]);
  assert.deepEqual(b.local.data.backup[ids.B].stash.map((e) => e.gt), [undefined, 'Lesen', 'Lesen']);
});

test('Eines von zwei Fenstern gleich nach dem Wechsel geschlossen: Rückgängig holt die Tabs des Ziels', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2', 'a3'], B: ['b1', 'b2', 'b3'], C: ['c1'] } });
  const { b, w, win, ids } = env;
  const win2 = (await b.chrome.windows.create({ focused: true })).id;
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.C }));
  await b.chrome.windows.update(win, { focused: true });
  await w.settle();
  await closeAtEnd(env, win);
  await ok(w.request({ type: 'undoDelete' }));
  assert.deepEqual([savedUrls(b, ids.A), savedUrls(b, ids.B)], [['a1', 'a2', 'a3'].map(url), ['b1', 'b2', 'b3'].map(url)]);
});

test('Letztes Fenster gleich nach einem Fenstertausch geschlossen: alle Ablagen gehen zu', async () => {
  const many = (p) => Array.from({ length: 16 }, (_, i) => `${p}${i}`);
  const { b, w, win, ids } = await setup({ workspaces: { A: many('a'), B: many('b') } });
  b.enableKwin();
  await w.settle();
  const f = b.during('tabGroups.query', () => b.closeWindowByX(b.mains()[0].id), { when: (q) => q.windowId !== undefined && b.mains()[0]?.id !== win });
  await ok(w.request({ type: 'show', windowId: win, wsId: ids.B }));
  await w.settle();
  assert.equal(f.hits, 1);
  assert.equal(b.windows.length, 0);
  assert.deepEqual([savedUrls(b, ids.A), savedUrls(b, ids.B)], [many('a').map(url).sort(), many('b').map(url).sort()]);
});

test('Tab verschieben und zugleich geschlossen: der Nachbar bleibt, wo er ist', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const { id } = where(env, 'a1').tab;
  await b.chrome.tabs.update(id, { active: true });
  await w.settle();
  const f = b.during('windows.getAll', () => b.removeTab(id));
  await ok(w.request({ type: 'moveTab', tabId: id, wsId: ids.B }));
  await w.settle();
  assert.equal(f.hits, 1);
  check(env, { ...SPEC.workspaces, pinned: SPEC.pinned, A: SPEC.workspaces.A.slice(1) });
});
