const listEl = document.getElementById('list');
const addBtn = document.getElementById('add');
const controlsEl = document.getElementById('controls');
const statusEl = document.getElementById('status');
const errorEl = document.getElementById('error');
const backupErrorEl = document.getElementById('backup-error');
const autoErrorEl = document.getElementById('auto-error');
const autoHintEl = document.getElementById('auto-hint');
const shortcutHintEl = document.getElementById('shortcut-hint');
const kwinHintEl = document.getElementById('kwin-hint');
const storageEl = document.getElementById('storage-warning');
const muteStashEl = document.getElementById('mute-stash');
const undoEl = document.getElementById('undo');

let windowId;
let activeTabId;
let marked = 1; // Anzahl der markierten Tabs, ↪ verschiebt sie alle
let state;
let editing = null; // id des Workspace, der gerade bearbeitet wird
let busy = false; // läuft gerade eine Aktion?
let kwin = null; // was am KWin-Skript nicht stimmt (kwinStatus in core.js), null wenn nichts

localize();
listEl.ariaLabel = tr('extName');

const COLOR_NAMES = {
  '#3b82f6': tr('colorBlue'),
  '#ef4444': tr('colorRed'),
  '#22c55e': tr('colorGreen'),
  '#f59e0b': tr('colorOrange'),
  '#a855f7': tr('colorPurple'),
  '#ec4899': tr('colorPink'),
  '#14b8a6': tr('colorTeal'),
  '#64748b': tr('colorGray'),
};

// Schaltfläche mit Schlüssel, damit der Fokus das Neuzeichnen übersteht
function btn(cls, text, focusKey) {
  const b = el('button', cls, text);
  b.type = 'button';
  b.dataset.focus = focusKey;
  return b;
}

async function load() {
  state = await send({ type: 'state', windowId });
  render();
}

function setBusy(text) {
  busy = !!text;
  controlsEl.disabled = busy;
  controlsEl.setAttribute('aria-busy', String(busy));
  document.body.classList.toggle('busy', busy);
  statusEl.textContent = text || '';
}

function showError(text, err, stale) {
  const detail = errorText(err);
  const msg = el('p', 'msg', text);
  errorEl.replaceChildren(msg);
  if (detail) errorEl.append(el('p', 'detail', detail));
  if (stale) {
    const retry = el('button', 'btn', tr('reload'));
    retry.addEventListener('click', start);
    errorEl.append(retry);
  }
  errorEl.hidden = false;
}

// Führt eine Aktion aus: sperrt die Bedienung, zeigt Fehler an und lädt danach
// den tatsächlichen Zustand neu. Mit close schließt sich das Popup nur bei Erfolg.
// focus: Fokus-Schlüssel, die danach der Reihe nach versucht werden. Die Sperre
// nimmt allen Knöpfen den Fokus, deshalb wird er erst nach dem Entsperren gesetzt.
// Ergibt true, wenn die Aktion gelungen ist. Ein verlassenes Feld, das noch aufs
// Speichern wartet, wird zuerst gespeichert; misslingt das, unterbleibt die Aktion.
async function run(busyText, failText, fn, { close = false, focus } = {}) {
  if (pending && !(await flush())) return false;
  if (busy) return false;
  setBusy(busyText);
  errorEl.hidden = true;
  errorEl.replaceChildren();
  try {
    await fn();
    if (close) return window.close();
    await load();
    return true;
  } catch (e) {
    const fresh = windowId !== undefined && (await load().then(() => true, () => false));
    showError(failText, e, !fresh);
    return false;
  } finally {
    setBusy(null);
    restoreFocus(focus);
  }
}

// Hinweis mit role="alert" oder "status" (#397), gezeigt, solange data gesetzt ist. Ein Screenreader
// sagt ihn bei jeder Änderung seines Inhalts an, render() läuft aber nach jeder Aktion. Deshalb nur
// neu füllen, wenn sich data geändert hat, sonst käme dieselbe Warnung nach jedem Klick noch einmal.
// Ein Status wird nur angesagt, wenn er schon vor dem Befüllen sichtbar war, er bleibt deshalb leer
// statt versteckt.
function fillAlert(box, data, make) {
  const key = data ? JSON.stringify(data) : '';
  if (box.dataset.shown === key) return;
  box.dataset.shown = key;
  if (box.role !== 'status') box.hidden = !key;
  box.replaceChildren(...(key ? make() : []));
}

