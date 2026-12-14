// Hintergrundlogik: Workspace wechseln, Tab in einen anderen Workspace verschieben

// Eine Ablage, die aus der Sicherung entsteht, steht in 'pendingStash' (ws, windowId, failed).
// Bis sie vollständig ist, ergänzt resumeStash() den Rest. stash: die Ablagen aus einem scan()
// des Aufrufers, wenn sich die Ablage von wsId seither nicht geändert hat (#345)
async function ensureStash(wsId, restoreBackup, stash = null) {
  const w = (stash ?? (await scan()).stash).get(wsId);
  if (w) {
    await rememberStashWin(w.id, wsId, tabIdsOf(w));
    return { windowId: w.id, tabId: w.tabs.find(isStashTab).id };
  }
  const b = restoreBackup && (await getBackup()).backup[wsId];
  if (b) await setMark('pendingStash', { ws: wsId });
  try {
    const win = await createOwnWindow({ url: `${STASH_PAGE}#${wsId}`, focused: false, state: 'minimized' });
    // Helium ab 0.22 legt die angehefteten Tabs erst danach dazu, vor die Ablage-Seite (#265)
    const tabId = (win.tabs.find(isStashTab) || win.tabs[0]).id;
    if (b) await setMark('pendingStash', { ws: wsId, windowId: win.id });
    await rememberStashWin(win.id, wsId, []);
    if (restoreBackup) {
      if (b) {
        await fillStash(wsId, win.id, savedOf(b), [], []);
        await setMark('pendingStash', null);
      }
      await chrome.tabs.update(tabId, { active: true });
    }
    return { windowId: win.id, tabId, created: true };
  } catch (err) {
    if (b) scheduleReconcile(); // schließt den Aufbau ab, bis dahin keine Snapshots
    throw err;
  }
}

const noteStashFailed = markFailed(() => getMark('pendingStash'), (p) => setMark('pendingStash', p));

async function fillStash(ws, windowId, list, have, gone) {
  const r = await recreate(list, windowId, false, false, have, gone, noteStashFailed);
  await keepFailed(ws, r.failed);
  await keepLater(ws, r.later, 'saved');
  await rememberStashWin(windowId, ws, r.ids);
}

async function resumeStash() {
  const p = await getMark('pendingStash');
  if (!p) return false;
  const w = (await scan()).stash.get(p.ws);
  if (w) {
    console.info('[workspaces] ergänze unvollständige Ablage aus der Sicherung:', p.ws);
    const list = savedOf((await getBackup()).backup[p.ws]);
    await moving(async () => {
      await fillStash(p.ws, w.id, list, stashTabsOf(w), goneIn(p.failed, list));
      await chrome.tabs.update(w.tabs.find(isStashTab).id, { active: true });
    });
  }
  await setMark('pendingStash', null);
  return true;
}

// Ein begonnener Tab-Transfer steht in 'pendingMove', finishMove() schließt ihn ab
async function resumeMove() {
  const p = await getMark('pendingMove');
  if (!p) return false;
  console.info('[workspaces] setze unterbrochenes Verschieben fort:', p.to);
  const r = await finishMove();
  console.info('[workspaces] Ergebnis:', r);
  if (r === 'forward') await snapshot().catch((e) => console.warn('[workspaces] Sicherung nach Verschieben', e));
  return true;
}

// Ein begonnener Wechsel steht in storage.session ('pendingSwitch': Fenster, alter und neuer
// Workspace, IDs der alten Tabs) und bis zum Abschluss auch in storage.local, damit er ein
// Neuladen der Erweiterung übersteht (#269, #322). finishSwitch() schließt ihn ab.
const getPending = async () => (await get1('session', 'pendingSwitch')) || (await getMark('pendingSwitch'));

// Der Vermerk in storage.local geht zuerst und kommt zuletzt: Was ein Abbruch übrig lässt, ist
// nie älter als der in storage.session. also: weitere Werte für storage.session (#390)
async function setPending(p, also = {}) {
  if (!p) {
    await setMark('pendingSwitch', null);
    return removeSession('pendingSwitch');
  }
  await setSession({ ...also, pendingSwitch: p });
  await setMark('pendingSwitch', p);
}

const noteFailed = markFailed(getPending, setPending);

// Setzt vor allem anderen abgebrochene Aktionen fort: Löschen, Aufbau nach dem Start, Aufbau
// einer Ablage, Tab-Transfer, Wechsel, Nachlegen und erneuten Versuch.
async function resumeSwitch() {
  const { local, session } = await getMarks();
  if (!busyMarks({ local, session }) && !session.pendingRetry) return false;
  setMuteHint(null); // was hier fortgesetzt wird, kennt der Hinweis eines Wechsels nicht
  const undeleted = await resumeDelete();
  const started = await resumeStart();
  const stashed = await resumeStash();
  const resumed = (await resumeMove()) || stashed || started || undeleted;
  const p = await getPending();
  if (!p) {
    const fed = !!(await resumeFeed());
    return (await resumeRetry()) || fed || resumed;
  }
  console.info('[workspaces] setze unterbrochenen Wechsel fort:', p.from, '→', p.to);
  const r = await finishSwitch();
  console.info('[workspaces] Ergebnis:', r);
  // Die Tabs des Ziels tragen sonst das Symbol des alten Workspace
  if (r === 'forward') await updateIcons(p.swap ? p.swap.into : p.windowId);
  return true;
}

