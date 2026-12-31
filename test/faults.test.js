'use strict';
// Gezielte API-Fehler und beendete Service Worker mitten in einem Ablauf: Danach muss der
// Bestand vollständig sein, die Sicherung darf nicht durch einen Zwischenstand ersetzt
// werden, und Wechsel, erneuter Versuch und Verwerfen müssen weiter funktionieren.

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, check, ok, url, where, shows, fillSession, NEWTAB } = require('./harness');

const SPEC = {
  pinned: ['p1'],
  workspaces: {
    A: ['a1', { url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }, 'a4'],
    B: [{ url: 'b1', group: 'Lesen', color: 'red' }, { url: 'b2', group: 'Lesen', color: 'red' }, 'b3'],
    C: ['c1'],
  },
};
const ALL = { ...SPEC.workspaces, pinned: SPEC.pinned };

const stashOf = (env, name) => env.b.windows.find((x) => env.b.stashOf(x) === env.ids[name]);
const backupJson = (env) => JSON.stringify(env.b.local.data.backup);

test('Alte Tabs lassen sich nicht in die Ablage schieben: Sicherung bleibt, Wechsel wird nachgeholt', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const stashA = stashOf(env, 'A').id;
  const saved = backupJson(env);
  // Die Tabs von B sind schon im Fenster, dann scheitert das Wegräumen von A
  b.fail('tabs.move', { when: (_, o) => o.windowId === stashA });
  const reply = w.send({ type: 'switch', windowId: win, wsId: ids.B });
  await w.advance(100); // vor dem erneuten Abgleich
  assert.equal((await reply).ok, false);
  assert.ok(b.session.data.pendingSwitch, 'unterbrochener Wechsel ist nicht vermerkt');
  assert.equal(where(env, 'b1').win.id, win);
  assert.equal(where(env, 'a1').win.id, win);
  // Ereignisse aus dem Zwischenstand dürfen die Sicherung nicht überschreiben
  await b.chrome.tabs.create({ windowId: win, url: url('x1'), active: false });
  await b.chrome.tabs.remove(where(env, 'x1').tab.id);
  await w.advance(500); // Snapshot nach 300 ms, erneuter Abgleich 800 ms nach dem Fehler
  assert.equal(backupJson(env), saved, 'Sicherung wurde mit einem Zwischenstand überschrieben');

  // Der Abgleich schließt den Wechsel ab
  await w.settle();
  assert.equal(shows(env, win), 'B');
  check(env, ALL);
  for (const name of ['C', 'A', 'B']) {
    await ok(w.request({ type: 'switch', windowId: win, wsId: ids[name] }));
    check(env, ALL);
  }
});

test('Ein neuer Wechsel vor dem Abgleich setzt den unterbrochenen erst fort', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const stashA = stashOf(env, 'A').id;
  b.fail('tabGroups.move', { when: (_, o) => o.windowId === stashA });
  const first = w.send({ type: 'switch', windowId: win, wsId: ids.B });
  await w.advance(10);
  assert.equal((await first).ok, false);
  const second = await w.request({ type: 'switch', windowId: win, wsId: ids.C });
  assert.equal(second.ok, true);
  assert.equal(shows(env, win), 'C');
  check(env, ALL);
});

test('Derselbe Wechsel erneut vor dem Abgleich: die Tabs zeigen das Symbol des Ziels', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const stashA = stashOf(env, 'A').id;
  b.fail('tabGroups.move', { when: (_, o) => o.windowId === stashA });
  const first = w.send({ type: 'switch', windowId: win, wsId: ids.B });
  await w.advance(10);
  assert.equal((await first).ok, false);
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await w.settle();
  assert.equal(shows(env, win), 'B');
  check(env, ALL);
  const title = (id) => b.calls.filter((c) => c.name === 'action.setTitle' && c.args[0].tabId === id).at(-1)?.args[0].title;
  for (const t of await b.chrome.tabs.query({ windowId: win })) assert.equal(title(t.id), 'Workspace: B');
});

test('Fehler beim Holen der Ziel-Tabs nach der ersten Gruppe: Wechsel wird zu Ende geführt', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const stashB = stashOf(env, 'B').id;
  // Gruppe „Lesen“ ist schon im Fenster, b3 hängt noch in der Ablage
  b.fail('tabs.move', { when: (_, o) => o.windowId === win });
  const from = b.calls.length;
  assert.equal((await w.request({ type: 'switch', windowId: win, wsId: ids.B })).ok, true);
  assert.equal(b.calls.slice(from).filter((c) => c.name === 'tabGroups.move' && c.args[1].windowId === win).length, 1);
  assert.equal(shows(env, win), 'B');
  // b3 wurde nachgeholt, die Ablage von B ist leer
  assert.equal(where(env, 'b3').win.id, win);
  assert.equal(stashOf(env, 'B').id, stashB);
  assert.equal(stashOf(env, 'B').tabs.length, 1);
  check(env, ALL);
});

test('Die Aufrufe zum Verschieben laufen gleichzeitig: Scheitern einer oder alle, bleibt kein Tab zurück', async () => {
  const group = (p, t) => ['1', '2'].map((n) => ({ url: `${p}${n}`, group: t, color: 'red' }));
  const items = (p) => [`${p}a`, ...group(`${p}g`, 'eins'), `${p}b`, ...group(`${p}h`, 'zwei'), `${p}c`, `${p}d`];
  const spec = { A: items('a'), B: items('b') };
  const order = ['p1', ...items('b').map((x) => x.url ?? x)].map(url);
  const make = async () => {
    const env = await setup({ pinned: ['p1'], workspaces: spec });
    // Der gezeigte Tab in der Mitte: Der Rest kommt davor und dahinter
    await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: env.ids.B }));
    await env.b.chrome.tabs.update(where(env, 'bb').tab.id, { active: true });
    await env.w.settle();
    await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: env.ids.A }));
    return env;
  };
  for (const name of ['tabs.move', 'tabGroups.move']) {
    for (const times of [1, 3]) {
      for (let after = 0; ; after++) {
        const env = await make();
        const { b, w, win, ids } = env;
        const f = b.fail(name, { after, times });
        await w.request({ type: 'switch', windowId: win, wsId: ids.B });
        await w.settle();
        if (!f.hits) {
          assert.ok(after >= 4, `Testfehler: nur ${after} × ${name}`);
          assert.deepEqual(b.findWin(win).tabs.map((t) => t.url), order);
          break;
        }
        check(env, { ...spec, pinned: ['p1'] });
        f.left = 0;
        for (const n of ['A', 'B']) await ok(w.request({ type: 'switch', windowId: win, wsId: ids[n] }));
        check(env, { ...spec, pinned: ['p1'] });
      }
    }
  }
  // Das Aufräumen nach einem Fehler beginnt erst, wenn kein Aufruf mehr unterwegs ist
  const { b, w, win, ids } = await make();
  b.fail('tabs.move', { when: (_, o) => o.windowId !== win });
  const held = b.fail('tabGroups.move', { hold: true, when: (_, o) => o.windowId !== win });
  w.send({ type: 'switch', windowId: win, wsId: ids.B });
  await w.settle();
  const n = b.calls.length;
  await w.settle();
  assert.equal(held.hits, 1);
  assert.equal(b.calls.length, n);
  assert.ok(b.local.data.pendingSwitch, 'aufgeräumt, während noch verschoben wird');
  held.release();
  await w.settle();
  assert.equal(b.local.data.pendingSwitch, undefined);
});

test('Fehler beim allerersten Schritt: nichts bewegt, Fehler wird gemeldet, später klappt es', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const saved = backupJson(env);
  b.fail('tabGroups.move');
  const r = await w.request({ type: 'switch', windowId: win, wsId: ids.B });
  assert.equal(r.ok, false);
  assert.match(r.error, /gescheitert/);
  assert.equal(shows(env, win), 'A');
  assert.equal(b.session.data.pendingSwitch, undefined);
  assert.equal(backupJson(env), saved);
  check(env, ALL);
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  check(env, ALL);
});

