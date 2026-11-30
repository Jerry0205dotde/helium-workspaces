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

test('Tab aktivieren: ein Lese- und ein Schreibzugriff auf storage.session, keine Fenster (#349)', async (t) => {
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
  within(count(again), { windowsGetAll: 0, sessionGet: 1, sessionSet: 1, local: 0, tabsGet: 1 });
  const againSets = again('storage.session.set');

  await t.test('Ziel: nur lastTab geschrieben, und nur, wenn er sich ändert', { todo: '#349' }, () => {
    assert.deepEqual(written, [['lastTab']]);
    assert.equal(againSets, 0);
  });
});

test('20 Adressänderungen einer Seite im Abstand von 120 ms: Abbild und Sicherungen (#347)', async (t) => {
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
  within(during, { windowsGetAll: 21, tabGroupsQuery: 21 });
  // Danach ist die letzte Adresse gesichert
  await w.advance(MIN);
  assert.ok(b.local.data.backup[ids.A].shown.some((e) => e.url === url('a1-19')), 'letzte Adresse nicht gesichert');
  const total = backups(n);
  within({ backups: total }, { backups: 2 });

  await t.test('Ziel: das Abbild nicht je Änderung aufgefrischt, eine Sicherung erst danach', { todo: '#347' }, () => {
    within(during, { windowsGetAll: 2 });
    assert.equal(total, 1);
  });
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
  const counts = { backups: backups(n), updateAllIcons: icons.calls, windowsGetAll: n('windows.getAll') };
  within(counts, { backups: 37, updateAllIcons: 34, windowsGetAll: 125 });

  // 7 Wellen zu höchstens 6 Tabs, die erste beim Wechsel: je Welle einmal die Symbole und eine
  // Sicherung, dazu je Welle höchstens eine nach dem Entladen der fertig geladenen (unloadRestored)
  await t.test('Ziel: Sicherung und Symbole einmal je Welle statt je Tab', { todo: '#346' }, () => {
    within(counts, { backups: 14, updateAllIcons: 8 });
  });
});

test('Wechsel mit „Ablagen stummschalten“: Stummschalten und stashMuted (#344)', async (t) => {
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
  within(counts, { muteCalls: 2 * N, windowsGetAll: 6, stashMuted: 1 });
  const peak = mute.peak;
  // Umbenennen ändert an der Stummschaltung nichts
  const rename = counter(b);
  await ok(w.request({ type: 'update', wsId: ids.A, patch: { name: 'X' } }));
  const renamed = { muteCalls: rename('tabs.update'), stashMuted: rename('storage.local.set', (o) => 'stashMuted' in o) };
  within(renamed, { muteCalls: 0, stashMuted: 1 });

  await t.test('Ziel: alle Tabs einer Ablage gleichzeitig umgeschaltet, stashMuted nur bei Änderung', { todo: '#344' }, () => {
    assert.ok(peak >= N, `höchstens ${peak} gleichzeitig umgeschaltet statt ${N}`);
    assert.equal(renamed.stashMuted, 0);
  });
});

test('Entlade-Wecker ohne Fälliges: je Lauf eine Abfrage der Fenster (#348)', async (t) => {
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
  within(counts, { windowsGetAll: 10, sessionGet: 20, sessionSet: 10, localGet: 20, localSet: 0, discard: 0 });

  await t.test('Ziel: kein Lauf, bis die erste Ablage fällig ist', { todo: '#348' }, () => {
    within(counts, { windowsGetAll: 0, sessionSet: 0 });
  });
});
