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
  const types = () => page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus', 'systemAccent'].includes(t));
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

popupTest('Esc schließt den offenen Editor auch, wenn der Fokus außerhalb steht, erst danach das Popup', async ({ page, A, ws }) => {
  await page.type('Uni');
  await page.eval(`document.getElementById('open-settings').focus()`);
  await page.idle();
  await page.press('Escape');
  assert.equal(await page.eval(`!!document.querySelector('.editor')`), false);
  assert.equal(ws('A').name, 'Uni');
  // Das zweite lässt die Seite durch, dann schließt der Browser das Popup
  await page.eval(`void addEventListener('keydown', (e) => (window.__kept = e.defaultPrevented))`);
  await page.press('Escape');
  assert.equal(await page.eval('window.__kept'), false);
});

popupTest('Esc bei offenem Editor leert zuerst die Suche, wenn der Fokus in ihr steht', async ({ page }) => {
  const now = () => page.eval(`[document.getElementById('search').value, !!document.querySelector('.editor')]`);
  await page.click('#search');
  await page.type('b');
  await page.press('Escape');
  assert.deepEqual(await now(), ['', true]);
  await page.click('#search');
  await page.type('b');
  await page.eval(`document.querySelector('#list .main').focus()`);
  await page.press('Escape');
  assert.deepEqual(await now(), ['b', false]);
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
  await page.click('footer');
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
  assert.match(await page.eval(`document.querySelector('[data-focus="ws:${A}"]').ariaLabel`), /1 Tab$/);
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
    assert.match(await page.eval(`document.querySelector('[data-focus="ws:${ids.B}"]').ariaLabel`), /0 Tabs$/);
    await page.click('[data-focus="undo"]');
    assert.equal(await undoShown(page), false);
    assert.equal(await page.focused(), `ws:${ids.B}`);
    assert.match(await page.eval(`document.querySelector('[data-focus="ws:${ids.B}"]').ariaLabel`), /1 Tab$/);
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

test('Im Namensfeld eines neuen Workspace ist der vorgeschlagene Name markiert, Tippen ersetzt ihn, Enter wählt den Workspace', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const page = await browser.open('popup.html', env);
  try {
    await page.click('#add');
    const id = env.b.local.data.workspaces[1].id;
    assert.equal(await page.focused(), `name:${id}`);
    // Ohne vorher zu markieren wie page.type (#392)
    await page.send('Input.insertText', { text: 'Uni' });
    assert.equal(await page.eval('document.activeElement.value'), 'Uni');
    // Danach steht er bereit: Nach dem Bearbeiten geht der Fokus sonst auf den Stift, hier auf ihn selbst
    await page.press('Enter');
    assert.equal(await page.focused(), `ws:${id}`);
    await page.click(`[data-focus="ed:${id}"]`);
    await page.press('Enter');
    assert.equal(await page.focused(), `ed:${id}`);
  } finally {
    await page.close();
  }
});

// Einem gesperrten Knopf nimmt Chromium den Fokus erst beim nächsten Bild
test('Auch wenn das Anlegen schneller ist als das nächste Bild, landet der Fokus im neuen Namensfeld', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const page = await browser.open('popup.html', env);
  try {
    const focused = await page.eval(`(async () => {
      const ws = { ...state.workspaces[0], id: 'neu', name: 'Neu' };
      const next = { ...state, workspaces: [...state.workspaces, ws] };
      chrome.runtime.sendMessage = async (m) => ({ ok: true, result: m.type === 'create' ? ws : next });
      addBtn.focus();
      addBtn.click();
      while (busy) await null;
      return document.activeElement.dataset.focus;
    })()`);
    assert.equal(focused, 'name:neu');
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
      // Die Kacheln tragen die Farbe des Workspace, auch helle wie Gelb und Türkis
      for (const color of ['#3b82f6', '#22c55e', '#f59e0b', '#14b8a6', '#64748b']) {
        await page.eval(`document.querySelector('li.current').style.setProperty('--ws', '${color}'); document.querySelector('li.current .badge').style.setProperty('--ws', '${color}')`);
        for (const sel of ['li.current .meta', 'li.current .name', 'li.current .badge']) {
          const ratio = await page.contrast(sel);
          assert.ok(ratio >= 4.5, `${scheme} ${color} ${sel}: ${ratio}:1`);
        }
      }
      for (const sel of ['li:not(.current) .meta', '.search kbd', '#add-tab', '#probe']) {
        const ratio = await page.contrast(sel);
        assert.ok(ratio >= 4.5, `${scheme} ${sel}: ${ratio}:1`);
      }
    }
  } finally {
    await page.close();
  }
});

