'use strict';
// Suche im Popup: der Index über alle Tabs und der Sprung zu einem Treffer (find.js)

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, check, ok, url, where } = require('./harness');

// Über JSON wie eine echte Nachricht: Die Antwort stammt aus dem Kontext des Service Workers
const index = async (env, windowId = env.win) => JSON.parse(JSON.stringify(await ok(env.w.request({ type: 'tabs', windowId }))));
const show = async (env, tab, windowId = env.win) => {
  await ok(env.w.request({ type: 'showTab', windowId, tab }));
  await env.w.settle();
};
const hit = async (env, name, windowId) => {
  const t = (await index(env, windowId)).find((x) => x.url === url(name));
  assert.ok(t, `${name} fehlt im Index`);
  return t;
};

test('Der Index nennt die Tabs aller Workspaces und angeheftete, ohne neue Tab-Seiten, und ändert nichts', async () => {
  const env = await setup({ pinned: ['p1'], workspaces: { A: ['a1'], B: ['b1', 'b2'], C: [] } });
  const before = env.b.calls.length;
  const list = await index(env);
  assert.deepEqual(list.map((t) => [t.ws, t.url]), [[null, url('p1')], [env.ids.A, url('a1')], [env.ids.B, url('b1')], [env.ids.B, url('b2')]]);
  const writes = env.b.calls.slice(before).filter((c) => /\.(set|update|move|create|remove)$/.test(c.name));
  assert.deepEqual(writes, []);
});

test('Tab aus einer Ablage: das Fenster wechselt dorthin und zeigt ihn', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1', 'b2', 'b3'] } });
  await show(env, await hit(env, 'b2'));
  const { tab, win, ws } = where(env, 'b2');
  assert.deepEqual([win.id, ws, tab.active], [env.win, env.ids.B, true]);
  check(env, { A: ['a1'], B: ['b1', 'b2', 'b3'] });
});

test('Tab oder angehefteter Tab im eigenen Fenster: nur aktiviert', async () => {
  const env = await setup({ pinned: ['p1'], workspaces: { A: ['a1', 'a2'], B: ['b1'] } });
  for (const name of ['a2', 'p1', 'a1']) {
    await show(env, await hit(env, name));
    assert.equal(where(env, name).tab.active, true, name);
    assert.equal(env.b.session.data.windowWs[env.win], env.ids.A);
  }
  check(env, { pinned: ['p1'], A: ['a1', 'a2'], B: ['b1'] });
});

test('Tab in einem anderen Fenster: es kommt nach vorn und zeigt ihn', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1', 'b2'] } });
  const { b, w, win, ids } = env;
  const win2 = (await b.chrome.windows.create({ focused: true })).id;
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await b.chrome.windows.update(win, { focused: true });
  await w.settle();
  const b2 = where(env, 'b2').tab.active ? 'b1' : 'b2';
  await show(env, await hit(env, b2));
  assert.equal(where(env, b2).tab.active, true);
  assert.equal(b.windows.find((x) => x.id === win2).focused, true);
  assert.equal(b.session.data.windowWs[win], ids.A);
});

// Zeigten zwei Fenster einen Workspace und eines wechselte weg, liegen dessen Tabs in der Ablage (#382)
test('Tab in der Ablage des Workspace, den das Fenster schon zeigt: geholt und aktiviert', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const { b, w, win, ids } = env;
  const win2 = (await b.chrome.windows.create({ focused: true })).id;
  await w.settle();
  await b.chrome.tabs.create({ windowId: win2, url: url('a2') });
  await w.settle();
  await ok(w.request({ type: 'switch', windowId: win2, wsId: ids.B }));
  await w.settle();
  assert.equal(where(env, 'a2').stash, true);
  await show(env, await hit(env, 'a2'));
  assert.deepEqual([where(env, 'a2').win.id, where(env, 'a2').tab.active], [win, true]);
});

test('Workspace ohne Fenster: der gewählte Eintrag der Sicherung wird beim Aufbau gezeigt', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1', 'b2', 'b3'] } });
  const { b, w, ids } = env;
  // Löschen und Rückgängig: B steht danach nur in der Sicherung
  await ok(w.request({ type: 'delete', wsId: ids.B }));
  await ok(w.request({ type: 'undoDelete' }));
  await w.settle();
  assert.equal(b.tabsByUrl(url('b3')).length, 0);
  const t = await hit(env, 'b3');
  assert.equal(t.id, undefined);
  await show(env, t);
  assert.equal(where(env, 'b3').tab.active, true);
  check(env, { A: ['a1'], B: ['b1', 'b2', 'b3'] });
});

test('Ein inzwischen geschlossener Tab ergibt einen Fehler und ändert nichts', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1', 'b2'] } });
  const t = await hit(env, 'b2');
  await env.b.chrome.tabs.remove(t.id);
  await env.w.settle();
  const r = await env.w.request({ type: 'showTab', windowId: env.win, tab: t });
  assert.equal(r.ok, false);
  check(env, { A: ['a1'], B: ['b1'] });
});

// Sonst bleibt er manchmal aktiv und grau stehen, wenn sich das Popup schließt (#217)
test('Ein entladener Tab im selben Fenster lädt', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2'] } });
  await env.b.chrome.tabs.update(where(env, 'a2').tab.id, { active: true });
  await env.b.chrome.tabs.discard(where(env, 'a1').tab.id);
  await env.w.settle();
  assert.equal(where(env, 'a1').tab.discarded, true);
  env.b.popupOpen = true;
  await show(env, await hit(env, 'a1'));
  const { tab } = where(env, 'a1');
  assert.deepEqual([tab.active, !!tab.discarded], [true, false]);
});
