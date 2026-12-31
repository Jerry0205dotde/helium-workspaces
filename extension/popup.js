const listEl = document.getElementById('list');
const addBtn = document.getElementById('add');
const controlsEl = document.getElementById('controls');
const statusEl = document.getElementById('status');
const errorEl = document.getElementById('error');
const backupErrorEl = document.getElementById('backup-error');
const autoErrorEl = document.getElementById('auto-error');
const setupHintEl = document.getElementById('setup-hint');
const shortcutHintEl = document.getElementById('shortcut-hint');
const kwinHintEl = document.getElementById('kwin-hint');
const storageEl = document.getElementById('storage-warning');
const muteStashEl = document.getElementById('mute-stash');
const wsKeysEl = document.getElementById('ws-keys');
const accentEl = document.getElementById('accent');
const accentOwnEl = document.getElementById('accent-own');
const undoEl = document.getElementById('undo');
const addTabEl = document.getElementById('add-tab');
const mainView = document.getElementById('main');
const settingsView = document.getElementById('settings');

let windowId;
let activeTabId;
let marked = 1; // Anzahl der markierten Tabs, der Pfeil verschiebt sie alle
let state;
let editing = null; // id des Workspace, der gerade bearbeitet wird
let fresh = false; // ist er gerade erst angelegt?
let unfolded = null; // im Editor aufgeklappt: 'emoji', 'color' (eigene Farbe) oder nichts
let busy = false; // läuft gerade eine Aktion?
let kwin = null; // was am KWin-Skript nicht stimmt (kwinStatus in core.js), null wenn nichts

localize();
// Bis zum ersten Zustand so hoch wie beim letzten Öffnen, sonst springt das Popup auf
mainView.style.minHeight = localStorage.getItem('height');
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

// Hex-Code aus einer Eingabe, auch ohne # und in der Kurzform „f80“; sonst null
function hexColor(text) {
  const hex = text.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(hex)) return '#' + hex.replace(/./g, '$&$&');
  return /^[0-9a-f]{6}$/.test(hex) ? '#' + hex : null;
}

// Häufige Themen von Workspaces, zusammen mit dem Anfangsbuchstaben zwei Reihen zu acht
const EMOJI = ['🏠', '💼', '🎓', '💻', '📚', '🛠️', '🎨', '🎵', '🎮', '🛒', '✈️', '💰', '📰', '💬', '⭐'];

// Schaltfläche mit Schlüssel, damit der Fokus das Neuzeichnen übersteht
function btn(cls, text, focusKey) {
  const b = el('button', cls, text);
  b.type = 'button';
  b.dataset.focus = focusKey;
  return b;
}

// Schaltfläche nur mit Symbol; der Titel ist auch ihr Name für Screenreader
function iconBtn(name, focusKey, title, label = title) {
  const b = btn('icon-btn', undefined, focusKey);
  b.append(icon(name));
  b.title = title;
  b.ariaLabel = label;
  return b;
}

async function load() {
  state = await send({ type: 'state', windowId });
  // Nach einer Aktion stimmen die Tabs der Suche nicht mehr
  index = null;
  if (words.length) loadIndex();
  render();
}

// Höhe fürs nächste Öffnen, nur in Ruhe. Der KWin-Hinweis kommt auch dann erst nach der Liste
new ResizeObserver(() => {
  if (!state || words.length || editing || mainView.hidden || !errorEl.hidden || !kwinHintEl.hidden) return;
  localStorage.setItem('height', `${mainView.offsetHeight}px`);
}).observe(mainView);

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
  const actions = el('div', 'error-actions');
  if (stale) {
    const retry = el('button', 'btn', tr('reload'));
    retry.addEventListener('click', start);
    actions.append(retry);
  }
  actions.append(...reportButton(text, err));
  if (actions.hasChildNodes()) errorEl.append(actions);
  // In der Ansicht, die gerade offen ist, und auch bei gescrollter Liste in Sicht
  const scroll = document.querySelector('.view:not([hidden]) .scroll');
  scroll.prepend(errorEl);
  errorEl.hidden = false;
  scroll.scrollTop = 0;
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
    restoreFocus(focus, !!focus);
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
      ...reportButton(tr('backupFailing'), e.message, tr('backupFailingSince', since)),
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
      run(tr('backingUp'), tr('backupNowFailed'), () => send({ type: 'autoBackupNow' }), { focus: ['backup-now', 'settings'] }));
    const actions = el('div', 'error-actions');
    actions.append(now, ...reportButton(tr('autoFailing'), e.message, tr('autoFailed', at)));
    return [
      el('p', 'msg', tr('autoFailed', at)),
      el('p', null, tr('autoFailedHint')),
      linkedText('detail', errorText(e.message)),
      actions,
    ];
  });
}

