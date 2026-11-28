'use strict';
// Einreichen im Chrome Web Store (.github/scripts/webstore.js) gegen eine Nachbildung der Store-API

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { newer, accessToken, submit, ITEM } = require('../.github/scripts/webstore.js');

const PUB = 'pub123';
const BASE = `https://chromewebstore.googleapis.com/v2/publishers/${PUB}/items/${ITEM}`;
const UPLOAD = `https://chromewebstore.googleapis.com/upload/v2/publishers/${PUB}/items/${ITEM}:upload`;

const revision = (state, crxVersion) => ({ state, distributionChannels: [{ deployPercentage: 100, crxVersion }] });

// Antworten je URL als Liste, die nacheinander abgearbeitet wird; die letzte bleibt stehen
function fakeStore(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, ...init });
    const list = routes[url];
    assert.ok(list, `unerwartete Anfrage ${url}`);
    const r = list.length > 1 ? list.shift() : list[0];
    const status = r.status ?? 200;
    return { ok: status < 300, status, text: async () => JSON.stringify(r.body ?? r) };
  };
  return { fetch, calls, urls: () => calls.map((c) => c.url) };
}

const run = (store, extra = {}) =>
  submit({ fetch: store.fetch, token: 'tok', publisher: PUB, version: '0.3.50', zip: Buffer.from('ZIP'), log: () => {}, wait: async () => {}, ...extra });

test('Versionen werden je Stelle numerisch verglichen', () => {
  assert.equal(newer('0.3.10', '0.3.9'), true);
  assert.equal(newer('0.3.9', '0.3.10'), false);
  assert.equal(newer('0.3.50', '0.3.50'), false);
  assert.equal(newer('0.4', '0.3.99'), true);
  assert.equal(newer('0.3.50', '0'), true);
});

test('Neue Version: hochladen, dann einreichen', async () => {
  const store = fakeStore({
    [`${BASE}:fetchStatus`]: [{ publishedItemRevisionStatus: revision('PUBLISHED', '0.3.49') }],
    [UPLOAD]: [{ uploadState: 'SUCCEEDED', crxVersion: '0.3.50' }],
    [`${BASE}:publish`]: [{ state: 'PENDING_REVIEW' }],
  });
  assert.match(await run(store), /0\.3\.50 eingereicht \(PENDING_REVIEW\)/);
  assert.deepEqual(store.urls(), [`${BASE}:fetchStatus`, UPLOAD, `${BASE}:publish`]);
  for (const c of store.calls) assert.equal(c.headers.authorization, 'Bearer tok');
  const up = store.calls[1];
  assert.equal(up.method, 'POST');
  assert.equal(up.body.toString(), 'ZIP');
  assert.equal(store.calls[2].method, 'POST');
});

test('Läuft eine Prüfung, wird nichts hochgeladen', async () => {
  const store = fakeStore({
    [`${BASE}:fetchStatus`]: [{ publishedItemRevisionStatus: revision('PUBLISHED', '0.3.48'), submittedItemRevisionStatus: revision('PENDING_REVIEW', '0.3.49') }],
  });
  assert.match(await run(store), /0\.3\.49 wird noch geprüft/);
  assert.deepEqual(store.urls(), [`${BASE}:fetchStatus`]);
});

test('Freigegeben und wartend oder laufender Upload: nichts hochladen', async () => {
  for (const s of [{ submittedItemRevisionStatus: revision('STAGED', '0.3.49') }, { lastAsyncUploadState: 'IN_PROGRESS' }]) {
    const store = fakeStore({ [`${BASE}:fetchStatus`]: [s] });
    await run(store);
    assert.deepEqual(store.urls(), [`${BASE}:fetchStatus`]);
  }
});

test('Ist die Version schon im Store, auch abgelehnt, wird sie nicht noch einmal eingereicht', async () => {
  for (const s of [
    { publishedItemRevisionStatus: revision('PUBLISHED', '0.3.50') },
    { publishedItemRevisionStatus: revision('PUBLISHED', '0.3.49'), submittedItemRevisionStatus: revision('REJECTED', '0.3.50') },
    { publishedItemRevisionStatus: revision('PUBLISHED', '0.3.51') },
  ]) {
    const store = fakeStore({ [`${BASE}:fetchStatus`]: [s] });
    assert.match(await run(store), /nichts einzureichen/);
    assert.deepEqual(store.urls(), [`${BASE}:fetchStatus`]);
  }
});

