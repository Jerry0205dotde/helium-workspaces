// Hintergrundlogik: Workspace wechseln, Tab in einen anderen Workspace verschieben

// Eine Ablage, die gerade aus der Sicherung entsteht, steht in storage.local
// ('pendingStash': ihr Workspace ws, Fenster windowId, gescheiterte Einträge failed wie bei
// noteFailed), damit der Vermerk auch ein Neuladen der Erweiterung übersteht (onStartup
// verwirft ihn). Bis sie vollständig ist, sichert snapshot() nichts, sonst ersetzten ihre
// ersten Tabs die Sicherung. Endet der Service Worker vorher, lädt die Erweiterung neu oder
// scheitert der Aufbau, ergänzt resumeStash() den Rest. stash: die Ablagen aus einem scan()
// des Aufrufers, wenn sich die Ablage von wsId seither nicht geändert hat (#345)
async function ensureStash(wsId, restoreBackup, stash = null) {
  stash ??= (await scan()).stash;
  const w = stash.get(wsId);
  if (w) {
    await rememberStashWin(w.id, wsId, stashTabsOf(w).map((t) => t.id));
    return { windowId: w.id, tabId: w.tabs.find(isStashTab).id };
  }
  const b = restoreBackup && (await getBackup()).backup[wsId];
  if (b) await chrome.storage.local.set({ pendingStash: { ws: wsId } });
  try {
    const win = await createOwnWindow({ url: `${STASH_PAGE}#${wsId}`, focused: false, state: 'minimized' });
    // Helium ab 0.22 legt die angehefteten Tabs erst danach dazu, vor die Ablage-Seite (#265)
    const tabId = (win.tabs.find(isStashTab) || win.tabs[0]).id;
    if (b) await chrome.storage.local.set({ pendingStash: { ws: wsId, windowId: win.id } });
    await rememberStashWin(win.id, wsId, []);
    if (restoreBackup) {
      if (b) {
        const r = await recreate(savedOf(b), win.id, false, false, [], [], noteStashFailed);
        await keepFailed(wsId, r.failed);
        await keepLater(wsId, r.later, 'saved');
        await rememberStashWin(win.id, wsId, r.ids);
        await chrome.storage.local.remove('pendingStash');
      }
      await chrome.tabs.update(tabId, { active: true });
    }
    return { windowId: win.id, tabId, created: true };
  } catch (err) {
    if (b) scheduleReconcile(); // schließt den Aufbau ab, bis dahin keine Snapshots
    throw err;
  }
}

async function getPendingStash() {
  return (await chrome.storage.local.get('pendingStash')).pendingStash || null;
}

async function noteStashFailed(i, e) {
  const p = await getPendingStash();
  if (p) await chrome.storage.local.set({ pendingStash: { ...p, failed: [...(p.failed || []), { i, url: e.url }] } });
}

// Ergänzt eine unvollständig aus der Sicherung angelegte Ablage (siehe ensureStash) um die
// fehlenden Tabs und gruppiert sie samt den schon angelegten.
async function resumeStash() {
  const p = await getPendingStash();
  if (!p) return false;
  const w = (await scan()).stash.get(p.ws);
  if (w) {
    console.info('[workspaces] ergänze unvollständige Ablage aus der Sicherung:', p.ws);
    const list = savedOf((await getBackup()).backup[p.ws]);
    // Wie in finishSwitch(): nur Einträge, die noch an ihrer Stelle stehen
    const gone = (p.failed || []).filter((f) => list[f.i]?.url === f.url).map((f) => f.i);
    await moving(async () => {
      const r = await recreate(list, w.id, false, false, stashTabsOf(w), gone, noteStashFailed);
      await keepFailed(p.ws, r.failed);
      await keepLater(p.ws, r.later, 'saved');
      await rememberStashWin(w.id, p.ws, r.ids);
      await chrome.tabs.update(w.tabs.find(isStashTab).id, { active: true });
    });
  }
  await chrome.storage.local.remove('pendingStash');
  return true;
}

// Ein begonnener Tab-Transfer steht in storage.local ('pendingMove'), damit er auch ein
// Neuladen der Erweiterung übersteht (onStartup verwirft ihn). Solange er dort steht,
// sichert snapshot() nichts; finishMove() schließt ihn anhand der vorhandenen Tabs ab.
async function getPendingMove() {
  return (await chrome.storage.local.get('pendingMove')).pendingMove || null;
}

async function setPendingMove(p) {
  if (p) await chrome.storage.local.set({ pendingMove: p });
  else await chrome.storage.local.remove('pendingMove');
}

async function resumeMove() {
  const p = await getPendingMove();
  if (!p) return false;
  console.info('[workspaces] setze unterbrochenes Verschieben fort:', p.to);
  const r = await finishMove();
  console.info('[workspaces] Ergebnis:', r);
  if (r === 'forward') await snapshot().catch((e) => console.warn('[workspaces] Sicherung nach Verschieben', e));
  return true;
}

// Ein begonnener Wechsel steht in storage.session ('pendingSwitch': Fenster, alter und
// neuer Workspace, IDs der alten Tabs). Solange er dort steht, ist der Tab-Bestand im
// Übergang: snapshot() sichert dann nichts, und finishSwitch() schließt ihn ab – nach
// einem Fehler, beim nächsten Wechsel oder nach einem Neustart des Service Workers.
// Bis zum Abschluss steht er zusätzlich in storage.local, damit er auch ein Neuladen der
// Erweiterung übersteht (onStartup verwirft ihn). Sonst ordnete der Abgleich die schon
// angelegten oder aus der Ablage geholten Tabs dem alten Workspace zu (#269, #322).
async function getPending() {
  const { pendingSwitch } = await chrome.storage.session.get('pendingSwitch');
  return pendingSwitch || (await chrome.storage.local.get('pendingSwitch')).pendingSwitch || null;
}

// Fenster vor dem laufenden Wechsel ({ win, ws, stash, groups }): win zeigte ws, stash nennt die
// Ablagen beider Workspaces. Geht das Fenster mittendrin zu, sichert onWindowRemoved() diesen
// Stand. Er gilt nur, solange der Wechsel läuft: Danach bleiben beim Schließen die Ablagen offen,
// und nichts wird überschrieben. Endete der Service Worker mittendrin, gilt die Sicherung, wenn sie
// zu Beginn aktuell war (current im Vermerk) und seither nichts geschah.
let before = null;

// Ein gescheiterter Wechsel bleibt vermerkt, bis der Abgleich ihn abschließt: Bis dahin kann der
// Nutzer die Tabs ändern. Es genügt, wenn einer der beiden Speicher das festhält
async function distrustPending() {
  const p = await getPending();
  if (!p?.current) return;
  const pendingSwitch = { ...p, current: false };
  await Promise.allSettled([setSession({ pendingSwitch }), chrome.storage.local.set({ pendingSwitch })]);
}

// Nach einem Wechsel: Schließt keins seiner Fenster gerade, ist er gescheitert
async function dropBefore() {
  if (!before) return;
  const ids = [before.win, ...before.stash.map(([, w]) => w)].filter(Boolean).map((w) => w.id);
  const open = await chrome.windows.getAll().catch(() => null);
  if (!ids.some(isClosing) && (!open || ids.every((id) => open.some((w) => w.id === id)))) {
    before = null;
    await distrustPending();
  }
}

// Das Fenster geht mitten im Wechsel zu: Der Vermerk bleibt für onWindowRemoved() stehen
function stopIfClosed(open, ...ids) {
  if (!open || ids.some(isClosing)) throw new Error('Fenster mitten im Wechsel geschlossen');
}

// Tabs scheitern auch, weil ihr Fenster zugeht. Sie gehören dann nicht nach failed
async function stopIfFailed(r, windowId) {
  stopIfClosed(!r.failed.length || (await chrome.windows.get(windowId).catch(() => null)), windowId);
}

// Der Vermerk in storage.local geht zuerst und kommt zuletzt: Was ein Abbruch dazwischen
// übrig lässt, ist nie älter als der in storage.session. also: weitere Werte für
// storage.session, im selben Schreibzugriff wie der Vermerk (#390)
async function setPending(p, also = {}) {
  if (!p) await chrome.storage.local.remove('pendingSwitch');
  if (p) await setSession({ ...also, pendingSwitch: p });
  else await removeSession('pendingSwitch');
  if (p) await chrome.storage.local.set({ pendingSwitch: p });
  else before = null;
}

// Merkt im begonnenen Wechsel, dass Eintrag i (e) der Sicherung nicht angelegt werden
// konnte. Endet der Service Worker danach, ordnet finishSwitch() die schon angelegten Tabs
// so den richtigen Einträgen zu und bewahrt die gescheiterten auf (#148).
async function noteFailed(i, e) {
  const p = await getPending();
  if (p) await setPending({ ...p, failed: [...(p.failed || []), { i, url: e.url }] });
}

