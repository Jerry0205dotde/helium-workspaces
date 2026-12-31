// Hintergrundlogik: Sicherung der Tabs aller Workspaces

// Tab-Änderungen werden verzögert gesichert. Wird vorher das letzte Hauptfenster
// geschlossen, sind seine Tabs nicht mehr abfragbar. Deshalb wird bei jeder Änderung
// sofort ein Abbild der Hauptfenster (Tabs und ihre Gruppen) aufgefrischt, aus dem
// onWindowRemoved die fällige Sicherung nachholt.
const image = new Map(); // Fenster-ID → { win, groups }
// Fenster, die gerade schließen (Zeitpunkt): ihr Abbild bleibt, wie es war. Wird das
// Schließen abgebrochen (etwa im Dialog „Seite verlassen?“), gilt das nach 10 s nicht mehr.
const closing = new Map();
const isClosing = (id) => Date.now() - (closing.get(id) ?? -Infinity) < 10000;
let changes = 0; // Tab-Änderungen seit dem Start des Service Workers
let savedChanges = 0; // davon in der Sicherung enthalten
// Selbst geschlossene Tabs, die die Sicherung noch enthält ({ tabId, windowId, url, at }, at ist
// der Stand von changes). repairFromBackup ergänzt sie nicht wieder (#150). Die Adresse
// ist die aus der letzten Sicherung, sonst die aus dem Abbild; fehlt beides, ist sie null.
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
  if (imaging) {
    imageAgain = true;
    return;
  }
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

// Eine Aktion, die mit snapshot() endet, merkt das vorher in storage.session ('snapshotDue').
// Endet der Service Worker, bevor die Sicherung geschrieben ist, holt der Abgleich beim
// Start des nächsten sie nach (#268). Erst eine gelungene Sicherung löscht den Eintrag.
async function markSnapshotDue() {
  await chrome.storage.session.set({ snapshotDue: true });
}

// Während eigener Verschiebungen zählt ein Tab-Ereignis nur: moving() stößt danach einmal
// snapshotSoon() an, statt dass jedes Ereignis das Abbild auffrischt (#299). movingWinChanges
// hält fest, welche Fenster sich dabei geändert haben, damit scopedSnapshot() keine fremden
// Änderungen als gesichert markiert.
let changedMoving = false;
const movingWinChanges = new Set();
// tab: nur die Adresse dieses Tabs hat sich geändert (#347), siehe snapshotSoon
function scheduleSnapshot(tab = null, winId = tab?.windowId ?? null) {
  changes++;
  if (switching) {
    changedMoving = true;
    movingWinChanges.add(winId);
  } else snapshotSoon(tab);
}

// Eine Seite, die laufend ihre Adresse ändert (Karten, manche Feeds, auch per
// history.replaceState), frischte sonst bei jedem Ereignis das Abbild auf und sicherte alle
// 2 s vollständig (#347). Bei einer reinen Adressänderung übernimmt das Abbild deshalb den
// Tab aus dem Ereignis, ohne die Fenster abzufragen, und die Sicherung wartet höchstens
// URL_MAX ms. Jede andere Änderung frischt sofort auf, und ihre Frist von 2 s gilt dann auch
// für die schon wartenden Adressänderungen.
const URL_MAX = 15000;

// Kennt das Abbild das Fenster nicht (etwa eine Ablage, oder nach einem Neustart des
// Service Workers noch gar keins), frischt es auf, höchstens aber alle IMAGE_GAP ms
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
  if (isClosing(tab.windowId)) return; // sein Abbild bleibt, wie es war
  const entry = image.get(tab.windowId);
  const i = entry?.win.tabs.findIndex((t) => t.id === tab.id) ?? -1;
  // Ein neuer Tab, den die laufende Abfrage womöglich noch nicht kennt
  if (i < 0 && entry && imaging) imageAgain = true;
  else if (i < 0) refreshImageSoon();
  else {
    // Ein neues Fensterobjekt: snapshot() rechnet womöglich noch mit dem bisherigen
    entry.win = { ...entry.win, tabs: entry.win.tabs.with(i, tab) };
    // Eine laufende Abfrage kann älter sein als das Ereignis und den Tab zurücksetzen
    if (imaging) imageAgain = true;
  }
}

