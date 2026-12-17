// Tabs aus Sicherung anlegen, gescheiterte/zurückgestellte verwalten, verlorene ergänzen

const failedEntry = (e, list) =>
  !e.g ? e : { ...e, gs: [...new Set([...(e.gs || []), ...list.filter((o) => o !== e && o.g === e.g).map((o) => o.url)])] };

async function openEntry(e, props, list, failed) {
  try {
    return await openTab({ ...props, url: e.url });
  } catch (err) {
    warn('Tab nicht wiederherstellbar:', e.url, err);
    failed.push(props.pinned ? e : failedEntry(e, list));
    return null;
  }
}

// Anker-Tabs, vor denen zurückgestellte Einträge (at) angelegt werden (#383)
async function addAnchor(tabId) {
  const anchors = (await get1S('laterAnchors')) || [];
  if (!anchors.includes(tabId)) await setSession({ laterAnchors: [...anchors, tabId].slice(-20) });
}
async function anchorIndex(e, windowId, anchors) {
  if (!e.at || !anchors.includes(e.at)) return {};
  const t = await getTab(e.at);
  return t && t.windowId === windowId && !t.pinned ? { index: t.index } : {};
}

// Ordnet nach Abbruch seither angelegte Tabs den geplanten Einträgen zu (withActive: #383)
function matchAdded(list, tabs, gone, withActive = false) {
  const have = [];
  let i = 0;
  for (const t of tabs) {
    while (gone.includes(i)) i++;
    if (urlOf(t) !== list[i]?.url) {
      if (withActive) {
        const ai = list.findIndex((e, k) => e.a && e.url && !gone.includes(k));
        if (ai > i && urlOf(t) === list[ai].url) have.push(t);
      }
      break;
    }
    have.push(t);
    i++;
  }
  return have;
}

// Legt Tabs aus list in windowId an ({ ids, failed, later, active }); deckelt auf LOAD_AT_ONCE,
// der zuletzt aktive (a: true, #351, #383) bekommt immer einen Platz. onFail (#148), onOpen (#186).
async function recreate(list, windowId, pinned = false, join = false, have = [], gone = [], onFail = null, onOpen = null) {
  const ids = [];
  const failed = [];
  const later = [];
  const grouped = [];
  let active = null;
  const ai = pinned || join ? -1 : list.findIndex((e, i) => e.a && e.url && !gone.includes(i));
  let haveActive = null;
  if (ai >= 0 && have.length) {
    const before = list.slice(0, ai).filter((e, i) => e.url && !gone.includes(i));
    const last = have.at(-1);
    if (have.length <= before.length && urlOf(last) === list[ai].url && urlOf(last) !== before[have.length - 1].url) {
      haveActive = last;
      have = have.slice(0, -1);
    }
  }
  const anchors = join && list.some((e) => e.at) ? (await get1S('laterAnchors')) || [] : [];
  let n = 0;
  let loading = null; // einmal abgefragt, dann mitgezählt (#389)
  for (const [i, e] of list.entries()) {
    if (!e.url) continue;
    if (gone.includes(i)) {
      failed.push(pinned ? e : failedEntry(e, list));
      continue;
    }
    let t = i === ai && haveActive ? haveActive : have[n];
    const free = i < ai ? LOAD_AT_ONCE - 1 : LOAD_AT_ONCE;
    if (!t && !pinned && i !== ai && (later.length || (ids.length && (loading ??= (await restoredLoading()).n) >= free))) {
      later.push(failedEntry(e, list));
      continue;
    }
    n++;
    if (!t) {
      t = await openEntry(e, { windowId, pinned, ...(await anchorIndex(e, windowId, anchors)) }, list, failed);
      if (!t) {
        await onFail?.(i, e);
        continue;
      }
      await onOpen?.(i, t);
    }
    if (i === ai && later.length) {
      for (const [k, x] of later.entries()) later[k] = { ...x, at: t.id };
      await addAnchor(t.id);
    }
    ids.push(t.id);
    if (e.a) active ??= t.id;
    if (!pinned && (await unloadLaterNote(t.id)) && loading !== null) loading++;
    if (e.g && !pinned) grouped.push({ id: t.id, e, i });
  }
  if (!pinned && ids.length) await unloadLaterSave();
  const used = new Set();
  for (const members of groupBy(grouped, (m) => m.e.g).values()) {
    const { e } = members[0];
    try {
      const { title, color } = groupProps(e);
      const gs = new Set(members.flatMap((m) => m.e.gs || []));
      let same = null;
      if (join && gs.size) {
        for (const t of await tabsOf(windowId)) {
          if (t.groupId < 0 || used.has(t.groupId) || !gs.has(urlOf(t))) continue;
          const g = await chrome.tabGroups.get(t.groupId);
          if (g.title === title && g.color === color && (same = g)) break;
        }
      }
      used.add(await groupEntry(members.map((m) => m.id), windowId, e, same?.id ?? null));
    } catch (err) {
      warn('Gruppe nicht wiederherstellbar', err);
      for (const m of members) {
        try {
          await chrome.tabs.remove(m.id);
          ids.splice(ids.indexOf(m.id), 1);
          failed.push(failedEntry(m.e, list));
          await onFail?.(m.i, m.e);
        } catch {
          // Tab bleibt ungruppiert erhalten
        }
      }
    }
  }
  return { ids, failed, later, active: ids.includes(active) ? active : null };
}

