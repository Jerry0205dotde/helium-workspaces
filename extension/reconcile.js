// Hintergrundlogik: Abgleich von Fenstern und Workspaces, etwa nach einem Neustart

// Ordnet neue Hauptfenster einem Workspace zu. entries: die zuletzt gesicherten Fenster (ID,
// Workspace, URLs) und in dieser Sitzung geschlossene (closed: true), jeder höchstens einmal
// vergeben. Nur geraten zugeordnete Fenster (Schritt 4) landen in guessed.
function assignWindows(wins, s, cfg, entries, guessed = new Set()) {
  const ids = cfg.workspaces.map((w) => w.id);
  const result = new Map();
  const rest = [];
  // 1. Tab wurde aus einem anderen Fenster herausgezogen
  for (const win of wins) {
    const o = win.tabs.map((t) => s.tabOrigin[t.id]).find((x) => x && ids.includes(x));
    if (o) result.set(win.id, o);
    else rest.push(win);
  }
  // 2. Nach Neuladen der Erweiterung: über die gesicherte Fenster-ID (gilt nur in einer Sitzung)
  const used = new Set();
  for (const win of rest) {
    const i = entries.findIndex((e, j) => e.id === win.id && !used.has(j) && ids.includes(e.ws));
    if (i < 0) continue;
    result.set(win.id, entries[i].ws);
    used.add(i);
  }
  // 3. Beim Browserstart oder mit Strg+Shift+T wiederhergestellt: über die URLs. Seiten in
  //    mehreren Einträgen zählen weniger. Vergeben wird nach dem besten Paar über alle Fenster.
  const valid = entries.map((e, i) => ({ ...e, i })).filter((e) => ids.includes(e.ws) && !used.has(e.i));
  const df = tally(valid.flatMap((e) => [...new Set(e.urls)]));
  const urlsOf = (win) =>
    movableTabsOf(win)
      .filter((t) => !isNewTab(t))
      .map(urlOf)
      .filter(Boolean);
  const pairs = [];
  for (const win of rest) {
    if (result.has(win.id)) continue;
    const urls = urlsOf(win);
    for (const e of valid) {
      const left = tally(e.urls);
      let score = 0;
      let hits = 0;
      for (const u of urls) {
        if (left.get(u) > 0) {
          left.set(u, left.get(u) - 1);
          score += 1 / df.get(u);
          hits++;
        }
      }
      // Ein geschlossenes Fenster erst, wenn die meisten Tabs beider Seiten passen
      if (e.closed && hits * 2 <= Math.max(urls.length, e.urls.length)) continue;
      if (score > 0) pairs.push({ win: win.id, e, score, diff: Math.abs(e.urls.length - urls.length) });
    }
  }
  pairs.sort((a, b) => b.score - a.score || a.diff - b.diff);
  for (const p of pairs) {
    if (result.has(p.win) || used.has(p.e.i)) continue;
    result.set(p.win, p.e.ws);
    used.add(p.e.i);
  }
  for (const i of [...used].sort((a, b) => b - a)) entries.splice(i, 1);
  // 4. Neues Fenster (Strg+N): Workspace des zuletzt benutzten Fensters
  for (const win of rest) {
    if (result.has(win.id)) continue;
    result.set(win.id, cfg.lastWs);
    guessed.add(win.id);
  }
  return result;
}

