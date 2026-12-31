'use strict';
// Export und Import: Rundlauf in ein leeres Profil, abgelehnte Dateien, Zusammenführen
// und Ersetzen

const test = require('node:test');
const assert = require('node:assert/strict');
const { Browser } = require('./fake-browser');
const { setup, check, ok, url, where, shows, tabIds, NEWTAB } = require('./harness');

const SPEC = {
  pinned: ['p1', 'p2'],
  workspaces: {
    A: ['a1', { url: 'a2', group: 'Mathe', color: 'blue' }, { url: 'a3', group: 'Mathe', color: 'blue' }, 'a4'],
    // b0 ist beim Wechsel aktiv; die eingeklappte Gruppe bleibt so eingeklappt
    B: ['b0', { url: 'b1', group: 'Lesen', color: 'red', collapsed: true }, { url: 'b2', group: 'Lesen', color: 'red', collapsed: true }, 'b3'],
    C: ['c1', 'c2'],
  },
};
const ALL = { ...SPEC.workspaces, pinned: SPEC.pinned };
const OLD_URLS = Object.values(SPEC.workspaces).flat().map((i) => url(i.url || i));

// Antworten stammen aus dem Kontext des Service Workers. Erst als JSON kopiert lassen
// sie sich mit deepEqual vergleichen, und so kommen sie auch beim Popup an.
const plain = (v) => JSON.parse(JSON.stringify(v));
const request = async (env, msg) => plain(await ok(env.w.request(msg)));
const importFile = (env, file, mode, confirmed) => request(env, { type: 'import', text: JSON.stringify(file), mode, confirmed });
// Zwei Exporte unterscheiden sich immer im Zeitpunkt
const content = ({ exported, ...rest }) => rest;

// Ein Tab der Export-Datei; die nachgebildeten Tabs tragen ihre Adresse als Titel
const tab = (name, group) => ({ url: url(name), title: url(name), ...(group ? { group } : {}) });
const fileOf = (workspaces, pinned = []) => ({ format: 'helium-workspaces', version: 1, pinned, workspaces });

// Umgebung zu einem Browser, deren Workspace-IDs immer dem aktuellen Stand entsprechen
const envOf = (b) => ({
  b,
  get win() { return b.mains()[0].id; },
  get ids() { return Object.fromEntries(b.local.data.workspaces.map((w) => [w.name, w.id])); },
  get w() { return b.worker; },
});

// Frisches Profil: ein Fenster mit neuer Tab-Seite und der Workspace „Standard“
async function fresh() {
  const b = new Browser();
  b.createWindow({ url: NEWTAB });
  await b.startWorker('installed').settle();
  return envOf(b);
}

// Ausgangsprofil für den Export: C steht vorn, B hat eigene Farbe und Emoji
async function source() {
  const env = await setup(SPEC);
  const { ids } = env;
  await ok(env.w.request({ type: 'update', wsId: ids.B, patch: { color: '#123abc', emoji: '📚' } }));
  await ok(env.w.request({ type: 'reorder', ids: [ids.C, ids.A, ids.B] }));
  return env;
}

const exportedFrom = (ids) => ({
  format: 'helium-workspaces',
  version: 1,
  settings: { muteStash: false, unloadAfter: 0, autoBackup: 0, wsKeys: false, accent: 'default' },
  pinned: [tab('p1'), tab('p2')],
  workspaces: [
    { id: ids.C, name: 'C', color: '#22c55e', emoji: '', groups: [], tabs: [tab('c1'), tab('c2')] },
    {
      id: ids.A,
      name: 'A',
      color: '#3b82f6',
      emoji: '',
      groups: [{ id: '1', title: 'Mathe', color: 'blue', collapsed: false }],
      tabs: [tab('a1'), tab('a2', '1'), tab('a3', '1'), tab('a4')],
    },
    {
      id: ids.B,
      name: 'B',
      color: '#123abc',
      emoji: '📚',
      groups: [{ id: '1', title: 'Lesen', color: 'red', collapsed: true }],
      tabs: [tab('b0'), tab('b1', '1'), tab('b2', '1'), tab('b3')],
    },
  ],
});

// Alles, was ein abgelehnter Import nicht anfassen darf
const stateOf = (b) => JSON.stringify({ windows: b.windows, groups: [...b.groups], local: b.local.data, session: b.session.data });

async function rejected(env, msg, error) {
  const before = stateOf(env.b);
  const calls = env.b.calls.length;
  const r = await env.w.request(msg);
  assert.ok(r, 'keine Antwort vom Service Worker');
  assert.equal(r.ok, false, `${msg.type} wurde angenommen`);
  assert.match(r.error, error);
  assert.equal(stateOf(env.b), before, `${msg.type} hat trotz Ablehnung etwas geändert`);
  const writes = env.b.calls.slice(calls).filter((c) => !/\.(get|getAll|getLastFocused|query)$/.test(c.name));
  assert.deepEqual(writes.map((c) => c.name), [], `${msg.type} hat trotz Ablehnung geschrieben`);
}

// Wechselt das Hauptfenster durch die Workspaces und prüft Bestand und Tab-Reihenfolge
async function cycle(env, names, expected) {
  for (const name of names) {
    await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: env.ids[name] }));
    assert.equal(shows(env, env.win), name);
    check(env, expected);
    const urls = env.b.mains()[0].tabs.map((t) => t.url).filter((u) => u !== NEWTAB);
    assert.deepEqual(urls, [...expected.pinned, ...expected[name].map((i) => i.url || i)].map(url), `Reihenfolge der Tabs von ${name}`);
  }
}

// ---------------------------------------------------------------- Rundlauf

test('Export enthält Workspaces in ihrer Reihenfolge mit Tabs, Gruppen und angehefteten Tabs', async () => {
  const env = await source();
  // Eine Seite der Erweiterung, die als gewöhnlicher Tab in A offen ist
  await env.b.chrome.tabs.create({ windowId: env.win, url: `${env.b.origin}popup.html`, active: false });
  await env.w.settle();
  const before = stateOf(env.b);
  const file = await request(env, { type: 'export' });
  assert.ok(!Number.isNaN(Date.parse(file.exported)), 'Zeitpunkt des Exports fehlt');
  // Seiten der Erweiterung, auch die Ablage-Seiten von B und C, und alle Fenster-, Tab-
  // und Gruppen-IDs fehlen
  assert.deepEqual(content(file), exportedFrom(env.ids));
  assert.equal(stateOf(env.b), before, 'der Export hat etwas geändert');
});

test('Rundlauf: Export ersetzt ein leeres Profil, alles kommt gleich an', async () => {
  const src = await source();
  const file = await request(src, { type: 'export' });
  const dst = await fresh();

  const res = await importFile(dst, file, 'replace', true);
  assert.deepEqual(res, { created: 3, merged: 0, added: 8 + 2, skipped: 0, failed: 0, removed: 1, closed: 1, settings: 0, kept: 0, pinned: 2, pinnedSkipped: 0 });
  // Namen, Farben, Emojis, Reihenfolge und sogar die IDs sind die der Datei
  assert.deepEqual(dst.b.local.data.workspaces, file.workspaces.map(({ id, name, color, emoji }) => ({ id, name, color, emoji })));
  assert.equal(shows(dst, dst.win), 'C');
  check(dst, ALL);
  assert.deepEqual(content(await request(dst, { type: 'export' })), content(file), 'erneuter Export weicht ab');

  // Die Tabs entstehen beim Wechseln aus der Sicherung, in ihrer Reihenfolge und ihren Gruppen
  await cycle(dst, ['A', 'B', 'C'], ALL);
  assert.deepEqual(content(await request(dst, { type: 'export' })), content(file), 'Export der geöffneten Workspaces weicht ab');
});

test('Rundlauf: Export in ein leeres Profil zusammenführen lässt „Standard“ stehen', async () => {
  const src = await source();
  const file = await request(src, { type: 'export' });
  const dst = await fresh();

  const res = await importFile(dst, file, 'merge');
  assert.deepEqual(res, { created: 3, merged: 0, added: 8 + 2, skipped: 0, failed: 0, removed: 0, closed: 0, settings: 0, pinned: 2, pinnedSkipped: 0 });
  assert.deepEqual(dst.b.local.data.workspaces.map((w) => w.name), ['Standard', 'C', 'A', 'B']);
  assert.equal(shows(dst, dst.win), 'Standard');
  check(dst, { ...ALL, Standard: [] });
  const again = await request(dst, { type: 'export' });
  assert.deepEqual(again.workspaces.slice(1), file.workspaces);
  assert.deepEqual(again.pinned, file.pinned);
  await cycle(dst, ['C', 'A', 'B'], { ...ALL, Standard: [] });
});

