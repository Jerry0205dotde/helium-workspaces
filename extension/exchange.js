// Austauschformat für Export und Import (geräteunabhängig, ohne Fenster-/Tab-IDs)

const EXCHANGE_FORMAT = 'helium-workspaces';
const EXCHANGE_VERSION = 1;
const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const EXCHANGE_LIMITS = { workspaces: 500, tabs: 20000, url: 2 * 1024 * 1024, text: 10000, bytes: 50 * 1024 * 1024 };

const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const formatExchange = (data) => JSON.stringify(data, null, 2) + '\n';
const exceedsBytes = (text, max = EXCHANGE_LIMITS.bytes) =>
  text.length > max || (text.length * 3 > max && new TextEncoder().encode(text).length > max);

// Kürzt auf max ohne UTF-16-Ersatzpaar zu zerteilen
function clipText(s, max = EXCHANGE_LIMITS.text) {
  if (s.length <= max) return s;
  const c = s.charCodeAt(max - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
}

function exchangeLimitError(data, text) {
  if (data.workspaces.length > EXCHANGE_LIMITS.workspaces) return tr('limitWorkspaces', EXCHANGE_LIMITS.workspaces, data.workspaces.length);
  const tabs = data.pinned.length + data.workspaces.reduce((n, w) => n + w.tabs.length, 0);
  if (tabs > EXCHANGE_LIMITS.tabs) return tr('limitTabs', EXCHANGE_LIMITS.tabs, tabs);
  const size = () => tr('limitSize', EXCHANGE_LIMITS.bytes / (1024 * 1024));
  if (text === undefined) {
    const len = (list) => list.reduce((n, e) => n + (e.url?.length || 0) + e.title.length, 0);
    if (len(data.pinned) + data.workspaces.reduce((n, w) => n + len(w.tabs) + len(w.groups), 0) > EXCHANGE_LIMITS.bytes) return size();
    text = formatExchange(data);
  }
  return exceedsBytes(text) ? size() : null;
}

// Seiten dieser Erweiterung ausschließen (extOrigin-Host einmal geparst für schnelle Schleifen)
let cachedOrigin = null;
let cachedHost = '';
function isOwnPage(url, extOrigin) {
  if (!(url instanceof URL) && (typeof url !== 'string' || /^https?:\/\//i.test(url))) return false;
  try {
    const u = url instanceof URL ? url : new URL(url);
    if (u.protocol !== 'chrome-extension:') return false;
    if (extOrigin !== cachedOrigin) {
      const host = new URL(extOrigin).host.toLowerCase();
      cachedOrigin = extOrigin;
      cachedHost = host;
    }
    return u.host.toLowerCase() === cachedHost;
  } catch {
    return false;
  }
}

function buildExchange(list, pinned, extOrigin, settings) {
  const keep = (e) => e.url && !isOwnPage(e.url, extOrigin);
  const tabOut = (e) => ({ url: e.url, title: clipText(e.title || '') });
  return {
    format: EXCHANGE_FORMAT,
    version: EXCHANGE_VERSION,
    exported: new Date().toISOString(),
    settings,
    pinned: pinned.filter(keep).map(tabOut),
    workspaces: list.map(({ ws, entries }) => {
      const groups = [];
      const ids = new Map();
      const tabs = entries.filter(keep).map((e) => {
        const t = tabOut(e);
        if (e.g) {
          let id = ids.get(e.g);
          if (!id) {
            id = String(groups.length + 1);
            ids.set(e.g, id);
            groups.push({ id, title: clipText(e.gt || ''), color: GROUP_COLORS.includes(e.gc) ? e.gc : 'grey', collapsed: !!e.gx });
          }
          t.group = id;
        }
        return t;
      });
      return { id: ws.id, name: wsName(ws.name), color: ws.color, emoji: clipText(firstChar(ws.emoji || '')), groups, tabs };
    }),
  };
}

function parseSettings(s) {
  if (!isPlainObj(s)) return {};
  const r = {};
  if (typeof s.muteStash === 'boolean') r.muteStash = s.muteStash;
  if (UNLOAD_CHOICES.includes(s.unloadAfter)) r.unloadAfter = s.unloadAfter;
  if (AUTO_CHOICES.includes(s.autoBackup)) r.autoBackup = s.autoBackup;
  return r;
}

function parseExchange(text, extOrigin) {
  if (typeof text !== 'string') throw new Error(tr('exNotJson'));
  if (exceedsBytes(text)) throw new Error(tr('fileTooLarge'));
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(tr('exNotJson'));
  }
  const fail = (where, msg) => {
    throw new Error(where ? `${where}: ${msg}` : msg);
  };
  const obj = (v, where) => (isPlainObj(v) ? v : fail(where, tr('exNotObject')));
  const str = (v, where, field, max = EXCHANGE_LIMITS.text) => {
    if (typeof v !== 'string') fail(where, tr('exNotText', field));
    if (v.length > max) fail(where, tr('exTooLong', field));
    return v;
  };
  const optStr = (v, where, field) => (v === undefined ? '' : str(v, where, field));
  const arr = (v, where, field, optional) => (v === undefined && optional ? [] : Array.isArray(v) ? v : fail(where, tr('exNotList', field)));
  const parseTab = (t, where, wi, groups) => {
    obj(t, where);
    const v = str(t.url, where, 'url', EXCHANGE_LIMITS.url);
    let u;
    try {
      u = new URL(v);
    } catch {
      fail(where, tr('exBadUrl', v.slice(0, 80)));
    }
    if (u.protocol === 'javascript:') fail(where, tr('exJavascript'));
    if (isOwnPage(u, extOrigin)) fail(where, tr('exOwnPage'));
    const e = { url: v, title: optStr(t.title, where, 'title') };
    if (groups && t.group != null) {
      const g = groups.get(t.group);
      if (!g) fail(where, tr('exUnknownGroup', t.group));
      Object.assign(e, { g: `${wi}:${t.group}` }, g);
    }
    return e;
  };

  if (!isPlainObj(data) || data.format !== EXCHANGE_FORMAT) fail('', tr('exNotExport'));
  if (!Number.isInteger(data.version) || data.version < 1) fail('', tr('exBadVersion'));
  if (data.version > EXCHANGE_VERSION) fail('', tr('exNewerVersion', data.version, EXCHANGE_VERSION));
  const exported = typeof data.exported === 'string' ? data.exported : '';
  const pinned = arr(data.pinned, '', 'pinned', true).map((t, i) => parseTab(t, tr('exWherePinned', i + 1)));

  const list = arr(data.workspaces, '', 'workspaces');
  if (!list.length) fail('', tr('exNoWorkspaces'));
  if (list.length > EXCHANGE_LIMITS.workspaces) fail('', tr('exTooManyWorkspaces'));
  const wsIds = new Set();
  let total = pinned.length;
  const workspaces = list.map((w, wi) => {
    let where = tr('exWhereWs', wi + 1);
    obj(w, where);
    const name = wsName(str(w.name, where, 'name'));
    where = tr('exWhereWsNamed', wi + 1, name);
    const color = str(w.color, where, 'color');
    if (!HEX_COLOR.test(color)) fail(where, tr('exBadColor', color));
    const emoji = firstChar(optStr(w.emoji, where, 'emoji'));
    let id = null;
    if (w.id !== undefined) {
      id = str(w.id, where, 'id', 64);
      if (!/^[a-z0-9]+$/i.test(id)) fail(where, tr('exBadId'));
      if (wsIds.has(id)) fail(where, tr('exDupId', id));
      wsIds.add(id);
    }
    const groups = new Map();
    arr(w.groups, where, 'groups', true).forEach((g, gi) => {
      const gw = tr('exWhereGroup', where, gi + 1);
      obj(g, gw);
      const gid = str(g.id, gw, 'id', 64);
      if (!gid) fail(gw, tr('exEmptyId'));
      if (groups.has(gid)) fail(gw, tr('exDupGroupId', gid));
      if (!GROUP_COLORS.includes(g.color)) fail(gw, tr('exBadGroupColor', g.color, GROUP_COLORS.join(', ')));
      if (g.collapsed !== undefined && typeof g.collapsed !== 'boolean') fail(gw, tr('exBadCollapsed'));
      groups.set(gid, { gt: optStr(g.title, gw, 'title'), gc: g.color, gx: !!g.collapsed });
    });
    const tabs = arr(w.tabs, where, 'tabs').map((t, ti) => parseTab(t, tr('exWhereTab', where, ti + 1), wi, groups));
    total += tabs.length;
    if (total > EXCHANGE_LIMITS.tabs) fail('', tr('exTooManyTabs'));
    return { id, name, color, emoji, groups: new Set(tabs.map((e) => e.g).filter(Boolean)).size, tabs };
  });
  return { exported, settings: parseSettings(data.settings), pinned, workspaces };
}
