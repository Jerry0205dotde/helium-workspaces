// Workspace wechseln, Fenstertausch (KWin Wayland) und Tab-Transfer

async function restoreSaved(ws, windowId, list, have = [], gone = [], onFail = null) {
  const r = await recreate(list, windowId, false, false, have, gone, onFail);
  await keepFailed(ws, r.failed);
  await keepLater(ws, r.later, 'saved');
  return r;
}

// Stellt eine Ablage für wsId sicher; bei restoreBackup läuft der Aufbau über 'pendingStash' (#265, #345)
async function ensureStash(wsId, restoreBackup, stash = null) {
  const w = (stash ?? (await scan()).stash).get(wsId);
  if (w) {
    await rememberStashWin(w.id, wsId, tabIdsOf(w));
    return { windowId: w.id, tabId: stashTabOf(w).id };
  }
  const b = restoreBackup && (await getBackup()).backup[wsId];
  if (b) await setMark('pendingStash', { ws: wsId });
  try {
    const win = await createOwnWindow({ url: stashUrl(wsId), focused: false, state: 'minimized' });
    const tabId = (stashTabOf(win) || win.tabs[0]).id;
    if (b) await setMark('pendingStash', { ws: wsId, windowId: win.id });
    await rememberStashWin(win.id, wsId, []);
    if (restoreBackup) {
      if (b) {
        await fillStash(wsId, win.id, savedOf(b), [], []);
        await setMark('pendingStash', null);
      }
      await activate(tabId);
    }
    return { windowId: win.id, tabId, created: true };
  } catch (err) {
    if (b) scheduleReconcile();
    throw err;
  }
}

const noteStashFailed = markFailed(() => getMark('pendingStash'), (p) => setMark('pendingStash', p));
async function fillStash(ws, windowId, list, have, gone) {
  const r = await restoreSaved(ws, windowId, list, have, gone, noteStashFailed);
  await rememberStashWin(windowId, ws, r.ids);
}

async function resumeStash() {
  const p = await getMark('pendingStash');
  if (!p) return false;
  const w = (await scan()).stash.get(p.ws);
  if (w) {
    info('ergänze unvollständige Ablage aus der Sicherung:', p.ws);
    const list = savedOf((await getBackup()).backup[p.ws]);
    await moving(async () => {
      await fillStash(p.ws, w.id, list, stashTabsOf(w), goneIn(p.failed, list));
      await activate(stashTabOf(w).id);
    });
  }
  await setMark('pendingStash', null);
  return true;
}

async function resumeMove() {
  const p = await getMark('pendingMove');
  if (!p) return false;
  info('setze unterbrochenes Verschieben fort:', p.to);
  const r = await finishMove();
  info('Ergebnis:', r);
  if (r === 'forward') await snapshot().catch((e) => warn('Sicherung nach Verschieben', e));
  return true;
}

const [getPending, setPending] = dualMark('pendingSwitch'); // #269, #322
const noteFailed = markFailed(getPending, setPending);

// Feste Reihenfolge: Delete → Start → Stash → Move → Switch → Feed → Retry
async function resumeSwitch() {
  const { local, session } = await getMarks();
  if (!busyMarks({ local, session }) && !session.pendingRetry) return false;
  setMuteHint(null);
  let resumed = false;
  for (const step of [() => resumeDelete(), () => resumeStart(), () => resumeStash(), () => resumeMove()]) {
    if (await step()) resumed = true;
  }
  const p = await getPending();
  if (!p) {
    const fed = await resumeFeed();
    return (await resumeRetry()) || !!fed || resumed;
  }
  info('setze unterbrochenen Wechsel fort:', p.from, '→', p.to);
  const r = await finishSwitch();
  info('Ergebnis:', r);
  if (r === 'forward') await updateIcons(p.swap ? p.swap.into : p.windowId);
  return true;
}

const SWAP_MIN_TABS = 30;
const SWAP_FALLBACK_MS = 350;
const swapFallbacks = new Map(); // intoId → { fromId, state, timer }

const isBlankNewTab = (t) => isNewTab(t) && (!t.pendingUrl || isNewTab({ url: t.pendingUrl }));
const cycle = (list, i, step) => list[(((i + step) % list.length) + list.length) % list.length];
const showWindow = (id, state) => chrome.windows.update(id, { state: state === 'maximized' ? 'maximized' : 'normal', focused: true }).catch(noop);
const activateShow = async (id, quiet = false) => {
  await (quiet ? activate(id).catch(noop) : activate(id));
  await loadIfDiscarded(id);
};
const setWinWs = (s, id, to, from) => {
  s.windowWs[id] = to;
  s.prevWs[id] = from;
};