// Hinweis, solange die Sicherung nicht gespeichert werden kann
function renderBackupError() {
  const e = state.backupError;
  fillAlert(backupErrorEl, e, () => {
    const since = new Date(e.since).toLocaleString(tr('lang'), { dateStyle: 'short', timeStyle: 'short' });
    return [
      el('p', 'msg', tr('backupFailingSince', since)),
      el('p', null, tr('backupFailingHint')),
      el('p', 'detail', errorText(e.message)),
    ];
  });
}

// Hinweis, wenn die letzte automatische Sicherung als Datei gescheitert ist
function renderAutoError() {
  const e = state.autoBackupError;
  fillAlert(autoErrorEl, e, () => {
    const at = new Date(e.at).toLocaleString(tr('lang'), { dateStyle: 'short', timeStyle: 'short' });
    // Von selbst käme die nächste Sicherung erst nach dem eingestellten Abstand
    const now = btn('btn', tr('backupNow'), 'backup-now');
    now.addEventListener('click', () =>
      run(tr('backingUp'), tr('backupNowFailed'), () => send({ type: 'autoBackupNow' }), { focus: ['backup-now', 'transfer'] }));
    return [
      el('p', 'msg', tr('autoFailed', at)),
      el('p', null, tr('autoFailedHint')),
      linkedText('detail', errorText(e.message)),
      now,
    ];
  });
}

// Einmaliger Hinweis, solange die automatische Sicherung aus ist. Die Standardeinstellung
// bleibt „nie“, damit Helium nicht ungefragt Dateien in Downloads ablegt.
// Ohne native-host.sh scheitert sie, etwa in der Erweiterung aus dem Chrome Web Store ohne
// install.sh. Dann kein Hinweis (#357).
function renderAutoHint() {
  const show = state.autoHint && hasHost();
  autoHintEl.hidden = !show;
  if (!show) return autoHintEl.replaceChildren();
  const setup = btn('btn', tr('autoHintSetup'), 'auto-setup');
  setup.title = tr('autoHintSetupTitle');
  setup.addEventListener('click', openTransfer);
  const hide = btn('btn', '✕', 'auto-hide');
  hide.title = hide.ariaLabel = tr('autoHintHide');
  hide.addEventListener('click', () =>
    run(tr('saving'), tr('settingFailed'), () => send({ type: 'hideAutoHint' }), { focus: ['transfer'] }));
  autoHintEl.replaceChildren(el('span', 'tip-text', tr('autoHint')), setup, hide);
}

// Einmaliger Hinweis nach der Installation, wenn Chromium Kürzel aus dem Manifest nicht
// vergeben hat, weil eine andere Erweiterung sie belegt. Beide Knöpfe nehmen ihn weg (#338).
function renderShortcutHint() {
  const missing = state.missingShortcuts || [];
  shortcutHintEl.hidden = !missing.length;
  if (!missing.length) return shortcutHintEl.replaceChildren();
  const commands = chrome.runtime.getManifest().commands || {};
  const names = missing.map((name) => {
    const c = commands[name];
    // getManifest liefert die Beschreibung schon übersetzt
    const key = c?.suggested_key?.default;
    return `${c?.description || name}${key ? ` (${key})` : ''}`;
  });
  const setup = btn('btn', tr('shortcutHintSetup'), 'shortcut-setup');
  // Der neue Tab schließt das Popup, deshalb öffnet ihn die Hintergrundlogik und nimmt den Hinweis weg
  setup.addEventListener('click', () =>
    run(tr('opening'), tr('openShortcutsFailed'), () => send({ type: 'openShortcuts' }), { close: true }));
  const later = btn('btn', tr('shortcutHintHide'), 'shortcut-hide');
  later.addEventListener('click', () =>
    run(tr('saving'), tr('settingFailed'), () => send({ type: 'hideShortcutHint' })));
  shortcutHintEl.replaceChildren(el('span', 'tip-text', tr('shortcutHint', names.join(', '))), setup, later);
}