const asPinned = (failed) => failed.map((e) => ({ ...e, p: true }));
function dropFrom(pool, is, last = false) {
  for (const arr of pool) {
    const i = last ? arr.findLastIndex(is) : arr.findIndex(is);
    if (i >= 0) return void arr.splice(i, 1);
  }
}

async function keepFailed(wsId, failed) {
  if (!failed.length) return;
  const { backup, backupPinned } = await getBackup();
  const b = backupSlot(backup, wsId);
  for (const e of failed) dropFrom(e.p ? [backupPinned] : [(b.shown ??= []), (b.stash ??= [])], (a) => a.url === e.url);
  b.failed = [...(b.failed || []), ...failed];
  await setLocal({ backup, backupPinned });
}

async function keepLater(wsId, later, from = null) {
  if (!later.length && from !== 'saved') return;
  const { backup } = await getBackup();
  if (!later.length && !backup[wsId]?.later?.length) return; // nicht unnötig speichern (#290)
  const more = addLater(backup, wsId, later, from);
  await setLocal({ backup });
  if (more) feedSoon();
}

function addLater(backup, wsId, later, from = null) {
  const b = backupSlot(backup, wsId);
  const old = b.later || [];
  const pool = from === 'saved' ? [old, (b.stash ??= []), (b.shown ??= [])] : from === 'shown' ? [(b.shown ??= [])] : [];
  for (const e of [...later].reverse()) dropFrom(pool, (a) => a.url === e.url && !a.a === !e.a, true); // #383
  b.later = from === 'saved' ? later : from === 'shown' ? [...later, ...old] : [...old, ...later];
  if (!b.later.length) delete b.later;
  return !!b.later;
}

const scheduleFeed = () => debounce('feed', 100, feedLater, 500); // #346
let feedTimer = null;
function feedSoon() {
  clearTimeout(feedTimer);
  feedTimer = setTimeout(() => serial(feedLater), LOAD_TIMEOUT);
}

