// Hintergrundlogik: Tabs aus der Sicherung neu anlegen, fehlgeschlagene aufbewahren und
// erneut versuchen, nach dem Browserstart verlorene Tabs ergänzen

// Eintrag für failed: Gruppenmitglieder merken sich die URLs ihrer Geschwister in list
// (siehe recreate), damit ein erneuter Versuch sie wieder der Gruppe zuordnet.
function failedEntry(e, list) {
  if (!e.g) return e;
  const gs = list.filter((o) => o !== e && o.g === e.g).map((o) => o.url);
  return { ...e, gs: [...new Set([...(e.gs || []), ...gs])] };
}

// Die beiden Wege, gesicherte Tabs anzulegen (recreate und repairFromBackup), teilen sich
// diese Helfer, damit Verbesserungen beide erreichen.

// Legt den Tab zu Eintrag e an (props: windowId, index, pinned). Scheitert das, kommt e
// nach failed, nicht angeheftet samt den URLs seiner Geschwister aus list, und es gibt null.
async function openEntry(e, props, list, failed) {
  try {
    return await openTab({ ...props, url: e.url });
  } catch (err) {
    console.warn('[workspaces] Tab nicht wiederherstellbar:', e.url, err);
    failed.push(props.pinned ? e : failedEntry(e, list));
    return null;
  }
}

// Fasst Tabs in der gesicherten Gruppe von e zusammen: in der offenen Gruppe groupId oder,
// ohne sie, in einer neuen mit Titel, Farbe und Einklappen aus e. Gibt die Gruppen-ID zurück.
async function groupEntry(tabIds, windowId, e, groupId = null) {
  if (groupId !== null) return whenIdle(() => chrome.tabs.group({ groupId, tabIds }));
  const gid = await whenIdle(() => chrome.tabs.group({ tabIds, createProperties: { windowId } }));
  await whenIdle(() => chrome.tabGroups.update(gid, groupProps(e)));
  return gid;
}

// Tabs, vor denen zurückgestellte Einträge (at) angelegt werden (#383). Nur in
// storage.session: Nach einem Browserstart vergibt Chromium die IDs neu.
async function addAnchor(tabId) {
  const { laterAnchors = [] } = await chrome.storage.session.get('laterAnchors');
  if (!laterAnchors.includes(tabId)) await chrome.storage.session.set({ laterAnchors: [...laterAnchors, tabId].slice(-20) });
}

// { index } für den Tab zu Eintrag e: die Stelle seines gemerkten Tabs (at), wenn der noch
// nicht angeheftet in windowId liegt, sonst {} (hinten anhängen)
async function anchorIndex(e, windowId, anchors) {
  if (!e.at || !anchors.includes(e.at)) return {};
  const t = await chrome.tabs.get(e.at).catch(() => null);
  return t && t.windowId === windowId && !t.pinned ? { index: t.index } : {};
}

