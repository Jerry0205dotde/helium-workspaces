'use strict';
// Popup im echten Chromium: Felder verlassen per Klick, Tab, Enter und Esc, Nachfragen
// beim Löschen und Doppelklicks. Die Nachrichten gehen an die Hintergrundlogik in der
// Nachbildung, geprüft wird, was dort gespeichert ist.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, url, where, fillSession } = require('./harness');
const { Chromium, skipReason } = require('./page');

// Der Einrichtungsbefehl aus ui.js
const SETUP_CMD = 'curl -fsSL https://github.com/Jerry0205dotde/helium-workspaces/releases/latest/download/install.sh | bash';

const skip = skipReason();
let browser;
before(async () => {
  if (!skip) browser = await Chromium.launch();
});
after(() => browser?.close());

const BLUE = '#3b82f6';
const RED = '#ef4444';

// Drei Workspaces, A wird gezeigt, A ist rot. Das Popup ist geöffnet, A im Editor.
async function popup() {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'], C: ['c1'] } });
  const { A } = env.ids;
  await env.w.request({ type: 'update', wsId: A, patch: { color: RED } });
  const page = await browser.open('popup.html', env);
  await page.click(`[data-focus="ed:${A}"]`);
  assert.equal(await page.focused(), `name:${A}`);
  const ws = (name) => env.b.local.data.workspaces.find((w) => w.id === env.ids[name]);
  const types = () => page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus'].includes(t));
  return { env, page, A, ws, types };
}

function popupTest(name, fn) {
  test(name, { skip }, async () => {
    const p = await popup();
    try {
      await fn(p);
    } finally {
      await p.page.close();
    }
  });
}

popupTest('Name eingeben und direkt eine Farbe anklicken speichert beides (#49)', async ({ page, A, ws, types }) => {
  await page.type('Uni');
  await page.click(`[data-focus="color:${A}:${BLUE}"]`);
  assert.equal(ws('A').name, 'Uni');
  assert.equal(ws('A').color, BLUE);
  assert.deepEqual(types(), ['update', 'update']);
  assert.equal(await page.focused(), `color:${A}:${BLUE}`);
});

popupTest('Name verlassen per Tab speichert, der Fokus geht zur ersten Farbe', async ({ page, A, ws }) => {
  await page.type('Uni');
  await page.press('Tab');
  assert.equal(ws('A').name, 'Uni');
  assert.equal(ws('A').color, RED);
  assert.equal(await page.focused(), `color:${A}:${BLUE}`);
  assert.equal(await page.eval(`!!document.getElementById('editor-${A}')`), true, 'Editor bleibt offen');
});

popupTest('Name verlassen per Shift+Tab speichert, der Fokus geht ins Emoji-Feld', async ({ page, A, ws }) => {
  await page.type('Uni');
  await page.press('Tab', { shift: true });
  assert.equal(ws('A').name, 'Uni');
  assert.equal(await page.focused(), `emoji:${A}`);
});

popupTest('Enter speichert den Namen und schließt den Editor', async ({ page, A, ws }) => {
  await page.type('Uni');
  await page.press('Enter');
  assert.equal(ws('A').name, 'Uni');
  assert.equal(await page.eval(`!!document.getElementById('editor-${A}')`), false);
  assert.equal(await page.focused(), `ed:${A}`);
});

popupTest('Enter im Emoji-Feld speichert das Emoji und schließt den Editor (#293)', async ({ page, A, ws }) => {
  await page.click(`[data-focus="emoji:${A}"]`);
  await page.type('🎓 Uni');
  await page.press('Enter');
  assert.equal(ws('A').emoji, '🎓');
  assert.equal(await page.eval(`!!document.getElementById('editor-${A}')`), false);
  assert.equal(await page.focused(), `ed:${A}`);
});

// Chromium löst change aus, wenn das Neuzeichnen das geänderte Feld entfernt
popupTest('Esc speichert den getippten Namen und schließt den Editor, der Fokus steht auf ✎', async ({ page, A, ws, types }) => {
  await page.type('Uni');
  await page.press('Escape');
  assert.equal(await page.eval(`!!document.getElementById('editor-${A}')`), false);
  assert.equal(ws('A').name, 'Uni');
  assert.deepEqual(types(), ['update']);
  assert.equal(await page.focused(), `ed:${A}`);
  assert.equal(await page.closed(), false, 'Esc schließt nicht das ganze Popup');
});

