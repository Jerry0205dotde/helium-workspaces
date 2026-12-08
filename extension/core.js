// Hintergrundlogik, Grundlagen: Speicher, Ablauf, Fenster erkennen, Tabs bewegen

const STASH_PAGE = chrome.runtime.getURL('stash.html');
// Ablage-Seite mit ?shown#<id>: Titel ohne Schlüssel, das KWin-Skript versteckt sie nicht (stash.js)
const SHOWN = 'shown';
const COLORS = ['#3b82f6', '#ef4444', '#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6', '#64748b'];

let switching = 0; // > 0, solange wir selbst Tabs verschieben
// Dabei selbst angelegte Tabs; dropStartCopies merkt sie sich als nicht wiederhergestellt
const ownTabs = new Set();

// Führt fn aus, während die Tab-Ereignisse die eigenen Änderungen übergehen. thenSnapshot: Der
// Aufrufer ruft danach snapshot() und movedSaved() auf, die das Abbild ohnehin auffrischen (#345)
async function moving(fn, thenSnapshot = false) {
  if (!switching) movingWinChanges.clear();
  switching++;
  try {
    return await fn();
  } finally {
    switching--;
    if (!switching && changedMoving && !thenSnapshot) {
      changedMoving = false;
      movingWinChanges.clear();
      snapshotSoon();
    }
  }
}

// ---------------------------------------------------------------- Speicher

function newId() {
  return Math.random().toString(36).slice(2, 10);
}

// read: workspaces und lastWs, schon mit anderem aus storage.local gelesen (snapshot)
async function getConfig(read) {
  let { workspaces, lastWs } = read ?? (await chrome.storage.local.get(['workspaces', 'lastWs']));
  if (!Array.isArray(workspaces) || workspaces.length === 0) {
    workspaces = [{ id: newId(), name: tr('defaultWorkspace'), color: COLORS[0], emoji: '' }];
    await chrome.storage.local.set({ workspaces });
    stashTitleChanged();
  }
  if (!workspaces.some((w) => w.id === lastWs)) lastWs = workspaces[0].id;
  return { workspaces, lastWs };
}

// Geräteeigener Schlüssel im Titel der Ablage-Fenster (stash.js). Das KWin-Skript
// versteckt nur Fenster mit diesem Schlüssel, install.sh trägt ihn in kwinrc ein.
async function ensureToken() {
  let { token } = await chrome.storage.local.get('token');
  if (!token) {
    token = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
    await chrome.storage.local.set({ token });
    stashTitleChanged();
  }
  return token;
}

// Die Ablage-Seiten (stash.js) bauen ihren Titel aus workspaces und token. Ändert sich einer
// davon, bekommen sie eine leere Nachricht und lesen beide neu. storage.onChanged schickte jeder
// Seite bei jedem Schreiben alten und neuen Wert, etwa die ganze Sicherung, und weckte sie bei
// jedem Tab-Klick (#388).
let stashTitle;
function stashTitleChanged() {
  (stashTitle ??= new BroadcastChannel(STASH_TITLE)).postMessage(0);
}

// install.sh meldet native-host.sh unter diesem Namen als Native-Messaging-Host an. Er schreibt
// auch die automatischen Sicherungen (autobackup.js). Ihm schickt die Erweiterung ihren
// Schlüssel, und er trägt ihn in kwinrc ein, falls er dort fehlt. Das klappt einmal je
// Browsersitzung; bis dahin versucht sie es bei jedem Start des Service
// Workers und jedem Öffnen des Popups. Ohne angemeldeten Host (install.sh noch nicht
// ausgeführt, anderer Browser) bleibt der Weg über die Seite Exportieren / Importieren und
// install.sh <Schlüssel>.
// Scheitert install.sh (ok: false), etwa ohne KWin per D-Bus, wartet der Start des Service
// Workers (onStart) KEY_RETRY ab. Er startet oft, nach jeder Ruhe beim nächsten Ereignis, und jeder
// Versuch startet bash, native-host.sh und install.sh (#350). Das Popup versucht es sofort, auch
// wenn es den Service Worker erst weckt und so in dessen Start fällt (deliverNow).
// Ergibt, ob der Host angemeldet ist: true, sobald er antwortet, false, wenn der Browser ihn
// nicht kennt, sonst undefined. nativeHost hält das letzte Ergebnis fest. Ohne Host zeigt das
// Popup keine Hinweise auf install.sh, etwa in der Erweiterung aus dem Chrome Web Store (#357).
const NATIVE_HOST = 'helium_workspaces';
const KEY_RETRY = 10 * 60000;
// Ab dieser Version tauscht das KWin-Skript Fenster unter Wayland ohne Flackern (#306)
const KWIN_SWAP_MIN = '0.3.86';
let delivering = null;
let deliverNow = false;

