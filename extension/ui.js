// Gemeinsame Helfer der Seiten (Popup, Export und Import). Braucht i18n.js und label.js.

// Nachricht an die Hintergrundlogik; deren Fehler kommt als Error zurück
const send = (msg) =>
  chrome.runtime.sendMessage(msg).then((r) => {
    if (!r?.ok) throw new Error(r?.error || tr('error'));
    return r.result;
  });

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// Farbe der Oberfläche als Hex-Code, null für den Standard. Gemerkt, damit die Seite schon beim
// ersten Bild stimmt, bevor die Hintergrundlogik antwortet.
function applyAccent(color) {
  document.documentElement.classList.toggle('tinted', !!color);
  document.documentElement.style.setProperty('--accent', color || '');
  localStorage.setItem('accent', color || '');
}
applyAccent(localStorage.getItem('accent'));

// Farbiges Zeichen eines Workspace
function badge(ws) {
  const b = el('span', 'badge', wsLabel(ws));
  b.style.setProperty('--ws', ws.color);
  return b;
}

// Symbole als Linien auf 16 × 16 in der Schriftfarbe: Emoji wie 🔊 oder ↪ sähen je nach
// installierter Schrift anders aus
const ICONS = {
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3l3.2 3.2',
  settings: 'M2 5h6M12.5 5H14M2 11h1.5M8 11h6M10.25 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5.75 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  back: 'M9.5 3.5 5 8l4.5 4.5',
  chevron: 'M6.5 3.5 11 8l-4.5 4.5',
  plus: 'M8 3v10M3 8h10',
  close: 'M4 4l8 8M12 4l-8 8',
  move: 'M7.5 2.5H12A1.5 1.5 0 0 1 13.5 4v8a1.5 1.5 0 0 1-1.5 1.5H7.5M2 8h7.5M6.8 5.2 9.6 8l-2.8 2.8',
  edit: 'M10.6 2.9 13.1 5.4 5.5 13H3v-2.5zM8.8 4.7l2.5 2.5',
  sound: 'M2.5 6v4H5l3.5 3V3L5 6zM11 6a3 3 0 0 1 0 4M12.8 4a6 6 0 0 1 0 8',
  muted: 'M2.5 6v4H5l3.5 3V3L5 6zM11 6.2l3.5 3.6M14.5 6.2 11 9.8',
  up: 'M8 13V3.5M4 7.5l4-4 4 4',
  down: 'M8 3v9.5M4 8.5l4 4 4-4',
};
function icon(name) {
  const make = (tag, attrs, ...children) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    e.append(...children);
    return e;
  };
  return make('svg', { class: 'icon', viewBox: '0 0 16 16', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
    make('path', { d: ICONS[name] }));
}
for (const e of document.querySelectorAll('[data-icon]')) e.prepend(icon(e.dataset.icon));

// Wert der Einstellung „Ablagen entladen nach“ in Minuten
const unloadLabel = (m) => (!m ? tr('unloadNever') : m < 60 ? tr('unloadMinutes', m) : m === 60 ? tr('unloadHour') : tr('unloadHours', m / 60));

// Fehlermeldung ohne das vorangestellte „Error:“
const errorText = (err) => String(err?.message || err || '').replace(/^Error:\s*/, '');

// Absatz, in dem Adressen anklickbar sind, etwa der Verweis auf die Anleitung in autoBackupNoHost
function linkedText(cls, text) {
  const p = el('p', cls);
  // split mit Gruppe: Jeder zweite Teil ist eine Adresse
  for (const [i, part] of text.split(/(https:\/\/[^\s]*[^\s.,;:)])/).entries()) {
    if (i % 2 === 0) {
      p.append(part);
      continue;
    }
    const a = el('a', null, part);
    a.href = part;
    a.target = '_blank';
    a.rel = 'noopener';
    p.append(a);
  }
  return p;
}

// Ein Befehl, der alles einrichtet: install.sh des neuesten Releases holt KWin-Skript und
// native-host.sh, trägt den Schlüssel ein und stellt den Browser ein. Er läuft aus jedem Ordner.
const SETUP_CMD = 'curl -fsSL https://github.com/Jerry0205dotde/helium-workspaces/releases/latest/download/install.sh | bash';

// Fertiger Befehl zum Kopieren, install.sh trägt den Schlüssel für das KWin-Skript ein. Das
// Popup zeigt ihn nur mit angemeldetem native-host.sh, Exportieren / Importieren immer (#357).
// Ergibt die Antwort auf token: den Schlüssel und ob native-host.sh angemeldet ist.
function showKey(value, copy) {
  copy.addEventListener('click', () =>
    navigator.clipboard.writeText(value.textContent).then(
      () => (copy.textContent = tr('copied')),
      () => (copy.textContent = tr('copyFailed')),
    ));
  return send({ type: 'token' }).then(
    (r) => {
      value.textContent = `${SETUP_CMD} -s -- ${r.token}`;
      copy.disabled = false;
      return r;
    },
    (e) => {
      value.textContent = tr('keyUnavailable', errorText(e));
      return null;
    },
  );
}