test('Import übernimmt vom Emoji das ganze erste Zeichen, wie die Eingabe im Popup', async () => {
  const env = await fresh();
  // Familie aus vier Personen (11 UTF-16-Einheiten), Flagge von Schottland mit Tag-Folge
  // (14), Familie mit Hauttönen (19); dazu Text nach dem Emoji und nur Leerzeichen
  const emojis = ['👨‍👩‍👧‍👦', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', '👨🏻‍👩🏻‍👧🏻‍👦🏻', ' 🎓 Uni', '   '];
  const file = fileOf(emojis.map((emoji, i) => ({ name: `W${i}`, color: '#abcdef', emoji, tabs: [tab(`w${i}`)] })));
  const preview = await request(env, { type: 'importPreview', text: JSON.stringify(file) });
  const stored = ['👨‍👩‍👧‍👦', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', '👨🏻‍👩🏻‍👧🏻‍👦🏻', '🎓', ''];
  assert.deepEqual(preview.workspaces.map((w) => w.emoji), stored);
  await importFile(env, file, 'merge');
  assert.deepEqual(env.b.local.data.workspaces.slice(1).map((w) => w.emoji), stored);
  // Dieselbe Regel, mit der das Popup die Eingabe speichert
  assert.deepEqual(emojis.map((e) => env.w.eval(`firstChar(${JSON.stringify(e)})`)), stored);
});

test('Lange Namen werden auf 200 Einheiten gekürzt, der eigene Export lässt sich wieder importieren', async () => {
  const env = await fresh();
  const [std] = env.b.local.data.workspaces;
  // Über das Popup gespeichert: 201-mal L wie im Fehlerbericht, und ein Name, bei dem
  // die Grenze mitten in ein Emoji aus zwei UTF-16-Einheiten fiele
  await ok(env.w.request({ type: 'update', wsId: std.id, patch: { name: `  ${'L'.repeat(201)}  ` } }));
  assert.equal(env.b.local.data.workspaces[0].name, 'L'.repeat(200));
  await ok(env.w.request({ type: 'update', wsId: std.id, patch: { name: `${'L'.repeat(199)}🎓` } }));
  assert.equal(env.b.local.data.workspaces[0].name, 'L'.repeat(199));

  // Ein Name, der vor dieser Grenze schon länger gespeichert wurde
  const old = 'x'.repeat(5000);
  env.b.local.data.workspaces[0].name = old;
  const file = await request(env, { type: 'export' });
  assert.equal(file.workspaces[0].name, 'x'.repeat(200));
  const dst = await fresh();
  await importFile(dst, file, 'replace', true);
  assert.equal(dst.b.local.data.workspaces[0].name, 'x'.repeat(200));

  // Ältere Export-Dateien mit überlangen Namen gehen auch, gekürzt wie im Popup
  const res = await importFile(dst, fileOf([{ name: 'y'.repeat(5000), color: '#abcdef', tabs: [tab('w')] }]), 'merge');
  assert.equal(res.created, 1);
  assert.equal(dst.b.local.data.workspaces[1].name, 'y'.repeat(200));
  // Dieselbe Regel, mit der das Popup und das Namensfeld (maxLength) arbeiten
  assert.equal(env.w.eval('NAME_MAX'), 200);
});

// ---------------------------------------------------------------- Abgelehnte Dateien

test('Abgelehnte Dateien ändern nichts, weder in der Vorschau noch beim Import', async () => {
  const env = await setup(SPEC);
  const { b } = env;
  const valid = () =>
    fileOf(
      [
        { id: 'neu1', name: 'Neu', color: '#abcdef', groups: [{ id: 'g', title: 'G', color: 'pink' }], tabs: [tab('n1'), tab('n2', 'g')] },
        { id: 'neu2', name: 'Mehr', color: '#abcdef', tabs: [tab('m1')] },
      ],
      [tab('p9')],
    );
  const broken = (change) => {
    const f = valid();
    change(f);
    return JSON.stringify(f);
  };
  const cases = [
    ['kein JSON', '{ "format": "helium-workspaces", ', /kein gültiges JSON/],
    ['falsches Format', broken((f) => (f.format = 'andere-erweiterung')), /keine Export-Datei von Workspaces für KDE Plasma/],
    ['kein Objekt', JSON.stringify([valid()]), /keine Export-Datei von Workspaces für KDE Plasma/],
    ['zu neue Version', broken((f) => (f.version = 2)), /Format-Version 2, diese Erweiterung kennt nur Version 1/],
    ['javascript:-Adresse', broken((f) => (f.workspaces[1].tabs[0].url = 'javascript:alert(1)')), /Workspace 2 \(„Mehr“\), Tab 1: javascript:-Adressen/],
    ['angeheftete javascript:-Adresse', broken((f) => (f.pinned[0].url = 'JavaScript:alert(1)')), /Angehefteter Tab 1: javascript:-Adressen/],
    ['Seite der Erweiterung', broken((f) => (f.workspaces[0].tabs[0].url = `${b.origin}stash.html#neu1`)), /Tab 1: Seiten der Erweiterung/],
    ['Seite der Erweiterung in anderer Schreibweise', broken((f) => (f.pinned[0].url = `${b.origin.toUpperCase()}x/../popup.html`)), /Seiten der Erweiterung/],
    ['unbekannte Gruppe', broken((f) => (f.workspaces[0].tabs[1].group = 'fehlt')), /Tab 2: Gruppe „fehlt“ ist nicht unter „groups“ aufgeführt/],
    ['doppelte Workspace-ID', broken((f) => (f.workspaces[1].id = 'neu1')), /Workspace 2 \(„Mehr“\): Die ID „neu1“ kommt mehrfach vor/],
  ];
  for (const [name, text, error] of cases) {
    await test(name, async () => {
      await rejected(env, { type: 'importPreview', text }, error);
      await rejected(env, { type: 'import', text, mode: 'merge' }, error);
      await rejected(env, { type: 'import', text, mode: 'replace', confirmed: true }, error);
    });
  }
  check(env, ALL);

  // Gegenprobe: Ohne die eingebauten Fehler wird dieselbe Datei angenommen
  const res = await importFile(env, valid(), 'merge');
  assert.equal(res.created, 2);
  check(envOf(b), { ...ALL, Neu: ['n1', { url: 'n2', group: 'G', color: 'pink' }], Mehr: ['m1'], pinned: [...SPEC.pinned, 'p9'] });
});

test('Lange Werte aus der Datei stehen gekürzt in der Meldung', async () => {
  const env = await setup(SPEC);
  const long = 'x'.repeat(1e6);
  for (const ws of [{ groups: [{ id: 'g', color: long }], tabs: [] }, { tabs: [tab('n1', long)] }]) {
    const r = await env.w.request({ type: 'import', text: JSON.stringify(fileOf([{ name: 'N', color: '#abcdef', ...ws }])), mode: 'merge' });
    assert.equal(r.ok, false);
    assert.ok(r.error.length < 300, `${r.error.length} Zeichen`);
  }
});

test('Workspace-IDs wie constructor, die jedes Objekt schon kennt, werden neu vergeben', async () => {
  const env = await setup(SPEC);
  const names = ['constructor', 'toString', 'valueOf'];
  await importFile(env, fileOf(names.map((id) => ({ id, name: id, color: '#abcdef', tabs: [tab(`n${id.toLowerCase()}`)] }))), 'merge');
  const imported = env.b.local.data.workspaces.filter((w) => names.includes(w.name));
  assert.equal(imported.length, 3);
  assert.ok(imported.every((w) => !(w.id in {})));
});

// ---------------------------------------------------------------- Zusammenführen

test('Zusammenführen: Treffer über ID und Name, vorhandene Adressen übersprungen, neue Tabs in der offenen Gruppe', async () => {
  const env = await setup(SPEC);
  const { b, ids } = env;
  const file = fileOf(
    [
      // Die ID entscheidet, auch wenn der Workspace in der Datei wie ein anderer heißt
      {
        id: ids.A,
        name: 'B',
        color: '#000000',
        groups: [{ id: 'm', title: 'Mathe', color: 'blue' }],
        tabs: [tab('a1'), tab('a2', 'm'), tab('a9', 'm')],
      },
      // Ohne ID zählt der Name; B liegt gerade in seiner Ablage
      {
        name: 'B',
        color: '#000000',
        groups: [
          { id: 'l', title: 'Lesen', color: 'red', collapsed: true },
          { id: 'n', title: 'Neu', color: 'green' },
        ],
        tabs: [tab('b1', 'l'), tab('b9', 'l'), tab('b8', 'n'), tab('b7', 'n'), tab('b3')],
      },
      { name: 'Neu', color: '#abcdef', emoji: '🆕', groups: [{ id: 'g', title: 'G', color: 'pink' }], tabs: [tab('n1'), tab('n2', 'g')] },
    ],
    [tab('p1'), tab('p9')],
  );
  const text = JSON.stringify(file);

  const before = stateOf(b);
  const preview = await request(env, { type: 'importPreview', text });
  assert.equal(stateOf(b), before, 'die Vorschau hat etwas geändert');
  assert.deepEqual(
    preview.workspaces.map((w) => [w.name, w.target, w.tabs, w.add]),
    [
      ['B', { name: 'A', by: 'id' }, 3, 1],
      ['B', { name: 'B', by: 'name' }, 5, 3],
      ['Neu', null, 2, 2],
    ],
  );
  assert.deepEqual([preview.pinned, preview.pinnedAdd], [2, 1]);
  assert.deepEqual(preview.current, [
    { name: 'A', open: 4, failed: 0 },
    { name: 'B', open: 4, failed: 0 },
    { name: 'C', open: 2, failed: 0 },
  ]);

  const open = tabIds(env);
  const res = await importFile(env, file, 'merge');
  assert.deepEqual(res, { created: 1, merged: 2, added: 1 + 3 + 2, skipped: 2 + 2, failed: 0, removed: 0, closed: 0, settings: 0, pinned: 1, pinnedSkipped: 1 });

  // Vorhandene Workspaces behalten Namen, Farbe und ihre Tabs; nichts wurde geschlossen
  const now = envOf(b);
  assert.deepEqual(b.local.data.workspaces.map((w) => [w.name, w.color, w.emoji]), [
    ['A', '#3b82f6', ''],
    ['B', '#ef4444', ''],
    ['C', '#22c55e', ''],
    ['Neu', '#abcdef', '🆕'],
  ]);
  assert.deepEqual(Object.fromEntries(Object.keys(open).map((u) => [u, tabIds(env)[u]])), open, 'vorhandene Tabs wurden neu angelegt');
  check(now, {
    A: [...SPEC.workspaces.A, { url: 'a9', group: 'Mathe', color: 'blue' }],
    B: [
      ...SPEC.workspaces.B,
      { url: 'b9', group: 'Lesen', color: 'red', collapsed: true },
      { url: 'b8', group: 'Neu', color: 'green' },
      { url: 'b7', group: 'Neu', color: 'green' },
    ],
    C: SPEC.workspaces.C,
    Neu: ['n1', { url: 'n2', group: 'G', color: 'pink' }],
    pinned: ['p1', 'p2', 'p9'],
  });
  // a9 liegt in derselben Gruppe wie a2, es gibt keine zweite Gruppe „Mathe“
  assert.equal(where(env, 'a9').tab.groupId, where(env, 'a2').tab.groupId);
  assert.equal(where(env, 'b9').tab.groupId, where(env, 'b1').tab.groupId);
  assert.deepEqual([...b.groups.values()].map((g) => g.title).sort(), ['Lesen', 'Mathe', 'Neu']);

  // Derselbe Import noch einmal findet alles vor, auch den neuen Workspace über seinen Namen
  const second = await importFile(env, file, 'merge');
  assert.deepEqual(second, { created: 0, merged: 0, added: 0, skipped: 10, failed: 0, removed: 0, closed: 0, settings: 0, pinned: 0, pinnedSkipped: 2 });
  assert.equal(b.local.data.workspaces.length, 4);
});

test('Zusammenführen in einen Workspace ohne Fenster ergänzt seine Sicherung samt Gruppe', async () => {
  const env = await setup(SPEC);
  const { b, ids } = env;
  // Start ohne Sitzungswiederherstellung: B und C stehen nur noch in der Sicherung
  b.restart({ restore: 'none', keepPinned: true });
  await b.startWorker('startup').settle();
  assert.equal(b.windows.length, 1);
  check(env, ALL);

  const file = fileOf([
    {
      id: ids.B,
      name: 'B',
      color: '#000000',
      groups: [
        // b1 liegt hier in „Lesen“: Eine Gruppe mit anderem Namen übernimmt deren Platz nicht
        { id: 'a', title: 'Andere', color: 'red' },
        { id: 'l', title: 'Lesen', color: 'red', collapsed: true },
        { id: 'n', title: 'Neu', color: 'green' },
      ],
      tabs: [tab('b1', 'a'), tab('b7', 'a'), tab('b2', 'l'), tab('b9', 'l'), tab('b8', 'n'), tab('b0')],
    },
  ]);
  const res = await importFile(env, file, 'merge');
  assert.deepEqual(res, { created: 0, merged: 1, added: 3, skipped: 3, failed: 0, removed: 0, closed: 0, settings: 0, pinned: 0, pinnedSkipped: 0 });
  assert.equal(b.windows.length, 1, 'für den Import wurde ein Fenster geöffnet');

  // check() prüft auch, dass b9 in der Sicherung denselben Gruppenschlüssel trägt wie b1 und b2
  const expected = {
    ...ALL,
    B: [
      ...SPEC.workspaces.B,
      { url: 'b7', group: 'Andere', color: 'red' },
      { url: 'b9', group: 'Lesen', color: 'red', collapsed: true },
      { url: 'b8', group: 'Neu', color: 'green' },
    ],
  };
  check(env, expected);
  await ok(env.w.request({ type: 'switch', windowId: b.mains()[0].id, wsId: ids.B }));
  check(env, expected);
  assert.equal(where(env, 'b9').tab.groupId, where(env, 'b1').tab.groupId);
});

test('Zwei Importe mit derselben Gruppen-ID in der Datei ergeben getrennte Gruppen', async () => {
  const env = await fresh();
  const neu = (group, names) => fileOf([{ name: 'Neu', color: '#abcdef', groups: [{ id: 'g', ...group }], tabs: names.map((n) => tab(n, 'g')) }]);
  await importFile(env, neu({ title: 'G', color: 'pink' }, ['n1', 'n2']), 'merge');
  // Der Zeitpunkt des Imports macht die Gruppenschlüssel eindeutig; die Uhr des Tests steht sonst
  await env.w.advance(1000);
  const res = await importFile(env, neu({ title: 'H', color: 'green' }, ['n3', 'n4']), 'merge');
  assert.deepEqual([res.created, res.merged, res.added], [0, 1, 2]);
  const expected = {
    Standard: [],
    Neu: [
      { url: 'n1', group: 'G', color: 'pink' },
      { url: 'n2', group: 'G', color: 'pink' },
      { url: 'n3', group: 'H', color: 'green' },
      { url: 'n4', group: 'H', color: 'green' },
    ],
    pinned: [],
  };
  check(env, expected);
  await cycle(env, ['Neu'], expected);
});

// ---------------------------------------------------------------- Ersetzen

const REPLACEMENT = fileOf(
  [
    { name: 'X', color: '#abcdef', emoji: '✨', groups: [{ id: 'g', title: 'G', color: 'pink' }], tabs: [tab('x1'), tab('x2', 'g'), tab('x3', 'g')] },
    { name: 'Y', color: '#fedcba', tabs: [tab('y1')] },
  ],
  [tab('p1'), tab('p9')],
);

test('Ersetzen ohne Bestätigung oder mit unbekannter Import-Art wird abgelehnt', async () => {
  const env = await setup(SPEC);
  const text = JSON.stringify(REPLACEMENT);
  await rejected(env, { type: 'import', text, mode: 'replace' }, /muss bestätigt werden/);
  await rejected(env, { type: 'import', text, mode: 'replace', confirmed: false }, /muss bestätigt werden/);
  await rejected(env, { type: 'import', text, mode: 'alles', confirmed: true }, /Unbekannte Import-Art/);
  await rejected(env, { type: 'import', text, confirmed: true }, /Unbekannte Import-Art/);
  check(env, ALL);
});

test('Ersetzen mit Bestätigung: alte Workspaces samt Ablagen sind weg, die neuen da', async () => {
  const env = await setup(SPEC);
  const { b } = env;
  const oldIds = Object.values(env.ids);
  for (const name of ['B', 'C']) assert.ok(b.windows.some((w) => b.stashOf(w) === env.ids[name]), `Ablage von ${name} fehlt vor dem Import`);

  const res = await importFile(env, REPLACEMENT, 'replace', true);
  assert.deepEqual(res, { created: 2, merged: 0, added: 4, skipped: 0, failed: 0, removed: 3, closed: 10, settings: 0, kept: 0, pinned: 1, pinnedSkipped: 1 });

  const now = envOf(b);
  assert.deepEqual(b.local.data.workspaces.map((w) => [w.name, w.color, w.emoji]), [
    ['X', '#abcdef', '✨'],
    ['Y', '#fedcba', ''],
  ]);
  assert.equal(b.local.data.lastWs, now.ids.X);
  assert.equal(shows(now, env.win), 'X');
  for (const id of oldIds) {
    assert.equal(id in b.local.data.backup, false, 'Sicherung eines alten Workspace ist noch da');
    assert.equal(b.windows.some((w) => b.stashOf(w) === id), false, 'Ablage eines alten Workspace ist noch offen');
    assert.equal(Object.values(b.session.data.windowWs).includes(id), false, 'ein Fenster zeigt noch einen alten Workspace');
  }
  assert.deepEqual(OLD_URLS.flatMap((u) => b.tabsByUrl(u)), [], 'Tabs der alten Workspaces sind noch offen');
  // Y hat noch kein Fenster, die angehefteten Tabs sind geblieben und um p9 ergänzt
  assert.equal(b.windows.length, 1);
  const expected = { X: ['x1', { url: 'x2', group: 'G', color: 'pink' }, { url: 'x3', group: 'G', color: 'pink' }], Y: ['y1'], pinned: ['p1', 'p2', 'p9'] };
  check(now, expected, { allowNewTab: false });
  await cycle(now, ['Y', 'X'], expected);
});

test('Rückgängig nach dem Ersetzen holt alle alten Workspaces vorn zurück, die importierten bleiben (#80)', async () => {
  const env = await setup(SPEC);
  const { b } = env;
  const before = plain(b.local.data.workspaces);
  await importFile(env, REPLACEMENT, 'replace', true);
  const now = envOf(b);
  assert.deepEqual(plain((await request(now, { type: 'state', windowId: now.win })).deleted), ['A', 'B', 'C']);

  await request(now, { type: 'undoDelete' });
  assert.deepEqual(plain(b.local.data.workspaces.slice(0, 3)), before);
  assert.deepEqual(b.local.data.workspaces.map((w) => w.name), ['A', 'B', 'C', 'X', 'Y']);
  assert.equal(shows(now, now.win), 'X');
  const expected = { ...ALL, X: ['x1', { url: 'x2', group: 'G', color: 'pink' }, { url: 'x3', group: 'G', color: 'pink' }], Y: ['y1'], pinned: ['p1', 'p2', 'p9'] };
  check(now, expected);
  await cycle(now, ['A', 'B', 'C'], expected);
});

test('Rückgängig nach dem Ersetzen holt auch den Workspace des übernommenen Fensters samt Tabs zurück (#342)', async () => {
  // A ist zu sehen und hat seit dem Zurückwechseln eine leere Ablage
  const env = await setup({ workspaces: { A: ['a1', 'a2', 'a3', 'a4'], B: ['b1', 'b2'] } });
  const { b } = env;
  const res = await importFile(env, fileOf([{ name: 'Neu', color: '#abcdef', tabs: ['a1', 'a2', 'a3', 'a4', 'n1'].map((n) => tab(n)) }]), 'replace', true);
  assert.equal(res.kept, 4);
  const now = envOf(b);
  assert.equal(shows(now, now.win), 'Neu');

  await request(now, { type: 'undoDelete' });
  await now.w.settle();
  const count = Object.fromEntries((await request(now, { type: 'state', windowId: now.win })).workspaces.map((w) => [w.name, w.count]));
  assert.deepEqual(count, { A: 4, B: 2, Neu: 5 });
  // Ein Wechsel zu A zeigt dessen Tabs wieder
  await ok(now.w.request({ type: 'switch', windowId: now.win, wsId: now.ids.A }));
  assert.equal(shows(now, now.win), 'A');
  const urls = b.mains()[0].tabs.map((t) => t.url).filter((u) => u !== NEWTAB);
  assert.deepEqual(urls, ['a1', 'a2', 'a3', 'a4'].map(url));
});

test('Rückgängig nach dem Ersetzen: Eine übernommene Ablage behält ihre noch ungesicherte Änderung (#385)', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1', 'b2', 'b3'] } });
  const { b, ids } = env;
  const at = where(env, 'b3');
  assert.equal(at.stash, true, 'Testfehler: b3 liegt nicht in einer Ablage');
  // Eine reine Adressänderung sichert erst nach bis zu 15 s, der Import kommt davor
  await b.chrome.tabs.update(at.tab.id, { url: url('b9') });
  assert.ok(!b.local.data.backup[ids.B].stash.some((e) => e.url === url('b9')), 'Testfehler: schon gesichert');
  const file = fileOf([{ name: 'A', color: '#abcdef', tabs: [tab('a1')] }, { name: 'B', color: '#abcdef', tabs: ['b1', 'b2', 'b9', 'b4'].map((n) => tab(n)) }]);
  await importFile(env, file, 'replace', true);
  const now = envOf(b);
  const stash = b.windows.find((w) => w.id === at.tab.windowId);
  assert.equal(stash && b.stashOf(stash), now.ids.B, 'Ablage von B wurde nicht übernommen');

  await request(now, { type: 'undoDelete' });
  await now.w.settle();
  const old = b.local.data.workspaces.find((w) => w.id === ids.B);
  assert.ok(old, 'B nicht zurückgeholt');
  const saved = (x) => [...(x.shown || []), ...(x.stash || [])].map((e) => e.url);
  assert.deepEqual(saved(b.local.data.backup[ids.B]), ['b1', 'b2', 'b9'].map(url));
});

test('Nach dem Ersetzen hat das Importfenster wieder den Fokus, seine Meldung bleibt sichtbar', async () => {
  // Frisches Profil mit einer geöffneten Seite: Der angezeigte Workspace hat noch keine Ablage
  const env = await fresh();
  const { b } = env;
  const main = b.mains()[0];
  await b.chrome.tabs.create({ windowId: main.id, url: url('z1') });
  await env.w.settle();
  // Die Importseite läuft wie aus dem Popup geöffnet in einem eigenen Popup-Fenster
  const popup = b.createWindow({ url: `${b.origin}transfer.html`, type: 'popup' });
  await env.w.settle();
  assert.equal(popup.focused, true);

  const calls = b.calls.length;
  const msg = { type: 'import', text: JSON.stringify(REPLACEMENT), mode: 'replace', confirmed: true };
  const res = plain(await ok(env.w.request(msg, popup.tabs[0].id)));
  assert.equal(res.removed, 1);
  // Der Wechsel legt eine Ablage für die alten Tabs an und holt dabei das Hauptfenster
  // nach vorn, wie im echten Browser
  const focused = b.calls.slice(calls).filter((c) => c.name === 'windows.update' && c.args[1].focused).map((c) => c.args[0]);
  assert.deepEqual(focused, [main.id, popup.id]);
  assert.equal(popup.focused, true, 'das Hauptfenster verdeckt die Abschlussmeldung');
  assert.equal(main.focused, false);

  await b.chrome.windows.remove(popup.id);
  await env.w.settle();
  check(envOf(b), { X: ['x1', { url: 'x2', group: 'G', color: 'pink' }, { url: 'x3', group: 'G', color: 'pink' }], Y: ['y1'], pinned: ['p1', 'p9'] });
});

test('Ersetzen durch den eigenen Export: Hauptfenster und Ablagen bleiben samt Tabs offen (#248)', async () => {
  const env = await source();
  const { b } = env;
  const file = await request(env, { type: 'export' });
  const oldIds = Object.values(env.ids);
  const before = tabIds(env);
  const stashes = Object.fromEntries(['B', 'C'].map((n) => [n, b.windows.find((w) => b.stashOf(w) === env.ids[n]).id]));

  const preview = await request(env, { type: 'importPreview', text: JSON.stringify(file) });
  assert.equal(preview.keep, 10);
  const res = await importFile(env, file, 'replace', true);
  assert.deepEqual(res, { created: 3, merged: 0, added: 10, skipped: 0, failed: 0, removed: 3, closed: 0, settings: 0, kept: 10, pinned: 0, pinnedSkipped: 2 });
  // A war zu sehen: Sein Fenster zeigt jetzt das importierte A. Die Ablagen von B und C
  // bleiben Ablagen und zeigen auf die neuen Workspaces. Kein Tab entsteht neu.
  assert.equal(shows(envOf(b), env.win), 'A');
  assert.deepEqual(tabIds(env), before, 'Tabs wurden geschlossen oder neu angelegt');
  // Die IDs der Datei sind noch vergeben, deshalb bekommen die neuen Workspaces eigene
  const now = envOf(b);
  for (const [n, id] of Object.entries(stashes)) assert.equal(b.stashOf(b.windows.find((w) => w.id === id)), now.ids[n], `Ablage von ${n}`);
  assert.equal(b.windows.length, 3);
  assert.deepEqual(b.local.data.workspaces.map((w) => w.name), ['C', 'A', 'B']);
  assert.deepEqual(b.local.data.workspaces.filter((w) => oldIds.includes(w.id)), []);
  assert.deepEqual(Object.values(b.local.data.stashWins).map((r) => r.ws).sort(), [now.ids.B, now.ids.C].sort());
  assert.deepEqual(Object.keys(b.local.data.backup).sort(), Object.values(now.ids).sort());
  check(now, ALL, { allowNewTab: false });
  await cycle(now, ['A', 'B', 'C'], ALL);
});

// Beim Einspielen eines früheren Stands bleibt eine unveränderte Ablage samt Tabs. Eine mit
// einem seither dazugekommenen Tab wird wie bisher geschlossen, ihr Workspace kommt aus der Datei (#248)
test('Ersetzen übernimmt nur Ablagen, deren Tabs alle zum Workspace der Datei gehören (#248)', async () => {
  const env = await setup(SPEC);
  const { b } = env;
  const file = await request(env, { type: 'export' });
  const stashB = b.windows.find((w) => b.stashOf(w) === env.ids.B).id;
  const stashC = b.windows.find((w) => b.stashOf(w) === env.ids.C).id;
  await b.chrome.tabs.create({ windowId: stashC, url: url('c9'), active: false });
  await env.w.settle();
  const before = tabIds(env);

  const res = await importFile(env, file, 'replace', true);
  assert.deepEqual([res.kept, res.closed, res.failed], [8, 3, 0]);
  const now = envOf(b);
  assert.equal(b.stashOf(b.windows.find((w) => w.id === stashB)), now.ids.B, 'Ablage von B wurde nicht übernommen');
  assert.equal(b.windows.some((w) => w.id === stashC), false, 'Ablage von C mit fremdem Tab ist noch offen');
  const after = tabIds(now);
  for (const n of ['a1', 'a4', 'b0', 'b1', 'b2', 'b3']) assert.equal(after[url(n)], before[url(n)], `${n} wurde neu angelegt`);
  check(now, ALL, { allowNewTab: false });
  await cycle(now, ['C', 'B', 'A'], ALL);
});

// Nach dem Umstieg auf die feste Erweiterungs-ID (#156) startet die Erweiterung mit leerem
// Speicher. Die alten Ablagen sind dann minimierte Fenster ohne Ablage-Seite.
test('Umstieg auf die feste ID: Ersetzen mit dem Export übernimmt Hauptfenster und alte Ablagen samt Tabs (#156)', async () => {
  const env = await source();
  const { b } = env;
  const file = await request(env, { type: 'export' });
  const tabsNow = () => b.windows.flatMap((w) => w.tabs.filter((t) => !t.url.startsWith(b.origin)).map((t) => t.id)).sort();
  const before = tabsNow();

  b.reloadExtension({ newId: 'hwsfesteid' });
  await b.worker.settle();
  const now = envOf(b);
  assert.deepEqual(b.local.data.workspaces.map((w) => w.name), ['Standard']);
  // Auch die leere Ablage des gezeigten A ist geblieben, mit einer neuen Tab-Seite
  assert.deepEqual(b.windows.map((w) => [w.state, b.stashOf(w)]), [['normal', null], ['minimized', null], ['minimized', null], ['minimized', null]]);

  const preview = await request(now, { type: 'importPreview', text: JSON.stringify(file) });
  // Die Ablage-Seite ist nicht angeheftet (#265), die neue Tab-Seite an ihrer Stelle auch nicht:
  // Sie zählt beim Workspace „Standard“ mit, beim Ersetzen aber nicht als geschlossener Tab
  assert.deepEqual([preview.current.map((w) => w.open), preview.keep], [[11], 10]);
  const res = await importFile(now, file, 'replace', true);
  assert.deepEqual(res, { created: 3, merged: 0, added: 10, skipped: 0, failed: 0, removed: 1, closed: 0, settings: 0, kept: 10, pinned: 0, pinnedSkipped: 2 });
  assert.deepEqual(b.local.data.workspaces, file.workspaces.map(({ id, name, color, emoji }) => ({ id, name, color, emoji })));
  assert.equal(shows(now, env.win), 'A');
  assert.deepEqual(b.windows.map((w) => w.state), ['normal', 'minimized', 'minimized']);
  assert.deepEqual(tabsNow(), before, 'Tabs wurden geschlossen oder neu angelegt');
  check(now, ALL, { allowNewTab: false });
  await cycle(now, ['B', 'C', 'A'], ALL);
});

test('Umstieg: Eine alte Ablage mit neuer Tab-Seite wird übernommen, die Tab-Seite zählt nicht mit', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const { b } = env;
  const stashB = b.windows.find((w) => b.stashOf(w) === env.ids.B);
  await b.chrome.tabs.create({ windowId: stashB.id, url: NEWTAB, active: false });
  await env.w.settle();
  const file = await request(env, { type: 'export' });
  assert.deepEqual(file.workspaces[1].tabs.map((t) => t.url), [url('b1'), NEWTAB]);
  const b1 = b.tabsByUrl(url('b1'))[0].id;

  b.reloadExtension({ newId: 'hwsfesteid' });
  await b.worker.settle();
  const res = await importFile(envOf(b), file, 'replace', true);
  assert.equal(res.kept, 3);
  assert.equal(b.stashOf(b.windows.find((w) => w.id === stashB.id)), env.ids.B, 'alte Ablage von B ist keine Ablage geworden');
  assert.deepEqual(b.tabsByUrl(url('b1')).map((t) => t.id), [b1], 'b1 wurde neu angelegt');
});