// Wort für die Shell, in einfachen Anführungszeichen, wenn es mehr als harmlose Zeichen enthält.
// ' und \ stehen außerhalb davon, fish wertet sie auch in einfachen Anführungszeichen aus.
const shellWord = (s) => (/^[\w./+-]+$/.test(s) ? s : `'${s.replace(/['\\]/g, (c) => `'\\${c}'`)}'`);

// Ein älterer native-host.sh nennt seinen Ordner nicht. Dann sucht der Befehl ihn dort, wo
// install.sh native-host.sh beim Browser angemeldet hat. Findet er nichts, landet cd im
// aktuellen Ordner, und die Prüfung auf native-host.sh bricht ab, statt ein fremdes install.sh zu starten.
const FIND_REPO = `"$(dirname "$(grep -ho '/[^"]*/native-host\\.sh' ~/.config/*/NativeMessagingHosts/helium_workspaces.json | head -n 1)")" && [ -f native-host.sh ]`;

// Befehl für install.sh, der aus jedem Ordner läuft, etwa aus ~ in einem neuen Terminal
const installCmd = (args) => `cd ${kwin.dir ? shellWord(kwin.dir) : FIND_REPO} && ./install.sh${args ? ` ${args}` : ''}`;

// Hinweis, wenn das KWin-Skript die Ablagen nicht verstecken kann (#353), mit fertigem Befehl
// und Knopf zum Kopieren
function renderKwinHint() {
  fillAlert(kwinHintEl, kwin, kwinHint);
}

function kwinHint() {
  const [msg, hint, cmd] = {
    notLoaded: [tr('kwinNotLoaded'), tr('kwinNotLoadedHint'), installCmd('')],
    keyUnknown: [tr('kwinKeyUnknown'), tr('kwinKeyUnknownHint'), installCmd(kwin.token)],
    outdated: [tr('kwinOutdated', kwin.installed, kwin.version), tr('kwinOutdatedHint'), installCmd('--update')],
  }[kwin.problem];
  const code = el('code', null, cmd);
  const copy = btn('btn', tr('copy'), 'kwin-copy');
  copy.addEventListener('click', () =>
    navigator.clipboard.writeText(cmd).then(
      () => (copy.textContent = tr('copied')),
      () => (copy.textContent = tr('copyFailed')),
    ));
  const line = el('div', 'cmd-line');
  line.append(code, copy);
  return [el('p', 'msg', msg), el('p', null, hint), line];
}

// Speicher für den Laufzeitzustand: Warnung ab 98 %, sonst ein Hinweis, wenn der Browser
// nur 1 MB davon hat (Chrome vor Version 112)
function renderStorage() {
  const st = state.storage;
  const show = !!st && (st.full || st.tight);
  const percent = show && Math.min(100, Math.floor((st.used / st.quota) * 100));
  const size = show && Math.round(st.quota / (1024 * 1024));
  storageEl.className = show ? (st.full ? 'error' : 'warning') : '';
  fillAlert(storageEl, show && { full: st.full, tight: st.tight, percent, size }, () =>
    st.full
      ? [el('p', 'msg', tr('storageFull', percent)), el('p', null, tr('storageFullHint')), ...(st.tight ? [el('p', 'detail', tr('storageFullUpdate'))] : [])]
      : [el('p', 'msg', tr('storageTight', size)), el('p', null, tr('storageTightHint')), el('p', 'detail', tr('storageUsed', percent))]);
}

// Wie lange ein Workspace nicht gezeigt sein muss, bis seine Tabs entladen werden
const unloadEl = document.getElementById('unload');

function renderUnload() {
  unloadEl.replaceChildren(...state.unloadChoices.map((m) => {
    const o = el('option', null, unloadLabel(m));
    o.value = String(m);
    return o;
  }));
  unloadEl.value = String(state.unloadAfter);
}

unloadEl.addEventListener('change', () => {
  const minutes = Number(unloadEl.value);
  run(tr('saving'), tr('settingFailed'), () => send({ type: 'unloadAfter', minutes }), { focus: ['unload'] });
});

