// Hintergrundlogik: Ton der Ablagen

// Mit der Option „Ablagen stummschalten“ (muteStash) sind die Tabs in Ablagen stumm.
// Welche Tabs die Erweiterung dafür stummgeschaltet hat, steht in 'stashMuted', in
// storage.local, damit es das Neuladen der Erweiterung übersteht (onStartup verwirft es,
// Tab-IDs gelten nur innerhalb einer Browsersitzung). Nur diese schaltet sie wieder ein, sobald sie in einem Hauptfenster
// liegen oder die Option aus ist, und nur, solange sie noch von ihr stumm sind: Von Hand
// stummgeschaltete Tabs bleiben stumm. Läuft nach jeder Aktion und jedem Abgleich und
// kurz nachdem ein Tab außerhalb der Hauptfenster entsteht oder dorthin kommt.
// Entladene Tabs (discarded) spielt nichts ab: Sie werden erst umgeschaltet, wenn sie wieder
// laden (tabs.onUpdated mit discarded: false, scheduleMute). Bis dahin bleibt ein von ihr stummer
// entladener Tab in stashMuted, auch in einem Hauptfenster (#390).
const mutedByUs = (t) => !!t.mutedInfo?.muted && t.mutedInfo.reason === 'extension' && t.mutedInfo.extensionId === chrome.runtime.id;

// hint: { toMute, toUnmute } aus einem Wechsel. Ist muteStash an, reichen diese beiden Listen
// ohne vollen scan() über alle Fenster.
async function syncMute(hint = null) {
  try {
    const { muteStash, stashMuted } = await muteKept.get();
    // Option aus und nichts mehr von ihr stumm: kein Fenster durchsuchen (#298)
    if (!muteStash && !stashMuted.length) return;
    const ours = new Set(stashMuted);
    if (hint && typeof hint === 'object' && muteStash) {
      const next = new Set(ours);
      const ops = [];
      for (const t of hint.toMute || []) {
        if (ours.has(t.id) && mutedByUs(t)) continue;
        if (!t.mutedInfo?.muted && !t.discarded) ops.push(chrome.tabs.update(t.id, { muted: true }).then((r) => r && next.add(t.id), () => {}));
      }
      for (const t of hint.toUnmute || []) {
        // Ein entladener bleibt stumm und vermerkt, bis er wieder lädt (#390)
        if (t.discarded && ours.has(t.id) && mutedByUs(t)) continue;
        next.delete(t.id);
        if (ours.has(t.id) && mutedByUs(t)) ops.push(chrome.tabs.update(t.id, { muted: false }).catch(() => {}));
      }
      await Promise.all(ops);
      if (next.size !== ours.size || [...next].some((id) => !ours.has(id))) await setLocal({ stashMuted: [...next] });
      return;
    }
    const { stash, mains } = await scan();
    const keep = new Set();
    // Alle Tabs gleichzeitig umschalten statt einzeln nacheinander: Bei 100 Tabs je Workspace
    // hielt das jeden Wechsel um 160 ms auf (#344)
    const mute = [];
    for (const t of muteStash ? [...stash.values()].flatMap(stashTabsOf) : []) {
      if (ours.has(t.id) && mutedByUs(t)) keep.add(t.id);
      else if (!t.mutedInfo?.muted && !t.discarded) mute.push(chrome.tabs.update(t.id, { muted: true }).then((r) => r && keep.add(t.id), () => {}));
    }
    await Promise.all(mute);
    const unmute = [...stash.values(), ...mains].flatMap((w) => w.tabs).filter((t) => ours.has(t.id) && !keep.has(t.id) && mutedByUs(t));
    for (const t of unmute) if (t.discarded) keep.add(t.id);
    await Promise.all(unmute.filter((t) => !t.discarded).map((t) => chrome.tabs.update(t.id, { muted: false }).catch(() => {})));
    // Nur bei Änderung schreiben, nicht nach jedem Umbenennen oder Umsortieren (#344)
    if (keep.size !== ours.size || [...keep].some((id) => !ours.has(id))) await setLocal({ stashMuted: [...keep] });
  } catch (e) {
    console.warn('[workspaces] Stummschalten der Ablagen', e);
  }
}

// Öffnet ein Tab in einer Ablage einen neuen (etwa über target=_blank) oder zieht man
// einen Tab hinein, wäre der sonst bis zur nächsten Aktion hörbar. Ebenso ein entladener Tab,
// der wieder lädt: in einer Ablage noch nicht stumm, in einem Hauptfenster noch stumm (#390).
async function scheduleMute() {
  const { muteStash, stashMuted } = await muteKept.get();
  if (muteStash || stashMuted.length) debounce('mute', 300, () => syncMute());
}

// Tabs eines Workspace, die gerade Ton abspielen (angeheftete gehören zu keinem). Chromium
// meldet audible auch für stumme Tabs, die sonst zu hören wären.
function playingOf(wsId, s, stash, mains, withStash = true) {
  const { sw, showing } = windowsOf(wsId, s, stash, mains);
  return [...showing.flatMap(movableTabsOf), ...(sw && withStash ? stashTabsOf(sw) : [])].filter((t) => t.audible);
}

const audibleOf = (wsId, s, stash, mains) => playingOf(wsId, s, stash, mains).filter((t) => !t.mutedInfo?.muted);

// Stumme Tabs, die sonst zu hören wären. Ohne die Ablage, solange die Option „Ablagen
// stummschalten“ an ist: syncMute schaltet Tabs dort gleich wieder stumm.
const silencedOf = (wsId, s, stash, mains, muteStash) =>
  playingOf(wsId, s, stash, mains, !muteStash).filter((t) => t.mutedInfo?.muted);

// Klick auf das Lautsprecher-Zeichen im Popup: bleibt stumm, bis man den Ton über das durchgestrichene im
// Popup oder am Tab wieder einschaltet, auch nach dem Zurückholen aus der Ablage
async function muteWs(wsId) {
  const s = await sess();
  const { stash, mains } = await scan();
  await Promise.all(audibleOf(wsId, s, stash, mains).map((t) => chrome.tabs.update(t.id, { muted: true })));
}

// Klick auf das durchgestrichene Lautsprecher-Zeichen im Popup: gibt den stummen Tabs ihren Ton zurück
async function unmuteWs(wsId) {
  const s = await sess();
  const { stash, mains } = await scan();
  const { muteStash } = await chrome.storage.local.get('muteStash');
  await Promise.all(silencedOf(wsId, s, stash, mains, !!muteStash).map((t) => chrome.tabs.update(t.id, { muted: false })));
}