// Die Exportseite läuft in einem eigenen Popup-Fenster. Ist das einzige Hauptfenster dabei
// minimiert, ist es keine alte Ablage: Es bleibt Hauptfenster samt angehefteten Tabs (#380)
const importFromPopup = async (env, file) => {
  const { b } = env;
  const popup = b.createWindow({ url: `${b.origin}transfer.html`, type: 'popup' });
  await env.w.settle();
  const res = plain(await ok(env.w.request({ type: 'import', text: JSON.stringify(file), mode: 'replace', confirmed: true }, popup.tabs[0].id)));
  await b.chrome.windows.remove(popup.id);
  await env.w.settle();
  return res;
};

test('Ersetzen bei minimiertem Hauptfenster: Das übernommene Fenster bleibt Hauptfenster samt angehefteten Tabs (#380)', async () => {
  const env = await setup(SPEC);
  const { b } = env;
  const file = await request(env, { type: 'export' });
  const main = b.mains()[0];
  const pinned = main.tabs.filter((t) => t.pinned).map((t) => t.id);
  await b.chrome.windows.update(main.id, { state: 'minimized' });
  await env.w.settle();

  const res = await importFromPopup(env, file);
  assert.equal(res.closed, 0);
  const now = envOf(b);
  assert.equal(b.stashOf(main), null, 'das Hauptfenster wurde zur Ablage');
  assert.deepEqual(b.mains().map((w) => w.id), [main.id], 'ein neues Hauptfenster ist entstanden');
  assert.equal(shows(now, main.id), 'A');
  assert.deepEqual(main.tabs.filter((t) => t.pinned).map((t) => t.id), pinned, 'angeheftete Tabs wurden neu angelegt');
  assert.deepEqual(b.local.data.backupPinned.map((e) => e.url), SPEC.pinned.map(url));
  check(now, ALL, { allowNewTab: false });
  await cycle(now, ['B', 'C', 'A'], ALL);
});