// Mindestzahl der Tabs beider Workspaces für den Fenstertausch (KWin Wayland): darunter ist das
// Verschieben mindestens genauso schnell und behält die Fenster-ID
const SWAP_MIN_TABS = 30;
const SWAP_FALLBACK_MS = 350;
const swapFallbacks = new Map(); // intoId → { fromId, state, timer }

// Eine leere neue Tab-Seite (etwa von Strg+N) hält nichts fest: schließen statt ablegen (#219)
const isBlankNewTab = (t) => isNewTab(t) && (!t.pendingUrl || isNewTab({ url: t.pendingUrl }));
const removeTabs = (tabs) => tabs.length && chrome.tabs.remove(tabs.map((t) => t.id)).catch(() => {});
const minimize = (id) => chrome.windows.update(id, { state: 'minimized' }).catch(() => {});
const focusWin = (id) => chrome.windows.update(id, { focused: true }).catch(() => {});
const getWin = (id, populate = false) => chrome.windows.get(id, { populate }).catch(() => null);
const cycle = (list, i, step) => list[(((i + step) % list.length) + list.length) % list.length];

// Nach einem Fenstertausch zeigt eine ältere Fenster-ID (etwa aus schnellen Tastenkürzeln #300)
// noch auf das weggelegte Fenster: der Kette folgen
function resolveWindowId(id, s) {
  const seen = new Set();
  while (!s.windowWs[id] && s.swappedTo?.[id] !== undefined && !seen.has(id)) {
    seen.add(id);
    id = s.swappedTo[id];
  }
  return id;
}

// Hat KWin den Fenstertausch abgeschlossen? Unter Wayland meldet xdg-shell das Minimieren nicht an
// den Browser; den Zustand der weggelegten Ablage nachziehen. Scheiterte KWin, holt die Erweiterung
// das Ziel selbst nach vorn und schaltet den Tausch für die Sitzung ab (#306).
async function checkSwapFallback(intoId, entry) {
  const s = await sess();
  if (!s.windowWs[intoId]) return;
  const [w, old] = await Promise.all([getWin(intoId), getWin(entry.fromId)]);
  if (!w) return;
  if (w.state !== 'minimized' && (!old || !old.focused)) {
    if (old && !s.windowWs[entry.fromId] && old.state !== 'minimized') await minimize(entry.fromId);
    return;
  }
  await chrome.windows.update(intoId, { state: entry.state === 'maximized' ? 'maximized' : 'normal', focused: true }).catch(() => {});
  await minimize(entry.fromId);
  await setSession({ kwinSwap: false, kwinSwapDisabled: true }).catch(() => {});
}

function scheduleSwapFallback(intoId, fromId, state) {
  clearTimeout(swapFallbacks.get(intoId)?.timer);
  const entry = { fromId, state };
  entry.timer = setTimeout(() => {
    if (swapFallbacks.get(intoId) === entry) swapFallbacks.delete(intoId);
    serial(() => checkSwapFallback(intoId, entry));
  }, SWAP_FALLBACK_MS);
  swapFallbacks.set(intoId, entry);
}

// KWin hat das Zielfenster fokussiert: Sicherheitsnetz unnötig, weggelegte Ablage minimieren
async function onSwapFocused(winId) {
  const entry = swapFallbacks.get(winId);
  if (!entry) return;
  clearTimeout(entry.timer);
  swapFallbacks.delete(winId);
  if ((await sess()).windowWs[entry.fromId]) return;
  const old = await getWin(entry.fromId);
  if (old && old.state !== 'minimized') await minimize(entry.fromId);
}

// Nur die 2–3 beteiligten Fenster anhand von stashWins statt windows.getAll. Stimmt ein Eintrag
// nicht, fällt der Aufrufer auf scan() zurück.
async function findSwitchWindows(windowId, targetWs, cur, s) {
  const { stashWins } = await getStashMeta();
  let tId = null;
  let fId = null;
  for (const [id, rec] of Object.entries(stashWins)) {
    if (rec?.ws === targetWs) {
      if (tId !== null) return null;
      tId = Number(id);
    } else if (rec?.ws === cur) {
      if (fId !== null) return null;
      fId = Number(id);
    }
  }
  if (tId === null) return null;
  const extra = fId !== null && fId !== windowId && fId !== tId;
  const [main, tStash, fStash = null] = await Promise.all([windowId, tId, ...(extra ? [fId] : [])].map((id) => getWin(id, true)));
  const own = (w) => w && w.incognito === INCOGNITO;
  // Wie scan() nur normale Fenster: Ein Tastenkürzel kann aus einem Popup-Fenster kommen
  if (!own(main) || main.type !== 'normal' || stashWsOf(main)) return null;
  if (!own(tStash) || tStash.type !== 'normal' || stashWsOf(tStash) !== targetWs) return null;
  if (fId !== null && (!own(fStash) || stashWsOf(fStash) !== cur)) return null;
  return { main, tStash, fStash, otherMainShowsTarget: Object.entries(s.windowWs).some(([id, ws]) => Number(id) !== windowId && ws === targetWs) };
}