// Kopierknopf für einen Befehl
function copyBtn(cmd, id) {
  const copy = btn('btn', tr('copy'), id);
  copy.addEventListener('click', () =>
    navigator.clipboard.writeText(cmd).then(
      () => (copy.textContent = tr('copied')),
      () => (copy.textContent = tr('copyFailed')),
    ));
  return copy;
}

// Befehl in einer Zeile mit Knopf zum Kopieren
function cmdLine(cmd, id) {
  const line = el('div', 'cmd-line');
  line.append(el('code', null, cmd), copyBtn(cmd, id));
  return line;
}

// Nur wenn es nicht anders geht: Kennt der Browser native-host.sh nicht, etwa direkt nach der
// Installation aus dem Chrome Web Store, kann die Erweiterung nichts selbst einrichten. Dann
// der Befehl, der alles erledigt, bis der Host antwortet. Eingeklappt bleibt der Hinweis klein.
function renderSetupHint() {
  const missing = (nativeHost ?? state.nativeHost) === false;
  const open = !state.setupHintOff;
  fillAlert(setupHintEl, missing && { open }, () => {
    const toggle = btn('setup-toggle msg', tr('setupHint'), 'setup-toggle');
    toggle.append(icon('chevron'));
    toggle.ariaExpanded = String(open);
    toggle.addEventListener('click', () =>
      run(tr('saving'), tr('settingFailed'), () => send({ type: 'setupHint', open: !open }), { focus: ['setup-toggle'] }));
    // Auch eingeklappt steht da, was ohne die Einrichtung nicht geht
    if (!open) return [toggle, el('p', 'detail', tr('setupHintShort'))];
    return [toggle, el('p', null, tr('setupHintWhy')), el('p', null, tr('setupHintHow')), cmdLine(SETUP_CMD, 'setup-copy')];
  });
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

// Hinweis, wenn das KWin-Skript die Ablagen nicht verstecken kann (#353) und native-host.sh es
// nicht selbst reparieren konnte (kwinStatus in core.js). Der Befehl richtet alles neu ein.
function renderKwinHint() {
  fillAlert(kwinHintEl, kwin, () => {
    const msg = {
      notLoaded: tr('kwinNotLoaded'),
      keyUnknown: tr('kwinKeyUnknown'),
      outdated: tr('kwinOutdated', kwin.installed, kwin.version),
    }[kwin.problem];
    // Kennt das KWin-Skript den Schlüssel nicht, trägt der Befehl ihn gleich mit ein
    const cmd = kwin.problem === 'keyUnknown' && kwin.token ? `${SETUP_CMD} -s -- ${kwin.token}` : SETUP_CMD;
    return [el('p', 'msg', msg), el('p', null, tr('kwinFixHint')), cmdLine(cmd, 'kwin-copy')];
  });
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
  const hide = iconBtn('close', 'forget', closed ? tr('forgetClosed') : tr('forgetDeleted'));
  hide.addEventListener('click', () =>
    run(tr('discarding'), tr('forgetFailed'), () => send({ type: 'forgetDeleted' })));
  const label = el('span', 'undo-text', text);
  label.title = names.join(', ');
  undoEl.replaceChildren(label, undo, hide);
}

function render(focus) {
  renderBackupError();
  renderAutoError();
  renderSetupHint();
  renderKey();
  renderShortcutHint();
  renderKwinHint();
  renderStorage();
  renderUndo();
  muteStashEl.checked = state.muteStash;
  wsKeysEl.checked = state.wsKeys;
  renderKeysList();
  renderAccent();
  renderUnload();
  renderAddTab();
  listEl.replaceChildren();
  for (const ws of shownWorkspaces()) {
    const i = state.workspaces.indexOf(ws);
    const li = el('li');
    li.dataset.id = ws.id;
    if (ws.id === state.current) li.classList.add('current');
    li.style.setProperty('--ws', ws.color);
    if (ws.id === editing) li.classList.add('editing');

    const row = el('div', 'row');
    const main = btn('main', undefined, `ws:${ws.id}`);
    // Der volle Name, weil das Popup lange Namen mit … abschneidet (#162)
    main.title = ws.name;
    const key = state.wsKeys && ws.key;
    if (key) {
      main.title += `\n${tr('keyN', key.toUpperCase())}`;
      main.setAttribute('aria-keyshortcuts', key);
    }
    if (ws.id === state.current) main.setAttribute('aria-current', 'true');
    // In Ruhe steht rechts nur die Taste, wenn es eine gibt. Die Tabzahl daneben läse sich wie eine zweite,
    // sie kommt erst unter dem Zeiger oder mit dem Fokus, vorgelesen wird sie immer
    const meta = el('span', ws.elsewhere ? 'meta other' : 'meta', ws.elsewhere ? tr('otherWindow') : plural(ws.count, 'tabs'));
    main.ariaLabel = `${ws.name}, ${meta.textContent}`;
    // Beim Suchen gehören die Zeichen ins Suchfeld
    if (key && !words.length) main.dataset.key = key;
    const sign = badge(ws);
    sign.ariaHidden = 'true'; // der Name steht daneben
    main.append(sign, highlighted('name', ws.name), meta);
    main.addEventListener('click', () => switchTo(ws.id));
    row.append(main);

    const tail = el('div', 'tail');
    const actions = el('div', 'actions');
    // Der eigene Workspace hat die Tabs dieses Fensters schon
    if (ws.id !== state.current && activeTabId) {
      const many = marked > 1;
      const mv = iconBtn('move', `mv:${ws.id}`, many ? tr('moveTabsTitle', marked) : tr('moveTabTitle'),
        many ? tr('moveTabsLabel', marked, ws.name) : tr('moveTabLabel', ws.name));
      mv.addEventListener('click', () =>
        run(many ? tr('movingTabs') : tr('movingTab'), many ? tr('moveTabsFailed') : tr('moveTabFailed'), () =>
          send({ type: 'moveTab', tabId: activeTabId, wsId: ws.id }), { close: true }));
      actions.append(mv);
    }
    const ed = iconBtn('edit', `ed:${ws.id}`, tr('edit'), tr('editLabel', ws.name));
    ed.ariaExpanded = String(ws.id === editing);
    ed.setAttribute('aria-controls', `editor-${ws.id}`);
    ed.addEventListener('click', () => {
      if (editing === ws.id) return closeEditor();
      editing = ws.id;
      fresh = false;
      unfolded = null;
      render([`name:${ws.id}`]);
      showEditor();
    });
    actions.append(ed);
    tail.append(actions);
    if (ws.audible || ws.silenced) {
      const on = !!ws.audible;
      const snd = iconBtn(on ? 'sound' : 'muted', `snd:${ws.id}`, on ? tr('muteTitle') : tr('unmuteTitle'), on ? tr('muteLabel', ws.name) : tr('unmuteLabel', ws.name));
      snd.addEventListener('click', () =>
        run(on ? tr('muting') : tr('unmuting'), on ? tr('muteFailed') : tr('unmuteFailed'), () =>
          send({ type: on ? 'mute' : 'unmute', wsId: ws.id }), { focus: [`ws:${ws.id}`] }));
      tail.append(snd);
    }
    row.append(tail);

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
  }
  renderFound();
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

// Setzt den Fokus, wenn er durch Neuzeichnen oder Sperre verloren ging. force: auch wenn noch
// etwas fokussiert ist. Einem gesperrten Knopf nimmt Chromium den Fokus erst beim nächsten Bild;
// ist eine Aktion schneller fertig, stünde er sonst weiter auf dem Knopf statt am Ziel.
function restoreFocus(keys = [focusKey], force = false) {
  if (!force && document.activeElement && document.activeElement !== document.body) return;
  if (!keys.some(Boolean)) return;
  for (const k of keys) {
    const t = k && document.querySelector(`[data-focus="${CSS.escape(k)}"]`);
    if (t && !t.matches(':disabled') && t.checkVisibility()) return t.focus();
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

// Eine Farbe wählen: Farbwähler des Browsers und Feld für den Hex-Code. show zeigt sie schon beim
// Ziehen, enter gilt für die Eingabetaste im Feld.
function colorFields(value, focus, { show, save, enter = save }) {
  const picker = el('input', 'color-in');
  picker.type = 'color';
  picker.dataset.focus = `picker${focus}`;
  picker.title = picker.ariaLabel = tr('colorPick');
  picker.value = value;
  const hexIn = el('input', 'hex-in');
  hexIn.dataset.focus = `hex${focus}`;
  hexIn.ariaLabel = tr('colorHex');
  hexIn.value = value;
  hexIn.placeholder = '#rrggbb';
  hexIn.maxLength = 9;
  hexIn.spellcheck = false;
  picker.addEventListener('input', () => {
    hexIn.value = picker.value;
    show(picker.value);
  });
  picker.addEventListener('change', () => saveOnLeave(() => save(picker.value)));
  const saveHex = (act) => {
    const color = hexColor(hexIn.value);
    if (color) return act(color);
    hexIn.ariaInvalid = 'true';
    return true;
  };
  hexIn.addEventListener('input', () => (hexIn.ariaInvalid = null));
  hexIn.addEventListener('change', () => saveOnLeave(() => saveHex(save)));
  hexIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveHex(enter);
  });
  return [picker, hexIn];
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
  const keyIn = el('input', 'key-in');
  if (state.wsKeys) line.append(keyIn);
  keyIn.dataset.focus = `key:${ws.id}`;
  keyIn.placeholder = tr('key');
  keyIn.title = tr('keyTitle');
  keyIn.ariaLabel = tr('keyLabel');
  keyIn.value = ws.key || '';

  const save = (patch, done, focus) =>
    run(tr('saving'), tr('saveFailed'), async () => {
      await send({ type: 'update', wsId: ws.id, patch });
      done?.();
    }, { focus });
  // Enter: Ein neuer Workspace steht danach bereit, noch ein Enter wechselt hin
  const saveAndClose = (patch) => save(patch, () => (editing = null), [`${fresh ? 'ws' : 'ed'}:${ws.id}`]);
  nameIn.addEventListener('change', () => saveOnLeave(() => save({ name: nameIn.value })));
  nameIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveAndClose({ name: nameIn.value });
  });
  emojiIn.addEventListener('change', () => saveOnLeave(() => save({ emoji: firstChar(emojiIn.value) })));
  emojiIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveAndClose({ emoji: firstChar(emojiIn.value) });
  });
  // Immer nur ein Zeichen: Das zuletzt getippte ersetzt das vorige
  keyIn.addEventListener('input', () => (keyIn.value = wsKey(keyIn.value)));
  keyIn.addEventListener('change', () => saveOnLeave(() => save({ key: keyIn.value })));
  keyIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveAndClose({ key: keyIn.value });
  });

  const sw = el('div', 'palette');
  sw.role = 'group';
  sw.ariaLabel = tr('color');
  for (const c of state.colors) {
    const b = btn('swatch' + (c === ws.color ? ' sel' : ''), undefined, `color:${ws.id}:${c}`);
    b.style.setProperty('--c', c);
    b.title = b.ariaLabel = COLOR_NAMES[c] || c;
    b.ariaPressed = String(c === ws.color);
    b.addEventListener('click', () => save({ color: c }));
    sw.append(b);
  }

  // Eigene Farbe: im Farbwähler des Browsers oder als Hex-Code
  const isOwn = !state.colors.includes(ws.color);
  const own = btn('swatch own' + (isOwn ? ' sel' : ''), undefined, `own:${ws.id}`);
  if (isOwn) own.style.setProperty('--c', ws.color);
  own.title = own.ariaLabel = tr('colorOwn');
  own.ariaPressed = String(isOwn);
  sw.append(own);
  const ownLine = el('div', 'line');
  ownLine.id = `own-${ws.id}`;
  own.setAttribute('aria-controls', ownLine.id);
  // Beim Ziehen nur zeigen, gespeichert wird erst, wenn der Farbwähler zugeht
  ownLine.append(...colorFields(ws.color, `:${ws.id}`, {
    show: (color) => {
      const li = box.closest('li');
      for (const e of [li, li.querySelector('.badge')]) e.style.setProperty('--ws', color);
    },
    save: (color) => save({ color }),
    enter: (color) => saveAndClose({ color }),
  }));

  // Ein paar Emoji zum Anklicken, erst bei Bedarf aufgeklappt, damit Umbenennen ruhig bleibt.
  // Das erste Feld nimmt wieder den Anfangsbuchstaben; jedes andere passt ins Feld neben dem Namen
  const em = el('div', 'palette emojis');
  em.id = `emojis-${ws.id}`;
  em.role = 'group';
  em.ariaLabel = tr('emoji');
  for (const c of ['', ...EMOJI]) {
    const b = btn(`emoji${c ? '' : ' letter'}${c === ws.emoji ? ' sel' : ''}`, c || wsLabel({ name: ws.name }), `pick:${ws.id}:${c}`);
    if (!c) b.title = b.ariaLabel = tr('emojiNone');
    b.ariaPressed = String(c === ws.emoji);
    b.addEventListener('click', () => save({ emoji: c }));
    em.append(b);
  }

  const emToggle = btn('editor-toggle', tr('emoji'), `emojis:${ws.id}`);
  emToggle.prepend(icon('chevron'));
  emToggle.setAttribute('aria-controls', em.id);
  // Höchstens eins von beiden ist aufgeklappt
  const unfold = (what) => {
    unfolded = what;
    em.hidden = what !== 'emoji';
    emToggle.ariaExpanded = String(!em.hidden);
    ownLine.hidden = what !== 'color';
    own.ariaExpanded = String(!ownLine.hidden);
  };
  unfold(unfolded);
  const toggle = (what) => {
    unfold(unfolded === what ? null : what);
    if (unfolded) showEditor();
  };
  emToggle.addEventListener('click', () => toggle('emoji'));
  emojiIn.addEventListener('click', () => unfolded !== 'emoji' && toggle('emoji'));
  own.addEventListener('click', () => toggle('color'));

  const actions = el('div', 'actions-line');
  const moveBox = el('div', 'line');
  const up = iconBtn('up', `up:${ws.id}`, tr('moveUp'));
  const down = iconBtn('down', `down:${ws.id}`, tr('moveDown'));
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
  moveBox.append(emToggle, up, down);

  const del = btn('btn danger', tr('delete'), `del:${ws.id}`);
  del.disabled = state.workspaces.length < 2;
  if (del.disabled) del.title = tr('deleteLastTitle');
  const question = ws.count ? plural(ws.count, 'closeTabs') : tr('confirmDelete');
  confirmFirst(del, question, () =>
    run(tr('deleting'), tr('deleteFailed'), async () => {
      await send({ type: 'delete', wsId: ws.id });
      editing = null;
      unfolded = null;
    }, { focus: ['undo'] }));
  actions.append(moveBox, del);

  box.append(line, sw, ownLine, actions, em);
  return box;
}

