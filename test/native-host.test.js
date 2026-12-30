'use strict';
// native-host.sh wie aus dem Browser aufgerufen: Nachricht mit vorangestellter Länge auf stdin,
// stdin bleibt danach offen wie bei Chromium. install.sh und kreadconfig6 sind nachgebildet.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const zlib = require('node:zlib');

const HOST = path.join(__dirname, '..', 'native-host.sh');
const KEY = '0123456789abcdef01234567';
const OTHER = 'fedcba9876543210fedcba98';

const frame = (text) => {
  const body = Buffer.from(text);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(body.length);
  return Buffer.concat([len, body]);
};

// known: was kreadconfig6 als eingetragene Schlüssel liefert, installExit: Ergebnis von install.sh,
// env: weitere Umgebungsvariablen, etwa XDG_DATA_HOME für die Sicherungen, bins: weitere
// nachgebildete Programme als Name -> Inhalt, etwa qdbus6
async function host(message, { known = '', installExit = 0, env = {}, bins = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hws-host-'));
  try {
    const log = path.join(dir, 'log');
    fs.copyFileSync(HOST, path.join(dir, 'native-host.sh'));
    // Was install.sh ausgibt, darf nicht in die Antwort an die Erweiterung geraten
    fs.writeFileSync(path.join(dir, 'install.sh'),
      `echo "install.sh $*" >> "${log}"\n[ -t 0 ] && echo "stdin ist ein Terminal" >> "${log}"\necho "Fertig, KWin-Skript installiert."\necho "Fehler" >&2\nexit ${installExit}\n`);
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'kreadconfig6'), `#!/bin/bash\n[ "$6" = token ] && echo "${known}"\n`, { mode: 0o755 });
    for (const [name, body] of Object.entries(bins)) fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    const child = spawn('bash', [path.join(dir, 'native-host.sh')], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        XDG_RUNTIME_DIR: dir,
        XDG_DATA_HOME: path.join(dir, 'empty-data'),
        XDG_SESSION_TYPE: '',
        XDG_CURRENT_DESKTOP: '',
        WAYLAND_DISPLAY: '',
        DBUS_SESSION_BUS_ADDRESS: '',
        ...env,
      },
    });
    const out = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stdin.write(message);
    // stdin bleibt offen: Der Host muss nach der Nachricht antworten, ohne auf ihr Ende zu warten
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => (child.kill(), reject(new Error('Host antwortet nicht'))), 10000);
      child.on('exit', (c) => (clearTimeout(timer), resolve(c)));
    });
    child.stdin.destroy();
    const reply = Buffer.concat(out);
    assert.equal(code, 0);
    assert.equal(reply.readUInt32LE(0), reply.length - 4, 'Länge der Antwort');
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    return { reply: JSON.parse(reply.subarray(4).toString()), calls };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Ein neuer Schlüssel geht an install.sh, die Antwort bleibt frei von dessen Ausgaben', async () => {
  for (const known of ['', OTHER, ` ${OTHER} `]) {
    const r = await host(frame(JSON.stringify({ key: KEY })), { known });
    assert.deepEqual(r.reply, { ok: true, added: true, loaded: null, version: null, session: null }, known);
    assert.deepEqual(r.calls, [`install.sh ${KEY}`], known);
  }
});

test('Ein schon eingetragener Schlüssel ändert nichts und meldet den KWin-Zustand', async (t) => {
  for (const known of [KEY, `${OTHER},${KEY}`, `${KEY}, ${OTHER}`]) {
    const r = await host(frame(JSON.stringify({ key: KEY })), { known });
    assert.deepEqual(r.reply, { ok: true, loaded: null, version: null, session: null }, known);
    assert.deepEqual(r.calls, [], known);
  }
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hws-data-'));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const pkg = path.join(data, 'kwin', 'scripts', 'helium-workspaces');
  fs.mkdirSync(pkg, { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'kwin', 'metadata.json'), path.join(pkg, 'metadata.json'));
  const { Version } = JSON.parse(fs.readFileSync(path.join(pkg, 'metadata.json'), 'utf8')).KPlugin;
  const r = await host(frame(JSON.stringify({ key: KEY })), {
    known: KEY,
    env: { XDG_DATA_HOME: data, XDG_SESSION_TYPE: 'wayland' },
    bins: { qdbus6: '[ "$4" = helium-workspaces ] || exit 1\necho true' },
  });
  assert.deepEqual(r.reply, { ok: true, loaded: true, version: Version, session: 'wayland' });
  assert.deepEqual(r.calls, []);
});