// Darf der Wechsel per Fenstertausch laufen (#306)? Unter Wayland gilt eine von KWin minimierte
// Ablage nicht als 'minimized'; bei aktiver Ablage-Seite und laufendem KWin-Skript genügt !focused.
async function canSwap(main, tStash, fStash, oldTabs, targetTabs, otherMainShowsTarget) {
  if (!(await kwinSwapKept.get())) return null;
  if (!main.focused || (main.state !== 'normal' && main.state !== 'maximized')) return null;
  const hidden = (w) => w && (w.state === 'minimized' || (!w.focused && w.state !== 'fullscreen'));
  if (!hidden(tStash) || !hidden(fStash) || stashTabsOf(fStash).length) return null;
  if (otherMainShowsTarget || !targetTabs.length || !oldTabs.some((t) => !isBlankNewTab(t))) return null;
  if (oldTabs.length + targetTabs.length < SWAP_MIN_TABS || (await keepShownKept.get())) return null;
  const stTo = tStash.tabs.find(isStashTab);
  const stFrom = fStash.tabs.find(isStashTab);
  return stTo?.active && !urlOf(stTo).includes(`?${SHOWN}#`) && stFrom?.active ? { stTo, stFrom } : null;
}

// Fragt am Ende eines Wechsels nur die 2–3 beteiligten Fenster samt Gruppen ab
async function querySwitchEnd(mainId, fromId, toId) {
  const ok = (id) => id !== undefined && id !== null;
  const tabsIn = (id) => (ok(id) ? chrome.tabs.query({ windowId: id }).catch(() => []) : []);
  const groupsIn = (id) => (ok(id) ? chrome.tabGroups.query({ windowId: id }).catch(() => null) : []);
  const [mainTabs, fromTabs, toTabs, mainGroups, fromGroups] = await Promise.all([tabsIn(mainId), tabsIn(fromId), tabsIn(toId), groupsIn(mainId), groupsIn(fromId)]);
  return { mainId, fromId, toId, mainTabs, fromTabs, toTabs, mainGroups, groups: mainGroups && fromGroups ? [...mainGroups, ...fromGroups] : null };
}

// Endstand eines Wechsels von p.from nach p.to aus querySwitchEnd: Abbild, stashWins,
// backupWindows, lastWs, dann den Vermerk entfernen. oldId: das alte Hauptfenster beim Tausch,
// before: was davor noch in storage.session gehört
async function saveSwitchEnd(p, end, oldId, before = async () => {}) {
  const { mainId, mainTabs } = end;
  if (mainTabs.length) {
    if (oldId !== undefined) image.delete(oldId);
    remember([{ id: mainId, incognito: INCOGNITO, tabs: mainTabs }], end.mainGroups);
  }
  await before();
  const { stashWins, backupWindows } = await getStashMeta();
  if (oldId !== undefined) delete stashWins[mainId];
  for (const [ws, id, tabs] of [[p.from, end.fromId, end.fromTabs], [p.to, end.toId, end.toTabs]]) {
    if (id !== undefined && id !== null && stashWsOf({ tabs }) === ws) stashWins[id] = { ws, tabs: tabIdsOf({ tabs }) };
  }
  const wins = backupWindows.filter((e) => e.id !== mainId && e.id !== oldId);
  if (mainTabs.length) wins.push({ id: mainId, ws: p.to, urls: movableTabsOf({ tabs: mainTabs }).map(urlOf) });
  await setLocal({ lastWs: p.to, stashWins, backupWindows: wins });
  noteStashWins(stashWins);
  await setPending(null);
  return 'forward';
}

// Ablage-Fenster mit seinen Tabs aus querySwitchEnd, wenn es noch die Ablage von ws ist
const stashWinOf = (id, tabs, ws) => (id !== undefined && id !== null && stashWsOf({ tabs }) === ws ? { id, incognito: INCOGNITO, tabs } : null);

async function noteStashedNow(ws) {
  const { stashedAt = {} } = await chrome.storage.session.get('stashedAt');
  return { ...stashedAt, [ws]: Date.now() };
}

