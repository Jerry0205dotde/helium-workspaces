// Hintergrundlogik: Export und Import (Dateiformat in exchange.js)

// Trennt die Gruppenschlüssel einer Herkunft (Präfix p) von denen anderer Herkünfte
const tagGroups = (list, p) => list.filter((e) => e.url).map((e) => (e.g ? { ...e, g: p + e.g } : e));
// Einträge einer Sicherung b für den Export: gesicherte, dahinter die gescheiterten (failed)
const backupEntries = (b, failed = b?.failed || []) => [...tagGroups(savedOf(b), 'a'), ...tagGroups(failed.filter((e) => !e.p), 'f')];

// Inhalt aller Workspaces im Sicherungsformat: die lebenden Tabs samt zurückgestellten, ohne
// Fenster die Sicherung, dahinter die gescheiterten; Gruppenschlüssel je Herkunft getrennt
async function collectAll() {
  const cfg = await getConfig();
  const s = await sess();
  const { stash, mains } = await scan();
  const { backup, backupPinned, pinnedLater } = await getBackup();
  const groups = new Map((await chrome.tabGroups.query({})).map((g) => [g.id, g]));
  const list = cfg.workspaces.map((ws) => {
    const { sw, showing } = windowsOf(ws.id, s, stash, mains);
    const b = backup[ws.id] || {};
    const live = !!sw || showing.length > 0;
    const open = live
      ? [...[...showing.flatMap(movableTabsOf), ...(sw ? stashTabsOf(sw) : [])].map((t) => serTab(t, groups)), ...(b.later || [])]
      : savedOf(b);
    const failed = b.failed || [];
    const tagged = tagGroups(open, 'a');
    return { ws, live, open: tagged.length, failed: failed.length, entries: [...tagged, ...tagGroups(failed.filter((e) => !e.p), 'f')], pinnedFailed: failed.filter((e) => e.p) };
  });
  // Angeheftete Tabs zählen wie in der Sicherung (pinnedOf); pinnedFirst: die im ersten Fenster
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

// Ein früherer Stand (keepEarlier) als Export-Datei ohne Einstellungen, wie collectAll ohne Fenster
function earlierExchange(e) {
  const list = e.workspaces.map((ws) => {
    return { ws, entries: backupEntries(e.backup[ws.id] || {}) };
  });
  const pinnedFailed = e.workspaces.flatMap((ws) => (e.backup[ws.id]?.failed || []).filter((x) => x.p));
  const data = buildExchange(list, [...e.backupPinned, ...pinnedFailed].filter((x) => x.url), chrome.runtime.getURL(''));
  data.exported = new Date(e.at).toISOString();
  return data;
}

// Die früheren Stände für die Exportseite, die neuesten zuerst
async function earlierStates() {
  return ((await get1('local', 'earlier')) || []).map((e) => {
    const data = earlierExchange(e);
    return { at: e.at, workspaces: data.workspaces.length, tabs: data.workspaces.reduce((n, w) => n + w.tabs.length, 0), pinned: data.pinned.length };
  });
}

async function earlierText(at) {
  const e = ((await get1('local', 'earlier')) || []).find((x) => x.at === at);
  if (!e) throw new Error(tr('earlierGone'));
  return JSON.stringify(earlierExchange(e));
}

// Die Einstellungen, die der Export mitnimmt (#161)
async function getSettings() {
  return { muteStash: !!(await get1('local', 'muteStash')), unloadAfter: await getUnloadAfter(), autoBackup: await getAutoBackup() };
}

// Übernimmt die Einstellungen einer Datei, Ergebnis: wie viele sich geändert haben. Die
// automatische Sicherung startet erst mit dem Wecker, nicht sofort.
async function applySettings(settings) {
  const now = await getSettings();
  const changed = Object.entries(settings).filter(([k, v]) => now[k] !== v);
  if (!changed.length) return 0;
  await setLocal(Object.fromEntries(changed));
  await scheduleUnload(changed.some(([k]) => k === 'unloadAfter'));
  await scheduleAutoBackup();
  return changed.length;
}

// Ordnet beim Zusammenführen jedem importierten Workspace einen vorhandenen zu, über die ID,
// sonst den Namen, jeden höchstens einmal. Ergänzt werden nur Tabs, deren URL dort (so oft) fehlt.
function planImport(data, all, mode = 'merge') {
  const byId = new Map(all.list.map((x) => [x.ws.id, x]));
  const used = new Set();
  const match = data.workspaces.map((imp) => {
    const t = imp.id && byId.get(imp.id);
    if (!t) return null;
    used.add(t.ws.id);
    return { target: t, by: 'id' };
  });
  data.workspaces.forEach((imp, i) => {
    if (match[i]) return;
    const t = all.list.find((x) => !used.has(x.ws.id) && x.ws.name.trim() === imp.name);
    if (!t) return;
    used.add(t.ws.id);
    match[i] = { target: t, by: 'name' };
  });
  return {
    merge: data.workspaces.map((imp, i) => ({
      imp,
      target: match[i]?.target || null,
      by: match[i]?.by || null,
      add: match[i] ? missingIn(imp.tabs, match[i].target.entries) : imp.tabs,
    })),
    pinnedAdd: pinnedToAdd(data.pinned, all, mode),
  };
}

// Angeheftete Tabs, die der Import ergänzt: Adressen, die die Datei öfter enthält, als der
// Export sie zählt, im ersten Fenster bis zur Zahl in der Datei. Beim Ersetzen verschwinden die
// gescheiterten mit ihren alten Workspaces.
function pinnedToAdd(list, all, mode) {
  const failed = mode === 'replace' ? [] : all.pinnedFailed;
  const missing = new Set(missingIn(list, [...all.pinnedOpen, ...failed]).map((e) => e.url));
  return missingIn(list.filter((e) => missing.has(e.url)), [...all.pinnedFirst, ...failed]);
}

// Beim Ersetzen übernimmt ein Workspace der Datei ein offenes Fenster (Hauptfenster oder
// Ablage), statt dessen Tabs neu anzulegen, wenn alle Tabs darin zu ihm gehören und mehr als
// die Hälfte seiner sind: Sie behalten ihren Verlauf (#156, #248). Neue Tab-Seiten zählen nicht.
// Ergebnis: Index in der Datei → Fenster, nach den meisten Treffern vergeben.
function planAdopt(data, wins) {
  const pairs = [];
  for (const win of wins) {
    const have = movableTabsOf(win).filter((t) => !isNewTab(t)).map((t) => ({ url: urlOf(t) }));
    if (!have.length) continue;
    data.workspaces.forEach((imp, i) => {
      const want = imp.tabs.filter((e) => !isNewTab(e));
      if (have.length * 2 > want.length && !missingIn(have, want).length) pairs.push({ win, i, hits: have.length });
    });
  }
  return pairUp(
    pairs.sort((a, b) => b.hits - a.hits),
    (p) => p.i,
    (p) => p.win,
  );
}

// Fenster, die übernommen werden können: Hauptfenster und Ablagen
const adoptable = (all) => [...all.mains, ...all.stashes];

// Minimierte Hauptfenster, die beim Ersetzen verschwinden (Fenster → Art): Ein übernommenes wird
// wieder Ablage ('stash'), eine alte leere Ablage (nur neue Tab-Seiten) geschlossen ('close').
// Beides nur, wenn ein Hauptfenster mit seinen angehefteten Tabs bleibt (#265, #380); sonst
// bleibt zuerst das mit den meisten angehefteten Tabs, dann ein übernommenes.
function planGone(all, adopt) {
  const adopted = new Set(adopt.values());
  const pins = (w) => w.tabs.filter((t) => t.pinned).map((t) => ({ url: urlOf(t) }));
  const kind = (w) => (w.state !== 'minimized' ? null : adopted.has(w) ? 'stash' : movableTabsOf(w).every(isNewTab) ? 'close' : null);
  const stays = all.mains.filter((w) => !kind(w));
  const gone = new Map();
  const candidates = all.mains.filter(kind).sort((a, b) => pins(b).length - pins(a).length || adopted.has(b) - adopted.has(a));
  for (const w of candidates) {
    if (stays.some((m) => !missingIn(pins(w), pins(m)).length)) gone.set(w, kind(w));
    else stays.push(w);
  }
  return gone;
}

// Ein übernommenes Fenster, das danach den Workspace zeigt: weder Ablage noch wird es eine
const showsAdopted = (win, gone) => !gone.has(win) && !win.tabs.some(isStashTab);

// Tabs, die beim Ersetzen in übernommenen Fenstern offen bleiben (zählt wie collectAll)
const keptIn = (adopt) => [...adopt.values()].reduce((n, w) => n + movableTabsOf(w).filter(urlOf).length, 0);

// Ordnet jeder Gruppe der Datei die Gruppe im Fenster mit den meisten ihrer Adressen zu, bei
// Gleichstand die mit den meisten gleichen Angaben (Titel und Farbe doppelt), jede einmal.
// Ergebnis: Gruppenschlüssel der Datei → Gruppen-ID.
function matchGroups(entries, tabs, groups) {
  const want = groupBy(entries, (e) => e.g || null);
  const have = groupBy(tabs, (t) => (t.groupId >= 0 ? t.groupId : null), (t) => ({ url: urlOf(t) }));
  const pairs = [];
  const same = (e, g) => {
    const p = groupProps(e);
    return g ? 2 * (g.title === p.title) + 2 * (g.color === p.color) + (g.collapsed === p.collapsed) : 0;
  };
  for (const [g, list] of want) {
    for (const [id, live] of have) pairs.push({ g, id, hits: list.length - missingIn(list, live).length, same: same(list[0], groups.get(id)) });
  }
  return pairUp(
    pairs.filter((p) => p.hits).sort((a, b) => b.hits - a.hits || b.same - a.same),
    (p) => p.g,
    (p) => p.id,
  );
}

// Ordnet die Einträge der Datei offenen Tabs zu, jeden einmal: zuerst nach URL in der
// zugeordneten Gruppe (matchGroups), dann nur nach URL. Ergebnis: je Eintrag Tab oder null.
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

// Liegen die Tabs (tabs[k] zu entries[k]) schon in Reihenfolge und Gruppen der Datei? all: alle des Fensters
function sameLayout(entries, tabs, all) {
  const key = new Map(); // Gruppe der Datei → Gruppe im Fenster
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

// Bringt die offenen Tabs eines übernommenen Fensters in Reihenfolge und Gruppen der Datei, ohne
// einen neu anzulegen (#230, #231): Stimmen sie schon, bekommen die Gruppen nur ihre Angaben,
// sonst werden sie aufgehoben (#218), umgestellt und neu gruppiert. Ergebnis: Einträge ohne Tab.
async function arrangeAdopted(entries, win) {
  const windowId = win.id;
  const all = movableTabsOf({ tabs: (await chrome.tabs.query({ windowId }).catch(() => null)) || win.tabs });
  const groups = new Map((await chrome.tabGroups.query({ windowId }).catch(() => [])).map((g) => [g.id, g]));
  const match = matchTabs(entries, all, groups);
  const pairs = entries.map((e, i) => ({ e, t: match[i] })).filter((p) => p.t);
  const warn = (err) => console.warn('[workspaces] übernommenes Fenster nicht angeordnet', err);
  if (sameLayout(pairs.map((p) => p.e), pairs.map((p) => p.t), all)) {
    const done = new Set();
    for (const { e, t } of pairs) {
      if (!e.g || done.has(t.groupId)) continue;
      done.add(t.groupId);
      const want = groupProps(e);
      const g = groups.get(t.groupId);
      if (!g || Object.keys(want).some((k) => g[k] !== want[k])) await whenIdle(() => chrome.tabGroups.update(t.groupId, want)).catch(warn);
    }
  } else {
    // Scheitert das Umsortieren, entstehen die Gruppen der Datei trotzdem
    try {
      const grouped = all.filter((t) => t.groupId >= 0).map((t) => t.id);
      if (grouped.length) await whenIdle(() => chrome.tabs.ungroup(grouped));
      if (pairs.length) await whenIdle(() => chrome.tabs.move(pairs.map((p) => p.t.id), { index: all[0]?.index ?? 0 }));
    } catch (err) {
      warn(err);
    }
    for (const members of groupBy(pairs, (p) => p.e.g || null).values()) await groupEntry(members.map((m) => m.t.id), windowId, members[0].e).catch(warn);
  }
  return entries.filter((e, i) => !match[i]);
}

// Macht die übernommenen Fenster zu Fenstern der neuen Workspaces (ids wie data.workspaces): Eine
// Ablage bleibt Ablage (#248), ein Fenster aus gone wird eine, jedes andere zeigt den Workspace.
// Fehlende Tabs legt danach feedLater an (#184, #234).
async function adoptWindows(data, ids, adopt, gone, stamp) {
  const s = await sess();
  for (const [i, win] of adopt) {
    const id = ids[i];
    const imp = data.workspaces[i];
    delete s.prevWs[win.id];
    const st = win.tabs.find(isStashTab);
    if (st) {
      delete s.windowWs[win.id];
      await saveSess(s);
      await chrome.tabs.update(st.id, { url: `${urlOf(st).split('#')[0]}#${id}` });
      await rememberStashWin(win.id, id, tabIdsOf(win));
    } else if (gone.has(win)) {
      delete s.windowWs[win.id];
      await saveSess(s);
      await moving(() => chrome.tabs.create({ windowId: win.id, url: `${STASH_PAGE}#${id}`, index: 0, active: true }));
      await rememberStashWin(win.id, id, tabIdsOf(win));
    } else {
      s.windowWs[win.id] = id;
      await saveSess(s);
    }
    const add = await moving(() => arrangeAdopted(imp.tabs, win));
    if (!add.length) continue;
    await keepLater(id, importEntries(add, stamp, { from: imp.tabs, join: true }), 'saved');
  }
}

// Der Stand, den exportAll() nach dem Import liefern würde: Vorschau und Import prüfen damit vorab
// alle Grenzen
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
    let target = data.workspaces.findIndex((_, i) => !shown.includes(i));
    if (target < 0) target = 0;
    const adopted = new Set(adopt.values());
    const extraWins = all.mains.filter((w) => !adopted.has(w) && !gone.has(w)).length;
    list = data.workspaces.map((imp, i) => {
      const entries = [...importEntries(imp.tabs, 'i0')];
      const win = adopt.get(i);
      if (win) {
        const winTabs = movableTabsOf(win).map((t) => serTab(t, all.groups)).filter(keep);
        entries.push(...tagGroups(missingIn(winTabs, imp.tabs), 'k'));
      }
      if (i === target && extraWins > 0) {
        const blanks = shown.includes(target) || !imp.tabs.length ? extraWins : extraWins - 1;
        for (let k = 0; k < blanks; k++) entries.push({ url: 'chrome://newtab/', title: '' });
      }
      return { ws: { id: nextId(imp), name: imp.name, color: imp.color, emoji: imp.emoji }, entries };
    });
  } else {
    const byTarget = new Map(plan.merge.filter((m) => m.target).map((m) => [m.target.ws.id, m]));
    list = all.list.map((x) => {
      const m = byTarget.get(x.ws.id);
      const entries = m?.add.length
        ? [...x.entries, ...importEntries(m.add, 'i0', { from: m.imp.tabs, existing: x.entries })]
        : x.entries;
      return { ws: x.ws, entries };
    });
    for (const m of plan.merge) {
      if (m.target) continue;
      list.push({
        ws: { id: nextId(m.imp), name: m.imp.name, color: m.imp.color, emoji: m.imp.emoji },
        entries: importEntries(m.imp.tabs, 'i0'),
      });
    }
  }
  const basePinned = (mode === 'replace' ? all.pinnedOpen : all.pinned).filter(keep);
  const pinned = [...basePinned, ...missingIn(data.pinned, basePinned)];
  return buildExchange(list, pinned, extOrigin, { ...settings, ...data.settings });
}