async function updateKwinSwap(r) {
  if (!r?.ok || (!('loaded' in r) && !('session' in r))) return;
  if (await kwinSwapDisabledKept.get()) return;
  const on =
    r.loaded === true &&
    r.keyKnown !== false &&
    typeof r.version === 'string' &&
    !olderVersion(r.version, KWIN_SWAP_MIN) &&
    r.session === 'wayland';
  if ((await kwinSwapKept.get()) !== on) await setSession({ kwinSwap: on });
}

function deliverKey(token, onStart = false) {
  if (!onStart) deliverNow = true;
  delivering ??= (async () => {
    try {
      const { keyDelivered, keyFailedAt } = await chrome.storage.session.get(['keyDelivered', 'keyFailedAt']);
      if (keyDelivered !== token) {
        // Ohne Kontakt zum Host bleibt nativeHost, wie es ist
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
  })();
  return delivering;
}

// Antwortet der Host zum ersten Mal, startet damit auch die automatische Sicherung (AUTO_DEFAULT)
async function noteNativeHost(on) {
  const { nativeHost } = await chrome.storage.local.get('nativeHost');
  if (nativeHost === on) return;
  await chrome.storage.local.set({ nativeHost: on });
  await scheduleAutoBackup();
}

// Für den Hinweis im Popup, wenn das KWin-Skript die Ablagen nicht verstecken kann (#353):
// 'notLoaded', 'keyUnknown' oder 'outdated' (installiertes KWin-Skript älter als die Erweiterung),
// sonst null. Erst nach dem Eintragen des Schlüssels, sonst wäre er unbekannt, während
// install.sh ihn gerade einträgt. Ohne Host oder mit einem älteren, der die Frage nicht
// kennt (er lehnt sie ab, weil der Schlüssel in profile steht, nicht in key), und wo der Host
// etwas nicht feststellen kann (null), bleibt es beim Schweigen.
// Stimmt etwas nicht, repariert native-host.sh es erst selbst (repair): Er holt das Release zur
// Version der Erweiterung oder richtet das KWin-Skript neu ein. Ein Hinweis bleibt nur, wenn
// auch das nicht hilft, höchstens alle REPAIR_RETRY ein neuer Versuch, denn er lädt dabei
// womöglich herunter.
// onStart: beim Browserstart, dann wie dort mit der Pause nach einem Fehlschlag (#350) und nur,
// wenn der Host antwortet.
const REPAIR_RETRY = 10 * 60000;
async function kwinStatus(onStart = false) {
  const token = await serial(ensureToken);
  const host = await deliverKey(token, onStart);
  if (host === false || (onStart && host !== true)) return null;
  const version = chrome.runtime.getManifest().version;
  const status = await askHost({ status: true, profile: token });
  if (!status) return null;
  let r = status;
  // Auch wenn die Reparatur unten scheitert: kwinSwap folgt dem gemeldeten Zustand (#306)
  await updateKwinSwap(status);
  if (kwinProblem(r, version)) {
    const { repairFailedAt = 0 } = await chrome.storage.session.get('repairFailedAt');
    if (Date.now() - repairFailedAt >= REPAIR_RETRY) {
      const fixed = await askHost({ repair: true, profile: token, version });
      if (fixed) r = fixed;
      if (!fixed || kwinProblem(r, version)) await chrome.storage.session.set({ repairFailedAt: Date.now() });
    }
  }
  // Nach einer Reparatur der neue Zustand (Antworten ohne loaded/session ändern nichts)
  if (r !== status) await updateKwinSwap(r);
  const problem = kwinProblem(r, version);
  if (!problem) return null;
  if (problem === 'keyUnknown') return { problem, token };
  if (problem === 'outdated') return { problem, installed: r.version, version };
  return { problem };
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
  if (typeof r.version === 'string' && olderVersion(r.version, version)) return 'outdated';
  return null;
}

// a < b, Versionen mit bis zu vier Stellen wie in manifest.json
function olderVersion(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0;
  }
  return false;
}

async function saveWorkspaces(workspaces) {
  await chrome.storage.local.set({ workspaces });
  stashTitleChanged();
  await buildMenus();
}

// Ein Wert aus dem Speicher, den häufige Ereignisse brauchen, im Service Worker gehalten statt
// je Ereignis gelesen (#349): beim ersten Bedarf nach dem Start gelesen, danach von jedem
// nachgeführt, der ihn schreibt (set, nachdem das Speichern gelang), oder über storage.onChanged.
// Was get liest, während jemand speichert oder löscht, gilt danach nicht mehr. Ein Schub von
// Ereignissen gleich nach dem Start liest ihn einmal.
function kept(load) {
  let value;
  let known = false;
  let gen = 0;
  let loading = null;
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
      value = v;
      known = true;
      return v;
    },
    set(v) {
      gen++;
      value = v;
      known = true;
      loading = null;
    },
    clear() {
      gen++;
      value = undefined;
      known = false;
      loading = null;
    },
    peek() {
      return known ? value : undefined;
    },
  };
}

