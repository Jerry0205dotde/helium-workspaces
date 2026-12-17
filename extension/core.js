// Grundlagen: Speicher, Ablauf, Fenster erkennen, Tabs bewegen

const STASH_PAGE = chrome.runtime.getURL('stash.html');
const SHOWN = 'shown'; // ?shown#<id>: ohne Schlüssel im Titel, KWin zeigt sie (stash.js)
const COLORS = ['#3b82f6', '#ef4444', '#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6', '#64748b'];

const noop = () => {};
const warn = (...a) => console.warn('[workspaces]', ...a);
const info = (...a) => console.info('[workspaces]', ...a);

let switching = 0; // > 0, solange wir selbst Tabs verschieben
const ownTabs = new Set(); // dabei angelegte Tabs, für dropStartCopies

// Führt fn aus, während Tab-Ereignisse eigene Änderungen übergehen; thenSnapshot: Aufrufer ruft snapshot() + movedSaved() (#345)
async function moving(fn, thenSnapshot = false) {
  if (!switching) movingWinChanges.clear();
  switching++;
  try {
    return await fn();
  } finally {
    if (!--switching && changedMoving && !thenSnapshot) {
      changedMoving = false;
      movingWinChanges.clear();
      snapshotSoon();
    }
  }
}

// ---------------------------------------------------------------- Speicher

const newId = () => Math.random().toString(36).slice(2, 10);
const freeId = (taken, prefer = null) => {
  let id = prefer && !taken.has(prefer) ? prefer : newId();
  while (taken.has(id)) id = newId();
  taken.add(id);
  return id;
};
const getL = (k) => chrome.storage.local.get(k);
const getS = (k) => chrome.storage.session.get(k);
const get1L = async (k) => (await getL(k))[k];
const get1S = async (k) => (await getS(k))[k];
const hasWs = (cfg, id) => cfg.workspaces.some((w) => w.id === id);

// read: bereits mitgelesene { workspaces, lastWs } (snapshot)
async function getConfig(read) {
  let { workspaces, lastWs } = read ?? (await getL(['workspaces', 'lastWs']));
  if (!Array.isArray(workspaces) || !workspaces.length) {
    workspaces = [{ id: newId(), name: tr('defaultWorkspace'), color: COLORS[0], emoji: '' }];
    await setLocal({ workspaces });
  }
  if (!hasWs({ workspaces }, lastWs)) lastWs = workspaces[0].id;
  return { workspaces, lastWs };
}

// Geräteeigener Schlüssel im Titel der Ablage-Fenster (stash.js) für KWin
async function ensureToken() {
  let token = await get1L('token');
  if (!token) {
    token = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
    await setLocal({ token });
    stashTitleChanged();
  }
  return token;
}

// Benachrichtigt Ablage-Seiten über workspaces/token ohne storage.onChanged (#388)
let stashTitle;
const stashTitleChanged = () => (stashTitle ??= new BroadcastChannel(STASH_TITLE)).postMessage(0);

// native-host.sh: Schlüssel in kwinrc, Sicherungen, KWin-Reparatur (#350, #353, #357)
const NATIVE_HOST = 'helium_workspaces';
const KEY_RETRY = 10 * 60000;
const REPAIR_RETRY = 10 * 60000;
const KWIN_SWAP_MIN = '0.3.86'; // ab hier KWin-Fenstertausch unter Wayland (#306)
let delivering = null;
let deliverNow = false;

async function updateKwinSwap(r) {
  if (!r?.ok || (!('loaded' in r) && !('session' in r)) || (await kwinSwapDisabledKept.get())) return;
  const on = r.loaded === true && r.keyKnown !== false && typeof r.version === 'string' && !olderVersion(r.version, KWIN_SWAP_MIN) && r.session === 'wayland';
  if ((await kwinSwapKept.get()) !== on) await setSession({ kwinSwap: on });
}

