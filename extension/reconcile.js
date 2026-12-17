// Abgleich von Fenstern und Workspaces nach Start, Neuladen oder Fensterschließen

// Ordnet neue Hauptfenster einem Workspace zu: 1. Tab-Herkunft, 2. Fenster-ID, 3. URL-Score, 4. lastWs (guessed)
function assignWindows(wins, s, cfg, entries, guessed = new Set()) {
  const result = new Map();
  const rest = [];
  for (const win of wins) {
    const o = win.tabs.map((t) => s.tabOrigin[t.id]).find((x) => x && hasWs(cfg, x));
    if (o) result.set(win.id, o);
    else rest.push(win);
  }
  const used = new Set();
  for (const win of rest) {
    const i = entries.findIndex((e, j) => e.id === win.id && !used.has(j) && hasWs(cfg, e.ws));
    if (i < 0) continue;
    result.set(win.id, entries[i].ws);
    used.add(i);
  }
  const valid = entries.map((e, i) => ({ ...e, i })).filter((e) => hasWs(cfg, e.ws) && !used.has(e.i));
  const df = tally(valid.flatMap((e) => [...new Set(e.urls)]));
  const pairs = [];
  for (const win of rest) {
    if (result.has(win.id)) continue;
    const urls = movableTabsOf(win).filter((t) => !isNewTab(t)).map(urlOf).filter(Boolean);
    for (const e of valid) {
      const take = bagOf(e.urls);
      let score = 0;
      let hits = 0;
      for (const u of urls) {
        if (!take(u)) continue;
        score += 1 / df.get(u);
        hits++;
      }
      if (e.closed && hits * 2 <= Math.max(urls.length, e.urls.length)) continue;
      if (score > 0) pairs.push({ win: win.id, e, score, diff: Math.abs(e.urls.length - urls.length) });
    }
  }
  for (const [winId, e] of pairUp(pairs.sort((a, b) => b.score - a.score || a.diff - b.diff), (p) => p.win, (p) => p.e)) {
    result.set(winId, e.ws);
    used.add(e.i);
  }
  for (const i of [...used].sort((a, b) => b - a)) entries.splice(i, 1);
  for (const win of rest) {
    if (result.has(win.id)) continue;
    result.set(win.id, cfg.lastWs);
    guessed.add(win.id);
  }
  return result;
}

// Stellt Ablage-Seiten wieder her, die Chromium beim Neuladen schließt (#265, #269, #322, #372)
async function repairStashes() {
  const { stashWins, pendingStash, pendingMove, pendingFeed: feeding, discarding, pendingSwitch, pendingStart } = await getL(['stashWins', ...LOCAL_MARKS]);
  let reloaded = null;
  const isReloaded = async () => (reloaded ??= await getS(['entriesUntil', 'browserStart']).then((r) => r.entriesUntil === undefined && !r.browserStart));
  if (!stashWins && !pendingStash?.windowId && !pendingMove?.isStash && !(await isReloaded())) return false;
  const [cfg, s, { stash, mains }] = await Promise.all([getConfig(), sess(), scan()]);
  const busy = [
    pendingStart?.windowId,
    pendingSwitch?.windowId,
    pendingSwitch?.swap?.into,
    pendingSwitch?.swap?.spare,
    pendingMove?.fromWindowId,
    !pendingMove?.isStash && pendingMove?.targetWindowId,
  ];
  const unknown = mains.filter((w) => !s.windowWs[w.id] && !stashWins?.[w.id] && !busy.includes(w.id));
  const known = unknown.length && (await isReloaded()) ? await stashesByTabs(unknown, cfg, stash, stashWins, mains) : new Map();
  let repaired = false;
  for (const w of mains) {
    if (s.windowWs[w.id] || busy.includes(w.id)) continue;
    const fromStash = pendingStash?.windowId === w.id ? { ws: pendingStash.ws, tabs: [] } : null;
    const fromMove = pendingMove?.isStash && pendingMove.targetWindowId === w.id ? { ws: pendingMove.to, tabs: [] } : null;
    const rec = stashWins?.[w.id] || fromStash || fromMove || known.get(w.id);
    if (!rec || !hasWs(cfg, rec.ws)) continue;
    const ids = new Set(rec.tabs);
    const incoming = [...(fromMove ? pendingMove.tabs : []), ...(pendingSwitch?.from === rec.ws ? pendingSwitch.oldTabs : [])];
    const own = movableTabsOf(w);
    const taken = pendingSwitch?.to === rec.ws && !w.tabs.some((t) => ids.has(t.id));
    const blank = (!ids.size || taken) && own.every((t) => isNewTab(t) && !incoming.includes(t.id));
    const fed = feeding?.windowId === w.id && feeding.ws === rec.ws;
    const replaced = [].concat(discarding ?? []).some((id) => ids.has(id));
    if (!blank && !fed && !fromStash && !replaced && !rec.link && !rec.byTabs && !w.tabs.some((t) => ids.has(t.id) || incoming.includes(t.id))) continue;
    await moving(async () => {
      await createStashTab(w.id, rec.ws);
      if (blank) await removeTabs(own);
    });
    repaired = true;
  }
  return repaired;
}

