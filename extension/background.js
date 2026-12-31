// Workspaces für Helium – Hintergrundlogik.
//
// Prinzip: Jedes normale Fenster ("Hauptfenster") zeigt genau einen Workspace.
// Die Tabs der gerade nicht gezeigten Workspaces liegen in je einem eigenen
// "Ablage-Fenster" (erster Tab = stash.html#<id>). Beim Wechseln werden Tabs
// per tabs.move/tabGroups.move zwischen Fenstern verschoben – dabei bleiben sie
// geladen (kein Neuladen, Videos laufen weiter). Ein KWin-Skript versteckt die
// Ablage-Fenster anhand ihres Titels ("HWS-Ablage").
//
// Angeheftete Tabs bleiben im Hauptfenster und gelten für alle Workspaces.
//
// Die Logik steht in den Dateien unten, hier nur Ereignisse, Nachrichten und Start.
// importScripts führt sie als klassische Skripte aus: Sie teilen sich einen globalen
// Gültigkeitsbereich, und bevor das erste Ereignis kommt, sind alle geladen.

importScripts(
  'incognito.js',
  'i18n.js',
  'label.js',
  'exchange.js',
  'core.js',
  'unload.js',
  'restore.js',
  'switch.js',
  'workspaces.js',
  'find.js',
  'backup.js',
  'reconcile.js',
  'export-import.js',
  'autobackup.js',
  'icons.js',
  'sound.js',
  'menus.js',
);

// ---------------------------------------------------------------- Ereignisse

chrome.windows.onCreated.addListener((win) => onWindowCreated(win.id), { windowTypes: ['normal'] });
chrome.windows.onRemoved.addListener((id) => serial(() => onWindowRemoved(id).catch((e) => {
  // Sonst wartete ein vermerkter Wechsel für immer auf dieses Ereignis (stopIfClosed)
  before = null;
  scheduleReconcile();
  throw e;
})), { windowTypes: ['normal'] });

// Beim Beenden kommen noch Fokuswechsel, deren Speichern dann scheitert. Das ist harmlos.
// In der Reihe, damit ein Wechsel, der sein Fenster wieder fokussiert, schon fertig ist und
// sein neuer Workspace gilt. Gespeichert wird nur, was sich geändert hat: Alt+Tab zurück ins
// selbe Fenster schreibt nichts (#304).
chrome.windows.onFocusChanged.addListener((winId) => {
  if (winId === chrome.windows.WINDOW_ID_NONE) return;
  serial(async () => {
    try {
      await onSwapFocused(winId);
      const { windowWs, lastMain } = await chrome.storage.session.get(['windowWs', 'lastMain']);
      const ws = windowWs?.[winId];
      if (!ws) return;
      if (lastMain !== winId) await chrome.storage.session.set({ lastMain: winId });
      if ((await chrome.storage.local.get('lastWs')).lastWs === ws) return;
      await chrome.storage.local.set({ lastWs: ws });
      await setGlobalIcon();
    } catch (e) {
      console.warn('[workspaces] Fokuswechsel nicht gespeichert', e);
    }
  });
});

// Geschrieben wird nur lastTab, und nur, wenn er sich ändert: Ein Tastenkürzel wartet hinter
// jeder Aktivierung, etwa bei gehaltenem Strg+Tab (#349)
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  if (switching) return;
  serial(async () => {
    const { windowWs = {}, lastTab = {} } = await chrome.storage.session.get(['windowWs', 'lastTab']);
    const ws = windowWs[windowId];
    if (!ws) return showStashTab(tabId);
    if (lastTab[ws] === tabId) return;
    // Angeheftete Tabs gehören allen Workspaces und werden beim Wechsel nicht geholt
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.pinned) return;
    lastTab[ws] = tabId;
    await setSession({ lastTab });
  });
});

chrome.tabs.onDetached.addListener((tabId, { oldWindowId }) => {
  if (switching) return;
  serial(async () => {
    const s = await sess();
    if (s.windowWs[oldWindowId]) {
      s.tabOrigin[tabId] = s.windowWs[oldWindowId];
      await saveSess(s);
    }
  });
  scheduleSnapshot(null, oldWindowId);
});

chrome.tabs.onAttached.addListener(async (tabId, { newWindowId }) => {
  if (switching) return;
  scheduleSnapshot(null, newWindowId);
  const s = await sess();
  if (s.windowWs[newWindowId]) await setTabIcon(tabId, s.windowWs[newWindowId]);
  else await scheduleMute();
});

