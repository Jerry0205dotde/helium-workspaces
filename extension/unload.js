// Tabs entladen (tabs.discard) und geänderte Tab-IDs nachziehen (#125, #272, #349)

let unloadLaterP = null;
let unloadLaterSaved = Promise.resolve();
let restoredCarry = []; // vom vorigen Worker übernommen (#389)

function unloadLaterIds() {
  return (unloadLaterP ??= getS('unloadLater')
    .then(({ unloadLater }) => {
      if (unloadLater?.length) {
        restoredCarry = [...unloadLater];
        debounce('unloadRestored', 100, unloadRestored, 500);
      }
      return new Set(unloadLater || []);
    })
    .catch(() => new Set()));
}

function saveUnloadLater(ids) {
  const list = [...ids];
  unloadLaterSaved = unloadLaterSaved
    .then(() => (list.length ? setSession({ unloadLater: list }) : removeSession('unloadLater')))
    .catch((e) => warn('unloadLater nicht gespeichert:', e));
  return unloadLaterSaved;
}

async function unloadLaterNote(tabId) {
  const ids = await unloadLaterIds();
  const fresh = !ids.has(tabId);
  ids.add(tabId);
  loadingSince.set(tabId, Date.now());
  return fresh;
}
const unloadLaterSave = async () => saveUnloadLater(await unloadLaterIds());

async function unloadLaterTake(tabIds) {
  const ids = await unloadLaterIds();
  const taken = tabIds.filter((id) => ids.delete(id));
  if (taken.length) await saveUnloadLater(ids);
  return taken;
}

// Höchstens LOAD_AT_ONCE wiederhergestellte Tabs laden zugleich, max. LOAD_TIMEOUT (#158)
const LOAD_AT_ONCE = 6;
const LOAD_TIMEOUT = 15000;
const loadingSince = new Map();

async function restoredLoading() {
  const ids = await unloadLaterIds();
  const now = Date.now();
  for (const id of loadingSince.keys()) if (!ids.has(id)) loadingSince.delete(id);
  const list = [...ids];
  const tabs = await Promise.all(list.map(getTab)); // parallel abfragen (#346)
  let n = 0;
  let wait = Infinity;
  let dropped = false;
  for (const [i, id] of list.entries()) {
    const t = tabs[i];
    if (!t) {
      dropped ||= ids.delete(id);
      continue;
    }
    if (!loadingSince.has(id)) loadingSince.set(id, now);
    const left = loadingSince.get(id) + LOAD_TIMEOUT - now;
    if (left > 0 && t.status === 'loading') {
      n++;
      wait = Math.min(wait, left);
    }
  }
  if (dropped) await saveUnloadLater(ids);
  return { n, wait };
}

// autoDiscardable: false bleibt geladen (#386); ownDiscards verhindert doppeltes replaceTabId (#302)
const discardable = (t) => !t.active && !t.discarded && !!t.url && t.autoDiscardable !== false;
const ownDiscards = new Map();

async function discard(t) {
  if (!discardable(t)) return null;
  ownDiscards.set(t.id, null);
  const d = await chrome.tabs.discard(t.id).catch((e) => warn('Tab nicht entladbar:', t.url, e));
  if (d && d.id !== t.id) {
    await replaceTabId(t.id, d.id);
    ownDiscards.set(t.id, d.id);
  } else ownDiscards.delete(t.id);
  if (!d) return null;
  if (t.mutedInfo?.muted) await chrome.tabs.update(d.id, { muted: true }).catch(noop);
  return d;
}

// Ein gemeinsamer 'discarding'-Vermerk für den gesamten Stapel (#349)
async function discardBatch(tabs, { check = () => true, limit = Infinity } = {}) {
  let count = 0;
  let replaced = false;
  if (tabs.length) {
    await setLocal({ discarding: tabs.map((t) => t.id) });
    for (const t of tabs) {
      if (count >= limit) break;
      if (!check(t)) continue;
      const d = await discard(t);
      if (!d) continue;
      count++;
      if (d.id !== t.id) replaced = true;
    }
    await delLocal('discarding');
  }
  if (replaced) scheduleSnapshot();
  return count;
}

async function replacedWhileDiscarding(from, to) {
  const done = ownDiscards.get(from) === to;
  ownDiscards.delete(from);
  if (done) return;
  await replaceTabId(from, to);
  scheduleSnapshot();
}

