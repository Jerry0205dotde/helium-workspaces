// Sicherung der Tabs aller Workspaces samt Fenster-Abbild für onWindowRemoved

const image = new Map(); // Fenster-ID → { win, groups }
const closing = new Map(); // gerade schließende Fenster (gilt 10 s gegen abgebrochenes Schließen)
const isClosing = (id) => Date.now() - (closing.get(id) ?? -Infinity) < 10000;
let changes = 0;
let savedChanges = 0;
const closedTabs = []; // seit letzter Sicherung selbst geschlossene Tabs (#150)
let savedUrls = new Map(); // Tab-ID → URL der letzten Sicherung
let knownGroups = [];

// Synchron halten (#395): ohne groups bisher bekannte Gruppen aus knownGroups ergänzen
function remember(wins, groups, replace = false) {
  if (replace) for (const id of image.keys()) if (!isClosing(id)) image.delete(id);
  for (const w of wins) {
    if (w.incognito !== INCOGNITO || stashWsOf(w) || isClosing(w.id)) continue;
    const own = (list) => list.filter((g) => g.windowId === w.id).map((g) => [g.id, g]);
    image.set(w.id, { win: w, groups: new Map(groups ? own(groups) : [...own(knownGroups), ...(image.get(w.id)?.groups || [])]) });
  }
}

let imaging = false;
let imageAgain = false;
async function refreshImage() {
  if (imaging) return void (imageAgain = true);
  imaging = true;
  try {
    do {
      imageAgain = false;
      // Gruppen asynchron nachziehen: Tabs warten nicht auf sie
      chrome.tabGroups.query({}).then((groups) => {
        knownGroups = groups;
        for (const g of groups) if (!isClosing(g.windowId)) image.get(g.windowId)?.groups.set(g.id, g);
      }, noop);
      remember(await normalWindows());
    } while (imageAgain);
  } catch (e) {
    warn('Abbild der Fenster', e);
  } finally {
    imaging = false;
  }
}

const markSnapshotDue = () => setSession({ snapshotDue: true }); // holt Snapshot nach Worker-Ende nach (#268)

// Während moving() zählen Ereignisse nur; movingWinChanges trennt fremde Änderungen für scopedSnapshot (#299)
let changedMoving = false;
const movingWinChanges = new Set();
function scheduleSnapshot(tab = null, winId = tab?.windowId ?? null) {
  changes++;
  if (!switching) return snapshotSoon(tab);
  changedMoving = true;
  movingWinChanges.add(winId);
}

// Reine Adressänderungen (replaceState) warten bis URL_MAX und aktualisieren imageTab direkt (#347)
const URL_MAX = 15000;
const IMAGE_GAP = 2000;
let imageTimer = null;
let imageAt = -Infinity;
function refreshImageNow() {
  clearTimeout(imageTimer);
  imageTimer = null;
  imageAt = Date.now();
  refreshImage();
}
function imageTab(tab) {
  if (isClosing(tab.windowId)) return;
  const entry = image.get(tab.windowId);
  const i = entry?.win.tabs.findIndex((t) => t.id === tab.id) ?? -1;
  if (i >= 0) {
    entry.win = { ...entry.win, tabs: entry.win.tabs.with(i, tab) }; // neues Fensterobjekt für laufendes snapshot()
    if (imaging) imageAgain = true;
  } else if (entry && imaging) imageAgain = true;
  else if (!imageTimer) {
    const wait = imageAt + IMAGE_GAP - Date.now();
    if (wait <= 0) refreshImageNow();
    else imageTimer = setTimeout(refreshImageNow, wait);
  }
}

function snapshotSoon(tab = null) {
  if (tab) imageTab(tab);
  else refreshImageNow();
  debounce('snapshot', 300, () => changes > savedChanges && snapshot().finally(checkSession), tab ? URL_MAX : 2000);
}

function movedSaved(saved) {
  if (switching) return;
  if (changedMoving) {
    changedMoving = false;
    if (!saved || changes > savedChanges) snapshotSoon();
  }
  movingWinChanges.clear();
}

function noteClosed(tabId, windowId) {
  const t = image.get(windowId)?.win.tabs.find((x) => x.id === tabId);
  closedTabs.push({ tabId, windowId, url: savedUrls.get(tabId) ?? (t ? urlOf(t) : null), at: changes });
}

function serTab(t, groups) {
  const e = { url: urlOf(t) || '', title: t.title || '' };
  if (!inGroup(t)) return e;
  const g = groups.get(t.groupId);
  return Object.assign(e, { g: String(t.groupId), gt: g?.title || '', gc: g?.color || 'grey', gx: !!g?.collapsed });
}