// Gemeinsamer Rahmen der Wechsel und des Verschiebens: work(st) läuft in moving(…, true) und setzt
// st.done, st.failed und bei einem Wechsel nach vorn st.end; danach Symbole (icons), Sicherung
// und das Abbild (#345). Ein Fehler zählt nur, wenn die Aktion nicht doch abgeschlossen wurde.
async function runGuarded(work, icons = async () => {}, p = null) {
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

// Nach einem Fehler: den Wechsel anhand der Fenster abschließen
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

const unwind = (st, err) => {
  console.warn('[workspaces] Wechsel unterbrochen, schließe ihn anhand der Fenster ab:', err);
  st.failed = err;
};

// Der Tab, den das Ziel zeigt: lastTab, sonst der in der Sicherung markierte (#351), sonst der erste
const showTabOf = async (s, ws, tabs) => tabs.find((t) => t.id === s.lastTab[ws]) || markedTab(savedOf((await getBackup()).backup[ws]), tabs) || tabs[0];

// Pfad 1: Dreiertausch (M = Hauptfenster, W = Zielablage, E = leere Quellablage). Nur die zwei
// Ablage-Seiten wechseln das Fenster, das KWin-Skript tauscht W und M ohne Flackern (#306).
async function swapTo(main, tStash, fStash, stTo, stFrom, cur, targetWs, s, oldTabs, targetTabs, shown) {
  const prevFb = swapFallbacks.get(main.id);
  if (prevFb) {
    clearTimeout(prevFb.timer);
    swapFallbacks.delete(main.id);
    if (![tStash.id, fStash.id].includes(prevFb.fromId) && !s.windowWs[prevFb.fromId]) minimize(prevFb.fromId);
  }
  const active = main.tabs.find((t) => t.active);
  const fromActive = active && !active.pinned && !isBlankNewTab(active) ? active.id : null;
  if (fromActive !== null) s.lastTab[cur] = fromActive;
  const showTab = await showTabOf(s, targetWs, targetTabs);
  // Helium ab 0.22 teilt angeheftete Tabs mit allen Fenstern, W hat sie schon. In Chrome gehören
  // sie nur M und gehen nach dem Umschalten mit nach W.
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
        // stTo muss in E aktiv sein, bevor stFrom E verlässt: sonst verliert E kurz seine
        // KWin-Markierung und KWin bricht wegen zwei Kandidaten ab
        const ePins = fStash.tabs.filter((t) => t.pinned).length;
        await Promise.all([
          chrome.tabs.update(showTab.id, { active: true }),
          chrome.tabs.move(stTo.id, { windowId: fStash.id, index: ePins }),
          chrome.tabs.update(stTo.id, { active: true }),
          chrome.tabs.move(stFrom.id, { windowId: main.id, index: mPins.length }),
          chrome.tabs.update(stFrom.id, { active: true }),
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
        const at = changes;
        const end = { ...(await querySwitchEnd(tStash.id, main.id, fStash.id)), at, oldId: main.id };
        await chrome.storage.session.set({ stashedAt: await noteStashedNow(cur) });
        st.done = await saveSwitchEnd(p, end, main.id);
        st.end = end;
      } catch (err) {
        console.warn('[workspaces] Fenstertausch unterbrochen, schließe ihn anhand der Fenster ab:', err);
        st.failed = err;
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

// Nach einem Fenstertausch zeigt intoId den Workspace to statt oldId
function swapSess(s, oldId, intoId, to, from) {
  delete s.windowWs[oldId];
  s.windowWs[intoId] = to;
  delete s.prevWs[oldId];
  s.prevWs[intoId] = from;
  delete s.swappedTo[intoId];
  s.swappedTo[oldId] = intoId;
}

// Räumt die alten Tabs eines Wechsels weg: leere neue Tab-Seiten schließen, den Rest in die Ablage
// von from (fStash, sonst ensureStash). Bleibt nichts und hält nichts sonst den Workspace, leert
// es vorher seine Sicherung (#288). found(): scan(), höchstens einmal. Ergebnis: Ablage-Fenster
// und ob es neu ist.
async function stashOld(p, oldTabs, fStash, found, s) {
  const blanks = oldTabs.filter(isBlankNewTab);
  const oldLeft = oldTabs.filter((t) => !isBlankNewTab(t));
  if (!oldLeft.length && (!p.oldTabs.length || blanks.length) && !fStash) {
    const { stash, mains } = await found();
    // Ein noch nicht zugeordnetes Fenster (nach dem Neuladen der Erweiterung) kann ihn zeigen
    if (!stash.has(p.from) && !mains.some((w) => w.id !== p.windowId && (s.windowWs[w.id] ?? p.from) === p.from)) await clearBackup(p.from, true);
  }
  // Vor dem Verschieben: Eine leere Seite in einer Gruppe ginge sonst mit in die Ablage
  await removeTabs(blanks);
  if (!oldLeft.length) return { id: fStash?.id, moved: false };
  const st = fStash ? { windowId: fStash.id, tabId: fStash.tabs.find(isStashTab).id } : await ensureStash(p.from, false, found.peek?.()?.stash);
  await moveOrdered(oldLeft, st.windowId);
  await chrome.tabs.update(st.tabId, { active: true });
  return { id: st.windowId, moved: true, created: !!st.created };
}

// Höchstens ein scan(), auch über mehrere Aufrufe; peek() gibt ihn, falls schon gelaufen
function lazyScan(have = null) {
  const f = async () => (have ??= await scan());
  f.peek = () => have;
  return f;
}

// shown() meldet, dass der Wechsel zu sehen ist (userActionShown). read: der schon nach
// resumeSwitch() gelesene Laufzeitzustand (showWs).
async function switchTo(windowId, targetWs, shown = () => {}, read = null) {
  if (!read) await resumeSwitch();
  const [cfg, s] = await Promise.all([getConfig(), read?.s ?? sess()]);
  if (!cfg.workspaces.some((w) => w.id === targetWs)) return;
  windowId = resolveWindowId(windowId, s);
  const cur = s.windowWs[windowId] || cfg.lastWs;
  if (cur === targetWs) return;
  const found = lazyScan();
  let w = await findSwitchWindows(windowId, targetWs, cur, s);
  if (!w) {
    const { stash, mains } = await found();
    w = { main: mains.find((x) => x.id === windowId), tStash: stash.get(targetWs), fStash: stash.get(cur) || null };
    w.otherMainShowsTarget = mains.some((x) => x.id !== windowId && s.windowWs[x.id] === targetWs);
  }
  const { main, tStash, fStash, otherMainShowsTarget } = w;
  if (!main) return;
  const oldTabs = movableTabsOf(main);
  const targetTabs = tStash ? stashTabsOf(tStash) : [];

  // Pfad 1: KWin-Fenstertausch (#306)
  const marks = await canSwap(main, tStash, fStash, oldTabs, targetTabs, otherMainShowsTarget);
  if (marks) return swapTo(main, tStash, fStash, marks.stTo, marks.stFrom, cur, targetWs, s, oldTabs, targetTabs, shown);

  // Mehrere Fenster dürfen denselben Workspace zeigen (z. B. nach Strg+N). lastTab speichert
  // setPending() mit dem Vermerk
  const active = main.tabs.find((t) => t.active);
  if (active && !active.pinned) s.lastTab[cur] = active.id;
  const p = { windowId, from: cur, to: targetWs, oldTabs: oldTabs.map((t) => t.id) };

  if (tStash && targetTabs.length) return switchFromStash(p, main, tStash, fStash, s, oldTabs, targetTabs, found, shown);

  // Ziel hat noch keine Ablage (aus der Sicherung) oder sie ist leer
  await runGuarded(
    async (st) => {
      try {
        // Im try: Scheitert nur das Schreiben in storage.local, räumt finishSwitch() den Vermerk ab
        await setPending(p, s);
        let brought = [];
        let marked = null;
        const b = !tStash && !otherMainShowsTarget && (await getBackup()).backup[targetWs];
        if (b) {
          await setPending({ ...p, restoring: true });
          const r = await recreate(savedOf(b), windowId, false, false, [], [], noteFailed);
          [brought, marked] = [r.ids, r.active];
          await keepFailed(targetWs, r.failed);
          await keepLater(targetWs, r.later, 'saved');
          await setPending(p);
        }
        if (!brought.length) brought = [(await chrome.tabs.create({ windowId, active: true })).id];
        const show = brought.includes(s.lastTab[targetWs]) ? s.lastTab[targetWs] : (marked ?? brought[0]);
        await chrome.tabs.update(show, { active: true });
        await loadIfDiscarded(show);
      } catch (err) {
        unwind(st, err);
      }
      await recover(st, shown, !st.failed);
    },
    () => updateIcons(windowId),
  );
}

// Pfad 2: Liegt das Ziel in einer Ablage mit Tabs, zuerst nur den Tab, den es zeigt (samt seiner
// Gruppe), holen, dann die alten Tabs wegräumen, dann den Rest in der ursprünglichen Reihenfolge.
// So schwillt die Tab-Leiste nie auf 2N an.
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
      // 1. Den Tab holen und aktivieren. Ist in der Zielablage ein anderer Tab aktiv (Tab-Suche),
      // zuerst die Ablage-Seite: Sonst klappt Chromium beim Herausziehen eine Gruppe auf.
      try {
        await setPending(p, s);
        const stTo = tStash.tabs.find(isStashTab);
        if (stTo && !stTo.active) await chrome.tabs.update(stTo.id, { active: true });
        await moveOrdered(showUnit, windowId);
        await chrome.tabs.update(showTab.id, { active: true });
        await loadIfDiscarded(showTab.id);
      } catch (err) {
        unwind(st, err);
        return recover(st, shown);
      }
      try {
        s.windowWs[windowId] = targetWs;
        s.prevWs[windowId] = cur;
        await setSession({ windowWs: s.windowWs, prevWs: s.prevWs, snapshotDue: true });
        shown();
        // 2. Alte Tabs wegräumen, die Tab-Leiste schrumpft vor dem Rest
        const old = await stashOld(p, oldTabs, fStash, found, s);
        // 3. Die übrigen Tabs des Ziels vor und hinter den gezeigten
        try {
          if (beforeTabs.length) await moveOrdered(beforeTabs, windowId, main.tabs.filter((t) => t.pinned).length);
          if (afterTabs.length) await moveOrdered(afterTabs, windowId);
        } catch (err) {
          console.warn('[workspaces] Restliche Ziel-Tabs unterbrochen, schließe Wechsel ab:', err);
          st.done = await finishSwitch();
          return;
        }
        // 4. Endstand nur der beteiligten Fenster (ohne windows.getAll)
        const at = changes;
        const end = { ...(await querySwitchEnd(windowId, old.id, tStash.id)), at };
        st.done = await saveSwitchEnd(p, end, undefined, async () => {
          if (!old.moved) return;
          await chrome.storage.session.set({ stashedAt: await noteStashedNow(cur) });
          if (old.created) await focusWin(windowId);
        });
        st.end = end;
      } catch (err) {
        scheduleReconcile();
        throw err;
      }
    },
    (st) => updateIcons(windowId, undefined, st.end && { wsId: targetWs, tabs: st.end.mainTabs }),
    p,
  );
}

// Schließt einen unterbrochenen Fenstertausch anhand der drei Fenster ab, über jeden möglichen
// Abbruchpunkt hinweg, auch nach dem Neuladen (Chromium schließt dabei alle Ablage-Seiten).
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
    // Noch gar nichts passiert (etwa pendingSwitch nicht gespeichert): zurückrollen
    if (M && stToInW?.active && !M.tabs.some((t) => t.id === sw.stFrom) && !pinsMoved && W.state === 'minimized') {
      await setPending(null);
      return 'back';
    }
    if (sw.fromActive) s.lastTab[p.from] = sw.fromActive;
    const query = (id) => chrome.tabs.query({ windowId: id });
    if (M && sw.pins?.length) {
      const still = sw.pins.filter((id) => M.tabs.some((t) => t.id === id));
      if (still.length) await chrome.tabs.move(still, { windowId: W.id, index: 0 });
      const wNow = await query(W.id);
      await Promise.all(sw.pins.filter((id) => wNow.some((t) => t.id === id && !t.pinned)).map((id) => chrome.tabs.update(id, { pinned: true }).catch(() => {})));
    }
    const wTabs = await query(W.id);
    const show = wTabs.find((t) => t.id === sw.show) || movableTabsOf({ tabs: wTabs })[0];
    if (show && !show.active) await chrome.tabs.update(show.id, { active: true }).catch(() => {});
    if (show) await loadIfDiscarded(show.id);
    // Die Ablage-Seite von ws (Tab-ID id) in tabs
    const mark = (tabs, id, ws) => tabs.find((t) => t.id === id || (isStashTab(t) && stashWsOf({ tabs: [t] }) === ws));
    // Bringt die Ablage-Seite von ws (aus src()) nach win, sonst aktiviert oder legt sie sie dort an
    const placeMark = async (win, id, ws, src) => {
      const tabs = await query(win.id);
      const index = tabs.filter((t) => t.pinned).length;
      const here = mark(tabs, id, ws);
      const from = await src();
      if (from) {
        await chrome.tabs.move(from.id, { windowId: win.id, index });
        await chrome.tabs.update(from.id, { active: true });
      } else if (here) {
        if (!here.active) await chrome.tabs.update(here.id, { active: true });
      } else await chrome.tabs.create({ windowId: win.id, url: `${STASH_PAGE}#${ws}`, index, active: true });
    };
    const wStTo = mark(wTabs, sw.stTo, p.to);
    if (E) {
      await placeMark(E, sw.stTo, p.to, () => wStTo);
      // Nach einem Neuladen legte Chromium womöglich eine neue Tab-Seite in das leere E
      await removeTabs(movableTabsOf({ tabs: await query(E.id) }).filter(isBlankNewTab));
      if (E.state !== 'minimized') await minimize(E.id);
    } else if (wStTo) await chrome.tabs.remove(wStTo.id).catch(() => {});
    if (M) {
      await placeMark(M, sw.stFrom, p.from, async () => E && mark(await query(E.id).catch(() => []), sw.stFrom, p.from));
      await removeTabs((await query(M.id)).filter((t) => p.oldTabs.includes(t.id) && isBlankNewTab(t)));
    }
    // Sichtbarkeit absichern: KWin hat seinen Kandidaten womöglich verworfen
    const wInfo = await getWin(W.id);
    if (wInfo && (wInfo.state === 'minimized' || !wInfo.focused)) {
      await chrome.windows.update(W.id, { state: sw.state === 'maximized' ? 'maximized' : 'normal', focused: true }).catch(() => {});
    }
    const mInfo = M && (await getWin(M.id));
    if (mInfo && mInfo.state !== 'minimized') await minimize(M.id);
    swapSess(s, p.windowId, W.id, p.to, p.from);
    const stashedAt = await noteStashedNow(p.from);
    await setSession({ windowWs: s.windowWs, prevWs: s.prevWs, lastTab: s.lastTab, swappedTo: s.swappedTo, lastMain: W.id, stashedAt });
    return saveSwitchEnd(p, await querySwitchEnd(W.id, M?.id, E?.id), p.windowId);
  });
}

