// Workspaces für Helium – Hintergrundlogik. Jedes Hauptfenster zeigt einen Workspace, die Tabs der
// anderen liegen je in einem Ablage-Fenster (erster nicht angehefteter Tab = stash.html#<id>), das
// ein KWin-Skript versteckt. Wechseln verschiebt Tabs, sie bleiben geladen. Angeheftete gelten für
// alle. Hier nur Ereignisse, Nachrichten und Start; importScripts teilt einen globalen Bereich.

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
chrome.windows.onRemoved.addListener((id) => serial(() => onWindowRemoved(id)), { windowTypes: ['normal'] });

// In der Reihe, damit ein Wechsel, der sein Fenster wieder fokussiert, schon fertig ist. Gespeichert
// wird nur, was sich geändert hat (#304). Beim Beenden scheitert das Speichern harmlos.
chrome.windows.onFocusChanged.addListener((winId) => {
  if (winId === chrome.windows.WINDOW_ID_NONE) return;
  serial(async () => {
    try {
      await onSwapFocused(winId);
      const { windowWs, lastMain } = await chrome.storage.session.get(['windowWs', 'lastMain']);
      const ws = windowWs?.[winId];
      if (!ws) return;
      if (lastMain !== winId) await chrome.storage.session.set({ lastMain: winId });
      if ((await get1('local', 'lastWs')) === ws) return;
      await chrome.storage.local.set({ lastWs: ws });
      await setGlobalIcon();
    } catch (e) {
      console.warn('[workspaces] Fokuswechsel nicht gespeichert', e);
    }
  });
});

// Geschrieben wird nur lastTab, und nur bei Änderung: Ein Tastenkürzel wartet hinter jeder
// Aktivierung, etwa bei gehaltenem Strg+Tab (#349)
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
    if (!s.windowWs[oldWindowId]) return;
    s.tabOrigin[tabId] = s.windowWs[oldWindowId];
    await saveSess(s);
  });
  scheduleSnapshot(null, oldWindowId);
});

// Neuer oder angekommener Tab: Symbol im Hauptfenster, in einer Ablage stummschalten
async function tabArrived(tabId, windowId) {
  scheduleSnapshot(null, windowId);
  const ws = (await sess()).windowWs[windowId];
  if (ws) await setTabIcon(tabId, ws);
  else await scheduleMute();
}

chrome.tabs.onAttached.addListener((tabId, { newWindowId }) => !switching && tabArrived(tabId, newWindowId));