function closeEditor() {
  // Das Neuzeichnen entfernt ein geändertes Feld, dessen change dann speichert.
  // Der Fokus soll auch danach auf dem Stift landen.
  focusKey = `ed:${editing}`;
  editing = null;
  unfolded = null;
  render([focusKey]);
}

function reorder(ids, focus) {
  run(tr('reordering'), tr('reorderFailed'), () =>
    send({ type: 'reorder', ids }), { focus });
}

async function switchTo(id) {
  if (busy) return;
  early.length = 0;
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
    if (words.length) clearSearch();
    editing = ws.id;
    fresh = true;
    unfolded = null;
    focus.unshift(`name:${ws.id}`);
  }, { focus });
  // Den vorgeschlagenen Namen markieren, damit Tippen ihn ersetzt (#392)
  const input = document.activeElement;
  if (ok && input?.dataset.focus === focus[0]) input.select();
  showEditor();
});

// Der Fokus holt nur das Namensfeld in Sicht, bei vielen Workspaces bliebe der Rest unter dem Rand
function showEditor() {
  listEl.querySelector('li.editing')?.scrollIntoView({ block: 'nearest' });
}

// Aus der Suche: Der Name steht schon fest
addNamedEl.addEventListener('click', (e) => {
  if (e.detail > 1) return;
  const focus = ['search'];
  run(tr('creating'), tr('createFailed'), async () => {
    const ws = await send({ type: 'create', name: searchEl.value });
    clearSearch();
    focus.unshift(`ws:${ws.id}`);
  }, { focus });
});