// Schließt einen begonnenen Wechsel anhand der vorhandenen Tabs ab. Sind schon Tabs des Ziels im
// Fenster, wird er zu Ende geführt, sonst gilt er als nicht begonnen. Wirft bei einem Fehler; der
// Vermerk bleibt dann und der nächste Versuch setzt fort.
async function finishSwitch() {
  const p = await getPending();
  if (!p) return null;
  if (p.swap) return finishSwap(p);
  return moving(async () => {
    // Die Gruppen fürs Abbild; scheitert die Abfrage, behält es die bekannten (null)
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
    // Das Abbild zeigt ab hier die angekommenen Tabs: Schließt das letzte Fenster vorher, sicherte
    // onWindowRemoved() sonst nur die Tabs von p.from unter p.to (#345)
    remember([main], mainGroups);
    const moved = await stashOld(p, tabs.filter((t) => old.has(t.id)), null, lazyScan(scanned), s);
    const tStash = stash.get(p.to);
    if (tStash) {
      const rest = stashTabsOf(tStash);
      if (p.beforeIds?.length) {
        const before = rest.filter((t) => p.beforeIds.includes(t.id));
        const after = rest.filter((t) => !p.beforeIds.includes(t.id));
        const at = main.tabs.filter((t) => t.pinned).length + main.tabs.filter((t) => p.beforeIds.includes(t.id)).length;
        if (before.length) await moveOrdered(before, p.windowId, at);
        if (after.length) await moveOrdered(after, p.windowId);
      } else if (rest.length) await moveOrdered(rest, p.windowId);
    } else if (p.restoring) {
      // Endete der Service Worker beim Anlegen aus der Sicherung: den Rest ergänzen und alle gruppieren
      const list = savedOf((await getBackup()).backup[p.to]);
      const r = await recreate(list, p.windowId, false, false, arrived, goneIn(p.failed, list), noteFailed);
      await keepFailed(p.to, r.failed);
      await keepLater(p.to, r.later, 'saved');
    }
    if (p.show && !main.tabs.some((t) => t.id === p.show && t.active)) {
      await chrome.tabs.update(p.show, { active: true }).catch(() => {});
      await loadIfDiscarded(p.show);
    }
    const end = await querySwitchEnd(p.windowId, moved.id ?? stash.get(p.from)?.id, tStash?.id);
    return saveSwitchEnd(p, end, undefined, async () => {
      let stashedAt;
      if (moved.moved) {
        stashedAt = await noteStashedNow(p.from);
        if (moved.created) await focusWin(p.windowId);
      }
      s.windowWs[p.windowId] = p.to;
      s.prevWs[p.windowId] = p.from;
      // Sonst stünde die Zuordnung bis zum nächsten Snapshot nur in storage.session (#270)
      await saveSess(stashedAt ? { ...s, stashedAt } : s);
    });
  });
}