// Ablage-Fenster, deren Ablage-Seite fehlt (nach Neuladen der Erweiterung schließt Chromium
// sie), wieder zu Ablagen machen
async function repairStashes() {
  const keys = ['stashWins', 'pendingStash', 'pendingMove', 'pendingFeed', 'discarding', 'pendingSwitch', 'pendingStart'];
  const { stashWins, pendingStash, pendingMove, pendingFeed: feeding, discarding, pendingSwitch, pendingStart } = await chrome.storage.local.get(keys);
  // Nur nach einem Neuladen, bevor entriesUntil steht, auch an ihren Tabs (#372)
  const reloadedNow = async () => {
    const { entriesUntil, browserStart } = await chrome.storage.session.get(['entriesUntil', 'browserStart']);
    return entriesUntil === undefined && !browserStart;
  };
  let reloaded = null;
  if (!stashWins && !pendingStash?.windowId && !pendingMove?.isStash && !(reloaded = await reloadedNow())) return false;
  const cfg = await getConfig();
  const s = await sess();
  const { stash, mains } = await scan();
  // Fenster begonnener Aktionen (samt Ziel- und Ersatzfenster eines Tauschs) bleiben unberührt
  const busy = [
    pendingStart?.windowId,
    pendingSwitch?.windowId,
    pendingSwitch?.swap?.into,
    pendingSwitch?.swap?.spare,
    pendingMove?.fromWindowId,
    !pendingMove?.isStash && pendingMove?.targetWindowId,
  ];
  const unknown = mains.filter((w) => !s.windowWs[w.id] && !stashWins?.[w.id] && !busy.includes(w.id));
  const known = unknown.length && (reloaded ?? (await reloadedNow())) ? await stashesByTabs(unknown, cfg, stash, stashWins, mains) : new Map();
  let repaired = false;
  for (const w of mains) {
    if (s.windowWs[w.id] || busy.includes(w.id)) continue;
    const fromStash = pendingStash?.windowId === w.id ? { ws: pendingStash.ws, tabs: [] } : null;
    const fromMove = pendingMove?.isStash && pendingMove.targetWindowId === w.id ? { ws: pendingMove.to, tabs: [] } : null;
    const rec = stashWins?.[w.id] || fromStash || fromMove || known.get(w.id);
    if (!rec || !cfg.workspaces.some((x) => x.id === rec.ws)) continue;
    // War die Ablage leer, hält Chromium das Fenster mit einer neuen Tab-Seite offen (bei
    // älteren Versionen auch angeheftet); sie gehört nicht in den Workspace (#265)
    const ids = new Set(rec.tabs);
    // Tabs, die ein unterbrochener Transfer oder Wechsel gerade in die Ablage bringt (#269, #322)
    const incoming = [...(fromMove ? pendingMove.tabs : []), ...(pendingSwitch?.from === rec.ws ? pendingSwitch.oldTabs : [])];
    const own = movableTabsOf(w);
    // Ein unterbrochener Wechsel hat die Ablage des Ziels schon geleert (#322)
    const taken = pendingSwitch?.to === rec.ws && !w.tabs.some((t) => ids.has(t.id));
    const blank = (!ids.size || taken) && own.every((t) => isNewTab(t) && !incoming.includes(t.id));
    const pinnedBlank = blank && w.tabs.length === 1 && w.tabs[0].pinned && isNewTab(w.tabs[0]) ? w.tabs : [];
    const fed = feeding?.windowId === w.id && feeding.ws === rec.ws;
    // Ein gemerkter Tab wurde gerade entladen und hat eine neue ID
    const replaced = [].concat(discarding ?? []).some((id) => ids.has(id));
    // rec.link: Ein Link wird gerade in die Ablage geöffnet (openLinkInWs)
    if (!blank && !fed && !fromStash && !replaced && !rec.link && !rec.byTabs && !w.tabs.some((t) => ids.has(t.id) || incoming.includes(t.id))) continue;
    await moving(async () => {
      await chrome.tabs.create({ windowId: w.id, url: `${STASH_PAGE}#${rec.ws}`, index: 0, active: true });
      // Erst lösen, sonst legte Helium ab 0.22 eine angeheftete wieder an
      for (const t of pinnedBlank) await chrome.tabs.update(t.id, { pinned: false }).catch(() => {});
      const drop = blank ? [...own, ...pinnedBlank] : [];
      if (drop.length) await chrome.tabs.remove(drop.map((t) => t.id)).catch(() => {});
    });
    repaired = true;
  }
  return repaired;
}

// Erkennt Ablage-Fenster ohne Eintrag in stashWins (Neuladen kurz nach dem Browserstart) an ihren
// Tabs (#372): Ein Fenster ist die Ablage eines Workspace ohne Ablage, wenn es alle ihre
// gesicherten Tabs enthält, sie mehr als die Hälfte seiner Tabs sind und es zu keiner anderen
// gesicherten Ablage oder keinem Hauptfenster ebenso gut passt. Passen mehrere, gilt nur ein
// einzelnes minimiertes; Hauptfenster der letzten Sicherung bleiben es. Ergebnis: Fenster-ID →
// { ws, tabs: [], byTabs: true }.
async function stashesByTabs(unknown, cfg, stash, stashWins, mains) {
  const found = new Map();
  const [{ backup }, { backupWindows = [] }] = await Promise.all([getBackup(), chrome.storage.local.get('backupWindows')]);
  const wins = unknown.filter((w) => !backupWindows.some((e) => e.id === w.id));
  // Workspaces, deren Ablage noch eine Ablage-Seite oder einen Eintrag hat
  const has = new Set([...stash.keys(), ...mains.filter((w) => stashWins?.[w.id]).map((w) => stashWins[w.id].ws)]);
  const urls = (list) => list.filter((u) => u && !isNewTab({ url: u }));
  const lists = [
    ...cfg.workspaces.flatMap((ws) => [
      { ws: ws.id, stash: true, urls: urls((backup[ws.id]?.stash || []).map((e) => e.url)) },
      { ws: ws.id, stash: false, urls: urls((backup[ws.id]?.shown || []).map((e) => e.url)) },
    ]),
    ...backupWindows.map((e) => ({ ws: e.ws, stash: false, urls: urls(e.urls || []) })),
  ].filter((l) => l.urls.length);
  const candidates = new Map();
  for (const w of wins) {
    const own = urls(movableTabsOf(w).map(urlOf));
    let best = null;
    let tie = false;
    for (const l of lists) {
      const left = tally(own);
      let hits = 0;
      for (const u of l.urls) {
        if (!(left.get(u) > 0)) continue;
        left.set(u, left.get(u) - 1);
        hits++;
      }
      const missing = l.urls.length - hits;
      if (!hits) continue;
      if (!best || hits > best.hits || (hits === best.hits && missing < best.missing)) {
        best = { ...l, hits, missing };
        tie = false;
      } else if (hits === best.hits && missing === best.missing) tie = true;
    }
    if (!best?.stash || tie || best.missing || best.hits * 2 <= own.length || has.has(best.ws)) continue;
    candidates.set(best.ws, [...(candidates.get(best.ws) || []), w]);
  }
  for (const [ws, list] of candidates) {
    const minimized = list.filter((w) => w.state === 'minimized');
    const w = list.length === 1 ? list[0] : minimized.length === 1 ? minimized[0] : null;
    if (w) found.set(w.id, { ws, tabs: [], byTabs: true });
  }
  return found;
}