// Legt gesicherte Tabs neu an (nur nötig, wenn ihr Fenster nicht mehr existiert).
// Gibt die neuen Tab-IDs und die Einträge zurück, die nicht angelegt werden konnten.
// Lässt sich eine Gruppe nicht anlegen, werden ihre Tabs wieder geschlossen und
// zählen samt Gruppenangaben als fehlgeschlagen, damit ein erneuter Versuch sie
// wieder als Gruppe anlegt. Fehlgeschlagene Gruppenmitglieder merken sich die URLs
// ihrer Geschwister (gs), denn Gruppen-IDs ändern sich bei jeder Wiederherstellung
// und jedem Browserstart. Mit join treten sie beim erneuten Versuch der Gruppe bei,
// in der ein Geschwister-Tab liegt (das Fenster zeigt dann nur diesen Workspace).
// have sind Tabs, die ein abgebrochener Aufruf für die ersten Einträge schon angelegt
// hat: Sie werden nicht noch einmal angelegt, aber mit dem Rest gruppiert. gone sind die
// Indizes der Einträge in list, die dabei gescheitert sind: Sie bekommen keinen Tab aus
// have und kommen nach failed. Scheitert ein Eintrag, erfährt onFail Index und Eintrag (#148),
// legt recreate einen Tab an, erfährt onOpen Index und Tab (#186).
// Nicht angeheftete Tabs werden nach dem ersten Laden entladen, solange sie nicht aktiv sind.
// Laden schon LOAD_AT_ONCE von ihnen, legt recreate keine weiteren an (mindestens aber
// einen): Die übrigen Einträge kommen nach later, samt den URLs ihrer Geschwister wie bei
// failed. Der Aufrufer bewahrt sie mit keepLater auf, feedLater legt sie nach und nach an.
// active: der Tab zum zuletzt aktiven Eintrag (a: true), sofern er angelegt ist (#351).
// Beim Aufbau aus der Sicherung (ohne join) kommt dieser Eintrag nie nach later, sondern
// belegt einen der LOAD_AT_ONCE Plätze, auch hinter schon zurückgestellten Einträgen (#383).
// Die zurückgestellten davor merken sich seinen Tab (at), feedLater legt sie vor ihm an.
async function recreate(list, windowId, pinned = false, join = false, have = [], gone = [], onFail = null, onOpen = null) {
  const ids = [];
  const failed = [];
  const later = [];
  let active = null; // Tab zum Eintrag mit a: true (#351)
  const groups = new Map();
  const used = new Set(); // in diesem Aufruf belegte Gruppen gehören zu einer anderen Sicherung
  const ai = pinned || join ? -1 : list.findIndex((e, i) => e.a && e.url && !gone.includes(i));
  // Ein abgebrochener Aufruf legt den aktiven Eintrag außer der Reihe an, sein Tab steht dann
  // als letzter in have. Passt dessen Adresse zum aktiven Eintrag, aber nicht zu dem, den er
  // der Reihe nach bekäme, gehört er dem aktiven.
  let haveActive = null;
  if (ai >= 0 && have.length) {
    const before = list.slice(0, ai).filter((e, i) => e.url && !gone.includes(i));
    const last = have.at(-1);
    if (have.length <= before.length && urlOf(last) === list[ai].url && urlOf(last) !== before[have.length - 1].url) {
      haveActive = last;
      have = have.slice(0, -1);
    }
  }
  // Nur beim Nachlegen und erneuten Versuch (join) vor den gemerkten Tab
  const anchors = join && list.some((e) => e.at) ? (await chrome.storage.session.get('laterAnchors')).laterAnchors || [] : [];
  let n = 0;
  // Wie viele aus der Sicherung angelegte Tabs laden: einmal gefragt, danach mitgezählt, statt
  // in jeder Runde alle ladenden Tabs abzufragen (#389)
  let loading = null;
  for (const [i, e] of list.entries()) {
    if (!e.url) continue;
    if (gone.includes(i)) {
      failed.push(pinned ? e : failedEntry(e, list));
      continue;
    }
    let t = i === ai && haveActive ? haveActive : have[n];
    // Vor dem aktiven Eintrag bleibt ihm ein Platz frei
    const free = i < ai ? LOAD_AT_ONCE - 1 : LOAD_AT_ONCE;
    if (!t && !pinned && i !== ai && (later.length || (ids.length && (loading ??= (await restoredLoading()).n) >= free))) {
      later.push(failedEntry(e, list));
      continue;
    }
    n++;
    if (!t) {
      t = await openEntry(e, { windowId, pinned, ...(await anchorIndex(e, windowId, anchors)) }, list, failed);
      if (!t) {
        await onFail?.(i, e);
        continue;
      }
      await onOpen?.(i, t);
    }
    if (i === ai && later.length) {
      for (const [k, x] of later.entries()) later[k] = { ...x, at: t.id };
      await addAnchor(t.id);
    }
    ids.push(t.id);
    if (e.a) active ??= t.id;
    // Ein Tab, der neu auf die Liste kommt, lädt noch und zählt ab jetzt mit
    if (!pinned && (await unloadLaterNote(t.id)) && loading !== null) loading++;
    if (e.g && !pinned) {
      if (!groups.has(e.g)) groups.set(e.g, []);
      groups.get(e.g).push({ id: t.id, e, i });
    }
  }
  // Ein Speichern von unloadLater für alle Tabs der Welle
  if (!pinned && ids.length) await unloadLaterSave();
  for (const members of groups.values()) {
    const { e } = members[0];
    const props = groupProps(e);
    const tabIds = members.map((m) => m.id);
    try {
      let same = null;
      const gs = new Set(members.flatMap((m) => m.e.gs || []));
      if (join && gs.size) {
        for (const t of await chrome.tabs.query({ windowId })) {
          if (t.groupId < 0 || used.has(t.groupId) || !gs.has(urlOf(t))) continue;
          const g = await chrome.tabGroups.get(t.groupId);
          if (g.title === props.title && g.color === props.color) {
            same = g;
            break;
          }
        }
      }
      used.add(await groupEntry(tabIds, windowId, e, same?.id ?? null));
    } catch (err) {
      console.warn('[workspaces] Gruppe nicht wiederherstellbar', err);
      for (const m of members) {
        try {
          await chrome.tabs.remove(m.id);
          ids.splice(ids.indexOf(m.id), 1);
          failed.push(failedEntry(m.e, list));
          await onFail?.(m.i, m.e);
        } catch {
          // Tab bleibt ohne Gruppe erhalten
        }
      }
    }
  }
  return { ids, failed, later, active: ids.includes(active) ? active : null };
}

// Fehlgeschlagene angeheftete Tabs kennzeichnet p
const asPinned = (failed) => failed.map((e) => ({ ...e, p: true }));

