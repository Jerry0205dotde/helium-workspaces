// Hintergrundlogik, Grundlagen: Speicher, Ablauf, Fenster erkennen, Tabs bewegen

const STASH_PAGE = chrome.runtime.getURL('stash.html');
// Ablage-Seite mit ?shown#<id>: Titel ohne Schlüssel, das KWin-Skript versteckt sie nicht (stash.js)
const SHOWN = 'shown';
const COLORS = ['#3b82f6', '#ef4444', '#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6', '#64748b'];

let switching = 0; // > 0, solange wir selbst Tabs verschieben
const ownTabs = new Set(); // dabei angelegte Tabs, für dropStartCopies

// Führt fn aus, während die Tab-Ereignisse die eigenen Änderungen übergehen. thenSnapshot: Der
// Aufrufer ruft danach snapshot() und movedSaved() auf (#345)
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
const get1 = async (area, key) => (await chrome.storage[area].get(key))[key];

// read: workspaces und lastWs, schon mit anderem aus storage.local gelesen (snapshot)
async function getConfig(read) {
  let { workspaces, lastWs } = read ?? (await chrome.storage.local.get(['workspaces', 'lastWs']));
  if (!Array.isArray(workspaces) || !workspaces.length) {
    workspaces = [{ id: newId(), name: tr('defaultWorkspace'), color: COLORS[0], emoji: '' }];
    await chrome.storage.local.set({ workspaces });
    stashTitleChanged();
  }
  if (!workspaces.some((w) => w.id === lastWs)) lastWs = workspaces[0].id;
  return { workspaces, lastWs };
}

// Geräteeigener Schlüssel im Titel der Ablage-Fenster (stash.js). Das KWin-Skript versteckt nur
// Fenster mit diesem Schlüssel.
async function ensureToken() {
  let token = await get1('local', 'token');
  if (!token) {
    token = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
    await chrome.storage.local.set({ token });
    stashTitleChanged();
  }
  return token;
}

// Die Ablage-Seiten bauen ihren Titel aus workspaces und token und lesen beide auf eine leere
// Nachricht neu, statt bei jedem Schreiben über storage.onChanged geweckt zu werden (#388)
let stashTitle;
const stashTitleChanged = () => (stashTitle ??= new BroadcastChannel(STASH_TITLE)).postMessage(0);

// native-host.sh trägt den Schlüssel in kwinrc ein, schreibt die Sicherungen und repariert das
// KWin-Skript. Nach einem Fehlschlag wartet der Worker-Start KEY_RETRY ab (#350), das Popup nicht.
// Ergibt true (Host antwortet), false (unbekannt) oder undefined; nativeHost merkt es (#357).
const NATIVE_HOST = 'helium_workspaces';
const KEY_RETRY = 10 * 60000;
const KWIN_SWAP_MIN = '0.3.86'; // ab hier tauscht das KWin-Skript Fenster unter Wayland (#306)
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
      const { keyDelivered, keyFailedAt } = await chrome.storage.session.get(['keyDelivered', 'keyFailedAt']);
      if (keyDelivered !== token) {
        if (!deliverNow && Date.now() - keyFailedAt < KEY_RETRY) return undefined;
        const r = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { key: token });
        if (r?.ok) {
          await chrome.storage.session.set({ keyDelivered: token });
          await updateKwinSwap(r);
        } else {
          console.warn('[workspaces] Schlüssel nicht eingetragen', r);
          await chrome.storage.session.set({ keyFailedAt: Date.now() });
        }
      }
      await noteNativeHost(true);
      return true;
    } catch (e) {
      console.debug('[workspaces] Kein Host für den Schlüssel', e);
      if (!/native messaging host not found/i.test(e?.message)) return undefined;
      await noteNativeHost(false).catch(() => {});
      return false;
    } finally {
      delivering = null;
      deliverNow = false;
    }
  })());
}

// Antwortet der Host zum ersten Mal, startet damit auch die automatische Sicherung
async function noteNativeHost(on) {
  if ((await get1('local', 'nativeHost')) === on) return;
  await chrome.storage.local.set({ nativeHost: on });
  await scheduleAutoBackup();
}

