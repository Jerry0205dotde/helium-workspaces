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

// „Workspace n“ mit der kleinsten Nummer ab 2, die noch kein Workspace als Namen hat. Die Anzahl
// plus eins wäre nach einem Löschen schon vergeben, und Zusammenführen beim Import vereinigt
// Workspaces mit gleichem Namen (#387)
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
  if (typeof patch.key === 'string') {
    const key = wsKey(patch.key);
    // Eine schon vergebene Taste wandert hierher
    for (const w of cfg.workspaces) if (w === ws || w.key === key) delete w.key;
    if (key) ws.key = key;
  }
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

// Ein gelöschter Workspace bleibt samt seinen Tabs in 'deleted' (storage.local), bis zum
// nächsten Löschen, bis „Rückgängig“ oder bis zum Browserstart.
async function deleteWs(id) {
  await deleteWorkspaces([id]);
}

// Löscht mehrere Workspaces in einem Zug, beim Ersetzen per Import alle alten: 'deleted' sammelt
// sie, damit sich der ganze Vorgang zurücknehmen lässt. Sicherung, Liste und Menüs werden nur
// einmal geschrieben, nicht für jeden Workspace (#303). Einer bleibt immer übrig.
// saved: Sicherung je Workspace, die statt seiner Ablage gilt. Beim Ersetzen zeigt ein
// übernommenes Hauptfenster schon einen neuen Workspace; die Tabs des alten stehen dann
// nur in seinem Stand von vor der Übernahme, nicht in der übrig gebliebenen Ablage (#342).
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

  // Fenster, die einen davon zeigen, vorher wegwechseln
  // Mehrere Wechsel, danach schließen Ablagen: Stummschalten über alle Fenster, auch bei Abbruch
  setMuteHint(null);
  const s = await sess();
  for (const [winId, ws] of Object.entries(s.windowWs)) {
    if (gone.has(ws)) await switchTo(Number(winId), fallbackOf(ws));
  }
  const { stash } = await scan();
  const { backup } = await getBackup();
  // Die Sicherung kann den Ablagen bis zu zwei Sekunden hinterherhinken: ihren Stand vor dem
  // Schließen sichern. Nicht wiederhergestellte Einträge bleiben dabei erhalten.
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
    // Bis die Ablage geschlossen ist, stehen ihre Gruppen in 'pendingDelete'. Bricht das
    // Löschen dazwischen ab, legt resumeDelete sie wieder an (#271).
    const regroup = await ungroupAll(w, (groups) => chrome.storage.local.set({ pendingDelete: { windowId: w.id, groups } }));
    try {
      // Nur ein schon geschlossenes Fenster gilt als Erfolg. Bliebe die Ablage offen, holte
      // der nächste Abgleich sie als Workspace „Wiederhergestellt“ zurück.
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

// Wurde das Löschen nach dem Aufheben der Gruppen abgebrochen und steht die Ablage noch,
// bekommt sie ihre Gruppen zurück. Der Workspace bleibt dann, wie er war.
async function resumeDelete() {
  const { pendingDelete: p } = await chrome.storage.local.get('pendingDelete');
  if (!p) return false;
  const w = (await chrome.windows.getAll({ populate: true })).find((x) => x.id === p.windowId);
  if (w) {
    console.info('[workspaces] lege Gruppen nach abgebrochenem Löschen wieder an');
    const here = new Set(w.tabs.map((t) => t.id));
    await regroup(w.id, p.groups.map((g) => ({ ...g, tabIds: g.tabIds.filter((id) => here.has(id)) })));
  }
  await chrome.storage.local.remove('pendingDelete');
  // Solange der Vermerk stand, hat snapshot() nichts gesichert: Der Abgleich holt es nach
  return true;
}

// Holt die zuletzt gelöschten Workspaces an ihren alten Platz zurück. Ihre Tabs stehen in
// der Sicherung und öffnen sich beim Wechseln dorthin. Ergibt die ID des ersten.
// Ein Eintrag mit closed stammt vom Schließen eines von mehreren Fenstern (keepClosedWs): Sein
// Workspace besteht noch und bekommt nur seine Tabs zurück, solange er leer ist. Seine leere
// Ablage geht dafür zu, die Tabs stehen dann wie bei einem gelöschten in der Sicherung.
async function undoDelete() {
  const { deleted } = await chrome.storage.local.get('deleted');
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
      const failed = backup[d.ws.id]?.failed || [];
      list[i] = { ...list[i], entries: [...tagGroups(savedOf(d.backup), 'a'), ...tagGroups(failed.filter((e) => !e.p), 'f')] };
    }
    for (const d of adding) {
      const b = d.backup || {};
      const failed = b.failed || [];
      const entries = [...tagGroups(savedOf(b), 'a'), ...tagGroups(failed.filter((e) => !e.p), 'f')];
      list.splice(Math.min(d.index, list.length), 0, { ws: d.ws, entries });
      pinnedFailed.push(...failed.filter((e) => e.p && e.url));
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
  // Rückwärts: Jeder Eintrag kennt seinen Platz in der Liste, wie sie vor ihm aussah.
  // Gibt es den Workspace noch (Löschen abgebrochen), bleibt er, wie er ist.
  for (const d of adding) {
    // Seine Taste kann seitdem ein anderer haben
    if (d.ws.key && cfg.workspaces.some((w) => w.key === d.ws.key)) delete d.ws.key;
    cfg.workspaces.splice(Math.min(d.index, cfg.workspaces.length), 0, d.ws);
    backup[d.ws.id] = d.backup;
    first = d.ws.id;
  }
  await setLocal({ backup });
  if (adding.length) await saveWorkspaces(cfg.workspaces);
  await chrome.storage.local.remove('deleted');
  return first;
}

// Ob „Rückgängig“ die Tabs eines geschlossenen Fensters noch zurückholen kann: Sein Workspace
// besteht noch und ist leer, kein Fenster zeigt ihn, und seine Ablage hat keine Tabs. Hat etwa
// Strg+Shift+T das Fenster samt Workspace zurückgeholt, gibt es nichts mehr zurückzunehmen.
function closedUndoable(d, cfg, s, stash, mains, backup) {
  if (!cfg.workspaces.some((w) => w.id === d.ws.id)) return false;
  const { sw, showing } = windowsOf(d.ws.id, s, stash, mains);
  return !showing.length && !(sw && stashTabsOf(sw).length) && !savedOf(backup[d.ws.id]).length;
}

// Die Einträge in 'deleted', die „Rückgängig“ noch zurückholt
function undoable(deleted, cfg, s, stash, mains, backup) {
  return (deleted || []).filter((d) => !d.closed || closedUndoable(d, cfg, s, stash, mains, backup));
}

// Ein Fenster von mehreren wurde geschlossen, und kein anderes zeigt seinen Workspace: Dessen
// Tabs sind bewusst weg. Hat seine Ablage keine Tabs, ist der Workspace danach leer. Ihr Stand
// kommt dann wie beim Löschen in 'deleted', damit „Rückgängig“ im Popup sie bis zum Browserstart
// zurückholt (#395). Vor snapshot() aufrufen: img ist das Abbild des Fensters, sonst gilt die
// Sicherung von vor dem Schließen. Neue Tab-Seiten allein lohnen kein Rückgängig, ebenso wenig
// ein Workspace, dessen Ablage noch zurückgestellte Tabs (later) nachgelegt bekommt. Ein älterer
// Eintrag dieses Workspace gilt dann nicht mehr, sonst holte „Rückgängig“ einen überholten Stand zurück.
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

// Verwirft den Eintrag eines geschlossenen Fensters in 'deleted', wenn er zu einem dieser
// Workspaces gehört, etwa weil Strg+Shift+T das Fenster zurückgeholt hat
async function forgetClosedWs(wsIds) {
  const { deleted } = await chrome.storage.local.get('deleted');
  if (deleted?.some((d) => d.closed && wsIds.includes(d.ws.id))) await chrome.storage.local.remove('deleted');
}

async function clearBackup(wsId, keepLater = false) {
  const { backup } = await getBackup();
  // Fehlgeschlagene Einträge waren nie in einem Fenster und bleiben für einen erneuten
  // Versuch. Zurückgestellte gehen mit den Tabs, hinter denen sie angelegt worden wären.
  // Mit keepLater bleiben sie: Dort ist nicht zu erkennen, ob es die Tabs davor je gab.
  const { failed, later } = backup[wsId] || {};
  backup[wsId] = { stash: [], shown: [], ...(failed?.length ? { failed } : {}), ...(keepLater && later?.length ? { later } : {}) };
  await setLocal({ backup });
}