// Laufzeitzustand (überlebt Neustarts des Service Workers, nicht des Browsers), im Speicher
// gehalten, damit Wechsel und Tab-Ereignisse ihn nicht je Aufruf neu lesen. Geschrieben über
// saveSess, setSession und removeSession. prevWs: je Hauptfenster der Workspace, den es vor dem
// jetzigen zeigte. swappedTo: altes Hauptfenster → Fenster, das es nach einem Fenstertausch ersetzt
const SESS_KEYS = ['windowWs', 'prevWs', 'lastTab', 'tabOrigin', 'swappedTo'];
const sessKept = kept(async () => {
  const s = await chrome.storage.session.get(SESS_KEYS);
  return {
    windowWs: s.windowWs || {},
    prevWs: s.prevWs || {},
    lastTab: s.lastTab || {},
    tabOrigin: s.tabOrigin || {},
    swappedTo: s.swappedTo || {},
  };
});

// read: SESS_KEYS, schon mit anderem aus storage.session gelesen (snapshot)
async function sess(read) {
  const s = read ?? (await sessKept.get());
  return {
    windowWs: { ...s.windowWs },
    prevWs: { ...s.prevWs },
    lastTab: { ...s.lastTab },
    tabOrigin: { ...s.tabOrigin },
    swappedTo: { ...s.swappedTo },
  };
}

async function saveSess(s) {
  await setSession(s);
}

// Metadaten der Ablagen und Hauptfenster, Ton-Optionen und KWin-Tauschfähigkeit im Speicher
// gehalten. setLocal, setSession und removeSession führen sie gleich nach dem Speichern nach
// (storage.onChanged kann in Chromium nach dem Ergebnis von set() eintreffen).
const stashMetaKept = kept(async () => {
  const { stashWins, backupWindows } = await chrome.storage.local.get(['stashWins', 'backupWindows']);
  return { stashWins: stashWins || {}, backupWindows: backupWindows || [] };
});
async function getStashMeta() {
  const m = await stashMetaKept.get();
  return { stashWins: { ...m.stashWins }, backupWindows: [...m.backupWindows] };
}
const muteKept = kept(async () => {
  const { muteStash, stashMuted } = await chrome.storage.local.get(['muteStash', 'stashMuted']);
  return { muteStash: !!muteStash, stashMuted: stashMuted || [] };
});
const kwinSwapKept = kept(async () => !!(await chrome.storage.session.get('kwinSwap')).kwinSwap);
const kwinSwapDisabledKept = kept(async () => !!(await chrome.storage.session.get('kwinSwapDisabled')).kwinSwapDisabled);
const keepShownKept = kept(async () => (await chrome.storage.session.get('keepShown')).keepShown ?? null);

