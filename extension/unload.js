// Hintergrundlogik: Tabs entladen
//
// Entladen (tabs.discard) gibt den Arbeitsspeicher eines Tabs frei. Er bleibt mit Adresse,
// Titel und Gruppe stehen und lädt neu, sobald er aktiv wird. Chromium gibt ihm dabei eine
// neue ID (tabs.onReplaced, siehe replaceTabId). Vor dem ersten Eintrag in den Verlauf
// entladen, verlöre er seine Adresse; ein solcher Tab bleibt deshalb geladen.

// Aus der Sicherung angelegte Tabs, die nach dem ersten vollständigen Laden entladen werden.
// Die Liste steht in storage.session, damit sie einen Neustart des Service Workers zwischen
// Anlegen und Laden übersteht (#125). Gearbeitet wird auf einer Kopie im Speicher, die der
// Worker beim ersten Zugriff einmal liest; jede Änderung wird in der Reihenfolge gespeichert,
// in der sie geschah. So gehen gleichzeitige Änderungen nicht verloren.
let unloadLaterP = null;
let unloadLaterSaved = Promise.resolve();
let restoredCarry = []; // vom vorigen Service Worker übernommen, prüft unloadRestored einmal

function unloadLaterIds() {
  unloadLaterP ??= chrome.storage.session
    .get('unloadLater')
    .then(({ unloadLater }) => {
      // Vom vorigen Service Worker übernommen: Endete er, bevor unloadRestored die fertig
      // geladenen Tabs entlud, holt das der nächste Lauf nach (#389)
      if (unloadLater?.length) {
        restoredCarry = [...unloadLater];
        debounce('unloadRestored', 100, unloadRestored, 500);
      }
      return new Set(unloadLater || []);
    })
    .catch(() => new Set());
  return unloadLaterP;
}

function saveUnloadLater(ids) {
  const list = [...ids];
  const area = chrome.storage.session;
  unloadLaterSaved = unloadLaterSaved
    .then(() => (list.length ? area.set({ unloadLater: list }) : area.remove('unloadLater')))
    .catch((e) => console.warn('[workspaces] unloadLater nicht gespeichert:', e));
  return unloadLaterSaved;
}

// Trägt den Tab nur in die Kopie im Speicher ein; recreate speichert einmal für alle Tabs
// einer Welle mit unloadLaterSave (#389). Ergebnis: ob er neu auf der Liste ist.
async function unloadLaterNote(tabId) {
  const ids = await unloadLaterIds();
  const fresh = !ids.has(tabId);
  ids.add(tabId);
  loadingSince.set(tabId, Date.now());
  return fresh;
}

async function unloadLaterSave() {
  await saveUnloadLater(await unloadLaterIds());
}

// Streicht die Tabs von der Liste, ein Schreibzugriff für alle. Ergebnis: die darauf standen
async function unloadLaterTake(tabIds) {
  const ids = await unloadLaterIds();
  const taken = tabIds.filter((id) => ids.delete(id));
  if (taken.length) await saveUnloadLater(ids);
  return taken;
}

// Aus der Sicherung laden höchstens LOAD_AT_ONCE Tabs gleichzeitig, sonst rufen 80 Tabs
// eines Workspace 80 Seiten auf einmal auf (#158). Ein Tab zählt, bis er fertig geladen
// hat, höchstens LOAD_TIMEOUT lang. Seit wann er lädt, steht nur im Speicher; nach einem
// Neustart des Service Workers zählt er ab dem ersten Blick.
const LOAD_AT_ONCE = 6;
const LOAD_TIMEOUT = 15000;
const loadingSince = new Map();

// Wie viele aus der Sicherung angelegte Tabs noch laden (n) und in wie vielen ms der
// älteste davon nicht mehr zählt (wait)
async function restoredLoading() {
  const ids = await unloadLaterIds();
  const now = Date.now();
  for (const id of loadingSince.keys()) if (!ids.has(id)) loadingSince.delete(id);
  let n = 0;
  let wait = Infinity;
  const gone = [];
  // Alle Tabs zugleich abfragen statt einen nach dem anderen (#346)
  const list = [...ids];
  const tabs = await Promise.all(list.map((id) => chrome.tabs.get(id).catch(() => null)));
  for (const [i, id] of list.entries()) {
    const t = tabs[i];
    // Geschlossen, solange der Service Worker nicht lief, oder von Chromium entladen und
    // dabei mit neuer ID versehen: der Tab lädt nie mehr fertig
    if (!t) {
      gone.push(id);
      continue;
    }
    if (!loadingSince.has(id)) loadingSince.set(id, now);
    const left = loadingSince.get(id) + LOAD_TIMEOUT - now;
    if (left <= 0 || t.status !== 'loading') continue;
    n++;
    wait = Math.min(wait, left);
  }
  // Auf einmal austragen, ein Schreibzugriff statt einer je Tab
  if (gone.filter((id) => ids.delete(id)).length) await saveUnloadLater(ids);
  return { n, wait };
}