// Tab zum mit a: true markierten Eintrag (zuletzt aktiv, überlebt Browserstart, #351)
function markedTab(entries, tabs) {
  const i = entries.findIndex((e) => e.a);
  if (i < 0) return null;
  const same = tabs.filter((t) => urlOf(t) === entries[i].url);
  return same[entries.slice(0, i).filter((e) => e.url === entries[i].url).length] || same[0] || null;
}

function backupOf(sw, showing, groups, last, old) {
  const shownCount = showing.reduce((n, w) => n + movableTabsOf(w).length, 0);
  const tabs = tabsOfWins(sw, showing);
  const act = tabs.find((t) => t.id === last && t.active) || tabs.find((t) => t.active) || tabs.find((t) => t.id === last) || markedTab(savedOf(old), tabs);
  const all = tabs.map((t) => (t === act ? { ...serTab(t, groups), a: true } : serTab(t, groups)));
  const b = { stash: all.slice(shownCount), shown: all.slice(0, shownCount) };
  if (old?.failed?.length) b.failed = old.failed;
  // Zurückgestellte übernehmen Gruppenschlüssel schon angelegter Geschwister (gs)
  if (old?.later?.length) {
    const saved = savedOf(b);
    b.later = old.later.map((e) => {
      const sib = e.gs && saved.find((x) => x.g && x.gt === e.gt && x.gc === e.gc && e.gs.includes(x.url));
      return sib ? { ...e, g: sib.g } : e;
    });
  }
  return b;
}

// Angeheftete Tabs aller Hauptfenster, jede URL höchstens so oft wie im Maximum eines Fensters
function pinnedOf(mains, groups) {
  const out = [];
  const most = new Map();
  for (const w of mains) {
    const own = new Map();
    for (const t of w.tabs) {
      if (!t.pinned) continue;
      const u = urlOf(t) || '';
      const n = (own.get(u) || 0) + 1;
      own.set(u, n);
      if (n > (most.get(u) || 0)) {
        most.set(u, n);
        out.push(serTab(t, groups));
      }
    }
  }
  return out;
}

async function rememberStashWins(list, quiet = false) {
  const stashWins = (await get1L('stashWins')) || {};
  const todo = list.filter(([id, ws, tabs]) => {
    const cur = stashWins[id];
    return !(cur?.ws === ws && cur.tabs.length === tabs.length && cur.tabs.every((x, i) => x === tabs[i]));
  });
  if (!todo.length) return;
  for (const [id, ws, tabs] of todo) stashWins[id] = { ws, tabs };
  try {
    await setLocal({ stashWins });
  } catch (e) {
    if (!quiet) throw e;
    warn('Ablagen nicht vermerkt', e);
  }
}
const rememberStashWin = (windowId, wsId, tabIds) => rememberStashWins([[windowId, wsId, tabIds]]);
// Nach Start vor erstem Snapshot (#372)
const noteStashes = (stash) => stash.size && rememberStashWins([...stash].map(([ws, w]) => [w.id, ws, tabIdsOf(w)]), true);

async function commitBackup(items, cfg, wins, at, clearClosed, fullUrls) {
  for (const k of Object.keys(items.backup)) if (!hasWs(cfg, k)) delete items.backup[k];
  try {
    await setLocal(items);
  } catch (e) {
    const since = (await get1S('backupError'))?.since;
    await setSession({ backupError: { since: since ?? Date.now(), message: String(e?.message || e) } });
    throw e;
  }
  if (fullUrls) savedUrls = new Map();
  for (const w of wins) for (const t of w?.tabs || []) savedUrls.set(t.id, urlOf(t) || '');
  savedChanges = Math.max(savedChanges, at);
  for (let i = closedTabs.length - 1; i >= 0; i--) if (closedTabs[i].at <= savedChanges && clearClosed(closedTabs[i])) closedTabs.splice(i, 1);
  for (const c of closedTabs) if (savedUrls.has(c.tabId)) c.url = savedUrls.get(c.tabId);
  await removeSession(['backupError', 'snapshotDue', 'keepShown']);
  return true;
}