// Zustand für den Hinweis im Popup (#353). qdbus6 antwortet wie KWin auf isScriptLoaded, die
// Version steht im installierten Paket unter XDG_DATA_HOME
test('Zustand: ob das KWin-Skript läuft, den Schlüssel kennt und welche Version installiert ist, ohne etwas zu ändern', async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hws-data-'));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const pkg = path.join(data, 'kwin', 'scripts', 'helium-workspaces');
  fs.mkdirSync(pkg, { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'kwin', 'metadata.json'), path.join(pkg, 'metadata.json'));
  const { Version } = JSON.parse(fs.readFileSync(path.join(pkg, 'metadata.json'), 'utf8')).KPlugin;
  const kwin = (answer) => ({ qdbus6: `[ "$4" = helium-workspaces ] || exit 1\n${answer}` });
  const ask = (opts, msg = { status: true, profile: KEY }) =>
    host(frame(JSON.stringify(msg)), { ...opts, env: { XDG_DATA_HOME: data, ...(opts?.env || {}) } });

  let r = await ask({ known: `${OTHER},${KEY}`, bins: kwin('echo true'), env: { XDG_SESSION_TYPE: 'wayland' } });
  // dir: der Ordner mit native-host.sh und install.sh, für den Befehl im Popup
  const { dir } = r.reply;
  assert.match(dir, /^\/.*hws-host-/);
  assert.deepEqual(r.reply, { ok: true, loaded: true, keyKnown: true, version: Version, session: 'wayland', dir });
  assert.deepEqual(r.calls, [], 'install.sh nicht aufgerufen');
  // Ein unbekannter Schlüssel wird hier nicht eingetragen
  r = await ask({ known: OTHER, bins: kwin('echo false'), env: { XDG_SESSION_TYPE: 'x11' } });
  assert.deepEqual(r.reply, { ok: true, loaded: false, keyKnown: false, version: Version, session: 'x11', dir: r.reply.dir });
  assert.deepEqual(r.calls, []);
  // Scheitert kreadconfig6, ist der Schlüssel nicht bekannt, sondern ungeprüft
  r = await ask({ bins: { ...kwin('echo true'), kreadconfig6: 'exit 1' } });
  assert.deepEqual(r.reply, { ok: true, loaded: true, keyKnown: null, version: Version, session: null, dir: r.reply.dir });
  // KWin nicht erreichbar, kein Schlüssel in der Nachricht, Skript nicht installiert: null
  fs.rmSync(pkg, { recursive: true });
  r = await ask({ bins: kwin('echo "Service \'org.kde.KWin\' does not exist." >&2; exit 2') }, { status: true });
  assert.deepEqual(r.reply, { ok: true, loaded: null, keyKnown: null, version: null, session: null, dir: r.reply.dir });
  assert.deepEqual(r.calls, []);
});

test('Der Zustand nennt die Akzentfarbe von KDE: die gewählte, sonst die des Farbschemas, sonst Breeze', async () => {
  const ask = async (values, env = {}) => {
    const cases = Object.entries(values).map(([k, v]) => `"${k}") echo "${v}";;`).join('\n');
    const r = await host(frame(JSON.stringify({ status: true, profile: KEY })), { env: { XDG_CURRENT_DESKTOP: '', ...env }, bins: { kreadconfig6: `case "$4 $6" in\n${cases}\nesac` } });
    assert.equal(r.reply.ok, true);
    return r.reply.accent;
  };
  const scheme = { 'Colors:View DecorationFocus': '61,174,9' };
  assert.equal(await ask({ 'General AccentColor': '233,58,154', ...scheme }), '#e93a9a');
  assert.equal(await ask({ 'General AccentColor': '#12ab9f' }), '#12ab9f');
  assert.equal(await ask({ 'General AccentColor': '233,58,154,255' }), '#e93a9a');
  assert.equal(await ask(scheme), '#3dae09');
  assert.equal(await ask({}, { XDG_CURRENT_DESKTOP: 'KDE' }), '#3daee9');
  assert.equal(await ask({}), undefined);
  assert.equal(await ask({ 'General AccentColor': '999,1,1' }), undefined);
  assert.equal(await ask({ 'General AccentColor': 'a"b' }), undefined);
});