// Der Vermerk steht dann nur in storage.session. Bliebe er, hielte der nächste Abgleich einen
// danach geöffneten Tab für einen angekommenen des Ziels (#322)
test('Vermerk des Wechsels lässt sich nicht in storage.local schreiben: nichts bewegt, kein Vermerk bleibt', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  b.fail('storage.local.set', { when: (o) => 'pendingSwitch' in o });
  const r = await w.request({ type: 'switch', windowId: win, wsId: ids.B });
  assert.equal(r.ok, false);
  assert.equal(shows(env, win), 'A');
  assert.equal(b.session.data.pendingSwitch, undefined);
  assert.equal(b.local.data.pendingSwitch, undefined);
  await b.chrome.tabs.create({ windowId: win, url: url('x1'), active: false });
  await w.settle();
  assert.equal(shows(env, win), 'A');
  check(env, { ...ALL, A: [...SPEC.workspaces.A, 'x1'] });
});

test('Wiederholt scheiternder Abschluss wird im Hintergrund erneut versucht', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  const stashA = stashOf(env, 'A').id;
  const f = b.fail('tabs.move', { when: (_, o) => o.windowId === stashA, times: 4 });
  await w.request({ type: 'switch', windowId: win, wsId: ids.B });
  assert.equal(f.hits, 4);
  assert.equal(shows(env, win), 'B');
  check(env, ALL);
});

test('Service Worker endet mitten im Wechsel: der nächste Worker setzt ihn fort', async () => {
  for (const [api, target] of [
    ['tabs.move', 'stash'], // beim Wegräumen der alten Tabs
    ['tabs.move', 'main'], // beim Holen der Ziel-Tabs, nach der ersten Gruppe
    ['tabs.update', 'main'], // beim Aktivieren, alles schon geholt
  ]) {
    const env = await setup(SPEC);
    const { b, win, ids } = env;
    const stashA = stashOf(env, 'A').id;
    b.fail(api, { hang: true, when: (id, o) => (target === 'stash' ? o?.windowId === stashA : api === 'tabs.update' || o?.windowId === win) });
    const reply = env.w.send({ type: 'switch', windowId: win, wsId: ids.B });
    await env.w.settle();
    assert.ok(b.session.data.pendingSwitch, `${api}/${target}: kein unterbrochener Wechsel`);
    const w = b.startWorker(null);
    await w.settle();
    assert.equal(await Promise.race([reply.then(() => 'Antwort'), Promise.resolve('keine')]), 'keine');
    assert.equal(shows(env, win), 'B', `${api}/${target}`);
    check(env, ALL);
    await ok(w.request({ type: 'switch', windowId: win, wsId: ids.C }));
    check(env, ALL);
  }
});

// Start mit neuer Tab-Seite, damit B und C beim Wechseln aus der Sicherung kommen
async function fromBackup() {
  const env = await setup(SPEC);
  env.b.restart({ restore: 'none', keepPinned: true });
  env.b.startWorker('startup');
  await env.w.settle();
  check(env, ALL);
  return env;
}

test('Ein Tab lässt sich nicht wiederherstellen: wird aufbewahrt, erneut versucht und verworfen', async () => {
  const env = await fromBackup();
  const { b } = env;
  const main = b.mains()[0].id;
  const f = b.fail('tabs.create', { when: (o) => o.url === url('b2'), times: 2 });
  await ok(env.w.request({ type: 'switch', windowId: main, wsId: env.ids.B }));
  const failed = b.local.data.backup[env.ids.B].failed;
  assert.deepEqual(failed.map((e) => e.url), [url('b2')]);
  assert.equal(failed[0].gt, 'Lesen', 'Gruppenangaben des fehlgeschlagenen Tabs fehlen');
  const B = SPEC.workspaces.B.filter((e) => e.url !== 'b2');
  check(env, { ...ALL, B });
  const st = await ok(env.w.request({ type: 'state', windowId: main }));
  assert.equal(st.workspaces.find((x) => x.id === env.ids.B).failed, 1);

  // Erster erneuter Versuch scheitert wieder, der Eintrag bleibt
  await ok(env.w.request({ type: 'retry', windowId: main, wsId: env.ids.B }));
  assert.equal(b.local.data.backup[env.ids.B].failed.length, 1);
  // Wechsel funktionieren trotzdem, der Eintrag geht dabei nicht verloren
  await ok(env.w.request({ type: 'switch', windowId: main, wsId: env.ids.A }));
  check(env, { ...ALL, B });
  // Der zweite Versuch (aus einem anderen Workspace heraus) legt den Tab in seiner Gruppe an
  await ok(env.w.request({ type: 'retry', windowId: main, wsId: env.ids.B }));
  assert.equal(f.hits, 2);
  assert.equal(shows(env, main), 'B');
  assert.equal(b.local.data.backup[env.ids.B].failed?.length ?? 0, 0);
  check(env, ALL);

  // Verwerfen entfernt die Einträge
  const env2 = await fromBackup();
  env2.b.fail('tabs.create', { when: (o) => o.url === url('c1') });
  await ok(env2.w.request({ type: 'switch', windowId: env2.b.mains()[0].id, wsId: env2.ids.C }));
  assert.equal(env2.b.local.data.backup[env2.ids.C].failed.length, 1);
  await ok(env2.w.request({ type: 'dismiss', wsId: env2.ids.C }));
  assert.equal(env2.b.local.data.backup[env2.ids.C].failed, undefined);
  check(env2, { ...ALL, C: [] });
});

test('Plakette für fehlende Tabs: alle Tabs aktualisiert, Konfiguration und Sicherung je einmal gelesen', async () => {
  const env = await fromBackup();
  const { b } = env;
  const main = b.mains()[0].id;
  b.fail('tabs.create', { when: (o) => o.url === url('b2') });
  await ok(env.w.request({ type: 'switch', windowId: main, wsId: env.ids.B }));
  await env.w.settle();
  const from = b.calls.length;
  // Wie nach einem Neustart des Service Workers, sonst setzt er nur, was abweicht (#296)
  await env.w.eval('tabIconSet.clear(); failedCache = null; updateAllIcons()');
  const calls = b.calls.slice(from);
  const reads = (key) => calls.filter((c) => c.name === 'storage.local.get' && [c.args[0]].flat().includes(key)).length;
  assert.equal(reads('workspaces'), 1);
  assert.equal(reads('backup'), 1);
  const tabs = await b.chrome.tabs.query({ windowId: main });
  const set = (name) => new Map(calls.filter((c) => c.name === name).map((c) => [c.args[0].tabId, c.args[0]]));
  const badges = set('action.setBadgeText');
  const titles = set('action.setTitle');
  // Entladene Tabs setzt erst das Laden nach dem Aktivieren (#389)
  const loaded = tabs.filter((t) => !t.discarded);
  assert.ok(loaded.length && loaded.length < tabs.length, 'Testfehler: geladene und entladene Tabs erwartet');
  for (const t of loaded) {
    assert.equal(badges.get(t.id)?.text, '1');
    assert.equal(titles.get(t.id)?.title, 'Workspace: B – 1 Tab nicht wiederhergestellt');
  }
  for (const t of tabs.filter((x) => x.discarded)) assert.equal(titles.has(t.id), false, 'Symbol eines entladenen Tabs gesetzt');
  // Aktiviert lädt er und bekommt sie danach
  const d = tabs.find((t) => t.discarded);
  await b.chrome.tabs.update(d.id, { active: true });
  await env.w.settle();
  const now = (await b.chrome.tabs.query({ windowId: main })).find((t) => t.active);
  assert.equal(now.discarded, false);
  assert.equal(b.findTab(now.id).t.action?.badge, '1');
});