popupTest('Esc ohne Änderung schließt nur den Editor', async ({ page, A, types }) => {
  await page.press('Escape');
  assert.equal(await page.eval(`!!document.getElementById('editor-${A}')`), false);
  assert.deepEqual(types(), []);
  assert.equal(await page.focused(), `ed:${A}`);
});

popupTest('Name eingeben und ✎ anklicken speichert und schließt den Editor', async ({ page, A, ws, types }) => {
  await page.type('Uni');
  await page.click(`[data-focus="ed:${A}"]`);
  assert.equal(ws('A').name, 'Uni');
  assert.deepEqual(types(), ['update']);
  assert.equal(await page.eval(`!!document.getElementById('editor-${A}')`), false);
  assert.equal(await page.focused(), `ed:${A}`);
});

popupTest('Emoji eingeben und ins Leere klicken speichert das Emoji', async ({ page, A, ws }) => {
  await page.click(`[data-focus="emoji:${A}"]`);
  await page.type('👨‍👩‍👧 Familie');
  await page.click('footer .hint');
  assert.equal(ws('A').emoji, '👨‍👩‍👧');
});

popupTest('Name eingeben und Löschen anklicken speichert den Namen und fragt nach', async ({ env, page, A, ws, types }) => {
  await page.type('Uni');
  await page.click(`[data-focus="del:${A}"]`);
  assert.equal(ws('A').name, 'Uni');
  assert.equal(await page.text(`[data-focus="del:${A}"]`), '1 Tab schließen?');
  assert.deepEqual(types(), ['update']);
  await page.click(`[data-focus="del:${A}"]`);
  assert.deepEqual(types(), ['update', 'delete']);
  assert.equal(env.b.local.data.workspaces.some((w) => w.id === A), false);
});

popupTest('Doppelklick auf Löschen fragt nur nach und löscht nicht', async ({ env, page, A, types }) => {
  await page.dblclick(`[data-focus="del:${A}"]`);
  assert.deepEqual(types(), []);
  assert.equal(await page.text(`[data-focus="del:${A}"]`), '1 Tab schließen?');
  assert.equal(env.b.local.data.workspaces.some((w) => w.id === A), true);
  await page.click(`[data-focus="del:${A}"]`);
  assert.deepEqual(types(), ['delete']);
});

const undoShown = (page) => page.eval('!document.getElementById("undo").hidden');

popupTest('Nach dem Löschen bietet die Liste Rückgängig an, das den Workspace zurückholt (#80)', async ({ env, page, A, types }) => {
  assert.equal(await undoShown(page), false);
  await page.click(`[data-focus="del:${A}"]`);
  await page.click(`[data-focus="del:${A}"]`);
  assert.equal(await undoShown(page), true);
  assert.equal(await page.text('#undo .undo-text'), '„A“ gelöscht');
  // Per Tastatur gleich erreichbar
  assert.equal(await page.focused(), 'undo');
  await page.click('[data-focus="undo"]');
  assert.deepEqual(types(), ['delete', 'undoDelete']);
  assert.deepEqual(env.b.local.data.workspaces.map((w) => w.name), ['A', 'B', 'C']);
  assert.equal(await undoShown(page), false);
  assert.equal(await page.focused(), `ws:${A}`);
  assert.match(await page.text(`[data-focus="ws:${A}"]`), /1 Tab$/);
});

test('Nach dem Schließen eines von zwei Fenstern bietet die Liste Rückgängig an, das seine Tabs zurückholt (#395)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'], C: ['c1'] } });
  const { b, w, ids } = env;
  const win2 = (await b.chrome.windows.create({ focused: true })).id;
  await w.settle();
  await w.request({ type: 'switch', windowId: win2, wsId: ids.B });
  await w.settle();
  await b.chrome.windows.remove(win2);
  await w.settle();
  const page = await browser.open('popup.html', env);
  try {
    assert.equal(await undoShown(page), true);
    assert.equal(await page.text('#undo .undo-text'), 'Fenster von „B“ geschlossen');
    assert.match(await page.text(`[data-focus="ws:${ids.B}"]`), /0 Tabs$/);
    await page.click('[data-focus="undo"]');
    assert.equal(await undoShown(page), false);
    assert.equal(await page.focused(), `ws:${ids.B}`);
    assert.match(await page.text(`[data-focus="ws:${ids.B}"]`), /1 Tab$/);
  } finally {
    await page.close();
  }
});