// Hat die Aktion den Stand inzwischen selbst gesichert, schreibt die verzögerte Sicherung
// ihn nicht noch einmal. Sichert sie nichts, ist eine Aktion abgebrochen: Der Abgleich führt sie zu
// Ende und sichert dann, sonst bliebe die Sicherung stehen
function snapshotSoon(tab = null) {
  if (tab) imageTab(tab);
  else refreshImageNow();
  debounce('snapshot', 300, async () => {
    if (changes <= savedChanges) return;
    // Der Abgleich löst selbst wieder Tab-Ereignisse aus: Nach 20 Fehlschlägen höchstens jede Minute
    if (await snapshot().finally(checkSession)) return;
    // Einen schon anstehenden Abgleich nicht hinausschieben
    if (!due.reconcile && (resumeTries < 20 || Date.now() - resumeTriedAt > 60000)) scheduleReconcile();
  }, tab ? URL_MAX : 2000);
}

// Nach moving(fn, true) und dem snapshot() danach (saved: dessen Ergebnis). Hat er gesichert,
// hat er auch das Abbild aufgefrischt, und die Tab-Ereignisse der Verschiebung sind darin
// enthalten. Sonst (er sicherte nichts oder warf) holt snapshotSoon() beides nach.
function movedSaved(saved) {
  if (switching || !changedMoving) {
    if (!switching) movingWinChanges.clear();
    return;
  }
  changedMoving = false;
  movingWinChanges.clear();
  if (!saved || changes > savedChanges) snapshotSoon();
}

function noteClosed(tabId, windowId) {
  const t = image.get(windowId)?.win.tabs.find((x) => x.id === tabId);
  closedTabs.push({ tabId, windowId, url: savedUrls.get(tabId) ?? (t ? urlOf(t) : null), at: changes });
}

function serTab(t, groups) {
  const e = { url: urlOf(t) || '', title: t.title || '' };
  if (typeof t.groupId === 'number' && t.groupId >= 0) {
    const g = groups.get(t.groupId);
    e.g = String(t.groupId);
    e.gt = g?.title || '';
    e.gc = g?.color || 'grey';
    e.gx = !!g?.collapsed;
  }
  return e;
}

// Der zuletzt aktive Tab eines Workspace trägt in der Sicherung a: true. lastTab in
// storage.session übersteht keinen Browserstart; danach zeigt ein Wechsel diesen Tab statt
// des ersten (#351). Gibt den Tab aus tabs zum markierten Eintrag in entries: dieselbe
// Adresse, so oft davor wie in entries, sonst ihr erstes Vorkommen.
function markedTab(entries, tabs) {
  const i = entries.findIndex((e) => e.a);
  if (i < 0) return null;
  const { url } = entries[i];
  const same = tabs.filter((t) => urlOf(t) === url);
  return same[entries.slice(0, i).filter((e) => e.url === url).length] || same[0] || null;
}

// Der zuletzt aktive unter den Tabs eines Workspace: der aktive in einem Fenster, das ihn
// zeigt (bevorzugt lastTab), sonst lastTab, sonst der in der bisherigen Sicherung markierte
function lastActiveOf(tabs, last, old) {
  return tabs.find((t) => t.id === last && t.active) || tabs.find((t) => t.active) || tabs.find((t) => t.id === last) || markedTab(savedOf(old), tabs);
}

// Die Tabs eines Workspace für die Sicherung, der zuletzt aktive mit a: true
function serMarked(tabs, groups, last, old) {
  const act = lastActiveOf(tabs, last, old);
  return tabs.map((t) => (t === act ? { ...serTab(t, groups), a: true } : serTab(t, groups)));
}

