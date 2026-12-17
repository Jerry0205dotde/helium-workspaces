// Workspaces anlegen, ändern, sortieren, löschen und Rückgängig (#80, #303, #395)

async function createWs(name) {
  await resumeSwitch();
  const all = await collectAll();
  const { cfg } = all;
  const id = freeId(new Set(cfg.workspaces.map((w) => w.id)));
  const used = new Set(cfg.workspaces.map((w) => w.color));
  const color = COLORS.find((c) => !used.has(c)) || COLORS[cfg.workspaces.length % COLORS.length];
  const ws = { id, name: wsName(name || freeName(cfg.workspaces)), color, emoji: '' };
  await assertExchangeLimits([...all.list, { ws, entries: [] }], all.pinned);
  cfg.workspaces.push(ws);
  await saveWorkspaces(cfg.workspaces);
  return ws;
}

function freeName(workspaces) {
  const names = new Set(workspaces.map((w) => w.name));
  let n = 2; // kleinste freie Nummer ab 2 (#387)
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

// Löscht mehrere Workspaces in einem Zug (#303); saved: Stand übernommener Fenster beim Ersetzen (#342)
async function deleteWorkspaces(ids, saved = new Map()) {
  await resumeSwitch();
  const cfg = await getConfig();
  const gone = new Set();
  for (const id of ids) {
    if (cfg.workspaces.length - gone.size < 2) break;
    if (hasWs(cfg, id)) gone.add(id);
  }
  if (!gone.size) return;
  const fallbackOf = (id) => {
    const idx = cfg.workspaces.findIndex((w) => w.id === id);
    const keep = (w) => !gone.has(w.id);
    return (cfg.workspaces.slice(0, idx).findLast(keep) || cfg.workspaces.slice(idx).find(keep)).id;
  };
  setMuteHint(null);
  const s = await sess();
  for (const [winId, ws] of Object.entries(s.windowWs)) if (gone.has(ws)) await switchTo(Number(winId), fallbackOf(ws));
  const [{ stash }, { backup }] = await Promise.all([scan(), getBackup()]);
  const wins = [...gone].map((id) => [id, stash.get(id)]).filter(([, w]) => w);
  const own = [...gone].filter((id) => saved.has(id));
  const fresh = wins.filter(([id]) => !saved.has(id));
  if (fresh.length) {
    const [groups, { lastTab }] = await Promise.all([groupsMap(), sess()]);
    for (const [id, w] of fresh) backup[id] = backupOf(w, [], groups, lastTab[id], backup[id]);
  }
  for (const id of own) backup[id] = saved.get(id);
  if (fresh.length || own.length) await setLocal({ backup });
  const done = [...gone].filter((id) => !stash.has(id));
  let error;
  for (const [id, w] of wins) {
    const regroup = await ungroupAll(w, (groups) => setLocal({ pendingDelete: { windowId: w.id, groups } })); // #271
    try {
      await closeWin(w.id, regroup);
      done.push(id);
    } catch (err) {
      error = err;
      break;
    } finally {
      await delLocal('pendingDelete');
    }
  }
  if (done.length) {
    const deleted = [];
    const workspaces = [...cfg.workspaces];
    for (const ws of cfg.workspaces.filter((w) => done.includes(w.id))) {
      const index = workspaces.indexOf(ws);
      deleted.push({ ws, index, backup: backup[ws.id] || { stash: [], shown: [] } });
      workspaces.splice(index, 1);
      delete backup[ws.id];
    }
    await setLocal({ deleted, workspaces, backup, ...(done.includes(cfg.lastWs) ? { lastWs: fallbackOf(cfg.lastWs) } : {}) });
    await buildMenus();
  }
  if (error) throw error;
}

async function resumeDelete() {
  const p = await get1L('pendingDelete');
  if (!p) return false;
  const w = (await chrome.windows.getAll({ populate: true })).find((x) => x.id === p.windowId);
  if (w) {
    info('lege Gruppen nach abgebrochenem Löschen wieder an');
    const here = new Set(w.tabs.map((t) => t.id));
    await regroup(w.id, p.groups.map((g) => ({ ...g, tabIds: g.tabIds.filter((id) => here.has(id)) })));
  }
  await delLocal('pendingDelete');
  return true;
}

async function undoDelete() {
  const deleted = await get1L('deleted');
  if (!deleted?.length) return null;
  await resumeSwitch();
  const [all, { backup }, s] = await Promise.all([collectAll(), getBackup(), sess()]);
  const { cfg } = all;
  const adding = [...deleted].reverse().filter((d) => !d.closed && !hasWs(cfg, d.ws.id));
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
    await assertExchangeLimits(list, [...all.pinned, ...pinnedFailed]);
  }
  let first = null;
  for (const d of refill) {
    const sw = all.stash.get(d.ws.id);
    if (sw) await closeWin(sw.id);
    const { failed } = backup[d.ws.id] || {};
    const { failed: _, ...rest } = d.backup;
    backup[d.ws.id] = failed?.length ? { ...rest, failed } : rest;
    first = d.ws.id;
  }
  for (const d of adding) {
    cfg.workspaces.splice(Math.min(d.index, cfg.workspaces.length), 0, d.ws);
    backup[d.ws.id] = d.backup;
    first = d.ws.id;
  }
  await setLocal({ backup });
  if (adding.length) await saveWorkspaces(cfg.workspaces);
  await delLocal('deleted');
  return first;
}

function closedUndoable(d, cfg, s, stash, mains, backup) {
  if (!hasWs(cfg, d.ws.id)) return false;
  const { sw, showing } = windowsOf(d.ws.id, s, stash, mains);
  return !showing.length && !(sw && stashTabsOf(sw).length) && !savedOf(backup[d.ws.id]).length;
}
const undoable = (deleted, cfg, s, stash, mains, backup) => (deleted || []).filter((d) => !d.closed || closedUndoable(d, cfg, s, stash, mains, backup));

// Geschlossenes Zweitfenster für „Rückgängig“ aufbewahren (#395)
async function keepClosedWs(wsId, img, last, sw) {
  const [cfg, { backup }] = await Promise.all([getConfig(), getBackup()]);
  const ws = cfg.workspaces.find((w) => w.id === wsId);
  const b = img ? backupOf(null, [img.win], img.groups, last, backup[wsId]) : backup[wsId];
  if (ws && !(sw && (stashTabsOf(sw).length || backup[wsId]?.later?.length)) && savedOf(b).some((e) => e.url && !isNewTab(e))) {
    return setLocal({ deleted: [{ ws, index: cfg.workspaces.indexOf(ws), backup: b, closed: true }] });
  }
  await forgetClosedWs([wsId]);
}
async function forgetClosedWs(wsIds) {
  const deleted = await get1L('deleted');
  if (deleted?.some((d) => d.closed && wsIds.includes(d.ws.id))) await delLocal('deleted');
}

async function clearBackup(wsId, keepLater = false) {
  const { backup } = await getBackup();
  const { failed, later } = backup[wsId] || {};
  backup[wsId] = { stash: [], shown: [], ...(failed?.length ? { failed } : {}), ...(keepLater && later?.length ? { later } : {}) };
  await setLocal({ backup });
}