function takeSwapFallback(id) {
  const entry = swapFallbacks.get(id);
  if (!entry) return null;
  clearTimeout(entry.timer);
  swapFallbacks.delete(id);
  return entry;
}

// Folgt einer Tausch-Kette für ältere Fenster-IDs (schnelle Kürzel, #300)
function resolveWindowId(id, s) {
  const seen = new Set();
  while (!s.windowWs[id] && s.swappedTo?.[id] !== undefined && !seen.has(id)) {
    seen.add(id);
    id = s.swappedTo[id];
  }
  return id;
}

// Sicherheitsnetz für KWin-Fenstertausch unter Wayland (#306)
async function checkSwapFallback(intoId, entry) {
  const s = await sess();
  if (!s.windowWs[intoId]) return;
  const [w, old] = await Promise.all([getWin(intoId), getWin(entry.fromId)]);
  if (!w) return;
  if (w.state !== 'minimized' && (!old || !old.focused)) {
    if (old && !s.windowWs[entry.fromId] && old.state !== 'minimized') await minimize(entry.fromId);
    return;
  }
  await showWindow(intoId, entry.state);
  await minimize(entry.fromId);
  await setSession({ kwinSwap: false, kwinSwapDisabled: true }).catch(noop);
}

function scheduleSwapFallback(intoId, fromId, state) {
  takeSwapFallback(intoId);
  const entry = { fromId, state };
  entry.timer = setTimeout(() => {
    if (swapFallbacks.get(intoId) === entry) swapFallbacks.delete(intoId);
    serial(() => checkSwapFallback(intoId, entry));
  }, SWAP_FALLBACK_MS);
  swapFallbacks.set(intoId, entry);
}

async function onSwapFocused(winId) {
  const entry = takeSwapFallback(winId);
  if (!entry || (await sess()).windowWs[entry.fromId]) return;
  const old = await getWin(entry.fromId);
  if (old && old.state !== 'minimized') await minimize(entry.fromId);
}

// Nur die 2–3 beteiligten Fenster über stashWins abfragen statt windows.getAll
async function findSwitchWindows(windowId, targetWs, cur, s) {
  const { stashWins } = await getStashMeta();
  const findOnly = (ws) => {
    const ids = Object.entries(stashWins).filter(([, r]) => r?.ws === ws).map(([id]) => Number(id));
    return ids.length === 1 ? ids[0] : ids.length ? false : null;
  };
  const [tId, fId] = [findOnly(targetWs), findOnly(cur)];
  if (!tId || fId === false) return null;
  const extra = fId !== null && fId !== windowId && fId !== tId;
  const [main, tStash, fStash = null] = await Promise.all([windowId, tId, ...(extra ? [fId] : [])].map((id) => getWin(id, true)));
  const own = (w) => w && w.incognito === INCOGNITO;
  if (!own(main) || main.type !== 'normal' || stashWsOf(main)) return null;
  if (!own(tStash) || tStash.type !== 'normal' || stashWsOf(tStash) !== targetWs) return null;
  if (fId !== null && (!own(fStash) || stashWsOf(fStash) !== cur)) return null;
  return { main, tStash, fStash, otherMainShowsTarget: Object.entries(s.windowWs).some(([id, ws]) => Number(id) !== windowId && ws === targetWs) };
}

async function canSwap(main, tStash, fStash, oldTabs, targetTabs, otherMainShowsTarget) {
  if (!(await kwinSwapKept.get()) || !main.focused || (main.state !== 'normal' && main.state !== 'maximized')) return null;
  const hidden = (w) => w && (w.state === 'minimized' || (!w.focused && w.state !== 'fullscreen'));
  if (!hidden(tStash) || !hidden(fStash) || stashTabsOf(fStash).length || otherMainShowsTarget || !targetTabs.length) return null;
  if (!oldTabs.some((t) => !isBlankNewTab(t)) || oldTabs.length + targetTabs.length < SWAP_MIN_TABS || (await keepShownKept.get())) return null;
  const [stTo, stFrom] = [stashTabOf(tStash), stashTabOf(fStash)];
  return stTo?.active && !urlOf(stTo).includes(`?${SHOWN}#`) && stFrom?.active ? { stTo, stFrom } : null;
}

async function querySwitchEnd(mainId, fromId, toId) {
  const qTabs = (id) => (id != null ? tabsOf(id).catch(() => []) : []);
  const qGroups = (id) => (id != null ? chrome.tabGroups.query({ windowId: id }).catch(() => null) : []);
  const [mainTabs, fromTabs, toTabs, mainGroups, fromGroups] = await Promise.all([qTabs(mainId), qTabs(fromId), qTabs(toId), qGroups(mainId), qGroups(fromId)]);
  return { mainId, fromId, toId, mainTabs, fromTabs, toTabs, mainGroups, groups: mainGroups && fromGroups ? [...mainGroups, ...fromGroups] : null };
}

