// Hintergrundlogik: Kontextmenü „Tab in Workspace verschieben“, wenn der Tab in einer
// Gruppe ist, „Gruppe in Workspace verschieben“ und auf Links „Link in Workspace öffnen“

const MENUS = { link: tr('menuLink'), move: tr('menuMove'), group: tr('menuGroup') };

// Rechtsklick auf einen Tab in der Tab-Leiste (ab Chrome 150, #309): eigene Einträge, weil der
// geklickte Tab nicht der aktive sein muss; ohne Anzahl, die Gruppe immer sichtbar
const TAB_CONTEXT = chrome.contextMenus.ContextType?.TAB;
if (TAB_CONTEXT) Object.assign(MENUS, { tabMove: tr('menuTabMove'), tabGroup: tr('menuGroup') });

// Überall auf der Seite und am Symbol; verschoben wird immer der Tab, Links öffnet nur „Link in …“
const CONTEXTS = ['page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio', 'action'];
const contextsOf = (kind) => (kind === 'link' ? ['link'] : kind.startsWith('tab') ? [TAB_CONTEXT] : CONTEXTS);
// In Menüs, die den Tab verschieben, ist der Workspace seines Fensters ausgegraut (#393)
const MOVE_KINDS = Object.keys(MENUS).filter((kind) => kind !== 'link');

// „Link in Workspace öffnen“ nur auf http(s)-Links, die ein Tab laden kann (#384)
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
  // Nur die eigenen Einträge, removeAll() träfe auch die Inkognito-Instanz (#287)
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
    // „＋ Neuer Workspace“ legt einen an und verschiebt dorthin (#394); ID ohne Doppelpunkt
    const sub = { parentId: kind, ...menuOf(kind) };
    chrome.contextMenus.create({ id: `${kind}/sep`, type: 'separator', ...sub });
    chrome.contextMenus.create({ id: `${kind}/new`, title: `＋ ${tr('newWorkspace')}`, ...sub });
  }
  shownMenus = { title: MENUS.move, visible: false, off: null };
  await updateMenus();
}

// Zuletzt gesetzter Stand der Menüs (off: ausgegrauter Workspace), nach einem Neustart unbekannt
let shownMenus = {};

// Workspace des Fensters der Menüs ({ win, ws }), damit nicht jeder Tab-Klick liest (#349)
let menuWin = null;

// Nach dem Speichern von windowWs: Zeigt das Fenster der Menüs einen anderen Workspace, neu ausgrauen
function windowWsSaved(windowWs) {
  const ws = windowWs?.[menuWin?.win] || null;
  if (menuWin && ws !== menuWin.ws) {
    menuWin = { win: menuWin.win, ws };
    scheduleMenus();
  }
}

// Passt die Menüs an den aktiven Tab an (Anzahl markierter Tabs, Gruppe, Workspace seines
// Fensters), nur was sich geändert hat
async function updateMenus() {
  try {
    const tabs = await chrome.tabs.query({ lastFocusedWindow: true, highlighted: true });
    const win = tabs[0]?.windowId;
    let seen = menuWin;
    if (!seen || seen.win !== win) {
      seen = menuWin = { win, ws: null };
      if (win !== undefined) seen.ws = (await get1('session', 'windowWs'))?.[win] || null;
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

// Gebündelt, sonst käme beim Verschieben je Tab eine Abfrage (#299)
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
  // <kind>/new legt den Workspace in derselben Aktion an (createWs prüft die Grenzen)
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
    // Nur ladbare Links (#384), nichts aus privaten Fenstern in normale Workspaces
    const url = info.linkUrl;
    if (!isLinkUrl(url) || !!tab?.incognito !== INCOGNITO) return;
    run((ws) => openLinkInWs(url, ws, tab?.windowId));
    return;
  }
  const group = kind === 'group' || kind === 'tabGroup';
  if (kind === 'tabGroup' && !(tab?.groupId >= 0)) return;
  // Erst prüfen, dann anlegen: Außerhalb eines Hauptfensters bliebe ein leerer Workspace
  const inMain = async () => {
    await resumeSwitch();
    const t = await chrome.tabs.get(tab.id).catch(() => null);
    return !!t && (await scan()).mains.some((w) => w.id === t.windowId);
  };
  if (tab) run((ws) => moveTabToWs(tab.id, ws, group), inMain);
});