test('Rechts steht die Taste, die Tabzahl erst unter dem Zeiger oder mit dem Fokus; vorgelesen wird sie immer', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1', 'b2'] } });
  await env.w.request({ type: 'wsKeys', on: true });
  await env.w.request({ type: 'update', wsId: env.ids.B, patch: { key: '2' } });
  const page = await browser.open('popup.html', env);
  const main = `[data-focus="ws:${env.ids.B}"]`;
  const count = () => page.eval(`document.querySelector('${main} .meta').checkVisibility()`);
  const key = () => page.eval(`getComputedStyle(document.querySelector('${main}'), '::after').content`);
  try {
    assert.equal(await key(), '"2"');
    assert.equal(await count(), false);
    assert.equal(await page.eval(`document.querySelector('${main}').ariaLabel`), 'B, 2 Tabs');
    await page.press('ArrowDown');
    assert.equal(await page.focused(), `ws:${env.ids.B}`);
    assert.equal(await count(), true);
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

test('Der Tooltip eines Eintrags zeigt den vollen Namen, mit eigener Taste auch sie (#162)', { skip }, async () => {
  const long = 'Bachelorarbeit Kapitel 3 Literaturrecherche und Gliederung';
  const env = await setup({ workspaces: { [long]: ['t0'], B: ['t1'] } });
  await env.w.request({ type: 'wsKeys', on: true });
  await env.w.request({ type: 'update', wsId: env.ids.B, patch: { key: 'u' } });
  const page = await browser.open('popup.html', env);
  try {
    const title = (n) => page.eval(`document.querySelector('[data-focus="ws:${env.ids[n]}"]').title`);
    assert.equal(await title(long), long);
    assert.equal(await title('B'), 'B\nTaste U');
  } finally {
    await page.close();
  }
});

test('Eigene Tasten wechseln nur ohne Strg und Alt (#293)', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'] } });
  await env.w.request({ type: 'wsKeys', on: true });
  await env.w.request({ type: 'update', wsId: env.ids.B, patch: { key: '2' } });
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
    await page.click('#open-settings');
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
    assert.match(await page.text('#setup-hint .msg'), /Noch nicht eingerichtet/);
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
    await page.click('#open-settings');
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
    await page.click('[data-focus="setup-toggle"]');
    assert.deepEqual(page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus', 'systemAccent'].includes(t)), ['setupHint']);
    // Eingeklappt bleibt stehen, was nicht geht, auch beim nächsten Öffnen
    assert.equal(await page.eval(`!!document.querySelector('#setup-hint code')`), false);
    assert.match(await page.text('#setup-hint'), /keine automatische Sicherung/);
    assert.equal(await page.focused(), 'setup-toggle');
  } finally {
    await page.close();
  }
  page = await browser.open('popup.html', env);
  try {
    assert.equal(await page.eval(`document.querySelector('.setup-toggle').ariaExpanded`), 'false');
    await page.click('[data-focus="setup-toggle"]');
    assert.equal(await page.text('#setup-hint code'), SETUP_CMD);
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
    assert.deepEqual(page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus', 'systemAccent'].includes(t)), ['openShortcuts']);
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
    assert.deepEqual(page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus', 'systemAccent'].includes(t)), ['hideShortcutHint']);
    assert.equal(await shownBox(page, 'shortcut-hint'), false);
    assert.equal(env.b.local.data.shortcutHint, undefined);
    assert.equal(env.b.tabsByUrl('chrome://extensions/shortcuts').length, 1);
  } finally {
    await page.close();
  }
});

test('Die Einstellungen nennen die Tasten, die gerade vergeben sind; Tastenkürzel anpassen öffnet die Einstellung', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const kbd = (page) => page.eval(`[...document.querySelectorAll('#keys kbd')].map((k) => k.textContent)`);
  let page = await browser.open('popup.html', env);
  try {
    assert.deepEqual(await kbd(page), ['Alt+W', 'Alt+Shift+↑/↓', 'Alt+Q', 'frei', '↑', '↓', 'Enter', '/']);
    // Getrennt, was überall geht und was nur in der offenen Liste
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('#keys h2')].map((h) => h.textContent)`), ['Überall im Browser', 'Wenn die Liste offen ist']);
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('#keys dd')].map((l) => l.textContent)`),
      ['Liste öffnen', 'nächster / vorheriger', 'zurück zum zuletzt benutzten', 'direkt zu Workspace 1–20, Tab verschieben', 'auswählen und öffnen', 'suchen, oder einfach lostippen']);
    // Zusammengefasst nur bei gleichen Zusatztasten
    await page.eval(`renderHint({ 'prev-workspace': 'Alt+↑', 'next-workspace': 'Alt+Shift+↓' })`);
    assert.deepEqual((await kbd(page)).slice(0, 4), ['–', 'Alt+↑', 'Alt+Shift+↓', '–']);
    // Ein langes Paar ragt nicht über seine Beschreibung, keins der beiden ist in sich umbrochen
    await page.eval(`renderHint({ 'prev-workspace': 'Ctrl+Shift+↑', 'next-workspace': 'Alt+Shift+↓' })`);
    await page.click('#open-settings');
    const [over, lines] = await page.eval(`(() => {
      const box = (e) => e.getBoundingClientRect();
      const keys = [...document.querySelectorAll('#keys kbd')];
      return [keys.filter((k) => box(k).right > box(k.parentElement.nextElementSibling).left).map((k) => k.textContent), new Set(keys.map((k) => box(k).height)).size];
    })()`);
    assert.deepEqual(over, []);
    assert.equal(lines, 1);
  } finally {
    await page.close();
  }
  // Belegt eine andere Erweiterung ein Kürzel, steht dort ein Strich
  env.b.takenShortcuts = new Set(['last-workspace']);
  page = await browser.open('popup.html', env);
  try {
    assert.deepEqual((await kbd(page)).slice(0, 3), ['Alt+W', 'Alt+Shift+↑/↓', '–']);
    await page.click('#open-settings');
    await page.click('[data-focus="shortcuts"]');
    assert.deepEqual(page.sent.map((m) => m.type).filter((t) => !['state', 'token', 'kwinStatus', 'systemAccent'].includes(t)), ['openShortcuts']);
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
      await page.click('#open-settings');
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
    await drag('dragOver', await below(B, '.badge'));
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

// Zwei Workspaces mit Titeln, B liegt in einer Ablage. Das Popup steht auf der Liste.
async function searchPage() {
  const env = await setup({ workspaces: { Privat: ['a1', 'a2'], Büro: ['b1', 'b2'] } });
  for (const [name, title] of Object.entries({ a1: 'Übungsblatt', a2: 'Rezept Brot', b1: 'Buchhaltung', b2: 'Kalender' })) {
    for (const w of env.b.windows) for (const t of w.tabs) if (t.url === url(name)) t.title = title;
  }
  const page = await browser.open('popup.html', env);
  const found = () => page.eval(`[...document.querySelectorAll('#list .name, #found-tabs .name')].map((e) => e.textContent)`);
  return { env, page, found };
}

test('Schon vor dem ersten Zustand Getipptes sucht, sobald die Liste da ist', { skip }, async () => {
  const { page, found } = await searchPage();
  try {
    // Wie beim Öffnen: erst der Text, dann der erste Zustand
    await page.eval("searchEl.value = 'kalender'; state = undefined; searchEl.dispatchEvent(new Event('input')); windowId = undefined; start()");
    await page.idle();
    assert.deepEqual(await found(), ['Kalender']);
  } finally {
    await page.close();
  }
});

test('Lostippen sucht in Workspaces und Tabs aller Workspaces, erst dann werden die Tabs geladen', { skip }, async () => {
  const { env, page, found } = await searchPage();
  try {
    assert.equal(page.sent.some((m) => m.type === 'tabs'), false, 'Öffnen lädt keine Tabs');
    await page.press('b');
    assert.equal(await page.focused(), 'search');
    assert.equal(await page.eval('document.activeElement.value'), 'b');
    // Wortanfänge zuerst, dann mitten im Wort, dann nur in der Adresse
    assert.deepEqual(await found(), ['Büro', 'Rezept Brot', 'Buchhaltung', 'Übungsblatt', 'Kalender']);
    // Ohne Umlaute und mit der Adresse
    await page.type('ubungs');
    assert.deepEqual(await found(), ['Übungsblatt']);
    await page.type('kal b2.test');
    assert.deepEqual(await found(), ['Kalender']);
    assert.equal(page.sent.filter((m) => m.type === 'tabs').length, 1, 'einmal geladen');
    // Esc leert die Suche, statt das Popup zu schließen
    await page.press('Escape');
    assert.deepEqual(await found(), ['Privat', 'Büro']);
    // Die Ziffern an den Zeilen gelten wieder, Lostippen sucht weiter
    assert.equal(await page.focused(), 'BODY');
    await page.press('b');
    assert.equal(await page.focused(), 'search');
    // Aus einer Ablage: Enter wechselt dorthin und zeigt den Tab
    await page.type('kalender');
    await page.press('Enter');
    assert.equal(await page.closed(), true);
    const { tab, win, ws } = where(env, 'b2');
    assert.deepEqual([win.id, ws, tab.active], [env.win, env.ids.Büro, true]);
  } finally {
    await page.close();
  }
});

test('Suche per Tastatur: / springt ins Feld, ↓ und ↑ durch die Treffer und zurück, Ziffern gehören zur Suche', { skip }, async () => {
  const { env, page } = await searchPage();
  try {
    await page.press('/');
    assert.equal(await page.focused(), 'search');
    assert.equal(await page.eval('document.activeElement.value'), '');
    await page.press('b');
    await page.press('ArrowDown');
    assert.equal(await page.focused(), `ws:${env.ids.Büro}`);
    await page.press('ArrowDown');
    assert.equal(await page.focused(), `tab:${where(env, 'a2').tab.id}`);
    await page.press('ArrowUp');
    await page.press('ArrowUp');
    assert.equal(await page.focused(), 'search');
    await page.press('ArrowDown');
    await page.press('2');
    assert.equal(await page.eval('document.activeElement.value'), 'b2');
    assert.equal(page.sent.some((m) => m.type === 'show'), false);
  } finally {
    await page.close();
  }
});

test('Suche ohne Treffer bietet an, einen Workspace dieses Namens anzulegen', { skip }, async () => {
  const { env, page, found } = await searchPage();
  try {
    await page.press('/');
    await page.type('Reisen');
    assert.equal(await page.text('#found-note'), 'Kein Workspace und kein Tab gefunden.');
    // Enter öffnet nur Treffer und legt nichts an
    await page.press('Enter');
    assert.equal(env.b.local.data.workspaces.length, 2);
    assert.equal(await page.text('#add-named'), 'Workspace „Reisen“ anlegen');
    await page.press('ArrowDown');
    assert.equal(await page.focused(), 'add-named');
    await page.press('Enter');
    assert.deepEqual(await found(), ['Privat', 'Büro', 'Reisen']);
    assert.equal(await page.focused(), `ws:${env.b.local.data.workspaces[2].id}`);
  } finally {
    await page.close();
  }
});

test('Ein offener Editor zählt beim Suchen nicht als Treffer: Enter öffnet den passenden Tab', { skip }, async () => {
  const { env, page, found } = await searchPage();
  try {
    await page.click(`[data-focus="ed:${env.ids.Privat}"]`);
    await page.click('#search');
    await page.type('kalender');
    assert.deepEqual(await found(), ['Privat', 'Kalender']);
    await page.press('Enter');
    assert.equal(where(env, 'b2').tab.active, true);
    assert.equal(page.sent.some((m) => m.type === 'show'), false);
  } finally {
    await page.close();
  }
});

test('Ein Fehler in den Einstellungen steht in den Einstellungen', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const page = await browser.open('popup.html', env);
  try {
    page.overrides.muteStash = () => ({ ok: false, error: 'Error: kaputt' });
    await page.click('#open-settings');
    await page.click('#mute-stash');
    await page.idle();
    assert.ok(await page.eval(`document.querySelector('#error').getBoundingClientRect().height > 0`), 'Fehler nicht zu sehen');
    assert.match(await page.text('#error'), /kaputt/);
  } finally {
    await page.close();
  }
});

test('Ist ein gefundener Tab inzwischen geschlossen, meldet das Popup es und sucht neu', { skip }, async () => {
  const { env, page, found } = await searchPage();
  try {
    await page.press('/');
    await page.type('kalender');
    await env.b.chrome.tabs.remove(where(env, 'b2').tab.id);
    await page.press('Enter');
    assert.equal(await page.closed(), false);
    assert.match(await page.text('#error'), /Tab konnte nicht gezeigt werden/);
    await page.idle();
    assert.deepEqual(await found(), []);
  } finally {
    await page.close();
  }
});

test('Mit diesem Tab: legt einen Workspace an und verschiebt alle markierten Tabs dorthin', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1', 'a2', 'a3'] } });
  const { b, win } = env;
  const at = (u) => b.windows.find((w) => w.id === win).tabs.findIndex((t) => t.url === url(u));
  await b.chrome.tabs.highlight({ windowId: win, tabs: [at('a1'), at('a3')] });
  await env.w.settle();
  const page = await browser.open('popup.html', env);
  try {
    assert.equal(await page.text('#add-tab'), 'Mit 2 Tabs');
    await page.click('#add-tab');
    assert.equal(await page.closed(), true);
    const [, fresh] = b.local.data.workspaces;
    assert.equal(where(env, 'a1').ws, fresh.id);
    assert.equal(where(env, 'a3').ws, fresh.id);
    assert.equal(where(env, 'a2').ws, env.ids.A);
  } finally {
    await page.close();
  }
});