// Legt zurückgestellte Tabs (later, pinnedLater) wellenweise nach (#305, #346, #389)
async function feedLater() {
  clearTimeout(feedTimer);
  const failed = new Map();
  let pinnedFailed = 0;
  const done = () => ({ failed, pinnedFailed });
  const { local, session } = await getMarks();
  if (busyMarks({ local: { ...local, pendingFeed: null }, session })) return done();
  const before = await getBackup();
  if (!local.pendingFeed && !before.pinnedLater.length && !Object.values(before.backup).some((b) => b?.later?.length)) return done();
  const addFailed = (ws, n) => n && failed.set(ws, (failed.get(ws) || 0) + n);
  const resumed = await resumeFeed();
  let changed = !!resumed;
  if (resumed?.pinned) pinnedFailed += resumed.failed;
  else if (resumed) addFailed(resumed.ws, resumed.failed);
  const { backup, pinnedLater } = resumed ? await getBackup() : before;
  const [s, { stash, mains }] = await Promise.all([sess(), scan()]);
  let more = false;
  let saved = false;
  try {
    for (const ws of Object.keys(backup).filter((id) => backup[id].later?.length)) {
      const { sw, showing } = windowsOf(ws, s, stash, mains);
      const win = showing[0] || sw;
      if (!win) continue;
      if ((await restoredLoading()).n >= LOAD_AT_ONCE) {
        more = true;
        break;
      }
      const r = await feedInto(ws, win.id, [], [], backup);
      more ||= r.more;
      addFailed(ws, r.failed);
      changed = true;
    }
    if (pinnedLater.length && mains.length) {
      pinnedFailed += (await feedPinned(mains[0].id, [], [], true)).failed;
      changed = true;
    }
    if (more) {
      const { wait } = await restoredLoading();
      feedTimer = setTimeout(() => serial(feedLater), wait === Infinity ? 0 : wait);
    }
    if (!changed) return done();
    await updateAllIcons();
    saved = await snapshot();
  } finally {
    movedSaved(saved);
  }
  await syncMute();
  return done();
}

const noteFed = markFailed(() => getMark('pendingFeed'), (pendingFeed) => setLocal({ pendingFeed }));

async function feedBatch({ ws = null, pinned = false }, windowId, have = [], gone = [], { backup = null, thenSnapshot = !!backup } = {}) {
  if (!have.length && !gone.length) {
    const known = (await tabsOf(windowId)).map((t) => t.id);
    await setLocal({ pendingFeed: { ...(pinned ? { pinned: true } : { ws }), windowId, known } });
  }
  const read = !pinned && backup ? { backup } : await getBackup();
  const list = pinned ? read.pinnedLater : read.backup[ws]?.later || [];
  const r = await moving(async () => {
    const out = await recreate(list, windowId, pinned, !pinned, have, gone, noteFed);
    if (out.ids.length) scheduleSnapshot();
    return out;
  }, thenSnapshot);
  if (thenSnapshot) {
    // Abbild aktualisieren für den Fall, dass das letzte Fenster vor snapshot() schließt (#345)
    const [tabs, g] = await Promise.all([tabsOf(windowId).catch(() => []), !pinned ? chrome.tabGroups.query({ windowId }).catch(() => null) : null]);
    if (tabs.length) remember([{ id: windowId, incognito: INCOGNITO, tabs }], g);
  }
  if (pinned) {
    if (r.failed.length) {
      const { backup: cur } = await getBackup();
      const target = (await sess()).windowWs[windowId] || (await getConfig()).lastWs;
      const b = backupSlot(cur, target);
      b.failed = [...(b.failed || []), ...asPinned(r.failed)];
      await setLocal({ backup: cur, pinnedLater: null, pendingFeed: null });
    }
    await delLocal(['pinnedLater', 'pendingFeed']);
    return { failed: r.failed.length };
  }
  const b = read.backup[ws];
  if (b) {
    if (r.later.length) b.later = r.later;
    else delete b.later;
    if (r.failed.length) b.failed = [...(b.failed || []), ...r.failed];
    await markSnapshotDue();
    await setLocal({ backup: read.backup, pendingFeed: null });
  }
  await delLocal('pendingFeed');
  await noteStartFed(ws, r.ids);
  return { more: r.later.length > 0, failed: r.failed.length };
}
const feedInto = (ws, windowId, have, gone, backup) => feedBatch({ ws }, windowId, have, gone, { backup });
const feedPinned = (windowId, have, gone, thenSnapshot) => feedBatch({ pinned: true }, windowId, have, gone, { thenSnapshot });

