// Ton der Ablagen (muteStash / stashMuted, #298, #344, #390)

const mutedByUs = (t) => !!t.mutedInfo?.muted && t.mutedInfo.reason === 'extension' && t.mutedInfo.extensionId === chrome.runtime.id;

async function syncMute(hint = null) {
  try {
    const { muteStash, stashMuted } = await muteKept.get();
    if (!muteStash && !stashMuted.length) return; // #298
    const ours = new Set(stashMuted);
    const fast = hint && typeof hint === 'object' && muteStash;
    const { stash, mains } = fast ? {} : await scan();
    const toMute = fast ? hint.toMute || [] : muteStash ? [...stash.values()].flatMap(stashTabsOf) : [];
    const toUnmute = fast ? hint.toUnmute || [] : [...stash.values(), ...mains].flatMap((w) => w.tabs);
    const next = new Set(fast ? ours : []);
    const handled = new Set();
    const ops = [];
    for (const t of toMute) {
      if (ours.has(t.id) && mutedByUs(t)) {
        handled.add(t.id);
        next.add(t.id);
      } else if (!t.mutedInfo?.muted && !t.discarded) {
        handled.add(t.id);
        ops.push(chrome.tabs.update(t.id, { muted: true }).then((r) => r && next.add(t.id), noop));
      }
    }
    for (const t of toUnmute) {
      if (handled.has(t.id)) continue;
      const mine = ours.has(t.id) && mutedByUs(t);
      if (mine && t.discarded) {
        next.add(t.id); // entladene erst beim Neuladen umschalten (#390)
        continue;
      }
      next.delete(t.id);
      if (mine) ops.push(chrome.tabs.update(t.id, { muted: false }).catch(noop));
    }
    await Promise.all(ops);
    if (next.size !== ours.size || [...next].some((id) => !ours.has(id))) await setLocal({ stashMuted: [...next] }); // #344
  } catch (e) {
    warn('Stummschalten der Ablagen', e);
  }
}

async function scheduleMute() {
  const { muteStash, stashMuted } = await muteKept.get();
  if (muteStash || stashMuted.length) debounce('mute', 300, () => syncMute());
}

function playingOf(wsId, s, stash, mains, withStash = true) {
  const { sw, showing } = windowsOf(wsId, s, stash, mains);
  return tabsOfWins(withStash ? sw : null, showing).filter((t) => t.audible);
}
const audibleOf = (wsId, s, stash, mains) => playingOf(wsId, s, stash, mains).filter((t) => !t.mutedInfo?.muted);
const silencedOf = (wsId, s, stash, mains, muteStash) => playingOf(wsId, s, stash, mains, !muteStash).filter((t) => t.mutedInfo?.muted);

async function muteWs(wsId, on) {
  const [s, { stash, mains }] = await Promise.all([sess(), scan()]);
  const tabs = on ? audibleOf(wsId, s, stash, mains) : silencedOf(wsId, s, stash, mains, !!(await get1L('muteStash')));
  await Promise.all(tabs.map((t) => chrome.tabs.update(t.id, { muted: on })));
}
