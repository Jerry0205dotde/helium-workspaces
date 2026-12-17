// Symbol, Titel und Plakette des Workspace-Knopfs

const iconCache = new Map();
function drawIcon(ws, size) {
  const x = new OffscreenCanvas(size, size).getContext('2d');
  x.fillStyle = ws.color || COLORS[0];
  x.beginPath();
  x.roundRect(0, 0, size, size, size * 0.24);
  x.fill();
  x.fillStyle = '#ffffff';
  x.font = `600 ${Math.round(size * (ws.emoji ? 0.7 : 0.64))}px system-ui, sans-serif`;
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(wsLabel(ws), size / 2, size * 0.55);
  return x.getImageData(0, 0, size, size);
}
function iconFor(ws) {
  const key = `${ws.id}|${ws.color}|${ws.emoji}|${ws.name}`;
  if (!iconCache.has(key)) iconCache.set(key, { 16: drawIcon(ws, 16), 32: drawIcon(ws, 32) });
  return iconCache.get(key);
}

const iconSource = async () => ({ ...(await getConfig()), failed: await failedCounts() });
const tabIconSet = new Map();
const forgetTabIcon = (tabId) => tabIconSet.delete(tabId);

async function setTabIcon(tabId, wsId, src) {
  src ??= await iconSource();
  const ws = src.workspaces.find((w) => w.id === wsId);
  if (!ws) return;
  const missing = src.failed.get(wsId) || 0;
  let title = missing ? tr('iconTitleMissing', ws.name, plural(missing, 'tabsNotRestored')) : tr('iconTitle', ws.name);
  if (sessionFull) title += '\n' + tr('iconTitleStorageFull');
  const badge = missing ? String(missing) : sessionFull ? '!' : '';
  const key = JSON.stringify([ws.id, ws.color, ws.emoji, ws.name, title, badge]);
  const prev = tabIconSet.get(tabId);
  if (prev?.key === key) return;
  const entry = { key, badge };
  tabIconSet.set(tabId, entry);
  const tab = tabId === undefined ? {} : { tabId };
  const ok = (p) => p.then(() => true, () => false);
  // setIcon per Callback gegen „Unchecked runtime.lastError“ bei geschlossenen Tabs
  const ops = [
    new Promise((done) => chrome.action.setIcon({ ...tab, imageData: iconFor(ws) }, () => done(!chrome.runtime.lastError))),
    ok(chrome.action.setTitle({ ...tab, title })),
  ];
  if (!prev || prev.badge !== badge) {
    ops.push(ok(chrome.action.setBadgeText({ ...tab, text: badge })));
    if (badge) ops.push(ok(chrome.action.setBadgeBackgroundColor({ ...tab, color: '#dc2626' })));
  }
  if ((await Promise.all(ops)).includes(false) && tabIconSet.get(tabId) === entry) tabIconSet.delete(tabId);
}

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
  const tabs = (hint?.tabs ?? (await tabsOf(windowId))).filter((t) => !t.discarded); // #389
  await Promise.all(tabs.map((t) => setTabIcon(t.id, wsId, src)));
}
async function updateAllIcons() {
  const [s, src] = await Promise.all([sess(), iconSource()]);
  await Promise.all([...Object.keys(s.windowWs).map((id) => updateWindowIcons(Number(id), src)), setGlobalIcon(src)]);
}