test('Einstellungen haben eine eigene Ansicht, Esc führt zurück zur Liste', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const page = await browser.open('popup.html', env);
  try {
    await page.click('#open-settings');
    assert.equal(await shownBox(page, 'main'), false);
    assert.equal(await page.focused(), 'back');
    await page.press('Escape');
    assert.equal(await shownBox(page, 'main'), true);
    assert.equal(await page.focused(), 'settings');
    assert.equal(await page.closed(), false);
  } finally {
    await page.close();
  }
});

// Öffnet das Popup neu, der erste Zustand kommt erst mit answer(), mit answer(true) stattdessen ein Fehler
async function reopen(page) {
  let answer;
  const asked = new Promise((r) => {
    page.overrides.state = (msg) => new Promise((done) => {
      answer = async (fail) => {
        if (fail) page.overrides.state = () => ({ ok: false, error: 'kaputt' });
        else delete page.overrides.state;
        done(fail ? { ok: false, error: 'kaputt' } : page.env.w.request(msg));
        await page.idle();
      };
      r();
    });
  });
  await page.send('Page.reload');
  await asked;
  return answer;
}

test('Früh Getipptes wirkt, sobald die Liste da ist, wie danach getippt', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], 'B 1': ['b1'] } });
  await env.w.request({ type: 'wsKeys', on: true });
  await env.w.request({ type: 'update', wsId: env.ids['B 1'], patch: { key: '2' } });
  const page = await browser.open('popup.html', env);
  // press() wartet, bis die Seite ruht, hier lädt sie aber noch
  const key = (k, modifiers = 0) => page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, modifiers, ...(k.length === 1 && !modifiers && { text: k }) });
  const query = () => page.eval(`[document.getElementById('search').value, ...[...document.querySelectorAll('#list .name')].map((n) => n.textContent)]`);
  try {
    let answer = await reopen(page);
    for (const k of ['b', ' ', '1']) await key(k);
    await answer();
    assert.deepEqual(await query(), ['b 1', 'B 1'], 'sucht');
    assert.equal(await page.focused(), 'search');
    await page.press('2');
    assert.equal((await query())[0], 'b 12', 'weiter getippt hängt an');

    answer = await reopen(page);
    for (const k of ['b', 'a', 'Backspace', ' ']) await key(k);
    await answer();
    assert.deepEqual(await query(), ['b ', 'B 1'], 'Backspace löscht');

    // / und Strg+F springen nur ins Feld
    for (const k of [['/'], ['f', 2]]) {
      answer = await reopen(page);
      await key(...k);
      await answer();
      assert.deepEqual(await query(), ['', 'A', 'B 1']);
      assert.equal(await page.focused(), 'search');
    }

    // Nach einem Fehler spielt „Neu laden“ nichts Altes nach
    answer = await reopen(page);
    await key('b');
    await answer(true);
    await key('b');
    delete page.overrides.state;
    await page.click('#error .btn');
    assert.deepEqual(await query(), ['', 'A', 'B 1']);

    // Die eigene Taste wechselt
    // Die Pfeiltaste wählt, Enter öffnet. Was nach beidem kommt, sucht nicht mehr
    for (const [keys, name] of [[['2', 'x'], 'B 1'], [['ArrowDown', 'Enter', 'x'], 'A'], [['b', 'Enter', 'x'], 'B 1']]) {
      answer = await reopen(page);
      const from = page.sent.length;
      for (const k of keys) await key(k);
      await answer();
      assert.equal(env.b.session.data.windowWs[env.win], env.ids[name], keys.join(' '));
      assert.equal(await page.closed(), true);
      assert.doesNotMatch((await query())[0], /x/);
      if (keys[0] !== 'b') assert.equal(page.sent.slice(from).some((m) => m.type === 'tabs'), false);
    }
  } finally {
    await page.close();
  }
});