// Chromium vergisst dabei die Stummschaltung, deshalb wird sie danach wieder gesetzt. Die
// neue ID wird gleich nachgezogen, nicht erst über tabs.onReplaced: Eine Aktion, die schon
// in serial() wartet, liefe sonst noch mit der alten. Bis sie in stashWins steht, steht die
// alte ID in 'discarding'. Lädt die Erweiterung in dieser Lücke neu, erkennt repairStashes
// daran die Ablage, deren letzter gemerkter Tab gerade entladen wurde (#272). Den Vermerk
// setzt der Aufrufer mit markDiscarding(), für mehrere Tabs einmal (#349).
// Gibt den entladenen Tab zurück, sonst null. Tabs mit autoDiscardable: false (vom Nutzer
// oder einer anderen Erweiterung vom Entladen ausgenommen) entlädt tabs.discard trotzdem,
// deshalb bleiben sie hier außen vor (#386).
const discardable = (t) => !t.active && !t.discarded && !!t.url && t.autoDiscardable !== false;

async function discard(t) {
  if (!discardable(t)) return null;
  ownDiscards.set(t.id, null);
  const d = await chrome.tabs.discard(t.id).catch((e) => console.warn('[workspaces] Tab nicht entladbar:', t.url, e));
  // Erst danach eingetragen: Scheitert replaceTabId, zieht tabs.onReplaced die ID nach
  if (d && d.id !== t.id) {
    await replaceTabId(t.id, d.id);
    ownDiscards.set(t.id, d.id);
  } else ownDiscards.delete(t.id);
  if (!d) return null;
  if (t.mutedInfo?.muted) await chrome.tabs.update(d.id, { muted: true }).catch(() => {});
  return d;
}

// Alte ID → neue ID der Tabs, die discard() entlädt (null, solange tabs.discard läuft).
// Für sie zieht tabs.onReplaced die ID nicht ein zweites Mal nach und sichert nicht je Tab;
// das tut der Aufrufer von discard() einmal mit scheduleSnapshot (#302). Ob das Ereignis zu
// discard() gehört, steht erst fest, wenn tabs.discard fertig ist, deshalb entscheidet es
// sich in der Warteschlange: Hat Chromium den Tab vorher selbst entladen, scheitert
// tabs.discard, und die neue ID wird hier nachgezogen. Chromium 151 behält die ID beim
// Entladen; dann kommt kein tabs.onReplaced, und es gibt nichts zu sichern.
const ownDiscards = new Map();

// Führt fn mit dem Vermerk 'discarding' für die Tabs ids aus, die es entladen kann. Scheitert
// fn, bleibt der Vermerk, und der Abgleich sichert danach (reconcileDue).
async function markDiscarding(ids, fn) {
  if (!ids.length) return fn();
  await chrome.storage.local.set({ discarding: ids });
  const r = await fn();
  await chrome.storage.local.remove('discarding');
  return r;
}

async function replacedWhileDiscarding(from, to) {
  const done = ownDiscards.get(from) === to;
  ownDiscards.delete(from);
  if (done) return;
  await replaceTabId(from, to);
  scheduleSnapshot();
}

// Ein entladener Tab lädt sonst neu, sobald er aktiv wird. Wechselt das Popup den
// Workspace, bleibt er manchmal aktiv und entladen stehen, der Inhalt grau (#217).
async function loadIfDiscarded(tabId) {
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (t?.active && t.discarded) await chrome.tabs.reload(tabId).catch((e) => console.warn('[workspaces] Tab lädt nicht:', t.url, e));
}

// Aus der Sicherung angelegte Tabs, die fertig geladen haben. Meist laden mehrere kurz
// nacheinander fertig: gesammelt und zusammen entladen, mit einem Vermerk und einem
// Speichern von unloadLater für alle, wie scheduleFeed das Nachlegen bündelt (#389). Bis dahin
// bleiben sie auf der Liste in storage.session; endet der Service Worker vorher, prüft der
// nächste sie einmal (restoredCarry, siehe unloadLaterIds).
const restoredDone = new Set();

function unloadRestoredSoon(tabId) {
  restoredDone.add(tabId);
  debounce('unloadRestored', 100, unloadRestored, 500);
}