test('Scheitert install.sh, erfährt es die Erweiterung', async () => {
  const r = await host(frame(JSON.stringify({ key: KEY })), { installExit: 1 });
  assert.deepEqual(r.reply, { ok: false, error: 'install' });
  assert.deepEqual(r.calls, [`install.sh ${KEY}`]);
});

test('Eine Nachricht ohne gültigen Schlüssel ändert nichts', async () => {
  for (const msg of [{ key: KEY.toUpperCase() }, { key: KEY.slice(1) }, { key: `${KEY}0` }, { other: KEY }, { key: `${KEY}" ; rm -rf x` }]) {
    const r = await host(frame(JSON.stringify(msg)));
    assert.deepEqual(r.reply, { ok: false, error: 'key' }, JSON.stringify(msg));
    assert.deepEqual(r.calls, [], JSON.stringify(msg));
  }
});

// ---------------------------------------------------------------- Automatische Sicherung

const OTHER_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
// Wie die Erweiterung: gzip-komprimiert in Base64 (#245)
const b64 = (text) => zlib.gzipSync(text).toString('base64');

// Ein Datenordner wie ~/.local/share, nach dem Test wieder weg
function dataDir(t, name = 'data') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hws-data-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, name));
  return path.join(dir, name);
}
const autoFile = (data, profile, n) => path.join(data, 'helium-workspaces', 'backups', profile, `helium-workspaces-auto-${n}.json`);
// Wie Chromium die Nachricht schreibt, auch in anderer Reihenfolge der Felder
const backupMsg = (slot, profile, text, order = ['backup', 'profile', 'gzip']) => {
  const m = { backup: slot, profile, gzip: b64(text) };
  return frame(JSON.stringify(Object.fromEntries(order.map((k) => [k, m[k]]))));
};

test('Sicherung: landet im Ordner des Profils unter XDG_DATA_HOME, nur für den Benutzer lesbar', async (t) => {
  const data = dataDir(t);
  const text = '{\n  "workspaces": [{ "name": "Ä \\"x\\"" }]\n}\n';
  for (const order of [['backup', 'profile', 'gzip'], ['backup', 'gzip', 'profile'], ['gzip', 'profile', 'backup']]) {
    const r = await host(backupMsg(3, KEY, text, order), { env: { XDG_DATA_HOME: data } });
    const file = autoFile(data, KEY, 3);
    assert.deepEqual(r.reply, { ok: true, file }, order.join());
    assert.deepEqual(r.calls, [], 'install.sh läuft nicht');
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    // Keine Reste vom Schreiben über eine neue Datei
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['helium-workspaces-auto-3.json']);
  }
});

test('Ohne XDG_DATA_HOME unter ~/.local/share', async (t) => {
  const home = dataDir(t, 'home');
  const r = await host(backupMsg(1, KEY, '{}\n'), { env: { HOME: home, XDG_DATA_HOME: '' } });
  assert.deepEqual(r.reply, { ok: true, file: autoFile(path.join(home, '.local', 'share'), KEY, 1) });
});

test('Zwei Profile, derselbe Platz: zwei Dateien, keines überschreibt das andere (#215)', async (t) => {
  const data = dataDir(t);
  const env = { XDG_DATA_HOME: data };
  await host(backupMsg(4, KEY, 'A1 A2 A3'), { env });
  await host(backupMsg(4, OTHER_KEY, 'B1'), { env });
  assert.equal(fs.readFileSync(autoFile(data, KEY, 4), 'utf8'), 'A1 A2 A3');
  assert.equal(fs.readFileSync(autoFile(data, OTHER_KEY, 4), 'utf8'), 'B1');
});

