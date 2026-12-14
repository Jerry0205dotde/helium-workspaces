const listEl = $('list'), controlsEl = $('controls'), errorEl = $('error'), unloadEl = $('unload');
let windowId, activeTabId, marked = 1, state, editing = null, busy = false, kwin = null, nativeHost;

localize();
listEl.ariaLabel = tr('extName');

const COLOR_NAMES = {
  '#3b82f6': tr('colorBlue'), '#ef4444': tr('colorRed'), '#22c55e': tr('colorGreen'), '#f59e0b': tr('colorOrange'),
  '#a855f7': tr('colorPurple'), '#ec4899': tr('colorPink'), '#14b8a6': tr('colorTeal'), '#64748b': tr('colorGray'),
};
const titled = (t) => ({ title: t, 'aria-label': t });
const byFocus = (k, root = document) => k && root.querySelector(`[data-focus="${CSS.escape(k)}"]`);
const btn = (cls, focusKey, props, ...children) => h('button', { class: cls, type: 'button', 'data-focus': focusKey, ...props }, ...children);
const cmdLine = (cmd, id) => h('div', 'cmd-line', h('code', null, cmd), bindCopy(btn('btn', id, {}, tr('copy')), cmd));
const saveSetting = (msg, focus) => run(tr('saving'), tr('settingFailed'), msg, { focus });
const openShortcuts = () => run(tr('opening'), tr('openShortcutsFailed'), { type: 'openShortcuts' }, { close: true });
const reorder = (ids, focus) => run(tr('reordering'), tr('reorderFailed'), { type: 'reorder', ids }, { focus });
const load = async () => { state = await send({ type: 'state', windowId }); render(); };

function setBusy(text) {
  busy = !!text;
  controlsEl.disabled = busy;
  controlsEl.setAttribute('aria-busy', String(busy));
  document.body.classList.toggle('busy', busy);
  $('status').textContent = text || '';
}

// Sperrt Bedienung, speichert zuerst ein wartendes Feld und lädt danach den Stand neu
async function run(busyText, failText, fn, { close = false, focus } = {}) {
  if (pending && !(await flush())) return false;
  if (busy) return false;
  setBusy(busyText);
  setBox(errorEl);
  try {
    await (typeof fn === 'function' ? fn() : send(fn));
    if (close) return window.close();
    await load();
    return true;
  } catch (e) {
    const fresh = windowId !== undefined && (await load().then(() => true, () => false));
    showError(errorEl, failText, e, !fresh && h('button', { class: 'btn', onclick: start }, tr('reload')));
    return false;
  } finally {
    setBusy(null);
    restoreFocus(focus);
  }
}

// role="alert"/"status" (#397): nur bei geänderten Daten neu füllen, Status bleibt sichtbar leer
function fillAlert(box, data, make) {
  const key = data ? JSON.stringify(data) : '';
  if (box.dataset.shown === key) return;
  box.dataset.shown = key;
  if (box.role !== 'status') box.hidden = !key;
  box.replaceChildren(...(key ? make() : []));
}

const renderKey = () => ($('key').hidden = !(nativeHost ?? state?.nativeHost ?? false));
// Nur wenn native-host.sh fehlt, z. B. nach Web-Store-Installation (#357)
const renderSetupHint = () => fillAlert($('setup-hint'), (nativeHost ?? state.nativeHost) === false && !state.setupHintOff, () => [
  h('div', 'setup-head', h('p', 'msg', tr('setupHint')),
    btn('btn', 'setup-hide', { ...titled(tr('setupHintHide')), onclick: () => saveSetting({ type: 'hideSetupHint' }, ['transfer']) }, '✕')),
  h('p', null, tr('setupHintHow')), cmdLine(SETUP_CMD, 'setup-copy'),
]);
// Hinweis, wenn KWin Ablagen nicht verstecken kann (#353)
const renderKwinHint = () => fillAlert($('kwin-hint'), kwin, () => {
  const msg = { notLoaded: tr('kwinNotLoaded'), keyUnknown: tr('kwinKeyUnknown'), outdated: tr('kwinOutdated', kwin.installed, kwin.version) }[kwin.problem];
  const cmd = kwin.problem === 'keyUnknown' && kwin.token ? `${SETUP_CMD} -s -- ${kwin.token}` : SETUP_CMD;
  return [h('p', 'msg', msg), h('p', null, tr('kwinFixHint')), cmdLine(cmd, 'kwin-copy')];
});