// Nimmt ein abgebrochenes Löschen zurück (resumeDelete), setzt einen unterbrochenen Aufbau nach
// dem Start (resumeStart), Aufbau einer Ablage, Tab-Transfer, Wechsel oder ein unterbrochenes
// Nachlegen (resumeFeed) fort, bevor etwas anderes die Zuordnung liest.
async function resumeSwitch() {
  // Steht nichts an, wie meist, genügt ein Blick auf alle Vermerke zugleich
  const { local, session } = await getMarks();
  // Eine Sicherung aus einer früheren Aktion fehlt noch, die Zähler wissen nach einem Neustart des
  // Service Workers nichts davon: scopedSnapshot() sichert dann wieder alle Workspaces
  if (session.backupError || session.snapshotDue) changes++;
  const due = [local.pendingDelete, session.pendingStart, local.pendingStart, local.pendingStash, local.pendingMove, session.pendingSwitch, local.pendingSwitch, local.pendingFeed];
  if (!due.some(Boolean)) return false;
  // Was hier fortgesetzt wird, kennt der Hinweis eines folgenden Wechsels nicht
  setMuteHint(null);
  const undeleted = await resumeDelete();
  const started = await resumeStart();
  const stashed = await resumeStash();
  const moved = await resumeMove();
  const resumed = stashed || moved || started || undeleted;
  const p = await getPending();
  if (!p) return !!(await resumeFeed()) || resumed;
  console.info('[workspaces] setze unterbrochenen Wechsel fort:', p.from, '→', p.to);
  await distrustPending();
  const r = await finishSwitch();
  console.info('[workspaces] Ergebnis:', r);
  // Die Tabs des Ziels tragen sonst das Symbol des alten Workspace
  if (r === 'forward') await updateIcons(p.swap ? p.swap.into : p.windowId);
  return true;
}

// Mindestzahl der Tabs beider Workspaces zusammen für den Fenstertausch (KWin Wayland):
// Darunter ist das gezielte Verschieben (aktiver Tab zuerst) mindestens genauso schnell
// und behält dieselbe Fenster-ID.
const SWAP_MIN_TABS = 30;
const SWAP_FALLBACK_MS = 350;
const swapFallbacks = new Map(); // intoId → { fromId, state, timer }

// Eine leere neue Tab-Seite (etwa von Strg+N) hält nichts fest: schließen statt ablegen (#219)
const isBlankNewTab = (t) => isNewTab(t) && (!t.pendingUrl || isNewTab({ url: t.pendingUrl }));

// Nach einem Fenstertausch zeigt eine ältere Fenster-ID (z. B. aus schnellen Tastenkürzeln #300)
// noch auf das weggelegte Fenster. Folgt der Kette, solange das Fenster selbst kein Hauptfenster ist.
function resolveWindowId(windowId, s) {
  let id = windowId;
  const seen = new Set();
  while (!s.windowWs[id] && s.swappedTo?.[id] !== undefined && !seen.has(id)) {
    seen.add(id);
    id = s.swappedTo[id];
  }
  return id;
}

// Prüft, ob KWin den Fenstertausch abgeschlossen hat. Bei Erfolg wird unter Wayland der
// Chrome-Zustand der weggelegten Ablage auf 'minimized' nachgezogen (xdg-shell meldet
// KWin-Minimieren nicht an den Browser). Scheiterte KWin, holt die Erweiterung das Ziel selbst
// nach vorn und schaltet den Fenstertausch für den Rest der Sitzung ab (#306).
async function checkSwapFallback(intoId, entry) {
  const s = await sess();
  if (!s.windowWs[intoId]) return;
  const [w, old] = await Promise.all([
    chrome.windows.get(intoId).catch(() => null),
    chrome.windows.get(entry.fromId).catch(() => null),
  ]);
  if (!w) return;
  if (w.state !== 'minimized' && (!old || !old.focused)) {
    if (old && !s.windowWs[entry.fromId] && old.state !== 'minimized') {
      await chrome.windows.update(entry.fromId, { state: 'minimized' }).catch(() => {});
    }
    return;
  }
  await chrome.windows.update(intoId, { state: entry.state === 'maximized' ? 'maximized' : 'normal', focused: true }).catch(() => {});
  await chrome.windows.update(entry.fromId, { state: 'minimized' }).catch(() => {});
  await setSession({ kwinSwap: false, kwinSwapDisabled: true }).catch(() => {});
}

// Sicherheitsnetz für den Fenstertausch: Hat KWin das Zielfenster nach SWAP_FALLBACK_MS nicht
// eingeblendet (z. B. Skript während der Sitzung entladen), greift checkSwapFallback ein.
function scheduleSwapFallback(intoId, fromId, state) {
  const prev = swapFallbacks.get(intoId);
  if (prev) clearTimeout(prev.timer);
  const entry = { fromId, state, timer: null };
  entry.timer = setTimeout(() => {
    if (swapFallbacks.get(intoId) === entry) swapFallbacks.delete(intoId);
    serial(() => checkSwapFallback(intoId, entry));
  }, SWAP_FALLBACK_MS);
  swapFallbacks.set(intoId, entry);
}

// KWin hat das Zielfenster fokussiert (windows.onFocusChanged): Sicherheitsnetz nicht mehr
// nötig, und Chrome-Zustand der weggelegten Ablage gleich auf 'minimized' nachziehen.
async function onSwapFocused(winId) {
  const entry = swapFallbacks.get(winId);
  if (!entry) return;
  clearTimeout(entry.timer);
  swapFallbacks.delete(winId);
  const s = await sess();
  if (!s.windowWs[entry.fromId]) {
    const old = await chrome.windows.get(entry.fromId).catch(() => null);
    if (old && old.state !== 'minimized') await chrome.windows.update(entry.fromId, { state: 'minimized' }).catch(() => {});
  }
}

// Sucht nur die 2–3 am Wechsel beteiligten Fenster anhand von stashWins statt über windows.getAll.
// Stimmt ein Eintrag nicht (fehlende oder doppelte Ablage, anderes Fenster), fällt der Aufrufer
// auf scan() zurück.
async function findSwitchWindows(windowId, targetWs, cur, s) {
  const { stashWins } = await getStashMeta();
  let tId = null;
  let fId = null;
  for (const [idStr, rec] of Object.entries(stashWins)) {
    const id = Number(idStr);
    if (rec?.ws === targetWs) {
      if (tId !== null) return null;
      tId = id;
    } else if (rec?.ws === cur) {
      if (fId !== null) return null;
      fId = id;
    }
  }
  if (tId === null) return null;
  const ids = [windowId, tId, ...(fId !== null && fId !== windowId && fId !== tId ? [fId] : [])];
  const got = await Promise.all(ids.map((id) => chrome.windows.get(id, { populate: true }).catch(() => null)));
  const [main, tStash, fStash = null] = got;
  // Wie scan() nur normale Fenster: Ein Tastenkürzel kann aus einem Popup-Fenster kommen
  if (!main || main.type !== 'normal' || main.incognito !== INCOGNITO || stashWsOf(main)) return null;
  if (!tStash || tStash.type !== 'normal' || tStash.incognito !== INCOGNITO || stashWsOf(tStash) !== targetWs) return null;
  if (fId !== null && (!fStash || fStash.incognito !== INCOGNITO || stashWsOf(fStash) !== cur)) return null;
  const otherMainShowsTarget = Object.entries(s.windowWs).some(([id, ws]) => Number(id) !== windowId && ws === targetWs);
  return { main, tStash, fStash, otherMainShowsTarget };
}

// Prüft, ob der Wechsel per Fenstertausch (Dreiertausch unter KWin Wayland) laufen darf (#306).
// Unter Wayland meldet xdg-shell ein von KWin minimiertes Fenster nicht als 'minimized' an
// Chrome (weder nach einem Tausch noch nach ensureStash); bei aktiver Ablage-Seite mit Schlüssel
// und laufendem KWin-Skript genügt deshalb !focused.
async function canSwap(main, tStash, fStash, oldTabs, targetTabs, otherMainShowsTarget) {
  if (!(await kwinSwapKept.get())) return null;
  if (!main.focused || (main.state !== 'normal' && main.state !== 'maximized')) return null;
  const hiddenStash = (w) => w && (w.state === 'minimized' || (!w.focused && w.state !== 'fullscreen'));
  if (!hiddenStash(tStash)) return null;
  if (!hiddenStash(fStash) || stashTabsOf(fStash).length) return null;
  if (otherMainShowsTarget || !targetTabs.length || !oldTabs.some((t) => !isBlankNewTab(t))) return null;
  if (oldTabs.length + targetTabs.length < SWAP_MIN_TABS) return null;
  if (await keepShownKept.get()) return null;
  const stTo = tStash.tabs.find(isStashTab);
  const stFrom = fStash.tabs.find(isStashTab);
  if (!stTo?.active || urlOf(stTo).includes(`?${SHOWN}#`) || !stFrom?.active) return null;
  return { stTo, stFrom };
}