popupTest('✕ blendet Rückgängig aus, danach bleibt der Workspace gelöscht', async ({ env, page, A, types }) => {
  await page.click(`[data-focus="del:${A}"]`);
  await page.click(`[data-focus="del:${A}"]`);
  await page.click('[data-focus="forget"]');
  assert.deepEqual(types(), ['delete', 'forgetDeleted']);
  assert.equal(await undoShown(page), false);
  assert.equal(env.b.local.data.deleted, undefined);
  assert.deepEqual(env.b.local.data.workspaces.map((w) => w.name), ['B', 'C']);
});

popupTest('Name eingeben und anderen Workspace anklicken speichert und wechselt', async ({ env, page, ws, types }) => {
  await page.type('Uni');
  await page.click(`[data-focus="ws:${env.ids.B}"]`);
  assert.equal(ws('A').name, 'Uni');
  assert.deepEqual(types(), ['update', 'show']);
  assert.equal(env.b.session.data.windowWs[env.win], env.ids.B);
  assert.equal(await page.closed(), true);
});

popupTest('Name eingeben und den aktuellen Workspace anklicken speichert und schließt', async ({ page, A, ws, types }) => {
  await page.type('Uni');
  await page.click(`[data-focus="ws:${A}"]`);
  assert.equal(ws('A').name, 'Uni');
  assert.deepEqual(types(), ['update']);
  assert.equal(await page.closed(), true);
});

popupTest('Name eingeben und ↓ anklicken speichert und verschiebt', async ({ env, page, A, ws, types }) => {
  await page.type('Uni');
  await page.click(`[data-focus="down:${A}"]`);
  assert.equal(ws('A').name, 'Uni');
  assert.deepEqual(types(), ['update', 'reorder']);
  assert.deepEqual(env.b.local.data.workspaces.map((w) => w.name), ['B', 'Uni', 'C']);
  assert.equal(await page.focused(), `down:${A}`);
});

popupTest('Scheitert das Speichern des Namens, unterbleibt die angeklickte Farbe', async ({ page, A, ws, types }) => {
  page.overrides.update = () => ({ ok: false, error: 'Error: kaputt' });
  await page.type('Uni');
  await page.click(`[data-focus="color:${A}:${BLUE}"]`);
  assert.deepEqual(types(), ['update']);
  assert.equal(ws('A').color, RED);
  assert.equal(await page.eval('document.getElementById("error").hidden'), false);
  assert.match(await page.text('#error'), /Änderung konnte nicht gespeichert werden\.kaputt/);
  assert.equal(await page.eval('document.getElementById("controls").disabled'), false, 'Bedienung wieder frei');
});

test('Doppelklick auf ＋ legt nur einen Workspace an, der Fokus steht im neuen Namensfeld', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const page = await browser.open('popup.html', env);
  try {
    // Schnell: Nach dem Anlegen steht ＋ weiter unten, ein später zweiter Klick träfe die neue Zeile
    await page.dblclick('#add', { quick: true });
    assert.deepEqual(page.sent.filter((m) => m.type === 'create').length, 1);
    assert.equal(env.b.local.data.workspaces.length, 2);
    const id = env.b.local.data.workspaces[1].id;
    assert.equal(await page.focused(), `name:${id}`);
  } finally {
    await page.close();
  }
});

test('Im Namensfeld eines neuen Workspace ist der vorgeschlagene Name markiert, Tippen ersetzt ihn', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const page = await browser.open('popup.html', env);
  try {
    await page.click('#add');
    const id = env.b.local.data.workspaces[1].id;
    assert.equal(await page.focused(), `name:${id}`);
    // Ohne vorher zu markieren wie page.type (#392)
    await page.send('Input.insertText', { text: 'Uni' });
    assert.equal(await page.eval('document.activeElement.value'), 'Uni');
  } finally {
    await page.close();
  }
});

test('Speicher: kein Hinweis bei 10 MB, ein gelber bei 1 MB, eine rote Warnung ab 98 %', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const shown = async () => {
    const page = await browser.open('popup.html', env);
    try {
      await page.idle();
      return await page.eval(`(() => { const e = document.getElementById('storage-warning'); return e.childElementCount ? [e.className, e.innerText] : null; })()`);
    } finally {
      await page.close();
    }
  };
  assert.equal(await shown(), null);

  env.b.sessionQuota = 1024 * 1024;
  const [cls, text] = await shown();
  assert.equal(cls, 'warning');
  assert.match(text, /nur 1 MB Speicher/);
  assert.match(text, /Ab Chrome 112 sind es 10 MB/);
  assert.match(text, /Belegt: \d+ %/);

  fillSession(env.b, 0.985);
  const [cls2, text2] = await shown();
  assert.equal(cls2, 'error');
  assert.match(text2, /zu 98 % voll/);
  assert.match(text2, /Ab Chrome 112 ist der Speicher zehnmal so groß/);

  // Mit 10 MB und 98 % fehlt der Hinweis auf Chrome 112
  env.b.sessionQuota = 10 * 1024 * 1024;
  fillSession(env.b, 0.985);
  const [cls3, text3] = await shown();
  assert.equal(cls3, 'error');
  assert.doesNotMatch(text3, /Chrome 112/);
});