function deliverKey(token, onStart = false) {
  if (!onStart) deliverNow = true;
  return (delivering ??= (async () => {
    try {
      const { keyDelivered, keyFailedAt } = await getS(['keyDelivered', 'keyFailedAt']);
      if (keyDelivered !== token) {
        if (!deliverNow && Date.now() - keyFailedAt < KEY_RETRY) return undefined;
        const r = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { key: token });
        if (r?.ok) {
          await setSession({ keyDelivered: token });
          await updateKwinSwap(r);
        } else {
          warn('Schlüssel nicht eingetragen', r);
          await setSession({ keyFailedAt: Date.now() });
        }
      }
      await noteNativeHost(true);
      return true;
    } catch (e) {
      console.debug('[workspaces] Kein Host für den Schlüssel', e);
      if (!/native messaging host not found/i.test(e?.message)) return undefined;
      await noteNativeHost(false).catch(noop);
      return false;
    } finally {
      delivering = null;
      deliverNow = false;
    }
  })());
}

async function noteNativeHost(on) {
  if ((await get1L('nativeHost')) === on) return;
  await setLocal({ nativeHost: on });
  await scheduleAutoBackup();
}

const askHost = (msg) =>
  chrome.runtime.sendNativeMessage(NATIVE_HOST, msg).then(
    (r) => (r?.ok ? r : null),
    (e) => {
      console.debug('[workspaces] Keine Antwort von native-host.sh', e);
      return null;
    },
  );

const kwinProblem = (r, version) =>
  r.loaded === false ? 'notLoaded' : r.keyKnown === false ? 'keyUnknown' : typeof r.version === 'string' && olderVersion(r.version, version) ? 'outdated' : null;

async function kwinStatus(onStart = false) {
  const token = await serial(ensureToken);
  const host = await deliverKey(token, onStart);
  if (host === false || (onStart && host !== true)) return null;
  const version = chrome.runtime.getManifest().version;
  const status = await askHost({ status: true, profile: token });
  if (!status) return null;
  let r = status;
  await updateKwinSwap(status); // auch wenn die Reparatur scheitert (#306)
  if (kwinProblem(r, version) && Date.now() - ((await get1S('repairFailedAt')) || 0) >= REPAIR_RETRY) {
    const fixed = await askHost({ repair: true, profile: token, version });
    if (fixed) r = fixed;
    if (!fixed || kwinProblem(r, version)) await setSession({ repairFailedAt: Date.now() });
  }
  if (r !== status) await updateKwinSwap(r);
  const problem = kwinProblem(r, version);
  return problem === 'keyUnknown' ? { problem, token } : problem === 'outdated' ? { problem, installed: r.version, version } : problem && { problem };
}

function olderVersion(a, b) {
  const [pa, pb] = [a, b].map((v) => v.split('.').map(Number));
  const i = [0, 1, 2, 3].findIndex((k) => (pa[k] || 0) !== (pb[k] || 0));
  return i >= 0 && (pa[i] || 0) < (pb[i] || 0);
}

async function saveWorkspaces(workspaces) {
  await setLocal({ workspaces });
  await buildMenus();
}

// Im Worker gehaltene Speicherwerte (#349), automatisch nachgeführt von set*/remove*/delLocal.
// spec: einzelner Schlüssel (String) oder { key: normFn } für eine Gruppe.
const KEPT = [];
const asObj = (v) => ({ ...(v || {}) });
const asArr = (v) => [...(v || [])];
function kept(area, spec, norm = Boolean) {
  const single = typeof spec === 'string';
  const keys = single ? [spec] : Object.keys(spec);
  let value;
  let known = false;
  let gen = 0;
  let loading = null;
  const reset = (v, k) => {
    gen++;
    [value, known, loading] = [v, k, null];
  };
  const entry = {
    area,
    single,
    keys,
    norm: single ? norm : spec,
    async get() {
      if (known) return value;
      const g = gen;
      const p = (loading ??= chrome.storage[area].get(single ? spec : keys).then((r) =>
        single ? norm(r[spec]) : Object.fromEntries(keys.map((k) => [k, spec[k](r[k])])),
      ));
      let v;
      try {
        v = await p;
      } finally {
        if (loading === p) loading = null;
      }
      if (g !== gen) return known ? value : this.get();
      [value, known] = [v, true];
      return v;
    },
    set: (v) => reset(v, true),
    clear: () => reset(undefined, false),
    peek: () => (known ? value : undefined),
  };
  KEPT.push(entry);
  return entry;
}