// Neuer Workspace gleich mit dem aktuellen Tab oder allen markierten
function renderAddTab() {
  addTabEl.hidden = !activeTabId;
  addTabEl.querySelector('span').textContent = plural(marked, 'withTabs');
  addTabEl.title = marked > 1 ? tr('withTabsTitle', marked) : tr('withTabTitle');
}
addTabEl.addEventListener('click', () => {
  const many = marked > 1;
  run(many ? tr('movingTabs') : tr('movingTab'), many ? tr('moveTabsFailed') : tr('moveTabFailed'), () =>
    send({ type: 'moveTabNew', tabId: activeTabId }), { close: true });
});

// Einstellungen und Tasten in einer eigenen Ansicht, damit die Liste den Platz hat
function showSettings(on) {
  mainView.hidden = on;
  settingsView.hidden = !on;
  // Ein ungültiger Hex-Code bleibt sonst stehen
  if (on && state) renderAccent();
  document.querySelector(`[data-focus="${on ? 'back' : 'settings'}"]`).focus();
}
document.getElementById('open-settings').addEventListener('click', () => showSettings(true));
document.getElementById('close-settings').addEventListener('click', () => showSettings(false));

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

document.getElementById('report').addEventListener('click', (e) => e.detail > 1 || report());

// Den Wert vorher festhalten: Speichert run() zuerst ein verlassenes Feld, setzt dessen
// Neuzeichnen die Checkbox auf den alten Stand zurück
muteStashEl.addEventListener('change', () => {
  const on = muteStashEl.checked;
  run(tr('saving'), tr('settingFailed'), () =>
    send({ type: 'muteStash', on }), { focus: ['mute-stash'] });
});