test('Hinweise und Warnungen werden angesagt: role="alert" oder "status" (#397)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const page = await browser.open('popup.html', env);
  try {
    const role = (id) => page.eval(`document.getElementById('${id}').getAttribute('role')`);
    for (const id of ['error', 'backup-error', 'auto-error', 'setup-hint', 'kwin-hint']) assert.equal(await role(id), 'alert', id);
    assert.equal(await role('storage-warning'), 'status');
    // Ein Status, der erst beim Befüllen sichtbar wird, wird nicht zuverlässig angesagt
    assert.equal(await page.eval(`(() => { const e = document.getElementById('storage-warning'); return !e.hidden && !e.childElementCount && e.offsetHeight; })()`), 0);
  } finally {
    await page.close();
  }
});

test('Kontrast hell und dunkel mindestens 4,5:1: Tabzahl in der aktuellen Zeile, rotes Löschen (#397)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const page = await browser.open('popup.html', env);
  try {
    // Die Nachfrage beim Löschen, ohne einen Workspace dafür zu öffnen
    await page.eval(`(() => { const b = document.createElement('button'); b.className = 'btn danger confirm'; b.id = 'probe'; b.textContent = 'Löschen?'; document.getElementById('list').append(b); })()`);
    for (const scheme of ['light', 'dark']) {
      await page.scheme(scheme);
      for (const sel of ['li.current .meta', 'li:not(.current) .meta', '#probe']) {
        const ratio = await page.contrast(sel);
        assert.ok(ratio >= 4.5, `${scheme} ${sel}: ${ratio}:1`);
      }
    }
  } finally {
    await page.close();
  }
});

test('↪ verschiebt alle markierten Tabs und sagt das auch', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2', 'a3'], B: ['b1'] } });
  const { b, win, ids } = env;
  const at = (u) => b.windows.find((w) => w.id === win).tabs.findIndex((t) => t.url === url(u));
  await b.chrome.tabs.highlight({ windowId: win, tabs: [at('a1'), at('a3')] });
  await env.w.settle();
  const page = await browser.open('popup.html', env);
  try {
    const mv = `[data-focus="mv:${ids.B}"]`;
    assert.equal(await page.eval(`document.querySelector('${mv}').title`), '2 markierte Tabs hierhin verschieben');
    await page.click(mv);
    assert.equal(await page.closed(), true);
    assert.equal(where(env, 'a1').ws, ids.B);
    assert.equal(where(env, 'a3').ws, ids.B);
    assert.equal(where(env, 'a2').ws, ids.A);
  } finally {
    await page.close();
  }
});

test('Klick auf einen Workspace in einem anderen Fenster holt dieses Fenster nach vorn (#190)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const { b, w, win, ids } = env;
  const win2 = (await b.chrome.windows.create({ focused: true })).id;
  await w.settle();
  await w.request({ type: 'switch', windowId: win2, wsId: ids.B });
  await b.chrome.windows.update(win, { focused: true });
  await w.settle();
  const page = await browser.open('popup.html', env);
  try {
    const entry = `[data-focus="ws:${ids.B}"]`;
    assert.match(await page.text(entry), /anderes Fenster$/);
    await page.click(entry);
    assert.equal(await page.closed(), true);
    assert.equal(b.windows.find((x) => x.id === win2).focused, true);
    assert.equal(b.session.data.windowWs[win], ids.A);
    assert.equal(where(env, 'b1').win.id, win2);
  } finally {
    await page.close();
  }
});