// Bewahrt fehlgeschlagene Einträge getrennt von shown/stash auf, damit snapshot()
// sie nicht durch die lebenden Tabs ersetzt. Aus shown/stash (bzw. den angehefteten
// Tabs) werden sie entfernt, damit jeder Eintrag nur an einer Stelle steht.
async function keepFailed(wsId, failed) {
  if (!failed.length) return;
  const { backup, backupPinned } = await getBackup();
  const b = (backup[wsId] ??= { stash: [], shown: [] });
  for (const e of failed) {
    for (const arr of e.p ? [backupPinned] : [(b.shown ??= []), (b.stash ??= [])]) {
      const i = arr.findIndex((a) => a.url === e.url);
      if (i >= 0) {
        arr.splice(i, 1);
        break;
      }
    }
  }
  b.failed = [...(b.failed || []), ...failed];
  await setLocal({ backup, backupPinned });
}

// Bewahrt die von recreate zurückgestellten Einträge (later) in der Sicherung von wsId auf.
// Dort stehen sie hinter den anderen (savedOf) und überstehen wie failed jeden Snapshot,
// bis feedLater ihre Tabs anlegt. from sagt, woher die Liste für recreate kam:
// 'saved' – aus savedOf (die bisher zurückgestellten waren darin und werden ersetzt),
// 'shown' – aus den gezeigten (die neuen kommen vor die bisherigen), sonst von außerhalb
// der Sicherung (die neuen kommen dahinter). Aus der Sicherung stammende Einträge werden
// dort von hinten gestrichen, damit jeder Eintrag nur an einer Stelle steht.
async function keepLater(wsId, later, from = null) {
  if (!later.length && from !== 'saved') return;
  const { backup } = await getBackup();
  // Nichts zu ändern: nicht speichern, auch wenn die Speichergrenze voll ist (#290)
  if (!later.length && !backup[wsId]?.later?.length) return;
  const more = addLater(backup, wsId, later, from);
  await setLocal({ backup });
  if (more) feedSoon();
}

// Trägt later wie keepLater in backup ein, ohne zu speichern. Ergebnis: ob danach
// Einträge zurückgestellt sind.
function addLater(backup, wsId, later, from = null) {
  const b = (backup[wsId] ??= { stash: [], shown: [] });
  const old = b.later || [];
  // Von hinten durchsuchen: zurückgestellt wird das Ende der Liste. Nur der zuletzt aktive
  // Eintrag (a: true) kann dahinter angelegt sein (#383): Er ist nie gemeint.
  const pool = from === 'saved' ? [old, (b.stash ??= []), (b.shown ??= [])] : from === 'shown' ? [(b.shown ??= [])] : [];
  for (const e of [...later].reverse()) {
    for (const arr of pool) {
      const i = arr.findLastIndex((a) => a.url === e.url && !a.a === !e.a);
      if (i >= 0) {
        arr.splice(i, 1);
        break;
      }
    }
  }
  b.later = from === 'saved' ? later : from === 'shown' ? [...later, ...old] : [...old, ...later];
  if (!b.later.length) delete b.later;
  return !!b.later;
}

// Ein fertig geladener Tab macht einen Platz frei. Meist laden mehrere kurz nacheinander
// fertig: einmal nachlegen, für alle freien Plätze zugleich, statt je Tab samt Symbolen und
// voller Sicherung (#346). Kurz, damit freie Plätze nicht lange leer bleiben: Bei 30 Tabs in
// echtem Chromium hielten 300 ms (höchstens 2 s) den Aufbau um zwei Drittel auf, 100 ms
// (höchstens 500 ms) kaum, bei einem Drittel der Durchläufe
const scheduleFeed = () => debounce('feed', 100, feedLater, 500);

// Falls kein Tab fertig lädt und feedLater deshalb nicht anstößt
function feedSoon() {
  clearTimeout(feedTimer);
  feedTimer = setTimeout(() => serial(feedLater), LOAD_TIMEOUT);
}