// Klick im Popup: Zeigt ein anderes Fenster den Workspace, kommt es nach vorn (#190). Liegen noch
// Tabs in seiner Ablage (zwei Fenster zeigten ihn, eins wechselte weg), kommen sie dazu (#382).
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
    // Erst sichern: Bis dahin kennen Abbild und stashWins die geholten Tabs nicht (#345)
    try {
      await snapshot();
    } finally {
      await updateIcons(target);
    }
  }
  if (other) await chrome.windows.update(other.id, { focused: true });
}

// Zusammengefasste Tastendrücke (#300) können mehr als eine Runde ergeben
async function switchRelative(windowId, step) {
  const [cfg, s] = await Promise.all([getConfig(), sess()]);
  windowId = resolveWindowId(windowId, s);
  const i = cfg.workspaces.findIndex((w) => w.id === (s.windowWs[windowId] || cfg.lastWs));
  if (cfg.workspaces.length > 1) await switchTo(windowId, cycle(cfg.workspaces, i, step).id);
}

async function switchToIndex(windowId, i) {
  const [cfg, s] = await Promise.all([getConfig(), sess()]);
  if (cfg.workspaces[i]) await switchTo(resolveWindowId(windowId, s), cfg.workspaces[i].id);
}

// Zurück zum vorher gezeigten Workspace (wie Alt+Tab)
async function switchToLast(windowId) {
  const s = await sess();
  const id = resolveWindowId(windowId, s);
  if (s.prevWs[id]) await switchTo(id, s.prevWs[id]);
}