// „Rückgängig“ für die zuletzt gelöschten Workspaces oder die Tabs eines geschlossenen Fensters (#395)
function renderUndo() {
  const names = state.deleted;
  const closed = state.deletedClosed;
  undoEl.hidden = !names;
  if (!names) return undoEl.replaceChildren();
  const text = closed ? tr('closedOne', names[0]) : names.length === 1 ? tr('deletedOne', names[0]) : tr('deletedMany', plural(names.length, 'workspaces'));
  const undo = btn('btn', tr('undo'), 'undo');
  undo.title = closed ? tr('undoClosedTitle') : tr('undoTitle');
  undo.addEventListener('click', () => {
    const focus = ['undo'];
    run(tr('undoing'), closed ? tr('undoClosedFailed') : tr('undoFailed'), async () => {
      const id = await send({ type: 'undoDelete' });
      if (id) focus.unshift(`ws:${id}`);
    }, { focus });
  });
  const hide = btn('btn', '✕', 'forget');
  hide.title = hide.ariaLabel = closed ? tr('forgetClosed') : tr('forgetDeleted');
  hide.addEventListener('click', () =>
    run(tr('discarding'), tr('forgetFailed'), () => send({ type: 'forgetDeleted' })));
  const label = el('span', 'undo-text', text);
  label.title = names.join(', ');
  undoEl.replaceChildren(label, undo, hide);
}

function render(focus) {
  renderBackupError();
  renderAutoError();
  renderAutoHint();
  renderKey();
  renderShortcutHint();
  renderKwinHint();
  renderStorage();
  renderUndo();
  muteStashEl.checked = state.muteStash;
  renderUnload();
  listEl.replaceChildren();
  state.workspaces.forEach((ws, i) => {
    const li = el('li');
    li.dataset.id = ws.id;
    if (ws.id === state.current) li.classList.add('current');
    li.style.setProperty('--ws', ws.color);
    if (ws.id === editing) li.classList.add('editing');

    const row = el('div', 'row');
    const main = btn('main', undefined, `ws:${ws.id}`);
    // Der volle Name, weil das Popup lange Namen mit … abschneidet (#162)
    main.title = ws.name;
    if (i < 9) {
      main.title += `\n${tr('keyN', i + 1)}`;
      main.setAttribute('aria-keyshortcuts', String(i + 1));
    }
    if (ws.id === state.current) main.setAttribute('aria-current', 'true');
    const meta = ws.elsewhere ? tr('otherWindow') : plural(ws.count, 'tabs');
    const icon = badge(ws);
    icon.ariaHidden = 'true'; // der Name steht daneben
    main.append(icon, el('span', 'name', ws.name), el('span', 'meta', meta));
    main.addEventListener('click', () => switchTo(ws.id));
    row.append(main);

    if (ws.audible) {
      const snd = btn('icon-btn sound', '🔊', `snd:${ws.id}`);
      snd.title = tr('muteTitle');
      snd.ariaLabel = tr('muteLabel', ws.name);
      snd.addEventListener('click', () =>
        run(tr('muting'), tr('muteFailed'), () =>
          send({ type: 'mute', wsId: ws.id }), { focus: [`ws:${ws.id}`] }));
      row.append(snd);
    } else if (ws.silenced) {
      const snd = btn('icon-btn sound', '🔇', `snd:${ws.id}`);
      snd.title = tr('unmuteTitle');
      snd.ariaLabel = tr('unmuteLabel', ws.name);
      snd.addEventListener('click', () =>
        run(tr('unmuting'), tr('unmuteFailed'), () =>
          send({ type: 'unmute', wsId: ws.id }), { focus: [`ws:${ws.id}`] }));
      row.append(snd);
    }

    const mv = btn('icon-btn', '↪', `mv:${ws.id}`);
    const many = marked > 1;
    mv.title = many ? tr('moveTabsTitle', marked) : tr('moveTabTitle');
    mv.ariaLabel = many ? tr('moveTabsLabel', marked, ws.name) : tr('moveTabLabel', ws.name);
    if (ws.id === state.current || !activeTabId) {
      mv.classList.add('placeholder');
      mv.disabled = true;
    }
    mv.addEventListener('click', () => {
      run(many ? tr('movingTabs') : tr('movingTab'), many ? tr('moveTabsFailed') : tr('moveTabFailed'), () =>
        send({ type: 'moveTab', tabId: activeTabId, wsId: ws.id }), { close: true });
    });
    row.append(mv);
    const ed = btn('icon-btn', '✎', `ed:${ws.id}`);
    ed.title = tr('edit');
    ed.ariaLabel = tr('editLabel', ws.name);
    ed.ariaExpanded = String(ws.id === editing);
    ed.setAttribute('aria-controls', `editor-${ws.id}`);
    ed.addEventListener('click', () => {
      const open = editing !== ws.id;
      editing = open ? ws.id : null;
      render([open ? `name:${ws.id}` : `ed:${ws.id}`]);
    });
    row.append(ed);

    li.append(row);
    if (ws.failed) li.append(failedNote(ws));
    if (ws.id === editing) li.append(editor(ws, i));

    // Ziehen zum Umsortieren
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', ws.id);
      li.classList.add('dragging');
    });
    row.addEventListener('dragend', () => li.classList.remove('dragging'));
    li.addEventListener('dragover', (e) => {
      e.preventDefault();
      // Am li messen: offsetY bezöge sich auf das Kind unter dem Zeiger (Name, Knopf) (#292)
      const { top, height } = li.getBoundingClientRect();
      const after = e.clientY > top + height / 2;
      li.classList.toggle('drop-after', after);
      li.classList.toggle('drop-before', !after);
    });
    // Beim Wechsel zwischen Kindern desselben li bleibt die Marke, sonst flackert sie (#292)
    li.addEventListener('dragleave', (e) => {
      if (li.contains(e.relatedTarget)) return;
      li.classList.remove('drop-after', 'drop-before');
    });
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = e.dataTransfer.getData('text/plain');
      const after = li.classList.contains('drop-after');
      li.classList.remove('drop-after', 'drop-before');
      if (!from || from === ws.id) return;
      const ids = state.workspaces.map((w) => w.id).filter((id) => id !== from);
      ids.splice(ids.indexOf(ws.id) + (after ? 1 : 0), 0, from);
      reorder(ids);
    });

    listEl.append(li);
  });
  if (!busy) restoreFocus(focus);
}

