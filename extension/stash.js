// Titel „HWS-Ablage <Schlüssel> · <Name>“ fürs KWin-Skript; mit ?shown fehlt der Schlüssel,
// sodass die Ablage sichtbar bleibt. Neu gelesen nur über STASH_TITLE (#248, #388).
const shown = new URLSearchParams(location.search).has('shown');
localize();

async function setTitle() {
  const wsId = location.hash.slice(1);
  const { workspaces, token } = await chrome.storage.local.get(['workspaces', 'token']);
  const ws = (workspaces || []).find((w) => w.id === wsId);
  document.title = `HWS-Ablage ${shown ? '' : `${token || ''} `}· ${ws ? ws.name : wsId}`;
}

setTitle();
window.addEventListener('hashchange', setTitle);
new BroadcastChannel(STASH_TITLE).onmessage = setTitle;