test('Eine große Sicherung kommt vollständig an', async (t) => {
  const data = dataDir(t);
  const text = JSON.stringify({ tabs: Array.from({ length: 40000 }, (_, i) => ({ url: `https://example.com/${i}?q=${'x'.repeat(80)}`, title: `Tab ${i} äöü` })) });
  assert.ok(text.length > 5e6);
  const r = await host(backupMsg(10, KEY, text), { env: { XDG_DATA_HOME: data } });
  assert.equal(r.reply.ok, true);
  assert.equal(fs.readFileSync(autoFile(data, KEY, 10), 'utf8'), text);
});

// Eine Erweiterung, die nach dem Update noch nicht neu geladen ist, schickt unkomprimiert
test('Unkomprimierte Sicherung älterer Fassungen kommt unverändert an', async (t) => {
  const data = dataDir(t);
  const text = '{\n  "workspaces": [{ "name": "Ä" }]\n}\n';
  const r = await host(frame(JSON.stringify({ backup: 5, profile: KEY, data: Buffer.from(text).toString('base64') })), { env: { XDG_DATA_HOME: data } });
  assert.deepEqual(r.reply, { ok: true, file: autoFile(data, KEY, 5) });
  assert.equal(fs.readFileSync(autoFile(data, KEY, 5), 'utf8'), text);
});

test('Umlaute und Anführungszeichen im Pfad: Die Antwort bleibt gültig, die Länge zählt Bytes', async (t) => {
  const data = dataDir(t, 'Datén "ä" \\ x');
  const r = await host(backupMsg(2, KEY, '{}\n'), { env: { XDG_DATA_HOME: data } });
  assert.deepEqual(r.reply, { ok: true, file: autoFile(data, KEY, 2) });
});

test('Ungültige Sicherung: nichts wird geschrieben, eine alte Datei bleibt', async (t) => {
  const data = dataDir(t);
  const env = { XDG_DATA_HOME: data };
  for (const msg of [
    backupMsg(0, KEY, 'x'), backupMsg(11, KEY, 'x'), backupMsg(1, KEY.slice(1), 'x'), backupMsg(1, '../../../etc', 'x'),
    frame(JSON.stringify({ backup: 1, gzip: b64('x') })), frame(JSON.stringify({ backup: '1', profile: KEY, gzip: b64('x') })),
  ]) {
    const r = await host(msg, { env });
    assert.deepEqual(r.reply, { ok: false, error: 'message' });
  }
  assert.deepEqual(fs.readdirSync(data), []);

  // Daten, die kein Base64 oder kein gzip sind, oder keine Daten: Die bisherige Datei bleibt unverändert
  await host(backupMsg(1, KEY, 'alt'), { env });
  const file = autoFile(data, KEY, 1);
  for (const msg of [frame(JSON.stringify({ backup: 1, profile: KEY, data: '' })), frame(`{"backup":1,"profile":"${KEY}","data":"%%%"}`),
    frame(JSON.stringify({ backup: 1, profile: KEY, gzip: '' })), frame(`{"backup":1,"profile":"${KEY}","gzip":"%%%"}`),
    // Abgeschnittenes gzip und unkomprimierte Daten im Feld gzip
    frame(JSON.stringify({ backup: 1, profile: KEY, gzip: b64('neu'.repeat(1000)).slice(0, 28) })),
    frame(JSON.stringify({ backup: 1, profile: KEY, gzip: Buffer.from('neu').toString('base64') })), frame(`{"backup":1,"profile":"${KEY}"}`)]) {
    const r = await host(msg, { env });
    assert.deepEqual(r.reply, { ok: false, error: 'write', file });
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'alt');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['helium-workspaces-auto-1.json']);
});

test('Kann der Host nicht schreiben, nennt er die Datei', async (t) => {
  const data = dataDir(t);
  // Wo der Ordner hin soll, liegt eine Datei
  fs.writeFileSync(path.join(data, 'helium-workspaces'), '');
  const r = await host(backupMsg(1, KEY, '{}'), { env: { XDG_DATA_HOME: data } });
  assert.deepEqual(r.reply, { ok: false, error: 'write', file: autoFile(data, KEY, 1) });
});