function renderAlerts() {
  const { backupError: be, autoBackupError: ae, storage: st, missingShortcuts: missing = [], deleted: names, deletedClosed: closed } = state;
  fillAlert($('backup-error'), be, () => [h('p', 'msg', tr('backupFailingSince', when(be.since))), h('p', null, tr('backupFailingHint')), h('p', 'detail', errorText(be.message))]);
  fillAlert($('auto-error'), ae, () => [
    h('p', 'msg', tr('autoFailed', when(ae.at))), h('p', null, tr('autoFailedHint')), linkedText('detail', errorText(ae.message)),
    btn('btn', 'backup-now', { onclick: () => run(tr('backingUp'), tr('backupNowFailed'), { type: 'autoBackupNow' }, { focus: ['backup-now', 'transfer'] }) }, tr('backupNow')),
  ]);
  renderSetupHint();
  renderKey();
  renderKwinHint();

  // Einmaliger Hinweis bei belegten Tastenkürzeln (#338)
  const cmds = missing.length && (chrome.runtime.getManifest().commands || {});
  setBox($('shortcut-hint'), missing.length && [
    h('span', 'tip-text', tr('shortcutHint', missing.map((n) => `${cmds[n]?.description || n}${cmds[n]?.suggested_key?.default ? ` (${cmds[n].suggested_key.default})` : ''}`).join(', '))),
    btn('btn', 'shortcut-setup', { onclick: openShortcuts }, tr('shortcutHintSetup')),
    btn('btn', 'shortcut-hide', { onclick: () => saveSetting({ type: 'hideShortcutHint' }) }, tr('shortcutHintHide')),
  ]);

  // Laufzeitspeicher: Warnung ab 98 %, Hinweis bei 1 MB (Chrome < 112)
  const showSt = !!st && (st.full || st.tight), stBox = $('storage-warning');
  const percent = showSt && Math.min(100, Math.floor((st.used / st.quota) * 100));
  const size = showSt && Math.round(st.quota / (1024 * 1024));
  stBox.className = showSt ? (st.full ? 'error' : 'warning') : '';
  fillAlert(stBox, showSt && { full: st.full, tight: st.tight, percent, size }, () => st.full
    ? [h('p', 'msg', tr('storageFull', percent)), h('p', null, tr('storageFullHint')), st.tight && h('p', 'detail', tr('storageFullUpdate'))].filter(Boolean)
    : [h('p', 'msg', tr('storageTight', size)), h('p', null, tr('storageTightHint')), h('p', 'detail', tr('storageUsed', percent))]);

  // Rückgängig für gelöschte Workspaces oder geschlossenes Fenster (#395)
  setBox($('undo'), names && [
    h('span', { class: 'undo-text', title: names.join(', ') },
      closed ? tr('closedOne', names[0]) : names.length === 1 ? tr('deletedOne', names[0]) : tr('deletedMany', plural(names.length, 'workspaces'))),
    btn('btn', 'undo', {
      title: closed ? tr('undoClosedTitle') : tr('undoTitle'),
      onclick: () => {
        const focus = ['undo'];
        run(tr('undoing'), closed ? tr('undoClosedFailed') : tr('undoFailed'), async () => {
          const id = await send({ type: 'undoDelete' });
          if (id) focus.unshift(`ws:${id}`);
        }, { focus });
      },
    }, tr('undo')),
    btn('btn', 'forget', { ...titled(closed ? tr('forgetClosed') : tr('forgetDeleted')), onclick: () => run(tr('discarding'), tr('forgetFailed'), { type: 'forgetDeleted' }) }, '✕'),
  ]);
}