async function finishEnd(p, mainId, fromId, toId, oldId, before = noop) {
  const at = changes;
  const end = { ...(await querySwitchEnd(mainId, fromId, toId)), at, oldId };
  const mainWin = { id: mainId, incognito: INCOGNITO, tabs: end.mainTabs };
  if (end.mainTabs.length) {
    if (oldId !== undefined) image.delete(oldId);
    remember([mainWin], end.mainGroups);
  }
  await before();
  const { stashWins, backupWindows } = await getStashMeta();
  if (oldId !== undefined) delete stashWins[mainId];
  for (const [ws, id, tabs] of [[p.from, fromId, end.fromTabs], [p.to, toId, end.toTabs]]) {
    if (id != null && stashWsOf({ tabs }) === ws) stashWins[id] = stashEntry(ws, { tabs });
  }
  const wins = backupWindows.filter((e) => e.id !== mainId && e.id !== oldId);
  if (end.mainTabs.length) wins.push(winEntry(mainWin, p.to));
  await setLocal({ lastWs: p.to, stashWins, backupWindows: wins });
  await setPending(null);
  return end;
}

const stashWinOf = (id, tabs, ws) => (id != null && stashWsOf({ tabs }) === ws ? { id, incognito: INCOGNITO, tabs } : null);
const noteStashedNow = async (ws) => ({ ...((await get1S('stashedAt')) || {}), [ws]: Date.now() });

// Gemeinsamer Rahmen für Wechsel und Verschieben: moving(…, true), Symbole, Snapshot, Abbild (#345)
async function runGuarded(work, icons = noop, p = null) {
  const st = { failed: null, done: undefined, end: null, startAt: changes };
  let saved = false;
  try {
    try {
      await moving(() => work(st), true);
    } finally {
      await icons(st);
    }
    if (st.done === 'forward' && st.end) {
      const { end } = st;
      saved = await scopedSnapshot({
        from: p.from,
        to: p.to,
        oldMainId: end.oldId,
        mainWin: { id: end.mainId, incognito: INCOGNITO, tabs: end.mainTabs },
        fromStashWin: stashWinOf(end.fromId, end.fromTabs, p.from),
        toStashWin: stashWinOf(end.toId, end.toTabs, p.to),
        groups: end.groups,
        startAt: st.startAt,
        at: end.at,
      });
      setMuteHint({ toMute: stashTabsOf({ tabs: end.fromTabs }), toUnmute: movableTabsOf({ tabs: end.mainTabs }) });
    } else saved = await snapshot();
  } finally {
    movedSaved(saved);
  }
  if (st.failed && st.done !== 'forward') throw st.failed;
}

async function recover(st, shown, always = false) {
  try {
    await markSnapshotDue();
    st.done = await finishSwitch();
    if (always || st.done === 'forward') shown();
  } catch (err) {
    scheduleReconcile();
    throw err;
  }
}
const unwind = (st, err, what = 'Wechsel') => {
  warn(`${what} unterbrochen, schließe ihn anhand der Fenster ab:`, err);
  st.failed = err;
};
const showTabOf = async (s, ws, tabs) => tabs.find((t) => t.id === s.lastTab[ws]) || markedTab(savedOf((await getBackup()).backup[ws]), tabs) || tabs[0];

const findMark = (tabs, id, ws) => tabs.find((t) => t.id === id || (isStashTab(t) && stashWsOf({ tabs: [t] }) === ws));
async function placeMark(win, id, ws, src) {
  const tabs = await tabsOf(win.id);
  const index = pinCount(tabs);
  const here = findMark(tabs, id, ws);
  const from = await src();
  if (from) {
    await chrome.tabs.move(from.id, { windowId: win.id, index });
    await activate(from.id);
  } else if (here) {
    if (!here.active) await activate(here.id);
  } else await createStashTab(win.id, ws, index);
}