// Reparatur ohne Terminal: Ist das KWin-Skript älter als die Erweiterung, holt install.sh
// --update <Version> das passende Release, danach trägt install.sh den Schlüssel ein und lädt es
test('Reparatur: veraltetes KWin-Skript wird auf die Version der Erweiterung gebracht, die Antwort nennt den neuen Zustand', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hws-data-'));
  try {
    const meta = path.join(data, 'kwin/scripts/helium-workspaces/metadata.json');
    fs.mkdirSync(path.dirname(meta), { recursive: true });
    const metadata = (v) => fs.writeFileSync(meta, `{\n  "KPlugin": {\n    "Version": "${v}"\n  }\n}\n`);
    metadata('0.3.60');
    const bins = { qdbus6: 'echo true' };
    const env = { XDG_DATA_HOME: data };
    const r = await host(frame(JSON.stringify({ repair: true, profile: KEY, version: '0.3.69' })), { known: KEY, env, bins });
    assert.deepEqual(r.calls, ['install.sh --update 0.3.69', `install.sh ${KEY}`]);
    assert.equal(r.reply.ok, true);
    assert.equal(r.reply.keyKnown, true);
    assert.equal(r.reply.loaded, true);

    // Aktuell: nur neu einrichten und laden, kein Download
    metadata('0.3.69');
    const same = await host(frame(JSON.stringify({ repair: true, profile: KEY, version: '0.3.69' })), { known: KEY, env, bins });
    assert.deepEqual(same.calls, [`install.sh ${KEY}`]);
    // Neuer als die Erweiterung, etwa nach einem Update des Hosts vor dem der Erweiterung
    const newer = await host(frame(JSON.stringify({ repair: true, profile: KEY, version: '0.3.10' })), { known: KEY, env, bins });
    assert.deepEqual(newer.calls, [`install.sh ${KEY}`]);
    // Ohne gültige Version und ohne Schlüssel nur neu einrichten
    const bare = await host(frame(JSON.stringify({ repair: true, version: '$(rm -rf /)' })), { env, bins });
    assert.deepEqual(bare.calls, ['install.sh']);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('Wartet die Starteinstellung noch, startet der Host beim Schlüssel den Helfer neu', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hws-data-'));
  try {
    fs.mkdirSync(path.join(data, 'helium-workspaces'));
    const log = path.join(data, 'setsid.log');
    const bins = { setsid: `echo "setsid $*" >> "${log}"` };
    const env = { XDG_DATA_HOME: data };
    await host(frame(JSON.stringify({ key: KEY })), { known: KEY, env, bins });
    assert.equal(fs.existsSync(log), false, 'Helfer ohne wartendes Profil gestartet');
    fs.writeFileSync(path.join(data, 'helium-workspaces', 'prefs-pending'), '');
    const r = await host(frame(JSON.stringify({ key: KEY })), { known: KEY, env, bins });
    assert.equal(r.reply.ok, true);
    assert.match(fs.readFileSync(log, 'utf8'), /^setsid -f bash \/.*\/install\.sh --watch-prefs\n$/);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('Ohne XDG_SESSION_TYPE erkennt der Host Wayland über WAYLAND_DISPLAY (#306)', async (t) => {
  const data = dataDir(t);
  const metaDir = path.join(data, 'kwin', 'scripts', 'helium-workspaces');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'metadata.json'), JSON.stringify({ KPlugin: { Version: '0.3.83' } }, null, 2) + '\n');
  const r = await host(frame(JSON.stringify({ status: true, profile: KEY })), {
    known: KEY,
    env: { XDG_DATA_HOME: data, XDG_SESSION_TYPE: '', WAYLAND_DISPLAY: 'wayland-0' },
  });
  assert.equal(r.reply.ok, true);
  assert.equal(r.reply.keyKnown, true);
  assert.equal(r.reply.session, 'wayland');
  assert.equal(r.reply.version, '0.3.83');
});