// Hinweis im Popup, wenn das KWin-Skript die Ablagen nicht verstecken kann (#353): erst repariert
// native-host.sh (höchstens alle REPAIR_RETRY), dann { problem }, sonst null. onStart: beim Start.
const REPAIR_RETRY = 10 * 60000;
async function kwinStatus(onStart = false) {
  const token = await serial(ensureToken);
  const host = await deliverKey(token, onStart);
  if (host === false || (onStart && host !== true)) return null;
  const version = chrome.runtime.getManifest().version;
  const status = await askHost({ status: true, profile: token });
  if (!status) return null;
  let r = status;
  await updateKwinSwap(status); // auch wenn die Reparatur scheitert (#306)
  if (kwinProblem(r, version) && Date.now() - ((await get1('session', 'repairFailedAt')) || 0) >= REPAIR_RETRY) {
    const fixed = await askHost({ repair: true, profile: token, version });
    if (fixed) r = fixed;
    if (!fixed || kwinProblem(r, version)) await chrome.storage.session.set({ repairFailedAt: Date.now() });
  }
  if (r !== status) await updateKwinSwap(r);
  const problem = kwinProblem(r, version);
  if (problem === 'keyUnknown') return { problem, token };
  if (problem === 'outdated') return { problem, installed: r.version, version };
  return problem && { problem };
}

// Antwort von native-host.sh, null ohne Host, bei einem Fehler oder einer Absage
async function askHost(msg) {
  try {
    const r = await chrome.runtime.sendNativeMessage(NATIVE_HOST, msg);
    return r?.ok ? r : null;
  } catch (e) {
    console.debug('[workspaces] Keine Antwort von native-host.sh', e);
    return null;
  }
}

function kwinProblem(r, version) {
  if (r.loaded === false) return 'notLoaded';
  if (r.keyKnown === false) return 'keyUnknown';
  return typeof r.version === 'string' && olderVersion(r.version, version) ? 'outdated' : null;
}

// a < b, Versionen mit bis zu vier Stellen wie in manifest.json
function olderVersion(a, b) {
  const [pa, pb] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 4; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0);
  return false;
}

async function saveWorkspaces(workspaces) {
  await chrome.storage.local.set({ workspaces });
  stashTitleChanged();
  await buildMenus();
}

// Ein Wert aus dem Speicher, den häufige Ereignisse brauchen, im Service Worker gehalten (#349):
// beim ersten Bedarf gelesen, danach von jedem nachgeführt, der ihn schreibt. Was get liest,
// während jemand speichert oder löscht, gilt danach nicht mehr.
function kept(load) {
  let value;
  let known = false;
  let gen = 0;
  let loading = null;
  const reset = (v, k) => {
    gen++;
    [value, known, loading] = [v, k, null];
  };
  return {
    async get() {
      if (known) return value;
      const g = gen;
      const p = (loading ??= load());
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
}

// Gehaltene Werte aus storage.session bzw. storage.local: je Gruppe Schlüssel → Normalform.
// setSession, removeSession und setLocal führen sie nach dem Speichern nach.
const asObj = (v) => ({ ...(v || {}) });
const asArr = (v) => [...(v || [])];
const keptGroup = (area, norm) => {
  const k = kept(async () => {
    const r = await chrome.storage[area].get(Object.keys(norm));
    return Object.fromEntries(Object.entries(norm).map(([key, f]) => [key, f(r[key])]));
  });
  return Object.assign(k, { area, norm });
};
// Laufzeitzustand (übersteht Neustarts des Service Workers, nicht des Browsers). prevWs: je
// Hauptfenster der vorher gezeigte Workspace; swappedTo: altes Hauptfenster → Fenster, das es nach
// einem Fenstertausch ersetzt
const SESS_KEYS = ['windowWs', 'prevWs', 'lastTab', 'tabOrigin', 'swappedTo'];
const sessKept = keptGroup('session', Object.fromEntries(SESS_KEYS.map((k) => [k, asObj])));
const stashMetaKept = keptGroup('local', { stashWins: asObj, backupWindows: asArr });
const muteKept = keptGroup('local', { muteStash: (v) => !!v, stashMuted: asArr });
const flagKept = (key, f = (v) => !!v) => {
  const g = keptGroup('session', { [key]: f });
  return Object.assign(Object.create(g), { get: async () => (await g.get())[key], set: (v) => g.set({ [key]: v }), group: g });
};
const kwinSwapKept = flagKept('kwinSwap');
const kwinSwapDisabledKept = flagKept('kwinSwapDisabled');
const keepShownKept = flagKept('keepShown', (v) => v ?? null);
const KEPT = [sessKept, stashMetaKept, muteKept, kwinSwapKept.group, kwinSwapDisabledKept.group, keepShownKept.group];

// read: SESS_KEYS, schon mit anderem aus storage.session gelesen (snapshot). Eine Kopie.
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
    const touched = Object.keys(k.norm).filter((key) => (items && key in items) || removed.includes(key));
    if (!touched.length) continue;
    const cur = k.peek();
    // Ein einzelner Wert gilt nach dem Schreiben als bekannt, eine Gruppe nur, wenn schon gelesen
    if (!cur && Object.keys(k.norm).length > 1) k.clear();
    else k.set({ ...cur, ...Object.fromEntries(touched.map((key) => [key, k.norm[key](items && key in items ? items[key] : undefined)])) });
  }
}
const syncLocalCache = (items, removed) => syncKept('local', items, removed);