async function resumeFeed() {
  const f = await get1L('pendingFeed');
  if (!f || (await get1S('entriesUntil')) === undefined) return null;
  const [{ backup, pinnedLater }, { stash, mains }] = await Promise.all([getBackup(), scan()]);
  const list = f.pinned ? pinnedLater : backup[f.ws]?.later || [];
  let win;
  if (f.pinned) win = mains.find((w) => w.id === f.windowId);
  else {
    const { sw, showing } = windowsOf(f.ws, await sess(), stash, mains);
    win = [...showing, sw].find((w) => w?.id === f.windowId);
  }
  if (!list.length || !win) {
    await delLocal('pendingFeed');
    return null;
  }
  const gone = goneIn(f.failed, list);
  const have = matchAdded(list, win.tabs.filter((t) => !f.known.includes(t.id) && !!t.pinned === !!f.pinned && !isStashTab(t)), gone);
  info('setze unterbrochenes Nachlegen fort:', f.pinned ? 'pinned' : f.ws, have.length);
  return f.pinned
    ? { pinned: true, failed: (await feedPinned(f.windowId, have, gone)).failed }
    : { ws: f.ws, failed: (await feedInto(f.ws, f.windowId, have, gone)).failed };
}

async function noteStartFed(ws, ids) {
  const { startCopies, startWs, startFed = [] } = await getS(['startCopies', 'startWs', 'startFed']);
  if (!startCopies || startWs !== ws || !ids.length) return;
  const added = (await chrome.tabs.query({})).filter((t) => ids.includes(t.id)).map((t) => ({ id: t.id, url: urlOf(t) }));
  await setSession({ startFed: [...startFed, ...added] });
}

async function retryFailed(windowId, wsId) {
  await resumeSwitch();
  const s0 = await sess();
  windowId = resolveWindowId(windowId, s0);
  if (s0.windowWs[windowId] !== wsId) await switchTo(windowId, wsId);
  const s = await sess();
  windowId = resolveWindowId(windowId, s);
  if (s.windowWs[windowId] !== wsId || !(await getBackup()).backup[wsId]?.failed?.length) return;
  await setSession({ pendingRetry: { ws: wsId, windowId, open: [], failed: [] } });
  await retryInto(wsId, windowId);
  await updateAllIcons();
  await snapshot();
}

// pendingRetry protokolliert offene/gescheiterte Indizes in list für resumeRetry (#186, #242)
async function retryInto(ws, windowId, have = new Map(), gone = new Set()) {
  const list = (await getBackup()).backup[ws]?.failed || [];
  const note = async (key, x) => {
    const r = await get1S('pendingRetry');
    if (r) await setSession({ pendingRetry: { ...r, [key]: [...r[key], x] } });
  };
  const part = (pinned) => {
    const idx = [...list.keys()].filter((i) => !list[i].p === !pinned);
    const h = [];
    for (const i of idx) {
      if (!list[i].url || gone.has(i)) continue;
      if (!have.has(i)) break;
      h.push(have.get(i));
    }
    return recreate(
      idx.map((i) => list[i]),
      windowId,
      pinned,
      !pinned,
      h,
      [...idx.keys()].filter((k) => gone.has(idx[k])),
      (k, e) => note('failed', { i: idx[k], url: e.url }),
      (k, t) => note('open', { i: idx[k], url: list[idx[k]].url, id: t.id }),
    );
  };
  const { still, later } = await moving(async () => {
    const p = await part(true);
    const r = await part(false);
    return { still: [...p.failed, ...r.failed], later: r.later };
  });
  const { backup } = await getBackup();
  if (backup[ws]) backup[ws].failed = still;
  const more = later.length > 0 && addLater(backup, ws, later);
  await setLocal({ backup });
  await removeSession('pendingRetry');
  if (more) feedSoon();
}

