'use strict';
// Einreichen im Chrome Web Store (.github/scripts/webstore.js) gegen eine Nachbildung der Store-API

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { newer, accessToken, samePackage, submit, ITEM } = require('../.github/scripts/webstore.js');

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

// ZIP wie zip -qrX in tag.yml: Ordnereintrag, Dateien gespeichert oder komprimiert
function makeZip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries({ 'icons/': null, ...files })) {
    const raw = Buffer.from(content ?? '');
    const deflate = raw.length > 20;
    const data = deflate ? zlib.deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(deflate ? 8 : 0, 8);
    head.writeUInt32LE(zlib.crc32(raw), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(deflate ? 8 : 0, 10);
    c.writeUInt32LE(zlib.crc32(raw), 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    local.push(head, n, data);
    central.push(c, n);
    offset += head.length + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

const pkg = (version, js = 'console.log("Workspaces");') =>
  makeZip({
    'manifest.json': JSON.stringify({ name: 'W', version, background: { service_worker: `background.js?v=${version}` } }, null, 2),
    'background.js': js,
    'icons/16.png': 'PNG',
  });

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

test('Store-Pakete, die sich nur in der Version unterscheiden, gelten als gleich', () => {
  assert.equal(samePackage(pkg('0.3.49'), pkg('0.3.50')), true);
  assert.equal(samePackage(pkg('0.3.49'), pkg('0.3.50', 'console.log("Neu");')), false);
  assert.equal(samePackage(pkg('0.3.49'), makeZip({ 'manifest.json': JSON.stringify({ version: '0.3.50' }) })), false);
});

test('Gleicht das Paket bis auf die Version einer Version im Store, wird nicht eingereicht', async () => {
  for (const s of [
    { publishedItemRevisionStatus: revision('PUBLISHED', '0.3.49') },
    { publishedItemRevisionStatus: revision('PUBLISHED', '0.3.48'), submittedItemRevisionStatus: revision('REJECTED', '0.3.49') },
  ]) {
    const store = fakeStore({ [`${BASE}:fetchStatus`]: [s] });
    const asked = [];
    const previous = async (v) => (asked.push(v), v === '0.3.49' ? pkg('0.3.49') : pkg(v, 'alt'));
    assert.match(await run(store, { zip: pkg('0.3.50'), previous }), /gleicht bis auf die Version dem von 0\.3\.49/);
    assert.deepEqual(store.urls(), [`${BASE}:fetchStatus`]);
    assert.ok(asked.includes('0.3.49'));
  }
});

test('Anderes Paket oder keins zum Vergleichen: wird eingereicht', async () => {
  for (const previous of [async (v) => pkg(v, 'alt'), async () => null]) {
    const store = fakeStore({
      [`${BASE}:fetchStatus`]: [{ publishedItemRevisionStatus: revision('PUBLISHED', '0.3.49') }],
      [UPLOAD]: [{ uploadState: 'SUCCEEDED', crxVersion: '0.3.50' }],
      [`${BASE}:publish`]: [{ state: 'PENDING_REVIEW' }],
    });
    assert.match(await run(store, { zip: pkg('0.3.50'), previous }), /0\.3\.50 eingereicht/);
  }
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