// Fragt am Ende eines Wechsels nur die 2–3 beteiligten Fenster samt ihrer Gruppen ab (ohne windows.getAll)
async function querySwitchEnd(mainId, fromStashId, toStashId) {
  const tabsIn = (id) => (id === undefined || id === null ? [] : chrome.tabs.query({ windowId: id }).catch(() => []));
  const groupsIn = (id) => (id === undefined || id === null ? [] : chrome.tabGroups.query({ windowId: id }).catch(() => null));
  const [mainTabs, fromTabs, toTabs, mainGroups, fromGroups] = await Promise.all([
    tabsIn(mainId),
    tabsIn(fromStashId),
    tabsIn(toStashId),
    groupsIn(mainId),
    groupsIn(fromStashId),
  ]);
  const groups = mainGroups && fromGroups ? [...mainGroups, ...fromGroups] : null;
  return { mainTabs, fromTabs, toTabs, mainGroups, groups };
}

// Pfad 1: Wechsel per Dreiertausch (M = aktuelles Hauptfenster, W = Zielablage, E = leere
// Quellablage). Nur die zwei Ablage-Seiten wechseln das Fenster, die Tabs bleiben in M und W;
// das KWin-Skript tauscht W und M atomar ohne Flackern (#306).
async function swapTo(main, tStash, fStash, stTo, stFrom, cur, targetWs, s, oldTabs, targetTabs, shown) {
  const prevFb = swapFallbacks.get(main.id);
  if (prevFb) {
    clearTimeout(prevFb.timer);
    swapFallbacks.delete(main.id);
    if (prevFb.fromId !== tStash.id && prevFb.fromId !== fStash.id && !s.windowWs[prevFb.fromId]) {
      chrome.windows.update(prevFb.fromId, { state: 'minimized' }).catch(() => {});
    }
  }
  const active = main.tabs.find((t) => t.active);
  const fromActive = active && !active.pinned && !isBlankNewTab(active) ? active.id : null;
  if (fromActive !== null) s.lastTab[cur] = fromActive;
  const want = s.lastTab[targetWs];
  let showTab = targetTabs.find((t) => t.id === want);
  if (!showTab) showTab = markedTab(savedOf((await getBackup()).backup[targetWs]), targetTabs) || targetTabs[0];

  // Helium ab 0.22 teilt angeheftete Tabs mit allen Fenstern: W hat sie schon. In Chrome/Chromium
  // gehören sie nur M und gehen vor dem Umschalten mit nach W.
  const mPins = main.tabs.filter((t) => t.pinned);
  const wPinUrls = new Set(tStash.tabs.filter((t) => t.pinned).map(urlOf));
  const movePins = mPins.length && !mPins.every((t) => wPinUrls.has(urlOf(t))) ? mPins : [];
  const blanks = oldTabs.filter(isBlankNewTab);

  const p = {
    windowId: main.id,
    current: changes <= savedChanges,
    from: cur,
    to: targetWs,
    oldTabs: oldTabs.map((t) => t.id),
    swap: {
      into: tStash.id,
      spare: fStash.id,
      stTo: stTo.id,
      stFrom: stFrom.id,
      state: main.state,
      pins: movePins.map((t) => t.id),
      show: showTab.id,
      fromActive,
    },
  };

  let failed = null;
  let done;
  let endState = null;
  let saved = false;
  const startAt = changes;
  try {
    try {
      await moving(async () => {
        try {
          await setPending(p);

          // Reihenfolge p3 vor p4 ist zwingend: E aktiviert stTo, bevor stFrom E verlässt, damit
          // E seine KWin-Markierung nie kurz verliert (sonst bricht KWin wegen 2 Kandidaten ab).
          // Angeheftete Tabs (Chrome) und leere Seiten folgen erst nach shown(), damit das
          // Zielfenster sofort sichtbar wird.
          const ePins = fStash.tabs.filter((t) => t.pinned).length;
          const p1 = chrome.tabs.update(showTab.id, { active: true });
          const p2 = chrome.tabs.move(stTo.id, { windowId: fStash.id, index: ePins });
          const p3 = chrome.tabs.update(stTo.id, { active: true });
          const p4 = chrome.tabs.move(stFrom.id, { windowId: main.id, index: mPins.length });
          const p5 = chrome.tabs.update(stFrom.id, { active: true });
          await Promise.all([p1, p2, p3, p4, p5]);
          await loadIfDiscarded(showTab.id);

          // Ab jetzt ist W das Hauptfenster
          delete s.windowWs[main.id];
          s.windowWs[tStash.id] = targetWs;
          delete s.prevWs[main.id];
          s.prevWs[tStash.id] = cur;
          delete s.swappedTo[tStash.id];
          s.swappedTo[main.id] = tStash.id;
          await setSession({
            windowWs: s.windowWs,
            prevWs: s.prevWs,
            lastTab: s.lastTab,
            swappedTo: s.swappedTo,
            lastMain: tStash.id,
            snapshotDue: true,
          });
          shown();

          if (movePins.length) {
            await chrome.tabs.move(
              movePins.map((t) => t.id),
              { windowId: tStash.id, index: 0 },
            );
            await Promise.all(movePins.map((t) => chrome.tabs.update(t.id, { pinned: true })));
          }
          if (blanks.length) await chrome.tabs.remove(blanks.map((t) => t.id)).catch(() => {});

          const endAt = changes;
          const { mainTabs: wTabs, fromTabs: mTabs, toTabs: eTabs, mainGroups: wGroups, groups } = await querySwitchEnd(
            tStash.id,
            main.id,
            fStash.id,
          );
          if (wTabs.length) remember([{ id: tStash.id, incognito: INCOGNITO, tabs: wTabs }], wGroups);
          const { stashedAt = {} } = await chrome.storage.session.get('stashedAt');
          await chrome.storage.session.set({ stashedAt: { ...stashedAt, [cur]: Date.now() } });
          const { stashWins, backupWindows } = await getStashMeta();
          delete stashWins[tStash.id];
          if (stashWsOf({ tabs: mTabs }) === cur) stashWins[main.id] = { ws: cur, tabs: stashTabsOf({ tabs: mTabs }).map((t) => t.id) };
          if (stashWsOf({ tabs: eTabs }) === targetWs) stashWins[fStash.id] = { ws: targetWs, tabs: stashTabsOf({ tabs: eTabs }).map((t) => t.id) };
          const wins = backupWindows.filter((e) => e.id !== main.id && e.id !== tStash.id);
          if (wTabs.length) wins.push({ id: tStash.id, ws: targetWs, urls: movableTabsOf({ tabs: wTabs }).map(urlOf) });
          await setLocal({ lastWs: targetWs, stashWins, backupWindows: wins });
          noteStashWins(stashWins);
          stopIfClosed(wTabs.length && mTabs.length, tStash.id, main.id);
          await setPending(null);
          done = 'forward';
          endState = { wTabs, mTabs, eTabs, groups, at: endAt };
        } catch (err) {
          console.warn('[workspaces] Fenstertausch unterbrochen, schließe ihn anhand der Fenster ab:', err);
          failed = err;
          try {
            await markSnapshotDue();
            done = await finishSwitch();
            if (done === 'forward') shown();
          } catch (err2) {
            scheduleReconcile();
            throw err2;
          }
        }
      }, true);
    } finally {
      if (done === 'forward') {
        scheduleSwapFallback(tStash.id, main.id, main.state);
        await updateIcons(tStash.id, undefined, endState ? { wsId: targetWs, tabs: endState.wTabs } : null);
      } else {
        await updateIcons(main.id);
      }
    }
    if (done === 'forward' && endState) {
      saved = await scopedSnapshot({
        from: cur,
        to: targetWs,
        oldMainId: main.id,
        mainWin: { id: tStash.id, incognito: INCOGNITO, tabs: endState.wTabs },
        fromStashWin: stashWsOf({ tabs: endState.mTabs }) === cur ? { id: main.id, incognito: INCOGNITO, tabs: endState.mTabs } : null,
        toStashWin: stashWsOf({ tabs: endState.eTabs }) === targetWs ? { id: fStash.id, incognito: INCOGNITO, tabs: endState.eTabs } : null,
        groups: endState.groups,
        startAt,
        at: endState.at,
      });
      setMuteHint({ toMute: stashTabsOf({ tabs: endState.mTabs }), toUnmute: movableTabsOf({ tabs: endState.wTabs }) });
    } else {
      saved = await snapshot();
    }
  } finally {
    movedSaved(saved);
  }
  if (failed && done !== 'forward') throw failed;
}

// shown() meldet, dass der Wechsel zu sehen ist (userActionShown). read: der schon nach
// resumeSwitch() gelesene Laufzeitzustand s (showWs).
async function switchTo(...args) {
  try {
    return await runSwitch(...args);
  } finally {
    await dropBefore();
  }
}