test('Beim Öffnen ist das Popup gleich so hoch wie beim letzten Mal, aber nur bis der Zustand da ist oder scheitert', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'], C: ['c1'] } });
  env.b.installHost();
  const page = await browser.open('popup.html', env);
  const height = () => page.eval(`document.getElementById('main').offsetHeight`);
  try {
    const last = await height();
    let answer = await reopen(page);
    assert.equal(await page.eval(`document.querySelectorAll('#list li').length`), 0);
    assert.equal(await height(), last);
    await answer();
    assert.equal(await height(), last);

    // Weniger Workspaces: Die alte Höhe bleibt nicht stehen
    await env.w.request({ type: 'delete', wsId: env.ids.C });
    await env.w.request({ type: 'forgetDeleted' });
    answer = await reopen(page);
    await answer();
    const less = await height();
    assert.ok(less < last, `${less} < ${last}`);

    // Neu, dann Esc: Auch der neue Workspace zählt
    const saved = () => page.eval(`new Promise((r) => requestAnimationFrame(() => setTimeout(() => r(localStorage.getItem('height')))))`);
    await page.click('#add');
    assert.equal(await saved(), `${less}px`, 'der offene Editor zählt nicht');
    await page.press('Escape');
    assert.equal(await saved(), `${await height()}px`);
    assert.ok(await height() > less);
    // Hinweise, die erst nach der Liste kommen oder gehen: Der von KWin fehlt auch beim nächsten Öffnen zuerst
    const rest = await saved();
    await page.eval(`kwin = { problem: 'notLoaded' }; renderKwinHint()`);
    await page.click('#open-settings');
    await page.click('#mute-stash');
    await page.click('#close-settings');
    assert.equal(await saved(), rest);
    await page.eval(`kwin = null; renderKwinHint(); nativeHost = false; renderSetupHint()`);
    assert.notEqual(await saved(), rest);
    await page.eval(`nativeHost = true; renderSetupHint()`);
    assert.equal(await saved(), rest);

    // Der Zustand kommt nie, die nächste Öffnung merkt sich die Höhe der Fehlermeldung nicht
    answer = await reopen(page);
    await answer(true);
    assert.equal(await page.eval(`document.getElementById('main').style.minHeight`), '');
    assert.equal(await saved(), rest);
    // Auch ohne Zustand führt Esc aus den Einstellungen zurück
    await page.click('#open-settings');
    await page.press('Escape');
    assert.equal(await page.eval(`document.getElementById('main').hidden`), false);
  } finally {
    await page.close();
  }
});