// Ältere Versionen hefteten die Ablage-Seite an; Helium ab 0.22 teilt angeheftete Tabs mit allen
// Fenstern, jedes sähe wie die Ablage aus (#265). Je Workspace wird die geladene (bevorzugt aktiv
// und minimiert) gelöst, Helium schließt die Kopien; ist sie weder geladen noch aktiv, wird sie
// danach geschlossen. shared: nur Ablage-Seiten, die in mehreren Fenstern stehen.
async function unpinMarks(shared) {
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  const pinned = new Map();
  for (const w of wins) {
    if (w.incognito !== INCOGNITO) continue;
    for (const t of w.tabs) {
      if (!t.pinned || !isStashTab(t)) continue;
      const ws = urlOf(t).split('#')[1];
      const rank = (t.status !== 'unloaded' && !t.discarded ? 4 : 0) + (t.active ? 2 : 0) + (w.state === 'minimized' ? 1 : 0);
      const p = pinned.get(ws) || { wins: new Set() };
      p.wins.add(w.id);
      if (!p.t || rank > p.rank) Object.assign(p, { t, rank });
      pinned.set(ws, p);
    }
  }
  const todo = [...pinned].filter(([, p]) => !shared || p.wins.size > 1);
  await moving(async () => {
    for (const [, { t, rank }] of todo) {
      await chrome.tabs.update(t.id, { pinned: false }).catch(() => {});
      if (rank < 2) await chrome.tabs.remove(t.id).catch(() => {});
    }
  });
  return todo.length > 0;
}

// Der Service Worker startet auch nach etwa 30 s Ruhe bei jedem Ereignis. Ein voller Abgleich ist
// nur nötig in den ersten 20 s nach dem Start (entriesUntil), nach einer unterbrochenen Aktion,
// mit offenen Kopien vom Start, sichtbaren Ablagen oder zurückgestellten Tabs (#301).
async function reconcileDue() {
  const session = ['entriesUntil', 'snapshotDue', 'pendingSwitch', 'pendingStart', 'pendingRetry', 'startCopies', 'keepShown'];
  const local = ['pendingSwitch', 'pendingStash', 'pendingMove', 'pendingFeed', 'pendingDelete', 'pendingStart', 'discarding', 'pinnedLater', 'hasLater'];
  const { entriesUntil, ...ses } = await chrome.storage.session.get(session);
  if (entriesUntil === undefined || Date.now() <= entriesUntil) return true;
  if (Object.values(ses).some((v) => v !== undefined && v !== null)) return true;
  const { hasLater, pinnedLater, ...loc } = await chrome.storage.local.get(local);
  if (Object.values(loc).some((v) => v !== undefined && v !== null)) return true;
  if (pinnedLater?.length) return true;
  // hasLater schreibt setLocal mit jeder Sicherung (#349), eine ältere Version noch nicht
  if (hasLater !== undefined) return hasLater;
  const { backup } = await chrome.storage.local.get('backup');
  return Object.values(backup || {}).some((b) => b.later?.length);
}

let resumeTries = 0;