async function setSession(items) {
  await chrome.storage.session.set(items);
  syncKept('session', items);
  if ('windowWs' in items) windowWsSaved(items.windowWs);
}

async function removeSession(keys) {
  await chrome.storage.session.remove(keys);
  syncKept('session', null, [].concat(keys));
}

// Fenster, die die Erweiterung selbst anlegt (Ablagen), brauchen keinen Abgleich (#349).
// windows.onCreated kommt vor oder nach der Antwort von windows.create.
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

// storage.session hat eine feste Größe (10 MB, vor Chrome 112 nur 1 MB). Ist sie voll, scheitert
// jedes Speichern des Laufzeitzustands. Bei 1 MB zeigt das Popup einen Hinweis, ab 98 % warnen
// Popup und Plakette.
const SESSION_ROOMY = 10 * 1024 * 1024;
const SESSION_FULL = 0.98;
let sessionFull = false;

async function sessionUsage() {
  const area = chrome.storage.session;
  const quota = area.QUOTA_BYTES || SESSION_ROOMY;
  let used;
  try {
    used = await area.getBytesInUse(null);
  } catch {
    // Ohne getBytesInUse wie Chromium schätzen: Schlüssel, Wert als JSON und etwa 64 Byte je Eintrag
    used = Object.entries(await area.get(null)).reduce((n, [k, v]) => n + k.length + JSON.stringify(v).length + 64, 0);
  }
  const full = used >= quota * SESSION_FULL;
  if (full !== sessionFull) {
    sessionFull = full;
    await updateAllIcons();
  }
  return { used, quota, tight: quota < SESSION_ROOMY, full };
}
const checkSession = () => sessionUsage().catch((e) => console.warn('[workspaces] Speicher messen', e));

// Gesicherte Tabs eines Workspace: gezeigte, die der Ablage, die zurückgestellten (keepLater)
const savedOf = (b) => [...(b?.shown || []), ...(b?.stash || []), ...(b?.later || [])];

// Vermerke begonnener Aktionen, gebündelt in einem Zugriff je Speicher (#305)
const LOCAL_MARKS = ['pendingSwitch', 'pendingStash', 'pendingMove', 'pendingDelete', 'pendingFeed', 'discarding', 'pendingStart'];
const SESSION_MARKS = ['pendingSwitch', 'pendingRetry', 'pendingStart'];
async function getMarks() {
  const [local, session] = await Promise.all([chrome.storage.local.get(LOCAL_MARKS), chrome.storage.session.get(SESSION_MARKS)]);
  return { local, session };
}
// Ein Vermerk hält eine Aktion auf, die den Bestand sichert oder ändert
const busyMarks = ({ local, session }) =>
  !!(session.pendingSwitch || local.pendingSwitch || local.pendingStash || local.pendingMove || local.pendingDelete || local.pendingFeed || session.pendingStart || local.pendingStart);

// Vermerke begonnener Aktionen in storage.local überstehen auch ein Neuladen der Erweiterung
// (onStartup verwirft sie). Solange einer steht, sichert snapshot() nichts; die resume*-
// Funktionen schließen die Aktion anhand der vorhandenen Fenster ab.
const getMark = async (key) => (await get1('local', key)) || null;
const setMark = (key, p) => (p ? chrome.storage.local.set({ [key]: p }) : chrome.storage.local.remove(key));
// Merkt im Vermerk (unter key), dass Eintrag i (e) nicht angelegt werden konnte (#148)
const markFailed = (get, set, key = 'failed') => async (i, e) => {
  const p = await get();
  if (p) await set({ ...p, [key]: [...(p[key] || []), { i, url: e.url }] });
};
// Indizes der gescheiterten Einträge, die noch an ihrer Stelle in list stehen
const goneIn = (failed, list) => (failed || []).filter((f) => list[f.i]?.url === f.url).map((f) => f.i);