// Pfad 1: Dreiertausch M ↔ W über leere Quellablage E ohne Flackern (#306)
async function swapTo(main, tStash, fStash, stTo, stFrom, cur, targetWs, s, oldTabs, targetTabs, shown) {
  const prevFb = takeSwapFallback(main.id);
  if (prevFb && ![tStash.id, fStash.id].includes(prevFb.fromId) && !s.windowWs[prevFb.fromId]) minimize(prevFb.fromId);
  const active = main.tabs.find((t) => t.active);
  const fromActive = active && !active.pinned && !isBlankNewTab(active) ? active.id : null;
  if (fromActive !== null) s.lastTab[cur] = fromActive;
  const showTab = await showTabOf(s, targetWs, targetTabs);
  const mPins = main.tabs.filter((t) => t.pinned);
  const wPinUrls = new Set(tStash.tabs.filter((t) => t.pinned).map(urlOf));
  const movePins = mPins.every((t) => wPinUrls.has(urlOf(t))) ? [] : mPins;
  const p = {
    windowId: main.id,
    from: cur,
    to: targetWs,
    oldTabs: oldTabs.map((t) => t.id),
    swap: { into: tStash.id, spare: fStash.id, stTo: stTo.id, stFrom: stFrom.id, state: main.state, pins: movePins.map((t) => t.id), show: showTab.id, fromActive },
  };
  await runGuarded(
    async (st) => {
      try {
        await setPending(p);
        // stTo in E aktivieren, bevor stFrom E verlässt (sonst 2 Kandidaten in KWin)
        await Promise.all([
          activate(showTab.id),
          chrome.tabs.move(stTo.id, { windowId: fStash.id, index: pinCount(fStash.tabs) }),
          activate(stTo.id),
          chrome.tabs.move(stFrom.id, { windowId: main.id, index: mPins.length }),
          activate(stFrom.id),
        ]);
        await loadIfDiscarded(showTab.id);
        swapSess(s, main.id, tStash.id, targetWs, cur);
        await setSession({ windowWs: s.windowWs, prevWs: s.prevWs, lastTab: s.lastTab, swappedTo: s.swappedTo, lastMain: tStash.id, snapshotDue: true });
        shown();
        if (movePins.length) {
          await chrome.tabs.move(movePins.map((t) => t.id), { windowId: tStash.id, index: 0 });
          await Promise.all(movePins.map((t) => chrome.tabs.update(t.id, { pinned: true })));
        }
        await removeTabs(oldTabs.filter(isBlankNewTab));
        st.end = await finishEnd(p, tStash.id, main.id, fStash.id, main.id, async () => setSession({ stashedAt: await noteStashedNow(cur) }));
        st.done = 'forward';
      } catch (err) {
        unwind(st, err, 'Fenstertausch');
        await recover(st, shown);
      }
    },
    async (st) => {
      if (st.done !== 'forward') return updateIcons(main.id);
      scheduleSwapFallback(tStash.id, main.id, main.state);
      await updateIcons(tStash.id, undefined, st.end && { wsId: targetWs, tabs: st.end.mainTabs });
    },
    p,
  );
}

function swapSess(s, oldId, intoId, to, from) {
  delete s.windowWs[oldId];
  delete s.prevWs[oldId];
  setWinWs(s, intoId, to, from);
  delete s.swappedTo[intoId];
  s.swappedTo[oldId] = intoId;
}

// Räumt alte Tabs weg: leere neue Tab-Seiten schließen (#219), Rest in Ablage (oder Sicherung leeren, #288)
async function stashOld(p, oldTabs, fStash, found, s) {
  const blanks = oldTabs.filter(isBlankNewTab);
  const oldLeft = oldTabs.filter((t) => !isBlankNewTab(t));
  if (!oldLeft.length && (!p.oldTabs.length || blanks.length) && !fStash) {
    const { stash, mains } = await found();
    if (!stash.has(p.from) && !mains.some((w) => w.id !== p.windowId && (s.windowWs[w.id] ?? p.from) === p.from)) await clearBackup(p.from, true);
  }
  await removeTabs(blanks);
  if (!oldLeft.length) return { id: fStash?.id, moved: false };
  const st = fStash ? { windowId: fStash.id, tabId: stashTabOf(fStash).id } : await ensureStash(p.from, false, found.peek?.()?.stash);
  await moveOrdered(oldLeft, st.windowId);
  await activate(st.tabId);
  return { id: st.windowId, moved: true, created: !!st.created };
}

function lazyScan(have = null) {
  const f = async () => (have ??= await scan());
  f.peek = () => have;
  return f;
}

async function moveAround(before, after, windowId, at) {
  if (before.length) await moveOrdered(before, windowId, at);
  if (after.length) await moveOrdered(after, windowId);
}

