// Gemeinsame Helfer für Popup, Export und Import (braucht i18n.js und label.js).
const $ = (id) => document.getElementById(id);
const SETUP_CMD = 'curl -fsSL https://github.com/Jerry0205dotde/helium-workspaces/releases/latest/download/install.sh | bash';
const send = (msg) => chrome.runtime.sendMessage(msg).then((r) => {
  if (!r?.ok) throw new Error(r?.error || tr('error'));
  return r.result;
});
const errorText = (err) => String(err?.message || err || '').replace(/^Error:\s*/, '');
const when = (t) => new Date(t).toLocaleString(tr('lang'), { dateStyle: 'short', timeStyle: 'short' });
const unloadLabel = (m) => (!m ? tr('unloadNever') : m < 60 ? tr('unloadMinutes', m) : m === 60 ? tr('unloadHour') : tr('unloadHours', m / 60));

function h(tag, props, ...children) {
  const e = document.createElement(tag);
  if (typeof props === 'string') { if (props) e.className = props; }
  else if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') { if (v) e.className = v; }
    else if (k === 'style') for (const [sk, sv] of Object.entries(v)) e.style.setProperty(sk, sv);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k.includes('-')) e.setAttribute(k, v);
    else e[k] = v;
  }
  // Leere Kinder (auch 0 aus „n && …“) fallen weg
  for (const c of children.flat()) if (c) e.append(c);
  return e;
}

const badge = (ws, extra) => h('span', { class: 'badge', style: { background: ws.color }, ...extra }, wsLabel(ws));
// Absatz mit anklickbaren Adressen (z. B. Anleitung in autoBackupNoHost)
const linkedText = (cls, text) => h('p', cls, ...text.split(/(https:\/\/[^\s]*[^\s.,;:)])/).map((s, i) =>
  (i % 2 ? h('a', { href: s, target: '_blank', rel: 'noopener' }, s) : s)));
const setBox = (box, nodes) => ((box.hidden = !nodes?.length), box.replaceChildren(...(nodes || [])));
const showError = (box, text, err, ...extra) => {
  const d = errorText(err);
  setBox(box, [h('p', 'msg', text), d && h('p', 'detail', d), ...extra].filter(Boolean));
};
const fillSelect = (sel, choices, label, value) => {
  sel.replaceChildren(...choices.map((v) => h('option', { value: String(v) }, label(v))));
  sel.value = String(value);
};
function bindCopy(b, getText) {
  b.addEventListener('click', () => navigator.clipboard.writeText(typeof getText === 'function' ? getText() : getText)
    .then(() => (b.textContent = tr('copied')), () => (b.textContent = tr('copyFailed'))));
  return b;
}
// Fertiger Befehl zum Kopieren; Popup zeigt ihn nur mit native-host.sh, Transfer immer (#357)
function showKey(value, copy) {
  bindCopy(copy, () => value.textContent);
  return send({ type: 'token' }).then(
    (r) => ((value.textContent = `${SETUP_CMD} -s -- ${r.token}`), (copy.disabled = false), r),
    (e) => ((value.textContent = tr('keyUnavailable', errorText(e))), null),
  );
}
