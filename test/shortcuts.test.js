'use strict';
// Hinweis auf Tastenkürzel, die Chromium bei der Installation nicht vergeben hat (#338)

const test = require('node:test');
const assert = require('node:assert/strict');
const { Browser, NEWTAB } = require('./fake-browser');

async function installed(taken, reason = 'install') {
  const b = new Browser();
  const win = b.createWindow({ url: NEWTAB });
  b.takenShortcuts = new Set(taken);
  const w = b.startWorker(reason);
  await w.settle();
  const missing = async () => {
    const r = await b.worker.request({ type: 'state', windowId: win.id });
    assert.equal(r.ok, true, r.error);
    // Aus dem vm-Kontext der Hintergrundlogik, für deepStrictEqual ein Array dieses Kontexts
    return [...r.result.missingShortcuts];
  };
  return { b, missing };
}

test('Nach der Installation nennt das Popup die Kürzel, die eine andere Erweiterung belegt', async () => {
  const { b, missing } = await installed(['_execute_action', 'prev-workspace', 'switch-1']);
  // Ohne vorgeschlagenes Kürzel (switch-1) fehlt nichts
  assert.deepEqual(await missing(), ['_execute_action', 'prev-workspace']);
  // Bleibt über Neuladen und Browserneustart, bis der Hinweis weg ist
  await b.startWorker('installed').settle();
  assert.deepEqual(await missing(), ['_execute_action', 'prev-workspace']);
  b.restart();
  await b.startWorker('startup').settle();
  assert.deepEqual(await missing(), ['_execute_action', 'prev-workspace']);
  // Von Hand gesetzte Kürzel fallen heraus
  b.takenShortcuts.delete('prev-workspace');
  assert.deepEqual(await missing(), ['_execute_action']);
  const r = await b.worker.request({ type: 'hideShortcutHint' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(await missing(), []);
  assert.equal(b.local.data.shortcutHint, undefined);
  // Auch ein späteres Update fragt nicht wieder
  await b.startWorker('installed').settle();
  assert.deepEqual(await missing(), []);
});

test('Kein Hinweis, wenn alle Kürzel gesetzt sind', async () => {
  const { b, missing } = await installed([]);
  assert.deepEqual(await missing(), []);
  assert.equal(b.local.data.shortcutHint, undefined);
});

test('Kein Hinweis nach einem Update oder Neuladen, nur nach der Installation', async () => {
  const { b, missing } = await installed(['_execute_action'], 'installed');
  assert.deepEqual(await missing(), []);
  assert.equal(b.local.data.shortcutHint, undefined);
});

test('Sind alle Kürzel von Hand gesetzt, verschwindet der Hinweis und kommt nicht wieder', async () => {
  const { b, missing } = await installed(['_execute_action']);
  assert.deepEqual(await missing(), ['_execute_action']);
  b.takenShortcuts.clear();
  assert.deepEqual(await missing(), []);
  await b.worker.settle();
  assert.equal(b.local.data.shortcutHint, undefined);
  // Später absichtlich entfernt: kein Hinweis mehr
  b.takenShortcuts.add('_execute_action');
  assert.deepEqual(await missing(), []);
});