async function switchTo(windowId, targetWs, shown = noop, read = null) {
  if (!read) await resumeSwitch();
  const [cfg, s] = await Promise.all([getConfig(), read?.s ?? sess()]);
  if (!hasWs(cfg, targetWs)) return;
  windowId = resolveWindowId(windowId, s);
  const cur = s.windowWs[windowId] || cfg.lastWs;
  if (cur === targetWs) return;
  const found = lazyScan();
  let w = await findSwitchWindows(windowId, targetWs, cur, s);
  if (!w) {
    const { stash, mains } = await found();
    w = {
      main: mains.find((x) => x.id === windowId),
      tStash: stash.get(targetWs),
      fStash: stash.get(cur) || null,
      otherMainShowsTarget: mains.some((x) => x.id !== windowId && s.windowWs[x.id] === targetWs),
    };
  }
  const { main, tStash, fStash, otherMainShowsTarget } = w;
  if (!main) return;
  const oldTabs = movableTabsOf(main);
  const targetTabs = tStash ? stashTabsOf(tStash) : [];

  const marks = await canSwap(main, tStash, fStash, oldTabs, targetTabs, otherMainShowsTarget);
  if (marks) return swapTo(main, tStash, fStash, marks.stTo, marks.stFrom, cur, targetWs, s, oldTabs, targetTabs, shown);

  const active = main.tabs.find((t) => t.active);
  if (active && !active.pinned) s.lastTab[cur] = active.id;
  const p = { windowId, from: cur, to: targetWs, oldTabs: oldTabs.map((t) => t.id) };
  if (tStash && targetTabs.length) return switchFromStash(p, main, tStash, fStash, s, oldTabs, targetTabs, found, shown);

  // Ziel ohne Ablage (aus Sicherung) oder leere Ablage
  await runGuarded(
    async (st) => {
      try {
        await setPending(p, s);
        let brought = [];
        let marked = null;
        const b = !tStash && !otherMainShowsTarget && (await getBackup()).backup[targetWs];
        if (b) {
          await setPending({ ...p, restoring: true });
          ({ ids: brought, active: marked } = await restoreSaved(targetWs, windowId, savedOf(b), [], [], noteFailed));
          await setPending(p);
        }
        if (!brought.length) brought = [(await chrome.tabs.create({ windowId, active: true })).id];
        await activateShow(brought.includes(s.lastTab[targetWs]) ? s.lastTab[targetWs] : (marked ?? brought[0]));
      } catch (err) {
        unwind(st, err);
      }
      await recover(st, shown, !st.failed);
    },
    () => updateIcons(windowId),
  );
}

// Pfad 2: erst aktiven Tab (samt Gruppe) holen, dann alte wegräumen, dann Rest drumherum
async function switchFromStash(p, main, tStash, fStash, s, oldTabs, targetTabs, found, shown) {
  const { windowId, from: cur, to: targetWs } = p;
  const showTab = await showTabOf(s, targetWs, targetTabs);
  const sorted = [...targetTabs].sort((a, b) => a.index - b.index);
  const showUnit = inGroup(showTab) ? sorted.filter((t) => t.groupId === showTab.groupId) : [showTab];
  const beforeTabs = sorted.filter((t) => t.index < showUnit[0].index);
  const afterTabs = sorted.filter((t) => t.index > showUnit.at(-1).index);
  Object.assign(p, { beforeIds: beforeTabs.map((t) => t.id), show: showTab.id });
  await runGuarded(
    async (st) => {
      try {
        await setPending(p, s);
        const stTo = stashTabOf(tStash);
        if (stTo && !stTo.active) await activate(stTo.id);
        await moveOrdered(showUnit, windowId);
        await activateShow(showTab.id);
      } catch (err) {
        unwind(st, err);
        return recover(st, shown);
      }
      try {
        setWinWs(s, windowId, targetWs, cur);
        await setSession({ windowWs: s.windowWs, prevWs: s.prevWs, snapshotDue: true });
        shown();
        const old = await stashOld(p, oldTabs, fStash, found, s);
        try {
          await moveAround(beforeTabs, afterTabs, windowId, pinCount(main.tabs));
        } catch (err) {
          warn('Restliche Ziel-Tabs unterbrochen, schließe Wechsel ab:', err);
          st.done = await finishSwitch();
          return;
        }
        st.end = await finishEnd(p, windowId, old.id, tStash.id, undefined, async () => {
          if (!old.moved) return;
          await setSession({ stashedAt: await noteStashedNow(cur) });
          if (old.created) await focusWin(windowId);
        });
        st.done = 'forward';
      } catch (err) {
        scheduleReconcile();
        throw err;
      }
    },
    (st) => updateIcons(windowId, undefined, st.end && { wsId: targetWs, tabs: st.end.mainTabs }),
    p,
  );
}

