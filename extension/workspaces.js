// Hintergrundlogik: Workspaces anlegen, ändern, sortieren und löschen

async function createWs(name) {
  await resumeSwitch();
  const all = await collectAll();
  const { cfg } = all;
  const taken = new Set(cfg.workspaces.map((w) => w.id));
  let id = newId();
  while (taken.has(id)) id = newId();
  const used = new Set(cfg.workspaces.map((w) => w.color));
  const color = COLORS.find((c) => !used.has(c)) || COLORS[cfg.workspaces.length % COLORS.length];
  const ws = { id, name: wsName(name || freeName(cfg.workspaces)), color, emoji: '' };
  const err = exchangeLimitError(
    buildExchange([...all.list, { ws, entries: [] }], all.pinned, chrome.runtime.getURL(''), await getSettings()),
  );
  if (err) throw new Error(err);
  cfg.workspaces.push(ws);
  await saveWorkspaces(cfg.workspaces);
  return ws;
}

// „Workspace n“ mit der kleinsten freien Nummer ab 2 (#387)
function freeName(workspaces) {
  const names = new Set(workspaces.map((w) => w.name));
  let n = 2;
  while (names.has(tr('workspaceN', n))) n++;
  return tr('workspaceN', n);
}

async function updateWs(id, patch) {
  if (!patch || typeof patch !== 'object') return;
  const cfg = await getConfig();
  const ws = cfg.workspaces.find((w) => w.id === id);
  if (!ws) return;
  if (typeof patch.name === 'string') ws.name = patch.name;
  if (typeof patch.color === 'string' && HEX_COLOR.test(patch.color)) ws.color = patch.color;
  if (typeof patch.emoji === 'string') ws.emoji = patch.emoji;
  ws.name = wsName(ws.name);
  await saveWorkspaces(cfg.workspaces);
  iconCache.clear();
  await updateAllIcons();
}

async function reorderWs(ids) {
  if (!Array.isArray(ids)) return;
  const cfg = await getConfig();
  const byId = new Map(cfg.workspaces.map((w) => [w.id, w]));
  const next = [...new Set(ids)].map((id) => byId.get(id)).filter(Boolean);
  for (const w of cfg.workspaces) if (!next.includes(w)) next.push(w);
  await saveWorkspaces(next);
}