test('Klick auf den eigenen Workspace holt Tabs, die ein zweites Fenster in seiner Ablage ließ (#382)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const { b, w, win, ids } = env;
  // Fenster 2 zeigt ebenfalls A, bekommt a2 und wechselt nach B: a2 liegt in der Ablage von A
  const win2 = (await b.chrome.windows.create({ focused: true })).id;
  await w.settle();
  await b.chrome.tabs.create({ windowId: win2, url: url('a2') });
  await w.settle();
  await w.request({ type: 'switch', windowId: win2, wsId: ids.B });
  await b.chrome.windows.update(win, { focused: true });
  await w.settle();
  assert.equal(where(env, 'a2').stash, true);

  const page = await browser.open('popup.html', env);
  try {
    await page.click(`[data-focus="ws:${ids.A}"]`);
    assert.equal(await page.closed(), true);
    assert.deepEqual(page.sent.filter((m) => m.type === 'show'), [{ type: 'show', windowId: win, wsId: ids.A }]);
    assert.equal(where(env, 'a2').win.id, win);
  } finally {
    await page.close();
  }

  // Ohne Tabs in der Ablage schließt der Klick das Popup nur
  const again = await browser.open('popup.html', env);
  try {
    await again.click(`[data-focus="ws:${ids.A}"]`);
    assert.equal(await again.closed(), true);
    assert.equal(again.sent.some((m) => m.type === 'show'), false);
  } finally {
    await again.close();
  }
});

test('Der Tooltip eines Eintrags zeigt den vollen Namen, bei 1 bis 9 mit der Taste dahinter (#162)', { skip }, async () => {
  const long = 'Bachelorarbeit Kapitel 3 Literaturrecherche und Gliederung';
  const names = [long, 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  const env = await setup({ workspaces: Object.fromEntries(names.map((n, i) => [n, [`t${i}`]])) });
  const page = await browser.open('popup.html', env);
  try {
    const title = (n) => page.eval(`document.querySelector('[data-focus="ws:${env.ids[n]}"]').title`);
    assert.equal(await title(long), `${long}\nTaste 1`);
    assert.equal(await title('I'), 'I\nTaste 9');
    assert.equal(await title('J'), 'J');
  } finally {
    await page.close();
  }
});

test('Ziffern wechseln nur ohne Strg und Alt (#293)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  const page = await browser.open('popup.html', env);
  try {
    const shows = () => page.sent.filter((m) => m.type === 'show').length;
    await page.press('2', { ctrl: true });
    await page.press('2', { alt: true });
    assert.equal(shows(), 0);
    assert.equal(await page.closed(), false);
    await page.press('2');
    assert.equal(shows(), 1);
    assert.equal(env.b.session.data.windowWs[env.win], env.ids.B);
  } finally {
    await page.close();
  }
});

const shownBox = (page, id) => page.eval(`!document.getElementById('${id}').hidden`);

test('Kopieren liefert den fertigen Befehl für install.sh samt Schlüssel (#111)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  env.b.installHost();
  const page = await browser.open('popup.html', env);
  try {
    const { token } = env.b.local.data;
    assert.match(token, /^[0-9a-f]{24}$/);
    assert.equal(await page.eval(`document.getElementById('key').hidden`), false);
    assert.equal(await page.eval(`document.getElementById('key-value').textContent`), `${SETUP_CMD} -s -- ${token}`);
    await page.eval(`(() => {
      window.__copied = null;
      navigator.clipboard.writeText = async (t) => { window.__copied = t; };
    })()`);
    await page.click('summary');
    await page.click('#key-copy');
    assert.equal(await page.eval('window.__copied'), `${SETUP_CMD} -s -- ${token}`);
    assert.equal(await page.eval(`document.getElementById('key-copy').textContent`), 'Kopiert');
  } finally {
    await page.close();
  }
});


