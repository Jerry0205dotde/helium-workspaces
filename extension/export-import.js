// Export und Import (Dateiformat in exchange.js)

const tagGroups = (list, p) => list.filter((e) => e.url).map((e) => (e.g ? { ...e, g: p + e.g } : e));
const backupEntries = (b, failed = b?.failed || []) => [...tagGroups(savedOf(b), 'a'), ...tagGroups(failed.filter((e) => !e.p), 'f')];
const wsMeta = (w) => ({ name: w.name, color: w.color, emoji: w.emoji });

async function assertExchangeLimits(list, pinned) {
  const err = exchangeLimitError(buildExchange(list, pinned, chrome.runtime.getURL(''), await getSettings()));
  if (err) throw new Error(err);
}

async function collectAll() {
  const [cfg, s, { stash, mains }, { backup, backupPinned, pinnedLater }, groups] = await Promise.all([
    getConfig(),
    sess(),
    scan(),
    getBackup(),
    groupsMap(),
  ]);
  const list = cfg.workspaces.map((ws) => {
    const { sw, showing } = windowsOf(ws.id, s, stash, mains);
    const b = backup[ws.id] || {};
    const live = !!sw || showing.length > 0;
    const open = live ? [...tabsOfWins(sw, showing).map((t) => serTab(t, groups)), ...(b.later || [])] : savedOf(b);
    const failed = b.failed || [];
    const tagged = tagGroups(open, 'a');
    return { ws, live, open: tagged.length, failed: failed.length, entries: [...tagged, ...tagGroups(failed.filter((e) => !e.p), 'f')], pinnedFailed: failed.filter((e) => e.p) };
  });
  const pins = (wins) => [...(mains.length ? pinnedOf(wins, groups) : backupPinned), ...pinnedLater].filter((e) => e.url);
  const pinnedOpen = pins(mains);
  const pinnedFirst = pins(mains.slice(0, 1));
  const pinnedFailed = list.flatMap((x) => x.pinnedFailed).filter((e) => e.url);
  return { cfg, mains, stash, stashes: [...stash.values()], groups, list, pinned: [...pinnedOpen, ...pinnedFailed], pinnedOpen, pinnedFirst, pinnedFailed };
}

async function exportAll() {
  await resumeSwitch();
  const { list, pinned } = await collectAll();
  return buildExchange(list, pinned, chrome.runtime.getURL(''), await getSettings());
}

function earlierExchange(e) {
  const list = e.workspaces.map((ws) => ({ ws, entries: backupEntries(e.backup[ws.id] || {}) }));
  const pinnedFailed = e.workspaces.flatMap((ws) => (e.backup[ws.id]?.failed || []).filter((x) => x.p));
  const data = buildExchange(list, [...e.backupPinned, ...pinnedFailed].filter((x) => x.url), chrome.runtime.getURL(''));
  data.exported = new Date(e.at).toISOString();
  return data;
}

async function earlierStates() {
  return ((await get1L('earlier')) || []).map((e) => {
    const data = earlierExchange(e);
    return { at: e.at, workspaces: data.workspaces.length, tabs: data.workspaces.reduce((n, w) => n + w.tabs.length, 0), pinned: data.pinned.length };
  });
}

async function earlierText(at) {
  const e = ((await get1L('earlier')) || []).find((x) => x.at === at);
  if (!e) throw new Error(tr('earlierGone'));
  return JSON.stringify(earlierExchange(e));
}

// Einstellungen im Export (#161)
async function getSettings() {
  const [muteStash, unloadAfter, autoBackup] = await Promise.all([get1L('muteStash'), getUnloadAfter(), getAutoBackup()]);
  return { muteStash: !!muteStash, unloadAfter, autoBackup };
}
async function applySettings(settings) {
  const now = await getSettings();
  const changed = Object.entries(settings).filter(([k, v]) => now[k] !== v);
  if (!changed.length) return 0;
  await setLocal(Object.fromEntries(changed));
  await scheduleUnload(changed.some(([k]) => k === 'unloadAfter'));
  await scheduleAutoBackup();
  return changed.length;
}