// Chromium macht ein Popup höchstens 600 px hoch
test('Bei vielen Workspaces scrollt nur die Liste, der aktuelle ist in Sicht, Suche und Fuß bleiben stehen', { skip }, async () => {
  const names = Array.from({ length: 30 }, (_, i) => `W${i}`);
  const env = await setup({ workspaces: { A: ['a1'] } });
  env.b.local.data.workspaces.unshift(...names.map((name) => ({ id: name, name, color: '#123456', emoji: '' })));
  const page = await browser.open('popup.html', env);
  try {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 344, height: 600, deviceScaleFactor: 1, mobile: false });
    const box = await page.eval(`(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { height: r('body').height, add: r('#add').bottom, cur: r('li.current').bottom, foot: r('#main footer').top, search: r('#search').top };
    })()`);
    assert.equal(box.height, 600);
    // Gescrollt wird auf ganze Pixel, je nach Schrift fehlen Bruchteile
    assert.ok(box.add <= 600 && box.search >= 0 && box.cur < box.foot + 1, JSON.stringify(box));
    // Weit unten geöffnet, steht der Editor ganz in Sicht, nicht nur sein Namensfeld
    const low = await page.eval(`(() => {
      document.querySelector('#main .scroll').scrollTop = 0;
      const foot = document.querySelector('#main footer').getBoundingClientRect().top;
      const rows = [...document.querySelectorAll('#list li')].filter((l) => l.getBoundingClientRect().bottom < foot - 60);
      return rows.at(-1).dataset.id;
    })()`);
    await page.click(`[data-focus="ed:${low}"]`);
    const ed = await page.eval(`[document.querySelector('li.editing').getBoundingClientRect().bottom, document.querySelector('#main footer').getBoundingClientRect().top]`);
    assert.ok(ed[0] < ed[1] + 1, JSON.stringify(ed));
  } finally {
    await page.close();
  }
});

