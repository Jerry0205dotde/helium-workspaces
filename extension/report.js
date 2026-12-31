// „Problem melden“: öffnet auf GitHub ein vorausgefülltes Issue, abgeschickt wird es erst dort von
// Hand. Issues sind öffentlich, deshalb stehen darin nie Adressen, Namen von Workspaces und Tabs,
// Pfade oder der Schlüssel. Gehört zu Popup und Exportseite, braucht i18n.js und ui.js.
const ISSUE_URL = 'https://github.com/Jerry0205dotde/helium-workspaces/issues/new';
// GitHub lehnt zu lange Adressen ab
const DETAIL_MAX = 1000;

// Erwartete Meldungen, die kein Fehler der Erweiterung sind: Grenzen, Bedienung, fehlende Einrichtung
const EXPECTED = ['limitWorkspaces', 'limitTabs', 'limitSize', 'fileTooLarge', 'exportCanceled', 'earlierGone', 'autoBackupNoHost', 'autoBackupIncognito'];
// Was an einer gewählten Importdatei nicht stimmt (parseExchange in exchange.js)
const EXPECTED_FILE = ['exNotJson', 'exNotText', 'exTooLong', 'exNotList', 'exBadUrl', 'exJavascript', 'exOwnPage', 'exNotExport', 'exBadVersion',
  'exNewerVersion', 'exNotObject', 'exNoWorkspaces', 'exTooManyWorkspaces', 'exTooManyTabs', 'exBadColor', 'exBadId', 'exDupId', 'exEmptyId',
  'exDupGroupId', 'exBadGroupColor', 'exBadCollapsed', 'exUnknownGroup'];

// Fehler kommen nur als Text aus der Hintergrundlogik, deshalb am Text erkannt. Vor einer Meldung zur
// Datei kann die Stelle darin stehen („Workspace 1: …“). Einen früheren Stand hat die Erweiterung
// selbst geschrieben: Ist er ungültig, ist das ein Fehler.
function isExpected(title, err) {
  const text = errorText(err);
  const matches = (key) => {
    const parts = tr(key, '\u0001', '\u0001').split('\u0001').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(`^(?:.*: )?${parts.join('.*')}$`, 's').test(text);
  };
  return EXPECTED.some(matches) || (title !== tr('earlierRejected') && EXPECTED_FILE.some(matches));
}