// Erkennt Ablagen ohne stashWins-Eintrag nach frühem Neuladen anhand ihrer gesicherten Tabs (#372)
async function stashesByTabs(unknown, cfg, stash, stashWins, mains) {
  const [{ backup }, { backupWindows = [] }] = await Promise.all([getBackup(), getL('backupWindows')]);
  const wins = unknown.filter((w) => !backupWindows.some((e) => e.id === w.id));
  const has = new Set([...stash.keys(), ...mains.filter((w) => stashWins?.[w.id]).map((w) => stashWins[w.id].ws)]);
  const urls = (list) => list.filter((u) => u && !isNewTab({ url: u }));
  const lists = [
    ...cfg.workspaces.flatMap((ws) => [
      { ws: ws.id, stash: true, urls: urls((backup[ws.id]?.stash || []).map((e) => e.url)) },
      { ws: ws.id, stash: false, urls: urls((backup[ws.id]?.shown || []).map((e) => e.url)) },
    ]),
    ...backupWindows.map((e) => ({ ws: e.ws, stash: false, urls: urls(e.urls || []) })),
  ].filter((l) => l.urls.length);
  const picks = [];
  for (const w of wins) {
    const own = urls(movableTabsOf(w).map(urlOf));
    let best = null;
    let tie = false;
    for (const l of lists) {
      const hits = countHits(l.urls, own, (u) => u);
      const missing = l.urls.length - hits;
      if (!hits) continue;
      if (!best || hits > best.hits || (hits === best.hits && missing < best.missing)) {
        best = { ...l, hits, missing };
        tie = false;
      } else if (hits === best.hits && missing === best.missing) tie = true;
    }
    if (best?.stash && !tie && !best.missing && best.hits * 2 > own.length && !has.has(best.ws)) picks.push([best.ws, w]);
  }
  const found = new Map();
  for (const [ws, list] of groupBy(picks, ([id]) => id, ([, w]) => w)) {
    const minimized = list.filter((w) => w.state === 'minimized');
    const w = list.length === 1 ? list[0] : minimized.length === 1 ? minimized[0] : null;
    if (w) found.set(w.id, { ws, tabs: [], byTabs: true });
  }
  return found;
}

// Voller Abgleich beim Worker-Start nur bei Fälligem nötig (#301, #349)
async function reconcileDue() {
  const hasVal = (o) => Object.values(o).some((v) => v != null);
  const { entriesUntil, ...ses } = await getS([...SESSION_MARKS, 'entriesUntil', 'snapshotDue', 'startCopies', 'keepShown']);
  if (entriesUntil === undefined || Date.now() <= entriesUntil || hasVal(ses)) return true;
  const { hasLater, pinnedLater, ...loc } = await getL([...LOCAL_MARKS, 'pinnedLater', 'hasLater']);
  return hasVal(loc) || !!pinnedLater?.length || !!hasLater;
}