function planImport(data, all, mode = 'merge') {
  const byId = new Map(all.list.map((x) => [x.ws.id, x]));
  const used = new Set();
  const pick = (t, by) => {
    if (!t || used.has(t.ws.id)) return null;
    used.add(t.ws.id);
    return { target: t, by };
  };
  const match = data.workspaces.map((imp) => (imp.id ? pick(byId.get(imp.id), 'id') : null));
  data.workspaces.forEach((imp, i) => {
    if (!match[i]) match[i] = pick(all.list.find((x) => !used.has(x.ws.id) && x.ws.name.trim() === imp.name), 'name');
  });
  const failed = mode === 'replace' ? [] : all.pinnedFailed;
  const missing = new Set(missingIn(data.pinned, [...all.pinnedOpen, ...failed]).map((e) => e.url));
  return {
    merge: data.workspaces.map((imp, i) => ({
      imp,
      target: match[i]?.target || null,
      by: match[i]?.by || null,
      add: match[i] ? missingIn(imp.tabs, match[i].target.entries) : imp.tabs,
    })),
    pinnedAdd: missingIn(data.pinned.filter((e) => missing.has(e.url)), [...all.pinnedFirst, ...failed]),
  };
}

// Beim Ersetzen offene Fenster mit >50 % passenden Tabs übernehmen (#156, #248)
function planAdopt(data, wins) {
  const pairs = [];
  for (const win of wins) {
    const have = movableTabsOf(win).filter((t) => !isNewTab(t)).map((t) => ({ url: urlOf(t) }));
    if (!have.length) continue;
    data.workspaces.forEach((imp, i) => {
      const want = imp.tabs.filter((e) => !isNewTab(e));
      if (have.length * 2 > want.length && countHits(have, want) === have.length) pairs.push({ win, i, hits: have.length });
    });
  }
  return pairUp(pairs.sort((a, b) => b.hits - a.hits), (p) => p.i, (p) => p.win);
}

// Minimierte Hauptfenster beim Ersetzen: nur weg, wenn ein Hauptfenster mit ihren Pins bleibt (#265, #380)
function planGone(all, adopt) {
  const adopted = new Set(adopt.values());
  const pins = (w) => w.tabs.filter((t) => t.pinned).map((t) => ({ url: urlOf(t) }));
  const kind = (w) => (w.state !== 'minimized' ? null : adopted.has(w) ? 'stash' : movableTabsOf(w).every(isNewTab) ? 'close' : null);
  const stays = all.mains.filter((w) => !kind(w));
  const gone = new Map();
  for (const w of all.mains.filter(kind).sort((a, b) => pins(b).length - pins(a).length || adopted.has(b) - adopted.has(a))) {
    if (stays.some((m) => !missingIn(pins(w), pins(m)).length)) gone.set(w, kind(w));
    else stays.push(w);
  }
  return gone;
}

const showsAdopted = (win, gone) => !gone.has(win) && !win.tabs.some(isStashTab);
const keptIn = (adopt) => [...adopt.values()].reduce((n, w) => n + movableTabsOf(w).filter(urlOf).length, 0);

function matchGroups(entries, tabs, groups) {
  const want = groupBy(entries, (e) => e.g || null);
  const have = groupBy(tabs, (t) => (t.groupId >= 0 ? t.groupId : null), (t) => ({ url: urlOf(t) }));
  const pairs = [];
  const same = (e, g) => {
    const p = groupProps(e);
    return g ? 2 * (g.title === p.title) + 2 * (g.color === p.color) + (g.collapsed === p.collapsed) : 0;
  };
  for (const [g, list] of want) {
    for (const [id, live] of have) {
      const hits = countHits(list, live);
      if (hits) pairs.push({ g, id, hits, same: same(list[0], groups.get(id)) });
    }
  }
  return pairUp(pairs.sort((a, b) => b.hits - a.hits || b.same - a.same), (p) => p.g, (p) => p.id);
}

function matchTabs(entries, tabs, groups) {
  const to = matchGroups(entries, tabs, groups);
  const passes = [
    [(e) => JSON.stringify([e.url, e.g ? to.get(e.g) ?? null : -1]), (t) => JSON.stringify([urlOf(t), t.groupId])],
    [(e) => e.url, urlOf],
  ];
  const match = entries.map(() => null);
  const used = new Set();
  for (const [keyOf, tabKey] of passes) {
    const free = groupBy(tabs, (t) => (used.has(t) ? null : tabKey(t)));
    entries.forEach((e, i) => {
      const t = !match[i] && free.get(keyOf(e))?.shift();
      if (t) {
        match[i] = t;
        used.add(t);
      }
    });
  }
  return match;
}