// Legt zurückgestellte Tabs (keepLater, pinnedLater) an, solange weniger als LOAD_AT_ONCE aus
// der Sicherung angelegte Tabs laden: hinten im Fenster, das ihren Workspace zeigt, sonst in
// seiner Ablage, angeheftete im ersten Hauptfenster. Läuft, wenn ein solcher Tab fertig geladen
// hat, nach jedem Abgleich (also auch nach einem Neustart des Service Workers oder Neuladen der
// Erweiterung) und spätestens, wenn ein Tab zu lange lädt. Hat der Workspace kein Fenster mehr,
// bleiben die Einträge in der Sicherung und kommen beim nächsten Aufbau aus ihr mit.
let feedTimer = null;
async function feedLater() {
  clearTimeout(feedTimer);
  const failed = new Map();
  // Alle Vermerke in einem Zugriff je Speicher (#305). restoreStart setzt einen Aufbau nach
  // dem Start fort, resumeDelete kommt vor allem anderen
  const { local, session } = await getMarks();
  if (session.pendingSwitch || local.pendingSwitch || local.pendingStash || local.pendingMove) return { failed, pinnedFailed: 0 };
  if (session.pendingStart || local.pendingStart || local.pendingDelete) return { failed, pinnedFailed: 0 };
  // Nichts zurückgestellt, wie nach den meisten Abgleichen: ohne Blick auf die Fenster (#346)
  const { backup: before, pinnedLater: pinnedBefore } = await getBackup();
  if (!local.pendingFeed && !pinnedBefore.length && !Object.values(before).some((b) => b?.later?.length)) return { failed, pinnedFailed: 0 };
  const addFailed = (ws, n) => n && failed.set(ws, (failed.get(ws) || 0) + n);
  let pinnedFailed = 0;
  let changed = false;
  const resumed = await resumeFeed();
  if (resumed) {
    changed = true;
    if (resumed.pinned) pinnedFailed += resumed.failed;
    else addFailed(resumed.ws, resumed.failed);
  }
  // Einmal gelesen und an feedInto durchgereicht, statt je Workspace mehrmals (#389). Nur
  // resumeFeed hat sie seither geändert
  const { backup, pinnedLater } = resumed ? await getBackup() : { backup: before, pinnedLater: pinnedBefore };
  const todo = Object.keys(backup).filter((ws) => backup[ws].later?.length);
  const s = await sess();
  const { stash, mains } = await scan();
  let more = false;
  // Wie Wechsel und Verschieben (#345): Das Nachlegen läuft mit moving(…, true), und erst
  // snapshot() frischt das Abbild auf, statt dass moving() es nach jedem Nachlegen tut (#389)
  let saved = false;
  try {
    for (const ws of todo) {
      const { sw, showing } = windowsOf(ws, s, stash, mains);
      const win = showing[0] || sw;
      if (!win) continue;
      if ((await restoredLoading()).n >= LOAD_AT_ONCE) {
        more = true;
        break;
      }
      const r = await feedInto(ws, win.id, [], [], backup);
      if (r.more) more = true;
      addFailed(ws, r.failed);
      changed = true;
    }
    if (pinnedLater.length && mains.length) {
      pinnedFailed += (await feedPinned(mains[0].id, [], [], true)).failed;
      changed = true;
    }
    if (more) {
      const { wait } = await restoredLoading();
      feedTimer = setTimeout(() => serial(feedLater), wait === Infinity ? 0 : wait);
    }
    if (!changed) return { failed, pinnedFailed };
    await updateAllIcons();
    saved = await snapshot();
  } finally {
    movedSaved(saved);
  }
  await syncMute(); // moving() übergeht die Stummschaltung neuer Tabs in einer Ablage
  return { failed, pinnedFailed };
}

// Gescheiterte Einträge merken, damit resumeFeed die Tabs danach richtig zuordnet (#148)
async function noteFed(i, e) {
  const { pendingFeed: f } = await chrome.storage.local.get('pendingFeed');
  if (f) await chrome.storage.local.set({ pendingFeed: { ...f, failed: [...(f.failed || []), { i, url: e.url }] } });
}

// Legt zurückgestellte Tabs von ws im Fenster windowId an. Währenddessen steht in
// storage.local, welche Tabs schon vorher darin lagen ('pendingFeed'), damit resumeFeed
// nach einem Ende des Service Workers oder Neuladen der Erweiterung die schon angelegten
// erkennt; bis dahin sichert snapshot() nichts. have: die schon angelegten.
// backup: die Sicherung, wie feedLater sie gelesen hat; feedLater sichert danach selbst
// (moving(…, true)). Sie wird hier geändert und gespeichert.
async function feedInto(ws, windowId, have = [], gone = [], backup = null) {
  if (!have.length && !gone.length) {
    const known = (await chrome.tabs.query({ windowId })).map((t) => t.id);
    await chrome.storage.local.set({ pendingFeed: { ws, windowId, known } });
  }
  const fromFeed = !!backup;
  backup ??= (await getBackup()).backup;
  const list = backup[ws]?.later || [];
  const r = await moving(() => recreate(list, windowId, false, true, have, gone, noteFed).then(counted), fromFeed);
  if (fromFeed) await rememberFed(windowId, true);
  const b = backup[ws];
  if (b) {
    if (r.later.length) b.later = r.later;
    else delete b.later;
    if (r.failed.length) b.failed = [...(b.failed || []), ...r.failed];
    // Die neuen Tabs fehlen danach in later und stehen erst nach snapshot() in der Sicherung
    await markSnapshotDue();
    await setLocal({ backup, pendingFeed: null });
  }
  await chrome.storage.local.remove('pendingFeed');
  await noteStartFed(ws, r.ids);
  return { more: r.later.length > 0, failed: r.failed.length };
}

// Während moving() zählt tabs.onCreated eigene Tabs nicht als Änderung. Ohne andere Ereignisse
// (keine Gruppe, keine neue ID beim Entladen) hielte onWindowRemoved die Welle dann für
// gesichert. Ergebnis: r von recreate
function counted(r) {
  if (r.ids.length) scheduleSnapshot();
  return r;
}