function render(focus) {
  renderAlerts();
  $('mute-stash').checked = state.muteStash;
  fillSelect(unloadEl, state.unloadChoices, unloadLabel, state.unloadAfter);
  listEl.replaceChildren(...state.workspaces.map((ws, i) => {
    const cur = ws.id === state.current, edOpen = ws.id === editing, many = marked > 1, mvOff = cur || !activeTabId;
    const snd = ws.audible
      ? ['🔊', tr('muteTitle'), tr('muteLabel', ws.name), tr('muting'), tr('muteFailed'), 'mute']
      : ws.silenced && ['🔇', tr('unmuteTitle'), tr('unmuteLabel', ws.name), tr('unmuting'), tr('unmuteFailed'), 'unmute'];
    const row = h('div', {
      class: 'row', draggable: true,
      ondragstart: (e) => { e.dataTransfer.setData('text/plain', ws.id); li.classList.add('dragging'); },
      ondragend: () => li.classList.remove('dragging'),
    },
      btn('main', `ws:${ws.id}`, {
        // Voller Name im Tooltip, da lange Namen abgeschnitten werden (#162)
        title: i < 9 ? `${ws.name}\n${tr('keyN', i + 1)}` : ws.name,
        'aria-keyshortcuts': i < 9 && String(i + 1), 'aria-current': cur && 'true', onclick: () => switchTo(ws.id),
      }, badge(ws, { 'aria-hidden': 'true' }), h('span', 'name', ws.name), h('span', 'meta', ws.elsewhere ? tr('otherWindow') : plural(ws.count, 'tabs'))),
      snd && btn('icon-btn sound', `snd:${ws.id}`, {
        title: snd[1], 'aria-label': snd[2], onclick: () => run(snd[3], snd[4], { type: snd[5], wsId: ws.id }, { focus: [`ws:${ws.id}`] }),
      }, snd[0]),
      btn(mvOff ? 'icon-btn placeholder' : 'icon-btn', `mv:${ws.id}`, {
        title: many ? tr('moveTabsTitle', marked) : tr('moveTabTitle'),
        'aria-label': many ? tr('moveTabsLabel', marked, ws.name) : tr('moveTabLabel', ws.name),
        disabled: mvOff,
        onclick: () => run(many ? tr('movingTabs') : tr('movingTab'), many ? tr('moveTabsFailed') : tr('moveTabFailed'),
          { type: 'moveTab', tabId: activeTabId, wsId: ws.id }, { close: true }),
      }, '↪'),
      btn('icon-btn', `ed:${ws.id}`, {
        title: tr('edit'), 'aria-label': tr('editLabel', ws.name), 'aria-expanded': String(edOpen), 'aria-controls': `editor-${ws.id}`,
        onclick: () => { const open = editing !== ws.id; editing = open ? ws.id : null; render([open ? `name:${ws.id}` : `ed:${ws.id}`]); },
      }, '✎'),
    );
    const li = h('li', {
      class: [cur && 'current', edOpen && 'editing'].filter(Boolean).join(' '), 'data-id': ws.id, style: { '--ws': ws.color },
      ondragover: (e) => {
        e.preventDefault();
        // Am li messen statt offsetY am Kind (#292)
        const { top, height } = li.getBoundingClientRect(), after = e.clientY > top + height / 2;
        li.classList.toggle('drop-after', after);
        li.classList.toggle('drop-before', !after);
      },
      // Beim Wechsel zwischen Kindern desselben li bleibt die Marke (#292)
      ondragleave: (e) => { if (!li.contains(e.relatedTarget)) li.classList.remove('drop-after', 'drop-before'); },
      ondrop: (e) => {
        e.preventDefault();
        const from = e.dataTransfer.getData('text/plain'), after = li.classList.contains('drop-after');
        li.classList.remove('drop-after', 'drop-before');
        if (!from || from === ws.id) return;
        const ids = state.workspaces.map((w) => w.id).filter((id) => id !== from);
        ids.splice(ids.indexOf(ws.id) + (after ? 1 : 0), 0, from);
        reorder(ids);
      },
    }, row, ws.failed && failedNote(ws), edOpen && editor(ws, i));
    return li;
  }));
  if (!busy) restoreFocus(focus);
}

// Fokus-Schlüssel und verzögertes Speichern beim Verlassen eines Feldes per Klick
let focusKey = null, pressed = false, pending = null;
document.addEventListener('focusin', (e) => (focusKey = e.target.dataset?.focus ?? null));
document.addEventListener('focusout', (e) => { if (e.relatedTarget) focusKey = e.relatedTarget.dataset?.focus ?? null; });
document.addEventListener('pointerdown', () => (pressed = true), true);
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { pressed = false; setTimeout(flush); }, true);
const saveOnLeave = (save) => (pressed ? (pending = save) : save());
const flush = async () => { const save = pending; pending = null; return !save || save(); };

// Erster Klick fragt nach, Doppelklick bestätigt nicht
function confirmFirst(b, question, act) {
  b.addEventListener('click', async (e) => {
    if (e.detail > 1) return;
    if (b.classList.contains('confirm')) return act();
    if (pending && !(await flush())) return;
    const t = b.isConnected ? b : byFocus(b.dataset.focus);
    if (!t || t.disabled) return;
    t.classList.add('confirm');
    t.textContent = question;
  });
}

function restoreFocus(keys = [focusKey]) {
  if ((document.activeElement && document.activeElement !== document.body) || !keys.some(Boolean)) return;
  for (const k of keys) {
    const t = byFocus(k);
    if (t && !t.matches(':disabled')) return t.focus();
  }
  (byFocus(`ws:${state?.current || ''}`, listEl) || listEl.querySelector('.main'))?.focus();
}

