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
const OWN = [...EXPECTED, ...EXPECTED_FILE, 'exportInterrupted', 'autoBackupWriteFailed', 'autoBackupHostFailed', 'autoBackupTimeout'];
// Hier setzt die Erweiterung selbst die Werte ein: Feldnamen, Versionen, feste Fehlercodes
const HARMLESS_VALUES = ['exNotText', 'exTooLong', 'exNotList', 'exNewerVersion', 'exportInterrupted', 'autoBackupHostFailed'];

// Erkennt eigene Meldungen am Text: Die Teile der Vorlage stehen der Reihe nach darin. msg ist sie ohne
// die Stelle davor („Workspace 1 („Name“): …“). Kein RegExp: Ein Name aus der Datei kann lang sein.
function ownMessage(text) {
  for (const key of OWN) {
    const parts = tr(key, '\u0001', '\u0001').split('\u0001');
    const msg = [text, text.slice(text.lastIndexOf(`: ${parts[0]}`) + 2)].find((m) => {
      let i = 0;
      return m.startsWith(parts[0]) && m.endsWith(parts.at(-1)) && parts.every((p) => (i = m.indexOf(p, i) + p.length) >= p.length);
    });
    if (msg) return { key, msg };
  }
  return {};
}

// Einen früheren Stand hat die Erweiterung selbst geschrieben: Ist er ungültig, ist das ein Fehler
function isExpected(title, err) {
  const { key } = ownMessage(errorText(err));
  return EXPECTED.includes(key) || (title !== tr('earlierRejected') && EXPECTED_FILE.includes(key));
}

// In Meldungen von Chromium harmlos: Wörter, 'Bezeichner', kurze Zahlen, net::ERR_FAILED, chrome.tabs.move
const HARMLESS = /^[([]*(?:\p{L}{1,30}(?:-\p{L}{1,30})*|\p{L}+['’]\p{L}{1,2}|'[a-z]+'|\d{1,10}|\d+(?:\.\d+){1,2}|(?:[a-z]+::)?[a-z]+(?:_[A-Z]+)*|[^\p{L}\p{N}]|(?:chrome\.)?(?:tabs|tabGroups|windows|storage|sessions|runtime|downloads|alarms|contextMenus|commands|action)\.(?:(?:local|session)\.)?(?:clear|create|discard|download|get|group|move|query|remove|search|send|set|ungroup|update)[a-z]*(?:\([a-z|]*)?)[\])}.,:;!?]*$/iu;
// Ab hier fehlt der ganze Rest, denn Namen, Pfade und Adressen können Leerzeichen enthalten
const PRIVATE = /["„“”«»‚‘‹›`]|(?<!\S)[^\s/\\]*[/\\]|(?<![\p{L}\p{N}])'(?!(?<=(?:reading|setting|property|expected|got) ')[a-z]+')/iu;

// Die Fehlermeldung ohne Privates: eigene ohne ihre Werte, von allen anderen nur harmlose Wörter
function scrub(text) {
  const gone = tr('reportRemoved');
  const { key, msg } = ownMessage(text);
  if (key) return HARMLESS_VALUES.includes(key) ? msg : tr(key, gone, gone);
  const at = text.search(PRIVATE);
  const kept = (at < 0 ? text : text.slice(0, at)).replace(/\S+/g, (w) => (HARMLESS.test(w) ? w : gone));
  return kept.slice(0, DETAIL_MAX) + (at < 0 ? '' : gone);
}

// Je Seite einmal gefragt. Reparieren lässt nur das Popup, denn das kann ein Release herunterladen
let kwinAsked;
const askKwin = (repair = false) => (kwinAsked ??= send({ type: 'kwinStatus', repair }));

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