chrome.tabs.onCreated.addListener(async (tab) => {
  if (switching) {
    ownTabs.add(tab.id);
    // dropStartCopies speichert sie, bevor ein Neustart des Service Workers sie vergisst
    if (await startCopiesKept.get()) scheduleReconcile();
    return;
  }
  scheduleSnapshot(null, tab.windowId);
  const s = await sess();
  if (s.windowWs[tab.windowId]) await setTabIcon(tab.id, s.windowWs[tab.windowId]);
  else await scheduleMute();
  // Wiederhergestellte Tabs ohne neues Fenster: dropStartCopies prüfen
  if (await startCopiesKept.get()) scheduleReconcile();
});

chrome.tabs.onRemoved.addListener((tabId, info) => {
  forgetTabIcon(tabId);
  // Ein aus der Sicherung angelegter Tab, der vor dem Laden geschlossen wird, lädt nie fertig
  unloadLaterTake([tabId]).catch(() => {});
  if (info.isWindowClosing) {
    if (!isClosing(info.windowId)) closing.set(info.windowId, Date.now());
    return;
  }
  scheduleSnapshot(null, info.windowId);
  if (!switching) noteClosed(tabId, info.windowId);
  // Nur ein Tab aus einer Ablage kann ihre Ablage-Seite gewesen sein; der Abgleich macht
  // das Fenster dann wieder zur Ablage. Ein Tab im Hauptfenster braucht keinen Abgleich.
  stashWinIds
    .get()
    .then((ids) => ids.has(String(info.windowId)) && scheduleReconcile())
    .catch(() => scheduleReconcile());
});
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  // Chromium setzt Symbol, Titel und Plakette eines Tabs beim Laden einer Seite zurück,
  // auch in einer Ablage. Verworfen, bevor etwas anderes wartet
  if (info.status || info.url) forgetTabIcon(tabId);
  if (info.pinned !== undefined || info.groupId !== undefined) scheduleSnapshot(null, tab?.windowId ?? null);
  else if (info.url) scheduleSnapshot(tab);
  if (info.audible === false) noteSilent(tabId);
  // Ein entladener Tab lädt wieder: syncMute hat ihn übergangen (#390). Während eigener
  // Verschiebungen nicht: Nach jedem moving() läuft ohnehin syncMute()
  if (!switching && info.discarded === false) scheduleMute();
  if (info.status === 'complete' && (await unloadLaterIds()).has(tabId)) {
    unloadRestoredSoon(tabId);
    scheduleFeed(); // ein Platz zum Laden ist frei geworden
  }
  // Chromium setzt Symbol, Titel und Plakette eines Tabs beim Laden einer Seite zurück
  if (info.status === 'complete') {
    const ws = (await sess()).windowWs[tab.windowId];
    if (ws) await setTabIcon(tabId, ws);
  }
});
chrome.tabs.onMoved.addListener((_, info) => scheduleSnapshot(null, info?.windowId ?? null));
chrome.tabs.onReplaced.addListener((added, removed) => {
  forgetTabIcon(removed);
  if (ownDiscards.has(removed)) return serial(() => replacedWhileDiscarding(removed, added));
  serial(() => replaceTabId(removed, added));
  scheduleSnapshot(null, null); // stashWins kennt sonst die alte ID
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'unload') serial(unloadStashes);
  if (a.name === 'autoBackup') userAction(() => autoBackupIfDue());
});
chrome.tabGroups.onUpdated.addListener((g) => scheduleSnapshot(null, g?.windowId ?? null));