// In Inkognito gibt es keine automatische Sicherung (getAutoBackup): Die Einstellung aus der
// Datei weder als Änderung nennen noch übernehmen
function noAutoBackupInIncognito(data) {
  if (INCOGNITO) delete data.settings.autoBackup;
}

// Prüft die Datei und beschreibt, was Zusammenführen bzw. Ersetzen ändern würde.
async function previewImport(text) {
  const extOrigin = chrome.runtime.getURL('');
  const data = parseExchange(text, extOrigin);
  noAutoBackupInIncognito(data);
  await resumeSwitch();
  const all = await collectAll();
  const plan = planImport(data, all);
  const adopt = planAdopt(data, adoptable(all));
  const now = await getSettings();
  return {
    exported: data.exported,
    settings: Object.entries(data.settings).map(([key, value]) => ({ key, value, changed: now[key] !== value })),
    keep: keptIn(adopt),
    pinned: data.pinned.length,
    pinnedAdd: plan.pinnedAdd.length,
    mergeError: exchangeLimitError(projectImport(data, all, plan, 'merge', now, extOrigin)),
    replaceError: exchangeLimitError(projectImport(data, all, plan, 'replace', now, extOrigin, adopt)),
    workspaces: plan.merge.map(({ imp, target, by, add }) => ({
      name: imp.name,
      color: imp.color,
      emoji: imp.emoji,
      tabs: imp.tabs.length,
      groups: imp.groups,
      target: target && { name: target.ws.name, by },
      add: add.length,
    })),
    current: all.list.map((x) => ({ name: x.ws.name, open: x.open, failed: x.failed })),
  };
}