test('Nach einer abgelehnten Version wird die nächste höhere eingereicht', async () => {
  const store = fakeStore({
    [`${BASE}:fetchStatus`]: [{ submittedItemRevisionStatus: revision('REJECTED', '0.3.49') }],
    [UPLOAD]: [{ uploadState: 'SUCCEEDED', crxVersion: '0.3.50' }],
    [`${BASE}:publish`]: [{ state: 'PENDING_REVIEW' }],
  });
  assert.match(await run(store), /eingereicht/);
});

test('Wird der Upload noch verarbeitet, wartet das Skript auf fetchStatus', async () => {
  const store = fakeStore({
    [`${BASE}:fetchStatus`]: [{}, { lastAsyncUploadState: 'IN_PROGRESS' }, { lastAsyncUploadState: 'SUCCEEDED' }],
    [UPLOAD]: [{ uploadState: 'IN_PROGRESS' }],
    [`${BASE}:publish`]: [{ state: 'PENDING_REVIEW' }],
  });
  assert.match(await run(store), /eingereicht/);
  assert.deepEqual(store.urls(), [`${BASE}:fetchStatus`, UPLOAD, `${BASE}:fetchStatus`, `${BASE}:fetchStatus`, `${BASE}:publish`]);
});

test('Scheitert der Upload, wird nicht eingereicht', async () => {
  for (const routes of [
    { [UPLOAD]: [{ uploadState: 'FAILED' }] },
    { [UPLOAD]: [{ status: 400, body: { error: { message: 'version must be greater' } } }] },
    { [UPLOAD]: [{ uploadState: 'SUCCEEDED', crxVersion: '0.3.49' }] },
  ]) {
    const store = fakeStore({ [`${BASE}:fetchStatus`]: [{}], ...routes });
    await assert.rejects(run(store));
    assert.ok(!store.urls().includes(`${BASE}:publish`));
  }
});

test('Hängt der Upload, bricht das Skript nach den Versuchen ab', async () => {
  const store = fakeStore({
    [`${BASE}:fetchStatus`]: [{}, { lastAsyncUploadState: 'IN_PROGRESS' }],
    [UPLOAD]: [{ uploadState: 'IN_PROGRESS' }],
  });
  await assert.rejects(run(store, { polls: 3 }), /nicht rechtzeitig/);
});

test('Lehnt der Store das Einreichen ab, schlägt der Lauf fehl; Warnungen landen im Log', async () => {
  const lines = [];
  const store = fakeStore({
    [`${BASE}:fetchStatus`]: [{}],
    [UPLOAD]: [{ uploadState: 'SUCCEEDED' }],
    [`${BASE}:publish`]: [{ state: 'ITEM_STATE_UNSPECIFIED', warningInfo: { warnings: [{ reason: 'R', description: 'D' }] } }],
  });
  await assert.rejects(run(store, { log: (l) => lines.push(l) }), /Einreichen fehlgeschlagen/);
  assert.deepEqual(lines, ['::warning::R: D']);
});

test('Entfernte Erweiterung: Fehler statt Einreichen', async () => {
  const store = fakeStore({ [`${BASE}:fetchStatus`]: [{ takenDown: true }] });
  await assert.rejects(run(store), /entfernt/);
});

test('Zugangstoken: signiertes JWT des Dienstkontos gegen Token getauscht', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = {
    client_email: 'ci@projekt.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    token_uri: 'https://oauth2.googleapis.com/token',
  };
  const store = fakeStore({ [key.token_uri]: [{ access_token: 'ya29.x' }] });
  assert.equal(await accessToken(store.fetch, key, 1_700_000_000_000), 'ya29.x');
  const form = new URLSearchParams(store.calls[0].body);
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [h, p, sig] = form.get('assertion').split('.');
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, 'base64url')));
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url')), {
    iss: key.client_email,
    scope: 'https://www.googleapis.com/auth/chromewebstore',
    aud: key.token_uri,
    iat: 1_700_000_000,
    exp: 1_700_003_600,
  });

  const bad = fakeStore({ [key.token_uri]: [{ status: 401, body: { error: 'invalid_grant' } }] });
  await assert.rejects(accessToken(bad.fetch, key), /401.*invalid_grant/);
});