// Zahl der gescheiterten Tabs je Workspace für die Plakette. Die Sicherung wird nur nach dem
// Start gelesen, danach übernimmt setLocal die Zahlen (#304). backupGen steigt vor und nach
// jedem Speichern: failedCounts verwirft, was es um ein Speichern herum gelesen hat.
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
  // hasLater: für reconcileDue, ohne die ganze Sicherung zu lesen (#349)
  if (withBackup) items = { ...items, hasLater: Object.values(items.backup || {}).some((b) => b?.later?.length > 0) };
  const gen = withBackup && ++backupGen;
  await chrome.storage.local.set(items);
  syncLocalCache(items);
  if (!withBackup) return;
  if (gen === backupGen) failedCache = { gen: ++backupGen, counts: countFailed(items.backup) };
  if ('workspaces' in items) stashTitleChanged();
}

async function getBackup() {
  const { backup, backupPinned, pinnedLater } = await chrome.storage.local.get(['backup', 'backupPinned', 'pinnedLater']);
  return { backup: backup || {}, backupPinned: backupPinned || [], pinnedLater: pinnedLater || [] };
}

// ---------------------------------------------------------------- Ablauf

// Alle Änderungen laufen nacheinander, damit sich nichts überschneidet.
let queue = Promise.resolve();
function serial(fn) {
  const p = queue.then(() => fn());
  queue = p.catch((e) => console.error('[workspaces]', e));
  return p;
}