test('Lange Namen: Die Knöpfe einer Zeile liegen auch beim Suchen und ab dem zehnten nicht auf dem Namen', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const long = 'Bachelorarbeit Literatur und Quellen';
  env.b.local.data.workspaces.push(...Array.from({ length: 10 }, (_, i) => ({ id: `W${i}`, name: `${long} ${i}`, color: '#123456', emoji: '' })));
  const page = await browser.open('popup.html', env);
  const gaps = () => page.eval(`[...document.querySelectorAll('#list .row')].map((r) =>
    r.querySelector('.actions').getBoundingClientRect().left - r.querySelector('.name').getBoundingClientRect().right)`);
  try {
    assert.ok((await gaps()).every((g) => g >= 0), JSON.stringify(await gaps()));
    // Beim aktuellen fehlt ↪, der Stift steht trotzdem gleich neben der Tabzahl
    assert.ok((await gaps()).every((g) => g < 12), JSON.stringify(await gaps()));
    await page.press('/');
    await page.type('bach');
    assert.equal((await gaps()).length, 10);
    assert.ok((await gaps()).every((g) => g >= 0), JSON.stringify(await gaps()));
  } finally {
    await page.close();
  }
});

popupTest('Tasten auf den Knöpfen des Editors wechseln nicht und springen nicht in die Suche', async ({ env, page, A, ws }) => {
  await env.w.request({ type: 'wsKeys', on: true });
  await env.w.request({ type: 'update', wsId: env.ids.B, patch: { key: '2' } });
  await page.click(`[data-focus="emojis:${A}"]`);
  await page.click(`[data-focus="pick:${A}:🎓"]`);
  const at = await page.focused();
  await page.press('2');
  await page.press('b');
  await page.press('/');
  assert.equal(await page.focused(), at);
  assert.equal(await page.closed(), false);
  assert.equal(page.sent.some((m) => m.type === 'show'), false);
});

popupTest('Emoji aus der Auswahl anklicken setzt es, das erste Feld nimmt wieder den Anfangsbuchstaben', async ({ page, A, ws }) => {
  await page.click(`[data-focus="emojis:${A}"]`);
  await page.click(`[data-focus="pick:${A}:🎓"]`);
  assert.equal(ws('A').emoji, '🎓');
  assert.equal(await page.focused(), `pick:${A}:🎓`);
  await page.click(`[data-focus="pick:${A}:"]`);
  assert.equal(ws('A').emoji, '');
});

popupTest('Eigene Farbe als Hex-Code: auch kurz und ohne #, Ungültiges wird nicht gespeichert', async ({ page, A, ws }) => {
  const hex = `[data-focus="hex:${A}"]`;
  const visible = () => page.eval(`document.querySelector('${hex}').checkVisibility()`);
  assert.equal(await visible(), false);
  await page.click(`[data-focus="own:${A}"]`);
  assert.equal(await visible(), true);
  await page.click(hex);
  await page.type('blau');
  await page.press('Enter');
  assert.equal(ws('A').color, RED);
  assert.equal(await page.eval(`document.querySelector('${hex}').ariaInvalid`), 'true');
  await page.type('F80');
  await page.press('Tab');
  assert.equal(ws('A').color, '#ff8800');
  assert.equal(await visible(), true, 'bleibt nach dem Speichern offen');
  // Die Taste läge sonst unter dem Stift, solange die Maus nicht auf der Zeile ist
  assert.equal(await page.eval(`getComputedStyle(document.querySelector('li.editing .main'), '::after').color`), 'rgba(0, 0, 0, 0)');
  assert.equal(await page.eval(`document.querySelector('[data-focus="own:${A}"]').ariaPressed`), 'true');
  await page.click(hex);
  await page.type('#12ab9f');
  await page.press('Enter');
  assert.equal(ws('A').color, '#12ab9f');
  assert.equal(await page.focused(), `ed:${A}`);
});

popupTest('Eigene Farbe im Farbwähler: Ziehen zeigt sie nur, erst das Schließen speichert', async ({ page, A, ws, types }) => {
  await page.click(`[data-focus="own:${A}"]`);
  const fire = (type, value) => page.eval(`(() => { const p = document.querySelector('[data-focus="picker:${A}"]'); p.value = '${value}'; p.dispatchEvent(new Event('${type}', { bubbles: true })); })()`);
  await fire('input', '#abcdef');
  assert.deepEqual(types(), []);
  assert.equal(await page.eval(`document.querySelector('[data-focus="hex:${A}"]').value`), '#abcdef');
  assert.equal(await page.eval(`document.querySelector('li.editing .badge').style.getPropertyValue('--ws')`), '#abcdef');
  await fire('change', '#fedcba');
  await page.idle();
  assert.equal(ws('A').color, '#fedcba');
});