wsKeysEl.addEventListener('change', () => {
  const on = wsKeysEl.checked;
  run(tr('saving'), tr('settingFailed'), () => send({ type: 'wsKeys', on }), { focus: ['ws-keys'] });
});

// Farbe der Oberfläche: Standard, die Akzentfarbe von KDE oder eine eigene. Die von KDE kennt nur
// native-host.sh, ohne ihn steht sie nicht zur Wahl.
// Nach Esc sind die Einstellungen schon zu, dann geht der Fokus auf ihren Knopf.
const saveAccent = (accent) =>
  run(tr('saving'), tr('settingFailed'), () => send({ type: 'accent', accent }), { focus: ['accent', 'settings'] });
function renderAccent() {
  const { accent, systemAccent } = state;
  const own = accent.startsWith('#');
  const color = own ? accent : accent === 'system' ? systemAccent : null;
  applyAccent(color);
  const choices = [['default', tr('accentDefault')], ['system', tr('accentSystem')], ['own', tr('accentOwn')]];
  accentEl.replaceChildren(...choices.filter(([v]) => v !== 'system' || systemAccent || accent === 'system').map(([v, text]) => {
    const o = el('option', null, text);
    o.value = v;
    return o;
  }));
  accentEl.value = own ? 'own' : accent;
  accentOwnEl.replaceChildren(...(own ? colorFields(accent, ':accent', { show: applyAccent, save: saveAccent }) : []));
}
accentEl.addEventListener('change', () => {
  const v = accentEl.value;
  // Eine eigene Farbe beginnt mit der, die gerade gilt
  const now = state.accent === 'system' && state.systemAccent;
  saveAccent(v === 'own' ? now || '#1d5fd6' : v);
});