test('Ersetzen bei minimiertem Hauptfenster mit nur einer neuen Tab-Seite: Das Fenster bleibt offen (#380)', async () => {
  const env = await fresh();
  const { b } = env;
  const main = b.mains()[0];
  await b.chrome.windows.update(main.id, { state: 'minimized' });
  await env.w.settle();

  await importFromPopup(env, REPLACEMENT);
  const now = envOf(b);
  assert.ok(b.windows.some((w) => w.id === main.id), 'das Hauptfenster wurde geschlossen');
  assert.deepEqual(b.mains().map((w) => w.id), [main.id], 'ein neues Hauptfenster ist entstanden');
  check(now, { X: ['x1', { url: 'x2', group: 'G', color: 'pink' }, { url: 'x3', group: 'G', color: 'pink' }], Y: ['y1'], pinned: ['p1', 'p9'] });
});

test('Ersetzen schließt kein minimiertes Fenster, das einen angehefteten Tab öfter hat als das Hauptfenster (#380)', async () => {
  const env = await fresh();
  const { b } = env;
  await b.chrome.tabs.create({ windowId: b.mains()[0].id, url: url('p1'), pinned: true });
  const extra = b.createWindow({ url: NEWTAB, state: 'minimized' });
  for (let i = 0; i < 2; i++) await b.chrome.tabs.create({ windowId: extra.id, url: url('p1'), pinned: true });
  await env.w.settle();

  await importFromPopup(env, REPLACEMENT);
  assert.ok(b.windows.some((w) => w.id === extra.id), 'das Fenster mit dem doppelten angehefteten Tab wurde geschlossen');
  assert.deepEqual(b.local.data.backupPinned.map((e) => e.url).sort(), ['p1', 'p1', 'p9'].map(url));
});

// Fehlen im übernommenen Fenster mehr Tabs, als gleichzeitig laden dürfen, kommt der Rest
// nach und nach und fehlt nicht in der Sicherung (#184)
test('Ersetzen: Ein übernommenes Fenster bekommt auch die zurückgestellten fehlenden Tabs (#184)', async () => {
  const A = Array.from({ length: 20 }, (_, i) => `a${i + 1}`);
  const env = await setup({ workspaces: { A: A.slice(0, 11), B: ['b1'] } });
  const { b } = env;
  const file = await request(env, { type: 'export' });
  file.workspaces[0].tabs.push(...A.slice(11).map((n) => tab(n)));
  const kept = b.tabsByUrl(url('a1'))[0].id;

  // Nur eine Sekunde: settle() ließe auch die Wartezeit der nicht fertig ladenden Tabs ablaufen
  b.holdLoads = true;
  let res = null;
  b.worker.send({ type: 'import', text: JSON.stringify(file), mode: 'replace', confirmed: true }).then((r) => (res = r));
  await b.worker.advance(1000);
  res = plain(await ok(res));
  assert.deepEqual([res.kept, res.added, res.failed], [12, 21, 0]);
  const now = envOf(b);
  const backupA = () => b.local.data.backup[now.ids.A];
  const saved = () => {
    const s = backupA();
    return [...(s.shown || []), ...(s.stash || []), ...(s.later || [])].map((e) => e.url);
  };
  assert.deepEqual(backupA().later.map((e) => e.url), A.slice(17).map(url), 'zurückgestellt');
  assert.deepEqual(saved(), A.map(url), 'Sicherung direkt nach dem Import');
  b.releaseLoads();
  await b.worker.settle();
  assert.equal(shows(now, now.win), 'A');
  assert.deepEqual(b.tabsByUrl(url('a1')).map((t) => t.id), [kept], 'a1 wurde neu angelegt');
  check(now, { A, B: ['b1'], pinned: [] });
  assert.deepEqual(saved(), A.map(url));
  const again = await request(now, { type: 'export' });
  assert.deepEqual(again.workspaces[0].tabs.map((t) => t.url), A.map(url));
});

// Ersetzen übernimmt ein Fenster samt Tabs, die seit dem Export umsortiert oder anders
// gruppiert wurden: Danach gelten Reihenfolge und Gruppen der Datei, die Tabs bleiben (#230, #231)
const tabsOf = (b, windowId) => b.windows.find((w) => w.id === windowId).tabs.filter((t) => !t.pinned);
const layoutOf = (file) => file.workspaces.map(({ name, groups, tabs }) => ({ name, groups, tabs }));

async function replaceAfter(spec, change) {
  const env = await setup(spec);
  const { b } = env;
  const file = await request(env, { type: 'export' });
  await change(b, env.win);
  await env.w.settle();
  const before = tabsOf(b, env.win).map((t) => t.id).sort();
  const res = await importFile(env, file, 'replace', true);
  const now = envOf(b);
  assert.equal(shows(now, now.win), 'A');
  assert.deepEqual(tabsOf(b, now.win).map((t) => t.id).sort(), before, 'Tabs wurden geschlossen oder neu angelegt');
  assert.deepEqual(layoutOf(await request(now, { type: 'export' })), layoutOf(file), 'erneuter Export weicht von der Datei ab');
  return { now, res };
}