// Fokus-Ziel als Schlüssel (data-focus), damit es Neuzeichnen und Sperre übersteht.
// focusout kennt beim Weiter-Tabben schon das neue Ziel, auch wenn es wegen der
// Sperre den Fokus gar nicht mehr bekommt.
let focusKey = null;
document.addEventListener('focusin', (e) => (focusKey = e.target.dataset?.focus ?? null));
document.addEventListener('focusout', (e) => {
  if (e.relatedTarget) focusKey = e.relatedTarget.dataset?.focus ?? null;
});

// Felder speichern beim Verlassen. Verlässt man eines mit einem Klick, wartet das
// Speichern, bis der Klick ausgelöst ist: Sperre und Neuzeichnen würden ihn sonst
// verschlucken. Die Aktion des Klicks speichert das Feld dann zuerst (siehe run),
// sonst geschieht es gleich nach dem Klick.
let pressed = false;
let pending = null; // wartendes Speichern eines verlassenen Feldes
document.addEventListener('pointerdown', () => (pressed = true), true);
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => {
    pressed = false;
    setTimeout(flush); // erst nach dem click, den der Klick noch auslöst
  }, true);
}

function saveOnLeave(save) {
  if (pressed) pending = save;
  else save();
}

// Führt das wartende Speichern aus; ergibt true, wenn nichts wartet oder es gelang
async function flush() {
  const save = pending;
  pending = null;
  return !save || save();
}

// Erster Klick fragt nach, der zweite führt aus. Ein Doppelklick bestätigt nicht.
// Zeichnet ein wartendes Speichern die Liste neu, fragt die neue Schaltfläche nach.
function confirmFirst(b, question, act) {
  b.addEventListener('click', async (e) => {
    if (e.detail > 1) return;
    if (b.classList.contains('confirm')) return act();
    if (pending && !(await flush())) return;
    const t = b.isConnected ? b : document.querySelector(`[data-focus="${CSS.escape(b.dataset.focus)}"]`);
    if (!t || t.disabled) return;
    t.classList.add('confirm');
    t.textContent = question;
  });
}

