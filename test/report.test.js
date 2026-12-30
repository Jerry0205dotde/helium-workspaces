'use strict';
// „Problem melden“: Das Issue ist öffentlich, deshalb darf aus einer Fehlermeldung nichts
// Privates hineingelangen. Läuft ohne Browser, die Knöpfe prüfen popup.test.js und transfer.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const i18n = require('./i18n');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'extension', 'report.js'), 'utf8');

function load(locale, { answers = {}, navigator = { userAgent: 'Test/1' } } = {}) {
  const table = i18n.messages(locale);
  const ctx = vm.createContext({
    tr: (key, ...subs) => i18n.getMessage(table, key, subs.map(String)),
    errorText: (err) => String(err?.message || err || '').replace(/^Error:\s*/, ''),
    send: async ({ type }) => {
      if (answers[type] instanceof Error) throw answers[type];
      return answers[type];
    },
    chrome: { runtime: { getManifest: () => ({ version: '1.2.3' }) } },
    navigator,
    URLSearchParams,
    // Die Frist läuft im Test sofort ab, aber erst nach den Antworten
    setTimeout: (fn) => setTimeout(fn, 20),
  });
  vm.runInContext(SRC, ctx);
  return { ctx, tr: ctx.tr };
}

for (const locale of ['de', 'en']) {
  test(`Aus der Fehlermeldung verschwindet, was privat sein kann (${locale})`, () => {
    const { ctx, tr } = load(locale);
    const secret = 'geheim';
    for (const s of [
      tr('exWhereWsNamed', 2, secret),
      tr('exWhereWsNamed', 2, `“a” ${secret} "b" „c“ ${secret}`),
      tr('exWhereWsNamed', 2, `Zeile\n${secret}`),
      tr('exBadUrl', `https://${secret}.example/`),
      `Invalid url: "https://x.example/${secret}".`,
      `Cannot open https://x.example/${secret}?q=1`,
      `chrome-extension://${secret}/stash.html#x`,
      `data:text/html,${secret} abgelehnt`,
      `Unexpected token 'x', '${secret}' is not valid`,
      tr('autoBackupWriteFailed', `/home/${secret}/.local/share/x.json.gz`),
      tr('autoBackupWriteFailed', `/home/max/Meine Daten/${secret}.json`),
      tr('autoBackupWriteFailed', `~/Meine Daten/${secret}.json`),
      tr('autoBackupWriteFailed', `/${secret}`),
      `C:\\Users\\Max M\\${secret}.json`,
      `file:///home/max/Meine Daten/${secret}.json`,
    ]) {
      const out = ctx.scrub(s);
      assert.ok(!out.includes(secret), `${s} → ${out}`);
      assert.ok(out.includes(tr('reportRemoved')), out);
    }
    assert.ok(!ctx.scrub('Key 0123456789abcdef01234567 unknown').includes('0123456789'));
  });
}

test('Gewöhnliche Fehlermeldungen bleiben lesbar', () => {
  const { ctx, tr } = load('de');
  for (const s of ['No tab with id: 42.', "Couldn't move the tab, it doesn't exist", tr('limitTabs', 5000, 5001), tr('exportInterrupted', 'FILE_NO_SPACE')]) assert.equal(ctx.scrub(s), s);
  assert.equal(ctx.scrub('x '.repeat(5000)).length, 1000);
});

const params = async (ctx, ...args) => {
  const u = new URL(await ctx.reportUrl(...args));
  assert.equal(u.origin + u.pathname, 'https://github.com/Jerry0205dotde/helium-workspaces/issues/new');
  return { title: u.searchParams.get('title'), body: u.searchParams.get('body') };
};