// Nach moving(…, true) frischt erst snapshot() am Ende von feedLater das Abbild auf. Die
// nachgelegten Tabs sind dann schon nicht mehr zurückgestellt: Schließt das letzte Hauptfenster
// dazwischen, sicherte onWindowRemoved sein Abbild ohne sie. Deshalb kommt das Fenster vorher
// ins Abbild, wie in finishSwitch (#345), ohne alle Fenster abzufragen. groups: auch seine
// Gruppen abfragen (sonst behält es die bekannten); eine Ablage übergeht remember ohnehin
async function rememberFed(windowId, groups) {
  const [tabs, g] = await Promise.all([
    chrome.tabs.query({ windowId }).catch(() => []),
    groups ? chrome.tabGroups.query({ windowId }).catch(() => null) : null,
  ]);
  if (tabs.length) remember([{ id: windowId, incognito: INCOGNITO, tabs }], g);
}

// Legt vorgemerkte angeheftete Tabs (pinnedLater) im Fenster windowId an, abgesichert wie feedInto.
// thenSnapshot: aus feedLater, das danach selbst sichert (moving(…, true))
async function feedPinned(windowId, have = [], gone = [], thenSnapshot = false) {
  if (!have.length && !gone.length) {
    const known = (await chrome.tabs.query({ windowId })).map((t) => t.id);
    await chrome.storage.local.set({ pendingFeed: { pinned: true, windowId, known } });
  }
  const list = (await getBackup()).pinnedLater;
  const r = await moving(() => recreate(list, windowId, true, false, have, gone, noteFed).then(counted), thenSnapshot);
  if (thenSnapshot) await rememberFed(windowId, false);
  if (r.failed.length) {
    const { backup } = await getBackup();
    const ws = (await sess()).windowWs[windowId] || (await getConfig()).lastWs;
    const b = (backup[ws] ??= { stash: [], shown: [] });
    b.failed = [...(b.failed || []), ...asPinned(r.failed)];
    await setLocal({ backup, pinnedLater: null, pendingFeed: null });
  }
  await chrome.storage.local.remove(['pinnedLater', 'pendingFeed']);
  return { failed: r.failed.length };
}

// Setzt ein unterbrochenes Nachlegen fort, bevor etwas anderes die Fenster ändert (über
// resumeSwitch vor jeder Aktion und jedem Abgleich): Tabs, die seither im Fenster
// dazugekommen sind und zu den ersten zurückgestellten Einträgen passen, sind schon
// angelegt. Gescheiterte Einträge (failed) bekommen keinen davon.
async function resumeFeed() {
  const { pendingFeed: f } = await chrome.storage.local.get('pendingFeed');
  if (!f) return null;
  // Nach Neuladen der Erweiterung ist storage.session leer, bis reconcile() die Fenster
  // wieder zugeordnet und Ablagen repariert hat. Danach ruft reconcile() erneut auf.
  if ((await chrome.storage.session.get('entriesUntil')).entriesUntil === undefined) return null;
  const { backup, pinnedLater } = await getBackup();
  const list = f.pinned ? pinnedLater : backup[f.ws]?.later || [];
  const { stash, mains } = await scan();
  let win;
  if (f.pinned) {
    win = mains.find((w) => w.id === f.windowId);
  } else {
    const { sw, showing } = windowsOf(f.ws, await sess(), stash, mains);
    win = [...showing, sw].find((w) => w?.id === f.windowId);
  }
  if (!list.length || !win) {
    await chrome.storage.local.remove('pendingFeed');
    return null;
  }
  const gone = (f.failed || []).filter((x) => list[x.i]?.url === x.url).map((x) => x.i);
  // Nach ID, also in der Reihenfolge, in der sie entstanden: Gruppieren verschiebt Tabs im Fenster
  const fresh = win.tabs.filter((t) => !f.known.includes(t.id) && !!t.pinned === !!f.pinned && !isStashTab(t)).sort((a, b) => a.id - b.id);
  const have = [];
  for (const [i, e] of list.entries()) {
    if (!e.url || gone.includes(i)) continue;
    const k = fresh.findIndex((t) => urlOf(t) === e.url);
    if (k < 0) break;
    have.push(...fresh.splice(k, 1));
  }
  console.info('[workspaces] setze unterbrochenes Nachlegen fort:', f.pinned ? 'pinned' : f.ws, have.length);
  const r = f.pinned ? await feedPinned(f.windowId, have, gone) : await feedInto(f.ws, f.windowId, have, gone);
  return f.pinned ? { pinned: true, failed: r.failed } : { ws: f.ws, failed: r.failed };
}

// Nach restoreStart merkt sich dropStartCopies die nachgelegten Tabs (startFed): Stellt
// Chromium die Sitzung doch noch wieder her, sind die darunter, die es auch kannte, Kopien
async function noteStartFed(ws, ids) {
  const { startCopies, startWs, startFed = [] } = await chrome.storage.session.get(['startCopies', 'startWs', 'startFed']);
  if (!startCopies || startWs !== ws || !ids.length) return;
  const added = (await chrome.tabs.query({})).filter((t) => ids.includes(t.id)).map((t) => ({ id: t.id, url: urlOf(t) }));
  await chrome.storage.session.set({ startFed: [...startFed, ...added] });
}