async function runSwitch(windowId, targetWs, shown = () => {}, read = null) {
  if (!read) await resumeSwitch();
  const [cfg, s] = await Promise.all([getConfig(), read?.s ? Promise.resolve(read.s) : sess()]);
  if (!cfg.workspaces.some((w) => w.id === targetWs)) return;
  windowId = resolveWindowId(windowId, s);
  const cur = s.windowWs[windowId] || cfg.lastWs;
  if (cur === targetWs) return;

  let main;
  let tStash;
  let fStash;
  let stashMap = null;
  let mainsList = null;
  let otherMainShowsTarget = false;
  const fast = await findSwitchWindows(windowId, targetWs, cur, s);
  if (fast) {
    ({ main, tStash, fStash, otherMainShowsTarget } = fast);
  } else {
    const found = await scan();
    stashMap = found.stash;
    mainsList = found.mains;
    main = mainsList.find((w) => w.id === windowId);
    tStash = stashMap.get(targetWs);
    fStash = stashMap.get(cur) || null;
    otherMainShowsTarget = mainsList.some((w) => w.id !== windowId && s.windowWs[w.id] === targetWs);
  }
  if (!main || isClosing(windowId)) return;

  const oldTabs = movableTabsOf(main);
  const targetTabs = tStash ? stashTabsOf(tStash) : [];
  before = { win: main, ws: cur, stash: [[cur, fStash], [targetWs, tStash]], groups: chrome.tabGroups.query({}).catch(() => []) };

  // Pfad 1: KWin-Fenstertausch, sobald alle Bedingungen erfüllt sind (#306)
  const swapMarks = await canSwap(main, tStash, fStash, oldTabs, targetTabs, otherMainShowsTarget);
  if (swapMarks) {
    return swapTo(main, tStash, fStash, swapMarks.stTo, swapMarks.stFrom, cur, targetWs, s, oldTabs, targetTabs, shown);
  }

  // Mehrere Fenster dürfen denselben Workspace zeigen (z. B. nach Strg+N).
  // Die Ablage eines Workspace landet immer im Fenster, das zu ihm wechselt.
  const active = main.tabs.find((t) => t.active);
  // lastTab speichert setPending() unten mit dem Vermerk
  if (active && !active.pinned) s.lastTab[cur] = active.id;

  // Pfad 2 (E1 + D): Liegt das Ziel in einer Ablage mit Tabs, zuerst nur den aktiven Tab
  // (bzw. seine Gruppe) holen und anzeigen, dann alte Tabs wegräumen, danach den Rest in
  // Originalreihenfolge nachziehen. So schwillt die Tab-Leiste nie auf 2N an.
  if (tStash && targetTabs.length) {
    const want = s.lastTab[targetWs];
    let showTab = targetTabs.find((t) => t.id === want);
    if (!showTab) showTab = markedTab(savedOf((await getBackup()).backup[targetWs]), targetTabs) || targetTabs[0];
    const sorted = [...targetTabs].sort((a, b) => a.index - b.index);
    const showUnit = typeof showTab.groupId === 'number' && showTab.groupId >= 0 ? sorted.filter((t) => t.groupId === showTab.groupId) : [showTab];
    const firstIdx = showUnit[0].index;
    const lastIdx = showUnit.at(-1).index;
    const beforeTabs = sorted.filter((t) => t.index < firstIdx);
    const afterTabs = sorted.filter((t) => t.index > lastIdx);

    const p = {
      windowId,
      current: changes <= savedChanges,
      from: cur,
      to: targetWs,
      oldTabs: oldTabs.map((t) => t.id),
      beforeIds: beforeTabs.map((t) => t.id),
      show: showTab.id,
    };

    let failed = null;
    let done;
    let endState = null;
    let saved = false;
    const startAt = changes;
    try {
      try {
        await moving(async () => {
          // 1. Nur den sichtbaren Ziel-Tab (oder seine Gruppe) holen und sofort aktivieren.
          // Ist in der Zielablage ein Tab statt der Ablage-Seite aktiv (z. B. über die Tab-Suche),
          // zuerst die Ablage-Seite aktivieren: Sonst aktiviert Chromium beim Herausziehen den
          // Nachbar-Tab und klappt dabei eine eingeklappte Gruppe auf.
          try {
            // Im try: Scheitert nur das Schreiben in storage.local, räumt finishSwitch() den Vermerk
            // in storage.session wieder ab
            await setPending(p, s);
            const stTo = tStash.tabs.find(isStashTab);
            if (stTo && !stTo.active) await chrome.tabs.update(stTo.id, { active: true });
            await moveOrdered(showUnit, windowId);
            await chrome.tabs.update(showTab.id, { active: true });
            await loadIfDiscarded(showTab.id);
          } catch (err) {
            console.warn('[workspaces] Wechsel unterbrochen, schließe ihn anhand der Fenster ab:', err);
            failed = err;
          }

          if (failed) {
            try {
              await markSnapshotDue();
              done = await finishSwitch();
              if (done === 'forward') shown();
            } catch (err) {
              scheduleReconcile();
              throw err;
            }
            return;
          }

          // Ziel ist sichtbar: Zuordnung speichern und Popup sofort schließen
          try {
            s.windowWs[windowId] = targetWs;
            s.prevWs[windowId] = cur;
            await setSession({ windowWs: s.windowWs, prevWs: s.prevWs, snapshotDue: true });
            shown();

            // 2. Alte Tabs zuerst wegräumen (Ansatz D: Tab-Leiste schrumpft vor dem Rest)
            const blanks = oldTabs.filter(isBlankNewTab);
            const oldLeft = oldTabs.filter((t) => !isBlankNewTab(t));
            if (!oldLeft.length && (!p.oldTabs.length || blanks.length) && !fStash) {
              const found = stashMap && mainsList ? { stash: stashMap, mains: mainsList } : await scan();
              stashMap = found.stash;
              mainsList = found.mains;
              if (!stashMap.has(cur) && !mainsList.some((w) => w.id !== windowId && (s.windowWs[w.id] ?? cur) === cur)) {
                await clearBackup(cur, true);
              }
            }
            if (blanks.length) await chrome.tabs.remove(blanks.map((t) => t.id)).catch(() => {});
            let fromStashId = fStash?.id;
            let stCreated = false;
            if (oldLeft.length) {
              let stTabId;
              if (fStash) {
                stTabId = fStash.tabs.find(isStashTab).id;
              } else {
                const st = await ensureStash(cur, false, stashMap);
                fromStashId = st.windowId;
                stTabId = st.tabId;
                stCreated = !!st.created;
              }
              await moveOrdered(oldLeft, fromStashId);
              await chrome.tabs.update(stTabId, { active: true });
            }

            // 3. Restliche Ziel-Tabs in ihrer ursprünglichen Reihenfolge vor/hinter showUnit
            const pinCount = main.tabs.filter((t) => t.pinned).length;
            try {
              if (beforeTabs.length) await moveOrdered(beforeTabs, windowId, pinCount);
              if (afterTabs.length) await moveOrdered(afterTabs, windowId);
            } catch (err) {
              console.warn('[workspaces] Restliche Ziel-Tabs unterbrochen, schließe Wechsel ab:', err);
              done = await finishSwitch();
              return;
            }

            // 4. Endstand nur für die 2–3 beteiligten Fenster sichern (ohne windows.getAll)
            const endAt = changes;
            const { mainTabs, fromTabs, toTabs, mainGroups, groups } = await querySwitchEnd(windowId, fromStashId, tStash.id);
            if (mainTabs.length) remember([{ id: windowId, incognito: INCOGNITO, tabs: mainTabs }], mainGroups);
            if (oldLeft.length) {
              const { stashedAt = {} } = await chrome.storage.session.get('stashedAt');
              await chrome.storage.session.set({ stashedAt: { ...stashedAt, [cur]: Date.now() } });
              if (stCreated) await chrome.windows.update(windowId, { focused: true }).catch(() => {});
            }
            const { stashWins, backupWindows } = await getStashMeta();
            for (const [ws, id, tabs] of [
              [cur, fromStashId, fromTabs],
              [targetWs, tStash.id, toTabs],
            ]) {
              if (id !== undefined && stashWsOf({ tabs }) === ws) stashWins[id] = { ws, tabs: stashTabsOf({ tabs }).map((t) => t.id) };
            }
            const entry = mainTabs.length && { id: windowId, ws: targetWs, urls: movableTabsOf({ tabs: mainTabs }).map(urlOf) };
            const wins = backupWindows.filter((e) => e.id !== windowId);
            if (entry) wins.push(entry);
            await setLocal({ lastWs: targetWs, stashWins, backupWindows: wins });
            noteStashWins(stashWins);
            stopIfClosed(mainTabs.length, windowId);
            await setPending(null);
            done = 'forward';
            endState = { mainTabs, fromTabs, toTabs, fromStashId, groups, at: endAt };
          } catch (err) {
            scheduleReconcile();
            throw err;
          }
        }, true);
      } finally {
        await updateIcons(windowId, undefined, endState ? { wsId: targetWs, tabs: endState.mainTabs } : null);
      }
      if (done === 'forward' && endState) {
        saved = await scopedSnapshot({
          from: cur,
          to: targetWs,
          mainWin: { id: windowId, incognito: INCOGNITO, tabs: endState.mainTabs },
          fromStashWin:
            endState.fromStashId !== undefined && stashWsOf({ tabs: endState.fromTabs }) === cur
              ? { id: endState.fromStashId, incognito: INCOGNITO, tabs: endState.fromTabs }
              : null,
          toStashWin: stashWsOf({ tabs: endState.toTabs }) === targetWs ? { id: tStash.id, incognito: INCOGNITO, tabs: endState.toTabs } : null,
          groups: endState.groups,
          startAt,
          at: endState.at,
        });
        setMuteHint({
          toMute: endState.fromTabs.length ? stashTabsOf({ tabs: endState.fromTabs }) : [],
          toUnmute: movableTabsOf({ tabs: endState.mainTabs }),
        });
      } else {
        saved = await snapshot();
      }
    } finally {
      movedSaved(saved);
    }
    if (failed && done !== 'forward') throw failed;
    return;
  }

  // Fallback-Pfad: Ziel hat noch keine Ablage (Wiederherstellen aus Sicherung) oder ist leer
  const p = { windowId, current: changes <= savedChanges, from: cur, to: targetWs, oldTabs: oldTabs.map((t) => t.id) };
  let failed = null;
  let done;
  let saved = false;
  try {
    try {
      await moving(async () => {
        try {
          // Im try: Scheitert nur das Schreiben in storage.local, räumt finishSwitch() den Vermerk
          // in storage.session wieder ab
          await setPending(p, s);
          let brought = [];
          let marked = null;
          if (!tStash && !otherMainShowsTarget) {
            const { backup } = await getBackup();
            const b = backup[targetWs];
            if (b) {
              await setPending({ ...p, restoring: true });
              const r = await recreate(savedOf(b), windowId, false, false, [], [], noteFailed);
              await stopIfFailed(r, windowId);
              brought = r.ids;
              marked = r.active;
              await keepFailed(targetWs, r.failed);
              await keepLater(targetWs, r.later, 'saved');
              await setPending(p);
            }
          }
          if (!brought.length) {
            const t = await chrome.tabs.create({ windowId, active: true });
            brought = [t.id];
          }
          const want = s.lastTab[targetWs];
          const show = brought.includes(want) ? want : (marked ?? brought[0]);
          await chrome.tabs.update(show, { active: true });
          await loadIfDiscarded(show);
        } catch (err) {
          console.warn('[workspaces] Wechsel unterbrochen, schließe ihn anhand der Fenster ab:', err);
          failed = err;
        }

        try {
          await markSnapshotDue();
          done = await finishSwitch();
          if (!failed || done === 'forward') shown();
        } catch (err) {
          scheduleReconcile();
          throw err;
        }
      }, true);
    } finally {
      await updateIcons(windowId);
    }
    saved = await snapshot();
  } finally {
    movedSaved(saved);
  }
  if (failed && done !== 'forward') throw failed;
}

