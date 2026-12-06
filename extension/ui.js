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

// Farbiges Zeichen eines Workspace
function badge(ws) {
  const b = el('span', 'badge', wsLabel(ws));
  b.style.background = ws.color;
  return b;
}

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