let resumeTries = 0;
async function reconcile() {
  let changed = false;
  try {
    if (await repairStashes()) changed = true;
    if (await resumeSwitch()) changed = true;
    resumeTries = 0;
  } catch (err) {
    warn('Wechsel noch nicht abschließbar:', err);
    if (++resumeTries < 20) scheduleReconcile();
    return;
  }
  const [cfg, s] = await Promise.all([getConfig(), sess()]);
  let { stash, mains, dups } = await scan();
  const rescan = async () => {
    ({ stash, mains, dups } = await scan());
    changed = true;
  };

  let { entries, entriesUntil, browserStart } = await getS(['entries', 'entriesUntil', 'browserStart']);
  if (entriesUntil === undefined) {
    entries = (await get1L('backupWindows')) || [];
    entriesUntil = Date.now() + 20000;
  }
  const starting = Date.now() <= entriesUntil;

  // Ohne Sitzungswiederherstellung fasst Chromium angeheftete Tabs mehrerer Fenster zusammen
  if (starting && browserStart && !stash.size) {
    let merged = false;
    const backupUrls = (await getBackup()).backupPinned.map((e) => e.url);
    const keep = tally(backupUrls);
    for (const w of mains) {
      const pins = w.tabs.filter((t) => t.pinned);
      const take = bagOf([...backupUrls, ...new Set(pins.map(urlOf).filter((u) => !keep.has(u)))]);
      const extra = pins.filter((t) => !take(urlOf(t)));
      if (!extra.length) continue;
      await moving(() => chrome.tabs.remove(extra.map((t) => t.id)));
      merged = true;
    }
    if (merged) await rescan();
  }

  for (const d of dups) {
    await moveOrdered(stashTabsOf(d), stash.get(stashWsOf(d)).id);
    await chrome.windows.remove(d.id).catch(noop);
  }
  if (dups.length) await rescan();
  if (starting) await noteStashes(stash); // #372

  for (const wsId of stash.keys()) {
    if (!hasWs(cfg, wsId)) {
      cfg.workspaces.push({ id: wsId, name: tr('recoveredWorkspace'), color: '#64748b', emoji: '' });
      await saveWorkspaces(cfg.workspaces);
    }
  }

  // Ablagen minimiert & Ablage-Tab aktiv halten (außer nach gescheiterter Schließ-Sicherung, #290)
  const keepShown = await get1S('keepShown');
  const shown = keepShown && !mains.length;
  const foreign = [];
  if (!shown) {
    for (const [id, w] of stash) {
      const st = stashTabOf(w);
      if (urlOf(st).includes(`?${SHOWN}#`)) await chrome.tabs.update(st.id, { url: stashUrl(id) });
      const act = w.tabs.find((t) => t.active);
      if (!mains.length && act && !act.pinned && !isStashTab(act)) foreign.push(act);
      if (!st.active) await activate(st.id);
      if (w.state !== 'minimized') await minimize(w.id);
    }
  }

  if (!mains.length && stash.size && !shown) {
    await rebuildMain(cfg.lastWs, stash, foreign, s);
    await rescan();
  }

  for (const m of [s.windowWs, s.prevWs]) for (const id of Object.keys(m)) if (!mains.some((w) => String(w.id) === id)) delete m[id];
  for (const [fromId, toId] of Object.entries(s.swappedTo)) if (!mains.some((w) => w.id === toId) || s.windowWs[fromId]) delete s.swappedTo[fromId];
  if (!starting) entries = [];
  const fresh = mains.filter((w) => !s.windowWs[w.id]);
  const guessed = new Set();
  let closed = (await get1S('closed')) || [];
  if (fresh.length) {
    const pool = [...entries, ...closed];
    for (const [id, ws] of assignWindows(fresh, s, cfg, pool, guessed)) {
      s.windowWs[id] = ws;
      delete s.swappedTo[id];
    }
    if (hasWs(cfg, keepShown)) for (const id of guessed) s.windowWs[id] = keepShown;
    entries = pool.filter((e) => !e.closed);
    const reopened = closed.filter((e) => !pool.includes(e)).map((e) => e.ws);
    closed = pool.filter((e) => e.closed);
    if (reopened.length) await forgetClosedWs(reopened); // #395
    changed = true;
  }
  const focused = fresh.find((w) => w.focused);
  await setSession({ entries, entriesUntil, closed, ...(focused ? { lastMain: focused.id } : {}) });

  // Start ohne wiederhergestellte Fenster („Neuer Tab“): aus Sicherung aufbauen (#185)
  if (!(await get1S('startChecked')) && mains.length) {
    if ((!stash.size || keepShown) && mains.every((w) => guessed.has(w.id)) && (await restoreStart(mains, s.windowWs[mains[0].id]))) {
      await rescan();
    } else await setSession({ startChecked: true });
  }
  if (keepShown && mains.length) await removeSession('keepShown');
  const snapshotDue = await get1S('snapshotDue');
  if (await dropStartCopies(s, stash)) changed = true;
  else if (starting && browserStart && snapshotDue !== true && !shown && (await moving(() => repairFromBackup(cfg, s, stash, mains)))) changed = true; // #268, #290
  s.tabOrigin = {};
  await saveSess(s);
  if (await resumeFeed()) changed = true;

  if (changed || snapshotDue === 'start') await updateAllIcons();
  await checkSession();
  if (changed || snapshotDue || (await get1L('discarding')) !== undefined) await snapshot(); // #272
  await feedLater();
  await syncMute();
}