function sameLayout(entries, tabs, all) {
  const key = new Map();
  const seen = new Set();
  for (const [k, t] of tabs.entries()) {
    const e = entries[k];
    if ((k && t.index < tabs[k - 1].index) || !e.g !== t.groupId < 0) return false;
    if (!e.g) continue;
    if (!key.has(e.g)) {
      if (seen.has(t.groupId)) return false;
      key.set(e.g, t.groupId);
      seen.add(t.groupId);
    }
    if (key.get(e.g) !== t.groupId) return false;
  }
  return all.every((t) => !seen.has(t.groupId) || tabs.includes(t));
}

// Übernommenes Fenster in Reihenfolge & Gruppen der Datei bringen (#218, #230, #231)
async function arrangeAdopted(entries, win) {
  const windowId = win.id;
  const [liveTabs, groups] = await Promise.all([tabsOf(windowId).catch(() => null), groupsMap({ windowId }).catch(() => new Map())]);
  const all = movableTabsOf({ tabs: liveTabs || win.tabs });
  const match = matchTabs(entries, all, groups);
  const pairs = entries.map((e, i) => ({ e, t: match[i] })).filter((p) => p.t);
  const fail = (err) => warn('übernommenes Fenster nicht angeordnet', err);
  if (sameLayout(pairs.map((p) => p.e), pairs.map((p) => p.t), all)) {
    const done = new Set();
    for (const { e, t } of pairs) {
      if (!e.g || done.has(t.groupId)) continue;
      done.add(t.groupId);
      const want = groupProps(e);
      const g = groups.get(t.groupId);
      if (!g || Object.keys(want).some((k) => g[k] !== want[k])) await whenIdle(() => chrome.tabGroups.update(t.groupId, want)).catch(fail);
    }
  } else {
    try {
      const grouped = all.filter((t) => t.groupId >= 0).map((t) => t.id);
      if (grouped.length) await whenIdle(() => chrome.tabs.ungroup(grouped));
      if (pairs.length) await whenIdle(() => chrome.tabs.move(pairs.map((p) => p.t.id), { index: all[0]?.index ?? 0 }));
    } catch (err) {
      fail(err);
    }
    for (const members of groupBy(pairs, (p) => p.e.g || null).values()) await groupEntry(members.map((m) => m.t.id), windowId, members[0].e).catch(fail);
  }
  return entries.filter((e, i) => !match[i]);
}

async function adoptWindows(data, ids, adopt, gone, stamp) {
  const s = await sess();
  for (const [i, win] of adopt) {
    const id = ids[i];
    const imp = data.workspaces[i];
    delete s.prevWs[win.id];
    const st = stashTabOf(win);
    if (st || gone.has(win)) {
      delete s.windowWs[win.id];
      await saveSess(s);
      if (st) await chrome.tabs.update(st.id, { url: `${urlOf(st).split('#')[0]}#${id}` });
      else await moving(() => createStashTab(win.id, id));
      await rememberStashWin(win.id, id, tabIdsOf(win));
    } else {
      s.windowWs[win.id] = id;
      await saveSess(s);
    }
    const add = await moving(() => arrangeAdopted(imp.tabs, win));
    if (add.length) await keepLater(id, importEntries(add, stamp, { from: imp.tabs, join: true }), 'saved'); // #184, #234
  }
}