test('Ersetzen stellt die Reihenfolge der Datei in einem übernommenen Fenster her (#231)', async () => {
  const { now, res } = await replaceAfter({ workspaces: { A: ['a1', 'a2', 'a3'], B: ['b1'] } }, async (b, win) => {
    await b.chrome.tabs.move(b.tabsByUrl(url('a3'))[0].id, { index: 0 });
  });
  assert.deepEqual([res.kept, res.failed], [4, 0]);
  assert.deepEqual(tabsOf(now.b, now.win).map((t) => t.url), ['a1', 'a2', 'a3'].map(url));
  check(now, { A: ['a1', 'a2', 'a3'], B: ['b1'], pinned: [] });
});

test('Ersetzen stellt Titel, Farbe und Einklappen der Gruppen in einem übernommenen Fenster her (#230)', async () => {
  const A = ['a1', { url: 'a2', group: 'Lernen', color: 'blue' }, { url: 'a3', group: 'Lernen', color: 'blue' }];
  const { now } = await replaceAfter({ workspaces: { A, B: ['b1'] } }, async (b) => {
    await b.chrome.tabGroups.update(b.tabsByUrl(url('a2'))[0].groupId, { title: 'Original', color: 'red', collapsed: true });
  });
  check(now, { A, B: ['b1'], pinned: [] });
});

test('Ersetzen: Lassen sich Tabs und Gruppen nicht abfragen, bekommen die Gruppen die Angaben der Datei trotzdem (#230)', async () => {
  const A = ['a1', { url: 'a2', group: 'Lernen', color: 'blue' }, { url: 'a3', group: 'Lernen', color: 'blue' }];
  const { now } = await replaceAfter({ workspaces: { A, B: ['b1'] } }, async (b) => {
    await b.chrome.tabGroups.update(b.tabsByUrl(url('a2'))[0].groupId, { title: 'Original' });
    b.fail('tabs.query', { when: (q) => q?.windowId !== undefined });
    b.fail('tabGroups.query', { when: (q) => q?.windowId !== undefined });
  });
  check(now, { A, B: ['b1'], pinned: [] });
});

test('Ersetzen stellt die Gruppenzugehörigkeit in einem übernommenen Fenster her (#230)', async () => {
  const A = [{ url: 'a1', group: 'Lernen', color: 'blue' }, { url: 'a2', group: 'Lernen', color: 'blue' }, 'a3', { url: 'a4', group: 'Lesen', color: 'red', collapsed: true }];
  const { now } = await replaceAfter({ workspaces: { A, B: ['b1'] } }, async (b) => {
    const id = (n) => b.tabsByUrl(url(n))[0].id;
    await b.chrome.tabs.ungroup([id('a2'), id('a4')]);
    await b.chrome.tabs.group({ tabIds: [id('a3')], groupId: b.tabsByUrl(url('a1'))[0].groupId });
  });
  check(now, { A, B: ['b1'], pinned: [] });
});

test('Ersetzen: Scheitert das Umsortieren im übernommenen Fenster, entstehen die Gruppen der Datei trotzdem (#230)', async () => {
  const A = [{ url: 'a1', group: 'Lernen', color: 'blue' }, { url: 'a2', group: 'Lernen', color: 'blue' }, 'a3'];
  const env = await setup({ workspaces: { A, B: ['b1'] } });
  const { b } = env;
  const file = await request(env, { type: 'export' });
  await b.chrome.tabs.ungroup(b.tabsByUrl(url('a2'))[0].id);
  await env.w.settle();
  const before = tabsOf(b, env.win).map((t) => t.id).sort();
  b.fail('tabs.move', { when: (ids) => Array.isArray(ids) });
  const res = await importFile(env, file, 'replace', true);
  const now = envOf(b);
  assert.deepEqual([res.kept, res.failed], [4, 0]);
  assert.deepEqual(tabsOf(b, now.win).map((t) => t.id).sort(), before);
  check(now, { A, B: ['b1'], pinned: [] });
});

test('Ersetzen ordnet gleiche Adressen in verschiedenen Gruppen wieder richtig zu (#230)', async () => {
  const spec = { workspaces: { A: [{ url: 'a1', group: 'X', color: 'red' }, { url: 'a2', group: 'X', color: 'red' }, { url: 'a1', group: 'Y', color: 'blue' }], B: ['b1'] } };
  let ids;
  const { now } = await replaceAfter(spec, async (b, win) => {
    const y = b.tabsByUrl(url('a1')).find((t) => b.groups.get(t.groupId).title === 'Y');
    await b.chrome.tabGroups.move(y.groupId, { windowId: win, index: 0 });
    ids = Object.fromEntries(b.tabsByUrl(url('a1')).map((t) => [b.groups.get(t.groupId).title, t.id]));
  });
  // Jeder der beiden gleichen Tabs bleibt in seiner Gruppe, samt Verlauf
  assert.deepEqual(Object.fromEntries(now.b.tabsByUrl(url('a1')).map((t) => [now.b.groups.get(t.groupId).title, t.id])), ids);
});

test('Ersetzen ordnet gleiche Adressen auch in gleich benannten Gruppen über ihre übrigen Tabs zu (#230)', async () => {
  // Zwei Gruppen „G“, rot: a1 mit a2 und a1 mit a3
  const ids = {};
  const sibling = (b, t) => b.windows.flatMap((w) => w.tabs).find((x) => x.groupId === t.groupId && x.id !== t.id).url;
  const env = await setup({ workspaces: { A: ['a1', 'a2', 'a3', 'a1'], B: ['b1'] } });
  const { b } = env;
  const [first, second] = b.tabsByUrl(url('a1'));
  for (const tabIds of [[first.id, b.tabsByUrl(url('a2'))[0].id], [b.tabsByUrl(url('a3'))[0].id, second.id]]) {
    await b.chrome.tabGroups.update(await b.chrome.tabs.group({ tabIds }), { title: 'G', color: 'red' });
  }
  await env.w.settle();
  const file = await request(env, { type: 'export' });
  await b.chrome.tabGroups.move((await b.chrome.tabs.get(second.id)).groupId, { windowId: env.win, index: 0 });
  await env.w.settle();
  for (const t of b.tabsByUrl(url('a1'))) ids[sibling(b, t)] = t.id;
  await importFile(env, file, 'replace', true);
  const now = envOf(b);
  assert.deepEqual(layoutOf(await request(now, { type: 'export' })), layoutOf(file));
  assert.deepEqual(Object.fromEntries(b.tabsByUrl(url('a1')).map((t) => [sibling(b, t), t.id])), ids, 'a1 hat die Gruppe gewechselt');
});

test('Ersetzen ordnet gleiche Adressen in zwei Gruppen mit je einem Tab nach Titel und Farbe zu (#230)', async () => {
  const spec = { workspaces: { A: [{ url: 'a1', group: 'X', color: 'red' }, { url: 'a1', group: 'Y', color: 'blue' }, 'a2'], B: ['b1'] } };
  let ids;
  const byTitle = (b) => Object.fromEntries(b.tabsByUrl(url('a1')).map((t) => [b.groups.get(t.groupId).title, t.id]));
  const { now } = await replaceAfter(spec, async (b, win) => {
    const y = b.tabsByUrl(url('a1')).find((t) => b.groups.get(t.groupId).title === 'Y');
    await b.chrome.tabGroups.move(y.groupId, { windowId: win, index: 0 });
    ids = byTitle(b);
  });
  assert.deepEqual(byTitle(now.b), ids, 'a1 hat die Gruppe gewechselt');
});

test('Ersetzen ordnet gleiche Adressen in gleich benannten Ein-Tab-Gruppen nach dem Einklappen zu (#230)', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a1', 'a2'], B: ['b1'] } });
  const { b } = env;
  const [open, shut] = b.tabsByUrl(url('a1'));
  for (const [t, collapsed] of [[open, false], [shut, true]]) {
    await b.chrome.tabGroups.update(await b.chrome.tabs.group({ tabIds: [t.id] }), { title: 'G', color: 'red', collapsed });
  }
  await env.w.settle();
  const file = await request(env, { type: 'export' });
  await b.chrome.tabGroups.move((await b.chrome.tabs.get(shut.id)).groupId, { windowId: env.win, index: 0 });
  await env.w.settle();
  const byState = () => Object.fromEntries(b.tabsByUrl(url('a1')).map((t) => [b.groups.get(t.groupId).collapsed, t.id]));
  const ids = byState();
  await importFile(env, file, 'replace', true);
  assert.deepEqual(layoutOf(await request(envOf(b), { type: 'export' })), layoutOf(file));
  assert.deepEqual(byState(), ids, 'a1 hat die Gruppe gewechselt');
});

test('Ersetzen ordnet gleiche Adressen in umgefärbten Ein-Tab-Gruppen nach dem Titel zu, nicht nach dem Einklappen (#230)', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a1', 'a2'], B: ['b1'] } });
  const { b } = env;
  const [x, y] = b.tabsByUrl(url('a1'));
  for (const [t, title, color, collapsed] of [[x, 'X', 'red', false], [y, 'Y', 'blue', true]]) {
    await b.chrome.tabGroups.update(await b.chrome.tabs.group({ tabIds: [t.id] }), { title, color, collapsed });
  }
  await env.w.settle();
  const file = await request(env, { type: 'export' });
  for (const [t, color] of [[x, 'green'], [y, 'yellow']]) {
    await b.chrome.tabGroups.update((await b.chrome.tabs.get(t.id)).groupId, { color, collapsed: true });
  }
  await env.w.settle();
  await importFile(env, file, 'replace', true);
  assert.deepEqual(layoutOf(await request(envOf(b), { type: 'export' })), layoutOf(file));
  const byTitle = Object.fromEntries(b.tabsByUrl(url('a1')).map((t) => [b.groups.get(t.groupId).title, t.id]));
  assert.deepEqual(byTitle, { X: x.id, Y: y.id }, 'a1 hat die Gruppe gewechselt');
});

// Verschiebt der Nutzer während des Imports einen Tab, gilt der aktuelle Stand, nicht der vom Scan
test('Ersetzen ordnet nach dem aktuellen Stand des übernommenen Fensters (#231)', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2', 'a3'], B: ['b1'] } });
  const { b } = env;
  const file = await request(env, { type: 'export' });
  b.during(
    'tabs.query',
    () => {
      const w = b.findWin(env.win);
      b.moveTab(w.tabs.find((t) => t.url === url('a3')), w, w, 0);
    },
    { when: (q) => q?.windowId === env.win },
  );
  await importFile(env, file, 'replace', true);
  const now = envOf(b);
  assert.deepEqual(tabsOf(b, now.win).map((t) => t.url), ['a1', 'a2', 'a3'].map(url));
  check(now, { A: ['a1', 'a2', 'a3'], B: ['b1'], pinned: [] });
});