async function finishSwap(p) {
  return moving(async () => {
    const sw = p.swap;
    const [s, M, W, E] = await Promise.all([sess(), getWin(p.windowId, true), getWin(sw.into, true), getWin(sw.spare, true)]);
    if (!W) {
      await setPending(null);
      return M ? 'back' : 'gone';
    }
    const stToInW = W.tabs.find((t) => t.id === sw.stTo);
    const pinsMoved = sw.pins?.length > 0 && W.tabs.some((t) => sw.pins.includes(t.id));
    if (M && stToInW?.active && !M.tabs.some((t) => t.id === sw.stFrom) && !pinsMoved && W.state === 'minimized') {
      await setPending(null);
      return 'back';
    }
    if (sw.fromActive) s.lastTab[p.from] = sw.fromActive;
    if (M && sw.pins?.length) {
      const still = sw.pins.filter((id) => M.tabs.some((t) => t.id === id));
      if (still.length) await chrome.tabs.move(still, { windowId: W.id, index: 0 });
      const wNow = await tabsOf(W.id);
      await Promise.all(sw.pins.filter((id) => wNow.some((t) => t.id === id && !t.pinned)).map((id) => chrome.tabs.update(id, { pinned: true }).catch(noop)));
    }
    const wTabs = await tabsOf(W.id);
    const show = wTabs.find((t) => t.id === sw.show) || movableTabsOf({ tabs: wTabs })[0];
    if (show) {
      if (!show.active) await activate(show.id).catch(noop);
      await loadIfDiscarded(show.id);
    }
    const wStTo = findMark(wTabs, sw.stTo, p.to);
    if (E) {
      await placeMark(E, sw.stTo, p.to, () => wStTo);
      await removeTabs(movableTabsOf({ tabs: await tabsOf(E.id) }).filter(isBlankNewTab));
      if (E.state !== 'minimized') await minimize(E.id);
    } else if (wStTo) await chrome.tabs.remove(wStTo.id).catch(noop);
    if (M) {
      await placeMark(M, sw.stFrom, p.from, async () => E && findMark(await tabsOf(E.id).catch(() => []), sw.stFrom, p.from));
      await removeTabs((await tabsOf(M.id)).filter((t) => p.oldTabs.includes(t.id) && isBlankNewTab(t)));
    }
    const [wInfo, mInfo] = await Promise.all([getWin(W.id), M && getWin(M.id)]);
    if (wInfo && (wInfo.state === 'minimized' || !wInfo.focused)) await showWindow(W.id, sw.state);
    if (mInfo && mInfo.state !== 'minimized') await minimize(M.id);
    swapSess(s, p.windowId, W.id, p.to, p.from);
    await setSession({ windowWs: s.windowWs, prevWs: s.prevWs, lastTab: s.lastTab, swappedTo: s.swappedTo, lastMain: W.id, stashedAt: await noteStashedNow(p.from) });
    await finishEnd(p, W.id, M?.id, E?.id, p.windowId);
    return 'forward';
  });
}

async function finishSwitch() {
  const p = await getPending();
  if (!p) return null;
  if (p.swap) return finishSwap(p);
  return moving(async () => {
    const [s, scanned, mainGroups] = await Promise.all([sess(), scan(), chrome.tabGroups.query({ windowId: p.windowId }).catch(() => null)]);
    const { stash, mains } = scanned;
    const main = mains.find((w) => w.id === p.windowId);
    const old = new Set(p.oldTabs);
    const tabs = main ? movableTabsOf(main) : [];
    const arrived = tabs.filter((t) => !old.has(t.id));
    if (!main || !arrived.length) {
      await setPending(null);
      return main ? 'back' : 'gone';
    }
    remember([main], mainGroups); // #345
    const moved = await stashOld(p, tabs.filter((t) => old.has(t.id)), null, lazyScan(scanned), s);
    const tStash = stash.get(p.to);
    if (tStash) {
      const rest = stashTabsOf(tStash);
      if (p.beforeIds?.length) {
        const at = pinCount(main.tabs) + main.tabs.filter((t) => p.beforeIds.includes(t.id)).length;
        await moveAround(rest.filter((t) => p.beforeIds.includes(t.id)), rest.filter((t) => !p.beforeIds.includes(t.id)), p.windowId, at);
      } else if (rest.length) await moveOrdered(rest, p.windowId);
    } else if (p.restoring) {
      const list = savedOf((await getBackup()).backup[p.to]);
      await restoreSaved(p.to, p.windowId, list, arrived, goneIn(p.failed, list), noteFailed);
    }
    if (p.show && !main.tabs.some((t) => t.id === p.show && t.active)) await activateShow(p.show, true);
    await finishEnd(p, p.windowId, moved.id ?? stash.get(p.from)?.id, tStash?.id, undefined, async () => {
      let stashedAt;
      if (moved.moved) {
        stashedAt = await noteStashedNow(p.from);
        if (moved.created) await focusWin(p.windowId);
      }
      setWinWs(s, p.windowId, p.to, p.from);
      await saveSess(stashedAt ? { ...s, stashedAt } : s); // #270
    });
    return 'forward';
  });
}