// Etwa die Erweiterung aus dem Chrome Web Store ohne install.sh: Nur dann ein Hinweis, mit dem
// einen Befehl, der alles einrichtet. ✕ blendet ihn dauerhaft aus (#357)
test('Ohne native-host.sh zeigt das Popup nur den Befehl, der alles einrichtet, ✕ blendet ihn aus (#357)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  let page = await browser.open('popup.html', env);
  try {
    assert.ok(page.sent.some((m) => m.type === 'token'));
    assert.equal(await shownBox(page, 'key'), false);
    assert.equal(await shownBox(page, 'setup-hint'), true);
    assert.match(await page.text('#setup-hint .msg'), /noch nicht eingerichtet/);
    assert.equal(await page.text('#setup-hint code'), SETUP_CMD);
    await page.eval(`(() => {
      window.__copied = null;
      navigator.clipboard.writeText = async (t) => { window.__copied = t; };
    })()`);
    await page.click('[data-focus="setup-copy"]');
    assert.equal(await page.eval('window.__copied'), SETUP_CMD);
    assert.equal(await page.text('[data-focus="setup-copy"]'), 'Kopiert');
    // Neuzeichnen nach einer Aktion behält denselben Knoten, sonst sagte ein Screenreader den
    // Hinweis (role="alert") nach jedem Klick neu an (#397)
    await page.eval(`document.getElementById('setup-hint').firstChild.__old = true`);
    await page.click('[data-focus="mute-stash"]');
    assert.equal(await page.eval(`document.getElementById('setup-hint').firstChild.__old`), true);
  } finally {
    await page.close();
  }
  // Trotzdem eingeschaltet: Die Meldung verlinkt die Anleitung
  await env.w.request({ type: 'autoBackup', days: 7 });
  page = await browser.open('popup.html', env);
  try {
    assert.equal(await shownBox(page, 'auto-error'), true);
    assert.doesNotMatch(await page.text('#auto-error'), /Ordner des Repositorys/);
    assert.equal(await page.eval(`document.querySelector('#auto-error a')?.href`),
      'https://github.com/Jerry0205dotde/helium-workspaces/blob/main/README.de.md#installation');
    await page.click('[data-focus="setup-hide"]');
    assert.deepEqual(page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus'].includes(t)), ['hideSetupHint']);
    assert.equal(await shownBox(page, 'setup-hint'), false);
    assert.equal(env.b.local.data.setupHintOff, true);
  } finally {
    await page.close();
  }
  // install.sh ausgeführt: Beim nächsten Öffnen der Schlüssel, kein Hinweis
  await env.w.request({ type: 'autoBackup', days: 0 });
  await env.b.chrome.storage.local.remove('setupHintOff');
  env.b.installHost();
  page = await browser.open('popup.html', env);
  try {
    assert.equal(await shownBox(page, 'key'), true);
    assert.equal(await shownBox(page, 'setup-hint'), false);
  } finally {
    await page.close();
  }
});