// Setzt den Fokus, wenn er durch Neuzeichnen oder Sperre verloren ging.
function restoreFocus(keys = [focusKey]) {
  if (document.activeElement && document.activeElement !== document.body) return;
  if (!keys.some(Boolean)) return;
  for (const k of keys) {
    const t = k && document.querySelector(`[data-focus="${CSS.escape(k)}"]`);
    if (t && !t.matches(':disabled')) return t.focus();
  }
  // Ziel ist weg (z. B. gelöscht): auf den aktuellen Workspace ausweichen
  const t = listEl.querySelector(`[data-focus="ws:${CSS.escape(state?.current || '')}"]`)
    || listEl.querySelector('.main');
  t?.focus();
}

// Hinweis auf Tabs, die beim Wiederherstellen nicht angelegt werden konnten
function failedNote(ws) {
  const box = el('div', 'failed');
  const n = ws.failed;
  box.append(el('span', 'failed-text', plural(n, 'tabsNotRestored')));
  const retry = btn('btn', tr('retry'), `retry:${ws.id}`);
  retry.title = ws.id === state.current ? '' : tr('retryTitle');
  const dismiss = btn('btn danger', tr('discard'), `dismiss:${ws.id}`);
  dismiss.title = tr('discardTitle');
  retry.addEventListener('click', () =>
    run(tr('restoring'), tr('restoreFailed'), () =>
      send({ type: 'retry', windowId, wsId: ws.id }), { focus: [`retry:${ws.id}`, `ws:${ws.id}`] }));
  confirmFirst(dismiss, tr('confirm'), () =>
    run(tr('discarding'), tr('discardFailed'), () =>
      send({ type: 'dismiss', wsId: ws.id }), { focus: [`dismiss:${ws.id}`, `ws:${ws.id}`] }));
  box.append(retry, dismiss);
  return box;
}

function editor(ws, index) {
  const box = el('div', 'editor');
  box.id = `editor-${ws.id}`;
  box.role = 'group';
  box.ariaLabel = tr('editLabel', ws.name);

  const line = el('div', 'line');
  const emojiIn = el('input', 'emoji-in');
  emojiIn.dataset.focus = `emoji:${ws.id}`;
  emojiIn.placeholder = '☺';
  emojiIn.title = tr('emojiTitle');
  emojiIn.ariaLabel = tr('emojiLabel');
  emojiIn.value = ws.emoji;
  const nameIn = el('input', 'name-in');
  nameIn.dataset.focus = `name:${ws.id}`;
  nameIn.value = ws.name;
  nameIn.maxLength = NAME_MAX;
  nameIn.placeholder = nameIn.ariaLabel = tr('name');
  line.append(emojiIn, nameIn);

  const save = (patch, done, focus) =>
    run(tr('saving'), tr('saveFailed'), async () => {
      await send({ type: 'update', wsId: ws.id, patch });
      done?.();
    }, { focus });
  nameIn.addEventListener('change', () => saveOnLeave(() => save({ name: nameIn.value })));
  nameIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save({ name: nameIn.value }, () => (editing = null), [`ed:${ws.id}`]);
  });
  emojiIn.addEventListener('change', () => saveOnLeave(() => save({ emoji: firstChar(emojiIn.value) })));
  emojiIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save({ emoji: firstChar(emojiIn.value) }, () => (editing = null), [`ed:${ws.id}`]);
  });

  const sw = el('div', 'swatches');
  sw.role = 'group';
  sw.ariaLabel = tr('color');
  for (const c of state.colors) {
    const b = btn('swatch' + (c === ws.color ? ' sel' : ''), undefined, `color:${ws.id}:${c}`);
    b.style.background = c;
    b.title = b.ariaLabel = COLOR_NAMES[c] || c;
    b.ariaPressed = String(c === ws.color);
    b.addEventListener('click', () => save({ color: c }));
    sw.append(b);
  }

  const actions = el('div', 'actions');
  const moveBox = el('div', 'line');
  const up = btn('btn', '↑', `up:${ws.id}`);
  const down = btn('btn', '↓', `down:${ws.id}`);
  up.title = up.ariaLabel = tr('moveUp');
  down.title = down.ariaLabel = tr('moveDown');
  up.disabled = index === 0;
  down.disabled = index === state.workspaces.length - 1;
  const move = (d) => {
    const ids = state.workspaces.map((w) => w.id);
    [ids[index], ids[index + d]] = [ids[index + d], ids[index]];
    // Am Listenende wird die gedrückte Taste deaktiviert, dann zur anderen wechseln
    reorder(ids, d < 0 ? [`up:${ws.id}`, `down:${ws.id}`] : [`down:${ws.id}`, `up:${ws.id}`]);
  };
  up.addEventListener('click', () => move(-1));
  down.addEventListener('click', () => move(1));
  moveBox.append(up, down);

  const del = btn('btn danger', tr('delete'), `del:${ws.id}`);
  del.disabled = state.workspaces.length < 2;
  if (del.disabled) del.title = tr('deleteLastTitle');
  const question = ws.count ? plural(ws.count, 'closeTabs') : tr('confirmDelete');
  confirmFirst(del, question, () =>
    run(tr('deleting'), tr('deleteFailed'), async () => {
      await send({ type: 'delete', wsId: ws.id });
      editing = null;
    }, { focus: ['undo'] }));
  actions.append(moveBox, del);

  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // Sonst schließt Escape das ganze Popup
    e.preventDefault();
    editing = null;
    // Das Neuzeichnen entfernt ein geändertes Feld, dessen change dann speichert.
    // Der Fokus soll auch danach auf ✎ landen.
    focusKey = `ed:${ws.id}`;
    render([`ed:${ws.id}`]);
  });

  box.append(line, sw, actions);
  return box;
}