test('Ersetzen: Ein teilweise übernommenes Fenster bekommt die fehlenden Tabs in ihre Gruppe (#230)', async () => {
  const env = await setup({ workspaces: { A: ['a1', { url: 'a2', group: 'Lernen', color: 'blue' }, 'a5'], B: ['b1'] } });
  const { b } = env;
  const file = await request(env, { type: 'export' });
  // Mehr als die Hälfte ist offen, das Fenster wird übernommen
  file.workspaces[0].tabs.splice(2, 0, tab('a3', file.workspaces[0].groups[0].id));
  file.workspaces[0].tabs.push(tab('a4'));
  await b.chrome.tabGroups.update(b.tabsByUrl(url('a2'))[0].groupId, { color: 'red' });
  await env.w.settle();
  const kept = tabsOf(b, env.win).map((t) => t.id);
  const res = await importFile(env, file, 'replace', true);
  const now = envOf(b);
  assert.deepEqual([res.kept, res.failed], [4, 0]);
  assert.deepEqual(tabsOf(b, now.win).filter((t) => kept.includes(t.id)).map((t) => t.id), kept);
  // Der gruppierte fehlende Tab tritt seiner Gruppe bei, der übrige kommt hinten dazu
  assert.deepEqual(tabsOf(b, now.win).map((t) => t.url), ['a1', 'a2', 'a3', 'a5', 'a4'].map(url));
  check(now, { A: ['a1', { url: 'a2', group: 'Lernen', color: 'blue' }, { url: 'a3', group: 'Lernen', color: 'blue' }, 'a5', 'a4'], B: ['b1'], pinned: [] });
});

// Fenster 1 hat p1 einmal angeheftet, ein zweites Hauptfenster mit C zweimal
async function pinnedTwiceInSecondWindow() {
  const env = await setup(SPEC);
  const { b } = env;
  const win2 = (await b.chrome.windows.create({ focused: true })).id;
  await env.w.settle();
  await ok(env.w.request({ type: 'switch', windowId: win2, wsId: env.ids.C }));
  for (let i = 0; i < 2; i++) {
    const t = await b.chrome.tabs.create({ windowId: win2, url: url('p1'), active: false });
    await b.chrome.tabs.update(t.id, { pinned: true });
  }
  await env.w.settle();
  assert.deepEqual(b.local.data.backupPinned.map((e) => e.url), ['p1', 'p2', 'p1'].map(url));
  return env;
}

test('Export zählt angeheftete Tabs wie die Sicherung: doppelte in einem Fenster bleiben erhalten', async () => {
  const env = await pinnedTwiceInSecondWindow();
  const file = await request(env, { type: 'export' });
  assert.deepEqual(file.pinned.map((e) => e.url), ['p1', 'p2', 'p1'].map(url));
});

test('Rundlauf mit zwei Fenstern: der eigene Export ergänzt keine angehefteten Tabs', async () => {
  for (const mode of ['merge', 'replace']) {
    const env = await pinnedTwiceInSecondWindow();
    const text = JSON.stringify(await request(env, { type: 'export' }));
    const preview = await request(env, { type: 'importPreview', text });
    assert.deepEqual([preview.pinned, preview.pinnedAdd], [3, 0], mode);
    const res = await request(env, { type: 'import', text, mode, confirmed: true });
    assert.deepEqual([res.pinned, res.pinnedSkipped], [0, 3], mode);
    await env.w.settle();
    const first = env.b.windows.find((w) => w.id === env.win).tabs.filter((t) => t.pinned).map((t) => t.url);
    assert.deepEqual(first, ['p1', 'p2'].map(url), mode);
    assert.deepEqual(env.b.local.data.backupPinned.map((e) => e.url), ['p1', 'p2', 'p1'].map(url), mode);
  }
});

test('Import ergänzt angeheftete Tabs, bis die Sicherung sie so oft enthält wie die Datei', async () => {
  for (const mode of ['merge', 'replace']) {
    const env = await pinnedTwiceInSecondWindow();
    await importFile(env, fileOf([{ name: 'N', color: '#abcdef', tabs: [tab('n1')] }], [tab('p1'), tab('p1'), tab('p1')]), mode, true);
    await env.w.settle();
    const saved = env.b.local.data.backupPinned.map((e) => e.url);
    assert.equal(saved.filter((u) => u === url('p1')).length, 3, mode);
  }
});

// ---------------------------------------------------------------- Einstellungen (#161)

const SETTINGS = { muteStash: true, unloadAfter: 30, autoBackup: 7, wsKeys: true, accent: '#ff8800' };
const settingsOf = (b) => {
  const { muteStash, unloadAfter, autoBackup, wsKeys, accent } = b.local.data;
  return { muteStash, unloadAfter, autoBackup, wsKeys, accent };
};

test('Einstellungen kommen mit dem Export in ein neues Profil, bei beiden Arten', async () => {
  const src = await source();
  await ok(src.w.request({ type: 'muteStash', on: true }));
  await ok(src.w.request({ type: 'unloadAfter', minutes: 30 }));
  await ok(src.w.request({ type: 'autoBackup', days: 7 }));
  await ok(src.w.request({ type: 'wsKeys', on: true }));
  await ok(src.w.request({ type: 'accent', accent: '#ff8800' }));
  const file = await request(src, { type: 'export' });
  assert.deepEqual(file.settings, SETTINGS);

  for (const mode of ['merge', 'replace']) {
    const dst = await fresh();
    const text = JSON.stringify(file);
    const preview = await request(dst, { type: 'importPreview', text });
    assert.deepEqual(preview.settings, Object.entries(SETTINGS).map(([key, value]) => ({ key, value, changed: true })), mode);
    assert.equal(dst.b.local.data.unloadAfter, undefined, `${mode}: die Vorschau hat etwas gesetzt`);

    const res = await importFile(dst, file, mode, true);
    assert.equal(res.settings, 5, mode);
    assert.deepEqual(settingsOf(dst.b), SETTINGS, mode);
    // Die Wecker laufen wie nach dem Einstellen im Popup bzw. auf der Exportseite
    assert.ok(dst.b.alarms.has('unload'), mode);
    assert.equal(dst.b.alarms.get('autoBackup')?.periodInMinutes, 60, mode);
    // Die Ablagen sind stumm. Importierte Workspaces bekommen ihre Ablage beim Wechseln.
    for (const name of ['C', 'A']) await ok(dst.w.request({ type: 'switch', windowId: dst.win, wsId: dst.ids[name] }));
    await dst.w.settle();
    const stashed = dst.b.windows.filter((w) => !dst.b.mains().includes(w)).flatMap((w) => w.tabs.slice(1));
    assert.ok(stashed.length, mode);
    // Entladene Tabs erst, sobald sie wieder laden (#390)
    for (const t of stashed.filter((t) => t.discarded)) await dst.b.chrome.tabs.reload(t.id);
    await dst.w.settle();
    assert.ok(stashed.every((t) => t.mutedInfo?.muted), `${mode}: Ablagen nicht stumm`);
    assert.deepEqual(content(await request(dst, { type: 'export' })).settings, SETTINGS, mode);

    // Derselbe Import noch einmal ändert keine Einstellung
    const again = await request(dst, { type: 'importPreview', text });
    assert.ok(again.settings.every((s) => !s.changed), mode);
    assert.equal((await importFile(dst, file, 'merge')).settings, 0, mode);
  }
});

test('Ungültige Einstellungen werden übergangen, Dateien ohne Einstellungen ändern keine', async () => {
  const env = await setup(SPEC);
  await ok(env.w.request({ type: 'unloadAfter', minutes: 15 }));
  const ws = [{ name: 'N', color: '#abcdef', tabs: [tab('n1')] }];

  // Ältere Datei ohne „settings“
  const old = fileOf(ws);
  assert.deepEqual((await request(env, { type: 'importPreview', text: JSON.stringify(old) })).settings, []);
  assert.equal((await importFile(env, old, 'merge')).settings, 0);
  assert.deepEqual(settingsOf(env.b), { muteStash: undefined, unloadAfter: 15, autoBackup: undefined, wsKeys: undefined, accent: undefined });

  // Kaputte Werte lehnen die Datei nicht ab, nur der gültige wird übernommen
  for (const settings of [null, 'an', [true], { muteStash: 'ja', unloadAfter: 7, autoBackup: 2, wsKeys: 1, accent: 'rot' }]) {
    const f = { ...fileOf(ws), settings };
    assert.deepEqual((await request(env, { type: 'importPreview', text: JSON.stringify(f) })).settings, [], JSON.stringify(settings));
    assert.equal((await importFile(env, f, 'merge')).settings, 0);
  }
  const mixed = { ...fileOf(ws), settings: { muteStash: 1, unloadAfter: '30', autoBackup: 1 } };
  assert.deepEqual((await request(env, { type: 'importPreview', text: JSON.stringify(mixed) })).settings, [{ key: 'autoBackup', value: 1, changed: true }]);
  assert.equal((await importFile(env, mixed, 'merge')).settings, 1);
  assert.deepEqual(settingsOf(env.b), { muteStash: undefined, unloadAfter: 15, autoBackup: 1, wsKeys: undefined, accent: undefined });
});

test('Eigene Tasten kommen mit dem Export mit, doppelte behält nur einer', async () => {
  const src = await source();
  await ok(src.w.request({ type: 'update', wsId: src.ids.A, patch: { key: 'U' } }));
  const file = await request(src, { type: 'export' });
  assert.deepEqual(file.workspaces.filter((w) => w.key).map((w) => [w.name, w.key]), [['A', 'u']]);
  const keys = (b) => b.local.data.workspaces.filter((w) => w.key).map((w) => `${w.name}:${w.key}`);
  const ws = ['X', 'Y', 'Z'].map((name, i) => ({ name, color: '#abcdef', key: ['u', 'u', '/'][i], tabs: [tab(`k${i}`)] }));
  // Zusammenführen: Die Taste hat hier schon A
  await importFile(src, fileOf(ws), 'merge');
  assert.deepEqual(keys(src.b), ['A:u']);
  const dst = await fresh();
  await importFile(dst, fileOf(ws), 'replace', true);
  assert.deepEqual(keys(dst.b), ['X:u']);
  // Zurückgeholt wird ein Workspace ohne die inzwischen anders vergebene Taste
  await ok(src.w.request({ type: 'delete', wsId: src.ids.A }));
  await ok(src.w.request({ type: 'update', wsId: src.ids.B, patch: { key: 'u' } }));
  await ok(src.w.request({ type: 'undoDelete' }));
  assert.deepEqual(keys(src.b), ['B:u']);
});

// ---------------------------------------------------------------- Importgrenzen (#232)

const manyWs = (n, prefix = 'large') =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, name: `Workspace ${i}`, color: '#123456', tabs: [] }));
const manyTabs = (n, prefix = 't') =>
  Array.from({ length: n }, (_, i) => ({ url: `https://${prefix}-${i}.example/`, title: '' }));