test('Hinweis auf fehlende Tastenkürzel: Festlegen öffnet die Einstellung, Nicht jetzt blendet ihn aus (#338)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  env.b.takenShortcuts = new Set(['_execute_action', 'last-workspace']);
  await env.b.chrome.storage.local.set({ shortcutHint: true });
  let page = await browser.open('popup.html', env);
  try {
    assert.equal(await shownBox(page, 'shortcut-hint'), true);
    assert.match(await page.text('#shortcut-hint'), /Workspace-Liste öffnen \(Alt\+W\), Zuletzt benutzter Workspace \(Alt\+Q\)/);
    await page.click('[data-focus="shortcut-setup"]');
    assert.deepEqual(page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus'].includes(t)), ['openShortcuts']);
    assert.ok(env.b.windows.some((w) => w.tabs.some((t) => t.url === 'chrome://extensions/shortcuts')));
    assert.equal(env.b.local.data.shortcutHint, undefined);
    assert.equal(await page.closed(), true);
  } finally {
    await page.close();
  }
  await env.b.chrome.storage.local.set({ shortcutHint: true });
  page = await browser.open('popup.html', env);
  try {
    await page.click('[data-focus="shortcut-hide"]');
    assert.deepEqual(page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus'].includes(t)), ['hideShortcutHint']);
    assert.equal(await shownBox(page, 'shortcut-hint'), false);
    assert.equal(env.b.local.data.shortcutHint, undefined);
    assert.equal(env.b.tabsByUrl('chrome://extensions/shortcuts').length, 1);
  } finally {
    await page.close();
  }
});

test('Unten stehen die Tasten, die gerade vergeben sind; Tastenkürzel anpassen öffnet die Einstellung', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const kbd = (page) => page.eval(`[...document.querySelectorAll('footer kbd')].map((k) => k.textContent)`);
  let page = await browser.open('popup.html', env);
  try {
    assert.deepEqual(await kbd(page), ['1', '9', '↑', '↓', 'Enter', 'Alt+Shift+↑/↓', 'Alt+Q']);
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('footer .hint-line')].map((l) => l.textContent)`),
      ['1–9 oder ↑ ↓ Enter wechseln', 'Alt+Shift+↑/↓ blättern', 'Alt+Q zurück zum letzten', 'Rechtsklick auf Seite: Tab verschieben']);
    // Zusammengefasst nur bei gleichen Zusatztasten
    await page.eval(`renderHint({ 'prev-workspace': 'Alt+↑', 'next-workspace': 'Alt+Shift+↓' })`);
    assert.deepEqual(await kbd(page), ['1', '9', '↑', '↓', 'Enter', 'Alt+↑ / Alt+Shift+↓']);
  } finally {
    await page.close();
  }
  // Belegt eine andere Erweiterung ein Kürzel, nennt der Hinweis es nicht
  env.b.takenShortcuts = new Set(['last-workspace']);
  page = await browser.open('popup.html', env);
  try {
    assert.deepEqual(await kbd(page), ['1', '9', '↑', '↓', 'Enter', 'Alt+Shift+↑/↓']);
    await page.click('[data-focus="shortcuts"]');
    assert.deepEqual(page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus'].includes(t)), ['openShortcuts']);
    assert.ok(env.b.windows.some((w) => w.tabs.some((t) => t.url === 'chrome://extensions/shortcuts')));
    assert.equal(await page.closed(), true);
  } finally {
    await page.close();
  }
});

test('Hinweis, wenn das KWin-Skript die Ablagen nicht versteckt und die Reparatur nicht hilft, mit dem Befehl zum Kopieren (#353)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const { version } = env.b.chrome.runtime.getManifest();
  const cases = [
    [{ loaded: false, keyKnown: true, version }, /KWin-Skript läuft nicht/],
    [{ loaded: true, keyKnown: false, version }, /kennt den Schlüssel dieses Profils nicht/],
    [{ loaded: true, keyKnown: true, version: '0.1.0' }, new RegExp(`KWin-Skript \\(0\\.1\\.0\\) ist älter als die Erweiterung \\(${version.replaceAll('.', '\\.')}\\)`)],
    [{ loaded: true, keyKnown: true, version }, null],
  ];
  for (const [answer, text] of cases) {
    // Die Reparatur ändert nichts. Jedes Mal ein neuer Versuch, wie in einer neuen Browsersitzung
    await env.b.chrome.storage.session.remove('repairFailedAt');
    env.b.nativeHost = (msg) => (msg.status || msg.repair ? { ok: true, ...answer } : { ok: true });
    const page = await browser.open('popup.html', env);
    try {
      // Erst nach dem Zustand gefragt, damit das Popup nicht langsamer öffnet
      const types = page.sent.map((m) => m.type);
      assert.ok(types.indexOf('kwinStatus') > types.indexOf('state'), types.join());
      assert.equal(types.filter((t) => t === 'kwinStatus').length, 1);
      assert.equal(await shownBox(page, 'kwin-hint'), !!text, JSON.stringify(answer));
      if (text) {
        assert.match(await page.text('#kwin-hint .msg'), text);
        assert.match(await page.text('#kwin-hint'), /automatische Reparatur hat nicht geklappt/);
        // Fehlt der Schlüssel, trägt der Befehl ihn mit ein
        const cmd = answer.keyKnown === false ? `${SETUP_CMD} -s -- ${env.b.local.data.token}` : SETUP_CMD;
        assert.equal(await page.text('#kwin-hint code'), cmd);
        await page.eval(`(() => {
          window.__copied = null;
          navigator.clipboard.writeText = async (t) => { window.__copied = t; };
        })()`);
        await page.click('[data-focus="kwin-copy"]');
        assert.equal(await page.eval('window.__copied'), cmd);
        assert.equal(await page.text('[data-focus="kwin-copy"]'), 'Kopiert');
      }
      // Neuzeichnen nach einer Aktion behält den Hinweis und fragt nicht noch einmal. Er bleibt
      // derselbe Knoten, sonst sagte ein Screenreader die Warnung (role="alert") nach jedem Klick neu an (#397)
      await page.eval(`document.getElementById('kwin-hint').firstChild && (document.getElementById('kwin-hint').firstChild.__old = true)`);
      await page.click('[data-focus="mute-stash"]');
      assert.equal(await shownBox(page, 'kwin-hint'), !!text);
      assert.equal(page.sent.filter((m) => m.type === 'kwinStatus').length, 1);
      if (text) assert.equal(await page.eval(`document.getElementById('kwin-hint').firstChild.__old`), true);
    } finally {
      await page.close();
    }
  }
  // Hilft die Reparatur, gibt es keinen Hinweis
  await env.b.chrome.storage.session.remove('repairFailedAt');
  env.b.nativeHost = (msg) => (msg.status ? { ok: true, loaded: false, keyKnown: true, version } : { ok: true, loaded: true, keyKnown: true, version });
  const page = await browser.open('popup.html', env);
  try {
    assert.equal(await shownBox(page, 'kwin-hint'), false);
  } finally {
    await page.close();
  }
});

test('Gescheiterte automatische Sicherung: Jetzt sichern legt die Datei an und nimmt den Hinweis weg (#160)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  env.b.installHost();
  env.b.hostMode = 'fail';
  await env.w.request({ type: 'autoBackup', days: 7 });
  env.b.hostMode = 'ok';
  const page = await browser.open('popup.html', env);
  try {
    assert.equal(await shownBox(page, 'auto-error'), true);
    await page.click('[data-focus="backup-now"]');
    assert.ok(page.sent.some((m) => m.type === 'autoBackupNow'));
    assert.equal(await shownBox(page, 'auto-error'), false);
    assert.equal(env.b.backupFiles().length, 1);
  } finally {
    await page.close();
  }
});

test('Bei 500 Workspaces meldet ＋ Neuer Workspace die Grenze verständlich und legt keinen 501. an (#232)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  env.b.local.data.workspaces = [
    env.b.local.data.workspaces[0],
    ...Array.from({ length: 499 }, (_, i) => ({ id: `w${i}`, name: `W${i}`, color: '#123456', emoji: '' })),
  ];
  const page = await browser.open('popup.html', env);
  try {
    await page.click('#add');
    assert.equal(env.b.local.data.workspaces.length, 500);
    assert.equal(await shownBox(page, 'error'), true);
    assert.match(await page.text('#error'), /Workspace konnte nicht angelegt werden\..*Höchstens 500 Workspaces möglich \(501/);
  } finally {
    await page.close();
  }
});

// Echte Ziehereignisse über das DevTools-Protokoll: Ziel ist das Kind unter dem Zeiger,
// dragleave kennt relatedTarget wie beim Ziehen mit der Maus
test('Ziehen setzt die Marke nach der Hälfte des Eintrags, auch über dem Namen, ohne zu flackern (#292)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'], C: ['c1'] } });
  const { A, B, C } = env.ids;
  const page = await browser.open('popup.html', env);
  const li = (id) => `#list li[data-id="${id}"]`;
  // dy Pixel unter der Mitte des Eintrags, waagerecht über dem Kind sel
  const point = (id, sel, dy) => page.eval(`(() => {
    const l = document.querySelector('${li(id)}').getBoundingClientRect();
    const k = document.querySelector('${li(id)} ${sel}').getBoundingClientRect();
    const y = l.top + l.height / 2 + ${dy};
    if (y <= k.top || y >= k.bottom) throw new Error('Punkt liegt nicht über ${sel}');
    return [k.x + k.width / 2, y];
  })()`);
  const below = (id, sel) => point(id, sel, 3);
  const data = { items: [{ mimeType: 'text/plain', data: A }], dragOperationsMask: 1 };
  // Wechselt das Ziel, löst Chromium nur dragenter und dragleave aus, dragover erst bei der
  // nächsten Bewegung. Die Maus bewegt sich dauernd, hier ein zweites dragOver an derselben Stelle
  const drag = async (type, [x, y]) => {
    for (let n = type === 'dragOver' ? 2 : 1; n; n--) await page.send('Input.dispatchDragEvent', { type, x, y, data });
    await page.idle();
  };
  const marks = (id) => page.eval(`[...document.querySelector('${li(id)}').classList].filter((c) => c.startsWith('drop-'))`);
  try {
    await drag('dragEnter', await point(B, '.name', -3));
    await drag('dragOver', await point(B, '.name', -3));
    assert.deepEqual(await marks(B), ['drop-before']);
    await drag('dragOver', await below(B, '.name'));
    assert.deepEqual(await marks(B), ['drop-after']);
    // Jede Änderung der Klassen von B mitschreiben, um ein Wegnehmen und Neusetzen zu sehen
    await page.eval(`window.__marks = [];
      new MutationObserver(() => window.__marks.push(document.querySelector('${li(B)}').className))
        .observe(document.querySelector('${li(B)}'), { attributes: true })`);
    await drag('dragOver', await below(B, '.meta'));
    assert.deepEqual(await page.eval('window.__marks'), [], 'Marke bleibt beim Wechsel zu einem anderen Kind');
    assert.deepEqual(await marks(B), ['drop-after']);
    // Verlässt der Zeiger den Eintrag, verschwindet seine Marke
    await drag('dragOver', await below(C, '.name'));
    assert.deepEqual(await marks(B), []);
    assert.deepEqual(await marks(C), ['drop-after']);
    await drag('dragOver', await below(B, '.name'));
    await drag('drop', await below(B, '.name'));
    assert.deepEqual(env.b.local.data.workspaces.map((w) => w.id), [B, A, C]);
  } finally {
    await page.close();
  }
});
