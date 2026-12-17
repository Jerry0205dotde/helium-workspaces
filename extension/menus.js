// Kontextmenüs: Tab/Gruppe verschieben, Link in Workspace öffnen (#287, #309, #384, #393, #394)

const MENUS = { link: tr('menuLink'), move: tr('menuMove'), group: tr('menuGroup') };
const TAB_CONTEXT = chrome.contextMenus.ContextType?.TAB;
if (TAB_CONTEXT) Object.assign(MENUS, { tabMove: tr('menuTabMove'), tabGroup: tr('menuGroup') });

const CONTEXTS = ['page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio', 'action'];
const MOVE_KINDS = Object.keys(MENUS).filter((kind) => kind !== 'link');
const LINK_PATTERNS = ['http://*/*', 'https://*/*'];
const menuOf = (kind) => ({
  contexts: kind === 'link' ? ['link'] : kind.startsWith('tab') ? [TAB_CONTEXT] : CONTEXTS,
  ...(kind === 'link' && { targetUrlPatterns: LINK_PATTERNS }),
});
const isLinkUrl = (url) => {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
};

async function buildMenus() {
  const cfg = await getConfig();
  await Promise.all(Object.keys(MENUS).map((kind) => chrome.contextMenus.remove(kind).catch(noop))); // nicht removeAll (#287)
  for (const [kind, title] of Object.entries(MENUS)) {
    const props = menuOf(kind);
    const sub = { parentId: kind, ...props };
    chrome.contextMenus.create({ id: kind, title, ...props, visible: kind !== 'group' });
    for (const ws of cfg.workspaces) chrome.contextMenus.create({ id: `${kind}:${ws.id}`, title: `${ws.emoji ? ws.emoji + ' ' : ''}${ws.name}`, ...sub });
    chrome.contextMenus.create({ id: `${kind}/sep`, type: 'separator', ...sub });
    chrome.contextMenus.create({ id: `${kind}/new`, title: `＋ ${tr('newWorkspace')}`, ...sub });
  }
  shownMenus = { title: MENUS.move, visible: false, off: null };
  await updateMenus();
}

let shownMenus = {};
let menuWin = null; // Cache für aktuelles Menü-Fenster (#349)

function windowWsSaved(windowWs) {
  const ws = windowWs?.[menuWin?.win] || null;
  if (menuWin && ws !== menuWin.ws) {
    menuWin = { win: menuWin.win, ws };
    scheduleMenus();
  }
}

async function updateMenus() {
  try {
    const tabs = await chrome.tabs.query({ lastFocusedWindow: true, highlighted: true });
    const win = tabs[0]?.windowId;
    if (!menuWin || menuWin.win !== win) menuWin = { win, ws: win === undefined ? null : (await get1S('windowWs'))?.[win] || null };
    const off = menuWin.ws;
    if (shownMenus.off !== off) {
      const ids = shownMenus.off === undefined ? (await getConfig()).workspaces.map((w) => w.id) : [shownMenus.off, off].filter(Boolean);
      await Promise.all(ids.flatMap((ws) => MOVE_KINDS.map((kind) => chrome.contextMenus.update(`${kind}:${ws}`, { enabled: ws !== off }))));
      shownMenus.off = off;
    }
    const active = tabs.find((t) => t.active);
    const set = async (id, prop, val) => {
      if (shownMenus[prop] === val) return;
      await chrome.contextMenus.update(id, { [prop]: val });
      shownMenus[prop] = val;
    };
    await set('move', 'title', active && tabs.length > 1 ? tr('menuMoveMarked', tabs.length) : MENUS.move);
    await set('group', 'visible', !!active && active.groupId >= 0);
  } catch {
    menuWin = null;
  }
}

const scheduleMenus = () => debounce('menus', 100, updateMenus); // #299
chrome.tabs.onHighlighted.addListener(scheduleMenus);
chrome.windows.onFocusChanged.addListener((winId) => winId !== chrome.windows.WINDOW_ID_NONE && scheduleMenus());
chrome.tabs.onUpdated.addListener((_, info) => info.groupId !== undefined && scheduleMenus());

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const id = String(info.menuItemId);
  const fresh = !id.includes(':') && id.endsWith('/new');
  const kind = fresh ? id.slice(0, -4) : id.slice(0, id.indexOf(':'));
  const wsId = id.slice(kind.length + 1);
  if (!wsId || !Object.hasOwn(MENUS, kind)) return;
  const run = (fn, can = async () => true) =>
    userAction(async () => (!fresh ? fn(wsId) : (await can()) && fn((await createWs()).id))).catch((e) => warn('Menüaktion fehlgeschlagen', e));
  if (kind === 'link') {
    if (isLinkUrl(info.linkUrl) && !!tab?.incognito === INCOGNITO) run((ws) => openLinkInWs(info.linkUrl, ws, tab?.windowId));
    return;
  }
  const group = kind === 'group' || kind === 'tabGroup';
  if (!tab || (kind === 'tabGroup' && !(tab.groupId >= 0))) return;
  const inMain = async () => {
    await resumeSwitch();
    const t = await getTab(tab.id);
    return !!t && (await scan()).mains.some((w) => w.id === t.windowId);
  };
  run((ws) => moveTabToWs(tab.id, ws, group), inMain);
});
