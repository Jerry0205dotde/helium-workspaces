'use strict';
// install.sh gegen nachgebildete KDE-Befehle: Jeder Aufruf landet mit seinen Argumenten in
// einer Logdatei, so lassen sich Reihenfolge und Abbruch prüfen. --update holt dabei mit
// echtem git aus einem Upstream-Repo im Temp-Ordner.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const INSTALL = path.join(ROOT, 'install.sh');
const TOKEN = '0123456789abcdef01234567';
// Ein zweiter Browser bzw. ein zweites Profil mit eigenem Schlüssel (#155)
const OTHER = 'fedcba9876543210fedcba98';
// Die letzte Zeile einer Installation nennt die Version des KWin-Skripts (#117)
const KWIN_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'kwin', 'metadata.json'), 'utf8')).KPlugin.Version;
const DONE_DE = `Fertig, KWin-Skript ${KWIN_VERSION} installiert.\n`;
const DONE_EN = `Done, KWin script ${KWIN_VERSION} installed.\n`;
// Ohne Einstellungen des Nutzers, damit Signieren o. Ä. die Commits im Test nicht stört
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

// Echte Programme, die install.sh außer den KDE-Befehlen aufruft
const SYSTEM_TOOLS = ['dirname', 'sed', 'tr', 'rm', 'git'];
function which(name) {
  for (const dir of process.env.PATH.split(path.delimiter)) {
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {}
  }
  throw new Error(`${name} nicht gefunden`);
}