// Die Sicherung eines Workspace aus seinen Fenstern: sw seine Ablage, showing die Hauptfenster,
// die ihn zeigen, old seine bisherige Sicherung (für failed, later und den markierten Tab)
function backupOf(sw, showing, groups, last, old) {
  const { failed, later } = old || {};
  const shownTabs = showing.flatMap(movableTabsOf);
  const all = serMarked([...shownTabs, ...(sw ? stashTabsOf(sw) : [])], groups, last, old);
  const b = { stash: all.slice(shownTabs.length), shown: all.slice(0, shownTabs.length) };
  if (failed?.length) b.failed = failed;
  if (later?.length) b.later = relink(later, savedOf(b));
  return b;
}

// Zurückgestellte Einträge (keepLater) übernehmen den Gruppenschlüssel ihrer schon
// angelegten Geschwister (gs, gleicher Titel und gleiche Farbe) aus saved. Sonst bildeten
// sie beim nächsten Aufbau aus der Sicherung eine zweite Gruppe neben ihnen.
function relink(later, saved) {
  return later.map((e) => {
    const sib = e.gs && saved.find((x) => x.g && x.gt === e.gt && x.gc === e.gc && e.gs.includes(x.url));
    return sib ? { ...e, g: sib.g } : e;
  });
}

// Angeheftete Tabs aller Hauptfenster, jede Adresse so oft, wie sie in einem einzelnen
// Fenster höchstens vorkommt: dieselbe Adresse in zwei Fenstern zählt einmal.
function pinnedOf(mains, groups) {
  const out = [];
  const most = new Map();
  for (const w of mains) {
    const own = new Map();
    for (const e of w.tabs.filter((t) => t.pinned).map((t) => serTab(t, groups))) {
      const n = (own.get(e.url) || 0) + 1;
      own.set(e.url, n);
      if (n > (most.get(e.url) || 0)) {
        most.set(e.url, n);
        out.push(e);
      }
    }
  }
  return out;
}

// IDs der Ablage-Fenster aus stashWins als Strings, für tabs.onRemoved (#349). Jeder, der
// stashWins schreibt, führt sie nach.
const stashWinIds = kept(async () => new Set(Object.keys((await chrome.storage.local.get('stashWins')).stashWins || {})));
const noteStashWins = (stashWins) => stashWinIds.set(new Set(Object.keys(stashWins || {})));

// Hält stashWins für eine einzelne Ablage aktuell (beim Anlegen, Ersetzen oder Verschieben),
// bevor der nächste volle Snapshot läuft.
async function rememberStashWin(windowId, wsId, tabIds) {
  const { stashWins = {} } = await chrome.storage.local.get('stashWins');
  const cur = stashWins[windowId];
  if (cur && cur.ws === wsId && cur.tabs.length === tabIds.length && cur.tabs.every((id, i) => id === tabIds[i])) return;
  stashWins[windowId] = { ws: wsId, tabs: tabIds };
  await setLocal({ stashWins });
  noteStashWins(stashWins);
}

// Trägt die Ablagen aus scan() in stashWins ein, soweit sie dort fehlen oder andere Tabs haben.
// Der Abgleich nach einem Start tut das vor dem ersten Snapshot (#372). Fehlt stashWins und gibt
// es keine Ablage, bleibt es leer: Bis zum ersten Snapshot erkennt repairStashes Ablagen dann
// noch an ihren Tabs. Scheitert das Speichern, etwa an der vollen Speichergrenze, läuft der
// Abgleich trotzdem weiter.
async function noteStashes(stash) {
  if (!stash.size) return;
  const { stashWins = {} } = await chrome.storage.local.get('stashWins');
  let changed = false;
  for (const [ws, w] of stash) {
    const tabs = stashTabsOf(w).map((t) => t.id);
    const cur = stashWins[w.id];
    if (cur?.ws === ws && cur.tabs.length === tabs.length && cur.tabs.every((id, i) => id === tabs[i])) continue;
    stashWins[w.id] = { ws, tabs };
    changed = true;
  }
  if (!changed) return;
  try {
    await setLocal({ stashWins });
    noteStashWins(stashWins);
  } catch (e) {
    console.warn('[workspaces] Ablagen nicht vermerkt', e);
  }
}