test('Fokuswechsel und Laden einer Seite lesen die Sicherung nur nach einer Änderung, Fokus ins selbe Fenster schreibt nichts (#304)', async () => {
  const env = await fromBackup();
  const { b } = env;
  const main = b.mains()[0].id;
  b.fail('tabs.create', { when: (o) => o.url === url('b2') });
  await ok(env.w.request({ type: 'switch', windowId: main, wsId: env.ids.B }));
  await env.w.settle();
  const since = (from) => b.calls.slice(from);
  const named = (calls, name) => calls.filter((c) => c.name === name);
  const readsBackup = (calls) => named(calls, 'storage.local.get').filter((c) => [c.args[0]].flat().includes('backup')).length;

  // Alt+Tab zurück ins selbe Fenster: nichts gespeichert, kein Symbol gesetzt
  let from = b.calls.length;
  b.fire('windows.onFocusChanged', main);
  await env.w.settle();
  let calls = since(from);
  assert.deepEqual([...named(calls, 'storage.local.set'), ...named(calls, 'storage.session.set')], []);
  assert.equal(named(calls, 'action.setIcon').length, 0);
  assert.equal(readsBackup(calls), 0);

  // Fertig geladene Seite: Plakette wieder gesetzt, ohne die Sicherung zu lesen
  const tab = b.findTab(b.tabsByUrl(url('b1'))[0].id).t;
  const badge = (calls) => named(calls, 'action.setBadgeText').filter((c) => c.args[0].tabId === tab.id).at(-1)?.args[0].text;
  from = b.calls.length;
  b.loaded(tab);
  await env.w.settle();
  calls = since(from);
  assert.equal(badge(calls), '1');
  assert.equal(readsBackup(calls), 0);

  // Nach dem Verwerfen gilt die neue Sicherung, auch für das nächste Laden
  await ok(env.w.request({ type: 'dismiss', wsId: env.ids.B }));
  from = b.calls.length;
  b.loaded(tab);
  await env.w.settle();
  calls = since(from);
  assert.equal(badge(calls), '');
  assert.equal(readsBackup(calls), 0);
});

test('Fokuswechsel während eines Wechsels: lastWs steht danach auf dem neuen Workspace (#304)', async () => {
  const env = await setup(SPEC);
  const { b, win, ids } = env;
  await env.w.settle();
  const from = b.calls.length;
  // Mitten im Wechsel, während windowWs noch den alten Workspace nennt
  b.during('tabs.move', () => b.fire('windows.onFocusChanged', win));
  await ok(env.w.request({ type: 'switch', windowId: win, wsId: ids.B }));
  await env.w.settle();
  // Nicht zwischendurch auf den alten zurückgesetzt, auch nicht für das globale Symbol
  assert.deepEqual(b.calls.slice(from).filter((c) => c.name === 'storage.local.set' && c.args[0].lastWs === ids.A), []);
  assert.equal(b.local.data.lastWs, ids.B);
  assert.equal(b.session.data.windowWs[win], ids.B);
});

// So meldet der Browser, dass gerade ein Tab gezogen wird
const DRAGGING = 'Tabs cannot be edited right now (user may be dragging a tab).';

test('Während ein Tab gezogen wird: Anlegen und Gruppieren werden kurz darauf wiederholt', async () => {
  const env = await fromBackup();
  const { b } = env;
  const main = b.mains()[0].id;
  const create = b.fail('tabs.create', { when: (o) => o.url === url('b2'), times: 3, message: DRAGGING });
  const group = b.fail('tabs.group', { times: 2, message: DRAGGING });
  await ok(env.w.request({ type: 'switch', windowId: main, wsId: env.ids.B }));
  assert.equal(create.hits, 3);
  assert.equal(group.hits, 2);
  assert.equal(b.local.data.backup[env.ids.B].failed, undefined, 'Tab wurde trotz Wiederholung aufgegeben');
  check(env, ALL);
});

test('Dauert das Ziehen zu lange, wird der Tab aufbewahrt statt verworfen', async () => {
  const env = await fromBackup();
  const { b } = env;
  const main = b.mains()[0].id;
  b.fail('tabs.create', { when: (o) => o.url === url('c1'), times: Infinity, message: DRAGGING });
  await ok(env.w.request({ type: 'switch', windowId: main, wsId: env.ids.C }));
  assert.deepEqual(b.local.data.backup[env.ids.C].failed.map((e) => e.url), [url('c1')]);
  check(env, { ...ALL, C: [] });
});

test('Eine Gruppe lässt sich nicht anlegen: Tabs werden aufbewahrt und als Gruppe nachgeholt', async () => {
  const env = await fromBackup();
  const { b } = env;
  const main = b.mains()[0].id;
  b.fail('tabs.group');
  await ok(env.w.request({ type: 'switch', windowId: main, wsId: env.ids.B }));
  const failed = b.local.data.backup[env.ids.B].failed;
  assert.deepEqual(failed.map((e) => e.url).sort(), [url('b1'), url('b2')]);
  check(env, { ...ALL, B: ['b3'] });
  await ok(env.w.request({ type: 'retry', windowId: main, wsId: env.ids.B }));
  check(env, ALL);
});

// Endet der Worker, nachdem b1 angelegt ist, legt der nächste b2 und b3 an. Mit
// api = 'tabGroups.update' endet er erst, wenn alle Tabs da sind und die Gruppe noch
// ohne Titel und Farbe ist. reload: statt eines neuen Workers lädt die Erweiterung neu,
// storage.session ist dann leer (#269).
async function killedWhileRestoring(api = 'tabs.create', reload = false) {
  const env = await fromBackup();
  const { b } = env;
  const main = b.mains()[0].id;
  if (api === 'tabs.create') b.fail(api, { hang: true, after: 1, when: (o) => o.windowId === main });
  else b.fail(api, { hang: true });
  env.w.send({ type: 'switch', windowId: main, wsId: env.ids.B });
  await env.w.settle();
  assert.equal(b.session.data.pendingSwitch?.restoring, true);
  const w = reload ? b.reloadExtension() : b.startWorker(null);
  await w.settle();
  assert.equal(shows(env, main), 'B');
  return { env, main, w };
}

test('Service Worker endet beim Anlegen aus der Sicherung: der Rest wird ohne Doppel ergänzt', async () => {
  const { env, main, w } = await killedWhileRestoring();
  check(env, ALL, { groups: false });
  await ok(w.request({ type: 'switch', windowId: main, wsId: env.ids.A }));
  check(env, ALL, { groups: false });
});

test('Service Worker endet beim Anlegen aus der Sicherung: die Gruppe bleibt ganz', async () => {
  for (const api of ['tabs.create', 'tabGroups.update']) {
    const { env, main, w } = await killedWhileRestoring(api);
    check(env, ALL);
    await ok(w.request({ type: 'switch', windowId: main, wsId: env.ids.A }));
    check(env, ALL);
  }
});

test('Erweiterung lädt beim Anlegen aus der Sicherung neu: die angelegten Tabs gehören zum Ziel (#269)', async () => {
  for (const api of ['tabs.create', 'tabGroups.update']) {
    const { env, main, w } = await killedWhileRestoring(api, true);
    check(env, ALL);
    await ok(w.request({ type: 'switch', windowId: main, wsId: env.ids.A }));
    check(env, ALL);
  }
});