// Macht die Gruppenschlüssel eines Imports eindeutig. Liegt ein Geschwister aus allen Tabs der
// Datei (from) in der Sicherung (existing) in einer Gruppe gleichen Namens und gleicher Farbe,
// gilt deren Schlüssel. join: die URLs der Geschwister merken (gs) für recreate(…, join).
function importEntries(tabs, stamp, { from = tabs, existing = [], join = false } = {}) {
  const gs = groupBy(from, (e) => e.g || null, (e) => e.url);
  const key = new Map(); // Importgruppe → Schlüssel; jeder vorhandene Schlüssel nur einmal
  const taken = new Set();
  return tabs.map((e) => {
    if (!e.g) return e;
    const sib = gs.get(e.g);
    if (!key.has(e.g)) {
      const same = existing.find((x) => x.g && !taken.has(x.g) && x.gt === e.gt && x.gc === e.gc && sib.includes(x.url));
      if (same) taken.add(same.g);
      key.set(e.g, same ? same.g : `${stamp}:${e.g}`);
    }
    const r = { ...e, g: key.get(e.g) };
    if (join) r.gs = sib;
    return r;
  });
}

// Übernimmt eine vorher vollständig geprüfte Export-Datei samt Einstellungen. 'merge' legt
// fehlende Workspaces an und ergänzt vorhandene; 'replace' (nur bestätigt) legt alle neu an und
// löscht danach die bisherigen samt Tabs.
async function importExchange(text, mode, confirmed) {
  const extOrigin = chrome.runtime.getURL('');
  const data = parseExchange(text, extOrigin);
  noAutoBackupInIncognito(data);
  if (mode !== 'merge' && mode !== 'replace') throw new Error(tr('importModeUnknown'));
  if (mode === 'replace' && !confirmed) throw new Error(tr('importReplaceUnconfirmed'));
  await resumeSwitch();
  const all = await collectAll();
  const plan = planImport(data, all, mode);
  const adopt = mode === 'replace' ? planAdopt(data, adoptable(all)) : null;
  const limitErr = exchangeLimitError(projectImport(data, all, plan, mode, await getSettings(), extOrigin, adopt));
  if (limitErr) throw new Error(limitErr);
  const stamp = `i${Date.now().toString(36)}`;
  // Danach über alle Fenster stummschalten, auch wenn der Import scheitert
  setMuteHint(null);
  const cfg = await getConfig();
  const { backup, pinnedLater } = await getBackup();
  const nextPinned = [...pinnedLater, ...plan.pinnedAdd];
  const taken = new Set(cfg.workspaces.map((w) => w.id));
  const res = { created: 0, merged: 0, added: 0, skipped: 0, failed: 0, removed: 0, closed: 0, settings: 0 };
  const mergedLive = new Map();
  let adoptedIds = [];

  // Neuer Workspace, Tabs zunächst nur in der Sicherung, die ID der Datei wenn frei
  const addWs = (imp) => {
    let id = imp.id && !taken.has(imp.id) ? imp.id : newId();
    while (taken.has(id)) id = newId();
    taken.add(id);
    cfg.workspaces.push({ id, name: imp.name, color: imp.color, emoji: imp.emoji });
    backup[id] = { stash: importEntries(imp.tabs, stamp), shown: [] };
    res.created++;
    res.added += imp.tabs.length;
    return id;
  };

  if (mode === 'replace') {
    const oldIds = cfg.workspaces.map((w) => w.id);
    const ids = data.workspaces.map(addWs);
    adoptedIds = [...adopt.keys()].map((i) => ids[i]);
    await setLocal({ backup, workspaces: cfg.workspaces, ...(plan.pinnedAdd.length ? { pinnedLater: nextPinned } : {}) });
    await buildMenus();
    // Für „Rückgängig“ gilt bei übernommenen Fenstern der Stand des alten Workspace von vorher (#342, #385)
    const s = await sess();
    const adoptedWins = new Set([...adopt.values()].map((w) => w.id));
    const saved = new Map();
    for (const id of oldIds) {
      const { sw, showing } = windowsOf(id, s, all.stash, all.mains);
      if (showing.some((w) => adoptedWins.has(w.id)) || (sw && adoptedWins.has(sw.id))) saved.set(id, backupOf(sw, showing, all.groups, s.lastTab[id], backup[id]));
    }
    const gone = planGone(all, adopt);
    await adoptWindows(data, ids, adopt, gone, stamp);
    // Die übrigen Fenster wechseln zu einem neuen Workspace, den noch keines zeigt
    const shown = [...adopt].filter(([, w]) => showsAdopted(w, gone)).map(([i]) => ids[i]);
    const target = ids.find((id) => !shown.includes(id)) ?? ids[0];
    const taken = [...adopt.values()];
    // Die neuen Tab-Seiten alter leerer Ablagen zählen nicht als geschlossene Tabs
    let blanks = 0;
    for (const w of all.mains) {
      if (taken.includes(w)) continue;
      if (gone.has(w)) {
        blanks += movableTabsOf(w).length;
        const s = await sess();
        delete s.windowWs[w.id];
        delete s.prevWs[w.id];
        await saveSess(s);
        await chrome.windows.remove(w.id).catch(() => {});
      } else {
        await switchTo(w.id, target);
      }
    }
    // Alle alten Workspaces lassen sich gemeinsam zurückholen
    await deleteWorkspaces(oldIds, saved);
    await chrome.storage.local.set({ lastWs: shown[0] ?? target });
    res.removed = oldIds.length;
    res.kept = keptIn(adopt);
    res.closed = all.list.reduce((n, x) => n + x.open, 0) - res.kept - blanks;
  } else {
    for (const m of plan.merge) {
      if (!m.target) {
        addWs(m.imp);
        continue;
      }
      res.skipped += m.imp.tabs.length - m.add.length;
      if (!m.add.length) continue;
      res.merged++;
      const b = (backup[m.target.ws.id] ??= { stash: [], shown: [] });
      const existing = savedOf(b);
      // Mit Fenster: in later vormerken, feedLater() legt sie abgesichert nach (#234)
      if (m.target.live) {
        b.later = [...(b.later || []), ...importEntries(m.add, stamp, { from: m.imp.tabs, existing, join: true })];
        mergedLive.set(m.target.ws.id, m.add.length);
      } else {
        b.stash = [...(b.stash || []), ...importEntries(m.add, stamp, { from: m.imp.tabs, existing })];
      }
      res.added += m.add.length;
    }
    await setLocal({ backup, workspaces: cfg.workspaces, ...(plan.pinnedAdd.length ? { pinnedLater: nextPinned } : {}) });
    await buildMenus();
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
  res.pinned = plan.pinnedAdd.length - pinnedFailed;
  res.failed += pinnedFailed;
  res.pinnedSkipped = data.pinned.length - plan.pinnedAdd.length;
  return res;
}