const SESS_KEYS = ['windowWs', 'prevWs', 'lastTab', 'tabOrigin', 'swappedTo'];
const sessKept = kept('session', Object.fromEntries(SESS_KEYS.map((k) => [k, asObj])));
const stashMetaKept = kept('local', { stashWins: asObj, backupWindows: asArr });
const muteKept = kept('local', { muteStash: Boolean, stashMuted: asArr });
const kwinSwapKept = kept('session', 'kwinSwap');
const kwinSwapDisabledKept = kept('session', 'kwinSwapDisabled');
const keepShownKept = kept('session', 'keepShown', (v) => v ?? null);
const startCopiesKept = kept('session', 'startCopies');

async function sess(read) {
  const s = read ?? (await sessKept.get());
  return Object.fromEntries(SESS_KEYS.map((k) => [k, { ...s[k] }]));
}
const saveSess = (s) => setSession(s);
const getStashMeta = async () => {
  const m = await stashMetaKept.get();
  return { stashWins: { ...m.stashWins }, backupWindows: [...m.backupWindows] };
};

function syncKept(area, items, removed = []) {
  for (const k of KEPT) {
    if (k.area !== area) continue;
    const touched = k.keys.filter((key) => (items && key in items) || removed.includes(key));
    if (!touched.length) continue;
    if (k.single) {
      k.set(k.norm(items && k.keys[0] in items ? items[k.keys[0]] : undefined));
      continue;
    }
    const cur = k.peek();
    // Noch ungelesene Gruppe erst bekannt, wenn alle ihre Schlüssel geschrieben wurden
    if (!cur && touched.length < k.keys.length) k.clear();
    else k.set({ ...cur, ...Object.fromEntries(touched.map((key) => [key, k.norm[key](items && key in items ? items[key] : undefined)])) });
  }
}

async function setSession(items) {
  await chrome.storage.session.set(items);
  syncKept('session', items);
  if ('windowWs' in items) windowWsSaved(items.windowWs);
}
async function removeFrom(area, keys) {
  await chrome.storage[area].remove(keys);
  syncKept(area, null, [].concat(keys));
}
const removeSession = (keys) => removeFrom('session', keys);
const delLocal = (keys) => removeFrom('local', keys);

// Selbst angelegte Fenster (Ablagen) brauchen keinen Abgleich (#349)
const creatingWins = new Set();
const ownWins = new Set();
async function createOwnWindow(opts) {
  let done;
  const settled = new Promise((r) => (done = r));
  creatingWins.add(settled);
  try {
    const win = await chrome.windows.create(opts);
    ownWins.add(win.id);
    return win;
  } finally {
    creatingWins.delete(settled);
    done();
  }
}
async function onWindowCreated(id) {
  if (creatingWins.size) await Promise.all([...creatingWins]);
  if (!ownWins.delete(id)) scheduleReconcile();
}

// storage.session-Größe überwachen: Hinweis bei 1 MB, Warnung ab 98 %
const SESSION_ROOMY = 10 * 1024 * 1024;
const SESSION_FULL = 0.98;
let sessionFull = false;
async function sessionUsage() {
  const area = chrome.storage.session;
  const quota = area.QUOTA_BYTES || SESSION_ROOMY;
  const used =
    (await area.getBytesInUse?.(null).catch(() => null)) ??
    Object.entries(await area.get(null)).reduce((n, [k, v]) => n + k.length + JSON.stringify(v).length + 64, 0);
  const full = used >= quota * SESSION_FULL;
  if (full !== sessionFull) {
    sessionFull = full;
    await updateAllIcons();
  }
  return { used, quota, tight: quota < SESSION_ROOMY, full };
}
const checkSession = () => sessionUsage().catch((e) => warn('Speicher messen', e));

const savedOf = (b) => [...(b?.shown || []), ...(b?.stash || []), ...(b?.later || [])];
const backupSlot = (backup, ws) => (backup[ws] ??= { stash: [], shown: [] });

