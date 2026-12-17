// Workspaces für Helium – Service Worker: Ereignisse, Nachrichten und Start

importScripts(
  'incognito.js', 'i18n.js', 'label.js', 'exchange.js', 'core.js', 'unload.js', 'restore.js', 'switch.js',
  'workspaces.js', 'backup.js', 'reconcile.js', 'export-import.js', 'autobackup.js', 'icons.js', 'sound.js', 'menus.js',
);

// ---------------------------------------------------------------- Ereignisse

chrome.windows.onCreated.addListener((win) => onWindowCreated(win.id), { windowTypes: ['normal'] });
chrome.windows.onRemoved.addListener((id) => serial(() => onWindowRemoved(id)), { windowTypes: ['normal'] });

chrome.windows.onFocusChanged.addListener((winId) => {
  if (winId === chrome.windows.WINDOW_ID_NONE) return;
  serial(async () => {
    try {
      await onSwapFocused(winId);
      const { windowWs, lastMain } = await getS(['windowWs', 'lastMain']);
      const ws = windowWs?.[winId];
      if (!ws) return;
      if (lastMain !== winId) await setSession({ lastMain: winId });
      if ((await get1L('lastWs')) === ws) return; // nur bei Änderung speichern (#304)
      await setLocal({ lastWs: ws });
      await setGlobalIcon();
    } catch (e) {
      warn('Fokuswechsel nicht gespeichert', e);
    }
  });
});

// Nur lastTab schreiben, und nur bei Änderung (#349)
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  if (switching) return;
  serial(async () => {
    const { windowWs = {}, lastTab = {} } = await getS(['windowWs', 'lastTab']);
    const ws = windowWs[windowId];
    if (!ws) return showStashTab(tabId);
    if (lastTab[ws] === tabId) return;
    const tab = await getTab(tabId);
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

async function tabArrived(tabId, windowId) {
  scheduleSnapshot(null, windowId);
  const ws = (await sess()).windowWs[windowId];
  if (ws) await setTabIcon(tabId, ws);
  else await scheduleMute();
}

chrome.tabs.onAttached.addListener((tabId, { newWindowId }) => !switching && tabArrived(tabId, newWindowId));
chrome.tabs.onCreated.addListener(async (tab) => {
  if (switching) ownTabs.add(tab.id);
  else await tabArrived(tab.id, tab.windowId);
  if (await startCopiesKept.get()) scheduleReconcile();
});

chrome.tabs.onRemoved.addListener((tabId, info) => {
  forgetTabIcon(tabId);
  unloadLaterTake([tabId]).catch(noop);
  if (info.isWindowClosing) {
    if (!isClosing(info.windowId)) closing.set(info.windowId, Date.now());
    return;
  }
  scheduleSnapshot(null, info.windowId);
  if (!switching) noteClosed(tabId, info.windowId);
  // Nur ein Tab in einer Ablage kann die Ablage-Seite gewesen sein (#159)
  stashMetaKept.get().then(({ stashWins }) => info.windowId in stashWins && scheduleReconcile(), scheduleReconcile);
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status || info.url) forgetTabIcon(tabId);
  if (info.pinned !== undefined || info.groupId !== undefined) scheduleSnapshot(null, tab?.windowId ?? null);
  else if (info.url) scheduleSnapshot(tab);
  if (info.audible === false) noteSilent(tabId);
  if (!switching && info.discarded === false) scheduleMute(); // entladener Tab lädt wieder (#390)
  if (info.status !== 'complete') return;
  if ((await unloadLaterIds()).has(tabId)) {
    unloadRestoredSoon(tabId);
    scheduleFeed();
  }
  const ws = (await sess()).windowWs[tab.windowId];
  if (ws) await setTabIcon(tabId, ws);
});
chrome.tabs.onMoved.addListener((_, info) => scheduleSnapshot(null, info?.windowId ?? null));
chrome.tabs.onReplaced.addListener((added, removed) => {
  forgetTabIcon(removed);
  if (ownDiscards.has(removed)) return serial(() => replacedWhileDiscarding(removed, added));
  serial(() => replaceTabId(removed, added));
  scheduleSnapshot(null, null);
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'unload') serial(unloadStashes);
  if (a.name === 'autoBackup') userAction(() => autoBackupIfDue());
});
chrome.tabGroups.onUpdated.addListener((g) => scheduleSnapshot(null, g?.windowId ?? null));