function reorder(ids, focus) {
  run(tr('reordering'), tr('reorderFailed'), () =>
    send({ type: 'reorder', ids }), { focus });
}

async function switchTo(id) {
  if (busy) return;
  // Beim eigenen Workspace nur, wenn seine Ablage Tabs hat, die hier fehlen (#382)
  if (id === state.current && !state.workspaces.find((w) => w.id === id)?.stashed) {
    if (await flush()) window.close();
    return;
  }
  run(tr('switching'), tr('switchFailed'), () =>
    send({ type: 'show', windowId, wsId: id }), { close: true });
}

addBtn.addEventListener('click', async (e) => {
  // Ein Doppelklick legt nur einen Workspace an.
  if (e.detail > 1) return;
  const focus = ['add']; // vorne das Namensfeld des neuen Workspace, sobald bekannt
  const ok = await run(tr('creating'), tr('createFailed'), async () => {
    const ws = await send({ type: 'create' });
    editing = ws.id;
    focus.unshift(`name:${ws.id}`);
  }, { focus });
  // Den vorgeschlagenen Namen markieren, damit Tippen ihn ersetzt (#392)
  const input = document.activeElement;
  if (ok && input?.dataset.focus === focus[0]) input.select();
});

// Export und Import laufen in einem eigenen Popup-Fenster, das zu keinem Workspace gehört
function openTransfer() {
  return run(tr('opening'), tr('openTransferFailed'), async () => {
    const url = chrome.runtime.getURL('transfer.html');
    const [tab] = await chrome.tabs.query({ url });
    if (tab) await chrome.windows.update(tab.windowId, { focused: true });
    else await chrome.windows.create({ url, type: 'popup', width: 600, height: 720 });
  }, { close: true });
}
document.getElementById('transfer').addEventListener('click', openTransfer);

// Die Kürzel-Seite des Browsers; der neue Tab schließt das Popup, deshalb öffnet ihn die Hintergrundlogik
document.getElementById('shortcuts').addEventListener('click', () =>
  run(tr('opening'), tr('openShortcutsFailed'), () => send({ type: 'openShortcuts' }), { close: true }));

// Den Wert vorher festhalten: Speichert run() zuerst ein verlassenes Feld, setzt dessen
// Neuzeichnen die Checkbox auf den alten Stand zurück
muteStashEl.addEventListener('change', () => {
  const on = muteStashEl.checked;
  run(tr('saving'), tr('settingFailed'), () =>
    send({ type: 'muteStash', on }), { focus: ['mute-stash'] });
});

// Zeile mit [Taste] als Tastenzeichen
function keysLine(text) {
  const line = el('span', 'hint-line');
  for (const [i, part] of text.split(/\[([^\]]+)\]/).entries()) line.append(i % 2 ? el('kbd', null, part) : part);
  return line;
}

const arrows = (s) => s.replace(/\bUp\b/g, '↑').replace(/\bDown\b/g, '↓').replace(/\bLeft\b/g, '←').replace(/\bRight\b/g, '→');

