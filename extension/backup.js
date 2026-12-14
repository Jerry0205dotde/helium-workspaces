// Hintergrundlogik: Sicherung der Tabs aller Workspaces

// Tab-Änderungen werden verzögert gesichert. Wird vorher das letzte Hauptfenster geschlossen, sind
// seine Tabs nicht mehr abfragbar: Jede Änderung frischt deshalb sofort ein Abbild der Hauptfenster
// (Tabs und Gruppen) auf, aus dem onWindowRemoved die fällige Sicherung nachholt.
const image = new Map(); // Fenster-ID → { win, groups }
// Fenster, die gerade schließen (Zeitpunkt): ihr Abbild bleibt. Bricht das Schließen ab (etwa
// „Seite verlassen?“), gilt das nach 10 s nicht mehr.
const closing = new Map();
const isClosing = (id) => Date.now() - (closing.get(id) ?? -Infinity) < 10000;
let changes = 0; // Tab-Änderungen seit dem Start des Service Workers
let savedChanges = 0; // davon in der Sicherung enthalten
// Selbst geschlossene Tabs, die die Sicherung noch enthält ({ tabId, windowId, url, at }, at: Stand
// von changes). repairFromBackup ergänzt sie nicht wieder (#150). url: aus der letzten Sicherung,
// sonst aus dem Abbild, sonst null.
const closedTabs = [];
let savedUrls = new Map(); // Tab-ID → Adresse in der letzten Sicherung
let knownGroups = []; // letzte Antwort der Gruppenabfrage

// Ohne groups behält ein Fenster die bisher bekannten Gruppen, ergänzt aus knownGroups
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
      // Die Gruppen ergänzen, wenn sie kommen: die Tabs warten nicht auf sie
      chrome.tabGroups.query({}).then((groups) => {
        knownGroups = groups;
        for (const g of groups) if (!isClosing(g.windowId)) image.get(g.windowId)?.groups.set(g.id, g);
      }, () => {});
      remember(await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }));
    } while (imageAgain);
  } catch (e) {
    console.warn('[workspaces] Abbild der Fenster', e);
  } finally {
    imaging = false;
  }
}

// Eine Aktion, die mit snapshot() endet, merkt das vorher ('snapshotDue'). Endet der Service Worker
// vorher, holt der Abgleich die Sicherung nach (#268).
const markSnapshotDue = () => chrome.storage.session.set({ snapshotDue: true });

// Während eigener Verschiebungen zählt ein Tab-Ereignis nur: moving() stößt danach einmal
// snapshotSoon() an (#299). movingWinChanges: die dabei geänderten Fenster, damit
// scopedSnapshot() keine fremden Änderungen als gesichert markiert.
let changedMoving = false;
const movingWinChanges = new Set();
// tab: nur die Adresse dieses Tabs hat sich geändert (#347)
function scheduleSnapshot(tab = null, winId = tab?.windowId ?? null) {
  changes++;
  if (!switching) return snapshotSoon(tab);
  changedMoving = true;
  movingWinChanges.add(winId);
}

// Eine Seite, die laufend ihre Adresse ändert (Karten, history.replaceState), frischte sonst bei
// jedem Ereignis das Abbild auf und sicherte alle 2 s (#347). Bei einer reinen Adressänderung
// übernimmt das Abbild den Tab aus dem Ereignis, und die Sicherung wartet höchstens URL_MAX.
const URL_MAX = 15000;
// Kennt das Abbild das Fenster nicht, frischt es auf, höchstens alle IMAGE_GAP ms
const IMAGE_GAP = 2000;
let imageTimer = null;
let imageAt = -Infinity;
function refreshImageSoon() {
  if (imageTimer) return;
  const wait = imageAt + IMAGE_GAP - Date.now();
  if (wait <= 0) refreshImageNow();
  else imageTimer = setTimeout(refreshImageNow, wait);
}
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
  // Ein neuer Tab, den die laufende Abfrage womöglich noch nicht kennt
  if (i < 0 && entry && imaging) imageAgain = true;
  else if (i < 0) refreshImageSoon();
  else {
    // Ein neues Fensterobjekt: snapshot() rechnet womöglich noch mit dem bisherigen. Eine laufende
    // Abfrage kann älter sein als das Ereignis.
    entry.win = { ...entry.win, tabs: entry.win.tabs.with(i, tab) };
    if (imaging) imageAgain = true;
  }
}