const [getStartPlan, setStartPlan] = dualMark('pendingStart', true); // #372
const noteStartFailed = (key) => markFailed(getStartPlan, setStartPlan, key);

async function runStartPlan(plan, fn) {
  await setStartPlan(plan);
  try {
    await fn();
  } catch (err) {
    scheduleReconcile();
    throw err;
  }
}

const startWindow = (win, plan) => ({
  windowId: win.id,
  known: [...win.tabs.map((t) => t.id), ...plan.move, ...plan.links],
  blank: movableTabsOf(win).find(isNewTab)?.id ?? null,
});

const makeStartPlan = (ws, b, backupPinned, openPins, tabs, extra) => ({
  ws,
  pinned: missingIn(backupPinned.filter((e) => e.url), openPins),
  tabs: tabs.filter((e) => e.url),
  failedBefore: b?.failed?.length || 0,
  ...extra,
});

// Baut Hauptfenster für wsId auf, wenn Chromium nur Ablagen wiederherstellte (#265, #341, #351)
async function rebuildMain(wsId, stash, foreign, s) {
  const { backup, backupPinned } = await getBackup();
  const st = stash.get(wsId);
  const moved = st ? stashTabsOf(st).filter((t) => !foreign.includes(t)) : [];
  const shared = pinnedOf([...stash.values()].map((x) => ({ tabs: x.tabs.filter((t) => !isStashTab(t)) })), new Map());
  const b = backup[wsId];
  const plan = makeStartPlan(wsId, b, backupPinned, shared, st ? [...(b?.shown || []), ...(b?.later || [])] : savedOf(b), {
    windowId: null,
    known: [],
    blank: null,
    move: moved.map((t) => t.id),
    links: foreign.filter((t) => !isNewTab(t)).map((t) => t.id),
    drop: foreign.filter(isNewTab).map((t) => t.id),
    active: markedTab(b?.stash || [], moved)?.id ?? null,
    rebuild: true,
  });
  await runStartPlan(plan, async () => {
    const win = await moving(() => chrome.windows.create({ focused: true }));
    Object.assign(plan, startWindow(win, plan));
    s.windowWs[win.id] = wsId;
    delete s.swappedTo[win.id];
    await setStartPlan(plan, { windowWs: s.windowWs, swappedTo: s.swappedTo });
    await buildStart(plan);
  });
}