// Schnell wiederholte Tastenkürzel zusammenfassen (#300, #352)
let keyJob = null;
function keySwitch(windowId, kind, n, tabId) {
  if (keyJob?.windowId === windowId && keyJob.kind === kind && keyJob.tabId === tabId && keyJob.seq === userActions) {
    keyJob.n = kind === 'rel' ? keyJob.n + n : n;
    return;
  }
  const job = { windowId, kind, n, tabId };
  const done = () => keyJob === job && (keyJob = null);
  userAction(async () => {
    done();
    await stepWs(windowId, kind, job.n, tabId);
  }).catch(done);
  job.seq = userActions;
  keyJob = job;
}

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  const windowId = tab?.windowId || (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;
  if (cmd === 'last-workspace') return userAction(() => switchToLast(windowId));
  const m = /^(switch|move-tab|next|prev)-?(workspace|next|prev|[1-9])?$/.exec(cmd);
  if (!m) return;
  const move = m[1] === 'move-tab';
  const what = move || m[1] === 'switch' ? m[2] : m[1];
  const tabId = move ? (tab?.id ?? (await chrome.tabs.query({ active: true, windowId }))[0]?.id) : undefined;
  if (move && tabId === undefined) return;
  keySwitch(windowId, what === 'next' || what === 'prev' ? 'rel' : 'idx', what === 'next' ? 1 : what === 'prev' ? -1 : what - 1, tabId);
});

// Einmaliger Hinweis auf belegte Standard-Tastenkürzel (#338)
async function missingShortcuts() {
  const commands = chrome.runtime.getManifest().commands || {};
  const set = new Set((await chrome.commands.getAll()).filter((c) => c.shortcut).map((c) => c.name));
  return Object.keys(commands).filter((name) => commands[name].suggested_key && !set.has(name));
}
async function shortcutsStillMissing() {
  const missing = await missingShortcuts().catch(() => null);
  if (missing && !missing.length) serial(() => delLocal('shortcutHint'));
  return missing || [];
}

// ---------------------------------------------------------------- Nachrichten

async function stateFor(windowId) {
  if (due.reconcile !== undefined && !(await sess()).windowWs[windowId]) {
    await serial(async () => takeDue('reconcile') && (await reconcile())).catch(noop); // #379
  }
  const [cfg, s, { stash, mains }, { backup }, local, backupError, auto, storage, unloadAfter] = await Promise.all([
    getConfig(),
    sess(),
    scan(),
    getBackup(),
    getL(['muteStash', 'deleted', 'setupHintOff', 'shortcutHint', 'nativeHost']),
    get1S('backupError'),
    autoBackupState(),
    sessionUsage(),
    getUnloadAfter(),
  ]);
  const workspaces = cfg.workspaces.map((ws) => {
    const { sw, showing } = windowsOf(ws.id, s, stash, mains);
    const b = backup[ws.id];
    const count = sw || showing.length ? tabsOfWins(sw, showing).length + (b?.later?.length || 0) : savedOf(b).length;
    return {
      ...ws,
      count,
      failed: b?.failed?.length || 0,
      audible: audibleOf(ws.id, s, stash, mains).length,
      silenced: silencedOf(ws.id, s, stash, mains, !!local.muteStash).length,
      elsewhere: s.windowWs[windowId] !== ws.id && showing.some((w) => w.id !== windowId), // #220
      stashed: showing.length && sw ? stashTabsOf(sw).length : 0, // #382
    };
  });
  const undo = undoable(local.deleted, cfg, s, stash, mains, backup); // #395
  return {
    workspaces,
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
    nativeHost: typeof local.nativeHost === 'boolean' ? local.nativeHost : null,
    setupHintOff: !!local.setupHintOff,
    missingShortcuts: local.shortcutHint ? await shortcutsStillMissing() : [],
  };
}