async function reconcile() {
  let changed = false;
  try {
    if (await repairStashes()) changed = true;
    if (await resumeSwitch()) changed = true;
    resumeTries = 0;
  } catch (err) {
    console.warn('[workspaces] Wechsel noch nicht abschließbar:', err);
    if (++resumeTries < 20) scheduleReconcile();
    return; // Zuordnung stimmt noch nicht, repairFromBackup legte sonst Tabs doppelt an
  }
  const cfg = await getConfig();
  const s = await sess();
  // Vor dem Startfenster unten: Kopien von Helium sähen dort wie ein Startfenster aus
  if (await unpinMarks(true)) changed = true;
  let { stash, mains, dups } = await scan();

  // Ist storage.session leer (Start, Neuladen), ordnen 20 s lang die gesicherten Fenster zu
  let { entries, entriesUntil, browserStart } = await chrome.storage.session.get(['entries', 'entriesUntil', 'browserStart']);
  if (entriesUntil === undefined) {
    entries = (await chrome.storage.local.get('backupWindows')).backupWindows || [];
    entriesUntil = Date.now() + 20000;
  }
  // Solange läuft nach einem Browserstart (browserStart) auch die Reparatur verlorener Tabs
  const starting = Date.now() <= entriesUntil;

  // Ohne Sitzungswiederherstellung legt Chromium die angehefteten Tabs aller Fenster in ein
  // neues: Doppelte bleiben so oft, wie die Sicherung sie kennt, mindestens einmal. Mit (alten)
  // angehefteten Ablage-Seiten ist es keine Ablage, sondern ohne sie das Startfenster (#265).
  if (starting && browserStart) {
    let merged = false;
    const keep = tally((await getBackup()).backupPinned, (e) => e.url);
    for (const w of [...stash.values(), ...dups, ...mains]) {
      const marks = w.tabs.filter((t) => isStashTab(t) && t.pinned);
      const pins = w.tabs.filter((t) => t.pinned && !isStashTab(t));
      const start = marks.length > 1 || (marks.length === 1 && pins.length > 0);
      // Doppelte Pins nur im Startfenster, also ohne wiederhergestellte Ablagen
      if (!start && (!mains.includes(w) || stash.size)) continue;
      const seen = new Map();
      const extra = pins.filter((t) => {
        const n = (seen.get(urlOf(t)) || 0) + 1;
        seen.set(urlOf(t), n);
        return n > Math.max(keep.get(urlOf(t)) || 0, 1);
      });
      if (!start && !extra.length) continue;
      await moving(async () => {
        const marked = start ? w.tabs.filter(isStashTab) : [];
        if (marked.length === w.tabs.length) await chrome.tabs.create({ windowId: w.id });
        // Erst lösen, sonst legte Helium ab 0.22 sie aus seiner Liste der Pins wieder an
        for (const t of marks) await chrome.tabs.update(t.id, { pinned: false }).catch(() => {});
        await chrome.tabs.remove([...marked, ...extra].map((t) => t.id));
      });
      merged = true;
    }
    if (merged) {
      ({ stash, mains, dups } = await scan());
      changed = true;
    }
  }

  if (await unpinMarks(false)) {
    ({ stash, mains, dups } = await scan());
    changed = true;
  }

  // Doppelte Ablagen zusammenführen
  for (const d of dups) {
    const target = stash.get(stashWsOf(d));
    await moveOrdered(stashTabsOf(d), target.id);
    await chrome.windows.remove(d.id).catch(() => {});
    changed = true;
  }
  if (dups.length) ({ stash, mains } = await scan());
  // Die Ablagen gleich vermerken, nicht erst mit dem ersten Snapshot (#372)
  if (starting) await noteStashes(stash);

  // Ablagen, deren Workspace fehlt, als Workspace zurückholen
  for (const wsId of stash.keys()) {
    if (!cfg.workspaces.some((w) => w.id === wsId)) {
      cfg.workspaces.push({ id: wsId, name: tr('recoveredWorkspace'), color: '#64748b', emoji: '' });
      await saveWorkspaces(cfg.workspaces);
    }
  }

  // Ablage-Fenster: minimiert, Ablage-Tab aktiv (für den Titel). Ohne Hauptfenster kann ein
  // Link vom Start in einer Ablage liegen: merken (foreign) und gleich zeigen. Nach einer
  // gescheiterten Sicherung beim Schließen sichtbare Ablagen bleiben es ohne Hauptfenster (#290).
  const keepShown = await get1('session', 'keepShown');
  const shown = keepShown && !mains.length;
  const foreign = [];
  for (const [id, w] of stash) {
    // Sichtbar gemachte Ablagen bleiben, wie sie sind, auch wenn man eine davon öffnet
    if (shown) continue;
    const st = w.tabs.find(isStashTab);
    if (urlOf(st).includes(`?${SHOWN}#`)) await chrome.tabs.update(st.id, { url: `${STASH_PAGE}#${id}` });
    const act = w.tabs.find((t) => t.active);
    if (!mains.length && act && !act.pinned && !isStashTab(act)) foreign.push(act);
    if (!st.active) await chrome.tabs.update(st.id, { active: true });
    if (w.state !== 'minimized') await chrome.windows.update(w.id, { state: 'minimized' }).catch(() => {});
  }

  // Kein Hauptfenster, aber Ablagen (nach Schließen per X und Neustart): neu aufbauen
  if (!mains.length && stash.size && !shown) {
    await rebuildMain(cfg.lastWs, stash, foreign, s);
    ({ stash, mains } = await scan());
    changed = true;
  }

  // Zuordnungen verschwundener Fenster entfernen, neue Fenster zuordnen
  for (const m of [s.windowWs, s.prevWs]) for (const id of Object.keys(m)) if (!mains.some((w) => String(w.id) === id)) delete m[id];
  for (const [fromId, toId] of Object.entries(s.swappedTo)) {
    if (!mains.some((w) => w.id === toId) || s.windowWs[fromId]) delete s.swappedTo[fromId];
  }
  if (!starting) entries = [];
  const fresh = mains.filter((w) => !s.windowWs[w.id]);
  const guessed = new Set();
  let closed = (await get1('session', 'closed')) || [];
  if (fresh.length) {
    const pool = [...entries, ...closed];
    for (const [id, ws] of assignWindows(fresh, s, cfg, pool, guessed)) {
      s.windowWs[id] = ws;
      delete s.swappedTo[id];
    }
    // Ein neues Fenster nach einer gescheiterten Sicherung zeigt den Workspace des geschlossenen
    if (cfg.workspaces.some((w) => w.id === keepShown)) for (const id of guessed) s.windowWs[id] = keepShown;
    entries = pool.filter((e) => !e.closed);
    const reopened = closed.filter((e) => !pool.includes(e)).map((e) => e.ws);
    closed = pool.filter((e) => e.closed);
    // Ein wiederhergestelltes Fenster bringt seinen Workspace zurück: Rückgängig ist überholt (#395)
    if (reopened.length) await forgetClosedWs(reopened);
    changed = true;
  }
  // Ein neues Fenster (Strg+N) hat den Fokus bekommen, bevor es zugeordnet war
  const focused = fresh.find((w) => w.focused);
  await chrome.storage.session.set({ entries, entriesUntil, closed, ...(focused ? { lastMain: focused.id } : {}) });

  // Start ohne wiederhergestellte Fenster („Neuer-Tab-Seite“): den zuletzt aktiven Workspace
  // aus der Sicherung aufbauen, bevor ein Snapshot sie ersetzt. Nur beim ersten Abgleich mit
  // Fenstern; den Haken setzt restoreStart erst nach dem Aufbau (#185). Ebenso nach einer
  // gescheiterten Sicherung beim Schließen (keepShown).
  if (!(await get1('session', 'startChecked')) && mains.length) {
    if ((!stash.size || keepShown) && mains.every((w) => guessed.has(w.id)) && (await restoreStart(mains, s.windowWs[mains[0].id]))) {
      ({ stash, mains } = await scan());
      changed = true;
    } else await chrome.storage.session.set({ startChecked: true });
  }
  if (keepShown && mains.length) await removeSession('keepShown');
  // Keine Reparatur, wenn Chromium die Sitzung nachträglich wiederhergestellt hat (die Kopien
  // kämen wieder), eine Sicherung aussteht (#268) oder die Ablagen sichtbar sind (#290)
  const snapshotDue = await get1('session', 'snapshotDue');
  if (await dropStartCopies(s, stash)) changed = true;
  else if (starting && browserStart && snapshotDue !== true && !shown && (await moving(() => repairFromBackup(cfg, s, stash, mains)))) changed = true;
  s.tabOrigin = {};
  await saveSess(s);
  if (await resumeFeed()) changed = true;

  // Symbole der Tabs setzen onCreated und onAttached; neu sind sie nur bei Änderungen
  if (changed || snapshotDue === 'start') await updateAllIcons();
  await checkSession();
  // Endete der Service Worker mitten im Entladen, kennt stashWins die neue Tab-ID nicht (#272)
  if (changed || snapshotDue || (await get1('local', 'discarding')) !== undefined) await snapshot();
  await feedLater();
  await syncMute();
}