// Schnell wiederholte Tastenkürzel (#300): Ist die zuletzt eingereihte Aktion ein noch
// wartender Wechsel derselben Art im selben Fenster, ändert ein weiterer Druck nur dessen
// Ziel, statt einen eigenen Wechsel einzureihen. Relative Schritte addieren sich, bei 1–9
// zählt der letzte Druck. Ebenso beim Verschieben des aktiven Tabs (tabId, #352), solange
// derselbe Tab aktiv ist. Ein Druck, während dieser Tab schon verschoben wird, tut nichts:
// Er steht dann nicht mehr im Hauptfenster (moveTabToWs).
let keyJob = null;
function keySwitch(windowId, kind, n, tabId) {
  if (keyJob?.windowId === windowId && keyJob.kind === kind && keyJob.tabId === tabId && keyJob.seq === userActions) {
    keyJob.n = kind === 'rel' ? keyJob.n + n : n;
    return;
  }
  const job = { windowId, kind, n, tabId };
  // Ab dem Start zählt ein weiterer Druck wieder vom Ergebnis dieses Wechsels aus; scheitert
  // userAction() schon vorher, darf kein Druck mehr in diesen Wechsel fallen
  const done = () => keyJob === job && (keyJob = null);
  userAction(async () => {
    done();
    if (tabId !== undefined) {
      if (kind === 'idx') await moveTabToIndex(tabId, job.n);
      else if (job.n) await moveTabRelative(tabId, job.n);
    } else if (kind === 'idx') await switchToIndex(windowId, job.n);
    else if (job.n) await switchRelative(windowId, job.n);
  }).catch(done);
  job.seq = userActions;
  keyJob = job;
}

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  let windowId = tab?.windowId;
  if (!windowId) windowId = (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;
  if (cmd === 'next-workspace') keySwitch(windowId, 'rel', 1);
  if (cmd === 'prev-workspace') keySwitch(windowId, 'rel', -1);
  if (cmd === 'last-workspace') userAction(() => switchToLast(windowId));
  const nr = /^switch-(\d+)$/.exec(cmd);
  if (nr) keySwitch(windowId, 'idx', nr[1] - 1);
  // Den aktiven Tab samt den mit ihm markierten verschieben, wie der Pfeil im Popup (#352)
  const move = cmd === 'move-tab-next' || cmd === 'move-tab-prev' || /^move-tab-[1-9]$/.test(cmd);
  if (!move) return;
  const tabId = tab?.id ?? (await chrome.tabs.query({ active: true, windowId }))[0]?.id;
  if (tabId === undefined) return;
  if (cmd === 'move-tab-next') keySwitch(windowId, 'rel', 1, tabId);
  else if (cmd === 'move-tab-prev') keySwitch(windowId, 'rel', -1, tabId);
  else keySwitch(windowId, 'idx', cmd.slice(-1) - 1, tabId);
});

// Chromium vergibt die vorgeschlagenen Kürzel aus dem Manifest nur beim Installieren und nur,
// wenn keine andere Erweiterung sie hat, etwa die ausgeschaltete entpackte Fassung beim Umstieg
// auf die aus dem Chrome Web Store. Setzen kann die Erweiterung sie nicht selbst. Deshalb merkt
// sie sich nach der Installation, dass welche fehlen, und das Popup weist einmal darauf hin (#338).
async function missingShortcuts() {
  const commands = chrome.runtime.getManifest().commands || {};
  const set = new Set((await chrome.commands.getAll()).filter((c) => c.shortcut).map((c) => c.name));
  return Object.keys(commands).filter((name) => commands[name].suggested_key && !set.has(name));
}

// Kürzel, die seit der Installation fehlen, bis der Hinweis weg ist. Sind inzwischen alle von
// Hand gesetzt, verschwindet er ganz und kommt auch nicht wieder, wenn später eins fehlt.
async function shortcutsStillMissing() {
  const missing = await missingShortcuts().catch(() => null);
  if (missing && !missing.length) serial(() => chrome.storage.local.remove('shortcutHint'));
  return missing || [];
}

async function noteMissingShortcuts() {
  if ((await missingShortcuts()).length) await chrome.storage.local.set({ shortcutHint: true });
}

// ---------------------------------------------------------------- Nachrichten (Popup, Export und Import)