// installed: ob kpackagetool6 -s das Paket findet, updateError/removeError: Fehlermeldung, mit der
// -u bzw. -r scheitert, dbus: ob qdbus6 KWin erreicht, loaded: ob isScriptLoaded true liefert,
// failDbus: D-Bus-Methode (z. B. 'start' oder 'unloadScript'), die scheitert,
// token/enabled: was kreadconfig6 für token bzw. helium-workspacesEnabled liefert, setup(dir):
// vorbereiten, gibt den Pfad des auszuführenden install.sh zurück, profiles: Pfad unter ~/.config →
// Inhalt der Preferences-Datei dort, input: was auf die Frage nach dem Schlüssel eingetippt wird,
// env: Sprachvariablen (ohne Angabe Deutsch), check(dir): nach dem Lauf, vor dem Aufräumen,
// das Ergebnis steht in checked, qdbus: unter welchem Namen es qdbus gibt (null: gar nicht),
// missing: Programme, die fehlen. Mit einem der beiden sieht install.sh nur die nachgebildeten
// Befehle und die echten aus SYSTEM_TOOLS, damit echte KDE-Programme den Test nicht stören.
function run(args, { installed = true, updateError = '', removeError = '', dbus = true, loaded = true, failDbus = '', token = '', tokenLater, enabled = '', setup, check, profiles = {}, input = '', env: lang = { LANG: 'de_DE.UTF-8' }, qdbus = 'qdbus6', missing = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hws-install-'));
  const home = path.join(dir, 'home');
  for (const [p, content] of Object.entries(profiles)) {
    const file = path.join(home, '.config', p, 'Preferences');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(dir, 'log');
  const fake = (name, body) =>
    missing.includes(name) ||
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >> "${log}"\n${body}\n`, { mode: 0o755 });
  if (qdbus) {
    const qdbusFail = failDbus ? `case "$3" in *.${failDbus}) echo "D-Bus call failed" >&2; exit 1 ;; esac\n` : '';
    const qdbusOk = `${qdbusFail}case "$3" in *.isScriptLoaded) echo ${loaded ? 'true' : 'false'} ;; *) echo true ;; esac`;
    fake(qdbus, dbus ? qdbusOk : 'echo "Could not connect to D-Bus server" >&2; exit 1');
  }
  // Wie das echte kpackagetool6: -u scheitert, solange das Paket nicht installiert ist,
  // mit updateError/removeError auch bei installiertem Paket, etwa wegen fehlender Rechte
  const update = updateError ? `echo "${updateError}" >&2; exit 4` : `exit ${installed ? 0 : 1}`;
  const remove = removeError ? `echo "${removeError}" >&2; exit 4` : 'exit 0';
  fake('kpackagetool6', `case "$2" in -s) exit ${installed ? 0 : 3} ;; -u) ${update} ;; -r) ${remove} ;; esac; exit 0`);
  fake('kwriteconfig6', 'exit 0');
  // tokenLater: was kreadconfig6 ab dem zweiten Lesen liefert, wie nach einem Eintrag von native-host.sh
  const reads = path.join(dir, 'reads');
  const later = tokenLater === undefined ? '' : `[ -f "${reads}" ] && { echo "${tokenLater}"; exit 0; }; touch "${reads}"; `;
  fake('kreadconfig6', `case "$6" in token) ${later}echo "${token}" ;; helium-workspacesEnabled) ${enabled ? `echo "${enabled}"` : ':'} ;; esac; exit 0`);
  // install.sh --uninstall wartet, bis KWin das neu geladene Skript ausgeführt hat
  fake('sleep', 'exit 0');
  try {
    const script = setup ? setup(dir) : INSTALL;
    const isolated = qdbus !== 'qdbus6' || missing.length > 0;
    if (isolated) {
      for (const tool of SYSTEM_TOOLS) if (!missing.includes(tool)) fs.symlinkSync(which(tool), path.join(bin, tool));
    }
    const env = { ...process.env, ...GIT_ENV, PATH: isolated ? bin : `${bin}:${process.env.PATH}`, HOME: home };
    for (const k of ['XDG_CONFIG_HOME', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_MESSAGES']) delete env[k];
    Object.assign(env, lang);
    const r = spawnSync(which('bash'), [script, ...args], { encoding: 'utf8', input, env });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
    const after = Object.fromEntries(
      Object.keys(profiles).map((p) => [p, fs.readFileSync(path.join(home, '.config', p, 'Preferences'), 'utf8')]),
    );
    const checked = check?.(dir);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls, dir, profiles: after, checked };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const uninstall = (opts) => run(['--uninstall'], opts);

// Native-Messaging-Host: install.sh meldet native-host.sh bei jedem vorhandenen Browser an
const HOSTS = ['net.imput.helium', 'google-chrome', 'chromium'].map((b) => `${b}/NativeMessagingHosts/helium_workspaces.json`);
const hostsIn = (dir) => Object.fromEntries(HOSTS.map((h) => [h, path.join(dir, 'home', '.config', h)]).filter(([, f]) => fs.existsSync(f)).map(([h, f]) => [h, fs.readFileSync(f, 'utf8')]));

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// Upstream-Repo mit install.sh, kwin/ und dem Manifest, davon ein Klon als Installation.
// Danach bekommt upstream einen neuen Stand: höhere Version in Manifest und KWin-Metadaten
// und ein install.sh, das sich am Ende zu erkennen gibt. Liefert das install.sh des Klons.
function repos(dir, { diverge = false } = {}) {
  const up = path.join(dir, 'up');
  fs.mkdirSync(path.join(up, 'extension'), { recursive: true });
  fs.copyFileSync(INSTALL, path.join(up, 'install.sh'));
  fs.cpSync(path.join(ROOT, 'kwin'), path.join(up, 'kwin'), { recursive: true });
  const manifest = path.join(up, 'extension', 'manifest.json');
  const metadata = path.join(up, 'kwin', 'metadata.json');
  const setVersion = (v) => {
    fs.writeFileSync(manifest, `{\n  "manifest_version": 3,\n  "version": "${v}"\n}\n`);
    fs.writeFileSync(metadata, fs.readFileSync(metadata, 'utf8').replace(/"Version": "[^"]*"/, `"Version": "${v}"`));
  };
  setVersion('1.0.0');
  git(up, 'init', '-q', '-b', 'main');
  git(up, 'add', '-A');
  git(up, 'commit', '-q', '-m', 'alt');
  const local = path.join(dir, 'local');
  git(dir, 'clone', '-q', up, local);
  setVersion('1.1.0');
  fs.appendFileSync(path.join(up, 'install.sh'), 'echo "Neue Fassung von install.sh"\n');
  git(up, 'commit', '-q', '-am', 'neu');
  if (diverge) {
    fs.writeFileSync(path.join(local, 'eigenes'), 'x\n');
    git(local, 'add', '-A');
    git(local, 'commit', '-q', '-m', 'eigener Commit');
  }
  return path.join(local, 'install.sh');
}

test('--uninstall lädt das Skript ohne Schlüssel neu, damit es die Ablagen zurückholt, und entfernt es dann (#122)', () => {
  const r = uninstall();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, [
    'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces',
    'kpackagetool6 --type=KWin/Script -s helium-workspaces',
    // Die Fassung aus dem Repo, ältere holen ohne Schlüssel nichts zurück — vor Änderungen an kwinrc (#239)
    `kpackagetool6 --type=KWin/Script -u ${ROOT}/kwin`,
    'kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token',
    'kreadconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled',
    'kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token --delete',
    // Auch wenn es in den Systemeinstellungen deaktiviert war
    'kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled true',
    'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces',
    'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.start',
    'sleep 1',
    'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces',
    'kpackagetool6 --type=KWin/Script -r helium-workspaces',
    'kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled --delete',
    'kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key browsers --delete',
  ]);
  assert.match(r.stdout, /KWin-Skript entfernt\./);
});

test('--uninstall meldet native-host.sh bei allen Browsern ab', () => {
  const r = uninstall({
    setup: (dir) => {
      for (const h of HOSTS) {
        fs.mkdirSync(path.dirname(path.join(dir, 'home', '.config', h)), { recursive: true });
        fs.writeFileSync(path.join(dir, 'home', '.config', h), '{}');
      }
      fs.writeFileSync(path.join(dir, 'home', '.config', 'chromium', 'NativeMessagingHosts', 'fremd.json'), '{}');
      return INSTALL;
    },
    check: (dir) => [hostsIn(dir), fs.readdirSync(path.join(dir, 'home', '.config', 'chromium', 'NativeMessagingHosts'))],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.checked, [{}, ['fremd.json']]);
});

test('--uninstall läuft auch, wenn das Paket schon fehlt', () => {
  const r = uninstall({ installed: false });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.calls.some((c) => / -[ru] /.test(c)), 'fasst ein fehlendes Paket an');
  assert.ok(!r.calls.some((c) => c.endsWith('Scripting.start')), 'lädt ein fehlendes Skript');
  assert.ok(r.calls.some((c) => c.includes('--key token --delete')));
  assert.ok(r.calls.includes('qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces'));
});

test('--uninstall entfernt nichts, wenn KWin nicht erreichbar ist', () => {
  const r = uninstall({ dbus: false });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.calls, ['qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces']);
});

test('--uninstall weist zusätzliche Schlüssel und --browsers ab, ohne etwas zu ändern (#236)', () => {
  const twoKeys = `${TOKEN},fedcba9876543210fedcba98`;
  for (const args of [
    ['--uninstall', TOKEN],
    [TOKEN, '--uninstall'],
    ['--uninstall', ''],
    ['--uninstall', '--browsers', 'bad;list'],
    ['--uninstall', '--browsers=helium'],
    ['--uninstall', '--browsers', ''],
  ]) {
    const r = run(args, {
      token: twoKeys,
      setup: (dir) => {
        for (const h of HOSTS) {
          fs.mkdirSync(path.dirname(path.join(dir, 'home', '.config', h)), { recursive: true });
          fs.writeFileSync(path.join(dir, 'home', '.config', h), '{}');
        }
        return INSTALL;
      },
      check: hostsIn,
    });
    assert.notEqual(r.status, 0, JSON.stringify(args));
    assert.match(r.stderr, /--uninstall nimmt keine weiteren Angaben.*--remove <Schlüssel>/, JSON.stringify(args));
    assert.deepEqual(r.calls, [], JSON.stringify(args));
    assert.deepEqual(Object.keys(r.checked), HOSTS, JSON.stringify(args));
  }
});

test('--uninstall lässt Schlüssel und Einrichtung unberührt, wenn das Paketupdate scheitert (#239)', () => {
  const r = uninstall({
    token: `${TOKEN},${OTHER}`,
    enabled: 'true',
    updateError: 'Error: Permission denied',
    setup: (dir) => {
      fs.mkdirSync(path.dirname(path.join(dir, 'home', '.config', HOSTS[0])), { recursive: true });
      fs.writeFileSync(path.join(dir, 'home', '.config', HOSTS[0]), '{}');
      return INSTALL;
    },
    check: hostsIn,
  });
  assert.equal(r.status, 4);
  assert.match(r.stderr, /Error: Permission denied/);
  assert.deepEqual(r.calls, [
    'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces',
    'kpackagetool6 --type=KWin/Script -s helium-workspaces',
    `kpackagetool6 --type=KWin/Script -u ${ROOT}/kwin`,
  ]);
  assert.deepEqual(Object.keys(r.checked), [HOSTS[0]]);
});

test('--uninstall stellt Schlüssel, Aktivierung und Skript wieder her, wenn das Entfernen scheitert (#239)', () => {
  const both = `${TOKEN},${OTHER}`;
  for (const { enabled, loaded, restoredEnabled, reload } of [
    { enabled: 'true', loaded: true, restoredEnabled: 'true', reload: true },
    { enabled: 'false', loaded: false, restoredEnabled: 'false', reload: false },
    { enabled: '', loaded: false, restoredEnabled: '--delete', reload: false },
  ]) {
    const r = uninstall({
      token: both,
      enabled,
      loaded,
      removeError: 'Error: Permission denied',
      setup: (dir) => {
        fs.mkdirSync(path.dirname(path.join(dir, 'home', '.config', HOSTS[0])), { recursive: true });
        fs.writeFileSync(path.join(dir, 'home', '.config', HOSTS[0]), '{}');
        return INSTALL;
      },
      check: hostsIn,
    });
    assert.equal(r.status, 4);
    assert.match(r.stderr, /Error: Permission denied/);
    const afterRemove = r.calls.slice(r.calls.indexOf('kpackagetool6 --type=KWin/Script -r helium-workspaces') + 1);
    assert.deepEqual(afterRemove, [
      `kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token ${both}`,
      `kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled ${restoredEnabled}`,
      'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces',
      ...(reload ? ['qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.start'] : []),
    ]);
    assert.ok(!r.calls.some((c) => c.includes('--key browsers')), 'fasst die Browserliste an');
    assert.deepEqual(Object.keys(r.checked), [HOSTS[0]]);
  }
});

test('--uninstall stellt Schlüssel und Aktivierung wieder her, wenn D-Bus nach dem Löschen scheitert (#239)', () => {
  const both = `${TOKEN},${OTHER}`;
  for (const [failDbus, failedCall] of [
    ['unloadScript', 'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces'],
    ['start', 'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.start'],
  ]) {
    const r = uninstall({ token: both, enabled: 'true', failDbus });
    assert.notEqual(r.status, 0, failDbus);
    const idx = r.calls.indexOf(failedCall);
    assert.ok(idx >= 0, failDbus);
    assert.deepEqual(r.calls.slice(idx + 1), [
      `kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token ${both}`,
      'kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled true',
      'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces',
      'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.start',
    ], failDbus);
    assert.ok(!r.calls.some((c) => c.includes('--key browsers')), failDbus);
  }
});

test('--uninstall löscht keinen Schlüssel, wenn das Paket fehlt und Entladen scheitert (#239)', () => {
  const r = uninstall({ installed: false, token: `${TOKEN},${OTHER}`, failDbus: 'unloadScript' });
  assert.notEqual(r.status, 0);
  assert.ok(!r.calls.some((c) => c.startsWith('kwriteconfig6')), r.calls.join('\n'));
});
test('--update holt den neuen Stand und richtet ihn mit dem eingetragenen Schlüssel ein', () => {
  let local;
  const r = run(['--update'], {
    token: TOKEN,
    setup: (dir) => {
      const script = repos(dir);
      local = path.dirname(script);
      return script;
    },
  });
  assert.equal(r.status, 0, r.stderr);
  // Die geholte Fassung von install.sh lief, nicht die alte
  // Sie nennt die Version des geholten KWin-Skripts
  assert.match(r.stdout, /Fertig, KWin-Skript 1\.1\.0 installiert\.\nNeue Fassung von install\.sh\n/);
  assert.match(r.stdout, /chrome:\/\/extensions.*Neu laden.*Version 1\.1\.0\./);
  assert.ok(r.calls.includes(`kpackagetool6 --type=KWin/Script -u ${local}/kwin`), r.calls.join('\n'));
  assert.ok(r.calls.includes(`kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token ${TOKEN}`));
  assert.ok(!r.calls.some((c) => c.includes('--key browsers')), 'fasst die Browserliste an');
  assert.equal(r.calls.at(-1), 'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces');
});

test('--update ändert nichts, wenn git pull nicht vorspulen kann', () => {
  const r = run(['--update'], { token: TOKEN, setup: (dir) => repos(dir, { diverge: true }) });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.calls, [PROBE, READ_TOKEN]);
  assert.doesNotMatch(r.stdout, /Neu laden/);
});

test('--update bricht ohne eingetragenen Schlüssel vor git pull ab', () => {
  const r = run(['--update'], { setup: (dir) => repos(dir) });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Noch kein Schlüssel eingetragen/);
  assert.deepEqual(r.calls, [PROBE, READ_TOKEN]);
});

test('--update gibt die Schlüssel bereinigt weiter, wenn kwinrc Leerzeichen oder leere Einträge hat (#294)', () => {
  const r = run(['--update'], { token: `${TOKEN}, ,${OTHER} ,`, setup: (dir) => repos(dir) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Neue Fassung von install\.sh\n/);
  assert.ok(r.calls.includes(writeToken(`${TOKEN},${OTHER}`)), r.calls.join('\n'));
});

test('--update bricht vor git pull ab, wenn kwinrc nur Leerzeichen und Kommas enthält (#294)', () => {
  let local;
  let headBefore;
  const r = run(['--update'], {
    token: ' , ,',
    setup: (dir) => {
      const script = repos(dir);
      local = path.dirname(script);
      headBefore = git(local, 'rev-parse', 'HEAD');
      return script;
    },
    check: () => git(local, 'rev-parse', 'HEAD'),
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Noch kein Schlüssel eingetragen/);
  assert.deepEqual(r.calls, [PROBE, READ_TOKEN]);
  assert.equal(r.checked, headBefore, 'git pull lief trotz fehlendem Schlüssel');
});

test('--update zieht keinen neuen Stand und ändert nichts, wenn KWin nicht erreichbar ist (#235)', () => {
  let local;
  let headBefore;
  const r = run(['--update'], {
    token: TOKEN,
    dbus: false,
    setup: (dir) => {
      const script = repos(dir);
      local = path.dirname(script);
      headBefore = git(local, 'rev-parse', 'HEAD');
      return script;
    },
    check: () => git(local, 'rev-parse', 'HEAD'),
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /D-Bus/);
  assert.deepEqual(r.calls, [PROBE]);
  assert.equal(r.checked, headBefore, 'git pull lief trotz unerreichbarem KWin');
  assert.doesNotMatch(r.stdout, /Neu laden/);
});

test('--update nimmt keinen Schlüssel und keine Browserliste dazu', () => {
  for (const args of [['--update', TOKEN], ['--update', TOKEN, OTHER], ['--update', ''], ['--update', '--browsers', 'helium'], ['--update', '--uninstall']]) {
    const r = run(args, { token: TOKEN });
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, /--update nimmt keine weiteren Angaben/);
    assert.deepEqual(r.calls, []);
  }
});

test('Fehlt ein Programm, bricht install.sh ab, bevor etwas geändert ist (#123)', () => {
  for (const [args, opts, listed] of [
    [[TOKEN], { qdbus: null }, ['qdbus6 (qdbus-qt6, qdbus)']],
    [[TOKEN], { missing: ['kwriteconfig6', 'kpackagetool6'] }, ['kpackagetool6', 'kwriteconfig6']],
    [['--uninstall'], { qdbus: null, missing: ['kreadconfig6'] }, ['qdbus6 (qdbus-qt6, qdbus)', 'kreadconfig6']],
    [['--update'], { token: TOKEN, missing: ['git'] }, ['git']],
  ]) {
    const r = run(args, opts);
    assert.equal(r.status, 1, args.join(' '));
    assert.equal(
      r.stderr,
      `Es fehlen Programme, die install.sh braucht:\n${listed.map((p) => `  ${p}\n`).join('')}Siehe Voraussetzungen in der README.\n`,
    );
    assert.deepEqual(r.calls, [], args.join(' '));
  }
});

test('Ohne git läuft install.sh, solange es nicht mit --update aufgerufen wird', () => {
  const r = run([TOKEN], { missing: ['git'] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, DONE_DE);
});

test('Ohne qdbus6 nimmt install.sh qdbus-qt6 bzw. qdbus (#123)', () => {
  for (const qdbus of ['qdbus-qt6', 'qdbus']) {
    const r = run([TOKEN], { qdbus });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.calls.filter((c) => c.startsWith('qdbus')), [PROBE, ...ENABLE_AND_RELOAD.slice(1)].map((c) => c.replace('qdbus6', qdbus)));
    assert.equal(r.stdout, DONE_DE);

    const removed = uninstall({ qdbus });
    assert.equal(removed.status, 0, removed.stderr);
    assert.ok(removed.calls.length > 0 && !removed.calls.some((c) => c.startsWith('qdbus6')), removed.calls.join('\n'));
  }
});

test('--help zeigt den Kopfkommentar und ändert nichts, auch ohne KDE-Programme (#123)', () => {
  for (const flag of ['--help', '-h']) {
    const r = run([TOKEN, flag], { qdbus: null, missing: ['kpackagetool6', 'kreadconfig6', 'kwriteconfig6', 'git'] });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Installiert bzw\. aktualisiert das KWin-Skript/);
    assert.match(r.stdout, /^Aufruf: \.\/install\.sh \[--browsers Liste\] \[Schlüssel\]\./m);
    assert.match(r.stdout, /\.\/install\.sh --help zeigt diesen Text\.\n$/);
    assert.doesNotMatch(r.stdout, /^#|set -euo/m);
    assert.deepEqual(r.calls, []);
  }
});

// So schreiben Helium und Chrome die Einstellung: der Wert unter session, die gleichnamige
// Prüfsumme unter protection.macs. Ohne Wert gilt „Neuer Tab“. Mit extension steht die
// Erweiterung unter extensions.settings, ohne kommt ihre ID nur als Wert vor, wie in
// extensions.commands nach dem Entfernen.
const EXT_ID = 'jchklfejnmfphkbcpnhdejmeoncejjbe';
// ID der Erweiterung aus dem Chrome Web Store (#51)
const STORE_ID = 'lgbjnmadobikjaclledhpooneefdojao';
const prefs = (restore, { extension = true, id = EXT_ID } = {}) =>
  JSON.stringify({
    extensions: extension
      ? { settings: { [id]: { location: id === EXT_ID ? 4 : 1 } } }
      : { commands: { 'linux:Alt+W': { command_name: '_execute_action', extension: EXT_ID } } },
    protection: { macs: { session: { restore_on_startup: '81940185F7F78D0317AB3741FA4A2839' } } },
    session: restore === undefined ? {} : { restore_on_startup: restore },
  });

test('Installation weist auf Profile hin, die nicht dort weitermachen, wo man aufgehört hat', () => {
  const profiles = {
    'net.imput.helium/Default': prefs(1),
    'net.imput.helium/Profile 1': prefs(5),
    'net.imput.helium/System Profile': prefs(5),
    'net.imput.helium/Guest Profile': prefs(5),
    'google-chrome/Default': prefs(),
    'chromium/Profile 2': prefs(4),
    'BraveSoftware/Brave-Browser/Default': prefs(5),
  };
  const r = run([TOKEN], { profiles });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\nAchtung: In diesen Profilen ist die Erweiterung installiert, sie starten aber nicht mit\n„Dort weitermachen, wo ich aufgehört habe“:\n/);
  const listed = r.stdout.split('\n').filter((l) => l.startsWith('  '));
  assert.deepEqual(listed, [
    '  Helium: ~/.config/net.imput.helium/Profile 1',
    '  Google Chrome: ~/.config/google-chrome/Default',
    '  Chromium: ~/.config/chromium/Profile 2',
  ]);
  assert.ok(r.stdout.endsWith(`Option wählen.\n\n${DONE_DE}`), r.stdout);
  // Nur ein Hinweis, die Einstellungen bleiben unverändert
  assert.deepEqual(r.profiles, profiles);
});

test('Installation weist auch auf Profile mit der Erweiterung aus dem Chrome Web Store hin', () => {
  const r = run([TOKEN], { profiles: { 'net.imput.helium/Default': prefs(5, { id: STORE_ID }) } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    r.stdout.split('\n').filter((l) => l.startsWith('  ')),
    ['  Helium: ~/.config/net.imput.helium/Default'],
  );
});

test('Installation gibt keinen Hinweis, wenn alle Profile dort weitermachen', () => {
  const r = run([TOKEN], { profiles: { 'net.imput.helium/Default': prefs(1), 'chromium/Profile 3': prefs(1) } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, DONE_DE);
});

test('Installation gibt keinen Hinweis für Profile ohne die Erweiterung', () => {
  const r = run([TOKEN], {
    profiles: { 'google-chrome/Default': prefs(5, { extension: false }), 'chromium/Default': prefs(undefined, { extension: false }) },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, DONE_DE);
});

test('Installation findet die Erweiterung auch in Secure Preferences', () => {
  const r = run([TOKEN], {
    profiles: { 'google-chrome/Default': prefs(5, { extension: false }) },
    setup: (dir) => {
      fs.writeFileSync(
        path.join(dir, 'home/.config/google-chrome/Default/Secure Preferences'),
        JSON.stringify({ extensions: { settings: { [EXT_ID]: { location: 4 } } } }),
      );
      return INSTALL;
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split('\n').filter((l) => l.startsWith('  ')), ['  Google Chrome: ~/.config/google-chrome/Default']);
});

// Wie nach dem Umstieg auf die feste ID (vor 0.3.0 per „Entpackte Erweiterung laden“
// installiert): neben der Erweiterung ein Eintrag mit der alten ID und demselben Ordner, mit
// Prüfsummen, angeheftetem Symbol und Tastenkürzel. Alt+W hat der alte Eintrag, die feste ID
// ging beim Umstieg leer aus. Dazu eine fremde entpackte Erweiterung.
const OLD_ID = 'jeldohdpfhofdjhhbcagheekejmgllgi';
const OTHER_ID = 'abcdefghijklmnopabcdefghijklmnop';
const stalePrefs = (extDir) =>
  JSON.stringify({
    extensions: {
      settings: {
        [EXT_ID]: { location: 4, path: extDir },
        [OLD_ID]: { location: 4, path: extDir, creation_flags: 38 },
        [OTHER_ID]: { location: 4, path: '/anderswo/extension' },
      },
      pinned_extensions: [OLD_ID, OTHER_ID, EXT_ID],
      commands: {
        'linux:Alt+W': { command_name: '_execute_action', extension: OLD_ID },
        'linux:Alt+Shift+Up': { command_name: 'prev-workspace', extension: EXT_ID },
      },
    },
    protection: {
      macs: {
        extensions: {
          settings: { [EXT_ID]: 'A', [OLD_ID]: 'B', [OTHER_ID]: 'C' },
          settings_encrypted_hash: { [EXT_ID]: 'a', [OLD_ID]: 'b', [OTHER_ID]: 'c' },
        },
        session: { restore_on_startup: '81940185F7F78D0317AB3741FA4A2839' },
      },
    },
    session: { restore_on_startup: 1 },
  });
const hasPython = spawnSync('python3', ['--version']).status === 0;

test('Installation entfernt den alten Eintrag der Erweiterung mit demselben Ordner', { skip: !hasPython && 'python3 fehlt' }, () => {
  const r = run([TOKEN], { profiles: { 'net.imput.helium/Default': stalePrefs(path.join(ROOT, 'extension')) } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    '\nAlte Einträge der Erweiterung entfernt, sie hätten verhindert, dass der Browser sie beim Start lädt:\n' +
      `  Helium: ~/.config/net.imput.helium/Default (${OLD_ID})\n\n${DONE_DE}`,
  );
  const p = JSON.parse(r.profiles['net.imput.helium/Default']);
  assert.deepEqual(Object.keys(p.extensions.settings), [EXT_ID, OTHER_ID]);
  assert.deepEqual(p.extensions.pinned_extensions, [OTHER_ID, EXT_ID]);
  // Alt+W hatte beim Umstieg noch der alte Eintrag, die feste ID übernimmt es
  assert.deepEqual(p.extensions.commands, {
    'linux:Alt+W': { command_name: '_execute_action', extension: EXT_ID },
    'linux:Alt+Shift+Up': { command_name: 'prev-workspace', extension: EXT_ID },
  });
  assert.deepEqual(p.protection.macs.extensions, { settings: { [EXT_ID]: 'A', [OTHER_ID]: 'C' }, settings_encrypted_hash: { [EXT_ID]: 'a', [OTHER_ID]: 'c' } });
  assert.deepEqual(p.session, { restore_on_startup: 1 });
});

test('Ein Kürzel des alten Eintrags geht nicht an die feste ID, wenn sie für den Befehl schon eins hat', { skip: !hasPython && 'python3 fehlt' }, () => {
  const p = JSON.parse(stalePrefs(path.join(ROOT, 'extension')));
  Object.assign(p.extensions.commands, {
    'linux:Alt+Shift+K': { command_name: 'prev-workspace', extension: OLD_ID, global: false },
    // Medientasten tragen die ID der Erweiterung im Schlüssel
    [`linux:MediaNextTrack:${OLD_ID}`]: { command_name: 'next-workspace', extension: OLD_ID, global: false },
    'linux:Alt+Shift+D': { command_name: 'addSite', extension: OTHER_ID, global: false },
  });
  const r = run([TOKEN], { profiles: { 'net.imput.helium/Default': JSON.stringify(p) } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.profiles['net.imput.helium/Default']).extensions.commands, {
    'linux:Alt+W': { command_name: '_execute_action', extension: EXT_ID },
    'linux:Alt+Shift+Up': { command_name: 'prev-workspace', extension: EXT_ID },
    [`linux:MediaNextTrack:${EXT_ID}`]: { command_name: 'next-workspace', extension: EXT_ID, global: false },
    'linux:Alt+Shift+D': { command_name: 'addSite', extension: OTHER_ID, global: false },
  });
});

test('Läuft der Browser, bleibt der alte Eintrag und install.sh weist darauf hin', { skip: !hasPython && 'python3 fehlt' }, () => {
  const before = stalePrefs(path.join(ROOT, 'extension'));
  const r = run([TOKEN], {
    profiles: { 'net.imput.helium/Default': before },
    // Wie Chromium: SingletonLock zeigt auf <Rechner>-<PID> eines laufenden Prozesses
    setup: (dir) => {
      fs.symlinkSync(`${os.hostname()}-${process.pid}`, path.join(dir, 'home/.config/net.imput.helium/SingletonLock'));
      return INSTALL;
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\nAchtung: In diesen Profilen steht noch ein alter Eintrag der Erweiterung \(alte ID, derselbe Ordner\):\n {2}Helium: ~\/\.config\/net\.imput\.helium\/Default\n/);
  assert.match(r.stdout, /Abhilfe: den Browser beenden und \.\/install\.sh erneut ausführen \(Enter behält den Schlüssel\)\.\n\n/);
  assert.ok(r.stdout.endsWith(DONE_DE), r.stdout);
  assert.deepEqual(r.profiles['net.imput.helium/Default'], before);
});

test('Liegt das Repository hinter einem Symlink, findet install.sh den alten Eintrag trotzdem', { skip: !hasPython && 'python3 fehlt' }, () => {
  // Chromium speichert den Ordner mit aufgelösten Symlinks, etwa /var/home statt /home
  const r = run([TOKEN], {
    profiles: { 'net.imput.helium/Default': stalePrefs(path.join(fs.realpathSync(ROOT), 'extension')) },
    setup: (dir) => {
      fs.symlinkSync(ROOT, path.join(dir, 'link'));
      return path.join(dir, 'link', 'install.sh');
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\nAlte Einträge der Erweiterung entfernt/);
  assert.deepEqual(Object.keys(JSON.parse(r.profiles['net.imput.helium/Default']).extensions.settings), [EXT_ID, OTHER_ID]);
});

test('Ohne die feste ID bleibt der Eintrag mit der alten ID, das Profil ist noch nicht umgestiegen', { skip: !hasPython && 'python3 fehlt' }, () => {
  const p = JSON.parse(stalePrefs(path.join(ROOT, 'extension')));
  delete p.extensions.settings[EXT_ID];
  const before = JSON.stringify(p);
  const r = run([TOKEN], {
    profiles: { 'net.imput.helium/Default': before },
    // Derselbe Eintrag auch in Secure Preferences, so steht der Ordner zweimal in den Dateien
    setup: (dir) => {
      fs.writeFileSync(path.join(dir, 'home/.config/net.imput.helium/Default/Secure Preferences'), JSON.stringify({ extensions: { settings: { [OLD_ID]: p.extensions.settings[OLD_ID] } } }));
      return INSTALL;
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, DONE_DE);
  assert.deepEqual(r.profiles['net.imput.helium/Default'], before);
});

test('Ohne alten Eintrag bleiben die Einstellungen unverändert', () => {
  const ext = path.join(ROOT, 'extension');
  const p = JSON.parse(stalePrefs(ext));
  delete p.extensions.settings[OLD_ID];
  const profiles = { 'net.imput.helium/Default': JSON.stringify(p) };
  const r = run([TOKEN], { profiles });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, DONE_DE);
  assert.deepEqual(r.profiles, profiles);
});

test('Installation gibt keinen Hinweis ohne Browserprofile', () => {
  const r = run([TOKEN]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, DONE_DE);
});

// Was install.sh als Schlüssel in kwinrc schreibt
const written = (r) => r.calls.find((c) => c.includes('--key token '))?.split(' ').pop();

test('Der kopierte Befehl aus dem Popup trägt den Schlüssel ein (#111)', () => {
  const r = run([TOKEN]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(written(r), TOKEN);
  assert.equal(r.stdout, DONE_DE);
});

test('Der Befehl aus dem Popup an der Frage eingefügt ergibt nur den Schlüssel (#111)', () => {
  const r = run([], { input: `./install.sh ${TOKEN}\n` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(written(r), TOKEN);
});

test('Ein ungültiger Schlüssel bricht ab, bevor etwas eingetragen ist', () => {
  const r = run([], { input: './install.sh 0123\n' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Ungültiger Schlüssel/);
  assert.equal(written(r), undefined);
});

const PROBE = 'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces';
const READ_TOKEN = 'kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token';
// Ob das Paket schon installiert ist, entscheidet zwischen -u und -i (#163)
const SHOW = 'kpackagetool6 --type=KWin/Script -s helium-workspaces';
// Nach dem Eintragen: einschalten und das Skript neu laden
const ENABLE_AND_RELOAD = [
  'kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled true',
  'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces',
  'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.start',
  PROBE,
];
const writeToken = (token) => `kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token ${token}`;
const writeBrowsers = (list) => `kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key browsers ${list}`;

// install.sh samt kwin/ und extension/token.js einer älteren Version in einem eigenen Ordner,
// damit sich prüfen lässt, ob token.js verschwindet
function copy(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'extension'), { recursive: true });
  fs.copyFileSync(INSTALL, path.join(repo, 'install.sh'));
  fs.cpSync(path.join(ROOT, 'kwin'), path.join(repo, 'kwin'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'extension', 'token.js'), `const TOKEN = '${TOKEN}';\n`);
  return path.join(repo, 'install.sh');
}
const tokenFile = (dir) => fs.existsSync(path.join(dir, 'repo', 'extension', 'token.js'));

test('Erstinstallation: installiert das Paket, trägt den Schlüssel ein und lädt das Skript', () => {
  const r = run([TOKEN], { installed: false, setup: copy, check: tokenFile });
  assert.equal(r.status, 0, r.stderr);
  const kwin = path.join(r.dir, 'repo', 'kwin');
  assert.deepEqual(r.calls, [
    PROBE,
    READ_TOKEN,
    SHOW,
    `kpackagetool6 --type=KWin/Script -i ${kwin}`,
    writeToken(TOKEN),
    ...ENABLE_AND_RELOAD,
  ]);
  assert.equal(r.checked, false, 'extension/token.js liegt noch da');
  assert.equal(r.stdout, DONE_DE);
});

test('Erneute Installation: Enter an der Frage behält den eingetragenen Schlüssel', () => {
  const r = run([], { token: TOKEN, input: '\n' });
  assert.equal(r.status, 0, r.stderr);
  // Nach der Frage noch einmal gelesen, falls native-host.sh inzwischen einen Schlüssel eingetragen hat
  assert.deepEqual(r.calls, [
    PROBE,
    READ_TOKEN,
    READ_TOKEN,
    SHOW,
    `kpackagetool6 --type=KWin/Script -u ${ROOT}/kwin`,
    writeToken(TOKEN),
    ...ENABLE_AND_RELOAD,
  ]);
});

test('Scheitert das Aktualisieren, bricht install.sh mit der Meldung von kpackagetool6 ab, ohne zu installieren (#163)', () => {
  const r = run([TOKEN], { updateError: 'Error: Permission denied', setup: copy, check: tokenFile });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Error: Permission denied/);
  assert.deepEqual(r.calls, [PROBE, READ_TOKEN, SHOW, `kpackagetool6 --type=KWin/Script -u ${path.join(r.dir, 'repo', 'kwin')}`]);
  assert.equal(r.checked, true, 'extension/token.js schon entfernt');
});

test('Installation ändert nichts, wenn KWin nicht erreichbar ist (#235)', () => {
  for (const [args, input] of [
    [[OTHER], ''],
    [['--browsers', 'helium', OTHER], ''],
    [[], `${OTHER}\n`],
  ]) {
    const r = run(args, {
      token: TOKEN,
      dbus: false,
      input,
      profiles: { 'net.imput.helium/Default': prefs(1) },
      setup: copy,
      check: (dir) => ({ tokenJs: tokenFile(dir), hosts: hostsIn(dir) }),
    });
    assert.notEqual(r.status, 0, JSON.stringify(args));
    assert.match(r.stderr, /D-Bus/, JSON.stringify(args));
    assert.equal(r.stdout, '', JSON.stringify(args));
    assert.deepEqual(r.calls, [PROBE], JSON.stringify(args));
    assert.deepEqual(r.checked, { tokenJs: true, hosts: {} }, JSON.stringify(args));
  }
});

test('Bleibt isScriptLoaded nach dem Start false, nennt der Fehler die schon geschriebenen Teiländerungen (#235)', () => {
  for (const [env, expected] of [
    [{ LANG: 'de_DE.UTF-8' }, /KWin-Skript wurde nicht geladen \(Paket und kwinrc wurden bereits aktualisiert\)\./],
    [{ LANG: 'en_US.UTF-8' }, /KWin script was not loaded \(package and kwinrc were already updated\)\./],
  ]) {
    const r = run([TOKEN], { installed: false, loaded: false, env, setup: copy, check: tokenFile });
    assert.equal(r.status, 1);
    assert.match(r.stderr, expected);
    // Vorprüfung lief durch (exit 0 trotz false), erst die abschließende Prüfung scheiterte
    assert.deepEqual(r.calls, [
      PROBE,
      READ_TOKEN,
      SHOW,
      `kpackagetool6 --type=KWin/Script -i ${path.join(r.dir, 'repo', 'kwin')}`,
      writeToken(TOKEN),
      ...ENABLE_AND_RELOAD,
    ]);
    assert.equal(r.checked, true, 'extension/token.js vor dem Laden entfernt');
  }
});

test('Ein neuer Schlüssel kommt zu den eingetragenen dazu, statt sie zu ersetzen (#155)', () => {
  for (const [args, input] of [[[OTHER], ''], [[], `${OTHER}\n`], [[`./install.sh ${OTHER}`], '']]) {
    const r = run(args, { token: TOKEN, input });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(written(r), `${TOKEN},${OTHER}`, JSON.stringify(args));
    assert.equal(r.stdout, `Eingetragene Schlüssel: ${TOKEN},${OTHER}\n${DONE_DE}`);
  }
});

test('Ein schon eingetragener Schlüssel steht danach nicht doppelt in kwinrc (#155)', () => {
  for (const token of [`${TOKEN},${OTHER}`, ` ${TOKEN}, ,${OTHER},${TOKEN} `]) {
    const r = run([OTHER], { token });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(written(r), `${TOKEN},${OTHER}`, token);
  }
});

test('Enter an der Frage behält einen Schlüssel, den native-host.sh währenddessen einträgt', () => {
  const r = run([], { token: TOKEN, tokenLater: `${TOKEN},${OTHER}`, input: '\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(written(r), `${TOKEN},${OTHER}`);
});

test('Enter an der Frage und --update behalten alle eingetragenen Schlüssel (#155)', () => {
  const r = run([], { token: `${TOKEN},${OTHER}`, input: '\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(written(r), `${TOKEN},${OTHER}`);
  const u = run(['--update'], { token: `${TOKEN},${OTHER}`, setup: (dir) => repos(dir) });
  assert.equal(u.status, 0, u.stderr);
  assert.ok(u.calls.includes(writeToken(`${TOKEN},${OTHER}`)), u.calls.join('\n'));
});

// Auch ein in den Systemeinstellungen deaktiviertes Skript, sonst lädt KWin es nicht neu
const RELOAD = [
  'kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled true',
  'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces',
  'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.start',
];

test('--remove trägt einen Schlüssel aus und lädt das Skript neu, die übrigen bleiben (#155)', () => {
  for (const args of [['--remove', TOKEN], [TOKEN, '--remove'], ['--remove', `./install.sh ${TOKEN}`]]) {
    const r = run(args, { token: `${TOKEN},${OTHER}` });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.calls, [
      'qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces',
      READ_TOKEN,
      writeToken(OTHER),
      ...RELOAD,
    ], args.join(' '));
    assert.equal(r.stdout, `Schlüssel ausgetragen. Noch eingetragen: ${OTHER}\n`);
  }
});

test('--remove mit dem letzten Schlüssel löscht den Eintrag, das Skript holt dann alle Ablagen zurück (#155)', () => {
  const r = run(['--remove', TOKEN], { token: TOKEN });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls.slice(2), [
    'kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token --delete',
    ...RELOAD,
  ]);
  assert.match(r.stdout, /keiner mehr eingetragen/);
});

test('--remove ändert nichts bei einem fremden oder ungültigen Schlüssel, ohne KWin oder mit weiteren Angaben (#155)', () => {
  for (const [args, opts, message] of [
    [['--remove', OTHER], { token: TOKEN }, /Der Schlüssel fedcba9876543210fedcba98 ist nicht eingetragen\./],
    [['--remove', '0123'], { token: TOKEN }, /Ungültiger Schlüssel/],
    [['--remove'], { token: TOKEN }, /Ungültiger Schlüssel/],
    [['--remove', TOKEN], { token: TOKEN, dbus: false }, /D-Bus/],
    [['--remove', TOKEN, '--browsers', 'helium'], { token: TOKEN }, /--remove nimmt nur den Schlüssel/],
    [['--remove', TOKEN, '--uninstall'], { token: TOKEN }, /--remove nimmt nur den Schlüssel/],
    [['--remove', TOKEN, OTHER], { token: `${TOKEN},${OTHER}` }, /--remove nimmt nur den Schlüssel/],
    [['--remove', 'nonsense', TOKEN], { token: TOKEN }, /--remove nimmt nur den Schlüssel/],
    [['--remove', '', TOKEN], { token: TOKEN }, /--remove nimmt nur den Schlüssel/],
    [['--remove', '--update'], { token: TOKEN }, /--update nimmt keine weiteren Angaben/],
  ]) {
    const r = run(args, opts);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, message, args.join(' '));
    assert.ok(!r.calls.some((c) => c.startsWith('kwriteconfig6') || c.endsWith('Scripting.start')), r.calls.join('\n'));
  }
});

test('Enter ohne eingetragenen Schlüssel installiert ohne Schlüssel, die Erweiterung trägt ihn dann ein', () => {
  const r = run([], { input: '\n', installed: false });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, [PROBE, READ_TOKEN, READ_TOKEN, SHOW, `kpackagetool6 --type=KWin/Script -i ${ROOT}/kwin`, ...ENABLE_AND_RELOAD]);
  assert.equal(r.stdout, `Noch kein Schlüssel eingetragen. Die Erweiterung trägt ihn selbst ein, sobald du ihr Popup öffnest.\n` +
    `Sonst unter Exportieren / Importieren → "Schlüssel für install.sh" auf Kopieren klicken und den Befehl hier ausführen.\n${DONE_DE}`);
});

test('install.sh meldet native-host.sh bei den Browsern an, die es auf dem Gerät gibt', () => {
  const r = run([TOKEN], {
    profiles: { 'net.imput.helium/Default': prefs(1), 'chromium/Profile 1': prefs(1) },
    check: hostsIn,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, DONE_DE);
  assert.deepEqual(Object.keys(r.checked), [HOSTS[0], HOSTS[2]]);
  for (const text of Object.values(r.checked)) {
    assert.deepEqual(JSON.parse(text), {
      name: 'helium_workspaces',
      description: 'Workspaces: key for the KWin script and automatic backups',
      path: path.join(ROOT, 'native-host.sh'),
      type: 'stdio',
      allowed_origins: [`chrome-extension://${EXT_ID}/`, `chrome-extension://${STORE_ID}/`],
    });
  }
  // Die Erweiterung ruft den Host unter diesem Namen, er liegt ausführbar daneben
  assert.match(fs.readFileSync(path.join(ROOT, 'extension', 'core.js'), 'utf8'), /NATIVE_HOST = 'helium_workspaces'/);
  fs.accessSync(path.join(ROOT, 'native-host.sh'), fs.constants.X_OK);
});