// Schließt einen unterbrochenen Fenstertausch (pendingSwitch.swap) anhand des tatsächlichen
// Zustands der drei Fenster ab – nach Service-Worker-Ende oder Neuladen der Erweiterung.
async function finishSwap(p) {
  return moving(async () => {
    const sw = p.swap;
    const [s, M, W, E] = await Promise.all([
      sess(),
      chrome.windows.get(p.windowId, { populate: true }).catch(() => null),
      chrome.windows.get(sw.into, { populate: true }).catch(() => null),
      chrome.windows.get(sw.spare, { populate: true }).catch(() => null),
    ]);
    stopIfClosed(!before || (M && W), p.windowId, sw.into);
    if (!W) {
      await keepMissing(p);
      await setPending(null);
      return M ? 'back' : 'gone';
    }
    const stToInW = W.tabs.find((t) => t.id === sw.stTo);
    const stFromInM = M?.tabs.find((t) => t.id === sw.stFrom);
    const pinsMoved = sw.pins?.length > 0 && W.tabs.some((t) => sw.pins.includes(t.id));
    // Noch gar nichts passiert (z. B. Speichern von pendingSwitch gescheitert) → zurückrollen
    if (M && stToInW && stToInW.active && !stFromInM && !pinsMoved && W.state === 'minimized') {
      await setPending(null);
      return 'back';
    }

    // Vorwärts abschließen: idempotent über jeden möglichen Abbruchpunkt (auch nach Reload,
    // wenn Chromium alle stash.html-Tabs geschlossen hat).
    if (sw.fromActive) s.lastTab[p.from] = sw.fromActive;
    if (M && sw.pins?.length) {
      const mPinStill = sw.pins.filter((id) => M.tabs.some((t) => t.id === id));
      if (mPinStill.length) await chrome.tabs.move(mPinStill, { windowId: W.id, index: 0 });
      const wNow = await chrome.tabs.query({ windowId: W.id });
      await Promise.all(
        sw.pins
          .filter((id) => wNow.some((t) => t.id === id && !t.pinned))
          .map((id) => chrome.tabs.update(id, { pinned: true }).catch(() => {})),
      );
    }

    const wTabsNow = await chrome.tabs.query({ windowId: W.id });
    const show = wTabsNow.find((t) => t.id === sw.show) || movableTabsOf({ tabs: wTabsNow })[0];
    if (show && !show.active) await chrome.tabs.update(show.id, { active: true }).catch(() => {});
    if (show) await loadIfDiscarded(show.id);

    // Ablage-Seite des Ziels (stTo) in die leere Ablage E bringen bzw. nach Reload neu anlegen
    const wStTo = wTabsNow.find((t) => t.id === sw.stTo || (isStashTab(t) && stashWsOf({ tabs: [t] }) === p.to));
    if (E) {
      const eTabsNow = await chrome.tabs.query({ windowId: E.id });
      const ePins = eTabsNow.filter((t) => t.pinned).length;
      const eStTo = eTabsNow.find((t) => t.id === sw.stTo || (isStashTab(t) && stashWsOf({ tabs: [t] }) === p.to));
      if (wStTo) {
        await chrome.tabs.move(wStTo.id, { windowId: E.id, index: ePins });
        await chrome.tabs.update(wStTo.id, { active: true });
      } else if (eStTo) {
        if (!eStTo.active) await chrome.tabs.update(eStTo.id, { active: true });
      } else {
        await chrome.tabs.create({ windowId: E.id, url: `${STASH_PAGE}#${p.to}`, index: ePins, active: true });
      }
      // Nach einem Reload legte Chromium womöglich eine neue Tab-Seite in das leere E
      const eAfter = await chrome.tabs.query({ windowId: E.id });
      const eBlanks = movableTabsOf({ tabs: eAfter }).filter(isBlankNewTab);
      if (eBlanks.length) await chrome.tabs.remove(eBlanks.map((t) => t.id)).catch(() => {});
      if (E.state !== 'minimized') await chrome.windows.update(E.id, { state: 'minimized' }).catch(() => {});
    } else if (wStTo) {
      await chrome.tabs.remove(wStTo.id).catch(() => {});
    }

    // Ablage-Seite der Quelle (stFrom) nach M bringen bzw. nach Reload neu anlegen
    if (M) {
      const mTabsNow = await chrome.tabs.query({ windowId: M.id });
      const mPinsCount = mTabsNow.filter((t) => t.pinned).length;
      const mStFrom = mTabsNow.find((t) => t.id === sw.stFrom || (isStashTab(t) && stashWsOf({ tabs: [t] }) === p.from));
      const eTabsForFrom = E ? await chrome.tabs.query({ windowId: E.id }).catch(() => []) : [];
      const eStFrom = eTabsForFrom.find((t) => t.id === sw.stFrom || (isStashTab(t) && stashWsOf({ tabs: [t] }) === p.from));
      if (eStFrom) {
        await chrome.tabs.move(eStFrom.id, { windowId: M.id, index: mPinsCount });
        await chrome.tabs.update(eStFrom.id, { active: true });
      } else if (mStFrom) {
        if (!mStFrom.active) await chrome.tabs.update(mStFrom.id, { active: true });
      } else {
        await chrome.tabs.create({ windowId: M.id, url: `${STASH_PAGE}#${p.from}`, index: mPinsCount, active: true });
      }
      const oldSet = new Set(p.oldTabs);
      const mBlanks = (await chrome.tabs.query({ windowId: M.id })).filter((t) => oldSet.has(t.id) && isBlankNewTab(t));
      if (mBlanks.length) await chrome.tabs.remove(mBlanks.map((t) => t.id)).catch(() => {});
    }

    // Sichtbarkeit absichern (nach Absturz/Reload hat KWin seinen Kandidaten womöglich verworfen)
    const wInfo = await chrome.windows.get(W.id).catch(() => null);
    if (wInfo && (wInfo.state === 'minimized' || !wInfo.focused)) {
      await chrome.windows.update(W.id, { state: sw.state === 'maximized' ? 'maximized' : 'normal', focused: true }).catch(() => {});
    }
    if (M) {
      const mInfo = await chrome.windows.get(M.id).catch(() => null);
      if (mInfo && mInfo.state !== 'minimized') await chrome.windows.update(M.id, { state: 'minimized' }).catch(() => {});
    }

    delete s.windowWs[p.windowId];
    s.windowWs[W.id] = p.to;
    delete s.prevWs[p.windowId];
    s.prevWs[W.id] = p.from;
    delete s.swappedTo[W.id];
    s.swappedTo[p.windowId] = W.id;
    const { stashedAt = {} } = await chrome.storage.session.get('stashedAt');
    await setSession({
      windowWs: s.windowWs,
      prevWs: s.prevWs,
      lastTab: s.lastTab,
      swappedTo: s.swappedTo,
      lastMain: W.id,
      stashedAt: { ...stashedAt, [p.from]: Date.now() },
    });

    const { mainTabs: wTabs, fromTabs: mTabs, toTabs: eTabs, mainGroups: wGroups } = await querySwitchEnd(
      W.id,
      M?.id,
      E?.id,
    );
    if (wTabs.length) {
      image.delete(p.windowId);
      remember([{ id: W.id, incognito: INCOGNITO, tabs: wTabs }], wGroups);
    }
    const { stashWins, backupWindows } = await getStashMeta();
    delete stashWins[W.id];
    if (M && stashWsOf({ tabs: mTabs }) === p.from) stashWins[M.id] = { ws: p.from, tabs: stashTabsOf({ tabs: mTabs }).map((t) => t.id) };
    if (E && stashWsOf({ tabs: eTabs }) === p.to) stashWins[E.id] = { ws: p.to, tabs: stashTabsOf({ tabs: eTabs }).map((t) => t.id) };
    const wins = backupWindows.filter((e) => e.id !== p.windowId && e.id !== W.id);
    if (wTabs.length) wins.push({ id: W.id, ws: p.to, urls: movableTabsOf({ tabs: wTabs }).map(urlOf) });
    await setLocal({ lastWs: p.to, stashWins, backupWindows: wins });
    noteStashWins(stashWins);
    stopIfClosed(wTabs.length && (!M || mTabs.length), W.id, p.windowId);
    if (!M) await keepMissing(p);
    await setPending(null);
    return 'forward';
  });
}