function syncSessionCache(items, removed = []) {
  const has = (k) => !!(items && k in items);
  if (SESS_KEYS.some((k) => has(k) || removed.includes(k))) {
    const cur = sessKept.peek();
    if (cur) {
      const next = { ...cur };
      for (const k of SESS_KEYS) {
        if (has(k)) next[k] = { ...(items[k] || {}) };
        else if (removed.includes(k)) next[k] = {};
      }
      sessKept.set(next);
    } else sessKept.clear();
  }
  if (has('kwinSwap')) kwinSwapKept.set(!!items.kwinSwap);
  else if (removed.includes('kwinSwap')) kwinSwapKept.set(false);
  if (has('kwinSwapDisabled')) kwinSwapDisabledKept.set(!!items.kwinSwapDisabled);
  else if (removed.includes('kwinSwapDisabled')) kwinSwapDisabledKept.set(false);
  if (has('keepShown')) keepShownKept.set(items.keepShown ?? null);
  else if (removed.includes('keepShown')) keepShownKept.set(null);
}

function syncLocalCache(items, removed = []) {
  const has = (k) => !!(items && k in items);
  if (has('stashWins') || has('backupWindows') || removed.includes('stashWins') || removed.includes('backupWindows')) {
    const cur = stashMetaKept.peek();
    if (cur) {
      const next = { ...cur };
      if (has('stashWins')) next.stashWins = { ...(items.stashWins || {}) };
      else if (removed.includes('stashWins')) next.stashWins = {};
      if (has('backupWindows')) next.backupWindows = [...(items.backupWindows || [])];
      else if (removed.includes('backupWindows')) next.backupWindows = [];
      stashMetaKept.set(next);
    } else stashMetaKept.clear();
  }
  if (has('muteStash') || has('stashMuted') || removed.includes('muteStash') || removed.includes('stashMuted')) {
    const cur = muteKept.peek();
    if (cur) {
      const next = { ...cur };
      if (has('muteStash')) next.muteStash = !!items.muteStash;
      else if (removed.includes('muteStash')) next.muteStash = false;
      if (has('stashMuted')) next.stashMuted = [...(items.stashMuted || [])];
      else if (removed.includes('stashMuted')) next.stashMuted = [];
      muteKept.set(next);
    } else muteKept.clear();
  }
}

async function setSession(items) {
  await chrome.storage.session.set(items);
  syncSessionCache(items);
  if ('windowWs' in items) windowWsSaved(items.windowWs);
}

async function removeSession(keys) {
  await chrome.storage.session.remove(keys);
  syncSessionCache(null, Array.isArray(keys) ? keys : [keys]);
}

// Schreibt jemand anders als diese Helfer (etwa ein direkter Aufruf von chrome.storage), führt
// storage.onChanged die Caches nach. Unter Inkognito meldet incognito.js nur die Änderungen
// dieses Kontexts, nicht die des normalen Profils.
chrome.storage.onChanged.addListener((changes, area) => {
  const items = {};
  const removed = [];
  for (const [k, v] of Object.entries(changes)) {
    if ('newValue' in v && v.newValue !== undefined) items[k] = v.newValue;
    else removed.push(k);
  }
  if (area === 'session') syncSessionCache(items, removed);
  if (area === 'local') syncLocalCache(items, removed);
});

// Fenster, die die Erweiterung selbst anlegt (Ablagen in ensureStash), brauchen nicht den
// Abgleich wie ein neues Fenster (#349). windows.onCreated kommt vor oder nach der Antwort von
// windows.create: creatingWins hält die laufenden Aufrufe, ownWins ihre IDs, bis das Ereignis kam.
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

// Das Ereignis eines eigenen Fensters kommt, während dessen Aufruf läuft oder danach
async function onWindowCreated(id) {
  if (creatingWins.size) await Promise.all([...creatingWins]);
  if (!ownWins.delete(id)) scheduleReconcile();
}