// Aktiven entladenen Tab nach Popup-Wechsel neu laden (#217)
async function loadIfDiscarded(tabId) {
  const t = await getTab(tabId);
  if (t?.active && t.discarded) await chrome.tabs.reload(tabId).catch((e) => warn('Tab lädt nicht:', t.url, e));
}

// Fertig geladene wiederhergestellte Tabs gebündelt entladen (#389)
const restoredDone = new Set();
function unloadRestoredSoon(tabId) {
  restoredDone.add(tabId);
  debounce('unloadRestored', 100, unloadRestored, 500);
}
async function unloadRestored() {
  const done = [...restoredDone];
  const carry = restoredCarry.filter((id) => !restoredDone.has(id));
  restoredDone.clear();
  restoredCarry = [];
  const carried = await Promise.all(carry.map(getTab));
  const taken = await unloadLaterTake([...done, ...carry.filter((_, i) => carried[i]?.status !== 'loading')]);
  if (!taken.length || (await getPending())) return;
  await discardBatch((await Promise.all(taken.map(getTab))).filter((t) => t && discardable(t)));
}

// Option „Ablagen entladen nach“ (Minuten, 0 = nie) und dynamischer Wecker (#348)
const UNLOAD_CHOICES = [0, 5, 15, 30, 60, 120];
const UNLOAD_WAIT = 30000;
const UNLOAD_BATCH = 10; // je Schritt höchstens 10 Tabs, damit Wechsel dazwischenkommen (#302)
const getUnloadAfter = async () => {
  const m = await get1L('unloadAfter');
  return UNLOAD_CHOICES.includes(m) ? m : 0;
};
const setUnloadAlarm = (at) => chrome.alarms.create('unload', { when: Math.max(at, Date.now() + UNLOAD_WAIT) });

async function scheduleUnload(changed) {
  if (!(await getUnloadAfter())) return chrome.alarms.clear('unload');
  if (changed) return unloadStashes();
  if (!(await chrome.alarms.get('unload'))) await setUnloadAlarm(Date.now());
}
async function setUnloadAfter(minutes) {
  if (!UNLOAD_CHOICES.includes(minutes)) throw new Error(tr('unloadInvalid'));
  await setLocal({ unloadAfter: minutes });
  await scheduleUnload(true);
}

// Zeitpunkt letzter Tonausgabe (#154) und später Ankunft in einer Ablage (#291)
const silentPending = {};
function noteSilent(tabId) {
  const at = Date.now();
  silentPending[tabId] = at;
  serial(async () => {
    if (silentPending[tabId] === at) delete silentPending[tabId];
    if (await getUnloadAfter()) await setSession({ silentSince: { ...(await get1S('silentSince')), [tabId]: at } });
  });
}
async function noteArrived(tabIds, wsId) {
  const now = Date.now();
  const { arrivedAt = {}, stashedAt = {} } = await getS(['arrivedAt', 'stashedAt']);
  const keep = Object.fromEntries(Object.entries(arrivedAt).filter(([, at]) => now - at < Math.max(...UNLOAD_CHOICES) * 60000));
  for (const id of tabIds) keep[id] = now;
  await setSession({ arrivedAt: keep, stashedAt: { [wsId]: now, ...stashedAt } });
}

async function unloadStashes() {
  const minutes = await getUnloadAfter();
  if (!minutes) return chrome.alarms.clear('unload');
  let due = Date.now();
  try {
    if (!(await getPending())) due = await unloadDue(minutes);
  } finally {
    if (due !== null) await setUnloadAlarm(due);
  }
}