// Zu einem Wechsel, dessen Fenster mittendrin zuging, während der Browser weiterläuft: Tabs, die
// laut Sicherung zu einem der beiden Workspaces gehören und in keinem seiner Fenster mehr
// liegen, kommen nach later, und feedLater() legt sie neu an. Hat ein Workspace kein Fenster
// mehr, kommt er beim nächsten Wechsel ohnehin ganz aus der Sicherung.
async function keepMissing(p) {
  const [s, { stash, mains }, { backup }] = await Promise.all([sess(), scan(), getBackup()]);
  for (const ws of [p.from, p.to]) {
    const { sw, showing } = windowsOf(ws, s, stash, mains);
    const wins = sw ? [sw, ...showing] : showing;
    if (!wins.length) continue;
    const list = savedOf(backup[ws]);
    const missing = missingIn(list, wins.flatMap(movableTabsOf).map((t) => ({ url: urlOf(t) })));
    addLater(backup, ws, missing.filter((e) => e.url && !isNewTab(e)).map((e) => failedEntry(e, list)), 'saved');
  }
  await setLocal({ backup });
}

// Schließt einen begonnenen Wechsel anhand der tatsächlich vorhandenen Tabs ab. Sind schon
// Tabs des Ziels im Fenster, wird er zu Ende geführt: alte Tabs wegräumen, restliche Ziel-Tabs
// in Originalreihenfolge holen. Sonst gilt er als nicht begonnen. Wirft bei einem Fehler; der
// Wechsel bleibt dann vermerkt und wird beim nächsten Versuch fortgesetzt.
async function finishSwitch() {
  const p = await getPending();
  if (!p) return null;
  if (p.swap) return finishSwap(p);
  return moving(async () => {
    const [s, { stash, mains }] = await Promise.all([sess(), scan()]);
    const main = mains.find((w) => w.id === p.windowId);
    const old = new Set(p.oldTabs);
    const tabs = main ? movableTabsOf(main) : [];
    const arrived = tabs.filter((t) => !old.has(t.id));
    stopIfClosed(main || !before, p.windowId);
    if (!main || !arrived.length) {
      if (!main) await keepMissing(p);
      await setPending(null);
      return main ? 'back' : 'gone';
    }

    const blanks = tabs.filter((t) => old.has(t.id) && isBlankNewTab(t));
    const oldLeft = tabs.filter((t) => old.has(t.id) && !isBlankNewTab(t));
    if (
      !oldLeft.length &&
      (!p.oldTabs.length || blanks.length) &&
      !stash.has(p.from) &&
      // Ein noch nicht zugeordnetes Fenster (nach dem Neuladen der Erweiterung) kann ihn zeigen
      !mains.some((w) => w.id !== p.windowId && (s.windowWs[w.id] ?? p.from) === p.from)
    ) {
      // Nichts bleibt, und nichts sonst hält den Workspace: snapshot() ließe sonst den alten
      // Stand samt der leeren Seite stehen (#288). Vor dem Schließen, damit ein erneuter Lauf
      // sie noch findet. Noch nicht angelegte Einträge bleiben.
      await clearBackup(p.from, true);
    }
    // Vor dem Verschieben: Eine leere Seite in einer Gruppe ginge sonst mit in die Ablage
    if (blanks.length) await chrome.tabs.remove(blanks.map((t) => t.id)).catch(() => {}); // schon geschlossen
    // Ablage des alten Workspace: Fenster-ID für den Eintrag in stashWins unten
    let fromStash = stash.get(p.from)?.id;
    // Seit wann die Ablage ruht (unload.js), gespeichert mit windowWs und prevWs unten (#390)
    let stashedAt;
    let stCreated = false;
    if (oldLeft.length) {
      const st = await ensureStash(p.from, false, stash);
      fromStash = st.windowId;
      stCreated = !!st.created;
      await moveOrdered(oldLeft, st.windowId);
      await chrome.tabs.update(st.tabId, { active: true });
    }

    const tStash = stash.get(p.to);
    if (tStash) {
      const rest = stashTabsOf(tStash);
      if (p.beforeIds?.length) {
        const beforeSet = new Set(p.beforeIds);
        const before = rest.filter((t) => beforeSet.has(t.id));
        const after = rest.filter((t) => !beforeSet.has(t.id));
        const pinCount = main.tabs.filter((t) => t.pinned).length;
        const alreadyBefore = main.tabs.filter((t) => beforeSet.has(t.id)).length;
        if (before.length) await moveOrdered(before, p.windowId, pinCount + alreadyBefore);
        if (after.length) await moveOrdered(after, p.windowId);
      } else if (rest.length) {
        await moveOrdered(rest, p.windowId);
      }
    } else if (p.restoring) {
      // Service Worker endete beim Neuanlegen aus der Sicherung: den Rest ergänzen und
      // die Gruppen anlegen, auch für die schon angekommenen Tabs
      const list = savedOf((await getBackup()).backup[p.to]);
      // Hat keepFailed() die gescheiterten Einträge schon aus der Liste genommen (ein
      // späterer Schritt scheiterte), passen ihre Indizes nicht mehr und zählen nicht
      const gone = (p.failed || []).filter((f) => list[f.i]?.url === f.url).map((f) => f.i);
      const r = await recreate(list, p.windowId, false, false, arrived, gone, noteFailed);
      await stopIfFailed(r, p.windowId);
      await keepFailed(p.to, r.failed);
      await keepLater(p.to, r.later, 'saved');
    }
    if (p.show && !main.tabs.some((t) => t.id === p.show && t.active)) {
      await chrome.tabs.update(p.show, { active: true }).catch(() => {});
      await loadIfDiscarded(p.show);
    }

    // Nur die drei beteiligten Fenster abfragen, nicht alle samt Tabs (#345). Ein Fenster ohne
    // Tabs gibt es nicht mehr.
    const { mainTabs, fromTabs, toTabs, mainGroups: endGroups } = await querySwitchEnd(p.windowId, fromStash, stash.get(p.to)?.id);
    // Endstand fürs Abbild, bis snapshot() danach alle Fenster liest
    if (mainTabs.length) remember([{ id: p.windowId, incognito: INCOGNITO, tabs: mainTabs }], endGroups);
    if (oldLeft.length) {
      ({ stashedAt = {} } = await chrome.storage.session.get('stashedAt'));
      stashedAt = { ...stashedAt, [p.from]: Date.now() };
      if (stCreated) await chrome.windows.update(p.windowId, { focused: true }).catch(() => {});
    }

    s.windowWs[p.windowId] = p.to;
    s.prevWs[p.windowId] = p.from;
    // Die neue Zuordnung steht sonst nur in storage.session, bis der nächste Snapshot läuft.
    // Lädt die Erweiterung vorher neu, ordnete der Abgleich das Fenster nach backupWindows
    // dem alten Workspace zu und erkennte die Ablagen an stashWins nicht wieder (#270).
    await saveSess(stashedAt ? { ...s, stashedAt } : s);
    const { stashWins, backupWindows } = await getStashMeta();
    for (const [ws, id, tList] of [
      [p.from, fromStash, fromTabs],
      [p.to, stash.get(p.to)?.id, toTabs],
    ]) {
      if (id !== undefined && stashWsOf({ tabs: tList }) === ws) stashWins[id] = { ws, tabs: stashTabsOf({ tabs: tList }).map((t) => t.id) };
    }
    const entry = mainTabs.length && { id: p.windowId, ws: p.to, urls: movableTabsOf({ tabs: mainTabs }).map(urlOf) };
    const wins = backupWindows.filter((e) => e.id !== p.windowId);
    if (entry) wins.push(entry);
    await setLocal({ lastWs: p.to, stashWins, backupWindows: wins });
    noteStashWins(stashWins);
    stopIfClosed(mainTabs.length, p.windowId);
    await setPending(null);
    return 'forward';
  });
}