// Baut zuletzt aktiven Workspace beim Start mit „Neuer Tab“ aus der Sicherung auf (#185, #372)
async function restoreStart(wins, wsId) {
  const win = wins[0];
  const { backup, backupPinned } = await getBackup();
  const open = (pinned) => wins.flatMap((w) => w.tabs.filter((t) => !!t.pinned === pinned).map((t) => ({ url: urlOf(t) })));
  const b = backup[wsId];
  const saved = savedOf(b);
  const own = movableTabsOf(win);
  const plan = makeStartPlan(wsId, b, backupPinned, open(true), missingIn(saved, open(false)), {
    windowId: win.id,
    known: win.tabs.map((t) => t.id),
    blank: own.length === 1 && isNewTab(own[0]) && !saved.some((e) => e.url === urlOf(own[0])) ? own[0].id : null,
    wasOpen: [...(b?.shown || []), ...(b?.stash || [])].map((e) => e.url),
  });
  if (!plan.pinned.length && !plan.tabs.length) return false;
  await runStartPlan(plan, () => buildStart(plan));
  info('Workspace nach dem Start aus der Sicherung aufgebaut');
  return true;
}

async function buildStart(plan, havePinned = [], haveTabs = [], gonePinned = [], goneTabs = []) {
  const { ws: wsId, windowId } = plan;
  await moving(async () => {
    const p = await recreate(plan.pinned, windowId, true, false, havePinned, gonePinned, noteStartFailed('failedPinned'));
    const r = await recreate(plan.tabs, windowId, false, false, haveTabs, goneTabs, noteStartFailed('failed'));
    const kept = (await getBackup()).backup[wsId]?.failed?.slice(plan.failedBefore) || [];
    await keepFailed(wsId, missingIn([...asPinned(p.failed), ...r.failed], kept));
    await keepLater(wsId, r.later, 'saved');
    let { ids, active } = r;
    if (plan.rebuild) {
      const all = plan.move.length || plan.links.length ? await chrome.tabs.query({}) : [];
      const take = (list) => all.filter((t) => list.includes(t.id) && t.windowId !== windowId);
      const present = (list) => list.filter((id) => all.some((t) => t.id === id));
      await moveOrdered(take(plan.move), windowId);
      await moveOrdered(take(plan.links), windowId);
      const links = present(plan.links);
      ids = [...links, ...ids, ...present(plan.move)];
      active = links.length ? null : (active ?? plan.active);
      for (const id of plan.drop) await chrome.tabs.remove(id).catch(noop);
    }
    if (plan.blank && ids.length) {
      await activate(ids.includes(active) ? active : ids[0]);
      await chrome.tabs.remove(plan.blank).catch(noop);
    }
    const snapshotDue = await get1S('snapshotDue');
    await setSession({ startChecked: true, ...(snapshotDue === true ? {} : { snapshotDue: 'start' }) }); // #268, #341
    await setStartPlan(null);
    if (plan.rebuild) return;
    const all = await chrome.tabs.query({});
    const entry = (t) => ({ id: t.id, url: urlOf(t) });
    const wasOpen = bagOf(plan.wasOpen);
    const made = all.filter((t) => ids.includes(t.id));
    const copies = [...all.filter((t) => p.ids.includes(t.id)), ...made.filter((t) => wasOpen(urlOf(t)))];
    await setSession({
      startCopies: copies.map(entry),
      startFed: made.filter((t) => !copies.includes(t)).map(entry),
      startSeen: all.map((t) => t.id),
      startCopiesUntil: Date.now() + 60000,
      startWs: wsId,
    });
  });
}