async function stateFor(windowId) {
  // Ein neues Fenster ordnet erst der geplante Abgleich zu, bis dahin wäre kein Workspace markiert (#379)
  if (due.reconcile !== undefined && !(await sess()).windowWs[windowId]) {
    // Scheitert er, protokolliert serial() das, das Popup zeigt trotzdem den Zustand
    await serial(async () => takeDue('reconcile') && (await reconcile())).catch(() => {});
  }
  // Alles nur gelesen: gleichzeitig statt nacheinander, das Popup wartet darauf (#305)
  const [cfg, s, { stash, mains }, { backup }, { muteStash, wsKeys, accent, systemAccent, deleted, setupHintOff, shortcutHint, nativeHost }, { backupError }, auto, storage, unloadAfter] = await Promise.all([
    getConfig(),
    sess(),
    scan(),
    getBackup(),
    chrome.storage.local.get(['muteStash', 'wsKeys', 'accent', 'systemAccent', 'deleted', 'setupHintOff', 'shortcutHint', 'nativeHost']),
    chrome.storage.session.get('backupError'),
    autoBackupState(),
    sessionUsage(),
    getUnloadAfter(),
  ]);
  const list = cfg.workspaces.map((ws) => {
    const { sw, showing } = windowsOf(ws.id, s, stash, mains);
    let count;
    if (sw || showing.length) {
      const later = backup[ws.id]?.later?.length || 0; // noch nicht angelegt (keepLater)
      count = (sw ? stashTabsOf(sw).length : 0) + showing.reduce((n, w) => n + movableTabsOf(w).length, 0) + later;
    } else {
      count = savedOf(backup[ws.id]).length;
    }
    const failed = backup[ws.id]?.failed?.length || 0;
    const audible = audibleOf(ws.id, s, stash, mains).length;
    const silenced = silencedOf(ws.id, s, stash, mains, !!muteStash).length;
    // Zeigt dieses Fenster den Workspace selbst, steht die Tab-Zahl da, nicht „anderes Fenster“ (#220)
    const elsewhere = s.windowWs[windowId] !== ws.id && showing.some((w) => w.id !== windowId);
    // Tabs in der Ablage eines Workspace, den ein Fenster zeigt: Ein Klick im Popup holt sie (#382)
    const stashed = showing.length && sw ? stashTabsOf(sw).length : 0;
    return { ...ws, count, failed, audible, silenced, elsewhere, stashed };
  });
  // Zuletzt gelöscht oder mit einem von mehreren Fenstern geschlossen, für „Rückgängig“ (#395)
  const undo = undoable(deleted, cfg, s, stash, mains, backup);
  return {
    workspaces: list,
    deleted: undo.length ? undo.map((d) => d.ws.name) : null,
    deletedClosed: undo.some((d) => d.closed),
    current: s.windowWs[windowId] || null,
    colors: COLORS,
    backupError: backupError || null,
    storage,
    muteStash: !!muteStash,
    wsKeys: !!wsKeys,
    accent: accent || 'default',
    systemAccent: systemAccent || null,
    unloadAfter,
    unloadChoices: UNLOAD_CHOICES,
    autoBackupError: auto.error,
    // Ob native-host.sh beim letzten Versuch antwortete (true), der Browser ihn nicht kennt
    // (false) oder es noch keinen Versuch gab (null). Ohne ihn zeigt das Popup den einen Befehl,
    // der alles einrichtet, bis jemand ihn wegklickt. Die Antwort auf token ist neuer.
    nativeHost: typeof nativeHost === 'boolean' ? nativeHost : null,
    setupHintOff: !!setupHintOff,
    missingShortcuts: shortcutHint ? await shortcutsStillMissing() : [],
  };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const run = async () => {
    switch (msg.type) {
      case 'state':
        return stateFor(msg.windowId);
      case 'token': {
        // Wartet auf native-host.sh. Das Popup fragt state getrennt ab, damit es nicht darauf wartet.
        const token = await serial(ensureToken);
        return { token, nativeHost: await deliverKey(token) };
      }
      case 'kwinStatus':
        return kwinStatus(false, msg.repair);
      case 'switch':
        return userAction(() => switchTo(msg.windowId, msg.wsId));
      case 'show':
        return userActionShown((shown) => showWs(msg.windowId, msg.wsId, shown));
      case 'create':
        return userAction(() => createWs(msg.name));
      case 'update':
        return userAction(() => updateWs(msg.wsId, msg.patch));
      case 'reorder':
        return userAction(() => reorderWs(msg.ids));
      case 'delete':
        return userAction(() => deleteWs(msg.wsId));
      case 'undoDelete':
        return userAction(undoDelete);
      case 'forgetDeleted':
        return serial(() => chrome.storage.local.remove('deleted'));
      case 'moveTab':
        return userAction(() => moveTabToWs(msg.tabId, msg.wsId));
      case 'moveTabNew':
        return userAction(() => moveTabToNewWs(msg.tabId));
      case 'tabs':
        return tabIndex(msg.windowId);
      case 'showTab':
        return userActionShown((shown) => showTab(msg.windowId, msg.tab, shown));
      case 'retry':
        return userAction(() => retryFailed(msg.windowId, msg.wsId));
      case 'dismiss':
        return userAction(() => dismissFailed(msg.wsId));
      case 'mute':
        return userAction(() => muteWs(msg.wsId));
      case 'unmute':
        return userAction(() => unmuteWs(msg.wsId));
      case 'muteStash':
        return userAction(() => setLocal({ muteStash: !!msg.on }));
      case 'wsKeys':
        return userAction(() => setLocal({ wsKeys: !!msg.on }));
      case 'accent':
        return userAction(async () => {
          if (isAccent(msg.accent)) await setLocal({ accent: msg.accent });
        });
      case 'systemAccent':
        return (await chrome.storage.local.get('systemAccent')).systemAccent || null;
      case 'unloadAfter':
        return serial(() => setUnloadAfter(msg.minutes));
      case 'autoBackupState':
        return autoBackupState();
      case 'autoBackup': {
        // Die Exportseite nennt gleich die erste Datei
        const r = await userAction(() => setAutoBackup(msg.days));
        await r?.done;
        return autoBackupState();
      }
      case 'autoBackupNow': {
        const r = await userAction(autoBackupNow);
        await r?.done;
        return null;
      }
      case 'setupHint':
        return serial(() => chrome.storage.local.set({ setupHintOff: !msg.open }));
      case 'hideShortcutHint':
        return serial(() => chrome.storage.local.remove('shortcutHint'));
      case 'openShortcuts':
        return serial(async () => {
          await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
          await chrome.storage.local.remove('shortcutHint');
        });
      case 'export':
        return userAction(exportAll);
      case 'earlier':
        return earlierStates();
      case 'earlierText':
        return earlierText(msg.at);
      case 'importPreview':
        return userAction(() => previewImport(msg.text));
      case 'import':
        return userAction(async () => {
          try {
            return await importExchange(msg.text, msg.mode, msg.confirmed);
          } finally {
            // Beim Ersetzen holt das Wechseln der Hauptfenster eines davon nach vorn.
            // Die Importseite bekommt den Fokus zurück, sonst bleibt ihre Meldung verdeckt.
            if (sender.tab) await chrome.windows.update(sender.tab.windowId, { focused: true }).catch(() => {});
          }
        });
    }
  };
  run().then(
    (r) => reply({ ok: true, result: r }),
    (e) => reply({ ok: false, error: String(e) }),
  );
  return true;
});