// Bedienhinweis unten. Die Kürzel für den ganzen Browser so, wie sie gerade vergeben sind:
// Man kann sie ändern, und eine andere Erweiterung kann sie belegt haben (#338).
const hintEl = document.getElementById('hint');
function renderHint(keys = {}) {
  const parts = [tr('popupHint')];
  const prev = keys['prev-workspace'];
  const next = keys['next-workspace'];
  if (prev && next) {
    const cut = prev.lastIndexOf('+') + 1;
    const same = cut > 0 && cut === next.lastIndexOf('+') + 1 && prev.slice(0, cut) === next.slice(0, cut);
    parts.push(tr('hintCycle', same ? `${prev}/${next.slice(cut)}` : `${prev} / ${next}`));
  }
  if (keys['last-workspace']) parts.push(tr('hintLast', keys['last-workspace']));
  parts.push(tr('hintMove'));
  hintEl.replaceChildren(...parts.map(keysLine));
}
renderHint();
chrome.commands.getAll().then(
  (all) => renderHint(Object.fromEntries(all.filter((c) => c.shortcut).map((c) => [c.name, arrows(c.shortcut)]))),
  (e) => console.debug('[workspaces] Kürzel unbekannt', e),
);

// Zeigt, welcher Stand nach git pull und Neuladen wirklich läuft
document.getElementById('version').textContent = `v${chrome.runtime.getManifest().version}`;

// Der Schlüssel für install.sh, nur wenn native-host.sh angemeldet ist (#357)
const keyEl = document.getElementById('key');
let nativeHost; // Antwort auf token, bis dahin gilt state.nativeHost vom letzten Versuch
const hasHost = () => nativeHost ?? state?.nativeHost ?? false;
function renderKey() {
  keyEl.hidden = !hasHost();
}
showKey(document.getElementById('key-value'), document.getElementById('key-copy')).then((r) => {
  const was = hasHost();
  if (typeof r?.nativeHost === 'boolean') nativeHost = r.nativeHost;
  if (hasHost() === was) return;
  renderKey();
  if (state) renderAutoHint();
});

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || !state) return;
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return moveSelection(e);
  // Strg+1 und Alt+1 sind Browserkürzel, keine Direktwahl
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const n = Number(e.key);
  if (n >= 1 && n <= 9 && state.workspaces[n - 1]) switchTo(state.workspaces[n - 1].id);
});

// ↑ / ↓ wählt in der Liste den vorherigen oder nächsten Workspace aus, Enter wechselt
// dorthin. Ohne Auswahl geht es vom aktuellen Workspace aus; am Ende geht es oben
// weiter. Im Editor bleiben die Pfeiltasten unberührt.
function moveSelection(e) {
  if (busy || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const row = e.target.closest?.('.row');
  if (e.target !== document.body && !row) return;
  const mains = [...listEl.querySelectorAll('.main')];
  if (!mains.length) return;
  e.preventDefault();
  const from = row ? row.querySelector('.main') : listEl.querySelector('li.current .main');
  const i = mains.indexOf(from);
  const step = e.key === 'ArrowDown' ? 1 : -1;
  const next = i < 0 ? (step > 0 ? 0 : mains.length - 1) : (i + step + mains.length) % mains.length;
  mains[next].focus();
}

function start() {
  return run(tr('loading'), tr('loadFailed'), async () => {
    if (windowId === undefined) {
      // Eine Abfrage statt erst des Fensters, dann seiner Tabs (#305): Markiert ist immer
      // mindestens der aktive Tab
      const tabs = await chrome.tabs.query({ highlighted: true, currentWindow: true });
      const tab = tabs.find((t) => t.active);
      windowId = tabs[0]?.windowId ?? (await chrome.windows.getCurrent()).id;
      activeTabId = tab?.id;
      if (tab) marked = tabs.length;
    }
  });
}

// Erst nach dem ersten Zustand, damit das Popup nicht langsamer öffnet. Nur hier, beim Öffnen:
// Die Hintergrundlogik fragt native-host.sh nie von sich aus (#353)
start().then(() =>
  send({ type: 'kwinStatus' }).then(
    (s) => {
      kwin = s;
      renderKwinHint();
    },
    (e) => console.debug('[workspaces] Zustand des KWin-Skripts unbekannt', e),
  ));