async function unloadDue(minutes) {
  const [{ stash }, { stashedAt = {}, silentSince = {}, arrivedAt = {} }] = await Promise.all([scan(), getS(['stashedAt', 'silentSince', 'arrivedAt'])]);
  const now = Date.now();
  const span = minutes * 60000;
  const recent = (at) => now - at < span;
  const next = {};
  const wsOf = new Map();
  const since = (ws, t) => Math.max(next[ws], arrivedAt[t.id] ?? -Infinity, t.mutedInfo?.muted ? -Infinity : t.audible ? now : (silentPending[t.id] ?? silentSince[t.id] ?? -Infinity));
  let due = now + span;
  const ready = [];
  for (const [ws, w] of stash) {
    next[ws] = stashedAt[ws] ?? now;
    for (const t of stashTabsOf(w)) {
      if (t.active || t.discarded) continue;
      const at = since(ws, t);
      if (recent(at)) due = Math.min(due, at + span);
      else if (discardable(t)) {
        wsOf.set(t.id, ws);
        ready.push(t);
      }
    }
  }
  const unloaded = await discardBatch(ready, {
    limit: UNLOAD_BATCH,
    check: (t) => {
      const at = since(wsOf.get(t.id), t);
      if (!recent(at)) return true;
      due = Math.min(due, at + span);
      return false;
    },
  });
  const fresh = (o) => Object.fromEntries(Object.entries(o).filter(([, at]) => recent(at)));
  await setSession({ stashedAt: next, silentSince: fresh({ ...silentSince, ...silentPending }), arrivedAt: fresh(arrivedAt) });
  if (unloaded < UNLOAD_BATCH) return due;
  serial(unloadStashes);
  return null;
}

// Deklaratives, referenzerhaltendes Nachziehen neuer Tab-IDs nach Entladen (#349)
const SWITCH_IDS = { oldTabs: 'ids', beforeIds: 'ids', show: 'id', swap: { show: 'id', fromActive: 'id', pins: 'ids' } };
const START_IDS = { known: 'ids', blank: 'id', move: 'ids', links: 'ids', drop: 'ids', active: 'id' };
const SESSION_IDS = {
  lastTab: 'vals',
  tabOrigin: 'keys',
  pendingRetry: { open: [{ id: 'id' }] },
  pendingStart: START_IDS,
  startCopies: [{ id: 'id' }],
  startFed: [{ id: 'id' }],
  startSeen: 'ids',
  startNew: 'keys',
};
const LOCAL_IDS = {
  stashMuted: 'ids',
  pendingFeed: { known: 'ids' },
  stashWins: { '*': { tabs: 'ids' } },
  pendingMove: { tabs: 'ids' },
  pendingDelete: { groups: [{ tabIds: 'ids' }] },
  pendingStart: START_IDS,
};

function rewriteIds(val, spec, from, to) {
  if (val == null) return val;
  if (spec === 'id') return val === from ? to : val;
  if (spec === 'ids') return Array.isArray(val) && val.includes(from) ? val.map((x) => (x === from ? to : x)) : val;
  if (spec === 'keys') return String(from) in val ? Object.fromEntries(Object.entries(val).map(([k, v]) => [k === String(from) ? String(to) : k, v])) : val;
  if (spec === 'vals') return Object.values(val).includes(from) ? Object.fromEntries(Object.entries(val).map(([k, v]) => [k, v === from ? to : v])) : val;
  if (Array.isArray(spec)) {
    const out = val.map((x) => rewriteIds(x, spec[0], from, to));
    return out.some((x, i) => x !== val[i]) ? out : val;
  }
  let out = val;
  for (const [k, s] of '*' in spec ? Object.keys(val).map((key) => [key, spec['*']]) : Object.entries(spec)) {
    if (!(k in val)) continue;
    const n = rewriteIds(val[k], s, from, to);
    if (n !== val[k]) {
      if (out === val) out = { ...val };
      out[k] = n;
    }
  }
  return out;
}

async function replaceTabId(from, to) {
  if (ownTabs.delete(from)) ownTabs.add(to);
  const [session, local] = await Promise.all([getS(['pendingSwitch', ...Object.keys(SESSION_IDS)]), getL(['pendingSwitch', ...Object.keys(LOCAL_IDS)])]);
  const changed = {};
  const changedLocal = {};
  const collect = (src, specs, dst) => {
    for (const [k, spec] of Object.entries(specs)) {
      const n = rewriteIds(src[k], spec, from, to);
      if (n !== src[k]) dst[k] = n;
    }
  };
  collect(session, SESSION_IDS, changed);
  collect(local, LOCAL_IDS, changedLocal);
  const p = session.pendingSwitch || local.pendingSwitch || null;
  const nextP = rewriteIds(p, SWITCH_IDS, from, to);
  if (nextP !== p) changed.pendingSwitch = changedLocal.pendingSwitch = nextP;
  if (Object.keys(changed).length) await setSession(changed);
  if (Object.keys(changedLocal).length) await setLocal(changedLocal);
}