async function resumeStart() {
  const plan = await getStartPlan();
  if (!plan) return false;
  const { mains } = await scan();
  let win = mains.find((w) => w.id === plan.windowId);
  if (plan.windowId === null) {
    win = mains[0] ?? (await moving(() => chrome.windows.create({ focused: true })));
    Object.assign(plan, startWindow(win, plan));
    await setStartPlan(plan);
  }
  if (!win) {
    await setStartPlan(null);
    return false;
  }
  const s = await sess();
  if (!s.windowWs[win.id]) {
    s.windowWs[win.id] = plan.ws;
    delete s.swappedTo[win.id];
    await saveSess(s);
  }
  const added = win.tabs.filter((t) => !plan.known.includes(t.id) && !isStashTab(t));
  const gonePinned = (plan.failedPinned || []).map((x) => x.i);
  const goneTabs = (plan.failed || []).map((x) => x.i);
  const havePinned = matchAdded(plan.pinned, added.filter((t) => t.pinned), gonePinned);
  const haveTabs = matchAdded(plan.tabs, added.filter((t) => !t.pinned), goneTabs, true);
  info('setze unterbrochenen Aufbau nach dem Start fort:', plan.ws, havePinned.length, haveTabs.length);
  await buildStart(plan, havePinned, haveTabs, gonePinned, goneTabs);
  return true;
}

// Schließt restoreStart-Kopien, wenn Chromium nach Absturz selbst per „Wiederherstellen“ öffnet
const START_BURST = 5000;
async function dropStartCopies(s, stash) {
  const keys = ['startCopies', 'startSeen', 'startCopiesUntil', 'startNew', 'startWs', 'startFed'];
  const { startCopies, startSeen, startCopiesUntil, startNew = {}, startWs, startFed = [] } = await getS(keys);
  if (!startCopies || !(Date.now() <= startCopiesUntil)) {
    ownTabs.clear();
    if (startCopies) await removeSession(keys);
    else startCopiesKept.set(false);
    return false;
  }
  const tabs = await chrome.tabs.query({});
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const wsOf = (t) => s.windowWs[t.windowId] || [...stash].find(([, w]) => w.id === t.windowId)?.[0];
  const key = (t) => `${wsOf(t)} ${urlOf(t)}`;
  const liveTabs = startCopies.map((c) => byId.get(c.id)).filter((t, i) => t && urlOf(t) === startCopies[i].url);
  const own = [...ownTabs];
  ownTabs.clear();
  const seen = new Set([...startSeen, ...own]);
  const now = Date.now();
  const added = tabs.filter((t) => !seen.has(t.id));
  const when = Object.fromEntries(added.map((t) => [t.id, startNew[t.id] ?? now]));
  await setSession({ startNew: when, ...(own.length ? { startSeen: [...seen] } : {}) });
  const last = Math.max(0, ...Object.values(when));
  const burst = added.filter((t) => when[t.id] >= last - START_BURST);
  const have = burst.map((t) => ({ url: key(t) }));
  const want = liveTabs.map((t) => ({ url: key(t) }));
  if (liveTabs.length && (missingIn(want, have).length || burst.length < Math.max(liveTabs.length, 2))) return false;
  await removeSession(keys);
  if (!liveTabs.length) return false;
  const take = bagOf(missingIn(have, want), (e) => e.url);
  const fed = new Set(startFed.filter((c) => { const t = byId.get(c.id); return t && urlOf(t) === c.url && take(key(t)); }).map((c) => c.id));
  await moving(() => chrome.tabs.remove([...liveTabs.map((t) => t.id), ...fed]));
  const kept = (await chrome.tabs.query({})).filter((t) => startFed.some((c) => c.id === t.id) && !fed.has(t.id));
  if (kept.length) {
    await moving(async () => {
      await moveOrdered(kept, kept[0].windowId);
      const groups = await groupsMap();
      for (const [gid, members] of groupBy(kept, (t) => (t.groupId >= 0 ? t.groupId : null))) {
        const g = groups.get(gid);
        const pool = burst.filter((t) => t.groupId >= 0 && groups.get(t.groupId)?.title === g?.title && groups.get(t.groupId)?.color === g?.color);
        const matched = [];
        for (const c of liveTabs.filter((t) => t.groupId === gid)) {
          const i = pool.findIndex((t) => key(t) === key(c));
          if (i >= 0) matched.push(pool.splice(i, 1)[0].groupId);
        }
        const [best, next] = [...tally(matched)].sort((a, b) => b[1] - a[1]);
        if (best && (!next || next[1] < best[1])) await groupEntry(members.map((t) => t.id), g.windowId, null, best[0]);
      }
    });
  }
  const { backup } = await getBackup();
  const b = backup[startWs];
  if (b?.later) {
    b.later = b.later.filter((e) => !take(`${startWs} ${e.url}`));
    if (!b.later.length) delete b.later;
    await setLocal({ backup });
  }
  info('Kopien aus der Sicherung geschlossen, Chromium hat die Sitzung wiederhergestellt');
  return true;
}