function failedNote(ws) {
  const dismiss = btn('btn danger', `dismiss:${ws.id}`, { title: tr('discardTitle') }, tr('discard'));
  confirmFirst(dismiss, tr('confirm'), () =>
    run(tr('discarding'), tr('discardFailed'), { type: 'dismiss', wsId: ws.id }, { focus: [`dismiss:${ws.id}`, `ws:${ws.id}`] }));
  return h('div', 'failed',
    h('span', 'failed-text', plural(ws.failed, 'tabsNotRestored')),
    btn('btn', `retry:${ws.id}`, {
      title: ws.id === state.current ? '' : tr('retryTitle'),
      onclick: () => run(tr('restoring'), tr('restoreFailed'), { type: 'retry', windowId, wsId: ws.id }, { focus: [`retry:${ws.id}`, `ws:${ws.id}`] }),
    }, tr('retry')),
    dismiss,
  );
}

function editor(ws, index) {
  const save = (patch, done, focus) =>
    run(tr('saving'), tr('saveFailed'), async () => { await send({ type: 'update', wsId: ws.id, patch }); done?.(); }, { focus });
  const field = (cls, focus, props, toPatch) => {
    const inp = h('input', {
      class: cls, 'data-focus': focus, ...props,
      onchange: () => saveOnLeave(() => save(toPatch(inp.value))),
      onkeydown: (e) => { if (e.key === 'Enter') save(toPatch(inp.value), () => (editing = null), [`ed:${ws.id}`]); },
    });
    return inp;
  };
  const move = (d) => {
    const ids = state.workspaces.map((w) => w.id);
    [ids[index], ids[index + d]] = [ids[index + d], ids[index]];
    reorder(ids, d < 0 ? [`up:${ws.id}`, `down:${ws.id}`] : [`down:${ws.id}`, `up:${ws.id}`]);
  };
  const delOff = state.workspaces.length < 2;
  const del = btn('btn danger', `del:${ws.id}`, { disabled: delOff, title: delOff && tr('deleteLastTitle') }, tr('delete'));
  confirmFirst(del, ws.count ? plural(ws.count, 'closeTabs') : tr('confirmDelete'), () =>
    run(tr('deleting'), tr('deleteFailed'), async () => { await send({ type: 'delete', wsId: ws.id }); editing = null; }, { focus: ['undo'] }));

  return h('div', {
    class: 'editor', id: `editor-${ws.id}`, role: 'group', 'aria-label': tr('editLabel', ws.name),
    onkeydown: (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // schließt sonst das ganze Popup
      editing = null;
      focusKey = `ed:${ws.id}`;
      render([`ed:${ws.id}`]);
    },
  },
    h('div', 'line',
      field('emoji-in', `emoji:${ws.id}`, { value: ws.emoji, placeholder: '☺', title: tr('emojiTitle'), 'aria-label': tr('emojiLabel') }, (v) => ({ emoji: firstChar(v) })),
      field('name-in', `name:${ws.id}`, { value: ws.name, maxLength: NAME_MAX, placeholder: tr('name'), 'aria-label': tr('name') }, (v) => ({ name: v })),
    ),
    h('div', { class: 'swatches', role: 'group', 'aria-label': tr('color') },
      ...state.colors.map((c) => btn(c === ws.color ? 'swatch sel' : 'swatch', `color:${ws.id}:${c}`, {
        style: { background: c }, ...titled(COLOR_NAMES[c] || c), 'aria-pressed': String(c === ws.color), onclick: () => save({ color: c }),
      })),
    ),
    h('div', 'actions',
      h('div', 'line',
        btn('btn', `up:${ws.id}`, { ...titled(tr('moveUp')), disabled: index === 0, onclick: () => move(-1) }, '↑'),
        btn('btn', `down:${ws.id}`, { ...titled(tr('moveDown')), disabled: index === state.workspaces.length - 1, onclick: () => move(1) }, '↓'),
      ),
      del,
    ),
  );
}

async function switchTo(id) {
  if (busy) return;
  // Beim eigenen Workspace nur, wenn seine Ablage Tabs hat (#382)
  if (id === state.current && !state.workspaces.find((w) => w.id === id)?.stashed) {
    if (await flush()) window.close();
    return;
  }
  run(tr('switching'), tr('switchFailed'), { type: 'show', windowId, wsId: id }, { close: true });
}