// Volle Sicherung aller Workspaces (gone: gerade geschlossenes letztes Hauptfenster aus Abbild)
async function snapshot(gone) {
  const at = changes; // alles auf einmal lesen (#390)
  const [local, session, { stash, mains: live }, groupList] = await Promise.all([
    getL([...LOCAL_MARKS, 'workspaces', 'lastWs', 'backup']),
    getS([...SESSION_MARKS, ...SESS_KEYS]),
    scan(),
    chrome.tabGroups.query({}),
  ]);
  if (busyMarks({ local, session })) return false;
  const [cfg, s] = await Promise.all([getConfig(local), sess(session)]);
  const mains = live.map((w) => (isClosing(w.id) && image.get(w.id)?.win) || w);
  const imageGroups = live.filter((w) => isClosing(w.id)).flatMap((w) => [...(image.get(w.id)?.groups || [])]);
  if (gone) {
    mains.push(gone.win);
    s.windowWs[gone.win.id] = gone.ws;
  }
  if (!mains.length || mains.some((w) => !s.windowWs[w.id])) return false;
  if (!gone) {
    remember(live, groupList, true);
    if (changes > at) refreshImageNow(); // seit scan() eingetroffene Adressänderungen erhalten
  }
  const backup = local.backup || {};
  const groups = new Map([...(gone?.groups || []), ...imageGroups, ...groupList.map((g) => [g.id, g])]);
  for (const ws of cfg.workspaces) {
    const { sw, showing } = windowsOf(ws.id, s, stash, mains);
    if (sw || showing.length) backup[ws.id] = backupOf(sw, showing, groups, s.lastTab[ws.id], backup[ws.id]);
  }
  const items = {
    backup,
    stashWins: Object.fromEntries([...stash].map(([ws, w]) => [w.id, stashEntry(ws, w)])),
    backupWindows: mains.map((w) => winEntry(w, s.windowWs[w.id])),
    backupPinned: pinnedOf(mains, groups),
  };
  const ok = await commitBackup(items, cfg, [...mains, ...stash.values()], at, () => true, true);
  if (local.discarding !== undefined) await delLocal('discarding');
  return ok;
}

// Gezielte Sicherung nach Wechsel nur über die 2–3 beteiligten Fenster (ohne windows.getAll)
async function scopedSnapshot({ from, to, mainWin, fromStashWin, toStashWin, oldMainId, groups, startAt = changes, at = changes }) {
  const marks = await getMarks();
  if (busyMarks(marks)) return false;
  const scopedWins = new Set([mainWin?.id, fromStashWin?.id, toStashWin?.id, oldMainId].filter((x) => x !== undefined));
  if (
    marks.local.discarding !== undefined ||
    !mainWin?.tabs?.length ||
    !groups ||
    isClosing(mainWin.id) ||
    startAt > savedChanges ||
    [...movingWinChanges].some((id) => id === null || !scopedWins.has(id))
  ) {
    return snapshot();
  }
  const [cfg, s] = await Promise.all([getConfig(), sess()]);
  if (!s.windowWs[mainWin.id]) return snapshot();
  const mainIds = Object.keys(s.windowWs).map(Number);
  if (mainIds.some((id) => id !== mainWin.id && (s.windowWs[id] === from || s.windowWs[id] === to))) return snapshot();
  const swapped = oldMainId !== undefined && oldMainId !== mainWin.id;
  if (swapped) image.delete(oldMainId);
  knownGroups = [...knownGroups.filter((g) => g.windowId !== mainWin.id && g.windowId !== oldMainId), ...groups.filter((g) => g.windowId === mainWin.id)];
  remember([mainWin], groups);
  const [{ backup }, { stashWins, backupWindows }] = await Promise.all([getBackup(), getStashMeta()]);
  if (mainIds.some((id) => id !== mainWin.id && !backupWindows.some((e) => e.id === id))) return snapshot();
  const groupMap = new Map(groups.map((g) => [g.id, g]));
  if (fromStashWin) backup[from] = backupOf(fromStashWin, [], groupMap, s.lastTab[from], backup[from]);
  backup[to] = backupOf(toStashWin || null, [mainWin], groupMap, s.lastTab[to], backup[to]);
  if (swapped) delete stashWins[mainWin.id];
  if (fromStashWin) stashWins[fromStashWin.id] = stashEntry(from, fromStashWin);
  if (toStashWin) stashWins[toStashWin.id] = stashEntry(to, toStashWin);
  const wins = [...backupWindows.filter((e) => e.id !== mainWin.id && e.id !== oldMainId), winEntry(mainWin, to)];
  const items = { backup, stashWins, backupWindows: wins, ...(mainIds.length === 1 ? { backupPinned: pinnedOf([mainWin], groupMap) } : {}) };
  return commitBackup(items, cfg, [mainWin, fromStashWin, toStashWin], at, (c) => scopedWins.has(c.windowId), false);
}

// Frühere Stände vor dem ersten Snapshot beim Browserstart aufbewahren (#189)
const EARLIER_KEEP = 3;
async function keepEarlier() {
  const { workspaces, backup = {}, backupPinned = [], pinnedLater = [], earlier = [] } = await getL(['workspaces', 'backup', 'backupPinned', 'pinnedLater', 'earlier']);
  if (!Array.isArray(workspaces) || !workspaces.length) return;
  const state = { at: Date.now(), workspaces, backup, backupPinned: [...backupPinned, ...pinnedLater] };
  const content = (e) => JSON.stringify({ ...earlierExchange(e), exported: null });
  if (earlier[0] && content(earlier[0]) === content(state)) return;
  await setLocal({ earlier: [state, ...earlier].slice(0, EARLIER_KEEP) });
}