function projectImport(data, all, plan, mode, settings, extOrigin, adopt) {
  const keep = (e) => e.url && !isOwnPage(e.url, extOrigin);
  const taken = new Set(all.cfg.workspaces.map((w) => w.id));
  const nextId = (imp) => {
    let id = imp.id && !taken.has(imp.id) ? imp.id : '00000000';
    for (let n = 0; taken.has(id); ) id = String(++n).padStart(8, '0');
    taken.add(id);
    return id;
  };
  let list;
  if (mode === 'replace') {
    const gone = planGone(all, adopt);
    const shown = [...adopt].filter(([, w]) => showsAdopted(w, gone)).map(([i]) => i);
    const target = Math.max(0, data.workspaces.findIndex((_, i) => !shown.includes(i)));
    const adopted = new Set(adopt.values());
    const extraWins = all.mains.filter((w) => !adopted.has(w) && !gone.has(w)).length;
    list = data.workspaces.map((imp, i) => {
      const entries = [...importEntries(imp.tabs, 'i0')];
      const win = adopt.get(i);
      if (win) entries.push(...tagGroups(missingIn(movableTabsOf(win).map((t) => serTab(t, all.groups)).filter(keep), imp.tabs), 'k'));
      if (i === target && extraWins > 0) {
        const blanks = shown.includes(target) || !imp.tabs.length ? extraWins : extraWins - 1;
        for (let k = 0; k < blanks; k++) entries.push({ url: 'chrome://newtab/', title: '' });
      }
      return { ws: { id: nextId(imp), ...wsMeta(imp) }, entries };
    });
  } else {
    const byTarget = new Map(plan.merge.filter((m) => m.target).map((m) => [m.target.ws.id, m]));
    list = [
      ...all.list.map((x) => {
        const m = byTarget.get(x.ws.id);
        return { ws: x.ws, entries: m?.add.length ? [...x.entries, ...importEntries(m.add, 'i0', { from: m.imp.tabs, existing: x.entries })] : x.entries };
      }),
      ...plan.merge.filter((m) => !m.target).map((m) => ({ ws: { id: nextId(m.imp), ...wsMeta(m.imp) }, entries: importEntries(m.imp.tabs, 'i0') })),
    ];
  }
  const basePinned = (mode === 'replace' ? all.pinnedOpen : all.pinned).filter(keep);
  return buildExchange(list, [...basePinned, ...missingIn(data.pinned, basePinned)], extOrigin, { ...settings, ...data.settings });
}

async function prepareImport(text, mode = 'merge', withAdopt = true) {
  const extOrigin = chrome.runtime.getURL('');
  const data = parseExchange(text, extOrigin);
  if (INCOGNITO) delete data.settings.autoBackup;
  await resumeSwitch();
  const [all, now] = await Promise.all([collectAll(), getSettings()]);
  const plan = planImport(data, all, mode);
  const adopt = withAdopt ? planAdopt(data, [...all.mains, ...all.stashes]) : null;
  return { extOrigin, data, all, now, plan, adopt };
}

async function previewImport(text) {
  const { extOrigin, data, all, now, plan, adopt } = await prepareImport(text);
  return {
    exported: data.exported,
    settings: Object.entries(data.settings).map(([key, value]) => ({ key, value, changed: now[key] !== value })),
    keep: keptIn(adopt),
    pinned: data.pinned.length,
    pinnedAdd: plan.pinnedAdd.length,
    mergeError: exchangeLimitError(projectImport(data, all, plan, 'merge', now, extOrigin)),
    replaceError: exchangeLimitError(projectImport(data, all, plan, 'replace', now, extOrigin, adopt)),
    workspaces: plan.merge.map(({ imp, target, by, add }) => ({ ...wsMeta(imp), tabs: imp.tabs.length, groups: imp.groups, target: target && { name: target.ws.name, by }, add: add.length })),
    current: all.list.map((x) => ({ name: x.ws.name, open: x.open, failed: x.failed })),
  };
}

function importEntries(tabs, stamp, { from = tabs, existing = [], join = false } = {}) {
  const gs = groupBy(from, (e) => e.g || null, (e) => e.url);
  const key = new Map();
  const taken = new Set();
  return tabs.map((e) => {
    if (!e.g) return e;
    const sib = gs.get(e.g);
    if (!key.has(e.g)) {
      const same = existing.find((x) => x.g && !taken.has(x.g) && x.gt === e.gt && x.gc === e.gc && sib.includes(x.url));
      if (same) taken.add(same.g);
      key.set(e.g, same ? same.g : `${stamp}:${e.g}`);
    }
    return { ...e, g: key.get(e.g), ...(join ? { gs: sib } : {}) };
  });
}