// Vermerke begonnener Aktionen, gebündelt je Speicher (#305)
const BUSY_LOCAL = ['pendingSwitch', 'pendingStash', 'pendingMove', 'pendingDelete', 'pendingFeed', 'pendingStart'];
const LOCAL_MARKS = [...BUSY_LOCAL, 'discarding'];
const SESSION_MARKS = ['pendingSwitch', 'pendingRetry', 'pendingStart'];
const getMarks = async () => {
  const [local, session] = await Promise.all([getL(LOCAL_MARKS), getS(SESSION_MARKS)]);
  return { local, session };
};
const busyMarks = ({ local, session }) => !!(session.pendingSwitch || session.pendingStart || BUSY_LOCAL.some((k) => local[k]));
const getMark = async (key) => (await get1L(key)) || null;
const setMark = (key, p) => (p ? setLocal({ [key]: p }) : delLocal(key));

// Vermerk in session + local (übersteht Neuladen, #269, #322, #372): session geht vor; local zuletzt geschrieben, zuerst gelöscht
function dualMark(key, safeLocal = false) {
  const get = async () => (await get1S(key)) || (await getMark(key));
  const set = async (val, also = {}) => {
    if (!val) {
      await setMark(key, null);
      return removeSession(key);
    }
    await setSession({ ...also, [key]: val });
    const p = setMark(key, val);
    if (!safeLocal) return p;
    await p.catch(async (e) => {
      warn(`${key} nur in storage.session vermerkt`, e);
      await delLocal(key).catch(noop);
    });
  };
  return [get, set];
}

// Merkt im Vermerk (unter key), dass Eintrag i scheiterte (#148)
const markFailed = (get, set, key = 'failed') => async (i, e) => {
  const p = await get();
  if (p) await set({ ...p, [key]: [...(p[key] || []), { i, url: e.url }] });
};
const goneIn = (failed, list) => (failed || []).filter((f) => list[f.i]?.url === f.url).map((f) => f.i);

// Zahl gescheiterter Tabs je Workspace für die Plakette (#304); backupGen verwirft überholte Leseergebnisse
let failedCache = null;
let backupGen = 0;
const countFailed = (backup) => new Map(Object.entries(backup || {}).map(([id, b]) => [id, b?.failed?.length || 0]));
async function failedCounts() {
  if (failedCache?.gen === backupGen) return failedCache.counts;
  const gen = backupGen;
  const counts = countFailed((await getBackup()).backup);
  if (gen === backupGen) failedCache = { gen, counts };
  return counts;
}

async function setLocal(items) {
  const withBackup = 'backup' in items;
  if (withBackup) items = { ...items, hasLater: Object.values(items.backup || {}).some((b) => b?.later?.length > 0) }; // #349
  const gen = withBackup && ++backupGen;
  await chrome.storage.local.set(items);
  syncKept('local', items);
  if (withBackup && gen === backupGen) failedCache = { gen: ++backupGen, counts: countFailed(items.backup) };
  if ('workspaces' in items) stashTitleChanged();
}

async function getBackup() {
  const { backup = {}, backupPinned = [], pinnedLater = [] } = await getL(['backup', 'backupPinned', 'pinnedLater']);
  return { backup, backupPinned, pinnedLater };
}

// ---------------------------------------------------------------- Ablauf

let queue = Promise.resolve();
function serial(fn) {
  const p = queue.then(() => fn());
  queue = p.catch((e) => console.error('[workspaces]', e));
  return p;
}

// Aktionen (Popup, Kürzel, Menü): ausstehenden Abgleich vorziehen (#379), danach stummschalten
let userActions = 0;
let nextMuteHint;
const setMuteHint = (hint) => (nextMuteHint = nextMuteHint === undefined ? hint : null);
function userAction(fn) {
  userActions++;
  return serial(async () => {
    if (takeDue('reconcile') || (await get1S('entriesUntil')) === undefined) await reconcile();
    nextMuteHint = undefined;
    try {
      return await fn();
    } finally {
      const hint = nextMuteHint ?? null;
      nextMuteHint = undefined;
      await syncMute(hint);
    }
  });
}

// Wie userAction, antwortet aber schon bei shown() (#297)
function userActionShown(fn) {
  let shown;
  const early = new Promise((resolve) => (shown = resolve));
  return Promise.race([early, userAction(() => fn(shown))]);
}