test('Zusammenführen lehnt mehr als 500 Workspaces vorab ab, Ersetzen bleibt möglich und wieder importierbar (#232)', async () => {
  const env = await fresh();
  const text = JSON.stringify(fileOf(manyWs(500)));

  const preview = await request(env, { type: 'importPreview', text });
  assert.match(preview.mergeError, /Höchstens 500 Workspaces möglich \(501/);
  assert.equal(preview.replaceError, null);

  await rejected(env, { type: 'import', text, mode: 'merge' }, /Höchstens 500 Workspaces möglich \(501/);
  assert.equal(env.b.local.data.workspaces.length, 1);

  // Ersetzen ergibt genau 500 Workspaces und bleibt wieder importierbar
  const rep = await request(env, { type: 'import', text, mode: 'replace', confirmed: true });
  assert.equal(rep.created, 500);
  assert.equal(env.b.local.data.workspaces.length, 500);
  const again = await request(env, { type: 'export' });
  assert.equal(again.workspaces.length, 500);
  const rePreview = await request(env, { type: 'importPreview', text: JSON.stringify(again) });
  assert.equal(rePreview.mergeError, null);
  assert.equal(rePreview.replaceError, null);

  // Zusammenführen in bestehende Workspaces bei genau 500 Workspaces bleibt erlaubt
  const patch = fileOf([{ id: 'large0', name: 'Workspace 0', color: '#123456', tabs: [tab('extra')] }]);
  const merged = await importFile(env, patch, 'merge');
  assert.deepEqual([merged.created, merged.merged, merged.added], [0, 1, 1]);
  assert.equal(env.b.local.data.workspaces.length, 500);
});

test('Neuer Workspace und Rückgängig überschreiten die Grenze von 500 Workspaces nicht (#232)', async () => {
  const env = await fresh();
  await request(env, { type: 'import', text: JSON.stringify(fileOf(manyWs(499))), mode: 'replace', confirmed: true });
  assert.equal(env.b.local.data.workspaces.length, 499);

  // 500. Workspace klappt noch
  const ws500 = await request(env, { type: 'create', name: 'Nr500' });
  assert.equal(ws500.name, 'Nr500');
  assert.equal(env.b.local.data.workspaces.length, 500);

  // 501. Workspace scheitert vor jeder Änderung
  await rejected(env, { type: 'create', name: 'ZuViel' }, /Höchstens 500 Workspaces möglich \(501/);
  assert.equal(env.b.local.data.workspaces.length, 500);

  // Löschen (499), neuen anlegen (500): Rückgängig würde 501 ergeben und wird abgelehnt
  await ok(env.w.request({ type: 'delete', wsId: ws500.id }));
  assert.equal(env.b.local.data.workspaces.length, 499);
  await request(env, { type: 'create', name: 'Ersatz' });
  assert.equal(env.b.local.data.workspaces.length, 500);
  await rejected(env, { type: 'undoDelete' }, /Höchstens 500 Workspaces möglich \(501/);
  assert.equal(env.b.local.data.workspaces.length, 500);
  assert.equal(env.b.local.data.deleted.length, 1);

  // Eigener Export bleibt wieder importierbar
  const exported = await request(env, { type: 'export' });
  assert.equal(exported.workspaces.length, 500);
  assert.equal((await request(env, { type: 'importPreview', text: JSON.stringify(exported) })).replaceError, null);
});

test('Tab-Grenze von 20000 gilt samt angehefteten Tabs beim Zusammenführen und Ersetzen (#232)', async () => {
  const env = await fresh();
  // Ausgangsbestand: Standard (1 neuer Tab) + W1 (15000 Tabs) = 15001 Tabs
  const first = fileOf([{ id: 'w1', name: 'W1', color: '#123456', tabs: manyTabs(15000, 'a') }]);
  await importFile(env, first, 'merge');

  // 5000 neue Tabs ergäben 20001 -> Zusammenführen wird vorab abgelehnt, Ersetzen klappt
  const second = fileOf([{ id: 'w2', name: 'W2', color: '#123456', tabs: manyTabs(5000, 'b') }]);
  const prev = await request(env, { type: 'importPreview', text: JSON.stringify(second) });
  assert.match(prev.mergeError, /Höchstens 20000 Tabs.*20001/);
  assert.equal(prev.replaceError, null);
  await rejected(env, { type: 'import', text: JSON.stringify(second), mode: 'merge' }, /Höchstens 20000 Tabs.*20001/);

  // Genau 4999 neue Tabs -> 20000 gesamt, klappt; danach 1 weiterer angehefteter Tab scheitert
  const fit = fileOf([{ id: 'w2', name: 'W2', color: '#123456', tabs: manyTabs(4999, 'b') }]);
  await importFile(env, fit, 'merge');
  await rejected(env, { type: 'import', text: JSON.stringify(fileOf([{ id: 'w1', name: 'W1', color: '#123456', tabs: [] }], [tab('p1')])), mode: 'merge' }, /Höchstens 20000 Tabs.*20001/);

  // Doppelte URLs fügen nichts hinzu und bleiben bei 20000 erlaubt
  const dup = await importFile(env, fileOf([{ id: 'w1', name: 'W1', color: '#123456', tabs: manyTabs(5, 'a') }]), 'merge');
  assert.equal(dup.added, 0);

  // Ersetzen behält offene angeheftete Tabs: 2 angeheftete + 19999 in der Datei = 20001 -> abgelehnt
  const env2 = await setup({ pinned: ['p1', 'p2'], workspaces: { A: ['a1'] } });
  const big = JSON.stringify(fileOf([{ id: 'big', name: 'Big', color: '#123456', tabs: manyTabs(19999, 'x') }]));
  const prev2 = await request(env2, { type: 'importPreview', text: big });
  assert.match(prev2.replaceError, /Höchstens 20000 Tabs.*20001/);
  await rejected(env2, { type: 'import', text: big, mode: 'replace', confirmed: true }, /Höchstens 20000 Tabs.*20001/);

  // 2 angeheftete + 1 + 19997 in der Datei = 20000 -> erlaubt und wieder importierbar
  const exact = JSON.stringify(fileOf([
    { id: 'first', name: 'First', color: '#123456', tabs: [tab('f1')] },
    { id: 'big', name: 'Big', color: '#123456', tabs: manyTabs(19997, 'x') },
  ]));
  await request(env2, { type: 'import', text: exact, mode: 'replace', confirmed: true });
  const exp2 = await request(env2, { type: 'export' });
  assert.equal(exp2.pinned.length + exp2.workspaces.reduce((n, w) => n + w.tabs.length, 0), 20000);
  assert.equal((await request(env2, { type: 'importPreview', text: JSON.stringify(exp2) })).replaceError, null);

  // Leerer erster Workspace beim Ersetzen öffnet eine neue Tab-Seite: 0 + 20000 + 1 = 20001 -> abgelehnt
  const env3 = await fresh();
  const emptyFirst = JSON.stringify(fileOf([
    { id: 'e', name: 'Leer', color: '#123456', tabs: [] },
    { id: 'f', name: 'Voll', color: '#123456', tabs: manyTabs(20000, 'z') },
  ]));
  await rejected(env3, { type: 'import', text: emptyFirst, mode: 'replace', confirmed: true }, /Höchstens 20000 Tabs.*20001/);
});

test('Größengrenze von 50 MiB wird bei Datei, Zusammenführen und neuem Workspace geprüft (#232)', async () => {
  const env = await fresh();
  const bigUrl = (n) => `https://example.com/${n}/${'a'.repeat(1800000)}`;

  // Datei über 50 MiB wird schon vom Parser abgelehnt
  const hugeFile = fileOf([{ id: 'h', name: 'Huge', color: '#123456', tabs: Array.from({ length: 30 }, (_, i) => ({ url: bigUrl(`h${i}`), title: '' })) }]);
  await rejected(env, { type: 'importPreview', text: JSON.stringify(hugeFile) }, /Datei ist zu groß/);

  // Zwei je ~28 MiB große Dateien: erste geht rein, Zusammenführen der zweiten überschreitet 50 MiB
  const head = { id: 'h0', name: 'Head', color: '#123456', tabs: [tab('h0')] };
  const partA = fileOf([head, { id: 'a', name: 'A', color: '#123456', tabs: Array.from({ length: 16 }, (_, i) => ({ url: bigUrl(`a${i}`), title: '' })) }]);
  const partB = fileOf([{ id: 'b', name: 'B', color: '#123456', tabs: Array.from({ length: 16 }, (_, i) => ({ url: bigUrl(`b${i}`), title: '' })) }]);
  await importFile(env, partA, 'replace', true);
  const textB = JSON.stringify(partB);
  const prev = await request(env, { type: 'importPreview', text: textB });
  assert.match(prev.mergeError, /50 MiB/);
  assert.equal(prev.replaceError, null);
  await rejected(env, { type: 'import', text: textB, mode: 'merge' }, /50 MiB/);

  // Bestand knapp unter 50 MiB: ein weiterer Workspace würde 50 MiB überschreiten und wird abgelehnt
  const pad = Array.from({ length: 29 }, (_, i) => ({ url: bigUrl(`p${i}`), title: '' }));
  const base = fileOf([head, { id: 'p', name: 'P', color: '#123456', tabs: pad }]);
  await importFile(env, base, 'replace', true);
  const curSize = Buffer.byteLength(JSON.stringify(await request(env, { type: 'export' }), null, 2) + '\n');
  const rem = 50 * 1024 * 1024 - curSize;
  assert.ok(rem > 200 && rem < 2000000, `Restgröße unerwartet: ${rem}`);
  // Bis wenige Bytes vor die Grenze auffüllen
  const filler = `https://example.com/fill/${'x'.repeat(rem - 120)}`;
  const created = await env.b.chrome.tabs.create({ windowId: env.win, url: filler, active: false });
  env.b.findTab(created.id).t.title = '';
  await env.w.settle();
  const near = Buffer.byteLength(JSON.stringify(await request(env, { type: 'export' }), null, 2) + '\n');
  assert.ok(near <= 50 * 1024 * 1024 && 50 * 1024 * 1024 - near < 100, `sollte knapp unter 50 MiB liegen, ist ${near}`);
  await rejected(env, { type: 'create', name: 'Ueberlauf' }, /50 MiB/);
});

test('Überlange Tab- und Gruppentitel werden beim Export gekürzt, der Export bleibt importierbar (#232)', async () => {
  const env = await setup({ workspaces: { A: [{ url: 'a1', group: 'G', color: 'blue' }] } });
  const longTitle = `${'t'.repeat(9999)}🎓rest`;
  env.b.windows[0].tabs[0].title = longTitle;
  const g = env.b.groups.get(env.b.windows[0].tabs[0].groupId);
  g.title = longTitle;
  const file = await request(env, { type: 'export' });
  assert.equal(file.workspaces[0].tabs[0].title, 't'.repeat(9999));
  assert.equal(file.workspaces[0].groups[0].title, 't'.repeat(9999));
  const dst = await fresh();
  await importFile(dst, file, 'replace', true);
  assert.equal(dst.b.local.data.workspaces[0].name, 'A');
});

test('Doppelte IDs beim Sortieren werden entdoppelt, der Export bleibt importierbar (#233)', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const { ids, b } = env;

  await ok(env.w.request({ type: 'reorder', ids: [ids.A, ids.A] }));
  assert.deepEqual(b.local.data.workspaces.map((w) => w.id), [ids.A, ids.B]);

  await ok(env.w.request({ type: 'reorder', ids: [ids.B, ids.B, ids.A, ids.B] }));
  assert.deepEqual(b.local.data.workspaces.map((w) => w.id), [ids.B, ids.A]);

  await ok(env.w.request({ type: 'reorder', ids: null }));
  assert.deepEqual(b.local.data.workspaces.map((w) => w.id), [ids.B, ids.A]);

  const file = await request(env, { type: 'export' });
  assert.deepEqual(file.workspaces.map((w) => w.id), [ids.B, ids.A]);
  const dst = await fresh();
  await importFile(dst, file, 'replace', true);
  assert.deepEqual(dst.b.local.data.workspaces.map((w) => w.id), [ids.B, ids.A]);
});

test('updateWs übernimmt nur #rrggbb-Farben, der Export bleibt importierbar (#233)', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const { ids, b } = env;
  const before = b.local.data.workspaces[0].color;

  for (const color of ['rot', '', '#fff', '#1234567', '#12345g', ' #123456', '#123456\n']) {
    await ok(env.w.request({ type: 'update', wsId: ids.A, patch: { color } }));
    assert.equal(b.local.data.workspaces[0].color, before, `ungültige Farbe angenommen: ${JSON.stringify(color)}`);
  }

  await ok(env.w.request({ type: 'update', wsId: ids.A, patch: { color: '#ABCDEF' } }));
  assert.equal(b.local.data.workspaces[0].color, '#ABCDEF');

  const file = await request(env, { type: 'export' });
  assert.equal(file.workspaces[0].color, '#ABCDEF');
  const dst = await fresh();
  await importFile(dst, file, 'replace', true);
  assert.equal(dst.b.local.data.workspaces[0].color, '#ABCDEF');
});

// ---------------------------------------------------------------- Unterbrochener Import (#234)

test('Unterbrochenes Zusammenführen holt alle noch nicht angelegten Tabs samt Gruppe und angehefteten Tabs nach (#234)', async () => {
  for (const kind of ['worker', 'reload']) {
    const env = await setup({
      pinned: ['p1'],
      workspaces: {
        A: ['a1', { url: 'a2', group: 'Mathe', color: 'blue' }],
        B: ['b1'],
      },
    });
    const { b, ids } = env;
    const file = await request(env, { type: 'export' });
    file.workspaces[0].groups.push({ id: 'n', title: 'Neu', color: 'green', collapsed: true });
    file.workspaces[0].tabs.push(tab('a3', '1'), tab('a4', 'n'), tab('a5', 'n'));
    file.workspaces[1].tabs.push(tab('b2'));
    file.pinned.push(tab('p2'), tab('p3'));

    // a3 wird noch angelegt, vor a4 endet der Service Worker oder die Erweiterung lädt neu
    b.fail('tabs.create', { when: (o) => o.url === url('a4'), hang: true });
    env.w.send({ type: 'import', mode: 'merge', text: JSON.stringify(file) });
    await env.w.advance(100);
    assert.ok(b.local.data.backup[ids.A].later?.length, `${kind}: later nicht vorgemerkt`);
    assert.ok(b.local.data.pendingFeed, `${kind}: pendingFeed fehlt`);

    if (kind === 'reload') b.reloadExtension();
    else b.startWorker();
    await b.worker.settle();

    const expected = {
      pinned: ['p1', 'p2', 'p3'],
      A: [
        'a1',
        { url: 'a2', group: 'Mathe', color: 'blue' },
        { url: 'a3', group: 'Mathe', color: 'blue' },
        { url: 'a4', group: 'Neu', color: 'green', collapsed: true },
        { url: 'a5', group: 'Neu', color: 'green', collapsed: true },
      ],
      B: ['b1', 'b2'],
    };
    check(env, expected);
    assert.equal(b.local.data.backup[ids.A].later, undefined, kind);
    assert.equal(b.local.data.backup[ids.B].later, undefined, kind);
    assert.equal(b.local.data.pinnedLater, undefined, kind);
    assert.equal(b.local.data.backup[ids.A].failed, undefined, kind);
    const after = await request(env, { type: 'export' });
    assert.deepEqual(after.workspaces[0].tabs.map((t) => t.url), ['a1', 'a2', 'a3', 'a4', 'a5'].map(url), kind);
    assert.deepEqual(after.workspaces[1].tabs.map((t) => t.url), ['b1', 'b2'].map(url), kind);
    assert.deepEqual(after.pinned.map((t) => t.url), ['p1', 'p2', 'p3'].map(url), kind);
  }
});

test('Unterbrochenes Zusammenführen in eine leere Ablage übersteht das Neuladen der Erweiterung (#234)', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const { b } = env;
  // b1 schließen, sodass die Ablage von B nur noch die Ablage-Seite enthält
  await b.chrome.tabs.remove(where(env, 'b1').tab.id);
  await env.w.settle();
  const file = await request(env, { type: 'export' });
  file.workspaces[1].tabs.push(tab('b2'), tab('b3'));

  b.fail('tabs.create', { when: (o) => o.url === url('b3'), hang: true });
  env.w.send({ type: 'import', mode: 'merge', text: JSON.stringify(file) });
  await env.w.advance(100);
  b.reloadExtension();
  await b.worker.settle();

  check(env, { A: ['a1'], B: ['b2', 'b3'], pinned: [] });
  assert.equal(where(env, 'b2').stash, true);
  assert.equal(where(env, 'b3').stash, true);
});

test('Unterbrochenes Ersetzen im übernommenen Fenster und bei angehefteten Tabs holt den Rest ohne Doppel nach (#234)', async () => {
  for (const kind of ['worker', 'reload']) {
    // 1. Übernommenes Fenster beim Ersetzen (3 von 5 Tabs schon offen)
    const env = await setup({ pinned: ['p1'], workspaces: { A: ['a1', 'a2', 'a3'], B: ['b1'] } });
    const { b } = env;
    const file = await request(env, { type: 'export' });
    file.workspaces[0].tabs.push(tab('a4'), tab('a5'));
    b.fail('tabs.create', { when: (o) => o.url === url('a5'), hang: true });
    env.w.send({ type: 'import', mode: 'replace', confirmed: true, text: JSON.stringify(file) });
    await env.w.advance(100);
    if (kind === 'reload') b.reloadExtension();
    else b.startWorker();
    await b.worker.settle();
    check(envOf(b), { pinned: ['p1'], A: ['a1', 'a2', 'a3', 'a4', 'a5'], B: ['b1'] });

    // 2. Angeheftete Tabs beim Zusammenführen
    const env2 = await setup({ pinned: ['p1'], workspaces: { A: ['a1'] } });
    const f2 = await request(env2, { type: 'export' });
    f2.pinned.push(tab('p2'), tab('p3'));
    env2.b.fail('tabs.create', { when: (o) => o.url === url('p3'), hang: true });
    env2.w.send({ type: 'import', mode: 'merge', text: JSON.stringify(f2) });
    await env2.w.advance(100);
    if (kind === 'reload') env2.b.reloadExtension();
    else env2.b.startWorker();
    await env2.b.worker.settle();
    check(env2, { pinned: ['p1', 'p2', 'p3'], A: ['a1'] });
    assert.equal(env2.b.local.data.pinnedLater, undefined, kind);
  }
});

test('Ersetzen bricht im übernommenen Fenster ab: Tabs, die nur in der Datei stehen, bleiben in der Sicherung', async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2'], B: ['b1'] } });
  const { b } = env;
  const file = await request(env, { type: 'export' });
  file.workspaces = [{ name: 'X', color: '#3b82f6', tabs: ['a1', 'a2', 'a3'].map((n) => tab(n)) }];
  // Das Fenster gehört schon zu X, arrangeAdopted() beginnt
  b.fail('tabs.query', { stop: true, when: (q) => q.windowId === env.win });
  env.w.send({ type: 'import', text: JSON.stringify(file), mode: 'replace', confirmed: true });
  await env.w.settle();
  await b.startWorker(null).settle();
  // Eine Änderung löst die nächste Sicherung aus
  await b.chrome.tabs.create({ windowId: env.win, url: url('x1'), active: false });
  await env.w.settle();
  const X = b.local.data.workspaces.find((w) => w.name === 'X').id;
  const { shown, stash, later } = b.local.data.backup[X];
  assert.deepEqual([shown, stash, later || []].flat().map((e) => e.url), ['a1', 'a2', 'a3', 'x1'].map(url));
  assert.equal(b.tabsByUrl(url('a3')).length, 1);
});

