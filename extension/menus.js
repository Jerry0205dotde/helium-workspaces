// Hintergrundlogik: Kontextmenü „Tab in Workspace verschieben“, wenn der Tab in einer
// Gruppe ist, „Gruppe in Workspace verschieben“ und auf Links „Link in Workspace öffnen“

const MENUS = { link: tr('menuLink'), move: tr('menuMove'), group: tr('menuGroup') };

// Rechtsklick auf einen Tab in der Tab-Leiste, erst ab Chrome 150; ältere Versionen lehnen den
// unbekannten Kontext ab (#309). Eigene Einträge, weil der rechtsgeklickte Tab nicht der aktive
// sein muss, nach dem updateMenus Titel und Gruppe richtet: Der Titel nennt keine Anzahl, und
// „Gruppe in Workspace verschieben“ steht immer da und tut außerhalb einer Gruppe nichts.
// Für den Kopf einer Gruppe gibt es keinen Kontext
const TAB_CONTEXT = chrome.contextMenus.ContextType?.TAB;
if (TAB_CONTEXT) Object.assign(MENUS, { tabMove: tr('menuTabMove'), tabGroup: tr('menuGroup') });

// Auf Links, Bildern, Videos und markiertem Text ebenso wie auf einer freien Stelle der
// Seite und am Symbol der Erweiterung; verschoben wird immer der Tab, nicht der Link.
// Den Link selbst öffnet nur „Link in Workspace öffnen“, das es nur auf Links gibt.
const CONTEXTS = ['page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio', 'action'];
const contextsOf = (kind) => (kind === 'link' ? ['link'] : kind.startsWith('tab') ? [TAB_CONTEXT] : CONTEXTS);
// Menüs, die den Tab verschieben: Der Workspace, den sein Fenster zeigt, ist dort ausgegraut
// wie ↪ im Popup, ein Klick darauf täte nichts (moveTabToWs). Links öffnen geht in jeden (#393)
const MOVE_KINDS = Object.keys(MENUS).filter((kind) => kind !== 'link');

// „Link in Workspace öffnen“ nur auf Links, die ein Tab laden kann: Auf javascript:-Links
// lehnt tabs.create ab, nachdem openLinkInWs schon eine Ablage angelegt hat (#384)
// file: lädt tabs.create ohne Dateizugriff nicht, ftp: kann Chrome nicht mehr laden
const LINK_PATTERNS = ['http://*/*', 'https://*/*'];
const menuOf = (kind) => ({ contexts: contextsOf(kind), ...(kind === 'link' && { targetUrlPatterns: LINK_PATTERNS }) });
const isLinkUrl = (url) => {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
};
const menuFailed = (e) => console.warn('[workspaces] Menüaktion fehlgeschlagen', e);

async function buildMenus() {
  const cfg = await getConfig();
  // Nur die eigenen Wurzeleinträge samt Untereinträgen: removeAll() entfernt auch die
  // Einträge der anderen Instanz, Profil oder Inkognito (#287)
  await Promise.all(Object.keys(MENUS).map((kind) => chrome.contextMenus.remove(kind).catch(() => {})));
  for (const [kind, title] of Object.entries(MENUS)) {
    chrome.contextMenus.create({ id: kind, title, ...menuOf(kind), visible: kind !== 'group' });
    for (const ws of cfg.workspaces) {
      chrome.contextMenus.create({
        id: `${kind}:${ws.id}`,
        parentId: kind,
        title: `${ws.emoji ? ws.emoji + ' ' : ''}${ws.name}`,
        ...menuOf(kind),
      });
    }
    // Unter den Workspaces: legt einen an und verschiebt bzw. öffnet gleich dorthin (#394).
    // Ohne Doppelpunkt, weil importierte Workspace-IDs beliebige Zeichen haben können
    const sub = { parentId: kind, ...menuOf(kind) };
    chrome.contextMenus.create({ id: `${kind}/sep`, type: 'separator', ...sub });
    chrome.contextMenus.create({ id: `${kind}/new`, title: `＋ ${tr('newWorkspace')}`, ...sub });
  }
  shownMenus = { title: MENUS.move, visible: false, off: null };
  await updateMenus();
}

// Zuletzt gesetzter Stand der Menüs; nach einem Neustart des Service Workers unbekannt.
// off ist der ausgegraute Workspace (null: keiner)
let shownMenus = {};

// Workspace des Fensters, nach dem die Menüs zuletzt gesetzt wurden ({ win, ws }), damit nicht
// jeder Tab-Klick storage.session liest (#349). Gelesen für ein anderes Fenster, nachgeführt
// von windowWsSaved
let menuWin = null;