// Hat Chromium nur Ablagen wiederhergestellt, baut ein Hauptfenster für wsId auf: angeheftete
// und gezeigte Tabs aus der Sicherung, die Tabs der Ablage (fehlt sie, auch aus der Sicherung)
// und Links vom Start (foreign). Wie restoreStart über den Plan in 'pendingStart' (#341), der
// schon vor dem Fenster steht (windowId: null: resumeStart übernimmt oder legt es an).
async function rebuildMain(wsId, stash, foreign, s) {
  const { backup, backupPinned } = await getBackup();
  const st = stash.get(wsId);
  // Ein Tab vom Start in dieser Ablage kommt nur über links oder drop
  const moved = st ? stashTabsOf(st).filter((t) => !foreign.includes(t)) : [];
  const links = foreign.filter((t) => !isNewTab(t));
  // Angeheftete Tabs in den Ablagen (Helium ab 0.22) legt es selbst ins neue Fenster (#265)
  const shared = pinnedOf([...stash.values()].map((x) => ({ tabs: x.tabs.filter((t) => !isStashTab(t)) })), new Map());
  const b = backup[wsId];
  const plan = {
    ws: wsId,
    windowId: null,
    known: [],
    blank: null,
    pinned: missingIn(backupPinned.filter((e) => e.url), shared),
    // Die Tabs der Ablage zieht der Aufbau herüber, statt sie aus der Sicherung anzulegen
    tabs: (st ? [...(b?.shown || []), ...(b?.later || [])] : savedOf(b)).filter((e) => e.url),
    failedBefore: b?.failed?.length || 0,
    move: moved.map((t) => t.id),
    links: links.map((t) => t.id),
    drop: foreign.filter(isNewTab).map((t) => t.id),
    // Der zuletzt aktive Tab des Workspace (#351), falls er in der Ablage liegt
    active: markedTab(b?.stash || [], moved)?.id ?? null,
    rebuild: true,
  };
  await setStartPlan(plan);
  try {
    const win = await moving(() => chrome.windows.create({ focused: true }));
    Object.assign(plan, startWindow(win, plan));
    s.windowWs[win.id] = wsId;
    delete s.swappedTo[win.id];
    await setStartPlan(plan, { windowWs: s.windowWs, swappedTo: s.swappedTo });
    await buildStart(plan);
  } catch (err) {
    scheduleReconcile(); // setzt den Aufbau fort, bis dahin keine Snapshots
    throw err;
  }
}

// Fenster, IDs der vorhandenen Tabs und die neue Tab-Seite für den Plan von rebuildMain
function startWindow(win, plan) {
  const blank = movableTabsOf(win).find(isNewTab)?.id ?? null;
  return { windowId: win.id, known: [...win.tabs.map((t) => t.id), ...plan.move, ...plan.links], blank };
}

// Legt die gesicherten und angehefteten Tabs von wsId im ersten Fenster an, soweit sie nicht
// schon offen sind. Ein Link vom Start bleibt aktiv, eine einzelne neue Tab-Seite wird ersetzt.
// Der Plan steht bis zum Abschluss in 'pendingStart': Bis dahin sichert snapshot() nichts, und
// nach einem Abbruch (auch Neuladen, #372) setzt resumeStart fort (#185).
async function restoreStart(wins, wsId) {
  const win = wins[0];
  const { backup, backupPinned } = await getBackup();
  const open = (pinned) => wins.flatMap((w) => w.tabs.filter((t) => !!t.pinned === pinned).map((t) => ({ url: urlOf(t) })));
  const saved = savedOf(backup[wsId]);
  const pinned = missingIn(backupPinned.filter((e) => e.url), open(true));
  const tabs = missingIn(saved.filter((e) => e.url), open(false));
  if (!pinned.length && !tabs.length) return false;
  const own = movableTabsOf(win);
  const blank = own.length === 1 && isNewTab(own[0]) && !saved.some((e) => e.url === urlOf(own[0])) ? own[0].id : null;
  const plan = {
    ws: wsId,
    windowId: win.id,
    known: win.tabs.map((t) => t.id),
    blank,
    pinned,
    tabs,
    // Für dropStartCopies: was vor dem Ende offen war (gezeigt oder in der Ablage)
    wasOpen: [...(backup[wsId]?.shown || []), ...(backup[wsId]?.stash || [])].map((e) => e.url),
    // Was danach in failed steht, hat ein abgebrochener Aufbau schon aufbewahrt
    failedBefore: backup[wsId]?.failed?.length || 0,
  };
  await setStartPlan(plan);
  try {
    await buildStart(plan);
  } catch (err) {
    scheduleReconcile(); // setzt den Aufbau fort, bis dahin keine Snapshots
    throw err;
  }
  console.info('[workspaces] Workspace nach dem Start aus der Sicherung aufgebaut');
  return true;
}