test('Tasten für Workspaces: aus, bis man sie einschaltet, dann nur für die, die eine bekommen', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'], B: ['b1'], C: ['c1'] } });
  const { A, B, C } = env.ids;
  const keyOf = (id) => env.b.local.data.workspaces.find((w) => w.id === id).key;
  let page = await browser.open('popup.html', env);
  const shown = () => page.eval(`[...document.querySelectorAll('#list .main')].map((m) => m.dataset.key || '')`);
  try {
    assert.deepEqual(await shown(), ['', '', '']);
    await page.press('2');
    assert.equal(await page.eval(`document.getElementById('search').value`), '2', 'ohne Tasten sucht auch eine Ziffer');
    await page.press('Escape');
    await page.click(`[data-focus="ed:${B}"]`);
    assert.equal(await page.eval(`!!document.querySelector('.key-in')`), false);
    await page.press('Escape');
    await page.click('#open-settings');
    await page.click('#ws-keys');
    assert.equal(env.b.local.data.wsKeys, true);
    assert.ok((await page.text('#keys-list')).includes('zum Workspace mit dieser Taste'));
    await page.click('#close-settings');
    assert.deepEqual(await shown(), ['', '', ''], 'keine vorgegeben');

    await page.click(`[data-focus="ed:${B}"]`);
    await page.click(`[data-focus="key:${B}"]`);
    await page.type('xU');
    assert.equal(await page.eval(`document.querySelector('.key-in').value`), 'u', 'nur das letzte Zeichen');
    await page.press('Enter');
    assert.equal(keyOf(B), 'u');
    assert.equal(await page.focused(), `ed:${B}`);
    assert.deepEqual(await shown(), ['', 'u', '']);

    // Vergibt man sie noch einmal, wandert sie; / und Leerzeichen gehören der Suche und den Knöpfen
    await page.click(`[data-focus="ed:${C}"]`);
    await page.click(`[data-focus="key:${C}"]`);
    await page.type('u');
    await page.press('Enter');
    assert.deepEqual([keyOf(B), keyOf(C)], [undefined, 'u']);
    await env.w.request({ type: 'update', wsId: C, patch: { key: '/' } });
    assert.equal(keyOf(C), undefined);
    await env.w.request({ type: 'update', wsId: C, patch: { key: 'b' } });
    await env.w.request({ type: 'update', wsId: A, patch: { name: 'A' } });
  } finally {
    await page.close();
  }
  page = await browser.open('popup.html', env);
  try {
    assert.deepEqual(await shown(), ['', '', 'b']);
    // In der Suche tippt sie nur
    await page.press('/');
    await page.press('b');
    assert.equal(await page.eval(`document.getElementById('search').value`), 'b');
    await page.press('Escape');
    await page.press('b');
    assert.equal(env.b.session.data.windowWs[env.win], C);
  } finally {
    await page.close();
  }
});