// ---------------------------------------------------------------- Tab verschieben

// Tastenkürzel (#352): in den Workspace step Plätze weiter, gezählt von dem seines Fensters
async function moveTabRelative(tabId, step) {
  await resumeSwitch();
  const tab = await chrome.tabs.get(tabId);
  const cfg = await getConfig();
  const cur = (await sess()).windowWs[tab.windowId] || cfg.lastWs;
  const i = cfg.workspaces.findIndex((w) => w.id === cur);
  if (cfg.workspaces.length > 1 && i >= 0) await moveTabToWs(tabId, cycle(cfg.workspaces, i, step).id);
}

async function moveTabToIndex(tabId, i) {
  const ws = (await getConfig()).workspaces[i];
  if (ws) await moveTabToWs(tabId, ws.id);
}

// Löst die Tabs pick aus win, damit sie gehen können: Das Fenster darf nicht leer werden, und
// angeheftete werden von rechts nach links gelöst (so behalten mehrere ihre Reihenfolge). Gruppen,
// die ganz mitgehen, bleiben (group oder multi: mehrere Tabs), sonst verlassen die Tabs sie.
async function detach(win, pick, group, multi) {
  const left = win.tabs.filter((t) => !pick.has(t.id));
  if (!left.length || (win.tabs.some((t) => pick.has(t.id) && !t.pinned) && left.every((t) => t.pinned))) await chrome.tabs.create({ windowId: win.id, active: true });
  for (const t of [...win.tabs].reverse()) if (pick.has(t.id) && t.pinned) await chrome.tabs.update(t.id, { pinned: false });
  // Nach dem Lösen haben sich die Positionen verschoben
  const all = await chrome.tabs.query({ windowId: win.id });
  const whole = (gid) => gid >= 0 && (group || multi) && all.every((t) => t.groupId !== gid || pick.has(t.id));
  return all.filter((t) => pick.has(t.id)).map((t) => ({ ...t, groupId: whole(t.groupId) ? t.groupId : -1 }));
}

// Verschiebt den Tab und alle mit ihm markierten (Strg/Shift), mit group seine ganze Gruppe
async function moveTabToWs(tabId, wsId, group = false) {
  await resumeSwitch();
  // Das Ziel kann inzwischen gelöscht sein; sonst entstünde eine Ablage, die der Abgleich als
  // „Wiederhergestellt“ zurückholt
  if (!(await getConfig()).workspaces.some((w) => w.id === wsId)) return;
  const tab = await chrome.tabs.get(tabId);
  const s = await sess();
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
      // Bisher geändert hat sich nur das Quellfenster
      const targetWindowId = shownIn ? shownIn.id : (await ensureStash(wsId, true, stash)).windowId;
      await setMark('pendingMove', { fromWindowId: main.id, to: wsId, targetWindowId, isStash: !shownIn, tabs: list.map((t) => t.id), group: !!group });
      await moveOrdered(list, targetWindowId);
    } catch (err) {
      console.warn('[workspaces] Verschieben unterbrochen, schließe es anhand der Fenster ab:', err);
      st.failed = err;
    }
    try {
      st.done = await finishMove(true);
    } catch (err) {
      scheduleReconcile();
      throw err;
    }
  });
}