chrome.tabs.onCreated.addListener(async (tab) => {
  if (switching) ownTabs.add(tab.id); // dropStartCopies speichert sie, bevor ein Neustart sie vergisst
  else await tabArrived(tab.id, tab.windowId);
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
  // Nur ein Tab aus einer Ablage kann ihre Ablage-Seite gewesen sein; der Abgleich macht das
  // Fenster dann wieder zur Ablage
  stashWinIds
    .get()
    .then((ids) => ids.has(String(info.windowId)) && scheduleReconcile())
    .catch(() => scheduleReconcile());
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  // Chromium setzt Symbol, Titel und Plakette beim Laden einer Seite zurück, auch in einer Ablage
  if (info.status || info.url) forgetTabIcon(tabId);
  if (info.pinned !== undefined || info.groupId !== undefined) scheduleSnapshot(null, tab?.windowId ?? null);
  else if (info.url) scheduleSnapshot(tab);
  if (info.audible === false) noteSilent(tabId);
  // Ein entladener Tab lädt wieder: syncMute hat ihn übergangen (#390); nach moving() läuft es ohnehin
  if (!switching && info.discarded === false) scheduleMute();
  if (info.status !== 'complete') return;
  if ((await unloadLaterIds()).has(tabId)) {
    unloadRestoredSoon(tabId);
    scheduleFeed(); // ein Platz zum Laden ist frei geworden
  }
  const ws = (await sess()).windowWs[tab.windowId];
  if (ws) await setTabIcon(tabId, ws);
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

// Schnell wiederholte Tastenkürzel (#300): Wartet die zuletzt eingereihte Aktion noch und ist sie
// ein Wechsel derselben Art im selben Fenster, ändert ein weiterer Druck nur ihr Ziel. Relative
// Schritte addieren sich, bei 1–9 zählt der letzte. Ebenso beim Verschieben des aktiven Tabs
// (tabId, #352), solange derselbe Tab aktiv ist.
let keyJob = null;
function keySwitch(windowId, kind, n, tabId) {
  if (keyJob?.windowId === windowId && keyJob.kind === kind && keyJob.tabId === tabId && keyJob.seq === userActions) {
    keyJob.n = kind === 'rel' ? keyJob.n + n : n;
    return;
  }
  const job = { windowId, kind, n, tabId };
  // Ab dem Start zählt ein weiterer Druck vom Ergebnis dieses Wechsels aus
  const done = () => keyJob === job && (keyJob = null);
  userAction(async () => {
    done();
    const tab = tabId !== undefined;
    if (kind === 'idx') await (tab ? moveTabToIndex(tabId, job.n) : switchToIndex(windowId, job.n));
    else if (job.n) await (tab ? moveTabRelative(tabId, job.n) : switchRelative(windowId, job.n));
  }).catch(done);
  job.seq = userActions;
  keyJob = job;
}

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  const windowId = tab?.windowId || (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;
  if (cmd === 'last-workspace') return userAction(() => switchToLast(windowId));
  // next-workspace, prev-workspace, switch-1…9 und move-tab-next, move-tab-prev, move-tab-1…9 (#352)
  const m = /^(switch|move-tab|next|prev)-?(workspace|next|prev|[1-9])?$/.exec(cmd);
  if (!m) return;
  const move = m[1] === 'move-tab';
  const what = move ? m[2] : m[1] === 'switch' ? m[2] : m[1];
  const tabId = move ? (tab?.id ?? (await chrome.tabs.query({ active: true, windowId }))[0]?.id) : undefined;
  if (move && tabId === undefined) return;
  if (what === 'next' || what === 'prev') keySwitch(windowId, 'rel', what === 'next' ? 1 : -1, tabId);
  else keySwitch(windowId, 'idx', what - 1, tabId);
});

// Chromium vergibt die vorgeschlagenen Kürzel nur beim Installieren und nur, wenn keine andere
// Erweiterung sie hat. Fehlen welche, weist das Popup einmal darauf hin (#338). Sind inzwischen
// alle von Hand gesetzt, verschwindet der Hinweis ganz.
async function missingShortcuts() {
  const commands = chrome.runtime.getManifest().commands || {};
  const set = new Set((await chrome.commands.getAll()).filter((c) => c.shortcut).map((c) => c.name));
  return Object.keys(commands).filter((name) => commands[name].suggested_key && !set.has(name));
}

async function shortcutsStillMissing() {
  const missing = await missingShortcuts().catch(() => null);
  if (missing && !missing.length) serial(() => chrome.storage.local.remove('shortcutHint'));
  return missing || [];
}

// ---------------------------------------------------------------- Nachrichten (Popup, Export und Import)

async function stateFor(windowId) {
  // Ein neues Fenster ordnet erst der geplante Abgleich zu, bis dahin wäre kein Workspace markiert (#379)
  if (due.reconcile !== undefined && !(await sess()).windowWs[windowId]) {
    await serial(async () => takeDue('reconcile') && (await reconcile())).catch(() => {});
  }
  // Alles nur gelesen: gleichzeitig, das Popup wartet darauf (#305)
  const [cfg, s, { stash, mains }, { backup }, local, backupError, auto, storage, unloadAfter] = await Promise.all([
    getConfig(),
    sess(),
    scan(),
    getBackup(),
    chrome.storage.local.get(['muteStash', 'deleted', 'setupHintOff', 'shortcutHint', 'nativeHost']),
    get1('session', 'backupError'),
    autoBackupState(),
    sessionUsage(),
    getUnloadAfter(),
  ]);
  const list = cfg.workspaces.map((ws) => {
    const { sw, showing } = windowsOf(ws.id, s, stash, mains);
    const b = backup[ws.id];
    // later: noch nicht angelegt (keepLater)
    const count = sw || showing.length ? (sw ? stashTabsOf(sw).length : 0) + showing.reduce((n, w) => n + movableTabsOf(w).length, 0) + (b?.later?.length || 0) : savedOf(b).length;
    return {
      ...ws,
      count,
      failed: b?.failed?.length || 0,
      audible: audibleOf(ws.id, s, stash, mains).length,
      silenced: silencedOf(ws.id, s, stash, mains, !!local.muteStash).length,
      // Zeigt dieses Fenster den Workspace selbst, steht die Tab-Zahl da (#220)
      elsewhere: s.windowWs[windowId] !== ws.id && showing.some((w) => w.id !== windowId),
      // Tabs in der Ablage eines gezeigten Workspace holt ein Klick (#382)
      stashed: showing.length && sw ? stashTabsOf(sw).length : 0,
    };
  });
  // Zuletzt gelöscht oder mit einem von mehreren Fenstern geschlossen (#395)
  const undo = undoable(local.deleted, cfg, s, stash, mains, backup);
  return {
    workspaces: list,
    deleted: undo.length ? undo.map((d) => d.ws.name) : null,
    deletedClosed: undo.some((d) => d.closed),
    current: s.windowWs[windowId] || null,
    colors: COLORS,
    backupError: backupError || null,
    storage,
    muteStash: !!local.muteStash,
    unloadAfter,
    unloadChoices: UNLOAD_CHOICES,
    autoBackupError: auto.error,
    // Ob native-host.sh zuletzt antwortete (true), der Browser ihn nicht kennt (false) oder es noch
    // keinen Versuch gab (null). Ohne ihn zeigt das Popup den Befehl, der alles einrichtet.
    nativeHost: typeof local.nativeHost === 'boolean' ? local.nativeHost : null,
    setupHintOff: !!local.setupHintOff,
    missingShortcuts: local.shortcutHint ? await shortcutsStillMissing() : [],
  };
}

// Nachrichten: Typ → Ausführung. u: als Aktion (userAction), s: in der Reihe (serial), sonst direkt
const u = (f) => (m) => userAction(() => f(m));
const q = (f) => (m) => serial(() => f(m));
const removeLocal = (key) => () => chrome.storage.local.remove(key);
const MESSAGES = {
  state: (m) => stateFor(m.windowId),
  // Wartet auf native-host.sh. Das Popup fragt state getrennt ab, um nicht darauf zu warten.
  token: async () => {
    const token = await serial(ensureToken);
    return { token, nativeHost: await deliverKey(token) };
  },
  kwinStatus: () => kwinStatus(),
  switch: u((m) => switchTo(m.windowId, m.wsId)),
  show: (m) => userActionShown((shown) => showWs(m.windowId, m.wsId, shown)),
  create: u((m) => createWs(m.name)),
  update: u((m) => updateWs(m.wsId, m.patch)),
  reorder: u((m) => reorderWs(m.ids)),
  delete: u((m) => deleteWorkspaces([m.wsId])),
  undoDelete: u(() => undoDelete()),
  forgetDeleted: q(removeLocal('deleted')),
  moveTab: u((m) => moveTabToWs(m.tabId, m.wsId)),
  retry: u((m) => retryFailed(m.windowId, m.wsId)),
  dismiss: u((m) => dismissFailed(m.wsId)),
  mute: u((m) => muteWs(m.wsId, true)),
  unmute: u((m) => muteWs(m.wsId, false)),
  muteStash: u((m) => setLocal({ muteStash: !!m.on })),
  unloadAfter: q((m) => setUnloadAfter(m.minutes)),
  autoBackupState: () => autoBackupState(),
  // Die Exportseite nennt gleich die erste Datei
  autoBackup: async (m) => {
    await (await userAction(() => setAutoBackup(m.days)))?.done;
    return autoBackupState();
  },
  autoBackupNow: async () => {
    await (await userAction(() => autoBackupIfDue(true)))?.done;
    return null;
  },
  hideSetupHint: q(() => chrome.storage.local.set({ setupHintOff: true })),
  hideShortcutHint: q(removeLocal('shortcutHint')),
  openShortcuts: q(async () => {
    await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    await chrome.storage.local.remove('shortcutHint');
  }),
  export: u(exportAll),
  earlier: () => earlierStates(),
  earlierText: (m) => earlierText(m.at),
  importPreview: u((m) => previewImport(m.text)),
  import: (m, sender) =>
    userAction(async () => {
      try {
        return await importExchange(m.text, m.mode, m.confirmed);
      } finally {
        // Beim Ersetzen holt das Wechseln ein Hauptfenster nach vorn: die Importseite zurückholen
        if (sender.tab) await chrome.windows.update(sender.tab.windowId, { focused: true }).catch(() => {});
      }
    }),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => Object.hasOwn(MESSAGES, msg.type) ? MESSAGES[msg.type](msg, sender) : undefined)().then(
    (r) => reply({ ok: true, result: r }),
    (e) => reply({ ok: false, error: String(e) }),
  );
  return true;
});