// Legt die fehlgeschlagenen Tabs eines Workspace erneut an, im Fenster windowId.
// Zeigt das Fenster einen anderen Workspace, wird vorher dorthin gewechselt.
async function retryFailed(windowId, wsId) {
  await resumeSwitch();
  const s0 = await sess();
  windowId = resolveWindowId(windowId, s0);
  if (s0.windowWs[windowId] !== wsId) await switchTo(windowId, wsId);
  const s = await sess();
  windowId = resolveWindowId(windowId, s);
  if (s.windowWs[windowId] !== wsId) return;
  if (!(await getBackup()).backup[wsId]?.failed?.length) return;
  await chrome.storage.session.set({ pendingRetry: { ws: wsId, windowId, open: [], failed: [] } });
  await retryInto(wsId, windowId);
  await updateAllIcons();
  await snapshot();
}

// Legt die Einträge in failed von ws im Fenster windowId an. Währenddessen steht in
// storage.session je Eintrag, welcher Tab für ihn angelegt wurde oder dass er gescheitert ist
// ('pendingRetry'), damit resumeRetry nach einem Ende des Service Workers die schon
// angelegten zuordnet, statt sie noch einmal anzulegen (#186). Nach URL ginge das nicht,
// gleiche Adressen sind erlaubt. have: Index in failed → schon angelegter Tab, gone: Indizes
// der schon gescheiterten.
async function retryInto(ws, windowId, have = new Map(), gone = new Set()) {
  const list = (await getBackup()).backup[ws]?.failed || [];
  const note = async (key, x) => {
    const { pendingRetry: r } = await chrome.storage.session.get('pendingRetry');
    if (r) await chrome.storage.session.set({ pendingRetry: { ...r, [key]: [...r[key], x] } });
  };
  // Angeheftete und übrige Einträge getrennt; idx führt ihre Indizes auf die in list zurück
  const part = (pinned) => {
    const idx = [...list.keys()].filter((i) => !list[i].p === !pinned);
    const h = [];
    for (const i of idx) {
      if (!list[i].url || gone.has(i)) continue;
      if (!have.has(i)) break;
      h.push(have.get(i));
    }
    const g = [...idx.keys()].filter((k) => gone.has(idx[k]));
    const onFail = (k, e) => note('failed', { i: idx[k], url: e.url });
    const onOpen = (k, t) => note('open', { i: idx[k], url: list[idx[k]].url, id: t.id });
    return recreate(idx.map((i) => list[i]), windowId, pinned, !pinned, h, g, onFail, onOpen);
  };
  const { still, later } = await moving(async () => {
    const p = await part(true);
    const r = await part(false);
    return { still: [...p.failed, ...r.failed], later: r.later };
  });
  // failed und die zurückgestellten in einem Schritt speichern und erst danach pendingRetry
  // entfernen: Endet der Worker dazwischen, setzt resumeRetry fort, statt dass die
  // zurückgestellten verloren gehen (#242)
  const { backup } = await getBackup();
  if (backup[ws]) backup[ws].failed = still;
  const more = later.length > 0 && addLater(backup, ws, later);
  await setLocal({ backup });
  await chrome.storage.session.remove('pendingRetry');
  if (more) feedSoon();
}

// Setzt einen unterbrochenen erneuten Versuch fort (über resumeSwitch vor jeder Aktion und
// jedem Abgleich). Schon angelegte Tabs, die noch im Fenster liegen, gelten als angelegt;
// fehlt einer (geschlossen), bleibt sein Eintrag in failed.
async function resumeRetry() {
  const { pendingRetry: r } = await chrome.storage.session.get('pendingRetry');
  if (!r) return false;
  const list = (await getBackup()).backup[r.ws]?.failed || [];
  if (!list.length || (await sess()).windowWs[r.windowId] !== r.ws) {
    await chrome.storage.session.remove('pendingRetry');
    return false;
  }
  const fits = (x) => list[x.i]?.url === x.url;
  const gone = new Set(r.failed.filter(fits).map((x) => x.i));
  const have = new Map();
  for (const x of r.open.filter(fits)) {
    const t = await chrome.tabs.get(x.id).catch(() => null);
    if (t?.windowId === r.windowId) have.set(x.i, t);
    else gone.add(x.i);
  }
  console.info('[workspaces] setze unterbrochenen erneuten Versuch fort:', r.ws, have.size);
  await retryInto(r.ws, r.windowId, have, gone);
  return true;
}

async function dismissFailed(wsId) {
  const { backup } = await getBackup();
  if (!backup[wsId]?.failed) return;
  delete backup[wsId].failed;
  await setLocal({ backup });
  await updateAllIcons();
}

// Größe der Tabelle, bis zu der align genau rechnet (4 Mio. Zellen, 8 MB). Darüber, etwa
// bei Tausenden Tabs eines Imports, reicht eine gierige Zuordnung (#194).
const ALIGN_CELLS = 1 << 22;