// Hat die Aktion den Stand inzwischen selbst gesichert, schreibt die verzögerte Sicherung nichts
function snapshotSoon(tab = null) {
  if (tab) imageTab(tab);
  else refreshImageNow();
  debounce('snapshot', 300, () => changes > savedChanges && snapshot().finally(checkSession), tab ? URL_MAX : 2000);
}

// Nach moving(fn, true) und dem snapshot() danach (saved: dessen Ergebnis). Hat er nicht gesichert,
// holt snapshotSoon() Abbild und Sicherung nach.
function movedSaved(saved) {
  if (!switching && changedMoving) {
    changedMoving = false;
    if (!saved || changes > savedChanges) snapshotSoon();
  }
  if (!switching) movingWinChanges.clear();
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

// Der zuletzt aktive Tab eines Workspace trägt in der Sicherung a: true, denn lastTab übersteht
// keinen Browserstart (#351). Gibt den Tab aus tabs zum markierten Eintrag in entries: dieselbe
// Adresse, so oft davor wie in entries, sonst ihr erstes Vorkommen.
function markedTab(entries, tabs) {
  const i = entries.findIndex((e) => e.a);
  if (i < 0) return null;
  const same = tabs.filter((t) => urlOf(t) === entries[i].url);
  return same[entries.slice(0, i).filter((e) => e.url === entries[i].url).length] || same[0] || null;
}

// Die Sicherung eines Workspace aus seinen Fenstern: sw seine Ablage, showing die Hauptfenster,
// die ihn zeigen, old die bisherige (für failed, later und den markierten Tab). Zuletzt aktiv ist
// der aktive in einem Hauptfenster (bevorzugt lastTab), sonst lastTab, sonst der markierte.
function backupOf(sw, showing, groups, last, old) {
  const shownTabs = showing.flatMap(movableTabsOf);
  const tabs = [...shownTabs, ...(sw ? stashTabsOf(sw) : [])];
  const act = tabs.find((t) => t.id === last && t.active) || tabs.find((t) => t.active) || tabs.find((t) => t.id === last) || markedTab(savedOf(old), tabs);
  const all = tabs.map((t) => (t === act ? { ...serTab(t, groups), a: true } : serTab(t, groups)));
  const b = { stash: all.slice(shownTabs.length), shown: all.slice(0, shownTabs.length) };
  if (old?.failed?.length) b.failed = old.failed;
  if (old?.later?.length) b.later = relink(old.later, savedOf(b));
  return b;
}

// Zurückgestellte Einträge (keepLater) übernehmen den Gruppenschlüssel ihrer schon angelegten
// Geschwister (gs, gleicher Titel und gleiche Farbe), sonst bildeten sie eine zweite Gruppe
function relink(later, saved) {
  return later.map((e) => {
    const sib = e.gs && saved.find((x) => x.g && x.gt === e.gt && x.gc === e.gc && e.gs.includes(x.url));
    return sib ? { ...e, g: sib.g } : e;
  });
}

// Angeheftete Tabs aller Hauptfenster, jede Adresse so oft, wie sie in einem einzelnen Fenster
// höchstens vorkommt
function pinnedOf(mains, groups) {
  const out = [];
  const most = new Map();
  for (const w of mains) {
    const own = new Map();
    for (const e of w.tabs.filter((t) => t.pinned).map((t) => serTab(t, groups))) {
      own.set(e.url, (own.get(e.url) || 0) + 1);
      if (own.get(e.url) <= (most.get(e.url) || 0)) continue;
      most.set(e.url, own.get(e.url));
      out.push(e);
    }
  }
  return out;
}

// IDs der Ablage-Fenster aus stashWins als Strings, für tabs.onRemoved (#349). Jeder, der
// stashWins schreibt, führt sie nach.
const stashWinIds = kept(async () => new Set(Object.keys((await get1('local', 'stashWins')) || {})));
const noteStashWins = (stashWins) => stashWinIds.set(new Set(Object.keys(stashWins || {})));

// Hält stashWins für die Ablagen list ([Fenster, Workspace, Tab-IDs]) aktuell, bevor der nächste
// volle Snapshot läuft. quiet: Scheitert das Speichern, nur warnen.
async function rememberStashWins(list, quiet = false) {
  const stashWins = (await get1('local', 'stashWins')) || {};
  const todo = list.filter(([id, ws, tabs]) => {
    const cur = stashWins[id];
    return !(cur?.ws === ws && cur.tabs.length === tabs.length && cur.tabs.every((x, i) => x === tabs[i]));
  });
  if (!todo.length) return;
  for (const [id, ws, tabs] of todo) stashWins[id] = { ws, tabs };
  try {
    await setLocal({ stashWins });
    noteStashWins(stashWins);
  } catch (e) {
    if (!quiet) throw e;
    console.warn('[workspaces] Ablagen nicht vermerkt', e);
  }
}
const rememberStashWin = (windowId, wsId, tabIds) => rememberStashWins([[windowId, wsId, tabIds]]);

// Trägt die Ablagen aus scan() ein, nach einem Start vor dem ersten Snapshot (#372). Ohne Ablage
// bleibt stashWins leer: Bis zum ersten Snapshot erkennt repairStashes sie noch an ihren Tabs.
async function noteStashes(stash) {
  if (stash.size) await rememberStashWins([...stash].map(([ws, w]) => [w.id, ws, tabIdsOf(w)]), true);
}

// Schreibt die Sicherung. Scheitert das, etwa an der vollen Speichergrenze, bleibt sie auf dem
// alten Stand, und das Popup weist darauf hin, bis wieder eine gelingt.
async function writeBackup(items) {
  try {
    await setLocal(items);
    noteStashWins(items.stashWins);
  } catch (e) {
    const since = (await get1('session', 'backupError'))?.since;
    await chrome.storage.session.set({ backupError: { since: since ?? Date.now(), message: String(e?.message || e) } });
    throw e;
  }
}

// Nach dem Schreiben: was bis at geändert wurde, ist gesichert. urls: die gesicherten Tabs, keep:
// welche selbst geschlossenen Tabs nun nicht mehr in der Sicherung stehen
async function backupWritten(at, keep) {
  savedChanges = Math.max(savedChanges, at);
  for (let i = closedTabs.length - 1; i >= 0; i--) if (closedTabs[i].at <= savedChanges && keep(closedTabs[i])) closedTabs.splice(i, 1);
  // Während des Speicherns geschlossen: die Sicherung enthält ihn mit dieser Adresse
  for (const c of closedTabs) if (savedUrls.has(c.tabId)) c.url = savedUrls.get(c.tabId);
  await removeSession(['backupError', 'snapshotDue', 'keepShown']);
  return true;
}

const dropGone = (backup, cfg) => {
  for (const k of Object.keys(backup)) if (!cfg.workspaces.some((w) => w.id === k)) delete backup[k];
};

// Sichert den Inhalt aller Workspaces. gone: das gerade geschlossene letzte Hauptfenster aus dem
// Abbild ({ win, groups, ws }). Ergibt, ob gesichert wurde; scheitert das Speichern, wirft es.
// Solange eine Aktion nicht abgeschlossen ist, sichert es nichts.
async function snapshot(gone) {
  // Alles auf einmal statt nacheinander (#390)
  const at = changes;
  const [local, session, { stash, mains: live }, groupList] = await Promise.all([
    chrome.storage.local.get([...LOCAL_MARKS, 'workspaces', 'lastWs', 'backup']),
    chrome.storage.session.get([...SESSION_MARKS, ...SESS_KEYS]),
    scan(),
    chrome.tabGroups.query({}),
  ]);
  if (busyMarks({ local, session })) return false;
  const cfg = await getConfig(local);
  const s = await sess(session);
  // Ein schließendes Fenster verliert seine Tabs einzeln: stattdessen sein Abbild sichern
  const mains = live.map((w) => (isClosing(w.id) && image.get(w.id)?.win) || w);
  const imageGroups = live.filter((w) => isClosing(w.id)).flatMap((w) => [...(image.get(w.id)?.groups || [])]);
  if (gone) {
    mains.push(gone.win);
    s.windowWs[gone.win.id] = gone.ws;
  }
  // Ohne (zugeordnete) Hauptfenster ist der Zustand im Übergang: reconcile sichert danach
  if (!mains.length || mains.some((w) => !s.windowWs[w.id])) return false;
  if (!gone) {
    remember(live, groupList, true);
    // Seit scan() eingetroffene Adressänderungen (imageTab) nicht mit live überschreiben
    if (changes > at) refreshImageNow();
  }
  const backup = local.backup || {};
  const groups = new Map([...(gone?.groups || []), ...imageGroups, ...groupList.map((g) => [g.id, g])]);
  for (const ws of cfg.workspaces) {
    const { sw, showing } = windowsOf(ws.id, s, stash, mains);
    // nichts Lebendes: alten Stand behalten
    if (sw || showing.length) backup[ws.id] = backupOf(sw, showing, groups, s.lastTab[ws.id], backup[ws.id]);
  }
  dropGone(backup, cfg);
  // Ablage-Fenster merken, um sie nach einem Neuladen der Erweiterung zu reparieren
  const stashWins = Object.fromEntries([...stash].map(([ws, w]) => [w.id, { ws, tabs: tabIdsOf(w) }]));
  const backupWindows = mains.map((w) => ({ id: w.id, ws: s.windowWs[w.id], urls: movableTabsOf(w).map(urlOf) }));
  await writeBackup({ backup, stashWins, backupWindows, backupPinned: pinnedOf(mains, groups) });
  // stashWins kennt jetzt die IDs nach dem Entladen
  if (local.discarding !== undefined) await chrome.storage.local.remove('discarding');
  savedUrls = new Map([...mains, ...stash.values()].flatMap((w) => w.tabs.map((t) => [t.id, urlOf(t) || ''])));
  return backupWritten(at, () => true);
}

// Gezielte Sicherung nach einem Wechsel: nur from und to aus den schon abgefragten 2–3 Fenstern,
// ohne windows.getAll. Stehen ungesicherte Änderungen anderer Fenster aus, zeigt ein weiteres
// Hauptfenster einen der beiden oder greift eine Schutzbedingung, gilt snapshot().
async function scopedSnapshot(scope) {
  const { from, to, mainWin, fromStashWin, toStashWin, oldMainId, groups, startAt = changes, at = changes } = scope;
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
  dropGone(backup, cfg);
  if (swapped) delete stashWins[mainWin.id];
  if (fromStashWin) stashWins[fromStashWin.id] = { ws: from, tabs: tabIdsOf(fromStashWin) };
  if (toStashWin) stashWins[toStashWin.id] = { ws: to, tabs: tabIdsOf(toStashWin) };
  const wins = backupWindows.filter((e) => e.id !== mainWin.id && e.id !== oldMainId);
  wins.push({ id: mainWin.id, ws: to, urls: movableTabsOf(mainWin).map(urlOf) });
  await writeBackup({ backup, stashWins, backupWindows: wins, ...(mainIds.length === 1 ? { backupPinned: pinnedOf([mainWin], groupMap) } : {}) });
  for (const w of [mainWin, fromStashWin, toStashWin]) for (const t of w?.tabs || []) savedUrls.set(t.id, urlOf(t) || '');
  return backupWritten(at, (c) => scopedWins.has(c.windowId));
}

// ---------------------------------------------------------------- Frühere Stände (#189)

// Beim Browserstart, vor dem ersten Snapshot, kommt der gesicherte Stand mit Zeitpunkt nach vorn
// in 'earlier', die letzten EARLIER_KEEP bleiben. Ordnet ein Start falsch zu, holt die Exportseite
// den Stand davor zurück. Ein Stand, der beim Wiederherstellen dasselbe ergäbe wie der neueste
// (verglichen in der Export-Form, ohne Gruppen-IDs), verdrängt keinen älteren.
const EARLIER_KEEP = 3;

async function keepEarlier() {
  const { workspaces, backup, backupPinned, pinnedLater, earlier = [] } = await chrome.storage.local.get(['workspaces', 'backup', 'backupPinned', 'pinnedLater', 'earlier']);
  if (!Array.isArray(workspaces) || !workspaces.length) return;
  const state = { at: Date.now(), workspaces, backup: backup || {}, backupPinned: [...(backupPinned || []), ...(pinnedLater || [])] };
  const content = (e) => JSON.stringify({ ...earlierExchange(e), exported: null });
  if (earlier[0] && content(earlier[0]) === content(state)) return;
  await chrome.storage.local.set({ earlier: [state, ...earlier].slice(0, EARLIER_KEEP) });
}