async function unloadRestored() {
  const done = [...restoredDone];
  const carry = restoredCarry.filter((id) => !restoredDone.has(id));
  restoredDone.clear();
  restoredCarry = [];
  // Übernommene, die noch laden, bleiben auf der Liste, bis onUpdated sie fertig meldet
  const carried = await Promise.all(carry.map((id) => chrome.tabs.get(id).catch(() => null)));
  const taken = await unloadLaterTake([...done, ...carry.filter((id, i) => carried[i]?.status !== 'loading')]);
  if (!taken.length || (await getPending())) return;
  const tabs = (await Promise.all(taken.map((id) => chrome.tabs.get(id).catch(() => null)))).filter((t) => t && discardable(t));
  let replaced = false;
  await markDiscarding(
    tabs.map((t) => t.id),
    async () => {
      for (const t of tabs) {
        const d = await discard(t);
        if (d && d.id !== t.id) replaced = true;
      }
    },
  );
  if (replaced) scheduleSnapshot();
}

// Option „Ablagen entladen nach“: Minuten, 0 = nie
const UNLOAD_CHOICES = [0, 5, 15, 30, 60, 120];

async function getUnloadAfter() {
  const { unloadAfter } = await chrome.storage.local.get('unloadAfter');
  return UNLOAD_CHOICES.includes(unloadAfter) ? unloadAfter : 0;
}

// Der Wecker klingelt einmal, wenn die nächste Ablage oder der nächste Tab fällig wird, sonst
// nach unloadAfter Minuten, und frühestens in UNLOAD_WAIT (Chromes kürzester Abstand). Jeder
// Lauf von unloadStashes stellt ihn neu (#348); vorher weckte er den Service Worker jede
// Minute. Solange die Option an ist, steht also immer ein Wecker, höchstens unloadAfter
// Minuten entfernt: Eine neue Ablage ist frühestens dann fällig, und Ablagen, die ohne
// Wechsel entstehen (Abgleich nach dem Start, Import), findet spätestens dieser Lauf.
const UNLOAD_WAIT = 30000;

function setUnloadAlarm(at) {
  return chrome.alarms.create('unload', { when: Math.max(at, Date.now() + UNLOAD_WAIT) });
}

// changed: Die Einstellung hat sich geändert, die Ablagen werden gleich geprüft. Beim Start
// des Service Workers nur, wenn der Wecker fehlt (Browserstart, Neuladen der Erweiterung,
// ein abgebrochener Lauf).
async function scheduleUnload(changed) {
  if (!(await getUnloadAfter())) return chrome.alarms.clear('unload');
  if (changed) return unloadStashes();
  if (!(await chrome.alarms.get('unload'))) await setUnloadAlarm(Date.now());
}

async function setUnloadAfter(minutes) {
  if (!UNLOAD_CHOICES.includes(minutes)) throw new Error(tr('unloadInvalid'));
  await chrome.storage.local.set({ unloadAfter: minutes });
  await scheduleUnload(true);
}

// Wann ein Tab zuletzt Ton abgespielt hat, steht in silentSince in storage.session: der
// Zeitpunkt, an dem audible auf false ging. Ein Videocall, in dem gerade niemand spricht,
// oder Musik zwischen zwei Titeln ist sonst genau beim Wecker still und würde entladen (#154).
// Der Zeitpunkt wird beim Ereignis genommen, gespeichert wird nacheinander mit dem Entladen,
// und nur, solange die Option eingeschaltet ist. Bis dahin steht er in silentPending, damit
// ein Wecker, der schon läuft, den gerade still gewordenen Tab nicht entlädt.
const silentPending = {};

function noteSilent(tabId) {
  const at = Date.now();
  silentPending[tabId] = at;
  serial(async () => {
    if (silentPending[tabId] === at) delete silentPending[tabId];
    if (!(await getUnloadAfter())) return;
    const { silentSince = {} } = await chrome.storage.session.get('silentSince');
    await chrome.storage.session.set({ silentSince: { ...silentSince, [tabId]: at } });
  });
}