test('Erweiterung lädt neu, während die alten Tabs in die neue Ablage gehen: eine Ablage mit allen (#269)', async () => {
  const env = await fromBackup();
  const { b } = env;
  const main = b.mains()[0].id;
  // a1 ist schon in der neuen Ablage von A, die Gruppe mit a2 und a3 noch nicht
  b.fail('tabGroups.move', { hang: true, when: (_, o) => o.windowId !== main });
  env.w.send({ type: 'switch', windowId: main, wsId: env.ids.B });
  await env.w.settle();
  const w = b.reloadExtension();
  await w.settle();
  assert.equal(shows(env, main), 'B');
  assert.deepEqual(b.mains().map((x) => x.id), [main], 'die angefangene Ablage ist ein Hauptfenster geworden');
  check(env, ALL);
  await ok(w.request({ type: 'switch', windowId: main, wsId: env.ids.A }));
  check(env, ALL);
});

test('Service Worker endet beim Anlegen aus der Sicherung nach einem gescheiterten Tab: Zuordnung bleibt richtig (#148)', async () => {
  for (const moveFails of [false, true]) {
    const env = await fromBackup();
    const { b } = env;
    const main = b.mains()[0].id;
    // b1 scheitert, b2 entsteht, der Worker endet vor b3
    b.fail('tabs.create', { when: (o) => o.url === url('b1') });
    b.fail('tabs.create', { hang: true, when: (o) => o.url === url('b3') });
    env.w.send({ type: 'switch', windowId: main, wsId: env.ids.B });
    await env.w.settle();
    assert.equal(b.session.data.pendingSwitch?.restoring, true);
    // Scheitert danach das Wegräumen der alten Tabs, setzt ein weiterer Versuch den
    // Wechsel fort, nachdem b1 schon aus der Liste der Sicherung entfernt ist
    if (moveFails) b.fail('tabs.move', { when: (_, o) => o.windowId !== main });
    const w = b.startWorker(null);
    await w.settle();
    await checkResumed148(env, main, w);
  }
});

async function checkResumed148(env, main, w) {
  const { b } = env;
  assert.equal(shows(env, main), 'B');
  const failed = b.local.data.backup[env.ids.B].failed;
  assert.deepEqual(failed?.map((e) => e.url), [url('b1')], 'gescheiterter Tab fehlt in der Sicherung');
  assert.deepEqual(failed[0].gs, [url('b2')]);
  check(env, { ...ALL, B: SPEC.workspaces.B.slice(1) });
  // Erneuter Versuch holt b1 in die Gruppe von b2
  await ok(w.request({ type: 'retry', windowId: main, wsId: env.ids.B }));
  assert.equal(b.local.data.backup[env.ids.B].failed?.length ?? 0, 0);
  check(env, ALL);
}

// Der Service Worker endet während „Erneut versuchen“, nachdem schon Tabs angelegt sind: Der
// nächste Worker ordnet sie den Einträgen zu, statt sie noch einmal anzulegen (#186)
async function killedWhileRetrying(env, ws, hang) {
  const { b } = env;
  const main = b.mains()[0].id;
  hang();
  env.w.send({ type: 'retry', windowId: main, wsId: env.ids[ws] });
  await env.w.settle();
  const w = b.startWorker(null);
  await w.settle();
  return { main, w };
}

test('Service Worker endet beim erneuten Versuch: kein Tab doppelt, die Gruppe bleibt ganz (#186)', async () => {
  // Mit tabs.create endet er, nachdem b1 angelegt ist, mit tabGroups.update, wenn beide da sind
  for (const api of ['tabs.create', 'tabGroups.update']) {
    const env = await fromBackup();
    const { b } = env;
    b.fail('tabs.group');
    await ok(env.w.request({ type: 'switch', windowId: b.mains()[0].id, wsId: env.ids.B }));
    check(env, { ...ALL, B: ['b3'] });
    const { main, w } = await killedWhileRetrying(env, 'B', () => b.fail(api, { hang: true, ...(api === 'tabs.create' && { after: 1 }) }));
    assert.equal(b.local.data.backup[env.ids.B].failed?.length ?? 0, 0, api);
    check(env, ALL);
    await ok(w.request({ type: 'retry', windowId: main, wsId: env.ids.B }));
    check(env, ALL);
  }
});

test('Service Worker endet beim erneuten Versuch nach einem wieder gescheiterten Tab: Zuordnung bleibt richtig (#186)', async () => {
  const env = await fromBackup();
  const { b } = env;
  // b3 scheitert, die Gruppe von b1 und b2 auch: failed ist [b3, b1, b2]
  b.fail('tabs.create', { when: (o) => o.url === url('b3'), times: 2 });
  b.fail('tabs.group');
  await ok(env.w.request({ type: 'switch', windowId: b.mains()[0].id, wsId: env.ids.B }));
  assert.deepEqual(b.local.data.backup[env.ids.B].failed.map((e) => e.url), [url('b3'), url('b1'), url('b2')]);
  // b3 scheitert erneut, b1 entsteht, der Worker endet vor b2
  const { main, w } = await killedWhileRetrying(env, 'B', () => b.fail('tabs.create', { hang: true, when: (o) => o.url === url('b2') }));
  assert.deepEqual(b.local.data.backup[env.ids.B].failed?.map((e) => e.url), [url('b3')]);
  check(env, { ...ALL, B: SPEC.workspaces.B.slice(0, 2) });
  await ok(w.request({ type: 'retry', windowId: main, wsId: env.ids.B }));
  assert.equal(b.local.data.backup[env.ids.B].failed?.length ?? 0, 0);
  check(env, ALL);
});

// Neun gescheiterte Tabs erneut versuchen, während keiner fertig lädt: sechs entstehen, drei
// werden zurückgestellt. stop lässt das Speichern scheitern oder beendet den Worker an der
// Stelle, an der vor #242 die zurückgestellten nur im Arbeitsspeicher standen.
async function retryDeferred(stop) {
  const nine = Array.from({ length: 9 }, (_, i) => `n${i + 1}`);
  const spec = { pinned: ['p1'], workspaces: { A: ['a1'], N: nine } };
  const env = await setup(spec);
  const { b } = env;
  b.restart({ restore: 'none', keepPinned: true });
  b.startWorker('startup');
  await env.w.settle();
  const main = b.mains()[0].id;
  b.fail('tabs.create', { when: (o) => nine.map(url).includes(o.url), times: 9 });
  await ok(env.w.request({ type: 'switch', windowId: main, wsId: env.ids.N }));
  assert.equal(b.local.data.backup[env.ids.N].failed.length, 9);
  b.holdLoads = true;
  const f = stop(env);
  env.w.send({ type: 'retry', windowId: main, wsId: env.ids.N });
  await env.w.advance(100);
  assert.equal(f.hits, 1, 'Speichern bzw. Ende des Workers nicht erreicht');
  const made = b.mains()[0].tabs.filter((t) => nine.map(url).includes(t.url)).map((t) => t.url);
  assert.deepEqual(made, nine.slice(0, 6).map(url), 'nicht sechs Tabs angelegt');
  const w = b.startWorker(null);
  await w.settle();
  const file = await ok(w.request({ type: 'export' }));
  const exported = file.workspaces.find((x) => x.name === 'N').tabs.map((t) => t.url).filter((u) => u !== NEWTAB);
  assert.deepEqual([...exported], nine.map(url), 'Export unvollständig');
  b.releaseLoads();
  await w.settle();
  check(env, { ...spec.workspaces, pinned: spec.pinned });
}

test('Speichern scheitert beim erneuten Versuch mit zurückgestellten Tabs: keiner geht verloren (#242)', async () => {
  await retryDeferred(({ b }) => b.fail('storage.local.set', { when: (o) => o.backup && o.pendingFeed === null }));
});

test('Service Worker endet beim erneuten Versuch mit zurückgestellten Tabs: keiner geht verloren (#242)', async () => {
  await retryDeferred(({ b }) => b.during('storage.local.remove', () => b.worker.kill(), { when: (k) => k === 'pendingFeed' }));
});