// Löscht mehrere Workspaces in einem Zug ('deleted' sammelt sie für „Rückgängig“), Sicherung, Liste
// und Menüs einmal geschrieben (#303); einer bleibt immer. saved: Sicherung je Workspace, die
// statt seiner Ablage gilt, beim Ersetzen per Import für übernommene Fenster (#342).
async function deleteWorkspaces(ids, saved = new Map()) {
  await resumeSwitch();
  const cfg = await getConfig();
  const gone = new Set();
  for (const id of ids) {
    if (cfg.workspaces.length - gone.size < 2) break;
    if (cfg.workspaces.some((w) => w.id === id)) gone.add(id);
  }
  if (!gone.size) return;
  // Der nächste davor, der bleibt, sonst der erste danach
  const fallbackOf = (id) => {
    const idx = cfg.workspaces.findIndex((w) => w.id === id);
    const keep = (w) => !gone.has(w.id);
    return (cfg.workspaces.slice(0, idx).findLast(keep) || cfg.workspaces.slice(idx).find(keep)).id;
  };

  // Fenster, die einen davon zeigen, vorher wegwechseln; danach über alle Fenster stummschalten
  setMuteHint(null);
  const s = await sess();
  for (const [winId, ws] of Object.entries(s.windowWs)) {
    if (gone.has(ws)) await switchTo(Number(winId), fallbackOf(ws));
  }
  const { stash } = await scan();
  const { backup } = await getBackup();
  // Die Sicherung kann bis zu 2 s hinterherhinken: den Stand der Ablagen vor dem Schließen sichern
  const wins = [...gone].map((id) => [id, stash.get(id)]).filter(([, w]) => w);
  const own = [...gone].filter((id) => saved.has(id));
  const fresh = wins.filter(([id]) => !saved.has(id));
  if (fresh.length) {
    const groups = new Map((await chrome.tabGroups.query({})).map((g) => [g.id, g]));
    // Die Wechsel oben haben lastTab der gelöschten Workspaces womöglich noch gesetzt
    const { lastTab } = await sess();
    for (const [id, w] of fresh) backup[id] = backupOf(w, [], groups, lastTab[id], backup[id]);
  }
  for (const id of own) backup[id] = saved.get(id);
  if (fresh.length || own.length) await setLocal({ backup });
  // Scheitert eine Ablage, bleiben ihr Workspace und die noch nicht geschlossenen bestehen
  const done = [...gone].filter((id) => !stash.has(id));
  let error;
  for (const [id, w] of wins) {
    // Bis die Ablage zu ist, stehen ihre Gruppen in 'pendingDelete' für resumeDelete (#271)
    const regroup = await ungroupAll(w, (groups) => chrome.storage.local.set({ pendingDelete: { windowId: w.id, groups } }));
    try {
      // Nur ein geschlossenes Fenster gilt, sonst holte der Abgleich die Ablage zurück
      await whenIdle(() => chrome.windows.remove(w.id)).catch(async (err) => {
        if (GONE.test(err?.message || '')) return;
        await regroup();
        throw err;
      });
      done.push(id);
    } catch (err) {
      error = err;
      break;
    } finally {
      await chrome.storage.local.remove('pendingDelete');
    }
  }

  if (done.length) {
    // In der ursprünglichen Reihenfolge, jeder mit seinem Platz in der Liste, wie sie vor ihm aussah
    const deleted = [];
    const workspaces = [...cfg.workspaces];
    for (const ws of cfg.workspaces.filter((w) => done.includes(w.id))) {
      const index = workspaces.indexOf(ws);
      deleted.push({ ws, index, backup: backup[ws.id] || { stash: [], shown: [] } });
      workspaces.splice(index, 1);
      delete backup[ws.id];
    }
    const lastWs = done.includes(cfg.lastWs) ? { lastWs: fallbackOf(cfg.lastWs) } : {};
    await setLocal({ deleted, workspaces, backup, ...lastWs });
    await buildMenus();
  }
  if (error) throw error;
}

// Wurde das Löschen nach dem Aufheben der Gruppen abgebrochen, bekommt die Ablage sie zurück
async function resumeDelete() {
  const p = await get1('local', 'pendingDelete');
  if (!p) return false;
  const w = (await chrome.windows.getAll({ populate: true })).find((x) => x.id === p.windowId);
  if (w) {
    console.info('[workspaces] lege Gruppen nach abgebrochenem Löschen wieder an');
    const here = new Set(w.tabs.map((t) => t.id));
    await regroup(w.id, p.groups.map((g) => ({ ...g, tabIds: g.tabIds.filter((id) => here.has(id)) })));
  }
  await chrome.storage.local.remove('pendingDelete');
  return true;
}