// Ein Tab kam in die Ablage, nachdem sein Workspace weggewechselt wurde (Tab in Workspace
// verschieben, Link in Workspace öffnen). Für ihn läuft die Zeit ab jetzt, nicht ab
// stashedAt, sonst entlüde ihn schon der nächste Wecker (#291). Der Zeitpunkt steht in
// arrivedAt in storage.session; Einträge, die länger zurückliegen als die längste
// angebotene Zeit, verschonen niemanden mehr und fallen weg.
async function noteArrived(tabIds, wsId) {
  const now = Date.now();
  const { arrivedAt = {}, stashedAt = {} } = await chrome.storage.session.get(['arrivedAt', 'stashedAt']);
  const keep = Object.fromEntries(Object.entries(arrivedAt).filter(([, at]) => now - at < Math.max(...UNLOAD_CHOICES) * 60000));
  for (const id of tabIds) keep[id] = now;
  // Eine gerade erst angelegte Ablage zählt ab jetzt, nicht erst ab dem nächsten Wecker
  await chrome.storage.session.set({ arrivedAt: keep, stashedAt: { [wsId]: now, ...stashedAt } });
}

// Entlädt die Tabs der Ablagen, deren Workspace seit unloadAfter Minuten nicht mehr
// gezeigt wird. Seit wann, steht in stashedAt (finishSwitch); eine Ablage ohne Eintrag
// (nach Start oder Neuladen der Erweiterung) zählt ab jetzt. Ein Tab, der erst später
// dazukam, zählt ab seinem Ankommen (arrivedAt). Tabs, deren Ton zu hören ist oder in den
// letzten unloadAfter Minuten zu hören war, bleiben geladen.
// Ein Schritt entlädt höchstens UNLOAD_BATCH Tabs und reiht für den Rest einen neuen ein. Ein
// Wechsel, der inzwischen wartet, kommt so dazwischen, statt hinter allen Tabs zu warten:
// 76 Tabs hielten die Warteschlange in Chromium 151 über 300 ms auf (#302).
const UNLOAD_BATCH = 10;

async function unloadStashes() {
  const minutes = await getUnloadAfter();
  if (!minutes) return chrome.alarms.clear('unload');
  // Wartet ein Wechsel oder bricht der Lauf ab, prüft der Wecker in UNLOAD_WAIT noch mal
  let due = Date.now();
  try {
    if (!(await getPending())) due = await unloadDue(minutes);
  } finally {
    if (due !== null) await setUnloadAlarm(due);
  }
}

// Gibt zurück, wann der nächste Tab fällig wird, höchstens unloadAfter Minuten entfernt, oder
// null, wenn ein weiterer Schritt eingereiht ist
async function unloadDue(minutes) {
  const { stash } = await scan();
  const { stashedAt = {}, silentSince = {}, arrivedAt = {} } = await chrome.storage.session.get(['stashedAt', 'silentSince', 'arrivedAt']);
  const now = Date.now();
  const recent = (at) => now - at < minutes * 60000;
  const next = {};
  // Seit wann der Tab zählt: ab der Ablage, seinem Ankommen oder dem letzten Ton. silentPending
  // je Tab neu lesen: Es kann sich während des Entladens noch füllen.
  const since = (ws, t) => {
    const heard = t.mutedInfo?.muted ? -Infinity : t.audible ? now : (silentPending[t.id] ?? silentSince[t.id] ?? -Infinity);
    return Math.max(next[ws], arrivedAt[t.id] ?? -Infinity, heard);
  };
  let due = now + minutes * 60000;
  const ready = [];
  for (const [ws, w] of stash) {
    next[ws] = stashedAt[ws] ?? now;
    for (const t of stashTabsOf(w)) {
      if (t.active || t.discarded) continue;
      const at = since(ws, t);
      if (recent(at)) due = Math.min(due, at + minutes * 60000);
      else if (discardable(t)) ready.push([ws, t]);
    }
  }
  let unloaded = 0;
  let replaced = false;
  // Ein Vermerk für alle, die in Frage kommen, statt einer je Tab (#349). Ein Tab, der nicht
  // entladen werden kann, kommt erst wieder dran, wenn der Wecker ohnehin klingelt.
  await markDiscarding(
    ready.map(([, t]) => t.id),
    async () => {
      for (const [ws, t] of ready) {
        if (unloaded >= UNLOAD_BATCH) break;
        const at = since(ws, t);
        if (recent(at)) {
          due = Math.min(due, at + minutes * 60000);
          continue;
        }
        const d = await discard(t);
        if (!d) continue;
        unloaded++;
        if (d.id !== t.id) replaced = true;
      }
    },
  );
  if (replaced) scheduleSnapshot();
  // Ältere Zeitpunkte verschonen niemanden mehr
  const fresh = (o) => Object.fromEntries(Object.entries(o).filter(([, at]) => recent(at)));
  await chrome.storage.session.set({ stashedAt: next, silentSince: fresh({ ...silentSince, ...silentPending }), arrivedAt: fresh(arrivedAt) });
  if (unloaded < UNLOAD_BATCH) return due;
  serial(unloadStashes);
  return null;
}