// Schließt einen Tab-Transfer ('pendingMove') anhand der Tabs ab: Sind schon welche im Ziel, wird
// der Rest nachgeholt, sonst gilt er als nicht begonnen. focus: das Quellfenster wieder nach vorn
async function finishMove(focus = false) {
  const p = await getMark('pendingMove');
  if (!p) return null;
  if (!(await getConfig()).workspaces.some((w) => w.id === p.to)) {
    await setMark('pendingMove', null);
    return 'gone';
  }
  return moving(async () => {
    const s = await sess();
    const { stash, mains } = await scan();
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
      const marker = target.tabs.find(isStashTab);
      if (marker) await chrome.tabs.update(marker.id, { active: true });
      if (focus) await focusWin(p.fromWindowId);
      await rememberStashWin(target.id, p.to, tabIdsOf({ tabs: await chrome.tabs.query({ windowId: target.id }) }));
      await noteArrived(p.tabs, p.to);
    }
    const s2 = await sess();
    for (const id of ids) delete s2.tabOrigin[id];
    await saveSess(s2);
    // In einer Ablage trägt der Tab kein sichtbares Symbol; das setzt der nächste Wechsel dorthin
    if (!p.isStash) {
      const src = await iconSource();
      await Promise.all([...ids].map((id) => setTabIcon(id, p.to, src)));
    }
    await setMark('pendingMove', null);
    return 'forward';
  });
}

// Öffnet einen Link (Kontextmenü) im Hintergrund des Workspace: in einem Fenster, das ihn zeigt,
// bevorzugt dem, in dem geklickt wurde, sonst in seiner Ablage
async function openLinkInWs(url, wsId, fromWindowId) {
  await resumeSwitch();
  if (!(await getConfig()).workspaces.some((w) => w.id === wsId)) return; // siehe moveTabToWs
  const s = await sess();
  const { stash, mains } = await scan();
  const shows = mains.filter((w) => s.windowWs[w.id] === wsId);
  const shownIn = shows.find((w) => w.id === fromWindowId) || shows[0];
  await markSnapshotDue();
  let saved = false;
  try {
    // Wie in moveTabToWs() frischt erst snapshot() das Abbild auf (#345)
    const tab = await moving(async () => {
      if (shownIn) return chrome.tabs.create({ windowId: shownIn.id, url, active: false });
      const st = await ensureStash(wsId, true, stash);
      // Lädt die Erweiterung neu, bevor snapshot() den Tab einträgt, ließe repairStashes die
      // Ablage ohne bekannten Tab sonst als Hauptfenster stehen (#289)
      const { stashWins } = await getStashMeta();
      stashWins[st.windowId] = { ...stashWins[st.windowId], link: true };
      await setLocal({ stashWins });
      noteStashWins(stashWins);
      const t = await chrome.tabs.create({ windowId: st.windowId, url, active: false });
      await noteArrived([t.id], wsId);
      if (fromWindowId !== undefined) await focusWin(fromWindowId);
      return t;
    }, true);
    if (shownIn) await setTabIcon(tab.id, wsId);
    saved = await snapshot();
  } finally {
    movedSaved(saved);
  }
}

// Ein Tab in einer Ablage wurde aktiv, ohne dass die Erweiterung es war (etwa über die Tab-Suche).
// Die Ablage verliert dabei ihren Titel und wird sichtbar: Das zuletzt benutzte Hauptfenster zeigt
// deshalb diesen Workspace mit dem gewählten Tab.
async function showStashTab(tabId) {
  // Vor dem ersten Abgleich nach dem Neuladen fehlen die Ablage-Seiten noch
  if ((await get1('session', 'entriesUntil')) === undefined) return;
  await resumeSwitch();
  const s = await sess();
  const { stash, mains } = await scan();
  const sw = [...stash.values()].find((w) => w.tabs.some((t) => t.id === tabId && t.active && !isStashTab(t)));
  if (!sw) return;
  const lastMain = await get1('session', 'lastMain');
  const main = mains.find((w) => w.id === lastMain && s.windowWs[w.id]) || mains.find((w) => s.windowWs[w.id]);
  if (!main) return; // der Abgleich räumt auf
  const tab = sw.tabs.find((t) => t.id === tabId);
  const done = async () => {
    await minimize(sw.id);
    await focusWin(main.id);
  };
  if (tab.pinned) {
    // Eine Kopie eines angehefteten Tabs, die Helium ab 0.22 in jede Ablage legt (#265): die
    // Ablage-Seite wieder aktivieren, im Hauptfenster seinen angehefteten Tab
    await moving(async () => {
      await chrome.tabs.update(sw.tabs.find(isStashTab).id, { active: true });
      const twin = main.tabs.find((t) => t.pinned && urlOf(t) === urlOf(tab));
      if (twin) await chrome.tabs.update(twin.id, { active: true });
    });
    return done();
  }
  const ws = stashWsOf(sw);
  s.lastTab[ws] = tabId;
  await saveSess(s);
  if (s.windowWs[main.id] !== ws) await switchTo(main.id, ws);
  else {
    // Das Fenster zeigt den Workspace schon, die Ablage stammt von einem zweiten Fenster
    await moving(async () => {
      await moveOrdered(stashTabsOf(sw), main.id);
      await chrome.tabs.update(tabId, { active: true });
    });
    await updateIcons(main.id);
    await snapshot();
  }
  await done();
  await syncMute();
}