$('add').addEventListener('click', async (e) => {
  if (e.detail > 1) return;
  const focus = ['add'];
  const ok = await run(tr('creating'), tr('createFailed'), async () => {
    const ws = await send({ type: 'create' });
    editing = ws.id;
    focus.unshift(`name:${ws.id}`);
  }, { focus });
  // Vorgeschlagenen Namen markieren, damit Tippen ihn ersetzt (#392)
  if (ok && document.activeElement?.dataset.focus === focus[0]) document.activeElement.select();
});
$('transfer').addEventListener('click', () => run(tr('opening'), tr('openTransferFailed'), async () => {
  const url = chrome.runtime.getURL('transfer.html'), [tab] = await chrome.tabs.query({ url });
  if (tab) await chrome.windows.update(tab.windowId, { focused: true });
  else await chrome.windows.create({ url, type: 'popup', width: 600, height: 720 });
}, { close: true }));
$('shortcuts').addEventListener('click', openShortcuts);
// Werte vorher festhalten, falls run() zuerst ein verlassenes Feld speichert und neu zeichnet
$('mute-stash').addEventListener('change', () => saveSetting({ type: 'muteStash', on: $('mute-stash').checked }, ['mute-stash']));
unloadEl.addEventListener('change', () => saveSetting({ type: 'unloadAfter', minutes: Number(unloadEl.value) }, ['unload']));

const keysLine = (text) => h('span', 'hint-line', ...text.split(/\[([^\]]+)\]/).map((s, i) => (i % 2 ? h('kbd', null, s) : s)));
const ARROWS = { Up: '↑', Down: '↓', Left: '←', Right: '→' };
const arrows = (s) => s.replace(/\b(Up|Down|Left|Right)\b/g, (k) => ARROWS[k]);

// Bedienhinweis unten mit aktuell vergebenen Kürzeln (#338)
function renderHint(keys = {}) {
  const parts = [tr('popupHint')], prev = keys['prev-workspace'], next = keys['next-workspace'];
  if (prev && next) {
    const cut = prev.lastIndexOf('+') + 1;
    const same = cut > 0 && cut === next.lastIndexOf('+') + 1 && prev.slice(0, cut) === next.slice(0, cut);
    parts.push(tr('hintCycle', same ? `${prev}/${next.slice(cut)}` : `${prev} / ${next}`));
  }
  if (keys['last-workspace']) parts.push(tr('hintLast', keys['last-workspace']));
  $('hint').replaceChildren(...[...parts, tr('hintMove')].map(keysLine));
}
renderHint();
chrome.commands.getAll().then(
  (all) => renderHint(Object.fromEntries(all.filter((c) => c.shortcut).map((c) => [c.name, arrows(c.shortcut)]))),
  (e) => console.debug('[workspaces] Kürzel unbekannt', e),
);

$('version').textContent = `v${chrome.runtime.getManifest().version}`;
showKey($('key-value'), $('key-copy')).then((r) => {
  if (typeof r?.nativeHost === 'boolean') nativeHost = r.nativeHost;
  renderKey();
  if (state) renderSetupHint();
});

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || !state || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const row = e.target.closest?.('.row'), mains = [...listEl.querySelectorAll('.main')];
    if (busy || e.shiftKey || (e.target !== document.body && !row) || !mains.length) return;
    e.preventDefault();
    const i = mains.indexOf(row ? row.querySelector('.main') : listEl.querySelector('li.current .main'));
    const step = e.key === 'ArrowDown' ? 1 : -1;
    return mains[i < 0 ? (step > 0 ? 0 : mains.length - 1) : (i + step + mains.length) % mains.length].focus();
  }
  const n = Number(e.key);
  if (n >= 1 && n <= 9 && state.workspaces[n - 1]) switchTo(state.workspaces[n - 1].id);
});

function start() {
  return run(tr('loading'), tr('loadFailed'), async () => {
    if (windowId !== undefined) return;
    // Eine Abfrage statt erst Fenster, dann Tabs (#305)
    const tabs = await chrome.tabs.query({ highlighted: true, currentWindow: true }), tab = tabs.find((t) => t.active);
    windowId = tabs[0]?.windowId ?? (await chrome.windows.getCurrent()).id;
    activeTabId = tab?.id;
    if (tab) marked = tabs.length;
  });
}
// Erst nach dem ersten Zustand, damit das Popup nicht langsamer öffnet (#353)
start().then(() => send({ type: 'kwinStatus' }).then(
  (s) => { kwin = s; renderKwinHint(); },
  (e) => console.debug('[workspaces] Zustand des KWin-Skripts unbekannt', e),
));