// ---------------------------------------------------------------- Start

chrome.runtime.onInstalled.addListener(({ reason }) => {
  serial(buildMenus);
  if (reason === 'install') {
    serial(async () => (await missingShortcuts()).length && chrome.storage.local.set({ shortcutHint: true })).catch((e) =>
      console.warn('[workspaces] Tastenkürzel nicht geprüft', e),
    );
  }
  // Nach einem Update aus dem Chrome Web Store zieht native-host.sh KWin-Skript und sich selbst nach
  if (reason === 'update' && !INCOGNITO) kwinStatus().catch((e) => console.debug('[workspaces] KWin-Skript nicht geprüft', e));
});
chrome.runtime.onStartup.addListener(() => {
  const done = serial(async () => {
    await keepEarlier().catch((e) => console.warn('[workspaces] Früheren Stand nicht aufgehoben', e));
    // Fenster- und Tab-IDs gelten nur innerhalb einer Browsersitzung. Gelöschte Workspaces lassen
    // sich nur bis zum nächsten Browserstart zurückholen.
    await chrome.storage.local.remove(['stashWins', 'stashMuted', 'deleted', 'pendingFeed', 'pendingStash', 'pendingMove', 'discarding', 'pendingSwitch', 'pendingDelete', 'pendingStart']);
    syncLocalCache(null, ['stashWins', 'stashMuted']);
    noteStashWins(null);
    // Unterscheidet echten Browserstart vom Neuladen der Erweiterung (repairFromBackup)
    await chrome.storage.session.set({ browserStart: true });
    const backupWindows = await get1('local', 'backupWindows');
    if (backupWindows) await setLocal({ backupWindows: backupWindows.map(({ id, ...e }) => e) });
    await buildMenus();
  });
  // Bei jedem Browserstart repariert native-host.sh ein KWin-Skript, das nicht läuft, den
  // Schlüssel nicht kennt oder älter ist
  kwinStatus(true).catch((e) => console.debug('[workspaces] KWin-Skript nicht geprüft', e));
  return done;
});
// Bei jedem Start, damit auch eine ältere Installation ihren Schlüssel bekommt, außerhalb der Reihe:
// Bis install.sh fertig ist, vergehen Sekunden. Nach einem Fehlschlag erst nach einer Weile (#350).
serial(ensureToken).then((token) => deliverKey(token, true));
// onInstalled und onStartup kommen in der Inkognito-Instanz nicht an
if (INCOGNITO) serial(buildMenus);
serial(() => scheduleUnload()); // ohne das Ergebnis der Aufgabe davor als changed
serial(scheduleAutoBackup);
reconcileDue().then(
  (due) => due && scheduleReconcile(),
  () => scheduleReconcile(),
);