// Ordnet die gesicherten URLs den lebenden zu (längste gemeinsame Teilfolge).
// Ergebnis: für jeden gesicherten Eintrag der Index des lebenden Tabs oder -1.
function align(saved, live) {
  const match = new Array(saved.length).fill(-1);
  // Gleiche Anfangs- und Endstücke direkt zuordnen, meist bleibt kaum etwas übrig
  let lo = 0;
  let n = saved.length;
  let m = live.length;
  while (lo < n && lo < m && saved[lo] === live[lo]) match[lo] = lo++;
  while (n > lo && m > lo && saved[n - 1] === live[m - 1]) match[--n] = --m;
  const rows = n - lo;
  const cols = m - lo;
  if (!rows || !cols) return match;
  if ((rows + 1) * (cols + 1) > ALIGN_CELLS) return alignGreedy(saved, live, lo, n, m, match);
  // dp[i * w + j]: Länge der gemeinsamen Teilfolge ab saved[lo + i] und live[lo + j].
  // Die Werte bleiben unter 2048 (Wurzel aus ALIGN_CELLS), Uint16 genügt.
  const w = cols + 1;
  const dp = new Uint16Array((rows + 1) * w);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      const k = i * w + j;
      dp[k] = saved[lo + i] === live[lo + j] ? dp[k + w + 1] + 1 : Math.max(dp[k + w], dp[k + 1]);
    }
  }
  for (let i = 0, j = 0; i < rows && j < cols; ) {
    const k = i * w + j;
    if (saved[lo + i] === live[lo + j]) match[lo + i++] = lo + j++;
    else if (dp[k + w] >= dp[k + 1]) i++;
    else j++;
  }
  return match;
}

// Gierige Zuordnung für saved[lo..n) und live[lo..m), linear in Zeit und Speicher: einmal
// von vorn und einmal von hinten, die längere gilt. Was hier nicht zugeordnet wird,
// ergänzt repairFromBackup trotzdem nur, wenn die URL insgesamt seltener offen ist als
// gesichert.
function alignGreedy(saved, live, lo, n, m, match) {
  const s = saved.slice(lo, n);
  const l = live.slice(lo, m);
  const fwd = greedyMatch(s, l);
  const bwd = greedyMatch(s.reverse(), l.reverse())
    .reverse()
    .map((j) => (j < 0 ? -1 : l.length - 1 - j));
  const count = (x) => x.filter((j) => j >= 0).length;
  const best = count(bwd) > count(fwd) ? bwd : fwd;
  best.forEach((j, i) => (match[lo + i] = j < 0 ? -1 : lo + j));
  return match;
}

// Bei einer Abweichung wird übersprungen, was weniger kostet: die lebenden Tabs bis zum
// nächsten Vorkommen der gesicherten URL oder die gesicherten Einträge bis zum nächsten
// Vorkommen der lebenden URL.
function greedyMatch(saved, live) {
  // Für jede URL ihre Positionen und ein Zeiger auf die erste noch nicht überholte
  const positions = (list) => {
    const at = new Map();
    list.forEach((u, x) => {
      const p = at.get(u);
      if (p) p.list.push(x);
      else at.set(u, { list: [x], next: 0 });
    });
    return (url, from) => {
      const p = at.get(url);
      if (!p) return Infinity;
      while (p.next < p.list.length && p.list[p.next] < from) p.next++;
      return p.next < p.list.length ? p.list[p.next] : Infinity;
    };
  };
  const inLive = positions(live);
  const inSaved = positions(saved);
  const match = new Array(saved.length).fill(-1);
  for (let i = 0, j = 0; i < saved.length && j < live.length; ) {
    if (saved[i] === live[j]) {
      match[i++] = j++;
      continue;
    }
    const dj = inLive(saved[i], j) - j;
    const di = inSaved(live[j], i) - i;
    if (dj === Infinity) i++;
    else if (di === Infinity || dj <= di) j++;
    else i++;
  }
  return match;
}