// storage.session hat eine feste Größe: 10 MB, in Chrome vor Version 112 nur 1 MB. Ist sie
// voll, scheitert jedes Speichern des Laufzeitzustands: Wechsel brechen ab, und neue
// Fenster kommen nicht mehr in die Sicherung. Bei 1 MB zeigt das Popup einen Hinweis,
// ab 98 % warnen Popup und Plakette.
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

// Nach jeder Sicherung; ein Fehler beim Messen soll nichts anderes aufhalten
const checkSession = () => sessionUsage().catch((e) => console.warn('[workspaces] Speicher messen', e));

// Gesicherte Tabs eines Workspace: erst die gezeigten, dann die der Ablage, dann die
// beim Aufbau zurückgestellten (keepLater)
const savedOf = (b) => [...(b?.shown || []), ...(b?.stash || []), ...(b?.later || [])];

// Vermerke begonnener Aktionen (pendingSwitch und die anderen, siehe dort). snapshot() und
// resumeSwitch() lesen sie vor jeder Aktion und Sicherung, gebündelt in einem Zugriff je
// Speicher statt einzeln nacheinander (#305).
const LOCAL_MARKS = ['pendingSwitch', 'pendingStash', 'pendingMove', 'pendingDelete', 'pendingFeed', 'discarding', 'pendingStart'];
const SESSION_MARKS = ['pendingSwitch', 'pendingRetry', 'pendingStart'];

async function getMarks() {
  const [local, session] = await Promise.all([chrome.storage.local.get(LOCAL_MARKS), chrome.storage.session.get(SESSION_MARKS)]);
  return { local, session };
}

// Zahl der gescheiterten Tabs je Workspace für die Plakette (icons.js). Jedes fertige Laden
// einer Seite setzt das Symbol des Tabs neu, und die Sicherung kann mit vielen Tabs Hunderte
// KB groß sein; sie wird deshalb nur nach dem Start des Service Workers gelesen (#304).
// Danach übernimmt setLocal die Zahlen aus der Sicherung, die es schreibt. Das genügt, weil
// nur dieser Service Worker sie schreibt, die Seiten schicken Nachrichten.
let failedCache = null;
let backupGen = 0;
const countFailed = (backup) => new Map(Object.entries(backup || {}).map(([id, b]) => [id, b?.failed?.length || 0]));

async function failedCounts() {
  if (failedCache?.gen === backupGen) return failedCache.counts;
  // Stand vor dem Lesen: Wird währenddessen gespeichert, gilt das Gelesene nicht mehr
  const gen = backupGen;
  const counts = countFailed((await getBackup()).backup);
  if (gen === backupGen) failedCache = { gen, counts };
  return counts;
}