const u = (f) => (m) => userAction(() => f(m));
const q = (f) => (m) => serial(() => f(m));
const MESSAGES = {
  state: (m) => stateFor(m.windowId),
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
  undoDelete: u(undoDelete),
  forgetDeleted: q(() => delLocal('deleted')),
  moveTab: u((m) => moveTabToWs(m.tabId, m.wsId)),
  retry: u((m) => retryFailed(m.windowId, m.wsId)),
  dismiss: u((m) => dismissFailed(m.wsId)),
  mute: u((m) => muteWs(m.wsId, true)),
  unmute: u((m) => muteWs(m.wsId, false)),
  muteStash: u((m) => setLocal({ muteStash: !!m.on })),
  unloadAfter: q((m) => setUnloadAfter(m.minutes)),
  autoBackupState,
  autoBackup: async (m) => {
    await (await userAction(() => setAutoBackup(m.days)))?.done;
    return autoBackupState();
  },
  autoBackupNow: async () => {
    await (await userAction(() => autoBackupIfDue(true)))?.done;
    return null;
  },
  hideSetupHint: q(() => setLocal({ setupHintOff: true })),
  hideShortcutHint: q(() => delLocal('shortcutHint')),
  openShortcuts: q(async () => {
    await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    await delLocal('shortcutHint');
  }),
  export: u(exportAll),
  earlier: earlierStates,
  earlierText: (m) => earlierText(m.at),
  importPreview: u((m) => previewImport(m.text)),
  import: (m, sender) =>
    userAction(async () => {
      try {
        return await importExchange(m.text, m.mode, m.confirmed);
      } finally {
        if (sender.tab) await focusWin(sender.tab.windowId);
      }
    }),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => (Object.hasOwn(MESSAGES, msg.type) ? MESSAGES[msg.type](msg, sender) : undefined))().then(
    (r) => reply({ ok: true, result: r }),
    (e) => reply({ ok: false, error: String(e) }),
  );
  return true;
});

// ---------------------------------------------------------------- Start

chrome.runtime.onInstalled.addListener(({ reason }) => {
  serial(buildMenus);
  if (reason === 'install') serial(async () => (await missingShortcuts()).length && setLocal({ shortcutHint: true })).catch((e) => warn('Tastenkürzel nicht geprüft', e));
  if (reason === 'update' && !INCOGNITO) kwinStatus().catch((e) => console.debug('[workspaces] KWin-Skript nicht geprüft', e));
});
chrome.runtime.onStartup.addListener(() => {
  const done = serial(async () => {
    await keepEarlier().catch((e) => warn('Früheren Stand nicht aufgehoben', e));
    await delLocal(['stashWins', 'stashMuted', 'deleted', ...LOCAL_MARKS]);
    await setSession({ browserStart: true });
    const backupWindows = await get1L('backupWindows');
    if (backupWindows) await setLocal({ backupWindows: backupWindows.map(({ id, ...e }) => e) });
    await buildMenus();
  });
  kwinStatus(true).catch((e) => console.debug('[workspaces] KWin-Skript nicht geprüft', e));
  return done;
});
serial(ensureToken).then((token) => deliverKey(token, true)); // außerhalb der Reihe (#350)
if (INCOGNITO) serial(buildMenus);
serial(() => scheduleUnload());
serial(scheduleAutoBackup);
reconcileDue().then((due) => due && scheduleReconcile(), scheduleReconcile);