// Nach dem Browserstart: Tabs ergänzen, die Chromium beim Wiederherstellen verloren hat.
// Chromium baut seine Session-Datei nach 250 Änderungen sofort neu auf. Fällt das in den
// Moment, in dem die Erweiterung einen Tab zwischen zwei Fenstern verschiebt (er ist dann
// kurz in keinem Fenster), fehlt dieser Tab in der Datei und kommt nach dem nächsten
// Start nicht wieder. Ergänzt wird nur, wo ein Workspace weniger Tabs hat als gesichert,
// und höchstens so viele, wie fehlen. Gleich viele abweichende Tabs an einer Stelle
// gelten als umgeleitete Seiten, nicht als verloren. Tabs, die sich nicht anlegen lassen,
// kommen wie bei recreate nach failed („Erneut versuchen“), statt mit dem nächsten
// Snapshot aus der Sicherung zu verschwinden.
async function repairFromBackup(cfg, s, stash, mains) {
  const { backup, backupPinned } = await getBackup();
  let changed = false;
  for (const ws of cfg.workspaces) {
    const b = backup[ws.id];
    const { sw, showing: wins } = windowsOf(ws.id, s, stash, mains);
    if (!b || (!wins.length && !sw)) continue;
    // Neue Tab-Seiten zählen nicht: Sie ersetzen keinen verlorenen Tab
    const live = [...wins.flatMap(movableTabsOf), ...(sw ? stashTabsOf(sw) : [])].filter((t) => !isNewTab(t));
    const shown = (b.shown || []).filter((e) => e.url && !isNewTab(e));
    // Ohne die zurückgestellten Einträge: Sie fehlen nicht, feedLater legt sie an
    const saved = [...shown, ...(b.stash || []).filter((e) => e.url && !isNewTab(e))];
    let budget = saved.length - live.length;
    if (budget <= 0) continue;
    const match = align(
      saved.map((e) => e.url),
      live.map(urlOf),
    );
    // Wie oft fehlt jede URL? (unabhängig von der Reihenfolge der Fenster)
    const need = new Map();
    for (const e of saved) need.set(e.url, (need.get(e.url) || 0) + 1);
    for (const u of live.map(urlOf)) if (need.has(u)) need.set(u, need.get(u) - 1);
    // Seit der letzten Sicherung selbst geschlossene oder angeheftete Tabs fehlen gewollt
    const closed = closedTabs.filter((c) => c.at > savedChanges && [...wins, sw].some((w) => w?.id === c.windowId));
    for (const { url } of [...closed, ...missingIn(pinnedOf(wins, new Map()), backupPinned)]) {
      if (url === null) budget--;
      else if (need.get(url) > 0) {
        need.set(url, need.get(url) - 1);
        budget--;
      }
    }
    if (budget <= 0) continue;
    // Kandidaten zuerst aus Lücken, in denen die Sicherung mehr Einträge hat als die
    // Fenster; gleich viele abweichende Tabs sind eher umgeleitete Seiten.
    const gap = [];
    for (let i = 0; i < saved.length; ) {
      if (match[i] >= 0) {
        i++;
        continue;
      }
      let k = i;
      while (k < saved.length && match[k] < 0) k++;
      const prev = i > 0 ? match[i - 1] : -1;
      const next = k < saved.length ? match[k] : live.length;
      const deficit = k - i - (next - prev - 1);
      for (let x = Math.max(i, k - deficit); x < k; x++) gap.push(x);
      i = k;
    }
    const missing = new Set();
    for (const x of [...gap, ...saved.keys()]) {
      const u = saved[x].url;
      if (budget > 0 && match[x] < 0 && !missing.has(x) && need.get(u) > 0) {
        missing.add(x);
        need.set(u, need.get(u) - 1);
        budget--;
      }
    }
    if (!missing.size) continue;

    const created = new Map();
    const failed = [];
    let anchor = null;
    for (let x = 0; x < saved.length; x++) {
      if (x === shown.length) anchor = null; // Ablage-Abschnitt: nicht hinter Tabs des Hauptfensters
      if (match[x] >= 0) {
        anchor = live[match[x]].id;
        continue;
      }
      if (!missing.has(x)) continue;
      const a = anchor && (await chrome.tabs.get(anchor).catch(() => null));
      let windowId;
      let index;
      if (a) {
        windowId = a.windowId;
        index = a.index + 1;
      } else {
        windowId = (x < shown.length ? wins[0] || sw : sw || wins[0]).id;
        // Hinter die angehefteten Tabs und die Ablage-Seite, die nicht angeheftet ist (#265)
        index = (await chrome.tabs.query({ windowId })).filter((t) => t.pinned || isStashTab(t)).length;
      }
      const t = await openEntry(saved[x], { windowId, index }, saved, failed);
      if (!t) continue;
      created.set(x, t);
      anchor = t.id;
      changed = true;
      console.info('[workspaces] verlorenen Tab ergänzt:', saved[x].url);
    }
    await keepFailed(ws.id, failed);
    // Gruppen: der Gruppe eines Nachbarn mit derselben gesicherten Gruppe beitreten,
    // sonst die Gruppe neu anlegen.
    for (const [x, t] of created) {
      const e = saved[x];
      if (!e.g) continue;
      try {
        let gid = -1;
        for (let y = 0; y < saved.length && gid < 0; y++) {
          if (y === x || saved[y].g !== e.g) continue;
          const other = match[y] >= 0 ? live[match[y]] : created.get(y);
          const cur = other && (await chrome.tabs.get(other.id).catch(() => null));
          if (cur && cur.windowId === t.windowId && cur.groupId >= 0) gid = cur.groupId;
        }
        await groupEntry([t.id], t.windowId, e, gid >= 0 ? gid : null);
      } catch (err) {
        console.warn('[workspaces] Gruppe nicht ergänzbar', err);
      }
    }
  }
  return changed;
}