test('Anführungszeichen und Backslash im Pfad des Repositorys bleiben gültiges JSON', () => {
  const r = run([TOKEN], {
    profiles: { 'net.imput.helium/Default': prefs(1) },
    setup: (dir) => {
      const repo = path.join(dir, 'mein "repo" \\ x');
      fs.mkdirSync(repo);
      fs.copyFileSync(INSTALL, path.join(repo, 'install.sh'));
      fs.cpSync(path.join(ROOT, 'kwin'), path.join(repo, 'kwin'), { recursive: true });
      return path.join(repo, 'install.sh');
    },
    check: (dir) => [JSON.parse(hostsIn(dir)[HOSTS[0]]).path, path.join(dir, 'mein "repo" \\ x', 'native-host.sh')],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.checked[0], r.checked[1]);
});

test('Ein ungültiger Schlüssel als Argument ändert nichts, auch nicht token.js', () => {
  const r = run(['0123456789ABCDEF01234567'], { token: TOKEN, setup: copy, check: tokenFile });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Ungültiger Schlüssel/);
  assert.deepEqual(r.calls, []);
  assert.equal(r.checked, true, 'extension/token.js schon entfernt');
});

test('Mehrere Schlüssel als einzelne Argumente werden vor Änderungen mit Hinweis auf Kommas abgelehnt (#237)', () => {
  for (const args of [[TOKEN, OTHER], ['nonsense', TOKEN], [TOKEN, 'nonsense'], ['', TOKEN], ['--browsers', 'helium', TOKEN, OTHER]]) {
    const r = run(args, { setup: copy, check: tokenFile });
    assert.notEqual(r.status, 0, JSON.stringify(args));
    assert.match(r.stderr, /Zu viele Angaben\..*Komma/, JSON.stringify(args));
    assert.deepEqual(r.calls, [], JSON.stringify(args));
    assert.equal(r.checked, true, 'extension/token.js schon entfernt');
  }
});