// Punkte im Wort, die bleiben dürfen, weil sie keine Adresse und kein Dateiname von jemandem sind:
// unsere Skripte, Versionen und die Aufrufe der Erweiterungs-API in Meldungen von Chromium
const HARMLESS = /^\p{P}*(?:(?:native-host|install)\.sh|\d+(?:\.\d+){1,2}|(?:chrome\.)?(?:action|alarms|contextMenus|downloads|runtime|scripting|sessions|storage|tabGroups|tabs|windows)(?:\.[a-z]+)+\([\w|]*)\p{P}*$/iu;
const CODE = /^ is not (?:a function|a constructor|iterable)\b/;

// Nimmt aus einer Fehlermeldung, was privat sein kann, im Zweifel lieber zu viel. Namen stehen in
// den Meldungen in Anführungszeichen; bis zum letzten schließenden, denn ein Name kann selbst welche
// enthalten. Fehlt das schließende, und bei Pfaden und Adressen, die Leerzeichen und Umbrüche
// enthalten können, verschwindet alles bis zum Ende.
function scrub(text) {
  const gone = tr('reportRemoved');
  return text
    .replace(/["„“”«»](?:.*["“”«»](?=$|[\s.,;:!?)\]])|.*)/gsu, gone)
    // Ein Apostroph wie in „doesn't“ ist kein Anführungszeichen
    .replace(/(?<![\p{L}\p{N}])['‚‘’‹›`](?:.*['‘’‹›`](?=$|[\s.,;:!?)\]])|.*)/gsu, gone)
    // Pfade und Adressen, auch relativ oder kodiert; dann Adressen ohne Schrägstrich wie about:blank
    .replace(/(?<!\S)[^\s/\\%]*(?:%(?!2F|5C|3A)[^\s/\\%]*)*(?:[/\\]|%2F|%5C|%3A).*/gis, gone)
    .replace(/(?<!\S)(?!\W*\d+:\d)\S*[a-z0-9]:(?![\s:]).*/gis, gone)
    // E-Mail-Adressen, dann Adressen und Dateien ohne alles davor wie example.org
    .replace(/(?<!\S)\S+@\S+/g, gone)
    .replace(/(?<!\S)\S*[\p{L}\p{N}_-]\.[\p{L}\p{N}_-]\S*/gu, (m, at, all) => (HARMLESS.test(m) || CODE.test(all.slice(at + m.length)) ? m : gone))
    // Der Schlüssel, auch mitten in einem Wort
    .replace(/[0-9a-f]{24,}/gi, gone)
    .slice(0, DETAIL_MAX);
}

// Zustand des KWin-Skripts, je Seite einmal gefragt: Die Antwort kann eine Reparatur anstoßen
let kwinAsked;
const askKwin = () => (kwinAsked ??= send({ type: 'kwinStatus' }));

async function kwinText() {
  const [k, { nativeHost }] = await Promise.all([askKwin(), send({ type: 'token' })]);
  if (k?.problem === 'notLoaded') return tr('kwinNotLoaded');
  if (k?.problem === 'keyUnknown') return tr('kwinKeyUnknown');
  if (k?.problem === 'outdated') return tr('kwinOutdated', k.installed, k.version);
  return nativeHost === true ? tr('reportKwinOk') : tr('reportKwinMissing');
}

async function browserText() {
  const ua = navigator.userAgentData;
  if (!ua) return navigator.userAgent;
  const { fullVersionList = ua.brands } = await ua.getHighEntropyValues(['fullVersionList']);
  // Chromium mischt einen erfundenen Namen wie „Not/A)Brand“ darunter
  const names = fullVersionList.filter((b) => !/^\W*Not\b.*Brand/i.test(b.brand)).map((b) => `${b.brand} ${b.version}`);
  return `${names.join(', ')} (${ua.platform})`;
}

// Hängt oder scheitert eine Auskunft, wird das Issue trotzdem geöffnet
const orUnknown = (p) =>
  Promise.race([p, new Promise((r) => setTimeout(r, 2000))]).then((v) => v || tr('reportUnknown'), () => tr('reportUnknown'));

async function reportUrl(title, err, text = title) {
  const [browser, kwin] = await Promise.all([orUnknown(browserText()), orUnknown(kwinText())]);
  const detail = scrub(errorText(err));
  const parts = [`<!-- ${tr('reportPublic')} -->`, `### ${tr('reportWhat')}`, '', `### ${tr('reportSteps')}`, ''];
  if (text) parts.push(`### ${tr('reportError')}`, [text, detail].filter(Boolean).map((l) => `> ${l.replace(/\n/g, '\n> ')}`).join('\n>\n'));
  parts.push(`### ${tr('reportSystem')}`, [
    `- ${tr('reportExtension')}: ${chrome.runtime.getManifest().version}`,
    `- ${tr('reportBrowser')}: ${browser}`,
    `- ${tr('reportKwin')}: ${kwin}`,
  ].join('\n'));
  return `${ISSUE_URL}?${new URLSearchParams({ title: title || '', body: parts.join('\n\n') })}`;
}

async function report(...args) {
  window.open(await reportUrl(...args), '_blank', 'noopener');
}

// Knopf neben einer Fehlermeldung als Liste, leer bei erwarteten Meldungen. title bleibt bei jedem
// Auftreten gleich, damit doppelte Issues auffallen; text ist die Meldung, wie sie dasteht.
function reportButton(title, err, text) {
  if (isExpected(title, err)) return [];
  const b = el('button', 'btn', tr('reportOnGithub'));
  b.type = 'button';
  b.title = tr('reportTitle');
  b.dataset.focus = 'report';
  b.addEventListener('click', (e) => e.detail > 1 || report(title, err, text));
  return [b];
}