// Der Plan des Aufbaus nach dem Start steht wie ein Wechsel (setPending) in storage.session und
// für ein Neuladen auch in storage.local (#372); es gilt der in storage.session. Scheitert das
// Speichern in storage.local, fehlt er dort, statt veraltet zu bleiben. more: was zugleich in
// storage.session gehört.
const getStartPlan = async () => (await get1('session', 'pendingStart')) || (await get1('local', 'pendingStart')) || null;

async function setStartPlan(plan, more = {}) {
  if (!plan) {
    await chrome.storage.local.remove('pendingStart');
    await chrome.storage.session.remove('pendingStart');
    return;
  }
  await setSession({ pendingStart: plan, ...more });
  await chrome.storage.local.set({ pendingStart: plan }).catch(async (e) => {
    console.warn('[workspaces] Aufbau nach dem Start nur in storage.session vermerkt', e);
    await chrome.storage.local.remove('pendingStart').catch(() => {});
  });
}

const noteStartFailed = (key) => markFailed(getStartPlan, setStartPlan, key);

// Führt den Plan von restoreStart aus. have*/gone*: von einem abgebrochenen Aufbau schon
// angelegte Tabs bzw. Indizes der dabei gescheiterten.
async function buildStart(plan, havePinned = [], haveTabs = [], gonePinned = [], goneTabs = []) {
  const { ws: wsId, windowId } = plan;
  await moving(async () => {
    const p = await recreate(plan.pinned, windowId, true, false, havePinned, gonePinned, noteStartFailed('failedPinned'));
    const r = await recreate(plan.tabs, windowId, false, false, haveTabs, goneTabs, noteStartFailed('failed'));
    // Nur neu gescheiterte aufbewahren; keepLater mit 'saved' darf sich wiederholen
    const kept = (await getBackup()).backup[wsId]?.failed?.slice(plan.failedBefore) || [];
    await keepFailed(wsId, missingIn([...asPinned(p.failed), ...r.failed], kept));
    await keepLater(wsId, r.later, 'saved');
    let ids = r.ids;
    // Der zuletzt aktive Tab des Workspace, falls er schon angelegt ist (#351)
    let active = r.active;
    if (plan.rebuild) {
      // Tabs der Ablage und Links vom Start ins neue Fenster, soweit noch nicht geschehen (#341)
      const all = plan.move.length || plan.links.length ? await chrome.tabs.query({}) : [];
      const take = (list) => all.filter((t) => list.includes(t.id) && t.windowId !== windowId);
      const present = (list) => list.filter((id) => all.some((t) => t.id === id));
      await moveOrdered(take(plan.move), windowId);
      await moveOrdered(take(plan.links), windowId);
      const links = present(plan.links);
      ids = [...links, ...ids, ...present(plan.move)];
      // Ein Link vom Start geht vor
      active = links.length ? null : (active ?? plan.active);
      for (const id of plan.drop) await chrome.tabs.remove(id).catch(() => {});
    }
    if (plan.blank && ids.length) {
      // Der gemerkte Tab kann inzwischen geschlossen sein
      await chrome.tabs.update(ids.includes(active) ? active : ids[0], { active: true });
      await chrome.tabs.remove(plan.blank).catch(() => {});
    }
    // Endet der Service Worker vor dem Snapshot von reconcile(), holt der nächste Abgleich ihn
    // nach (#341). 'start' statt true, das repairFromBackup sperrte (#268)
    const snapshotDue = await get1('session', 'snapshotDue');
    await chrome.storage.session.set({ startChecked: true, ...(snapshotDue === true ? {} : { snapshotDue: 'start' }) });
    await setStartPlan(null);
    // Kopien gibt es nur nach einem Start, bei dem Chromium die Fenster selbst wiederherstellen kann
    if (plan.rebuild) return;
    // Für dropStartCopies: Kopien sind nur Tabs aus Einträgen, die vor dem Ende offen waren;
    // die übrigen kennt Chromium nicht und kommen wie später nachgelegte nach startFed
    const all = await chrome.tabs.query({});
    const entry = (t) => ({ id: t.id, url: urlOf(t) });
    const known = tally(plan.wasOpen);
    const wasOpen = (t) => known.get(urlOf(t)) > 0 && known.set(urlOf(t), known.get(urlOf(t)) - 1);
    const made = all.filter((t) => ids.includes(t.id));
    const copies = [...all.filter((t) => p.ids.includes(t.id)), ...made.filter(wasOpen)];
    await chrome.storage.session.set({
      startCopies: copies.map(entry),
      startFed: made.filter((t) => !copies.includes(t)).map(entry),
      startSeen: all.map((t) => t.id),
      startCopiesUntil: Date.now() + 60000,
      startWs: wsId,
    });
    startCopiesKept.set(true);
  });
}