// Debounce mit Höchstfrist maxMs; takeDue() zieht geplante Läufe vor (#379)
const timers = {};
const due = {};
function debounce(name, ms, fn, maxMs = Infinity) {
  due[name] = Math.min(due[name] ?? Infinity, Date.now() + maxMs);
  clearTimeout(timers[name]);
  const id = setTimeout(() => serial(() => timers[name] === id && takeDue(name) && fn()), Math.max(0, Math.min(ms, due[name] - Date.now())));
  timers[name] = id;
}
function takeDue(name) {
  if (due[name] === undefined) return false;
  clearTimeout(timers[name]);
  delete due[name];
  return true;
}
const scheduleReconcile = () => debounce('reconcile', 800, reconcile);

// ---------------------------------------------------------------- Fenster erkennen

const urlOf = (t) => t.url || t.pendingUrl;
const stashUrl = (ws, shown = false) => `${STASH_PAGE}${shown ? `?${SHOWN}` : ''}#${ws}`;
const isStashTab = (t) => (urlOf(t) || '').startsWith(STASH_PAGE);
const isNewTab = (t) => /^chrome:\/\/(newtab|new-tab-page)\//.test(urlOf(t) || '');
const stashTabOf = (win) => (win.tabs || []).find(isStashTab);
const stashWsOf = (win) => {
  const t = stashTabOf(win);
  return t ? urlOf(t).split('#')[1] || null : null;
};
const normalWindows = () => chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });

async function scan() {
  const stash = new Map();
  const mains = [];
  const dups = [];
  for (const w of await normalWindows()) {
    if (w.incognito !== INCOGNITO) continue; // normale und Inkognito-Instanz getrennt
    const ws = stashWsOf(w);
    if (!ws) mains.push(w);
    else if (stash.has(ws)) dups.push(w);
    else stash.set(ws, w);
  }
  return { stash, mains, dups };
}

// Nicht angeheftete Tabs ohne Ablage-Seite (Helium ab 0.22 teilt angeheftete Tabs, #265)
const movableTabsOf = (win) => win.tabs.filter((t) => !t.pinned && !isStashTab(t));
const stashTabsOf = movableTabsOf;
const tabIdsOf = (win) => movableTabsOf(win).map((t) => t.id);
const pinCount = (tabs) => tabs.filter((t) => t.pinned).length;
const windowsOf = (wsId, s, stash, mains) => ({ sw: stash.get(wsId), showing: mains.filter((w) => s.windowWs[w.id] === wsId) });
const tabsOfWins = (sw, showing) => [...showing.flatMap(movableTabsOf), ...(sw ? stashTabsOf(sw) : [])];
const winEntry = (w, ws) => ({ id: w.id, ws, urls: movableTabsOf(w).map(urlOf) });
const stashEntry = (ws, w) => ({ ws, tabs: tabIdsOf(w) });

// ---------------------------------------------------------------- Tabs & Fenster bewegen

const tabsOf = (windowId) => chrome.tabs.query({ windowId });
const getTab = (id) => chrome.tabs.get(id).catch(() => null);
const getWin = (id, populate = false) => chrome.windows.get(id, { populate }).catch(() => null);
const groupsMap = async (q = {}) => new Map((await chrome.tabGroups.query(q)).map((g) => [g.id, g]));
const activate = (id) => chrome.tabs.update(id, { active: true });
const focusWin = (id) => chrome.windows.update(id, { focused: true }).catch(noop);
const minimize = (id) => chrome.windows.update(id, { state: 'minimized' }).catch(noop);
const createStashTab = (windowId, ws, index = 0) => chrome.tabs.create({ windowId, url: stashUrl(ws), index, active: true });
const removeTabs = (tabs) => (tabs.length ? chrome.tabs.remove(tabs.map((t) => t.id)).catch(noop) : Promise.resolve());

// Verschiebt Tabs in Reihenfolge an startIndex (-1 = Ende), Gruppen als Ganzes
async function moveOrdered(tabs, windowId, startIndex = -1) {
  const sorted = [...tabs].sort((a, b) => a.index - b.index);
  const doneGroups = new Set();
  let seg = [];
  let at = startIndex;
  const step = (n) => at >= 0 && (at += n);
  const flush = async () => {
    if (!seg.length) return;
    await chrome.tabs.move(seg, { windowId, index: at });
    step(seg.length);
    seg = [];
  };
  for (const t of sorted) {
    if (!inGroup(t)) seg.push(t.id);
    else if (!doneGroups.has(t.groupId)) {
      await flush();
      doneGroups.add(t.groupId);
      await chrome.tabGroups.move(t.groupId, { windowId, index: at });
      step(sorted.filter((x) => x.groupId === t.groupId).length);
    }
  }
  await flush();
  return sorted.map((t) => t.id);
}

