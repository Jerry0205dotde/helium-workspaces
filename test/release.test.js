'use strict';
// Neue Version für ein Release (.github/scripts/release.js) in einem echten Git-Repository

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { next, release } = require('../.github/scripts/release.js');

const ROOT = path.join(__dirname, '..');
const FILES = ['extension/manifest.json', 'kwin/metadata.json'];

// Repository mit den echten Dateien in Version 1.2.3 samt Tag
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hws-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  };
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  const labels = {};
  const commit = (f, text, ...names) => {
    write(f, text);
    git('add', '-A');
    git('commit', '-qm', f);
    labels[git('rev-parse', 'HEAD')] = names;
  };
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, FILES[0]), 'utf8'));
  git('init', '-q');
  for (const f of FILES) commit(f, fs.readFileSync(path.join(ROOT, f), 'utf8').replaceAll(version, '1.2.3'));
  git('tag', 'v1.2.3');
  return { dir, git, read, commit, run: () => release(dir, (sha) => labels[sha]) };
}

test('Das höchste Label bestimmt die Stelle, die steigt', () => {
  assert.equal(next('1.2.3', []), '1.2.4');
  assert.equal(next('1.2.3', ['bug']), '1.2.4');
  assert.equal(next('1.2.9', ['bug']), '1.2.10');
  assert.equal(next('1.2.3', ['bug', 'enhancement', 'bug']), '1.3.0');
  assert.equal(next('1.2.3', ['enhancement', 'breaking']), '2.0.0');
  assert.equal(next('0.3.93', ['bug']), '1.0.0');
});

test('Ohne Änderung an Ausgeliefertem gibt es keine neue Version', (t) => {
  const r = repo(t);
  assert.equal(r.run(), null);
  r.commit('README.md', 'neu', 'enhancement');
  r.commit('test/a.test.js', 'neu');
  assert.equal(r.run(), null);
  // Geändert und wieder zurückgenommen ist auch nichts Neues
  r.commit('extension/a.js', 'neu');
  r.git('rm', '-q', 'extension/a.js');
  r.git('commit', '-qm', 'zurück');
  assert.equal(r.run(), null);
  assert.equal(r.git('status', '--porcelain'), '');
});

test('Mehrere Änderungen ergeben eine Version, eingetragen in beide Dateien', (t) => {
  const r = repo(t);
  const before = FILES.map(r.read);
  r.commit('extension/a.js', 'Fix', 'bug');
  r.commit('install.sh', 'Funktion', 'enhancement');
  r.commit('README.md', 'Doku', 'breaking'); // zählt nicht, nur Doku
  assert.equal(r.run(), '1.3.0');
  assert.deepEqual(FILES.map(r.read), before.map((s) => s.replaceAll('1.2.3', '1.3.0')));
});

test('Fehlt das Tag der aktuellen Version, bricht es ab', (t) => {
  const r = repo(t);
  r.git('tag', '-d', 'v1.2.3');
  assert.throws(r.run, /Tag v1\.2\.3 fehlt/);
});
