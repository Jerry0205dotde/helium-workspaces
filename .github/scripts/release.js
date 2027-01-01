'use strict';
// Erhöht die Version für ein neues Release, aufgerufen von release.yml: node .github/scripts/release.js
// Hat sich seit dem Tag der aktuellen Version nichts an dem geändert, was ausgeliefert wird, passiert
// nichts. Sonst bestimmt das höchste Label der PRs seitdem, welche Stelle steigt.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Was ein Release ausliefert (tag.yml). Doku, Tests und Workflows lösen kein Release aus
const SHIPPED = ['extension', 'kwin', 'install.sh', 'native-host.sh'];

// Nächste Version nach den Labels aller PRs: breaking → 2.0.0, enhancement → 1.1.0, sonst → 1.0.1.
// Das erste Release nach 0.x ist immer 1.0.0
function next(version, labels) {
  const [major, minor, patch] = version.split('.').map(Number);
  if (major === 0) return '1.0.0';
  if (labels.includes('breaking')) return `${major + 1}.0.0`;
  if (labels.includes('enhancement')) return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

// Trägt die Version in beide Dateien ein. Ersetzt wird im Text, damit die Formatierung bleibt
function setVersion(root, from, to) {
  for (const [file, ...places] of [
    ['extension/manifest.json', (v) => `"version": "${v}"`, (v) => `background.js?v=${v}"`],
    ['kwin/metadata.json', (v) => `"Version": "${v}"`],
  ]) {
    const f = path.join(root, file);
    let text = fs.readFileSync(f, 'utf8');
    for (const place of places) {
      if (!text.includes(place(from))) throw new Error(`${file}: ${place(from)} nicht gefunden`);
      text = text.replace(place(from), place(to));
    }
    fs.writeFileSync(f, text);
  }
}

// Gibt die neue Version zurück, oder null, wenn es nichts zu veröffentlichen gibt.
// labelsOf liefert die Labels der PRs, aus denen ein Commit stammt
function release(root, labelsOf) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json'), 'utf8'));
  const tag = `v${version}`;
  if (!git('tag', '--list', tag)) throw new Error(`Das Tag ${tag} fehlt. Ist der Workflow Tag dafür fehlgeschlagen? Dann dort neu starten`);
  if (!git('diff', '--name-only', tag, 'HEAD', '--', ...SHIPPED)) return null;
  // Nur Commits, die Ausgeliefertes ändern: Ein Doku-PR mit enhancement ist keine neue Funktion
  const commits = git('log', '--format=%H', `${tag}..HEAD`, '--', ...SHIPPED).split('\n');
  const to = next(version, commits.flatMap(labelsOf));
  setVersion(root, version, to);
  return to;
}

module.exports = { next, release };

if (require.main === module) {
  const labelsOf = (sha) =>
    execFileSync('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/commits/${sha}/pulls`, '--jq', '.[].labels[].name'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  try {
    const version = release(path.join(__dirname, '../..'), labelsOf);
    console.log(`::notice::${version ? `Neue Version ${version}` : 'Nichts Neues seit dem letzten Release'}`);
    if (version) fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
  } catch (e) {
    console.error(`::error::${e.message}`);
    process.exitCode = 1;
  }
}