async function onWindowRemoved(winId) {
  const img = image.get(winId);
  image.delete(winId);
  closing.delete(winId);
  const [s, pm, pending] = await Promise.all([sess(), getMark('pendingMove'), getPending()]);
  if ([pending?.windowId, pending?.swap?.into, pending?.swap?.spare, pm?.fromWindowId, pm?.targetWindowId].includes(winId)) scheduleReconcile();
  const ws = s.windowWs[winId];
  if (ws === undefined) {
    if (winId in s.swappedTo) {
      delete s.swappedTo[winId];
      await saveSess(s);
    }
    return scheduleReconcile();
  }
  const prev = s.prevWs[winId];
  delete s.windowWs[winId];
  delete s.prevWs[winId];
  delete s.swappedTo[winId];
  for (const [k, v] of Object.entries(s.swappedTo)) if (v === winId) delete s.swappedTo[k];
  await saveSess(s);
  const { stash, mains } = await scan();
  const urls = (await get1L('backupWindows'))?.find((e) => e.id === winId)?.urls.filter((u) => u && !isNewTab({ url: u }));
  if (mains.length && urls?.length) {
    const closed = (await get1S('closed')) || [];
    await setSession({ closed: [...closed, { ws, urls, closed: true }].slice(-10) });
  }

  if (!mains.length) {
    // Letztes Hauptfenster zu: ausstehende Sicherung aus Abbild nachholen (#343), sonst Ablagen sichtbar lassen
    await removeSession('startChecked');
    const { backupError, snapshotDue } = await getS(['backupError', 'snapshotDue']);
    if (changes > savedChanges || backupError || snapshotDue) {
      const saved =
        img &&
        (await snapshot({ ...img, ws }).catch((e) => {
          warn('Sicherung beim Schließen, Ablagen bleiben offen', e);
          return false;
        }));
      if (!saved) {
        await setSession({ keepShown: ws }).catch(noop);
        for (const [id, w] of stash) await chrome.tabs.update(stashTabOf(w).id, { url: stashUrl(id, true) }).catch(noop);
        return;
      }
    }
    // Zuletzt die Ablage des vorigen Workspace schließen, sonst die größte; nur letzte behält Gruppen (#218)
    const rank = (w) => stashTabsOf(w).length * (stash.get(prev) === w ? 1e9 : 1);
    const order = [...stash.values()].sort((a, b) => rank(a) - rank(b));
    for (const w of order) {
      const regroup = w === order.at(-1) ? noop : await ungroupAll(w);
      await chrome.windows.remove(w.id).catch(() => regroup());
    }
    return;
  }
  if (!mains.some((w) => s.windowWs[w.id] === ws)) {
    await keepClosedWs(ws, img, s.lastTab[ws], stash.get(ws)); // #395
    if (!stash.has(ws)) await clearBackup(ws);
  }
  await snapshot();
}
