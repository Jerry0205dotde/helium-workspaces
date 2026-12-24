// Hintergrundlogik: Suche im Popup über die Tabs aller Workspaces und der Sprung zu einem davon

// Alle Tabs für die Suche. Das Popup fragt sie erst beim ersten Tippen ab, damit es nicht
// langsamer öffnet. Hat ein Workspace Fenster, sind es deren Tabs (id), sonst die Einträge
// seiner Sicherung (i: Stelle in savedOf). Angeheftete gehören zu keinem Workspace (ws: null)
// und kommen aus dem Fenster des Popups. Neue Tab-Seiten sucht niemand.
async function tabIndex(windowId) {
  const [cfg, s, { stash, mains }, { backup }] = await Promise.all([getConfig(), sess(), scan(), getBackup()]);
  windowId = resolveWindowId(windowId, s);
  const out = [];
  const add = (ws, t, ref) => {
    if (urlOf(t) && !isNewTab(t)) out.push({ ws, ...ref, url: urlOf(t), title: t.title || '' });
  };
  for (const t of mains.find((w) => w.id === windowId)?.tabs || []) if (t.pinned) add(null, t, { id: t.id });
  for (const { id } of cfg.workspaces) {
    const { sw, showing } = windowsOf(id, s, stash, mains);
    if (sw || showing.length) for (const w of [...showing, sw]) for (const t of w ? movableTabsOf(w) : []) add(id, t, { id: t.id });
    else savedOf(backup[id]).forEach((e, i) => add(id, e, { i }));
  }
  return out;
}

// Zeigt einen Treffer der Suche. Steht der Tab in einem Hauptfenster, kommt es nach vorn. Liegt
// er in einer Ablage, wechselt das Fenster des Popups dorthin wie bei einem Klick auf den
// Workspace. Ein Eintrag der Sicherung (i) wird dort vorher als zuletzt aktiver markiert, der
// Aufbau zeigt ihn dann zuerst (#351).
async function showTab(windowId, { ws, id, i, url }, shown) {
  await resumeSwitch();
  if (id === undefined) {
    const { backup } = await getBackup();
    const list = savedOf(backup[ws]);
    const want = list[i]?.url === url ? list[i] : list.find((e) => e.url === url);
    if (want && !want.a) {
      for (const e of list) delete e.a;
      want.a = true;
      await setLocal({ backup });
    }
    return showWs(windowId, ws, shown);
  }
  // Inzwischen geschlossen: Das Popup meldet den Fehler und sucht neu
  const tab = await chrome.tabs.get(id);
  const stashWs = stashWsOf({ tabs: await chrome.tabs.query({ windowId: tab.windowId }) });
  if (stashWs) {
    const s = await sess();
    s.lastTab[stashWs] = id;
    await saveSess(s);
    await showWs(windowId, stashWs, shown);
    // Zeigt ein Fenster den Workspace schon, holt showWs nur die Tabs, ohne einen zu aktivieren
    if ((await chrome.tabs.get(id)).active) return;
  }
  const { windowId: at } = await chrome.tabs.update(id, { active: true });
  await loadIfDiscarded(id);
  await chrome.windows.update(at, { focused: true });
}

// Legt einen Workspace an und verschiebt den Tab samt den mit ihm markierten (oder seine Gruppe)
// gleich dorthin. Erst prüfen, dann anlegen: Aus einem Popup- oder Ablage-Fenster und mit einem
// inzwischen geschlossenen Tab verschiebt moveTabToWs nichts, und es bliebe ein leerer Workspace
async function moveTabToNewWs(tabId, group = false) {
  await resumeSwitch();
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t || !(await scan()).mains.some((w) => w.id === t.windowId)) return;
  await moveTabToWs(tabId, (await createWs()).id, group);
}