// Ein Tab hat durch Entladen eine neue ID bekommen: gemerkte IDs nachziehen. Gespeichert
// wird nur, was die alte ID enthielt; ein zweiter Aufruf für dasselbe Paar ändert nichts mehr.
async function replaceTabId(from, to) {
  const swap = (id) => (id === from ? to : id);
  if (ownTabs.delete(from)) ownTabs.add(to);
  const sessionKeys = ['lastTab', 'tabOrigin', 'pendingSwitch', 'pendingRetry', 'pendingStart', 'startCopies', 'startSeen', 'startNew', 'startFed'];
  const localKeys = ['pendingSwitch', 'stashMuted', 'pendingFeed', 'stashWins', 'pendingMove', 'pendingDelete', 'pendingStart'];
  const [{ lastTab = {}, tabOrigin = {}, pendingSwitch, pendingRetry: r, pendingStart, startCopies, startSeen, startNew = {}, startFed = [] }, local] = await Promise.all([
    chrome.storage.session.get(sessionKeys),
    chrome.storage.local.get(localKeys),
  ]);
  // Je Speicher ein Zugriff für alles, was die alte ID enthielt (#349)
  const changed = {};
  const changedLocal = {};
  for (const [ws, id] of Object.entries(lastTab)) {
    if (id !== from) continue;
    lastTab[ws] = to;
    changed.lastTab = lastTab;
  }
  if (from in tabOrigin) {
    tabOrigin[to] = tabOrigin[from];
    delete tabOrigin[from];
    changed.tabOrigin = tabOrigin;
  }
  // wie getPending() und setPending()
  const p = pendingSwitch || local.pendingSwitch || null;
  if (
    p &&
    (p.oldTabs.includes(from) ||
      p.beforeIds?.includes(from) ||
      p.show === from ||
      p.swap?.show === from ||
      p.swap?.fromActive === from ||
      p.swap?.pins?.includes(from))
  ) {
    const nextP = { ...p, oldTabs: p.oldTabs.map(swap) };
    if (nextP.beforeIds) nextP.beforeIds = nextP.beforeIds.map(swap);
    if (nextP.show === from) nextP.show = to;
    if (nextP.swap) {
      nextP.swap = {
        ...nextP.swap,
        show: swap(nextP.swap.show),
        fromActive: swap(nextP.swap.fromActive),
        pins: nextP.swap.pins?.map(swap),
      };
    }
    changed.pendingSwitch = changedLocal.pendingSwitch = nextP;
  }
  if (r) changed.pendingRetry = { ...r, open: r.open.map((x) => ({ ...x, id: swap(x.id) })) };
  // wie getStartPlan() und setStartPlan()
  const startPlan = (ps) => ({ ...ps, known: ps.known.map(swap), blank: swap(ps.blank), ...(ps.rebuild ? { move: ps.move.map(swap), links: ps.links.map(swap), drop: ps.drop.map(swap), active: swap(ps.active) } : {}) });
  if (pendingStart) changed.pendingStart = startPlan(pendingStart);
  if (local.pendingStart) changedLocal.pendingStart = startPlan(local.pendingStart);
  if (startCopies) {
    Object.assign(changed, {
      startCopies: startCopies.map((c) => ({ ...c, id: swap(c.id) })),
      startFed: startFed.map((c) => ({ ...c, id: swap(c.id) })),
      startSeen: (startSeen || []).map(swap),
      startNew: Object.fromEntries(Object.entries(startNew).map(([id, at]) => [swap(+id), at])),
    });
  }
  const { stashMuted, pendingFeed: f, stashWins, pendingMove, pendingDelete: d } = local;
  if (stashMuted?.includes(from)) changedLocal.stashMuted = stashMuted.map(swap);
  if (f?.known.includes(from)) changedLocal.pendingFeed = { ...f, known: f.known.map(swap) };
  for (const rec of Object.values(stashWins || {})) {
    if (!rec.tabs?.includes(from)) continue;
    rec.tabs = rec.tabs.map(swap);
    changedLocal.stashWins = stashWins;
  }
  if (pendingMove?.tabs?.includes(from)) changedLocal.pendingMove = { ...pendingMove, tabs: pendingMove.tabs.map(swap) };
  if (d?.groups.some((g) => g.tabIds.includes(from))) {
    changedLocal.pendingDelete = { ...d, groups: d.groups.map((g) => ({ ...g, tabIds: g.tabIds.map(swap) })) };
  }
  if (Object.keys(changed).length) await setSession(changed);
  if (Object.keys(changedLocal).length) await setLocal(changedLocal);
}
