'use strict';
// Reicht das Store-Paket eines Releases im Chrome Web Store zur Prüfung ein (#51), aufgerufen
// von webstore.yml: node .github/scripts/webstore.js <zip> <Version>
// Im Store läuft pro Erweiterung immer nur eine Prüfung. Wird gerade eine Version geprüft oder ist
// die Version schon im Store, passiert nichts. Ebenso, wenn sich das Paket gegenüber einer Version im Store
// nur in der Versionsnummer unterscheidet. Nach bestandener Prüfung veröffentlicht der Store sie selbst.

const crypto = require('node:crypto');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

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

// Dateien eines ZIP-Archivs als Map Name → Inhalt, ohne Ordnereinträge. Gelesen wird das
// zentrale Verzeichnis am Ende, die Daten stehen gespeichert (0) oder komprimiert (8) darin
function unzip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Kein ZIP-Archiv');
  const files = new Map();
  let p = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Kaputtes ZIP-Archiv');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (name.endsWith('/')) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) files.set(name, data);
    else if (method === 8) files.set(name, zlib.inflateRawSync(data));
    else throw new Error(`${name}: Kompressionsmethode ${method} unbekannt`);
  }
  return files;
}

// Gleichen sich zwei Store-Pakete bis auf die Version? Die steht nur im Manifest, dort auch im Pfad
// des Service Workers (background.js?v=…)
function samePackage(a, b) {
  const norm = (zip) => {
    const files = unzip(zip);
    const m = files.get('manifest.json');
    if (m) files.set('manifest.json', Buffer.from(m.toString('utf8').replaceAll(JSON.parse(m).version, '')));
    return files;
  };
  const x = norm(a);
  const y = norm(b);
  return x.size === y.size && [...x].every(([name, data]) => y.get(name)?.equals(data));
}

async function submit({ fetch, token, publisher, version, zip, previous, log = console.log, wait, polls = 60 }) {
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

  // Hat sich am Paket außer der Version nichts geändert, etwa weil nur das KWin-Skript neu ist und die
  // Version mitzieht, gäbe es eine Prüfung ohne neuen Code. Verglichen wird mit jeder Version im Store
  for (const v of new Set([versionOf(s.publishedItemRevisionStatus), versionOf(submitted)])) {
    if (v === '?' || !previous) continue;
    const old = await previous(v);
    if (old && samePackage(old, zip)) return `Das Paket von ${version} gleicht bis auf die Version dem von ${v} im Store, nichts einzureichen`;
  }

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

module.exports = { newer, accessToken, samePackage, submit, ITEM };

if (require.main === module) {
  const [zipPath, version] = process.argv.slice(2);
  (async () => {
    const token = await accessToken(fetch, JSON.parse(process.env.CWS_SERVICE_ACCOUNT));
    // Store-Paket des Releases einer Version im Store; fehlt es (vor 0.3.49), wird eingereicht
    const previous = (v) => {
      try {
        return execFileSync('gh', ['release', 'download', `v${v}`, '--pattern', '*-webstore.zip', '--output', '-'], {
          maxBuffer: 1 << 30,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        console.log(`::warning::Kein Store-Paket für ${v} zum Vergleichen: ${String(e.stderr || '').trim() || e.message}`);
        return null;
      }
    };
    const msg = await submit({ fetch, token, publisher: process.env.CWS_PUBLISHER_ID, version, zip: fs.readFileSync(zipPath), previous });
    console.log(`::notice::${msg}`);
  })().catch((e) => {
    console.error(`::error::${e.message}`);
    process.exitCode = 1;
  });
}