test('Das Issue nennt Fehler, Version, Browser und KWin-Skript, aber nicht den Schlüssel', async () => {
  const token = '0123456789abcdef01234567';
  const navigator = {
    userAgentData: {
      platform: 'Linux',
      getHighEntropyValues: async () => ({ fullVersionList: [{ brand: 'Not/A)Brand', version: '8.0' }, { brand: 'Chromium', version: '147.0.1.2' }] }),
    },
  };
  const { ctx } = load('de', { navigator, answers: { kwinStatus: { problem: 'keyUnknown', token }, token: { token, nativeHost: true } } });
  const { title, body } = await params(ctx, 'Wechsel fehlgeschlagen', new Error('No tab with id: 42.'));
  assert.equal(title, 'Wechsel fehlgeschlagen');
  assert.match(body, /> Wechsel fehlgeschlagen\n>\n> No tab with id: 42\./);
  assert.match(body, /- Erweiterung: 1\.2\.3\n- Browser: Chromium 147\.0\.1\.2 \(Linux\)\n- KWin-Skript: Das KWin-Skript kennt/);
  assert.ok(!body.includes(token));
});

test('Ohne Fehler bleibt der Titel leer, und eine fehlende Antwort hält das Issue nicht auf', async () => {
  for (const answer of [new Error('kaputt'), new Promise(() => {})]) {
    const { ctx } = load('de', { answers: { kwinStatus: answer, token: { nativeHost: true } } });
    const { title, body } = await params(ctx);
    assert.equal(title, '');
    assert.doesNotMatch(body, /Fehlermeldung/);
    assert.match(body, /- KWin-Skript: unbekannt$/);
  }
});

test('Der Zustand des KWin-Skripts ohne Problem und ohne native-host.sh', async () => {
  for (const [nativeHost, text] of [[true, 'kein Problem erkannt'], [false, 'unbekannt, native-host.sh antwortet nicht']]) {
    const { ctx } = load('de', { answers: { kwinStatus: null, token: { nativeHost } } });
    assert.ok((await params(ctx)).body.endsWith(`- KWin-Skript: ${text}`));
  }
});

test('Titel ohne Zeitpunkt, die Meldung samt Zeitpunkt steht im Text', async () => {
  const { ctx } = load('de');
  const { title, body } = await params(ctx, 'Sicherung fehlgeschlagen', 'kaputt', 'Sicherung am 1.1. fehlgeschlagen');
  assert.equal(title, 'Sicherung fehlgeschlagen');
  assert.match(body, /> Sicherung am 1\.1\. fehlgeschlagen\n>\n> kaputt/);
});

for (const locale of ['de', 'en']) {
  test(`Erwartete Meldungen sind kein Anlass für ein Issue (${locale})`, () => {
    const { ctx, tr } = load(locale);
    // Jede Meldung zu Importdatei und Grenzen, auch eine, die später dazukommt
    const keys = Object.keys(i18n.messages(locale)).filter((k) => /^(ex(?!Where)|limit)[A-Z]/.test(k));
    assert.ok(keys.length > 20);
    for (const k of [...keys, 'fileTooLarge', 'autoBackupNoHost', 'autoBackupIncognito', 'exportCanceled']) {
      const msg = tr(k, 'a (b)', 'c\nd');
      assert.ok(ctx.isExpected(tr('fileRejected'), new Error(msg)), k);
      assert.ok(ctx.isExpected(tr('fileRejected'), `${tr('exWhereWsNamed', 1, 'X: Y')}: ${msg}`), `${k} mit Stelle`);
    }
    for (const msg of ['No tab with id: 42.', '', tr('error'), tr('autoBackupTimeout'), tr('autoBackupWriteFailed', '/x'), tr('autoBackupHostFailed', 'install'), tr('exportInterrupted', 'FILE_NO_SPACE')]) {
      assert.ok(!ctx.isExpected(tr('importFailed'), msg), msg);
    }
    // Ein früherer Stand stammt von der Erweiterung selbst
    assert.ok(!ctx.isExpected(tr('earlierRejected'), tr('exNotJson')));
    assert.ok(ctx.isExpected(tr('earlierRejected'), tr('earlierGone')));
  });
}