test('Scheiternder Speicherzugriff beim Sichern hinterlässt keine halbe Sicherung', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  const saved = backupJson(env);
  b.fail('storage.local.set', { when: (o) => 'backupWindows' in o });
  await b.chrome.tabs.create({ windowId: win, url: url('a5'), active: false });
  await w.settle();
  assert.equal(backupJson(env), saved);
  // Die nächste Änderung sichert wieder vollständig
  await b.chrome.tabs.create({ windowId: win, url: url('a6'), active: false });
  await w.settle();
  check(env, { ...ALL, A: [...SPEC.workspaces.A, 'a5', 'a6'] });
});

test('Scheitert das Speichern der Sicherung, meldet das Popup es, bis es wieder gelingt', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  const saved = backupJson(env);
  const quota = b.fail('storage.local.set', {
    when: (items) => 'backupPinned' in items,
    times: Infinity,
    message: 'Resource::kQuotaBytes quota exceeded',
  });
  await b.chrome.tabs.create({ windowId: win, url: url('x1'), active: false });
  await w.settle();
  assert.ok(quota.hits > 0, 'Sicherung wurde nicht versucht');
  assert.equal(backupJson(env), saved);
  const { backupError } = await ok(w.request({ type: 'state', windowId: win }));
  assert.match(backupError?.message || '', /quota exceeded/);
  const since = backupError.since;

  // Weitere Fehlschläge behalten den Zeitpunkt des ersten
  await w.advance(5000);
  await b.chrome.tabs.create({ windowId: win, url: url('x2'), active: false });
  await w.settle();
  assert.equal((await ok(w.request({ type: 'state', windowId: win }))).backupError?.since, since);

  quota.left = 0;
  await b.chrome.tabs.create({ windowId: win, url: url('x3'), active: false });
  await w.settle();
  assert.equal((await ok(w.request({ type: 'state', windowId: win }))).backupError, null);
  assert.match(backupJson(env), /x1\.test.*x2\.test.*x3\.test/);
});

test('Speicher: bei 10 MB kein Hinweis, bei 1 MB (Chrome vor 112) einer, auch ohne getBytesInUse', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  const storage = async () => (await ok(w.request({ type: 'state', windowId: win }))).storage;
  let st = await storage();
  assert.deepEqual([st.quota, st.tight, st.full], [10 * 1024 * 1024, false, false]);
  assert.equal(st.used, b.session.bytes());

  b.sessionQuota = 1024 * 1024;
  st = await storage();
  assert.deepEqual([st.quota, st.tight, st.full], [1024 * 1024, true, false]);
  assert.ok(st.used > 0);

  // Browser ohne storage.session.getBytesInUse: geschätzt wie Chromium
  b.sessionBytesInUse = false;
  st = await storage();
  assert.equal(st.used, b.session.bytes());
  assert.equal(st.full, false);
});

test('Speicher ab 98 % voll: Popup und Plakette warnen, bis wieder Platz ist', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  b.sessionQuota = 1024 * 1024;
  const badges = async () => {
    const tabs = await b.chrome.tabs.query({ windowId: win });
    const last = (name, id) => b.calls.filter((c) => c.name === name && c.args[0].tabId === id).at(-1)?.args[0];
    return tabs.map((t) => [last('action.setBadgeText', t.id)?.text, last('action.setTitle', t.id)?.title]);
  };

  fillSession(b, 0.975);
  await b.chrome.tabs.create({ windowId: win, url: url('x1'), active: false });
  await w.settle();
  assert.equal((await ok(w.request({ type: 'state', windowId: win }))).storage.full, false, 'warnt schon unter 98 %');
  for (const [text] of await badges()) assert.equal(text, '');

  fillSession(b, 0.985);
  await b.chrome.tabs.create({ windowId: win, url: url('x2'), active: false });
  await w.settle();
  const st = (await ok(w.request({ type: 'state', windowId: win }))).storage;
  assert.equal(st.full, true);
  assert.equal(Math.floor((st.used / st.quota) * 100), 98);
  for (const [text, title] of await badges()) {
    assert.equal(text, '!');
    assert.equal(title, 'Workspace: A\nSpeicher der Erweiterung fast voll, Tabs werden bald nicht mehr gesichert');
  }

  // Wieder Platz: Plakette verschwindet nach der nächsten Sicherung
  delete b.session.data.filler;
  await b.chrome.tabs.create({ windowId: win, url: url('x3'), active: false });
  await w.settle();
  for (const [text, title] of await badges()) {
    assert.equal(text, '');
    assert.equal(title, 'Workspace: A');
  }
  assert.equal((await ok(w.request({ type: 'state', windowId: win }))).storage.full, false);
});

test('Ablage lässt sich beim Löschen nicht schließen: Workspace bleibt, kein „Wiederhergestellt“', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const stashC = stashOf(env, 'C').id;
  const saved = backupJson(env);
  b.fail('windows.remove', { when: (id) => id === stashC, message: 'Fenster gescheitert (Test)' });
  const reply = await w.request({ type: 'delete', wsId: ids.C });
  assert.equal(reply.ok, false, 'Fehler beim Schließen der Ablage wurde verschluckt');
  assert.deepEqual(b.local.data.workspaces.map((x) => x.name), ['A', 'B', 'C']);
  assert.equal(backupJson(env), saved);
  // Rückgängig böte sonst einen Workspace an, den es noch gibt
  assert.equal(b.local.data.deleted, undefined);
  check(env, ALL);
  // Ein erneuter Versuch löscht den Workspace
  await ok(w.request({ type: 'delete', wsId: ids.C }));
  assert.deepEqual(b.local.data.workspaces.map((x) => x.name), ['A', 'B']);
  delete env.ids.C;
  check(env, { A: SPEC.workspaces.A, B: SPEC.workspaces.B, pinned: SPEC.pinned });
});

test('Scheitert beim Löschen das Aufbewahren für Rückgängig, bleiben auch ungesicherte Tabs erhalten (#80)', async () => {
  const env = await setup(SPEC);
  const { b, w, ids, win } = env;
  // Ohne abzuwarten: Die verzögerte Sicherung kennt c2 noch nicht
  await b.chrome.tabs.create({ windowId: stashOf(env, 'C').id, url: url('c2'), active: false });
  b.fail('storage.local.set', { when: (items) => 'deleted' in items, message: 'Speichern gescheitert (Test)' });
  const reply = await w.request({ type: 'delete', wsId: ids.C });
  assert.equal(reply.ok, false);
  assert.deepEqual(b.local.data.workspaces.map((x) => x.name), ['A', 'B', 'C']);
  const expected = { ...ALL, C: ['c1', 'c2'] };
  check(env, expected);
  await ok(w.request({ type: 'switch', windowId: win, wsId: ids.C }));
  check(env, expected);
});

test('Während ein Tab gezogen wird: Schließen der Ablage beim Löschen wird wiederholt', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const remove = b.fail('windows.remove', { times: 3, message: DRAGGING });
  await ok(w.request({ type: 'delete', wsId: ids.C }));
  assert.equal(remove.hits, 3);
  assert.deepEqual(b.local.data.workspaces.map((x) => x.name), ['A', 'B']);
  delete env.ids.C;
  check(env, { A: SPEC.workspaces.A, B: SPEC.workspaces.B, pinned: SPEC.pinned });
});

test('Ist die Ablage beim Löschen schon geschlossen, gilt das als Erfolg', async () => {
  const env = await setup(SPEC);
  const { b, w, ids } = env;
  const stashC = stashOf(env, 'C').id;
  b.during('windows.remove', (id) => b.removeWindow(id), { when: (id) => id === stashC });
  await ok(w.request({ type: 'delete', wsId: ids.C }));
  assert.deepEqual(b.local.data.workspaces.map((x) => x.name), ['A', 'B']);
  delete env.ids.C;
  check(env, { A: SPEC.workspaces.A, B: SPEC.workspaces.B, pinned: SPEC.pinned });
});