test('Unterbrochenes Nachlegen erkennt Tabs wieder, die das Gruppieren nach vorn gezogen hat', async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: [{ url: 'b1', group: 'M', color: 'blue' }, 'b2'] } });
  const { b, ids } = env;
  await ok(env.w.request({ type: 'switch', windowId: env.win, wsId: ids.B }));
  const file = await request(env, { type: 'export' });
  const B = file.workspaces.find((w) => w.id === ids.B);
  B.groups.push({ id: 'l', title: 'L', color: 'red', collapsed: false });
  B.tabs.push(tab('b7'), tab('b8', B.tabs[0].group), tab('b9', 'l'));
  // b8 liegt schon in der Gruppe von b1, also vor b7
  b.fail('tabGroups.update', { stop: true });
  env.w.send({ type: 'import', text: JSON.stringify(file), mode: 'merge' });
  await env.w.settle();
  await b.startWorker(null).settle();
  const M = (n) => ({ url: n, group: 'M', color: 'blue' });
  check(env, { A: ['a1'], B: [M('b1'), M('b8'), 'b2', 'b7', { url: 'b9', group: 'L', color: 'red' }] });
});

test('Unterbrochenes Zusammenführen nach einem gescheiterten Tab und sofortiges Scheitern melden fehlgeschlagene richtig (#234)', async () => {
  // 1. Sofortiges Scheitern beim Zusammenführen (normal + angeheftet) erscheint in res.failed und backup.failed
  const env = await setup({ pinned: ['p1'], workspaces: { A: ['a1'] } });
  const file = await request(env, { type: 'export' });
  file.workspaces[0].tabs.push(tab('a2'), tab('a3'));
  file.pinned.push(tab('p2'));
  env.b.fail('tabs.create', { when: (o) => o.url === url('a3') });
  env.b.fail('tabs.create', { when: (o) => o.url === url('p2') });
  const res = await importFile(env, file, 'merge');
  assert.deepEqual([res.added, res.pinned, res.failed], [1, 0, 2]);
  assert.deepEqual(
    env.b.local.data.backup[env.ids.A].failed.map((e) => [e.url, !!e.p]),
    [[url('a3'), false], [url('p2'), true]],
  );

  // 2. Scheitern + Hängen + Neuladen: gescheiterter Tab landet in failed, der Rest wird angelegt
  const env2 = await setup({ workspaces: { A: ['a1'] } });
  const f2 = await request(env2, { type: 'export' });
  f2.workspaces[0].tabs.push(tab('a2'), tab('a3'), tab('a4'));
  env2.b.fail('tabs.create', { when: (o) => o.url === url('a2') });
  env2.b.fail('tabs.create', { when: (o) => o.url === url('a4'), hang: true });
  env2.w.send({ type: 'import', mode: 'merge', text: JSON.stringify(f2) });
  await env2.w.advance(100);
  env2.b.reloadExtension();
  await env2.b.worker.settle();
  check(env2, { A: ['a1', 'a3', 'a4'], pinned: [] });
  assert.deepEqual(env2.b.local.data.backup[env2.ids.A].failed.map((e) => e.url), [url('a2')]);
});

// Ersetzen löscht die alten Workspaces gemeinsam: Menüs und Sicherung werden nicht für jeden
// einzeln neu geschrieben, der Aufwand wächst nicht mit ihrer Zahl (#303)
test('Ersetzen baut Menüs und Sicherung unabhängig von der Zahl der alten Workspaces gleich oft neu (#303)', async () => {
  const measure = async (n) => {
    const names = Array.from({ length: n }, (_, i) => `W${i}`);
    const env = await setup({ workspaces: Object.fromEntries(names.map((name, i) => [name, [`w${i}a`, `w${i}b`]])) });
    const { b } = env;
    const from = b.calls.length;
    const res = await importFile(env, fileOf([{ name: 'Neu', color: '#abcdef', tabs: [tab('n1')] }]), 'replace', true);
    assert.equal(res.removed, n);
    const calls = b.calls.slice(from);
    const now = envOf(b);
    assert.deepEqual(b.local.data.workspaces.map((w) => w.name), ['Neu']);
    assert.deepEqual(b.local.data.deleted.map((d) => d.ws.name), names);
    check(now, { Neu: ['n1'], pinned: [] });
    await request(now, { type: 'undoDelete' });
    assert.deepEqual(b.local.data.workspaces.map((w) => w.name), [...names, 'Neu']);
    check(now, { ...Object.fromEntries(names.map((name, i) => [name, [`w${i}a`, `w${i}b`]])), Neu: ['n1'], pinned: [] });
    return {
      // Jeder Aufbau entfernt zuerst den Eintrag „Link in Workspace öffnen“
      menus: calls.filter((c) => c.name === 'contextMenus.remove' && c.args[0] === 'link').length,
      backup: calls.filter((c) => c.name === 'storage.local.set' && 'backup' in c.args[0]).length,
    };
  };
  const few = await measure(3);
  assert.deepEqual(await measure(20), few);
  assert.equal(few.menus, 2, 'Menüs öfter als vor und nach dem Löschen neu gebaut');
});
