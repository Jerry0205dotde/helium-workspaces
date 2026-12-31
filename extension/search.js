// Suche im Popup über Workspaces und die Tabs aller Workspaces. Braucht ui.js und popup.js.
const searchEl = document.getElementById('search');
const foundEl = document.getElementById('found');
const foundTabsEl = document.getElementById('found-tabs');
const foundNoteEl = document.getElementById('found-note');
const addNamedEl = document.getElementById('add-named');

const FOUND_MAX = 30; // so viele Tabs zeigt die Liste, mehr überfliegt niemand

let words = []; // die gesuchten Wörter, leer ohne Suche
let index = null; // Tabs aller Workspaces (tabIndex in find.js), geladen beim ersten Tippen
let indexing = null; // läuft die Abfrage, ihr Promise

// Ohne Groß- und Kleinschreibung und Akzente: „uber“ findet „Über“
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Adresse eines Tabs, wie sie unter seinem Titel steht
function hostOf(url) {
  try {
    const u = new URL(url);
    return u.host.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

// Die passenden Einträge, die besten zuerst: Alle Wörter beginnen ein Wort im Titel, stehen
// irgendwo im Titel, stehen in Titel und Adresse. Sonst bleibt die Reihenfolge. Die gefalteten
// Texte bleiben am Eintrag hängen: Bei 1000 Tabs kosteten sie jeden Buchstaben fast 10 ms.
const foldedOf = new WeakMap();
function ranked(items, titleOf, urlOf = () => '') {
  const ranks = [[], [], []];
  for (const x of items) {
    if (!foldedOf.has(x)) {
      const title = fold(titleOf(x));
      foldedOf.set(x, { title, all: `${title} ${fold(urlOf(x))}`, starts: title.split(/[^\p{L}\p{N}]+/u) });
    }
    const { title, all, starts } = foldedOf.get(x);
    if (!words.every((w) => all.includes(w))) continue;
    ranks[words.every((w) => starts.some((s) => s.startsWith(w))) ? 0 : words.every((w) => title.includes(w)) ? 1 : 2].push(x);
  }
  return ranks.flat();
}

// Die Workspaces, die die Liste gerade zeigt. Der gerade bearbeitete bleibt stehen, auch wenn
// sein neuer Name nicht mehr passt
function shownWorkspaces() {
  if (!words.length) return state.workspaces;
  const found = ranked(state.workspaces, (w) => w.name);
  const edited = state.workspaces.find((w) => w.id === editing);
  return edited && !found.includes(edited) ? [...found, edited] : found;
}

// Text mit hervorgehobenen Treffern. Gesucht wird Zeichen für Zeichen im Original, weil fold()
// die Länge ändern kann
function highlighted(cls, text) {
  const out = el('span', cls);
  const chars = [...text];
  const folded = chars.map(fold);
  const starts = [];
  let s = '';
  for (const f of folded) {
    starts.push(s.length);
    s += f;
  }
  const hit = chars.map(() => false);
  for (const w of words) {
    for (let at = s.indexOf(w); at >= 0; at = s.indexOf(w, at + w.length)) {
      starts.forEach((from, i) => (hit[i] ||= from < at + w.length && from + folded[i].length > at));
    }
  }
  for (let i = 0; i < chars.length; ) {
    let j = i;
    while (j < chars.length && hit[j] === hit[i]) j++;
    const part = chars.slice(i, j).join('');
    out.append(hit[i] ? el('mark', null, part) : part);
    i = j;
  }
  return out;
}

function tabRow(t) {
  const ws = state.workspaces.find((w) => w.id === t.ws);
  const li = el('li');
  const row = el('div', 'row tab');
  const main = btn('main', undefined, `tab:${t.id ?? `${t.ws}:${t.i}`}`);
  main.title = `${t.title}\n${t.url}`;
  const icon = badge(ws || { name: '📌', emoji: '📌', color: 'var(--muted)' });
  icon.ariaHidden = 'true';
  const text = el('span', 'tab-text');
  const where = el('span', 'where', `${ws ? ws.name : tr('pinnedTab')} · `);
  where.append(highlighted('host', hostOf(t.url)));
  text.append(highlighted('name', t.title || t.url), where);
  main.append(icon, text);
  main.addEventListener('click', () =>
    run(tr('switching'), tr('showTabFailed'), () => send({ type: 'showTab', windowId, tab: t }), { close: true }));
  row.append(main);
  li.append(row);
  return li;
}

// Alles unter der Liste der Workspaces, aufgerufen von render()
function renderFound() {
  // Ein nur wegen des Editors stehen gebliebener Workspace ist kein Treffer
  const matched = words.length && ranked(state.workspaces, (w) => w.name).length;
  const tabs = words.length ? ranked(index || [], (t) => t.title, (t) => t.url) : [];
  foundTabsEl.replaceChildren(...tabs.slice(0, FOUND_MAX).map(tabRow));
  foundEl.hidden = !tabs.length;
  const none = words.length && index && !matched && !tabs.length;
  const note = none ? tr('foundNone') : tabs.length > FOUND_MAX ? tr('foundMore', tabs.length - FOUND_MAX) : '';
  // Nur bei einer Änderung setzen, sonst sagt ein Screenreader ihn bei jedem Buchstaben an
  if (foundNoteEl.textContent !== note) foundNoteEl.textContent = note;
  // Gibt es noch keinen Workspace dieses Namens, legt ein Klick ihn an. Enter im Suchfeld
  // nicht, sonst entstünde bei jedem Vertipper einer; mit ↓ ist der Knopf erreichbar
  addNamedEl.hidden = !words.length || matched > 0;
  addNamedEl.querySelector('span').textContent = tr('createNamed', searchEl.value.trim());
  if (words.length) (matched ? listEl : foundTabsEl).firstElementChild?.classList.add('first');
}

// Lädt die Tabs neu, während die Liste schon steht. Ein Fehler lässt nur die Tabs weg.
function loadIndex() {
  const p = send({ type: 'tabs', windowId }).then(
    (r) => r,
    (e) => {
      console.warn('[workspaces] Tabs für die Suche nicht geladen', e);
      return [];
    },
  ).then((r) => {
    // Eine neuere Abfrage läuft schon
    if (indexing !== p) return;
    indexing = null;
    index = r;
    if (words.length) render();
  });
  indexing = p;
  return p;
}

function search() {
  words = fold(searchEl.value).split(/\s+/).filter(Boolean);
  document.body.classList.toggle('searching', words.length > 0);
  if (words.length && !index && !indexing) loadIndex();
  render();
  document.querySelector('.scroll').scrollTop = 0;
}

function clearSearch() {
  searchEl.value = '';
  search();
}

searchEl.addEventListener('input', () => state && search());
searchEl.addEventListener('focus', () => document.body.classList.add('search-focus'));
searchEl.addEventListener('blur', () => document.body.classList.remove('search-focus'));
searchEl.addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter' || e.isComposing || !words.length) return;
  e.preventDefault();
  // Schnell getippt: Die Tabs sind noch unterwegs
  if (!document.querySelector('li.first')) await indexing;
  document.querySelector('li.first .main')?.click();
});