// Scheitert beim Schließen des letzten Fensters die nachgeholte Sicherung, gingen mit den
// Ablagen auch Tab-Änderungen seit der letzten Sicherung verloren (hier b3 → b4).
test('Sicherung scheitert beim Schließen des letzten Fensters: Ablagen bleiben offen und sichtbar', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  const nav = { url: url('b4') };
  await b.chrome.tabs.update(where(env, 'b3').tab.id, nav);
  await w.advance(10);
  const set = b.fail('storage.local.set');
  await b.closeWindowByX(win);
  await w.settle();
  assert.equal(set.hits, 1, 'Sicherung beim Schließen wurde nicht versucht');
  for (const name of ['B', 'C']) {
    const page = stashOf(env, name)?.tabs[0];
    assert.ok(page, `Ablage von ${name} wurde geschlossen`);
    // Ohne Schlüssel im Titel (stash.js) zeigt das KWin-Skript das Fenster wieder
    assert.equal(page.url, `${b.origin}stash.html?shown#${ids[name]}`, `Ablage von ${name} ist nicht sichtbar gemacht`);
  }
  assert.equal(where(env, 'b4').stash, true);

  // Nach dem Neustart sind die Ablagen wieder versteckt, b4 ist noch da
  b.restart();
  await b.startWorker('startup').settle();
  b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && (c.args[1]?.url === nav.url || c.args[1]?.url?.startsWith(`${b.origin}stash.html`))));
  check(env, { ...ALL, B: [...SPEC.workspaces.B.slice(0, 2), 'b4'] });
  for (const name of ['B', 'C']) assert.equal(stashOf(env, name).tabs[0].url, `${b.origin}stash.html#${ids[name]}`);
});

// Ein danach laufender Abgleich, ob schon geplant oder beim Neustart des Service Workers,
// baute sonst aus der veralteten Sicherung ein Hauptfenster und versteckte die Ablagen
// wieder (#290). Erst ein neues Fenster tut das, mit dem Workspace des geschlossenen.
test('Sicherung scheitert beim Schließen des letzten Fensters: ein späterer Abgleich lässt die Ablagen sichtbar', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  const nav = { url: url('b4') };
  await b.chrome.tabs.update(where(env, 'b3').tab.id, nav);
  await w.advance(10);
  const set = b.fail('storage.local.set', { times: Infinity });
  await b.closeWindowByX(win);
  await w.settle();
  assert.equal(set.hits, 1, 'Sicherung beim Schließen wurde nicht versucht');
  const shown = () => {
    assert.equal(b.windows.length, 3, 'Hauptfenster aus der Sicherung aufgebaut');
    for (const name of ['A', 'B', 'C']) assert.equal(stashOf(env, name)?.tabs[0].url, `${b.origin}stash.html?shown#${ids[name]}`, `Ablage von ${name} ist wieder versteckt`);
  };
  // Eine sichtbar gemachte Ablage geöffnet: der Abgleich minimiert sie nicht wieder
  stashOf(env, 'B').state = 'normal';
  w.eval('scheduleReconcile()');
  await w.settle();
  shown();
  assert.equal(stashOf(env, 'B').state, 'normal', 'geöffnete Ablage wieder minimiert');
  // Der Service Worker endet und startet wieder, das Speichern scheitert weiter
  await b.startWorker(null).settle();
  shown();

  // Ein neues Fenster zeigt den Workspace des geschlossenen, die Ablagen sind wieder versteckt.
  // Das gilt auch, wenn lastWs mit dem Speichern nicht mehr nachkam und das Speichern beim
  // Öffnen weiter scheitert.
  b.local.data.lastWs = ids.B;
  const main = (await b.chrome.windows.create({ focused: true })).id;
  await b.worker.settle();
  assert.equal(shows(env, main), 'A');
  assert.equal(b.session.data.pendingStart, undefined, 'Aufbau im neuen Fenster nicht abgeschlossen');
  // Die nächste Änderung sichert wieder
  set.left = 0;
  b.worker.eval('scheduleSnapshot()');
  await b.worker.settle();
  b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && (c.args[1]?.url === nav.url || c.args[1]?.url?.startsWith(`${b.origin}stash.html`))));
  check(env, { ...ALL, B: [...SPEC.workspaces.B.slice(0, 2), 'b4'] });
  for (const name of ['A', 'B', 'C']) assert.equal(stashOf(env, name)?.tabs[0].url ?? `${b.origin}stash.html#${ids[name]}`, `${b.origin}stash.html#${ids[name]}`);
  assert.equal(b.session.data.keepShown, undefined);
});

// Kurz nach dem Browserstart ergänzt der Abgleich verlorene Tabs aus der Sicherung. Die Tabs
// des geschlossenen Fensters kämen dabei in seine Ablage und mit dem neuen Fenster doppelt.
test('Sicherung scheitert beim Schließen kurz nach dem Browserstart: das neue Fenster bekommt die Tabs nur einmal', async () => {
  const env = await setup(SPEC);
  const { b, ids } = env;
  b.restart();
  await b.startWorker('startup').settle();
  const win = b.windows.find((x) => !b.stashOf(x)).id;
  const set = b.fail('storage.local.set', { times: Infinity });
  await b.chrome.tabs.update(where(env, 'a4').tab.id, { url: url('a5') });
  await b.worker.advance(10);
  await b.closeWindowByX(win);
  b.worker.eval('scheduleReconcile()');
  await b.worker.settle();
  assert.equal(b.windows.length, 3, 'Hauptfenster aus der Sicherung aufgebaut');
  assert.deepEqual(stashOf(env, 'A').tabs.map((t) => t.url), [`${b.origin}stash.html?shown#${ids.A}`], 'Tabs von A in seiner Ablage ergänzt');

  set.left = 0;
  const main = (await b.chrome.windows.create({ focused: true })).id;
  await b.worker.settle();
  assert.equal(shows(env, main), 'A');
  b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && (c.args[1]?.url === url('a5') || c.args[1]?.url?.startsWith(`${b.origin}stash.html`))));
  check(env, ALL);
});

// Die Zähler der Änderungen leben nur im Service Worker. Nach seinem Neustart zeigt nur noch
// backupError in storage.session, dass die Sicherung veraltet ist (#343).
test('Sicherung scheitert, der Service Worker startet neu, dann wird das letzte Fenster geschlossen: Ablagen bleiben offen', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  const set = b.fail('storage.local.set', { times: Infinity });
  const nav = { url: url('b4') };
  await b.chrome.tabs.update(where(env, 'b3').tab.id, nav);
  await w.advance(30000);
  assert.ok(b.session.data.backupError, 'verzögerte Sicherung nicht gescheitert');
  // Der neue Service Worker hat noch kein Abbild des Fensters: Er kann nicht nachsichern
  const w2 = b.startWorker(null);
  await w2.settle();
  await b.closeWindowByX(win);
  await w2.settle();
  for (const name of ['B', 'C']) assert.equal(stashOf(env, name)?.tabs[0].url, `${b.origin}stash.html?shown#${ids[name]}`, `Ablage von ${name} wurde geschlossen oder nicht sichtbar gemacht`);
  assert.equal(where(env, 'b4').stash, true);

  set.left = 0;
  const main = (await b.chrome.windows.create({ focused: true })).id;
  await w2.settle();
  assert.equal(shows(env, main), 'A');
  b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && (c.args[1]?.url === nav.url || c.args[1]?.url?.startsWith(`${b.origin}stash.html`))));
  check(env, { ...ALL, B: [...SPEC.workspaces.B.slice(0, 2), 'b4'] });
});