// Setzt einen unterbrochenen restoreStart fort: Seither dazugekommene Tabs, die der Reihe nach
// zu den geplanten Einträgen passen, sind schon angelegt. Gescheiterte bekommen keinen.
async function resumeStart() {
  const plan = await getStartPlan();
  if (!plan) return false;
  const { mains } = await scan();
  let win = mains.find((w) => w.id === plan.windowId);
  // rebuildMain endete, bevor es das neue Fenster vermerkte (#341)
  if (plan.windowId === null) {
    win = mains[0] ?? (await moving(() => chrome.windows.create({ focused: true })));
    Object.assign(plan, startWindow(win, plan));
    await setStartPlan(plan);
  }
  if (!win) {
    await setStartPlan(null);
    return false;
  }
  // Der abgebrochene Abgleich hat die Zuordnung des Fensters womöglich nicht mehr gespeichert
  const s = await sess();
  if (!s.windowWs[win.id]) {
    s.windowWs[win.id] = plan.ws;
    delete s.swappedTo[win.id];
    await saveSess(s);
  }
  const added = win.tabs.filter((t) => !plan.known.includes(t.id) && !isStashTab(t));
  const match = (list, tabs, gone) => {
    const have = [];
    let i = 0;
    for (const t of tabs) {
      while (gone.includes(i)) i++;
      if (urlOf(t) !== list[i]?.url) {
        // recreate legt den zuletzt aktiven Eintrag außer der Reihe an, hinter den anderen (#383)
        const ai = list.findIndex((e, k) => e.a && e.url && !gone.includes(k));
        if (ai > i && urlOf(t) === list[ai].url) have.push(t);
        break;
      }
      have.push(t);
      i++;
    }
    return have;
  };
  const gonePinned = (plan.failedPinned || []).map((x) => x.i);
  const goneTabs = (plan.failed || []).map((x) => x.i);
  const havePinned = match(plan.pinned, added.filter((t) => t.pinned), gonePinned);
  const haveTabs = match(plan.tabs, added.filter((t) => !t.pinned), goneTabs);
  console.info('[workspaces] setze unterbrochenen Aufbau nach dem Start fort:', plan.ws, havePinned.length, haveTabs.length);
  await buildStart(plan, havePinned, haveTabs, gonePinned, goneTabs);
  return true;
}