async function importExchange(text, mode, confirmed) {
  if (mode !== 'merge' && mode !== 'replace') throw new Error(tr('importModeUnknown'));
  if (mode === 'replace' && !confirmed) throw new Error(tr('importReplaceUnconfirmed'));
  const { extOrigin, data, all, now, plan, adopt } = await prepareImport(text, mode, mode === 'replace');
  const limitErr = exchangeLimitError(projectImport(data, all, plan, mode, now, extOrigin, adopt));
  if (limitErr) throw new Error(limitErr);
  const stamp = `i${Date.now().toString(36)}`;
  setMuteHint(null);
  const [cfg, { backup, pinnedLater }] = await Promise.all([getConfig(), getBackup()]);
  const taken = new Set(cfg.workspaces.map((w) => w.id));
  const res = { created: 0, merged: 0, added: 0, skipped: 0, failed: 0, removed: 0, closed: 0, settings: 0 };
  const mergedLive = new Map();
  let adoptedIds = [];
  const addWs = (imp) => {
    const id = freeId(taken, imp.id);
    cfg.workspaces.push({ id, ...wsMeta(imp) });
    backup[id] = { stash: importEntries(imp.tabs, stamp), shown: [] };
    res.created++;
    res.added += imp.tabs.length;
    return id;
  };
  const saveAdded = async () => {
    await setLocal({ backup, workspaces: cfg.workspaces, ...(plan.pinnedAdd.length ? { pinnedLater: [...pinnedLater, ...plan.pinnedAdd] } : {}) });
    await buildMenus();
  };

  if (mode === 'replace') {
    const oldIds = cfg.workspaces.map((w) => w.id);
    const ids = data.workspaces.map(addWs);
    adoptedIds = [...adopt.keys()].map((i) => ids[i]);
    await saveAdded();
    const s = await sess();
    const adoptedWins = new Set([...adopt.values()].map((w) => w.id));
    const saved = new Map(); // Stand für „Rückgängig“ vor Übernahme (#342, #385)
    for (const id of oldIds) {
      const { sw, showing } = windowsOf(id, s, all.stash, all.mains);
      if (showing.some((w) => adoptedWins.has(w.id)) || (sw && adoptedWins.has(sw.id))) saved.set(id, backupOf(sw, showing, all.groups, s.lastTab[id], backup[id]));
    }
    const gone = planGone(all, adopt);
    await adoptWindows(data, ids, adopt, gone, stamp);
    const shown = [...adopt].filter(([, w]) => showsAdopted(w, gone)).map(([i]) => ids[i]);
    const target = ids.find((id) => !shown.includes(id)) ?? ids[0];
    let blanks = 0;
    for (const w of all.mains) {
      if (adoptedWins.has(w.id)) continue;
      if (gone.has(w)) {
        blanks += movableTabsOf(w).length;
        const s2 = await sess();
        delete s2.windowWs[w.id];
        delete s2.prevWs[w.id];
        await saveSess(s2);
        await chrome.windows.remove(w.id).catch(noop);
      } else await switchTo(w.id, target);
    }
    await deleteWorkspaces(oldIds, saved);
    await setLocal({ lastWs: shown[0] ?? target });
    Object.assign(res, { removed: oldIds.length, kept: keptIn(adopt), closed: all.list.reduce((n, x) => n + x.open, 0) - keptIn(adopt) - blanks });
  } else {
    for (const m of plan.merge) {
      if (!m.target) {
        addWs(m.imp);
        continue;
      }
      res.skipped += m.imp.tabs.length - m.add.length;
      if (!m.add.length) continue;
      res.merged++;
      const b = backupSlot(backup, m.target.ws.id);
      const existing = savedOf(b);
      if (m.target.live) {
        b.later = [...(b.later || []), ...importEntries(m.add, stamp, { from: m.imp.tabs, existing, join: true })]; // #234
        mergedLive.set(m.target.ws.id, m.add.length);
      } else b.stash = [...(b.stash || []), ...importEntries(m.add, stamp, { from: m.imp.tabs, existing })];
      res.added += m.add.length;
    }
    await saveAdded();
  }
  res.settings = await applySettings(data.settings);
  await updateAllIcons();
  await snapshot();
  const fed = await feedLater();
  for (const [ws, count] of mergedLive) {
    const f = Math.min(fed.failed.get(ws) || 0, count);
    res.added -= f;
    res.failed += f;
  }
  for (const ws of adoptedIds) res.failed += fed.failed.get(ws) || 0;
  const pinnedFailed = Math.min(fed.pinnedFailed, plan.pinnedAdd.length);
  return Object.assign(res, { pinned: plan.pinnedAdd.length - pinnedFailed, failed: res.failed + pinnedFailed, pinnedSkipped: data.pinned.length - plan.pinnedAdd.length });
}