const arrows = (s) => s.replace(/\bUp\b/g, '↑').replace(/\bDown\b/g, '↓').replace(/\bLeft\b/g, '←').replace(/\bRight\b/g, '→');

// Tastenübersicht in den Einstellungen, getrennt danach, ob die Liste offen sein muss
function fillKeys(id, rows) {
  document.getElementById(id).replaceChildren(...rows.flatMap(([parts, text]) => {
    const dt = el('dt');
    dt.append(...parts.map((p, i) => (i % 2 ? p : el('kbd', null, p))));
    return [dt, el('dd', null, text)];
  }));
}
const renderKeysList = () => fillKeys('keys-list', [...(state.wsKeys ? [[[tr('key')], tr('keysSwitch')]] : []), [['↑', ' ', '↓', ' ', 'Enter'], tr('keysChoose')], [['/'], tr('keysSearch')]]);

// Die Kürzel für den ganzen Browser so, wie sie gerade vergeben sind: Man kann sie ändern, und
// eine andere Erweiterung kann sie belegt haben (#338). Ein Strich steht für keins.
function renderHint(keys = {}) {
  const { 'prev-workspace': prev = '–', 'next-workspace': next = '–' } = keys;
  const cut = prev.lastIndexOf('+') + 1;
  const same = cut > 0 && cut === next.lastIndexOf('+') + 1 && prev.slice(0, cut) === next.slice(0, cut);
  const cycle = same ? [`${prev}/${next.slice(cut)}`] : prev === next ? [prev] : [prev, '\u00a0/ ', next];
  fillKeys('keys-anywhere', [
    [[keys._execute_action || '–'], tr('keysOpen')],
    [cycle, tr('keysCycle')],
    [[keys['last-workspace'] || '–'], tr('keysLast')],
    [[tr('keysFree')], tr('keysMore')],
  ]);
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
  if (typeof r?.nativeHost === 'boolean') nativeHost = r.nativeHost;
  renderKey();
  if (state) renderSetupHint();
});