// Nach dem Speichern von windowWs (saveSess, setStartPlan): Zeigt das Fenster der Menüs jetzt
// einen anderen Workspace, ist ein anderer auszugrauen
function windowWsSaved(windowWs) {
  const ws = windowWs?.[menuWin?.win] || null;
  if (menuWin && ws !== menuWin.ws) {
    menuWin = { win: menuWin.win, ws };
    scheduleMenus();
  }
}

// Passt die Menüs an den aktiven Tab an: Anzahl der markierten Tabs, Gruppe ja oder nein, und
// an den Workspace seines Fensters. Ein Wechsel aktiviert einen Tab des neuen Workspace und
// markiert ihn damit, ein anderes Fenster wird fokussiert. Geändert wird nur, was sich vom
// zuletzt gesetzten Stand unterscheidet.
async function updateMenus() {
  try {
    const tabs = await chrome.tabs.query({ lastFocusedWindow: true, highlighted: true });
    const win = tabs[0]?.windowId;
    let seen = menuWin;
    if (!seen || seen.win !== win) {
      seen = menuWin = { win, ws: null };
      if (win !== undefined) seen.ws = (await chrome.storage.session.get('windowWs')).windowWs?.[win] || null;
    }
    const off = seen.ws;
    if (shownMenus.off !== off) {
      // Nach einem Neustart ist unbekannt, welcher ausgegraut ist: dann alle setzen
      const ids = shownMenus.off === undefined ? (await getConfig()).workspaces.map((w) => w.id) : [shownMenus.off, off].filter(Boolean);
      await Promise.all(ids.flatMap((ws) => MOVE_KINDS.map((kind) => chrome.contextMenus.update(`${kind}:${ws}`, { enabled: ws !== off }))));
      shownMenus.off = off;
    }
    const active = tabs.find((t) => t.active);
    const n = active ? tabs.length : 1;
    const title = n > 1 ? tr('menuMoveMarked', n) : MENUS.move;
    const visible = !!active && active.groupId >= 0;
    if (shownMenus.title !== title) {
      await chrome.contextMenus.update('move', { title });
      shownMenus.title = title;
    }
    if (shownMenus.visible !== visible) {
      await chrome.contextMenus.update('group', { visible });
      shownMenus.visible = visible;
    }
  } catch {
    menuWin = null;
    // Das Menü wird gerade neu gebaut, buildMenus ruft das danach selbst auf
  }
}

// Gebündelt und nach der laufenden Aktion: Verschiebt die Erweiterung selbst Tabs, käme
// sonst je Tab eine Abfrage (#299)
const scheduleMenus = () => debounce('menus', 100, updateMenus);

chrome.tabs.onHighlighted.addListener(() => scheduleMenus());
chrome.windows.onFocusChanged.addListener((winId) => {
  if (winId !== chrome.windows.WINDOW_ID_NONE) scheduleMenus();
});
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.groupId !== undefined) scheduleMenus();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const id = String(info.menuItemId);
  // „＋ Neuer Workspace“ (<kind>/new) legt ihn in derselben Aktion an, die dorthin verschiebt.
  // Das Limit der Sicherung prüft createWs wie beim Anlegen im Popup; greift es, bleibt alles, wie es war
  const fresh = !id.includes(':') && id.endsWith('/new');
  const kind = fresh ? id.slice(0, -4) : id.slice(0, id.indexOf(':'));
  const wsId = id.slice(kind.length + 1);
  if (!wsId || !Object.hasOwn(MENUS, kind)) return;
  const run = (fn, can = async () => true) =>
    userAction(async () => {
      if (!fresh) return fn(wsId);
      if (await can()) return fn((await createWs()).id);
    }).catch(menuFailed);
  if (kind === 'link') {
    // Nichts aus privaten Fenstern in die normalen Workspaces (und ihre Sicherung) übernehmen.
    // Nur Links, die ein Tab laden kann, also keine javascript:-Links (#384) und keine Seiten
    // der Erweiterung, etwa eine zweite Ablage-Seite
    const url = info.linkUrl;
    if (!isLinkUrl(url) || !!tab?.incognito !== INCOGNITO) return;
    run((ws) => openLinkInWs(url, ws, tab?.windowId));
    return;
  }
  const group = kind === 'group' || kind === 'tabGroup';
  if (kind === 'tabGroup' && !(tab?.groupId >= 0)) return;
  // Erst prüfen, dann anlegen: Aus einem Popup- oder Ablage-Fenster und mit einem inzwischen
  // geschlossenen Tab verschiebt moveTabToWs nichts, und es bliebe ein leerer Workspace
  const inMain = async () => {
    await resumeSwitch();
    const t = await chrome.tabs.get(tab.id).catch(() => null);
    return !!t && (await scan()).mains.some((w) => w.id === t.windowId);
  };
  if (tab) run((ws) => moveTabToWs(tab.id, ws, group), inMain);
});