// Klick im Popup (oder 1–9 dort): Zeigt ein anderes Fenster den Workspace, kommt dieses
// Fenster nach vorn, statt dass das aktuelle Fenster wechselt und nur eine leere Seite
// zeigt, weil die Tabs drüben bleiben (#190). Denselben Workspace in zwei Fenstern gibt es
// weiter über Strg+N und die Tastenkürzel.
// Zeigt schon ein Fenster den Workspace, kann seine Ablage trotzdem Tabs haben: Zeigten zwei
// Fenster ihn und eines wechselte weg, liegen dessen Tabs dort. Sie kommen in das Fenster, das
// ihn zeigt, wie in showStashTab() (#382).
async function showWs(windowId, wsId, shown) {
  await resumeSwitch();
  const s = await sess();
  windowId = resolveWindowId(windowId, s);
  const here = s.windowWs[windowId] === wsId;
  // Zeigt laut windowWs kein Fenster den Workspace, wechselt dieses ohne Abfrage aller Fenster
  if (!here && !Object.entries(s.windowWs).some(([id, ws]) => Number(id) !== windowId && ws === wsId)) {
    return switchTo(windowId, wsId, shown, { s });
  }
  const found = await scan();
  const other = !here && found.mains.find((w) => w.id !== windowId && s.windowWs[w.id] === wsId);
  if (!here && !other) return switchTo(windowId, wsId, shown, { s });
  const target = here ? windowId : other.id;
  const sw = found.stash.get(wsId);
  if (sw && stashTabsOf(sw).length) {
    await moving(() => moveOrdered(stashTabsOf(sw), target));
    // Erst sichern: Bis dahin kennen das Abbild und stashWins die geholten Tabs noch nicht (#345)
    try {
      await snapshot();
    } finally {
      await updateIcons(target);
    }
  }
  if (other) await chrome.windows.update(other.id, { focused: true });
}

async function switchRelative(windowId, step) {
  const [cfg, s] = await Promise.all([getConfig(), sess()]);
  windowId = resolveWindowId(windowId, s);
  const cur = s.windowWs[windowId] || cfg.lastWs;
  const i = cfg.workspaces.findIndex((w) => w.id === cur);
  const n = cfg.workspaces.length;
  if (n < 2) return;
  // Zusammengefasste Tastendrücke (#300) können mehr als eine Runde ergeben
  await switchTo(windowId, cfg.workspaces[(((i + step) % n) + n) % n].id);
}

// Workspace an Stelle i der Liste (Tastenkürzel 1–9)
async function switchToIndex(windowId, i) {
  const [cfg, s] = await Promise.all([getConfig(), sess()]);
  const ws = cfg.workspaces[i];
  if (ws) await switchTo(resolveWindowId(windowId, s), ws.id);
}

// Zurück zum Workspace, den das Fenster vor dem jetzigen zeigte (wie Alt+Tab)
async function switchToLast(windowId) {
  const s = await sess();
  const id = resolveWindowId(windowId, s);
  const prev = s.prevWs[id];
  if (prev) await switchTo(id, prev);
}

// ---------------------------------------------------------------- Tab verschieben

// Tastenkürzel (#352): den Tab in den Workspace step Plätze weiter in der Liste verschieben,
// gezählt vom Workspace, den sein Fenster zeigt. Zusammengefasste Drücke können mehr als eine
// Runde ergeben; landet das Ziel wieder beim eigenen Workspace, bleibt der Tab, wo er ist.
async function moveTabRelative(tabId, step) {
  await resumeSwitch();
  const tab = await chrome.tabs.get(tabId);
  const cfg = await getConfig();
  const cur = (await sess()).windowWs[tab.windowId] || cfg.lastWs;
  const i = cfg.workspaces.findIndex((w) => w.id === cur);
  const n = cfg.workspaces.length;
  if (n < 2 || i < 0) return;
  await moveTabToWs(tabId, cfg.workspaces[(((i + step) % n) + n) % n].id);
}

// Tab in den Workspace an Stelle i der Liste verschieben (Tastenkürzel 1–9)
async function moveTabToIndex(tabId, i) {
  const ws = (await getConfig()).workspaces[i];
  if (ws) await moveTabToWs(tabId, ws.id);
}

// Verschiebt den Tab und alle mit ihm markierten Tabs (Strg/Shift), mit group seine
// ganze Tab-Gruppe. Gruppen, die vollständig mitgehen, bleiben samt Titel und Farbe
// erhalten; einzelne mitgenommene Tabs einer Gruppe verlassen sie.
async function moveTabToWs(tabId, wsId, group = false) {
  await resumeSwitch();
  // Das Ziel kann inzwischen gelöscht sein (Löschen oder Import lief noch); ohne diese
  // Prüfung entstünde eine Ablage, die der Abgleich als „Wiederhergestellt“ zurückholt
  const cfg = await getConfig();
  if (!cfg.workspaces.some((w) => w.id === wsId)) return;
  const tab = await chrome.tabs.get(tabId);
  const s = await sess();
  if (s.windowWs[tab.windowId] === wsId) return;
  const { stash, mains } = await scan();
  const main = mains.find((w) => w.id === tab.windowId);
  // Seit tabs.get() geschlossen oder woandershin gezogen: Der jetzt aktive Nachbar ist nicht gemeint
  if (!main?.tabs.some((t) => t.id === tabId)) return;
  const picked = (t) =>
    t.id === tabId || (group && tab.groupId >= 0 ? t.groupId === tab.groupId : tab.highlighted && t.highlighted);
  const ids = new Set(main.tabs.filter(picked).map((t) => t.id));

  await markSnapshotDue();
  let failed = null;
  let done;
  let saved = false;
  try {
    // Verschieben und Abschluss in einem moving(), wie in switchTo() (#345)
    await moving(async () => {
      try {
        // Fenster darf nicht leer werden
        const left = main.tabs.filter((t) => !ids.has(t.id));
        const movesUnpinned = main.tabs.some((t) => ids.has(t.id) && !t.pinned);
        if (!left.length || (movesUnpinned && !left.some((t) => !t.pinned))) {
          await chrome.tabs.create({ windowId: tab.windowId, active: true });
        }
        // Von rechts nach links lösen: Ein gelöster Tab rückt hinter die angehefteten, so
        // behalten mehrere ihre Reihenfolge
        for (const t of [...main.tabs].reverse()) if (ids.has(t.id) && t.pinned) await chrome.tabs.update(t.id, { pinned: false });

        // Nach dem Lösen haben sich die Positionen verschoben, deshalb frisch lesen
        const all = await chrome.tabs.query({ windowId: tab.windowId });
        // Ein einzeln verschobener Tab verlässt seine Gruppe, auch wenn er ihr letzter ist
        const whole = (gid) => gid >= 0 && (group || ids.size > 1) && all.every((t) => t.groupId !== gid || ids.has(t.id));
        const list = all.filter((t) => ids.has(t.id)).map((t) => ({ ...t, groupId: whole(t.groupId) ? t.groupId : -1 }));

        const shownIn = mains.find((w) => s.windowWs[w.id] === wsId);
        if (shownIn) {
          await setPendingMove({ fromWindowId: main.id, to: wsId, targetWindowId: shownIn.id, isStash: false, tabs: list.map((t) => t.id), group: !!group });
          await moveOrdered(list, shownIn.id);
        } else {
          // Bisher geändert hat sich nur das Quellfenster
          const st = await ensureStash(wsId, true, stash);
          await setPendingMove({ fromWindowId: main.id, to: wsId, targetWindowId: st.windowId, isStash: true, tabs: list.map((t) => t.id), group: !!group });
          await moveOrdered(list, st.windowId);
        }
      } catch (err) {
        console.warn('[workspaces] Verschieben unterbrochen, schließe es anhand der Fenster ab:', err);
        failed = err;
      }

      try {
        done = await finishMove(true);
      } catch (err) {
        scheduleReconcile();
        throw err;
      }
    }, true);
    saved = await snapshot();
  } finally {
    movedSaved(saved);
  }
  if (failed && done !== 'forward') throw failed;
}