// ---------------------------------------------------------------- Start

chrome.runtime.onInstalled.addListener(({ reason }) => {
  serial(buildMenus);
  if (reason === 'install') serial(noteMissingShortcuts).catch((e) => console.warn('[workspaces] Tastenkürzel nicht geprüft', e));
  // Nach einem Update aus dem Chrome Web Store zieht native-host.sh KWin-Skript und sich selbst
  // gleich auf dieselbe Version nach, statt dass das Popup später darauf hinweist
  if (reason === 'update' && !INCOGNITO) kwinStatus().catch((e) => console.debug('[workspaces] KWin-Skript nicht geprüft', e));
});
chrome.runtime.onStartup.addListener(() => {
  const done = serial(async () => {
    await keepEarlier().catch((e) => console.warn('[workspaces] Früheren Stand nicht aufgehoben', e));
    // Fenster- und Tab-IDs gelten nur innerhalb einer Browsersitzung. Gelöschte
    // Workspaces lassen sich nur bis zum nächsten Browserstart zurückholen.
    await chrome.storage.local.remove(['stashWins', 'stashMuted', 'deleted', 'pendingFeed', 'pendingStash', 'pendingMove', 'discarding', 'pendingSwitch', 'pendingDelete', 'pendingStart']);
    syncLocalCache(null, ['stashWins', 'stashMuted']);
    noteStashWins(null);
    // Unterscheidet echten Browserstart vom Neuladen der Erweiterung (repairFromBackup)
    await chrome.storage.session.set({ browserStart: true });
    const { backupWindows } = await chrome.storage.local.get('backupWindows');
    if (backupWindows) await setLocal({ backupWindows: backupWindows.map(({ id, ...e }) => e) });
    await buildMenus();
  });
  // Bei jedem Browserstart: native-host.sh repariert ein KWin-Skript, das nicht läuft, den
  // Schlüssel nicht kennt oder älter ist, bevor jemand die Ablagen in der Taskleiste sieht
  kwinStatus(true).catch((e) => console.debug('[workspaces] KWin-Skript nicht geprüft', e));
  return done;
});
// Bei jedem Start, damit auch eine ältere Installation ohne Neuladen ihren Schlüssel bekommt.
// Dann gleich an native-host.sh, außerhalb der Reihe: Bis install.sh fertig ist, vergehen Sekunden.
// Nach einem Fehlschlag erst nach einer Weile wieder (#350).
serial(ensureToken).then((token) => deliverKey(token, true));
// onInstalled und onStartup kommen in der Inkognito-Instanz nicht an
if (INCOGNITO) serial(buildMenus);
serial(() => scheduleUnload()); // ohne das Ergebnis der Aufgabe davor als changed
serial(scheduleAutoBackup);
reconcileDue().then(
  (due) => due && scheduleReconcile(),
  () => scheduleReconcile(),
);