// Sichert den Inhalt aller Workspaces, falls ein Fenster verloren geht
// (z. B. wenn das Hauptfenster per X geschlossen wird). gone: das gerade geschlossene
// letzte Hauptfenster aus dem Abbild ({ win, groups, ws }), das noch mitgesichert wird, oder
// der Stand vor einem Wechsel, der noch vermerkt ist (before mit stash, switch.js).
// Gibt zurück, ob gesichert wurde; scheitert das Speichern, wirft es.
async function snapshot(gone) {
  // Wechsel, Tab-Transfer, Aufbau einer Ablage, Löschen (deleteWs), Nachlegen (feedInto)
  // oder nach dem Start (restoreStart) noch nicht abgeschlossen
  // Vermerke, Konfiguration, Laufzeitzustand, Sicherung, Fenster und Gruppen auf einmal statt
  // nacheinander (#390)
  const at = changes;
  const [local, session, { stash, mains: live }, groupList] = await Promise.all([
    chrome.storage.local.get([...LOCAL_MARKS, 'workspaces', 'lastWs', 'backup']),
    chrome.storage.session.get([...SESSION_MARKS, ...SESS_KEYS]),
    scan(),
    chrome.tabGroups.query({}),
  ]);
  if (((session.pendingSwitch || local.pendingSwitch) && !gone?.stash) || local.pendingStash || local.pendingMove) return false;
  // Schließt das letzte Fenster beim Nachlegen (gone), stehen dessen Einträge noch in later: Ein
  // schon angelegter Tab kommt dann höchstens doppelt
  if (local.pendingDelete || (local.pendingFeed && !gone) || session.pendingStart || local.pendingStart) return false;
  const { discarding } = local;
  const cfg = await getConfig(local);
  const s = await sess(session);
  // Ein schließendes Fenster verliert seine Tabs einzeln: stattdessen sein Abbild sichern
  let mains = live.map((w) => (isClosing(w.id) && image.get(w.id)?.win) || w);
  const imageGroups = live.filter((w) => isClosing(w.id)).flatMap((w) => [...(image.get(w.id)?.groups || [])]);
  if (gone) {
    // Nach einem Fenstertausch kann ein Fenster aus dem Stand davor noch offen sein
    const old = [gone.win, ...(gone.stash || []).map(([, w]) => w)].map((w) => w?.id);
    mains = [...mains.filter((w) => !old.includes(w.id)), gone.win];
    s.windowWs[gone.win.id] = gone.ws;
    for (const [ws, w] of gone.stash || []) w ? stash.set(ws, w) : stash.delete(ws);
  }
  // Ohne (zugeordnete) Hauptfenster ist der Zustand im Übergang (Start, Beenden,
  // neues Fenster): alte Sicherung behalten, reconcile sichert danach. Ebenso, wenn ein
  // schließendes Fenster kein Abbild hat: Ihm fehlen womöglich schon Tabs.
  if (!mains.length || mains.some((w) => !s.windowWs[w.id] || (isClosing(w.id) && !image.has(w.id) && w !== gone?.win))) return false;
  if (!gone) {
    remember(live, groupList, true);
    // Seit scan() eingetroffene Adressänderungen (imageTab) nicht mit live überschreiben
    if (changes > at) refreshImageNow();
  }
  const backup = local.backup || {};
  // Schloss das Fenster schon, bevor der Wechsel seine Gruppen kannte, nennt sie die alte Sicherung
  const savedGroups = !gone?.stash ? [] : Object.values(backup).flatMap(savedOf).filter((e) => e.g).map((e) => [Number(e.g), { title: e.gt, color: e.gc, collapsed: e.gx }]);
  const groups = new Map([...savedGroups, ...(gone?.groups || []), ...imageGroups, ...groupList.map((g) => [g.id, g])]);

  for (const ws of cfg.workspaces) {
    const { sw, showing } = windowsOf(ws.id, s, stash, mains);
    if (!sw && !showing.length) continue; // nichts Lebendes → alten Stand behalten
    backup[ws.id] = backupOf(sw, showing, groups, s.lastTab[ws.id], backup[ws.id]);
  }
  for (const k of Object.keys(backup)) {
    if (!cfg.workspaces.some((w) => w.id === k)) delete backup[k];
  }
  // Ablage-Fenster merken, um sie nach einem Neuladen der Erweiterung zu reparieren
  const stashWins = {};
  for (const [ws, w] of stash) stashWins[w.id] = { ws, tabs: stashTabsOf(w).map((t) => t.id) };

  const backupWindows = mains.map((w) => ({
    id: w.id,
    ws: s.windowWs[w.id],
    urls: movableTabsOf(w).map(urlOf),
  }));

  try {
    await setLocal({ backup, stashWins, backupWindows, backupPinned: pinnedOf(mains, groups) });
    noteStashWins(stashWins);
  } catch (e) {
    // Etwa wegen voller Speichergrenze. Die Sicherung bleibt auf dem alten Stand, das
    // Popup weist darauf hin, bis wieder eine gelingt.
    const { backupError } = await chrome.storage.session.get('backupError');
    await chrome.storage.session.set({ backupError: { since: backupError?.since ?? Date.now(), message: String(e?.message || e) } });
    throw e;
  }
  // stashWins kennt jetzt die IDs nach dem Entladen (discard)
  if (discarding !== undefined) await chrome.storage.local.remove('discarding');
  savedChanges = Math.max(savedChanges, at);
  savedUrls = new Map([...mains, ...stash.values()].flatMap((w) => w.tabs.map((t) => [t.id, urlOf(t) || ''])));
  for (let i = closedTabs.length - 1; i >= 0; i--) if (closedTabs[i].at <= savedChanges) closedTabs.splice(i, 1);
  // Während des Speicherns geschlossen: die Sicherung enthält ihn mit dieser Adresse
  for (const c of closedTabs) if (savedUrls.has(c.tabId)) c.url = savedUrls.get(c.tabId);
  await removeSession(['backupError', 'snapshotDue', 'keepShown']);
  return true;
}