// Nach einem Absturz bietet Chromium „Wiederherstellen“ an, obwohl restoreStart den Workspace
// schon aufgebaut hat. Sind in der ersten Minute alle unveränderten Kopien im selben Workspace
// ein weiteres Mal offen, in einem Schwung (START_BURST) mit mindestens so vielen Tabs wie
// Kopien und mindestens zwei, werden die Kopien geschlossen: Chromiums Tabs behalten ihren
// Verlauf. Was Chromium darüber hinaus zurückbringt, ersetzt nachgelegte Tabs (startFed) und
// zurückgestellte Einträge von startWs.
const START_BURST = 5000;
// Ob startCopies in storage.session steht: Jeder neue Tab fragt das (#349)
const startCopiesKept = kept(async () => !!(await get1('session', 'startCopies')));
async function dropStartCopies(s, stash) {
  const keys = ['startCopies', 'startSeen', 'startCopiesUntil', 'startNew', 'startWs', 'startFed'];
  const { startCopies, startSeen, startCopiesUntil, startNew = {}, startWs, startFed = [] } = await chrome.storage.session.get(keys);
  if (!startCopies || !(Date.now() <= startCopiesUntil)) {
    ownTabs.clear();
    if (startCopies) await chrome.storage.session.remove(keys);
    startCopiesKept.set(false);
    return false;
  }
  const tabs = await chrome.tabs.query({});
  const wsOf = (t) => s.windowWs[t.windowId] || [...stash].find(([, w]) => w.id === t.windowId)?.[0];
  const key = (t) => `${wsOf(t)} ${urlOf(t)}`;
  const live = startCopies.filter((c) => tabs.some((t) => t.id === c.id && urlOf(t) === c.url));
  // Selbst angelegte Tabs gelten wie die beim Aufbau vorhandenen als gesehen
  const own = [...ownTabs];
  ownTabs.clear();
  const seen = new Set([...startSeen, ...own]);
  // Wann jeder neue Tab zuerst auftauchte; der letzte Schwung zählt als Wiederherstellung
  const now = Date.now();
  const added = tabs.filter((t) => !seen.has(t.id));
  const when = Object.fromEntries(added.map((t) => [t.id, startNew[t.id] ?? now]));
  await chrome.storage.session.set({ startNew: when, ...(own.length ? { startSeen: [...seen] } : {}) });
  const last = Math.max(0, ...Object.values(when));
  const burst = added.filter((t) => when[t.id] >= last - START_BURST);
  const have = burst.map((t) => ({ url: key(t) }));
  const want = live.map((c) => ({ url: key(tabs.find((t) => t.id === c.id)) }));
  // noch nicht (alle) wiederhergestellt, oder nur einzeln selbst geöffnet
  if (live.length && (missingIn(want, have).length || burst.length < Math.max(live.length, 2))) return false;
  await chrome.storage.session.remove(keys);
  startCopiesKept.set(false);
  if (!live.length) return false;
  // Von Chromium zurückgebracht, aber keine der Kopien (je Workspace und Adresse gezählt)
  const extra = tally(missingIn(have, want), (e) => e.url);
  const take = (k) => extra.get(k) > 0 && extra.set(k, extra.get(k) - 1);
  const fed = startFed.filter((c) => {
    const t = tabs.find((x) => x.id === c.id && urlOf(x) === c.url);
    return t && take(key(t));
  });
  await moving(() => chrome.tabs.remove([...live, ...fed].map((c) => c.id)));
  // Die übrigen nachgelegten Tabs gehören hinter Chromiums Tabs, in die gleiche Gruppe, in der es
  // die meisten Kopien ihrer Gruppe wiederhergestellt hat (nur wenn eindeutig)
  const kept = (await chrome.tabs.query({})).filter((t) => startFed.some((c) => c.id === t.id && !fed.includes(c)));
  if (kept.length) {
    await moving(async () => {
      await moveOrdered(kept, kept[0].windowId);
      const groups = new Map((await chrome.tabGroups.query({})).map((g) => [g.id, g]));
      for (const gid of new Set(kept.map((t) => t.groupId).filter((g) => g >= 0))) {
        const g = groups.get(gid);
        const like = (t) => groups.get(t.groupId)?.title === g?.title && groups.get(t.groupId)?.color === g?.color;
        const votes = new Map();
        const pool = burst.filter((t) => t.groupId >= 0 && like(t));
        for (const c of live.map((x) => tabs.find((t) => t.id === x.id)).filter((t) => t.groupId === gid)) {
          const i = pool.findIndex((t) => key(t) === key(c));
          if (i < 0) continue;
          const [t] = pool.splice(i, 1);
          votes.set(t.groupId, (votes.get(t.groupId) || 0) + 1);
        }
        const [best, next] = [...votes].sort((a, b) => b[1] - a[1]);
        if (best && (!next || next[1] < best[1])) await groupEntry(kept.filter((t) => t.groupId === gid).map((t) => t.id), g.windowId, null, best[0]);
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
  console.info('[workspaces] Kopien aus der Sicherung geschlossen, Chromium hat die Sitzung wiederhergestellt');
  return true;
}

async function onWindowRemoved(winId) {
  const img = image.get(winId);
  image.delete(winId);
  closing.delete(winId);
  const s = await sess();
  const ws = s.windowWs[winId];
  const pm = await getMark('pendingMove');
  const pending = await getPending();
  if ([pending?.windowId, pending?.swap?.into, pending?.swap?.spare, pm?.fromWindowId, pm?.targetWindowId].includes(winId)) scheduleReconcile();
  if (ws === undefined) {
    if (winId in s.swappedTo) {
      delete s.swappedTo[winId];
      await saveSess(s);
    }
    scheduleReconcile();
    return;
  }
  const prev = s.prevWs[winId];
  delete s.windowWs[winId];
  delete s.prevWs[winId];
  delete s.swappedTo[winId];
  for (const [k, v] of Object.entries(s.swappedTo)) if (v === winId) delete s.swappedTo[k];
  await saveSess(s);
  const { stash, mains } = await scan();
  // Workspace und URLs (aus dem letzten Snapshot) merken: Nach Strg+Shift+T zeigt das Fenster
  // wieder seinen Workspace (assignWindows)
  const urls = (await get1('local', 'backupWindows'))?.find((e) => e.id === winId)?.urls.filter((u) => u && !isNewTab({ url: u }));
  if (mains.length && urls?.length) {
    const closed = (await get1('session', 'closed')) || [];
    await chrome.storage.session.set({ closed: [...closed, { ws, urls, closed: true }].slice(-10) });
  }

  if (!mains.length) {
    // Letztes Hauptfenster geschlossen: Ablagen auch schließen, damit der Browser endet; eine
    // ausstehende Sicherung vorher aus dem Abbild nachholen. Läuft er weiter, baut restoreStart
    // das nächste Fenster auf. backupError/snapshotDue: auch von vor dem Worker-Start (#343)
    await chrome.storage.session.remove('startChecked');
    const { backupError, snapshotDue } = await chrome.storage.session.get(['backupError', 'snapshotDue']);
    if (changes > savedChanges || backupError || snapshotDue) {
      // Nichts gesichert (unterbrochener Ablauf, kein Abbild) gilt wie ein Fehler
      const saved = img && await snapshot({ ...img, ws }).catch((e) => {
        console.warn('[workspaces] Sicherung beim Schließen, Ablagen bleiben offen', e);
        return false;
      });
      if (!saved) {
        // Ohne Sicherung bleiben die Ablagen offen und ohne Schlüssel im Titel, damit KWin sie
        // in die Taskleiste bringt; bis ein Fenster aufgeht, lässt reconcile sie so (keepShown)
        await setSession({ keepShown: ws }).catch(() => {});
        for (const [id, w] of stash) {
          const st = w.tabs.find(isStashTab);
          await chrome.tabs.update(st.id, { url: `${STASH_PAGE}?${SHOWN}#${id}` }).catch(() => {});
        }
        return;
      }
    }
    // Chromium stellt nur das zuletzt geschlossene Fenster samt Verlauf wieder her: zuletzt die
    // Ablage des davor gezeigten Workspace schließen, sonst die mit den meisten Tabs
    const rank = (w) => stashTabsOf(w).length * (stash.get(prev) === w ? 1e9 : 1);
    const order = [...stash.values()].sort((a, b) => rank(a) - rank(b));
    // Die Gruppen der übrigen werden aufgehoben (#218), die zuletzt geschlossene behält sie
    for (const w of order) {
      const regroup = w === order.at(-1) ? async () => {} : await ungroupAll(w);
      await chrome.windows.remove(w.id).catch(() => regroup());
    }
    return;
  }
  // Eins von mehreren Fenstern: Seine Tabs sind bewusst weg, „Rückgängig“ holt sie zurück (#395)
  if (!mains.some((w) => s.windowWs[w.id] === ws)) {
    await keepClosedWs(ws, img, s.lastTab[ws], stash.get(ws));
    if (!stash.has(ws)) await clearBackup(ws);
  }
  await snapshot();
}