// Für Aktionen (Popup, Tastenkürzel, Menü): Bis zum ersten Abgleich nach Start oder Neuladen ist
// storage.session leer, und ein neues Fenster ordnet erst der geplante Abgleich zu (#379): ihn
// vorziehen. userActions zählt die eingereihten Aktionen für keySwitch (#300).
// nextMuteHint: was ein Wechsel umschaltet ({ toMute, toUnmute }), damit syncMute() nicht alle
// Fenster durchsucht. undefined: nichts vermerkt; null: voller Lauf
let userActions = 0;
let nextMuteHint;
const setMuteHint = (hint) => (nextMuteHint = nextMuteHint === undefined ? hint : null);
function userAction(fn) {
  userActions++;
  return serial(async () => {
    if (takeDue('reconcile') || (await get1('session', 'entriesUntil')) === undefined) await reconcile();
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

// Wie userAction, die Antwort kommt aber schon, wenn fn shown() aufruft: Das Popup schließt,
// sobald der Wechsel zu sehen ist (#297).
function userActionShown(fn) {
  let shown;
  const early = new Promise((resolve) => (shown = resolve));
  return Promise.race([early, userAction(() => fn(shown))]);
}

// Fasst Ereignisse zusammen, führt aber spätestens maxMs nach dem ersten Aufruf aus. Ein Lauf
// steht aus (due), bis er in serial() an der Reihe ist: takeDue kann ihn dann noch vorziehen (#379).
const timers = {};
const due = {};
function debounce(name, ms, fn, maxMs = Infinity) {
  due[name] = Math.min(due[name] ?? Infinity, Date.now() + maxMs);
  clearTimeout(timers[name]);
  const id = setTimeout(() => serial(() => timers[name] === id && takeDue(name) && fn()), Math.max(0, Math.min(ms, due[name] - Date.now())));
  timers[name] = id;
}

// Nimmt einen geplanten Lauf aus dem Zeitplan, damit der Aufrufer ihn selbst ausführt
function takeDue(name) {
  if (due[name] === undefined) return false;
  clearTimeout(timers[name]);
  delete due[name];
  return true;
}

const scheduleReconcile = () => debounce('reconcile', 800, reconcile);

// ---------------------------------------------------------------- Fenster erkennen

const urlOf = (t) => t.url || t.pendingUrl;
const isStashTab = (t) => (urlOf(t) || '').startsWith(STASH_PAGE);
const isNewTab = (t) => /^chrome:\/\/(newtab|new-tab-page)\//.test(urlOf(t) || '');
const stashWsOf = (win) => {
  const t = (win.tabs || []).find(isStashTab);
  return t ? urlOf(t).split('#')[1] || null : null;
};

async function scan() {
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  const stash = new Map();
  const mains = [];
  const dups = [];
  // Die normale und die Inkognito-Instanz (incognito.js) führen je nur ihre eigenen Fenster
  for (const w of wins.filter((x) => x.incognito === INCOGNITO)) {
    const ws = stashWsOf(w);
    if (!ws) mains.push(w);
    else if (stash.has(ws)) dups.push(w);
    else stash.set(ws, w);
  }
  return { stash, mains, dups };
}

// Die Tabs eines Workspace: weder angeheftet noch die Ablage-Seite. Die ist nicht angeheftet, weil
// Helium ab 0.22 angeheftete Tabs mit allen Fenstern teilt; es legt sie auch in jede Ablage (#265).
const movableTabsOf = (win) => win.tabs.filter((t) => !t.pinned && !isStashTab(t));
const stashTabsOf = movableTabsOf;
const tabIdsOf = (win) => movableTabsOf(win).map((t) => t.id);

// Ablage (sw) und Hauptfenster (showing), in denen die Tabs von wsId gerade liegen
const windowsOf = (wsId, s, stash, mains) => ({ sw: stash.get(wsId), showing: mains.filter((w) => s.windowWs[w.id] === wsId) });

// ---------------------------------------------------------------- Tabs bewegen

// Verschiebt Tabs in ihrer Reihenfolge an startIndex (-1 = ans Ende) von windowId, Gruppen als
// Ganzes (Titel und Farbe bleiben). Gibt die Tab-IDs zurück.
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

// Während ein Tab gezogen wird, lehnt der Browser Änderungen ab („Tabs cannot be edited right
// now“): etwa drei Sekunden lang wiederholen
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

const GONE = /no window with id/i; // ein Fenster, das es nicht mehr gibt
const ignoreGone = (err) => {
  if (!GONE.test(err?.message || '')) throw err;
};

// Hebt die Gruppen in w vor dem Schließen auf, sonst behielte Chromium sie als gespeicherte (#218).
// before bekommt sie vorher (für ein Ende des Workers). Ergebnis: eine Funktion, die sie wieder anlegt.
async function ungroupAll(w, before = async () => {}) {
  const tabs = w.tabs.filter((t) => t.groupId >= 0);
  const none = async () => {};
  if (!tabs.length) return none;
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
    console.warn('[workspaces] Gruppen vor dem Schließen', err);
    return none;
  }
}

async function regroup(windowId, groups) {
  for (const { tabIds, ...props } of groups) {
    if (!tabIds.length) continue;
    try {
      const gid = await whenIdle(() => chrome.tabs.group({ tabIds, createProperties: { windowId } }));
      await whenIdle(() => chrome.tabGroups.update(gid, props));
    } catch (err) {
      console.warn('[workspaces] Gruppe wieder anlegen', props.title, err);
    }
  }
}

const inGroup = (t) => typeof t.groupId === 'number' && t.groupId >= 0;
const groupProps = (e) => ({ title: e.gt || '', color: e.gc || 'grey', collapsed: !!e.gx });

// Legt einen Tab im Hintergrund an, solange der Browser wegen Ziehens ablehnt erneut
const openTab = (props) => whenIdle(() => chrome.tabs.create({ active: false, ...props }));

// ---------------------------------------------------------------- Hilfen

// Zählt Werte: tally(list, key) → Map key → Anzahl
// Gruppiert list nach key (null: ohne Gruppe) als Map Schlüssel → [val]
function groupBy(list, key, val = (x) => x) {
  const m = new Map();
  for (const x of list) {
    const k = key(x);
    if (k === null) continue;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(val(x));
  }
  return m;
}
// Vergibt Paare der Reihe nach (bestes zuerst), jede Seite höchstens einmal: Map key → val
function pairUp(pairs, key, val) {
  const out = new Map();
  const taken = new Set();
  for (const p of pairs) {
    if (out.has(key(p)) || taken.has(val(p))) continue;
    out.set(key(p), val(p));
    taken.add(val(p));
  }
  return out;
}
const tally = (list, key = (x) => x) => list.reduce((m, x) => m.set(key(x), (m.get(key(x)) || 0) + 1), new Map());

// Einträge aus list, deren URL in have nicht (oft genug) vorkommt
function missingIn(list, have) {
  const n = tally(have, (e) => e.url);
  return list.filter((e) => {
    const k = n.get(e.url) || 0;
    n.set(e.url, k - 1);
    return k <= 0;
  });
}