// Wiederholt bei „Tabs cannot be edited right now“ (Tab wird gezogen)
const BUSY = /cannot be edited right now/i;
async function whenIdle(fn, tries = 15) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries || !BUSY.test(err?.message || '')) throw err;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

const GONE = /no window with id/i;
const closeWin = (id, onFail) =>
  whenIdle(() => chrome.windows.remove(id)).catch(async (err) => {
    if (GONE.test(err?.message || '')) return;
    await onFail?.();
    throw err;
  });

const inGroup = (t) => typeof t.groupId === 'number' && t.groupId >= 0;
const groupProps = (e) => ({ title: e.gt || '', color: e.gc || 'grey', collapsed: !!e.gx });
const openTab = (props) => whenIdle(() => chrome.tabs.create({ active: false, ...props }));

// Fasst Tabs in bestehende groupId oder eine neue Gruppe (e: Sicherungseintrag oder { title, color, collapsed })
async function groupEntry(tabIds, windowId, e, groupId = null) {
  if (groupId !== null) return whenIdle(() => chrome.tabs.group({ groupId, tabIds }));
  const gid = await whenIdle(() => chrome.tabs.group({ tabIds, createProperties: { windowId } }));
  await whenIdle(() => chrome.tabGroups.update(gid, 'color' in e ? e : groupProps(e)));
  return gid;
}

// Hebt Gruppen vor dem Schließen auf (#218); Ergebnis stellt sie bei Fehler wieder her
async function ungroupAll(w, before = noop) {
  const tabs = w.tabs.filter((t) => t.groupId >= 0);
  if (!tabs.length) return noop;
  try {
    const groups = (await chrome.tabGroups.query({ windowId: w.id })).map((g) => ({
      title: g.title,
      color: g.color,
      collapsed: g.collapsed,
      tabIds: tabs.filter((t) => t.groupId === g.id).map((t) => t.id),
    }));
    await before(groups);
    await whenIdle(() => chrome.tabs.ungroup(tabs.map((t) => t.id)));
    return () => regroup(w.id, groups);
  } catch (err) {
    warn('Gruppen vor dem Schließen', err);
    return noop;
  }
}
async function regroup(windowId, groups) {
  for (const { tabIds, ...props } of groups) {
    if (tabIds.length) await groupEntry(tabIds, windowId, props).catch((err) => warn('Gruppe wieder anlegen', props.title, err));
  }
}

// ---------------------------------------------------------------- Hilfen

function groupBy(list, key, val = (x) => x) {
  const m = new Map();
  for (const x of list) {
    const k = key(x);
    if (k === null) continue;
    let a = m.get(k);
    if (!a) m.set(k, (a = []));
    a.push(val(x));
  }
  return m;
}
function pairUp(pairs, key, val) {
  const out = new Map();
  const taken = new Set();
  for (const p of pairs) {
    const [k, v] = [key(p), val(p)];
    if (out.has(k) || taken.has(v)) continue;
    out.set(k, v);
    taken.add(v);
  }
  return out;
}
const tally = (list, key = (x) => x) => list.reduce((m, x) => m.set(key(x), (m.get(key(x)) || 0) + 1), new Map());
function bagOf(list, key = (x) => x) {
  const m = tally(list, key);
  return (k) => {
    const n = m.get(k) || 0;
    if (n <= 0) return false;
    m.set(k, n - 1);
    return true;
  };
}
const missingIn = (list, have, key = (e) => e.url) => {
  const take = bagOf(have, key);
  return list.filter((e) => !take(key(e)));
};
const countHits = (list, have, key = (e) => e.url) => {
  const take = bagOf(have, key);
  let n = 0;
  for (const e of list) if (take(key(e))) n++;
  return n;
};