// Holt die zuletzt gelöschten Workspaces an ihren alten Platz zurück (Tabs aus der Sicherung).
// Ergibt die ID des ersten. Ein Eintrag mit closed (keepClosedWs) füllt seinen noch bestehenden,
// leeren Workspace wieder; seine leere Ablage geht dafür zu.
async function undoDelete() {
  const deleted = await get1('local', 'deleted');
  if (!deleted?.length) return null;
  await resumeSwitch();
  const all = await collectAll();
  const { cfg } = all;
  const { backup } = await getBackup();
  const s = await sess();
  const adding = [...deleted].reverse().filter((d) => !d.closed && !cfg.workspaces.some((w) => w.id === d.ws.id));
  const refill = deleted.filter((d) => d.closed && closedUndoable(d, cfg, s, all.stash, all.mains, backup));
  if (adding.length || refill.length) {
    const list = [...all.list];
    const pinnedFailed = [];
    for (const d of refill) {
      const i = list.findIndex((x) => x.ws.id === d.ws.id);
      list[i] = { ...list[i], entries: backupEntries(d.backup, backup[d.ws.id]?.failed || []) };
    }
    for (const d of adding) {
      list.splice(Math.min(d.index, list.length), 0, { ws: d.ws, entries: backupEntries(d.backup || {}) });
      pinnedFailed.push(...(d.backup?.failed || []).filter((e) => e.p && e.url));
    }
    const err = exchangeLimitError(
      buildExchange(list, [...all.pinned, ...pinnedFailed], chrome.runtime.getURL(''), await getSettings()),
    );
    if (err) throw new Error(err);
  }
  let first = null;
  for (const d of refill) {
    const sw = all.stash.get(d.ws.id);
    if (sw) {
      await whenIdle(() => chrome.windows.remove(sw.id)).catch((err) => {
        if (!GONE.test(err?.message || '')) throw err;
      });
    }
    // Fehlgeschlagene Einträge sind beim Schließen geblieben und gelten, wie sie jetzt sind
    const { failed } = backup[d.ws.id] || {};
    backup[d.ws.id] = { ...d.backup, failed };
    if (!failed?.length) delete backup[d.ws.id].failed;
    first = d.ws.id;
  }
  // Rückwärts: Jeder Eintrag kennt seinen Platz, wie die Liste vor ihm aussah
  for (const d of adding) {
    cfg.workspaces.splice(Math.min(d.index, cfg.workspaces.length), 0, d.ws);
    backup[d.ws.id] = d.backup;
    first = d.ws.id;
  }
  await setLocal({ backup });
  if (adding.length) await saveWorkspaces(cfg.workspaces);
  await chrome.storage.local.remove('deleted');
  return first;
}

// Ob „Rückgängig“ die Tabs eines geschlossenen Fensters noch zurückholt: Sein Workspace besteht
// noch, ist leer, und kein Fenster zeigt ihn
function closedUndoable(d, cfg, s, stash, mains, backup) {
  if (!cfg.workspaces.some((w) => w.id === d.ws.id)) return false;
  const { sw, showing } = windowsOf(d.ws.id, s, stash, mains);
  return !showing.length && !(sw && stashTabsOf(sw).length) && !savedOf(backup[d.ws.id]).length;
}

// Die Einträge in 'deleted', die „Rückgängig“ noch zurückholt
function undoable(deleted, cfg, s, stash, mains, backup) {
  return (deleted || []).filter((d) => !d.closed || closedUndoable(d, cfg, s, stash, mains, backup));
}

// Eins von mehreren Fenstern ist zu und kein anderes zeigt seinen Workspace: Ist der danach leer,
// kommt sein Stand (aus dem Abbild img, vor snapshot() aufrufen) wie beim Löschen in 'deleted' für
// „Rückgängig“ (#395). Nicht für nur neue Tab-Seiten oder eine Ablage mit later; ein älterer
// Eintrag des Workspace gilt dann nicht mehr.
async function keepClosedWs(wsId, img, last, sw) {
  const cfg = await getConfig();
  const ws = cfg.workspaces.find((w) => w.id === wsId);
  const { backup } = await getBackup();
  const b = img ? backupOf(null, [img.win], img.groups, last, backup[wsId]) : backup[wsId];
  if (ws && !(sw && (stashTabsOf(sw).length || backup[wsId]?.later?.length)) && savedOf(b).some((e) => e.url && !isNewTab(e))) {
    return setLocal({ deleted: [{ ws, index: cfg.workspaces.indexOf(ws), backup: b, closed: true }] });
  }
  await forgetClosedWs([wsId]);
}

// Verwirft den Eintrag eines geschlossenen Fensters in 'deleted', der zu einem dieser Workspaces gehört
async function forgetClosedWs(wsIds) {
  const deleted = await get1('local', 'deleted');
  if (deleted?.some((d) => d.closed && wsIds.includes(d.ws.id))) await chrome.storage.local.remove('deleted');
}

async function clearBackup(wsId, keepLater = false) {
  const { backup } = await getBackup();
  // failed bleibt für einen erneuten Versuch, later nur mit keepLater
  const { failed, later } = backup[wsId] || {};
  backup[wsId] = { stash: [], shown: [], ...(failed?.length ? { failed } : {}), ...(keepLater && later?.length ? { later } : {}) };
  await setLocal({ backup });
}