// Gezielte Sicherung nach einem Wechsel: schreibt nur die beiden betroffenen Workspaces
// (from und to) aus den bereits abgefragten 2–3 Fenstern neu, ohne windows.getAll. Stehen
// noch ungesicherte Änderungen aus anderen Fenstern aus, zeigt ein weiteres Hauptfenster einen
// der beiden Workspaces oder greift eine Schutzbedingung, fällt sie auf snapshot() zurück.
async function scopedSnapshot(scope) {
  const { from, to, mainWin, fromStashWin, toStashWin, oldMainId, groups, startAt = changes, at = changes } = scope;
  const { local, session } = await getMarks();
  if (session.pendingSwitch || local.pendingSwitch || local.pendingStash || local.pendingMove) return false;
  if (local.pendingDelete || local.pendingFeed || session.pendingStart || local.pendingStart) return false;
  const scopedWins = new Set([mainWin?.id, fromStashWin?.id, toStashWin?.id, oldMainId].filter((x) => x !== undefined));
  if (
    local.discarding !== undefined ||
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

  if (oldMainId !== undefined && oldMainId !== mainWin.id) image.delete(oldMainId);
  const groupList = groups;
  knownGroups = [...knownGroups.filter((g) => g.windowId !== mainWin.id && g.windowId !== oldMainId), ...groupList.filter((g) => g.windowId === mainWin.id)];
  remember([mainWin], groupList);
  const [{ backup }, { stashWins, backupWindows }] = await Promise.all([getBackup(), getStashMeta()]);
  if (mainIds.some((id) => id !== mainWin.id && !backupWindows.some((e) => e.id === id))) return snapshot();
  const groupMap = new Map(groupList.map((g) => [g.id, g]));

  if (fromStashWin) backup[from] = backupOf(fromStashWin, [], groupMap, s.lastTab[from], backup[from]);
  backup[to] = backupOf(toStashWin || null, [mainWin], groupMap, s.lastTab[to], backup[to]);
  for (const k of Object.keys(backup)) {
    if (!cfg.workspaces.some((w) => w.id === k)) delete backup[k];
  }

  if (oldMainId !== undefined && oldMainId !== mainWin.id) delete stashWins[mainWin.id];
  if (fromStashWin) stashWins[fromStashWin.id] = { ws: from, tabs: stashTabsOf(fromStashWin).map((t) => t.id) };
  if (toStashWin) stashWins[toStashWin.id] = { ws: to, tabs: stashTabsOf(toStashWin).map((t) => t.id) };

  const wins = backupWindows.filter((e) => e.id !== mainWin.id && e.id !== oldMainId);
  wins.push({ id: mainWin.id, ws: to, urls: movableTabsOf(mainWin).map(urlOf) });

  const item = {
    backup,
    stashWins,
    backupWindows: wins,
    ...(mainIds.length === 1 ? { backupPinned: pinnedOf([mainWin], groupMap) } : {}),
  };
  try {
    await setLocal(item);
    noteStashWins(stashWins);
  } catch (e) {
    const { backupError } = await chrome.storage.session.get('backupError');
    await chrome.storage.session.set({ backupError: { since: backupError?.since ?? Date.now(), message: String(e?.message || e) } });
    throw e;
  }
  savedChanges = Math.max(savedChanges, at);
  for (const w of [mainWin, fromStashWin, toStashWin]) {
    if (!w) continue;
    for (const t of w.tabs) savedUrls.set(t.id, urlOf(t) || '');
  }
  for (let i = closedTabs.length - 1; i >= 0; i--) {
    if (closedTabs[i].at <= savedChanges && scopedWins.has(closedTabs[i].windowId)) closedTabs.splice(i, 1);
  }
  for (const c of closedTabs) if (savedUrls.has(c.tabId)) c.url = savedUrls.get(c.tabId);
  await removeSession(['backupError', 'snapshotDue', 'keepShown']);
  return true;
}

// ---------------------------------------------------------------- Frühere Stände (#189)

// Beim Browserstart, vor dem ersten Snapshot, kommt der gesicherte Stand (Workspaces,
// Sicherung, angeheftete Tabs) mit Zeitpunkt nach vorn in 'earlier' (storage.local), die
// letzten EARLIER_KEEP bleiben. Ordnet ein Start falsch zu und überschreibt der nächste
// Snapshot die Sicherung, holt die Exportseite den Stand davor zurück. Ein Stand, dessen
// Wiederherstellen dasselbe ergäbe wie der neueste, verdrängt keinen älteren. Verglichen
// wird deshalb die Export-Form, in der Gruppen-IDs nach einem Neustart nicht abweichen.
const EARLIER_KEEP = 3;

async function keepEarlier() {
  const { workspaces, backup, backupPinned, pinnedLater, earlier = [] } = await chrome.storage.local.get([
    'workspaces',
    'backup',
    'backupPinned',
    'pinnedLater',
    'earlier',
  ]);
  if (!Array.isArray(workspaces) || !workspaces.length) return;
  const state = { at: Date.now(), workspaces, backup: backup || {}, backupPinned: [...(backupPinned || []), ...(pinnedLater || [])] };
  const content = (e) => JSON.stringify({ ...earlierExchange(e), exported: null });
  if (earlier[0] && content(earlier[0]) === content(state)) return;
  await chrome.storage.local.set({ earlier: [state, ...earlier].slice(0, EARLIER_KEEP) });
}