async function resumeRetry() {
  const r = await get1S('pendingRetry');
  if (!r) return false;
  const list = (await getBackup()).backup[r.ws]?.failed || [];
  if (!list.length || (await sess()).windowWs[r.windowId] !== r.ws) {
    await removeSession('pendingRetry');
    return false;
  }
  const gone = new Set(goneIn(r.failed, list));
  const have = new Map();
  for (const x of r.open.filter((x) => list[x.i]?.url === x.url)) {
    const t = await getTab(x.id);
    if (t?.windowId === r.windowId) have.set(x.i, t);
    else gone.add(x.i);
  }
  info('setze unterbrochenen erneuten Versuch fort:', r.ws, have.size);
  await retryInto(r.ws, r.windowId, have, gone);
  return true;
}

async function dismissFailed(wsId) {
  const { backup } = await getBackup();
  if (!backup[wsId]?.failed) return;
  delete backup[wsId].failed;
  await setLocal({ backup });
  await updateAllIcons();
}

// Exakte LCS bis ALIGN_CELLS (8 MB), darüber linear gierig (#194)
const ALIGN_CELLS = 1 << 22;
function align(saved, live) {
  const match = new Array(saved.length).fill(-1);
  let lo = 0;
  let n = saved.length;
  let m = live.length;
  while (lo < n && lo < m && saved[lo] === live[lo]) match[lo] = lo++;
  while (n > lo && m > lo && saved[n - 1] === live[m - 1]) match[--n] = --m;
  const rows = n - lo;
  const cols = m - lo;
  if (!rows || !cols) return match;
  if ((rows + 1) * (cols + 1) > ALIGN_CELLS) return alignGreedy(saved, live, lo, n, m, match);
  const w = cols + 1;
  const dp = new Uint16Array((rows + 1) * w);
  for (let i = rows - 1; i >= 0; i--) {
    const s = saved[lo + i];
    const row = i * w;
    for (let j = cols - 1; j >= 0; j--) {
      const k = row + j;
      if (s === live[lo + j]) dp[k] = dp[k + w + 1] + 1;
      else {
        const a = dp[k + w];
        const b = dp[k + 1];
        dp[k] = a > b ? a : b;
      }
    }
  }
  for (let i = 0, j = 0; i < rows && j < cols; ) {
    const k = i * w + j;
    if (saved[lo + i] === live[lo + j]) match[lo + i++] = lo + j++;
    else if (dp[k + w] >= dp[k + 1]) i++;
    else j++;
  }
  return match;
}

function alignGreedy(saved, live, lo, n, m, match) {
  const s = saved.slice(lo, n);
  const l = live.slice(lo, m);
  const fwd = greedyMatch(s, l);
  const bwd = greedyMatch(s.reverse(), l.reverse()).reverse().map((j) => (j < 0 ? -1 : l.length - 1 - j));
  const best = bwd.filter((j) => j >= 0).length > fwd.filter((j) => j >= 0).length ? bwd : fwd;
  for (let i = 0; i < best.length; i++) match[lo + i] = best[i] < 0 ? -1 : lo + best[i];
  return match;
}

function greedyMatch(saved, live) {
  // Einmalige URLs als Zahl direkt in der Map, Mehrfach-URLs als [cursor, ...indizes]
  const positions = (list) => {
    const at = new Map();
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      const p = at.get(u);
      if (p === undefined) at.set(u, i);
      else if (typeof p === 'number') at.set(u, [0, p, i]);
      else p.push(i);
    }
    return (url, from) => {
      const p = at.get(url);
      if (p === undefined) return Infinity;
      if (typeof p === 'number') return p >= from ? p : Infinity;
      let k = p[0] + 1;
      while (k < p.length && p[k] < from) k++;
      p[0] = k - 1;
      return k < p.length ? p[k] : Infinity;
    };
  };
  const inLive = positions(live);
  const inSaved = positions(saved);
  const match = new Array(saved.length).fill(-1);
  for (let i = 0, j = 0; i < saved.length && j < live.length; ) {
    if (saved[i] === live[j]) match[i++] = j++;
    else {
      const dj = inLive(saved[i], j) - j;
      const di = inSaved(live[j], i) - i;
      if (dj === Infinity || (di !== Infinity && dj > di)) i++;
      else j++;
    }
  }
  return match;
}