// Nach einem Neustart des Service Workers ist das Abbild leer. Kommt eine Änderung und wird
// das letzte Fenster geschlossen, bevor das Abbild aufgefrischt ist, kann nichts nachgesichert
// werden: Die Ablagen bleiben offen, statt die Änderung mitzunehmen (#381)
// Ein Wechsel sichert sonst nur seine beiden Workspaces. Nach einer gescheiterten oder noch
// ausstehenden Sicherung muss er alle sichern, auch wenn ein neuer Service Worker die Änderung an
// C nicht mitgezählt hat.
for (const [name, api, when] of [
  ['scheitert', 'storage.local.set', (o) => 'backup' in o],
  ['steht aus', 'tabGroups.query', () => true],
]) {
  test(`Sicherung ${name}, der Service Worker startet neu, dann ein Wechsel: ein dritter Workspace verliert nichts`, async () => {
    const env = await setup({ workspaces: { A: ['a1'], B: ['b1'], C: ['c1'] } });
    const { b, ids } = env;
    const f = b.fail(api, { when, times: Infinity });
    // Als Link in C geöffnet, vermerkt openLinkInWs() die Sicherung mit snapshotDue
    b.fire('contextMenus.onClicked', { menuItemId: `link:${ids.C}`, linkUrl: url('c2') }, where(env, 'a1').tab);
    await env.w.settle();
    await env.w.advance(30000);
    await b.startWorker(null).settle();
    assert.ok(!JSON.stringify(b.local.data.backup).includes(url('c2')), 'Testfehler: schon gesichert');
    f.left = 0;
    await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: ids.B }));
    await b.closeWindowByX(env.win);
    await env.w.settle();
    b.restart();
    await b.startWorker('startup').settle();
    await ok(env.w.request({ type: 'switch', windowId: b.mains()[0].id, wsId: ids.C }));
    check(env, { A: ['a1'], B: ['b1'], C: ['c1', 'c2'] });
  });
}

test('Änderung nach Neustart des Service Workers, letztes Fenster schließt vor dem Abbild: Ablagen bleiben offen', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  const w2 = b.startWorker(null);
  await w2.settle();
  // Die Abfrage für das Abbild antwortet erst, wenn das Fenster schon schließt
  const query = b.fail('windows.getAll', { hold: true, when: (q) => q?.populate });
  const nav = { url: url('b4') };
  await b.chrome.tabs.update(where(env, 'b3').tab.id, nav);
  await w2.advance(10);
  assert.equal(query.hits, 1, 'Abbild nicht abgefragt');
  await b.closeWindowByX(win);
  query.release();
  await w2.settle();
  for (const name of ['B', 'C']) assert.equal(stashOf(env, name)?.tabs[0].url, `${b.origin}stash.html?shown#${ids[name]}`, `Ablage von ${name} wurde geschlossen oder nicht sichtbar gemacht`);
  assert.equal(where(env, 'b4').stash, true);

  const main = (await b.chrome.windows.create({ focused: true })).id;
  await w2.settle();
  assert.equal(shows(env, main), 'A');
  b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && (c.args[1]?.url === nav.url || c.args[1]?.url?.startsWith(`${b.origin}stash.html`))));
  check(env, { ...ALL, B: [...SPEC.workspaces.B.slice(0, 2), 'b4'] });
});

// Sichert snapshot() wegen eines unterbrochenen Ablaufs nichts, ohne zu werfen, gingen mit
// den Ablagen ebenso die Änderungen seit der letzten Sicherung verloren (#290)
test('Sicherung beim Schließen des letzten Fensters ausgesetzt: Ablagen bleiben offen und sichtbar', async () => {
  const env = await setup(SPEC);
  const { b, w, win, ids } = env;
  await w.settle();
  const nav = { url: url('b4') };
  await b.chrome.tabs.update(where(env, 'b3').tab.id, nav);
  await w.advance(10);
  // Ein abgebrochenes Löschen, dessen Fenster es nicht mehr gibt
  b.local.data.pendingDelete = { windowId: -1, groups: [] };
  await b.closeWindowByX(win);
  await w.settle();
  for (const name of ['A', 'B', 'C']) assert.equal(stashOf(env, name)?.tabs[0].url, `${b.origin}stash.html?shown#${ids[name]}`, `Ablage von ${name} ist nicht sichtbar gemacht`);
  w.eval('scheduleReconcile()');
  await w.settle();
  assert.equal(b.local.data.pendingDelete, undefined);
  assert.equal(b.windows.length, 3, 'Hauptfenster aus der Sicherung aufgebaut');

  const main = (await b.chrome.windows.create({ focused: true })).id;
  await w.settle();
  assert.equal(shows(env, main), 'A');
  b.calls = b.calls.filter((c) => !(c.name === 'tabs.update' && (c.args[1]?.url === nav.url || c.args[1]?.url?.startsWith(`${b.origin}stash.html`))));
  check(env, { ...ALL, B: [...SPEC.workspaces.B.slice(0, 2), 'b4'] });
});

// Ohne Ablagen bleibt nach der gescheiterten Sicherung nichts offen. Hält ein Popup den
// Browser am Leben, baut das nächste Fenster den Workspace aus der (älteren) Sicherung auf,
// statt sie mit der neuen Tab-Seite zu überschreiben (#120).
test('Sicherung scheitert beim Schließen des letzten Fensters ohne Ablagen: das nächste Fenster baut den Workspace auf', async () => {
  const env = await setup({ pinned: SPEC.pinned, workspaces: { A: SPEC.workspaces.A } });
  const { b, w, win } = env;
  const popup = b.createWindow({ url: url('popup'), type: 'popup' });
  await w.settle();
  await b.chrome.tabs.create({ windowId: win, url: url('a5'), active: false });
  await w.advance(10);
  const set = b.fail('storage.local.set');
  await b.closeWindowByX(win);
  await w.settle();
  assert.equal(set.hits, 1, 'Sicherung beim Schließen wurde nicht versucht');

  b.now += 60000;
  const main = (await b.chrome.windows.create({ focused: true })).id;
  await w.settle();
  assert.equal(shows(env, main), 'A');
  await b.chrome.windows.remove(popup.id);
  await w.settle();
  check(env, { A: SPEC.workspaces.A, pinned: SPEC.pinned });
});

// Ein Tab, der zu ist, bevor sein Symbol gesetzt wird (z. B. sofort wieder geschlossen):
// setIcon scheitert, ohne „Unchecked runtime.lastError“ unter chrome://extensions
test('Tab gleich wieder geschlossen: kein ungeprüfter Fehler beim Setzen des Symbols', async () => {
  const env = await setup(SPEC);
  const { b, w, win } = env;
  const from = b.calls.length;
  const tab = await b.chrome.tabs.create({ windowId: win, url: url('a5'), active: false });
  await b.chrome.tabs.remove(tab.id);
  await w.settle();
  assert.ok(b.calls.slice(from).some((c) => c.name === 'action.setIcon' && c.args[0].tabId === tab.id), 'setIcon für den geschlossenen Tab wurde nicht aufgerufen');
  check(env, ALL);
});