// Popup-Klick: anderes Fenster fokussieren (#190) bzw. verbliebene Ablage-Tabs dazuholen (#382)
async function showWs(windowId, wsId, shown) {
  await resumeSwitch();
  const s = await sess();
  windowId = resolveWindowId(windowId, s);
  const here = s.windowWs[windowId] === wsId;
  const elsewhere = (mains) => mains.find((w) => w.id !== windowId && s.windowWs[w.id] === wsId);
  if (!here && !elsewhere(Object.keys(s.windowWs).map((id) => ({ id: Number(id) })))) return switchTo(windowId, wsId, shown, { s });
  const { stash, mains } = await scan();
  const other = !here && elsewhere(mains);
  if (!here && !other) return switchTo(windowId, wsId, shown, { s });
  const target = here ? windowId : other.id;
  const sw = stash.get(wsId);
  if (sw && stashTabsOf(sw).length) {
    await moving(() => moveOrdered(stashTabsOf(sw), target));
    try {
      await snapshot(); // #345
    } finally {
      await updateIcons(target);
    }
  }
  if (other) await chrome.windows.update(other.id, { focused: true });
}

// Tastenkürzel (#300, #352): Wechsel oder Tab-Verschieben nach Index oder relativem Schritt
async function stepWs(windowId, kind, n, tabId) {
  const move = tabId !== undefined;
  if (kind === 'rel' && !n) return;
  if (move && kind === 'rel') await resumeSwitch();
  const [cfg, s, tab] = await Promise.all([getConfig(), sess(), move && kind === 'rel' ? chrome.tabs.get(tabId) : null]);
  let ws;
  if (kind === 'idx') ws = cfg.workspaces[n];
  else if (cfg.workspaces.length > 1) {
    const i = cfg.workspaces.findIndex((w) => w.id === (s.windowWs[tab ? tab.windowId : resolveWindowId(windowId, s)] || cfg.lastWs));
    if (i >= 0 || !move) ws = cycle(cfg.workspaces, i, n);
  }
  if (ws) await (move ? moveTabToWs(tabId, ws.id) : switchTo(resolveWindowId(windowId, s), ws.id));
}

async function switchToLast(windowId) {
  const s = await sess();
  const id = resolveWindowId(windowId, s);
  if (s.prevWs[id]) await switchTo(id, s.prevWs[id]);
}

// ---------------------------------------------------------------- Tab verschieben

async function detach(win, pick, group, multi) {
  const left = win.tabs.filter((t) => !pick.has(t.id));
  if (!left.length || (win.tabs.some((t) => pick.has(t.id) && !t.pinned) && left.every((t) => t.pinned))) {
    await chrome.tabs.create({ windowId: win.id, active: true });
  }
  for (const t of [...win.tabs].reverse()) if (pick.has(t.id) && t.pinned) await chrome.tabs.update(t.id, { pinned: false });
  const all = await tabsOf(win.id);
  const whole = (gid) => gid >= 0 && (group || multi) && all.every((t) => t.groupId !== gid || pick.has(t.id));
  return all.filter((t) => pick.has(t.id)).map((t) => ({ ...t, groupId: whole(t.groupId) ? t.groupId : -1 }));
}

async function moveTabToWs(tabId, wsId, group = false) {
  await resumeSwitch();
  if (!hasWs(await getConfig(), wsId)) return;
  const [tab, s] = await Promise.all([chrome.tabs.get(tabId), sess()]);
  if (s.windowWs[tab.windowId] === wsId) return;
  const { stash, mains } = await scan();
  const main = mains.find((w) => w.id === tab.windowId);
  if (!main) return;
  const picked = (t) => t.id === tabId || (group && tab.groupId >= 0 ? t.groupId === tab.groupId : tab.highlighted && t.highlighted);
  const ids = new Set(main.tabs.filter(picked).map((t) => t.id));
  await markSnapshotDue();
  await runGuarded(async (st) => {
    try {
      const list = await detach(main, ids, group, ids.size > 1);
      const shownIn = mains.find((w) => s.windowWs[w.id] === wsId);
      const targetWindowId = shownIn ? shownIn.id : (await ensureStash(wsId, true, stash)).windowId;
      await setMark('pendingMove', { fromWindowId: main.id, to: wsId, targetWindowId, isStash: !shownIn, tabs: list.map((t) => t.id), group: !!group });
      await moveOrdered(list, targetWindowId);
    } catch (err) {
      unwind(st, err, 'Verschieben');
    }
    try {
      st.done = await finishMove(true);
    } catch (err) {
      scheduleReconcile();
      throw err;
    }
  });
}