// Schließt einen begonnenen Tab-Transfer (pendingMove in storage.local) anhand der tatsächlich
// vorhandenen Tabs ab – nach einem Fehler, einem Neustart des Service Workers oder dem Neuladen
// der Erweiterung. Sind schon Tabs im Ziel angekommen, wird der Rest nachgeholt; sonst gilt der
// Transfer als nicht begonnen. focus: das Quellfenster wieder nach vorn holen (nur beim
// Verschieben selbst, nicht beim Fortsetzen ohne Zutun).
async function finishMove(focus = false) {
  const p = await getPendingMove();
  if (!p) return null;
  const cfg = await getConfig();
  if (!cfg.workspaces.some((w) => w.id === p.to)) {
    await setPendingMove(null);
    return 'gone';
  }
  return moving(async () => {
    const s = await sess();
    const { stash, mains } = await scan();
    const target = p.isStash
      ? stash.get(p.to)
      : mains.find((w) => w.id === p.targetWindowId && (!s.windowWs[w.id] || s.windowWs[w.id] === p.to));
    const ids = new Set(p.tabs);
    const arrived = target ? target.tabs.filter((t) => ids.has(t.id)) : [];
    if (!target || !arrived.length) {
      await setPendingMove(null);
      return target ? 'back' : 'gone';
    }

    const from = mains.find((w) => w.id === p.fromWindowId);
    if (from) {
      const restIds = new Set(from.tabs.filter((t) => ids.has(t.id)).map((t) => t.id));
      if (restIds.size) {
        const left = from.tabs.filter((t) => !restIds.has(t.id));
        const movesUnpinned = from.tabs.some((t) => restIds.has(t.id) && !t.pinned);
        if (!left.length || (movesUnpinned && !left.some((t) => !t.pinned))) {
          await chrome.tabs.create({ windowId: from.id, active: true });
        }
        for (const t of [...from.tabs].reverse()) if (restIds.has(t.id) && t.pinned) await chrome.tabs.update(t.id, { pinned: false });
        const all = await chrome.tabs.query({ windowId: from.id });
        const whole = (gid) => gid >= 0 && (p.group || ids.size > 1) && all.every((t) => t.groupId !== gid || restIds.has(t.id));
        const list = all.filter((t) => restIds.has(t.id)).map((t) => ({ ...t, groupId: whole(t.groupId) ? t.groupId : -1 }));
        await moveOrdered(list, target.id);
      }
    }

    if (p.isStash) {
      const marker = target.tabs.find(isStashTab);
      if (marker) await chrome.tabs.update(marker.id, { active: true });
      if (focus) await chrome.windows.update(p.fromWindowId, { focused: true }).catch(() => {});
      const tabs = await chrome.tabs.query({ windowId: target.id });
      await rememberStashWin(target.id, p.to, stashTabsOf({ tabs }).map((t) => t.id));
      await noteArrived(p.tabs, p.to);
    }

    const s2 = await sess();
    for (const id of ids) delete s2.tabOrigin[id];
    await saveSess(s2);
    // In einer Ablage trägt der Tab kein sichtbares Symbol; setzt ihn der nächste Wechsel dorthin
    if (!p.isStash) {
      const src = await iconSource();
      await Promise.all([...ids].map((id) => setTabIcon(id, p.to, src)));
    }
    await setPendingMove(null);
    return 'forward';
  });
}

// Öffnet einen Link (Kontextmenü) als neuen Tab im Hintergrund des Workspace: in einem
// Fenster, das ihn zeigt, bevorzugt in dem, in dem geklickt wurde, sonst in seiner Ablage
async function openLinkInWs(url, wsId, fromWindowId) {
  await resumeSwitch();
  const cfg = await getConfig();
  if (!cfg.workspaces.some((w) => w.id === wsId)) return; // siehe moveTabToWs
  const s = await sess();
  const { stash, mains } = await scan();
  const shows = mains.filter((w) => s.windowWs[w.id] === wsId);
  const shownIn = shows.find((w) => w.id === fromWindowId) || shows[0];
  // Schließt das Fenster vor der Sicherung unten, kennt das Abbild den Link schon
  const link = { url, groupId: -1 };
  if (shownIn) remember([{ ...shownIn, tabs: [...shownIn.tabs, link] }]);
  await markSnapshotDue();
  let saved = false;
  try {
    // Wie in moveTabToWs() frischt erst snapshot() das Abbild auf, nicht schon moving() (#345)
    const tab = await moving(async () => {
      if (shownIn) {
        return await chrome.tabs.create({ windowId: shownIn.id, url, active: false }).catch((e) => {
          const img = !isClosing(shownIn.id) && image.get(shownIn.id);
          if (img) img.win = { ...img.win, tabs: img.win.tabs.filter((t) => t !== link) };
          throw e;
        });
      }
      const st = await ensureStash(wsId, true, stash);
      // Lädt die Erweiterung neu, bevor snapshot() den Tab in stashWins einträgt, hätte eine
      // leere Ablage keinen bekannten Tab und würde zum Hauptfenster. Der Vermerk lässt
      // repairStashes sie trotzdem reparieren (#289).
      const { stashWins } = await getStashMeta();
      stashWins[st.windowId] = { ...stashWins[st.windowId], link: true };
      await setLocal({ stashWins });
      noteStashWins(stashWins);
      const t = await chrome.tabs.create({ windowId: st.windowId, url, active: false });
      await noteArrived([t.id], wsId);
      if (fromWindowId !== undefined) await chrome.windows.update(fromWindowId, { focused: true }).catch(() => {});
      return t;
    }, true);
    // In einer Ablage trägt der Tab kein sichtbares Symbol; setzt ihn der nächste Wechsel dorthin
    if (shownIn) await setTabIcon(tab.id, wsId);
    saved = await snapshot();
  } finally {
    movedSaved(saved);
  }
}

// Ein Tab in einer Ablage wurde aktiv, ohne dass die Erweiterung es war (z. B. über die
// Tab-Suche des Browsers). Die Ablage verliert dadurch ihren Titel und wird sichtbar.
// Deshalb zeigt das zuletzt benutzte Hauptfenster diesen Workspace mit dem gewählten Tab.
async function showStashTab(tabId) {
  // Vor dem ersten Abgleich nach dem Neuladen der Erweiterung fehlen die Ablage-Seiten noch:
  // resumeSwitch würde einen unterbrochenen Transfer oder Aufbau einer Ablage verwerfen.
  // Ohne zugeordnetes Hauptfenster gäbe es hier ohnehin nichts zu tun.
  if ((await chrome.storage.session.get('entriesUntil')).entriesUntil === undefined) return;
  await resumeSwitch();
  const s = await sess();
  const { stash, mains } = await scan();
  const sw = [...stash.values()].find((w) => w.tabs.some((t) => t.id === tabId && t.active && !isStashTab(t)));
  if (!sw) return;
  const { lastMain } = await chrome.storage.session.get('lastMain');
  const main = mains.find((w) => w.id === lastMain && s.windowWs[w.id]) || mains.find((w) => s.windowWs[w.id]);
  if (!main) return; // noch kein Hauptfenster zugeordnet: der Abgleich räumt auf
  const tab = sw.tabs.find((t) => t.id === tabId);
  if (tab.pinned) {
    // Eine Kopie eines angehefteten Tabs, die Helium ab 0.22 in jede Ablage legt (#265). Der
    // Tab gehört allen Workspaces: die Ablage-Seite wieder aktivieren, im Hauptfenster seinen
    // angehefteten Tab
    await moving(async () => {
      await chrome.tabs.update(sw.tabs.find(isStashTab).id, { active: true });
      const twin = main.tabs.find((t) => t.pinned && urlOf(t) === urlOf(tab));
      if (twin) await chrome.tabs.update(twin.id, { active: true });
    });
    await chrome.windows.update(sw.id, { state: 'minimized' }).catch(() => {});
    await chrome.windows.update(main.id, { focused: true }).catch(() => {});
    return;
  }
  const ws = stashWsOf(sw);
  s.lastTab[ws] = tabId;
  await saveSess(s);
  if (s.windowWs[main.id] !== ws) {
    await switchTo(main.id, ws);
  } else {
    // Das Fenster zeigt den Workspace schon, die Ablage stammt von einem zweiten Fenster
    await moving(async () => {
      await moveOrdered(stashTabsOf(sw), main.id);
      await chrome.tabs.update(tabId, { active: true });
    });
    await updateIcons(main.id);
    await snapshot();
  }
  await chrome.windows.update(sw.id, { state: 'minimized' }).catch(() => {});
  await chrome.windows.update(main.id, { focused: true }).catch(() => {});
  await syncMute();
}