// Tasten, die kommen, während der erste Zustand noch lädt. Sie wirken danach, als wären sie erst dann gedrückt
const early = [];
const isFind = (e) => e.key === 'f' && e.ctrlKey && !e.altKey;
function replay(e) {
  const at = document.activeElement;
  const free = at.dispatchEvent(new KeyboardEvent('keydown', e));
  // Löst etwas aus: Was danach getippt wurde, verfällt (auch in switchTo)
  if (e.key === 'Enter' && (!free || at.matches('button'))) early.length = 0;
  if (!free || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
  // Knöpfe drücken und Text ändern kann nur eine echte Taste
  if (e.key === 'Enter' && at.matches('button')) return at.click();
  const back = e.key === 'Backspace';
  if (document.activeElement !== searchEl || !(back || e.key.length === 1)) return;
  const { selectionStart: from, selectionEnd: to } = searchEl;
  searchEl.setRangeText(back ? '' : e.key, back && from === to ? Math.max(0, from - 1) : from, to, 'end');
  search();
}

document.addEventListener('keydown', (e) => {
  if (!state && busy) {
    early.push(e);
    if (isFind(e)) e.preventDefault();
  }
  // Ohne Zustand geht nur Esc aus den Einstellungen
  if ((!state && settingsView.hidden) || e.defaultPrevented) return;
  if (e.key === 'Escape') {
    // Erst die Einstellungen, den Editor oder die Suche verlassen, dann schließt Escape das Popup
    if (!settingsView.hidden) showSettings(false);
    else if (editing && !(e.target === searchEl && searchEl.value)) closeEditor();
    else if (searchEl.value) {
      clearSearch();
      // Wie beim Öffnen: Die Tasten der Workspaces wechseln wieder
      searchEl.blur();
    } else return;
    return e.preventDefault();
  }
  if (!settingsView.hidden) return;
  if (isFind(e) || (e.key === '/' && !e.target.closest('input, .editor'))) {
    e.preventDefault();
    return searchEl.select();
  }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return moveSelection(e);
  // Strg+1 und Alt+1 sind Browserkürzel, keine Direktwahl
  if (e.target.matches('input') || e.target.closest?.('.editor') || e.altKey || e.ctrlKey || e.metaKey) return;
  const ws = state.wsKeys && !words.length && state.workspaces.find((w) => w.key === e.key.toLowerCase());
  if (ws) {
    e.preventDefault();
    return e.repeat ? undefined : switchTo(ws.id);
  }
  // Lostippen sucht: Der Buchstabe landet schon im Feld. Die Leertaste löst Knöpfe aus
  if (e.key.length === 1 && e.key !== ' ') searchEl.focus();
});

// ↑ / ↓ wählt in der Liste, beim Suchen auch unter den Tabs, den vorherigen oder nächsten
// Eintrag aus, Enter öffnet ihn. Ohne Auswahl geht es vom aktuellen Workspace aus, vom Suchfeld
// zum ersten Treffer; am Ende geht es oben weiter. Im Editor bleiben die Pfeiltasten unberührt.
function moveSelection(e) {
  if (busy || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.target.closest?.('.editor')) return;
  const mains = [...document.querySelectorAll('#list .main, #found-tabs .main, #add-named:not([hidden])')];
  if (!mains.length) return;
  e.preventDefault();
  const row = e.target.closest?.('.row');
  const from = row ? row.querySelector('.main') : e.target === addNamedEl ? addNamedEl : words.length ? null : listEl.querySelector('li.current .main');
  const i = mains.indexOf(from);
  const step = e.key === 'ArrowDown' ? 1 : -1;
  // Vom ersten Treffer zurück ins Suchfeld
  if (words.length && i === 0 && step < 0) return searchEl.focus();
  const next = i < 0 ? (step > 0 ? 0 : mains.length - 1) : (i + step + mains.length) % mains.length;
  mains[next].focus();
}

// Danach in Sicht: Der aktuelle Workspace kann bei vielen weiter unten stehen
function start() {
  early.length = 0;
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
  }).then((ok) => {
    mainView.style.minHeight = '';
    if (!ok) return;
    // Schon getippt, bevor der erste Zustand da war
    if (searchEl.value) search();
    else listEl.querySelector('li.current')?.scrollIntoView({ block: 'nearest' });
    while (early.length) replay(early.shift());
  });
}

// Erst nach dem ersten Zustand, damit das Popup nicht langsamer öffnet. Nur hier, beim Öffnen:
// Die Hintergrundlogik fragt native-host.sh nie von sich aus (#353)
start().then(() =>
  askKwin(true).then(
    (s) => {
      kwin = s;
      renderKwinHint();
      // Die Antwort des Hosts brachte womöglich eine neue Akzentfarbe mit
      send({ type: 'systemAccent' }).then((c) => {
        if (!state || c === state.systemAccent) return;
        state.systemAccent = c;
        renderAccent();
      }, () => {});
    },
    (e) => console.debug('[workspaces] Zustand des KWin-Skripts unbekannt', e),
  ));