// Alles, was nach dem Schließen noch da ist: offene Fenster, Sicherung und Zurückgestelltes
const kept = (b) => JSON.stringify([b.windows.map((w) => w.tabs.map((t) => t.url)), b.local.data.backup, b.local.data.backupPinned, b.local.data.pinnedLater]);
const missing = (b, names) => names.filter((n) => !kept(b).includes(url(n)));
const NAMES = ['p1', 'a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'c1'];
const newTab = (env, name) => env.b.chrome.tabs.create({ windowId: env.win, url: url(name), active: false });
const show = (env, name) => env.w.send({ type: 'show', windowId: env.win, wsId: env.ids[name] });

// Ein neuer Tab ist noch nicht gesichert, da beginnt ein Wechsel, und das letzte Fenster schließt.
// Ohne neue Sicherung enthält ihn nur, was offen bleibt.
for (const [name, close] of [
  ['die Sicherung scheitert', ({ b, win }) => {
    b.fail('storage.local.set', { when: (o) => 'backup' in o });
    b.closeWindowByX(win);
  }],
  ['der Speicher nimmt nichts mehr an', ({ b, win }) => {
    b.fail('storage.local.set', { times: Infinity });
    b.closeWindowByX(win);
  }],
  ['der Service Worker endet davor', ({ b, win }) => {
    b.removeWindow(win);
    b.worker.kill();
  }],
]) {
  test(`Neuer Tab, Wechsel, letztes Fenster zu, ${name}: Die Ablagen bleiben offen`, async () => {
    const env = await setup(SPEC);
    const { b, win } = env;
    await env.w.settle();
    await newTab(env, 'n1');
    const f = b.during('tabs.move', () => close(env), { after: 1 });
    show(env, 'B');
    await env.w.settle();
    assert.equal(f.hits, 1);
    if (name.includes('endet')) {
      b.startWorker(null);
      b.fire('windows.onRemoved', win);
      await env.w.settle();
    }
    assert.ok(b.windows.length, 'die Ablagen sind zu');
    assert.ok(b.session.data.keepShown, 'die Ablagen sind nicht als sichtbar vermerkt');
    assert.deepEqual(missing(b, NAMES), []);
  });
}

// „Erneut versuchen“ für einen angehefteten und zwei normale Tabs von A
async function retrying() {
  const env = await setup(SPEC);
  await env.w.settle();
  env.b.local.data.backup[env.ids.A].failed = [{ url: url('p9'), title: 'p9', p: true }, { url: url('f1'), title: 'f1' }, { url: url('f2'), title: 'f2' }];
  return env;
}
const retry = (env) => env.w.send({ type: 'retry', windowId: env.win, wsId: env.ids.A });

test('„Erneut versuchen“ scheitert nach dem Vermerk: Danach wird wieder gesichert', async () => {
  for (const [call, when] of [
    ['storage.local.get', (k) => [].concat(k).includes('backup')],
    ['storage.session.set', (o) => 'snapshotDue' in o],
    ['storage.local.remove', (k) => [].concat(k).includes('pendingFeed')],
  ]) {
    const env = await retrying();
    const { b } = env;
    let f;
    // Erst ab dem Vermerk
    b.during('storage.local.set', () => { f = b.fail(call, { when }); }, { when: (o) => o.pendingFeed });
    retry(env);
    await env.w.settle();
    assert.equal(f?.hits, 1, call);
    await newTab(env, 'n1');
    await env.w.settle();
    assert.equal(b.local.data.pendingFeed ?? null, null, call);
    assert.ok(JSON.stringify(b.local.data.backup).includes(url('n1')), `${call}: keine Sicherung mehr`);
    for (const n of ['p9', 'f1', 'f2']) assert.equal(b.tabsByUrl(url(n)).length, 1, `${call}: ${n}`);
  }
});

test('Letztes Fenster an jeder Stelle von „Erneut versuchen“ zu: Kein Tab geht verloren', async () => {
  const base = await retrying();
  const lost = [];
  let n = 0;
  for (let hit = true; hit; ) {
    const b = base.b.clone();
    const env = Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(base), b: { value: b } });
    await b.startWorker(null).settle();
    const f = b.during('*', () => b.closeWindowByX(env.win), { after: n++ });
    retry(env);
    await env.w.settle();
    hit = f.hits > 0;
    const m = missing(b, [...NAMES, 'p9', 'f1', 'f2']);
    if (m.length) lost.push(`${n}. Aufruf (${f.call}): ${m}`);
  }
  assert.ok(n > 30, `Testfehler: nur ${n - 1} Aufrufe`);
  assert.deepEqual(lost, []);
});

test('Link in Workspace öffnen scheitert: Er steht nicht in der Sicherung', async () => {
  const env = await setup(SPEC);
  const { b, win, ids } = env;
  await env.w.settle();
  const f = b.fail('tabs.create', { times: Infinity });
  await env.w.eval('(u, ws, win) => userAction(() => openLinkInWs(u, ws, win))')(url('l1'), ids.A, win).catch(() => {});
  assert.ok(f.hits);
  await b.closeWindowByX(win);
  await env.w.settle();
  assert.deepEqual(b.local.data.backup[ids.A].shown.map((e) => e.url), ['a1', 'a2', 'a3', 'a4'].map(url));
});

// Ein gescheiterter Wechsel bleibt vermerkt, bis der Abgleich ihn abschließt. Ändert der Nutzer
// vorher Tabs und schließt das letzte Fenster, ist weder der Stand vor dem Wechsel noch die Sicherung
// aktuell: Die Ablagen bleiben offen, und die Sicherung bleibt, wie sie ist.
for (const kill of [false, true]) {
  for (const [name, change] of [
    ['neuer Tab', (env) => newTab(env, 'n1')],
    ['Tab lädt eine andere Adresse', ({ b, win }) => b.chrome.tabs.update(b.windows.find((w) => w.id === win).tabs.at(-1).id, { url: url('n1') })],
  ]) {
    test(`Gescheiterter Wechsel${kill ? ', Service Worker endet' : ''}, ${name}, letztes Fenster zu: Die Ablagen bleiben offen`, async () => {
      const env = await setup(SPEC);
      const { b, win } = env;
      await env.w.settle();
      const saved = backupJson(env);
      const move = b.fail('tabs.move', { times: Infinity });
      const f = b.fail('storage.session.set', { when: (o) => 'snapshotDue' in o });
      show(env, 'B');
      await env.w.advance(5);
      assert.ok(f.hits);
      assert.ok(b.session.data.pendingSwitch, 'Testfehler: kein Vermerk mehr');
      if (kill) b.worker.kill();
      await change(env);
      if (kill) b.startWorker(null);
      await env.w.advance(5);
      await b.closeWindowByX(win);
      await env.w.advance(100); // vor dem Abgleich
      assert.ok(b.windows.length, 'die Ablagen sind zu');
      assert.equal(backupJson(env), saved);
      move.left = 0;
      await env.w.settle();
      assert.deepEqual(missing(b, NAMES), []);
    });
  }
}

test('Eins von zwei Fenstern mitten im Wechsel zu, Sicherung scheitert: „Rückgängig“ kennt auch den neuen Tab', async () => {
  const env = await setup(SPEC);
  const { b, win, ids } = env;
  const win2 = (await b.chrome.windows.create({ focused: true })).id;
  await env.w.settle();
  await ok(env.w.request({ type: 'switch', windowId: win2, wsId: ids.C }));
  await env.w.settle();
  await newTab(env, 'n1');
  const f = b.during('storage.session.set', () => {
    b.fail('storage.local.set', { times: Infinity, when: (o) => 'backup' in o });
    b.closeWindowByX(win);
  }, { when: (o) => o.pendingSwitch });
  show(env, 'B');
  await env.w.settle();
  assert.equal(f.hits, 1);
  assert.ok(JSON.stringify(b.local.data.deleted || []).includes(url('n1')));
});

test('Letztes Fenster mitten im Wechsel zu, der Sitzungsspeicher scheitert länger: Danach wird wieder gesichert', async () => {
  const env = await setup(SPEC);
  const { b, win } = env;
  await env.w.settle();
  let f;
  b.during('tabs.move', () => {
    f = b.fail('storage.session.get', { times: Infinity });
    b.closeWindowByX(win);
  }, { after: 1 });
  show(env, 'B');
  await env.w.settle();
  assert.ok(f.hits > 5);
  f.left = 0;
  await env.w.advance(61000);
  env.win = (await b.chrome.windows.create({ focused: true })).id;
  await env.w.settle();
  await newTab(env, 'n1');
  await env.w.settle();
  assert.ok(JSON.stringify(b.local.data.backup).includes(url('n1')), 'keine Sicherung mehr');
  // p1 schloss mit dem Fenster, das neue zeigt ihn nicht
  assert.deepEqual(missing(b, NAMES.slice(1)), []);
});