// Jedes Speichern der Sicherung läuft hierüber. backupGen steigt davor und danach: So
// verwirft failedCounts, was es um ein Speichern herum gelesen hat, und von zwei Speichern
// zählt das spätere.
async function setLocal(items) {
  if (!('backup' in items)) {
    await chrome.storage.local.set(items);
    syncLocalCache(items);
    return;
  }
  // Für reconcileDue: ob Tabs zum Nachlegen warten, ohne dafür die ganze Sicherung zu lesen (#349)
  items = { ...items, hasLater: Object.values(items.backup || {}).some((b) => b?.later?.length > 0) };
  const gen = ++backupGen;
  await chrome.storage.local.set(items);
  syncLocalCache(items);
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

// Für Aktionen (Popup, Tastenkürzel, Menü): Nach Browserstart oder Neuladen der
// Erweiterung ist storage.session leer, bis der erste Abgleich gelaufen ist. Bis dahin
// gälte jedes Fenster als lastWs, deshalb den Abgleich vorziehen. Er läuft nicht schon
// beim Laden des Skripts, damit onStartup vorher die veralteten Fenster-IDs verwirft.
// Ebenso einen geplanten Abgleich: Ein neues Fenster (Strg+Shift+T, Tab herausgezogen)
// ordnet erst er zu, bis dahin kämen dessen Tabs in die Ablage von lastWs (#379).
// userActions zählt die eingereihten Aktionen, damit keySwitch() erkennt, ob seit seinem
// Wechsel eine andere Aktion dazugekommen ist (#300).
let userActions = 0;
let nextMuteHint = null;
function setMuteHint(hint) {
  nextMuteHint = hint;
}
function userAction(fn) {
  userActions++;
  return serial(async () => {
    const { entriesUntil } = await chrome.storage.session.get('entriesUntil');
    if (takeDue('reconcile') || entriesUntil === undefined) await reconcile();
    nextMuteHint = null;
    try {
      return await fn();
    } finally {
      const hint = nextMuteHint;
      nextMuteHint = null;
      await syncMute(hint);
    }
  });
}

// Wie userAction, die Antwort kommt aber schon, wenn fn das übergebene shown() aufruft: Das
// Popup schließt, sobald der Wechsel zu sehen ist. Der Rest (Symbole, Sicherung, Stummschalten)
// läuft danach weiter in derselben serial()-Kette (#297).
function userActionShown(fn) {
  let shown;
  const early = new Promise((resolve) => (shown = resolve));
  return Promise.race([early, userAction(() => fn(shown))]);
}

// Zusammenfassen von Ereignissen, aber spätestens maxMs nach dem Aufruf ausführen. Bei
// verschiedenen maxMs gilt die früheste Frist (due: Zeitpunkt, solange einer aussteht). Ein Lauf
// steht aus, bis er in serial() an der Reihe ist: So kann takeDue ihn auch dann noch vorziehen,
// wenn sein Zeitgeber schon abgelaufen ist und er hinter einer Aktion wartet (#379).
const timers = {};
const due = {};
function debounce(name, ms, fn, maxMs = Infinity) {
  due[name] = Math.min(due[name] ?? Infinity, Date.now() + maxMs);
  clearTimeout(timers[name]);
  const wait = Math.max(0, Math.min(ms, due[name] - Date.now()));
  const id = setTimeout(() => serial(() => timers[name] === id && takeDue(name) && fn()), wait);
  timers[name] = id;
}

// Nimmt einen geplanten Lauf aus dem Zeitplan, damit der Aufrufer ihn gleich selbst ausführt.
// Gibt zurück, ob einer anstand.
function takeDue(name) {
  if (due[name] === undefined) return false;
  clearTimeout(timers[name]);
  delete due[name];
  return true;
}

const scheduleReconcile = () => debounce('reconcile', 800, reconcile);

// ---------------------------------------------------------------- Fenster erkennen

const urlOf = (t) => t.url || t.pendingUrl;

function isStashTab(t) {
  return (urlOf(t) || '').startsWith(STASH_PAGE);
}

const isNewTab = (t) => /^chrome:\/\/(newtab|new-tab-page)\//.test(urlOf(t) || '');

function stashWsOf(win) {
  for (const t of win.tabs || []) {
    if (isStashTab(t)) return urlOf(t).split('#')[1] || null;
  }
  return null;
}

async function scan() {
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  const stash = new Map();
  const mains = [];
  const dups = [];
  for (const w of wins) {
    // Die normale und die Inkognito-Instanz (incognito.js) führen je nur ihre eigenen Fenster
    if (w.incognito !== INCOGNITO) continue;
    const ws = stashWsOf(w);
    if (ws) {
      if (stash.has(ws)) dups.push(w);
      else stash.set(ws, w);
    } else {
      mains.push(w);
    }
  }
  return { stash, mains, dups };
}

// Die Tabs, die zu einem Workspace gehören: weder angeheftet noch die Ablage-Seite. Die
// Ablage-Seite ist nicht angeheftet, weil Helium ab 0.22 angeheftete Tabs mit allen Fenstern
// teilt: Sie stünde sonst in jedem Fenster, und jedes sähe wie die Ablage aus. Dafür legt
// Helium die angehefteten Tabs auch in jede Ablage; die bleiben dort liegen (#265).
const movableTabsOf = (win) => win.tabs.filter((t) => !t.pinned && !isStashTab(t));
const stashTabsOf = movableTabsOf;

// Ablage (sw) und Hauptfenster (showing), in denen die Tabs von wsId gerade liegen
const windowsOf = (wsId, s, stash, mains) => ({
  sw: stash.get(wsId),
  showing: mains.filter((w) => s.windowWs[w.id] === wsId),
});

// ---------------------------------------------------------------- Tabs bewegen

// Verschiebt Tabs in ihrer Reihenfolge an startIndex (-1 = ans Ende) von windowId.
// Gruppen werden als Ganzes verschoben, damit Titel/Farbe erhalten bleiben. Gibt die Tab-IDs zurück.
async function moveOrdered(tabs, windowId, startIndex = -1) {
  const sorted = [...tabs].sort((a, b) => a.index - b.index);
  const ids = [];
  const doneGroups = new Set();
  let seg = [];
  let at = startIndex;
  const flush = async () => {
    if (seg.length) {
      await chrome.tabs.move(seg, { windowId, index: at });
      if (at >= 0) at += seg.length;
      seg = [];
    }
  };
  for (const t of sorted) {
    ids.push(t.id);
    if (typeof t.groupId === 'number' && t.groupId >= 0) {
      if (doneGroups.has(t.groupId)) continue;
      await flush();
      doneGroups.add(t.groupId);
      await chrome.tabGroups.move(t.groupId, { windowId, index: at });
      if (at >= 0) at += sorted.filter((x) => x.groupId === t.groupId).length;
    } else {
      seg.push(t.id);
    }
  }
  await flush();
  return ids;
}

// Während ein Tab gezogen wird, lehnt der Browser Änderungen an Tabs vorübergehend ab
// („Tabs cannot be edited right now (user may be dragging a tab).“). Solche Aufrufe
// werden nach kurzer Pause wiederholt, insgesamt etwa drei Sekunden lang.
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

// So meldet der Browser ein Fenster, das es nicht mehr gibt
const GONE = /no window with id/i;

// Hebt die Gruppen im Fenster w auf, bevor die Erweiterung es schließt und seine Tabs später
// aus der Sicherung neu anlegt. Chromium behält die Gruppe eines geschlossenen Fensters als
// gespeicherte Gruppe (Menü → Tabgruppen), eine aufgehobene löscht es. Sonst stünde jede
// Gruppe nach dem Neuanlegen ein weiteres Mal in der Liste (#218). Gibt eine Funktion
// zurück, die die Gruppen wieder anlegt, falls sich das Fenster nicht schließen lässt.
// before bekommt die Gruppen ({ title, color, collapsed, tabIds }) vor dem Aufheben, damit
// sie sich auch nach einem Ende des Service Workers mit regroup wieder anlegen lassen.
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

// Legt die Gruppen aus ungroupAll im Fenster windowId wieder an
async function regroup(windowId, groups) {
  for (const g of groups) {
    if (!g.tabIds.length) continue;
    try {
      const gid = await whenIdle(() => chrome.tabs.group({ tabIds: g.tabIds, createProperties: { windowId } }));
      await whenIdle(() => chrome.tabGroups.update(gid, { title: g.title, color: g.color, collapsed: g.collapsed }));
    } catch (err) {
      console.warn('[workspaces] Gruppe wieder anlegen', g.title, err);
    }
  }
}

const groupProps = (e) => ({ title: e.gt || '', color: e.gc || 'grey', collapsed: !!e.gx });

// Legt einen Tab im Hintergrund an, solange der Browser wegen Ziehens ablehnt erneut
const openTab = (props) => whenIdle(() => chrome.tabs.create({ active: false, ...props }));

// ---------------------------------------------------------------- Hilfen

// Einträge aus list, deren URL in have nicht (oft genug) vorkommt
function missingIn(list, have) {
  const n = new Map();
  for (const e of have) n.set(e.url, (n.get(e.url) || 0) + 1);
  return list.filter((e) => {
    const k = n.get(e.url) || 0;
    n.set(e.url, k - 1);
    return k <= 0;
  });
}