test('Mehrere Schlüssel kommagetrennt in einem Argument werden alle eingetragen (#237)', () => {
  const r = run([`${TOKEN},${OTHER}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(written(r), `${TOKEN},${OTHER}`);
  assert.equal(r.stdout, `Eingetragene Schlüssel: ${TOKEN},${OTHER}\n${DONE_DE}`);
});

test('--browsers trägt die Liste nach dem Schlüssel ein, ohne Leerzeichen und kleingeschrieben', () => {
  for (const args of [['--browsers', 'Helium, Brave-Browser', TOKEN], [TOKEN, '--browsers=Helium, Brave-Browser']]) {
    const r = run(args);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.calls, [
      PROBE,
      READ_TOKEN,
      SHOW,
      `kpackagetool6 --type=KWin/Script -u ${ROOT}/kwin`,
      writeToken(TOKEN),
      writeBrowsers('helium,brave-browser'),
      ...ENABLE_AND_RELOAD,
    ], args.join(' '));
  }
});

test('Ohne --browsers bleibt die eingetragene Browserliste unberührt', () => {
  const r = run([TOKEN], { token: TOKEN });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.calls.some((c) => c.includes('--key browsers')), r.calls.join('\n'));
});

test("--browsers '' stellt die Standardliste wieder her", () => {
  for (const args of [['--browsers', '', TOKEN], ['--browsers=', TOKEN], ['--browsers', ' ', TOKEN]]) {
    const r = run(args);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.calls, [
      PROBE,
      READ_TOKEN,
      SHOW,
      `kpackagetool6 --type=KWin/Script -u ${ROOT}/kwin`,
      writeToken(TOKEN),
      writeBrowsers('--delete'),
      ...ENABLE_AND_RELOAD,
    ], JSON.stringify(args));
  }
});

test('Eine ungültige Browserliste bricht ab, bevor etwas gelesen oder eingetragen ist', () => {
  for (const args of [
    ['--browsers', 'helium;rm', TOKEN],
    ['--browsers', 'helium,,brave', TOKEN],
    ['--browsers'],
    ['--browsers=--uninstall', TOKEN],
    ['--browsers', ' --uninstall', TOKEN],
    ['--browsers', 'helium,-brave', TOKEN],
  ]) {
    const r = run(args);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, /Browserliste|--browsers braucht eine Liste/);
    assert.deepEqual(r.calls, [], args.join(' '));
  }
});

test('--browsers vor einer weiteren Option bricht ohne Änderungen ab (#238)', () => {
  for (const args of [
    ['--browsers', '--uninstall', TOKEN],
    ['--browsers', '--update'],
    ['--browsers', '--remove', TOKEN],
    ['--browsers', '-h'],
  ]) {
    const r = run(args);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, /--browsers braucht eine Liste/);
    assert.deepEqual(r.calls, [], args.join(' '));
  }
});

// Meldungen je nach Sprache der Sitzung, im Zweifel Englisch
for (const [env, lang] of [
  [{ LANG: 'de_DE.UTF-8' }, 'de'],
  [{ LANG: 'en_US.UTF-8' }, 'en'],
  [{}, 'en'],
  [{ LANG: 'C.UTF-8' }, 'en'],
  [{ LANG: 'fr_FR.UTF-8' }, 'en'],
  [{ LANG: 'en_US.UTF-8', LC_MESSAGES: 'de_AT.UTF-8' }, 'de'],
  [{ LANG: 'de_DE.UTF-8', LC_ALL: 'C' }, 'en'],
  [{ LANG: 'en_US.UTF-8', LANGUAGE: 'de:en' }, 'de'],
  [{ LANG: 'de_DE.UTF-8', LANGUAGE: 'en_GB' }, 'en'],
  [{ LC_ALL: 'C', LANGUAGE: 'de' }, 'en'],
  [{ LANG: 'de_DE.UTF-8', LANGUAGE: 'fr:de:en' }, 'de'],
  [{ LANG: 'de_DE.UTF-8', LANGUAGE: 'fr:en:de' }, 'en'],
  [{ LANG: 'de_DE.UTF-8', LANGUAGE: 'fr' }, 'de'],
  [{ LANG: 'de_DE.UTF-8', LANGUAGE: 'C:de' }, 'en'],
  [{ LANG: 'de_DE.UTF-8', LANGUAGE: 'POSIX' }, 'en'],
]) {
  const de = lang === 'de';
  test(`Meldungen auf ${de ? 'Deutsch' : 'Englisch'} bei ${JSON.stringify(env)}`, () => {
    const removed = run(['--uninstall'], { env });
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(removed.stdout, de ? 'KWin-Skript entfernt.\n' : 'KWin script removed.\n');

    const installed = run([TOKEN], { env });
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(installed.stdout, de ? DONE_DE : DONE_EN);

    const badKey = run(['abc'], { env });
    assert.notEqual(badKey.status, 0);
    assert.match(badKey.stderr, de ? /^Ungültiger Schlüssel\./ : /^Invalid key\./);

    const option = run(['--foo'], { env });
    assert.match(option.stderr, de ? /^Unbekannte Option: --foo$/m : /^Unknown option: --foo$/m);

    const noKey = run(['--update'], { env });
    assert.match(noKey.stderr, de ? /^Noch kein Schlüssel eingetragen\./ : /^No key set up yet\./);

    const second = run([OTHER], { env, token: TOKEN });
    assert.equal(second.stdout, `${de ? 'Eingetragene Schlüssel' : 'Keys set up'}: ${TOKEN},${OTHER}\n${de ? DONE_DE : DONE_EN}`);

    const kept = run(['--remove', TOKEN], { env, token: `${TOKEN},${OTHER}` });
    assert.equal(kept.stdout, de ? `Schlüssel ausgetragen. Noch eingetragen: ${OTHER}\n` : `Key removed. Still set up: ${OTHER}\n`);
    const last = run(['--remove', TOKEN], { env, token: TOKEN });
    assert.match(last.stdout, de ? /^Schlüssel ausgetragen\. Es ist keiner mehr eingetragen/ : /^Key removed\. No key is set up anymore/);
    const unknown = run(['--remove', OTHER], { env, token: TOKEN });
    assert.match(unknown.stderr, de ? /^Der Schlüssel \w+ ist nicht eingetragen\./ : /^The key \w+ is not set up\./);
    const combined = run(['--remove', TOKEN, '--uninstall'], { env });
    assert.match(combined.stderr, de ? /^--remove nimmt nur den Schlüssel/ : /^--remove only takes the key/);
    const uninstallExtra = run(['--uninstall', TOKEN], { env });
    assert.notEqual(uninstallExtra.status, 0);
    assert.match(
      uninstallExtra.stderr,
      de ? /^--uninstall nimmt keine weiteren Angaben.*--remove <Schlüssel>/ : /^--uninstall takes no further arguments.*--remove <key>/,
    );
    const tooMany = run([TOKEN, OTHER], { env });
    assert.notEqual(tooMany.status, 0);
    assert.match(tooMany.stderr, de ? /^Zu viele Angaben\..*Komma/ : /^Too many arguments\..*commas/);
  });
}

test('--update meldet sich auf Englisch, auch in der geholten Fassung von install.sh', () => {
  const r = run(['--update'], { token: TOKEN, env: { LANG: 'en_US.UTF-8' }, setup: (dir) => repos(dir) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Done, KWin script 1\.1\.0 installed\.\n/);
  assert.match(r.stdout, /For the unpacked extension, now click Reload on "Workspaces for KDE Plasma" in chrome:\/\/extensions\. The popup then shows version 1\.1\.0 in the bottom right\./);
});

test('Hinweis auf Profile auf Englisch', () => {
  const r = run([TOKEN], { env: { LANG: 'en_US.UTF-8' }, profiles: { 'chromium/Default': prefs(5) } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    '\nWarning: these profiles have the extension installed but do not start with\n' +
      '"Continue where you left off":\n' +
      '  Chromium: ~/.config/chromium/Default\n' +
      'After a browser restart, the tabs of the stashes reload there and lose their history.\n' +
      'Fix: choose that option in the browser under Settings → On startup.\n\n' +
      DONE_EN,
  );
});