test('Farbe der Oberfläche: Standard, die von KDE oder eine eigene, Schrift bleibt in jeder lesbar', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const { version } = env.b.chrome.runtime.getManifest();
  const page = await browser.open('popup.html', env);
  const options = () => page.eval(`[...document.getElementById('accent').options].map((o) => o.value)`);
  const tint = () => page.eval(`document.documentElement.classList.contains('tinted') && document.documentElement.style.getPropertyValue('--accent')`);
  const choose = async (v) => {
    await page.eval(`(() => { const s = document.getElementById('accent'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
    await page.idle();
  };
  try {
    assert.deepEqual(await options(), ['default', 'own'], 'ohne native-host.sh keine Systemfarbe');
    assert.equal(await tint(), false);
    env.b.nativeHost = (msg) => (msg.status ? { ok: true, loaded: true, keyKnown: true, version, accent: '#e93a9a' } : { ok: true });
    await env.w.request({ type: 'kwinStatus' });
    await page.click('#open-settings');
    await page.click('#mute-stash');
    assert.deepEqual(await options(), ['default', 'system', 'own']);
    await choose('system');
    assert.equal(env.b.local.data.accent, 'system');
    assert.equal(await tint(), '#e93a9a');
    // Die eigene beginnt mit der, die gerade gilt
    await choose('own');
    assert.equal(env.b.local.data.accent, '#e93a9a');
    await page.click('[data-focus="hex:accent"]');
    await page.type('f80');
    await page.press('Enter');
    assert.equal(env.b.local.data.accent, '#ff8800');
    assert.equal(await tint(), '#ff8800');
    // Esc speichert ein geändertes Feld, der Fokus geht auf den Knopf der Einstellungen
    await page.click('[data-focus="hex:accent"]');
    await page.type('0a0');
    await page.press('Escape');
    assert.equal(env.b.local.data.accent, '#00aa00');
    assert.equal(await page.focused(), 'settings');
    // Ein ungültiger Wert steht beim nächsten Öffnen nicht mehr da
    await page.click('#open-settings');
    await page.click('[data-focus="hex:accent"]');
    await page.type('blau');
    await page.press('Escape');
    await page.click('#open-settings');
    assert.deepEqual(await page.eval(`(() => { const h = document.querySelector('[data-focus="hex:accent"]'); return [h.value, h.ariaInvalid]; })()`), ['#00aa00', null]);
    await env.w.request({ type: 'accent', accent: '#ff8800' });
    await env.w.request({ type: 'accent', accent: 'rot' });
    assert.equal(env.b.local.data.accent, '#ff8800', 'nur gültige Farben');

    // Kontrast in hell und dunkel: Text 4,5:1, Schalter und Fokus 3:1, gefüllte Knöpfe 4,5:1
    const lowContrast = (scheme) => page.eval(`(() => {
      const ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      const probe = document.body.appendChild(document.createElement('i'));
      const lum = (v) => {
        probe.style.color = v.startsWith('--') ? 'var(' + v + ')' : v;
        ctx.fillStyle = getComputedStyle(probe).color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((c) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const low = [];
      const off = document.querySelector('.switch:not(:checked)');
      off.style.transition = 'none';
      for (const c of [null, '#ffff00', '#00ff00', '#00ffff', '#ff0000', '#0000ff', '#ff00ff', '#e93a9a', '#000000', '#ffffff', '#808080']) {
        applyAccent(c);
        for (const [a, b, min] of [['--fg', '--bg', 7], ['--fg', '--hover', 7], ['--muted', '--bg', 4.5], ['--muted', '--card', 4.5], ['--muted', '--hover', 4.5], ['--danger', '--bg', 4.5], ['--focus', '--bg', 3], ['--on-fill', '--focus', 4.5], [getComputedStyle(off).backgroundColor, '--bg', 3], [getComputedStyle(off).backgroundColor, '--hover', 3]]) {
          const got = ratio(a, b);
          if (got < min) low.push(['${scheme}', c, a, b, got.toFixed(2)].join(' '));
        }
      }
      return low;
    })()`);
    for (const scheme of ['light', 'dark']) {
      await page.scheme(scheme);
      assert.deepEqual(await lowContrast(scheme), []);
    }
  } finally {
    await page.eval(`localStorage.clear()`).catch(() => {});
    await page.close();
  }
});

// Merkt sich statt eines neuen Tabs die Adresse
const catchOpen = (page) => page.eval('void (window.__opened = [], window.open = (u) => { window.__opened.push(u); return null; })');
const opened = async (page) => (await page.eval('window.__opened')).map((u) => new URL(u).searchParams);

test('„Auf GitHub melden“ neben einem Fehler öffnet ein Issue mit der Meldung, ohne Namen', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const page = await browser.open('popup.html', env);
  try {
    await catchOpen(page);
    page.overrides.muteStash = () => ({ ok: false, error: 'Error: „Geheim“ kaputt' });
    await page.click('#open-settings');
    await page.click('#mute-stash');
    await page.idle();
    await page.dblclick('#error [data-focus=report]');
    const all = await opened(page);
    assert.equal(all.length, 1, 'Doppelklick öffnet nur ein Issue');
    assert.match(all[0].get('body'), /> \[entfernt\]\n/);
    assert.ok(!all[0].get('body').includes('Geheim'));
  } finally {
    await page.close();
  }
});

test('„Problem melden“ in den Einstellungen öffnet ein Issue ohne Fehlermeldung', { skip }, async () => {
  const env = await setup({ workspaces: { A: ['a1'] } });
  const page = await browser.open('popup.html', env);
  try {
    await catchOpen(page);
    await page.click('#open-settings');
    await page.click('#report');
    const [p] = await opened(page);
    assert.equal(p.get('title'), '');
    assert.match(p.get('body'), /### Was ist passiert\?/);
    assert.doesNotMatch(p.get('body'), /### Fehlermeldung/);
  } finally {
    await page.close();
  }
});

popupTest('Alle Knöpfe reagieren auf den Zeiger, gesperrte nicht, die einer Zeile in der Farbe ihres Workspace', async ({ env, page, A }) => {
  const { B } = env.ids;
  for (const scheme of ['light', 'dark']) {
    await page.scheme(scheme);
    assert.deepEqual(await page.wrongHover(), [], `Liste und Editor, ${scheme}`);
  }
  await page.press('Escape');
  // Ton-Knopf wie der Stift daneben, auch solange dieser den Editor offen hält
  page.overrides.state = async (msg) => {
    const r = await env.w.request(msg);
    for (const w of r.result.workspaces) w.audible = 1;
    return r;
  };
  await page.eval('void load()');
  await page.idle();
  for (const id of [A, B]) {
    const { on: pen, off: rest } = await page.hover(`[data-focus="ed:${id}"]`);
    const { on: sound } = await page.hover(`[data-focus="snd:${id}"]`);
    assert.equal(sound.bg, pen.bg);
    await page.click(`[data-focus="ed:${id}"]`);
    const open = await page.hover(`[data-focus="ed:${id}"]`);
    assert.equal(open.on.bg, pen.bg);
    assert.notEqual(open.off.bg, rest.bg, 'offener Stift ist hervorgehoben');
    await page.click(`[data-focus="ed:${id}"]`);
  }
  // Schrift auf der aktuellen Zeile unter dem Zeiger bleibt lesbar, auch auf Gelb und Türkis
  for (const scheme of ['light', 'dark']) {
    await page.scheme(scheme);
    for (const color of await page.eval('state.colors')) {
      await page.eval(`document.querySelector('li.current').style.setProperty('--ws', '${color}')`);
      await page.hover('li.current .main');
      const got = await page.contrast('li.current .meta');
      assert.ok(got >= 4.5, `${scheme} ${color}: ${got}`);
    }
  }
  await page.click('#open-settings');
  assert.deepEqual(await page.wrongHover(), [], 'Einstellungen');
});