async function finishMove(focus = false) {
  const p = await getMark('pendingMove');
  if (!p) return null;
  if (!hasWs(await getConfig(), p.to)) {
    await setMark('pendingMove', null);
    return 'gone';
  }
  return moving(async () => {
    const [s, { stash, mains }] = await Promise.all([sess(), scan()]);
    const target = p.isStash ? stash.get(p.to) : mains.find((w) => w.id === p.targetWindowId && (!s.windowWs[w.id] || s.windowWs[w.id] === p.to));
    const ids = new Set(p.tabs);
    if (!target?.tabs.some((t) => ids.has(t.id))) {
      await setMark('pendingMove', null);
      return target ? 'back' : 'gone';
    }
    const from = mains.find((w) => w.id === p.fromWindowId);
    const rest = new Set(from ? from.tabs.filter((t) => ids.has(t.id)).map((t) => t.id) : []);
    if (rest.size) await moveOrdered(await detach(from, rest, p.group, ids.size > 1), target.id);
    if (p.isStash) {
      const marker = stashTabOf(target);
      if (marker) await activate(marker.id);
      if (focus) await focusWin(p.fromWindowId);
      await rememberStashWin(target.id, p.to, tabIdsOf({ tabs: await tabsOf(target.id) }));
      await noteArrived(p.tabs, p.to);
    }
    const s2 = await sess();
    for (const id of ids) delete s2.tabOrigin[id];
    await saveSess(s2);
    if (!p.isStash) {
      const src = await iconSource();
      await Promise.all([...ids].map((id) => setTabIcon(id, p.to, src)));
    }
    await setMark('pendingMove', null);
    return 'forward';
  });
}

async function openLinkInWs(url, wsId, fromWindowId) {
  await resumeSwitch();
  if (!hasWs(await getConfig(), wsId)) return;
  const [s, { stash, mains }] = await Promise.all([sess(), scan()]);
  const shows = mains.filter((w) => s.windowWs[w.id] === wsId);
  const shownIn = shows.find((w) => w.id === fromWindowId) || shows[0];
  await markSnapshotDue();
  let tab;
  await runGuarded(
    async () => {
      if (shownIn) return void (tab = await chrome.tabs.create({ windowId: shownIn.id, url, active: false }));
      const st = await ensureStash(wsId, true, stash);
      const { stashWins } = await getStashMeta();
      stashWins[st.windowId] = { ...stashWins[st.windowId], link: true }; // #289
      await setLocal({ stashWins });
      const t = await chrome.tabs.create({ windowId: st.windowId, url, active: false });
      await noteArrived([t.id], wsId);
      if (fromWindowId !== undefined) await focusWin(fromWindowId);
    },
    () => shownIn && tab && setTabIcon(tab.id, wsId),
  );
}

// Fremdaktivierter Tab in einer Ablage (z. B. Tab-Suche): im Hauptfenster zeigen
async function showStashTab(tabId) {
  if ((await get1S('entriesUntil')) === undefined) return;
  await resumeSwitch();
  const [s, { stash, mains }, lastMain] = await Promise.all([sess(), scan(), get1S('lastMain')]);
  const sw = [...stash.values()].find((w) => w.tabs.some((t) => t.id === tabId && t.active && !isStashTab(t)));
  if (!sw) return;
  const main = mains.find((w) => w.id === lastMain && s.windowWs[w.id]) || mains.find((w) => s.windowWs[w.id]);
  if (!main) return;
  const tab = sw.tabs.find((t) => t.id === tabId);
  const done = async () => {
    await minimize(sw.id);
    await focusWin(main.id);
  };
  if (tab.pinned) {
    // Geteilte Pin-Kopie (Helium ab 0.22, #265): Ablage-Tab zurück, Pin im Hauptfenster aktivieren
    await moving(async () => {
      await activate(stashTabOf(sw).id);
      const twin = main.tabs.find((t) => t.pinned && urlOf(t) === urlOf(tab));
      if (twin) await activate(twin.id);
    });
    return done();
  }
  const ws = stashWsOf(sw);
  s.lastTab[ws] = tabId;
  await saveSess(s);
  if (s.windowWs[main.id] !== ws) await switchTo(main.id, ws);
  else {
    await moving(async () => {
      await moveOrdered(stashTabsOf(sw), main.id);
      await activate(tabId);
    });
    await updateIcons(main.id);
    await snapshot();
  }
  await done();
  await syncMute();
}
