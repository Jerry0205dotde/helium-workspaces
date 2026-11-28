'use strict';
// Reicht das Store-Paket eines Releases im Chrome Web Store zur Prüfung ein (#51), aufgerufen
// von webstore.yml: node .github/scripts/webstore.js <zip> <Version>
// Im Store läuft pro Erweiterung immer nur eine Prüfung. Wird gerade eine Version geprüft oder ist
// die Version schon im Store, passiert nichts. Nach bestandener Prüfung veröffentlicht der Store sie selbst.

const crypto = require('node:crypto');
const fs = require('node:fs');

const API = 'https://chromewebstore.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
const ITEM = 'lgbjnmadobikjaclledhpooneefdojao';

// Ist Version a höher als b? Numerisch je Stelle, 0.3.10 ist höher als 0.3.9
function newer(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

async function call(fetch, url, init = {}) {
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method || 'GET'} ${url}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

// Zugangstoken für ein Dienstkonto: ein mit dessen Schlüssel signiertes JWT gegen ein Token tauschen
async function accessToken(fetch, key, now = Date.now()) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const aud = key.token_uri || 'https://oauth2.googleapis.com/token';
  const iat = Math.floor(now / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope: SCOPE, aud, iat, exp: iat + 3600 })}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(unsigned), key.private_key).toString('base64url');
  const res = await call(fetch, aud, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }).toString(),
  });
  if (!res.access_token) throw new Error(`Kein Zugangstoken: ${JSON.stringify(res)}`);
  return res.access_token;
}

const versionOf = (revision) => revision?.distributionChannels?.map((c) => c.crxVersion).find(Boolean) ?? '?';

async function submit({ fetch, token, publisher, version, zip, log = console.log, wait, polls = 60 }) {
  wait ??= (ms) => new Promise((r) => setTimeout(r, ms));
  const item = `publishers/${publisher}/items/${ITEM}`;
  const auth = { authorization: `Bearer ${token}` };
  const status = () => call(fetch, `${API}/v2/${item}:fetchStatus`, { headers: auth });

  const s = await status();
  if (s.takenDown) throw new Error('Der Store hat die Erweiterung entfernt, Nachricht im Dashboard und per E-Mail');
  const submitted = s.submittedItemRevisionStatus;
  if (submitted?.state === 'PENDING_REVIEW') return `Version ${versionOf(submitted)} wird noch geprüft, ${version} kommt beim nächsten Lauf`;
  if (submitted?.state === 'STAGED') return `Version ${versionOf(submitted)} ist freigegeben und wartet im Dashboard aufs Veröffentlichen`;
  if (/IN_PROGRESS/.test(s.lastAsyncUploadState || '')) return 'Ein Upload wird noch verarbeitet';

  // Höchste Version, die der Store schon kennt: veröffentlicht oder zuletzt eingereicht, auch abgelehnt.
  // Eine abgelehnte Version wird so nicht immer wieder eingereicht, erst die nächste höhere
  const known = [s.publishedItemRevisionStatus, submitted]
    .flatMap((r) => r?.distributionChannels ?? [])
    .map((c) => c.crxVersion)
    .filter(Boolean)
    .reduce((a, b) => (newer(b, a) ? b : a), '0');
  if (!newer(version, known)) return `Im Store ist schon Version ${known}${submitted ? ` (${submitted.state})` : ''}, nichts einzureichen`;

  const up = await call(fetch, `${API}/upload/v2/${item}:upload`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/zip' },
    body: zip,
  });
  let state = up.uploadState;
  for (let i = 0; /IN_PROGRESS/.test(state || ''); i++) {
    if (i >= polls) throw new Error('Der Upload wurde nicht rechtzeitig fertig');
    await wait(5000);
    state = (await status()).lastAsyncUploadState;
  }
  if (state !== 'SUCCEEDED') throw new Error(`Upload fehlgeschlagen (${state}): ${JSON.stringify(up)}`);
  if (up.crxVersion && up.crxVersion !== version) throw new Error(`Hochgeladen wurde ${up.crxVersion} statt ${version}`);

  const pub = await call(fetch, `${API}/v2/${item}:publish`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: '{}',
  });
  for (const w of pub.warningInfo?.warnings ?? []) log(`::warning::${w.reason}: ${w.description}`);
  if (!['PENDING_REVIEW', 'STAGED', 'PUBLISHED'].includes(pub.state)) throw new Error(`Einreichen fehlgeschlagen: ${JSON.stringify(pub)}`);
  return `Version ${version} eingereicht (${pub.state})`;
}

module.exports = { newer, accessToken, submit, ITEM };

if (require.main === module) {
  const [zipPath, version] = process.argv.slice(2);
  (async () => {
    const token = await accessToken(fetch, JSON.parse(process.env.CWS_SERVICE_ACCOUNT));
    const msg = await submit({ fetch, token, publisher: process.env.CWS_PUBLISHER_ID, version, zip: fs.readFileSync(zipPath) });
    console.log(`::notice::${msg}`);
  })().catch((e) => {
    console.error(`::error::${e.message}`);
    process.exitCode = 1;
  });
}
