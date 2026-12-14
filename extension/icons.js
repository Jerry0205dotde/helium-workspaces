// Hintergrundlogik: Symbol, Titel und Plakette des Workspace-Knopfs

const iconCache = new Map();

function drawIcon(ws, size) {
  const c = new OffscreenCanvas(size, size);
  const x = c.getContext('2d');
  const r = size * 0.24;
  x.fillStyle = ws.color || COLORS[0];
  x.beginPath();
  x.roundRect(0, 0, size, size, r);
  x.fill();
  const label = wsLabel(ws);
  x.fillStyle = '#ffffff';
  x.font = `600 ${Math.round(size * (ws.emoji ? 0.7 : 0.64))}px system-ui, sans-serif`;
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(label, size / 2, size / 2 + size * 0.05);
  return x.getImageData(0, 0, size, size);
}

function iconFor(ws) {
  const key = `${ws.id}|${ws.color}|${ws.emoji}|${ws.name}`;
  if (!iconCache.has(key)) iconCache.set(key, { 16: drawIcon(ws, 16), 32: drawIcon(ws, 32) });
  return iconCache.get(key);
}

// Workspaces und gescheiterte Tabs für die Symbole, für mehrere Tabs einmal geladen
async function iconSource() {
  const { workspaces, lastWs } = await getConfig();
  return { workspaces, lastWs, failed: await failedCounts() };
}

// Was zuletzt je Tab gesetzt wurde, damit ein Wechsel nur abweichende Tabs neu setzt. Chromium
// setzt die Werte nur beim Laden einer Seite zurück (forgetTabIcon).
const tabIconSet = new Map();
const forgetTabIcon = (tabId) => tabIconSet.delete(tabId);

// Ohne tabId gilt die Einstellung für alle Tabs ohne eigene (siehe setGlobalIcon)
async function setTabIcon(tabId, wsId, src) {
  src ??= await iconSource();
  const ws = src.workspaces.find((w) => w.id === wsId);
  if (!ws) return;
  // Unvollständig wiederhergestellt: Zahl der fehlenden Tabs als Plakette
  const missing = src.failed.get(wsId) || 0;
  let title = missing ? tr('iconTitleMissing', ws.name, plural(missing, 'tabsNotRestored')) : tr('iconTitle', ws.name);
  // Speicher fast voll (sessionUsage): „!“, wenn keine Zahl fehlender Tabs dasteht
  if (sessionFull) title += '\n' + tr('iconTitleStorageFull');
  const badge = missing ? String(missing) : sessionFull ? '!' : '';
  const key = JSON.stringify([ws.id, ws.color, ws.emoji, ws.name, title, badge]);
  const prev = tabIconSet.get(tabId);
  if (prev?.key === key) return;
  const entry = { key, badge };
  // Vor den Aufrufen eingetragen: Bei zwei Aufrufen gilt hier wie im Browser der spätere
  tabIconSet.set(tabId, entry);
  const tab = tabId === undefined ? {} : { tabId };
  const setBadge = !prev || prev.badge !== badge;
  // setIcon mit Callback, der lastError liest: Mit Promise meldete ein geschlossener Tab
  // „Unchecked runtime.lastError“ unter chrome://extensions
  const ok = (p) => p.then(() => true, () => false);
  const ops = [
    new Promise((done) => chrome.action.setIcon({ ...tab, imageData: iconFor(ws) }, () => done(!chrome.runtime.lastError))),
    ok(chrome.action.setTitle({ ...tab, title })),
  ];
  if (setBadge) {
    ops.push(ok(chrome.action.setBadgeText({ ...tab, text: badge })));
    if (badge) ops.push(ok(chrome.action.setBadgeBackgroundColor({ ...tab, color: '#dc2626' })));
  }
  // Nicht gesetzt: beim nächsten Mal erneut versuchen
  if ((await Promise.all(ops)).includes(false) && tabIconSet.get(tabId) === entry) tabIconSet.delete(tabId);
}

// Bis ein Tab nach dem Laden sein Symbol bekommt, gilt die Einstellung ohne tabId (lastWs). Sie
// teilen sich normale und Inkognito-Instanz, deshalb setzt sie nur die normale.
async function setGlobalIcon(src) {
  if (INCOGNITO) return;
  src ??= await iconSource();
  await setTabIcon(undefined, src.lastWs, src);
}

async function updateIcons(windowId, src, hint = null) {
  src ??= await iconSource();
  await Promise.all([updateWindowIcons(windowId, src, hint), setGlobalIcon(src)]);
}

async function updateWindowIcons(windowId, src, hint = null) {
  const wsId = hint?.wsId ?? (await sess()).windowWs[windowId];
  if (!wsId) return;
  // Entladene Tabs nicht: Sie laden vorher neu, dann setzt onUpdated sie (#389)
  const tabs = (hint?.tabs ?? (await chrome.tabs.query({ windowId }))).filter((t) => !t.discarded);
  await Promise.all(tabs.map((t) => setTabIcon(t.id, wsId, src)));
}

async function updateAllIcons() {
  const s = await sess();
  const src = await iconSource();
  await Promise.all([...Object.keys(s.windowWs).map((id) => updateWindowIcons(Number(id), src)), setGlobalIcon(src)]);
}