// Ergänzt nach Browserstart Tabs, die Chromium beim Wiederherstellen verlor (#150, #265)
async function repairFromBackup(cfg, s, stash, mains) {
  const { backup } = await getBackup();
  let changed = false;
  for (const ws of cfg.workspaces) {
    const b = backup[ws.id];
    const { sw, showing: wins } = windowsOf(ws.id, s, stash, mains);
    if (!b || (!wins.length && !sw)) continue;
    const live = tabsOfWins(sw, wins);
    const shown = (b.shown || []).filter((e) => e.url);
    const saved = [...shown, ...(b.stash || [])].filter((e) => e.url);
    let budget = saved.length - live.length;
    if (budget <= 0) continue;
    const match = align(saved.map((e) => e.url), live.map(urlOf));
    const takeNeed = bagOf(missingIn(saved, live.map((t) => ({ url: urlOf(t) }))), (e) => e.url);
    for (const c of closedTabs) {
      if (c.at <= savedChanges || ![...wins, sw].some((w) => w?.id === c.windowId)) continue;
      if (c.url === null || takeNeed(c.url)) budget--;
    }
    if (budget <= 0) continue;
    const gap = [];
    for (let i = 0; i < saved.length; ) {
      if (match[i] >= 0) {
        i++;
        continue;
      }
      let k = i;
      while (k < saved.length && match[k] < 0) k++;
      const deficit = k - i - ((k < saved.length ? match[k] : live.length) - (i > 0 ? match[i - 1] : -1) - 1);
      for (let x = Math.max(i, k - deficit); x < k; x++) gap.push(x);
      i = k;
    }
    const missing = new Set();
    for (const x of [...gap, ...saved.keys()]) {
      if (budget > 0 && match[x] < 0 && !missing.has(x) && takeNeed(saved[x].url)) {
        missing.add(x);
        budget--;
      }
    }
    if (!missing.size) continue;

    const created = new Map();
    const failed = [];
    let anchor = null;
    for (let x = 0; x < saved.length; x++) {
      if (x === shown.length) anchor = null;
      if (match[x] >= 0) {
        anchor = live[match[x]].id;
        continue;
      }
      if (!missing.has(x)) continue;
      const a = anchor && (await getTab(anchor));
      const windowId = a ? a.windowId : (x < shown.length ? wins[0] || sw : sw || wins[0]).id;
      const index = a ? a.index + 1 : (await tabsOf(windowId)).filter((t) => t.pinned || isStashTab(t)).length;
      const t = await openEntry(saved[x], { windowId, index }, saved, failed);
      if (!t) continue;
      created.set(x, t);
      anchor = t.id;
      changed = true;
      info('verlorenen Tab ergänzt:', saved[x].url);
    }
    await keepFailed(ws.id, failed);
    const byGroup = groupBy([...saved.keys()], (y) => saved[y].g || null);
    for (const [x, t] of created) {
      const e = saved[x];
      if (!e.g) continue;
      try {
        let gid = null;
        for (const y of byGroup.get(e.g) || []) {
          if (y === x) continue;
          const other = match[y] >= 0 ? live[match[y]] : created.get(y);
          const cur = other && (await getTab(other.id));
          if (cur && cur.windowId === t.windowId && cur.groupId >= 0) {
            gid = cur.groupId;
            break;
          }
        }
        await groupEntry([t.id], t.windowId, e, gid);
      } catch (err) {
        warn('Gruppe nicht ergänzbar', err);
      }
    }
  }
  return changed;
}
