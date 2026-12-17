// Export- und Importseite (eigenes Popup-Fenster)
let text = null;
let earlierAt = null;
let preview = null;
let busy = false;
let autoOff = false;

const modeEl = (v) => document.querySelector(`input[name=mode][value=${v}]`);
const mode = () => document.querySelector('input[name=mode]:checked').value;
const closing = () => sum(preview.current, (w) => w.open) - (preview.keep || 0);
const autoLabel = (d) => (!d ? tr('autoNever') : d === 1 ? tr('autoDaily') : tr('autoWeekly'));
const refreshAuto = () => send({ type: 'autoBackupState' }).then(renderAuto, () => {});
const setDisabled = (on) => document.querySelectorAll('button:not(#key-copy), input, select').forEach((b) => (b.disabled = on));

localize();

function syncModes() {
  if (!preview) return;
  const [m, r] = [modeEl('merge'), modeEl('replace')];
  m.disabled = !!preview.mergeError;
  r.disabled = !!preview.replaceError;
  if (m.checked && m.disabled && !r.disabled) r.checked = true;
  if (r.checked && r.disabled && !m.disabled) m.checked = true;
  $('import').disabled = (m.checked && m.disabled) || (r.checked && r.disabled);
}

async function run(statusText, fn) {
  if (busy) return;
  busy = true;
  setDisabled(true);
  $('status').textContent = statusText;
  try {
    await fn();
  } finally {
    busy = false;
    setDisabled(false);
    $('auto').disabled = autoOff;
    syncModes();
    $('status').textContent = '';
  }
}

// Wartet über chrome.downloads bis zur Fertigstellung (#243)
function save(url, filename) {
  return new Promise((resolve, reject) => {
    let id;
    const early = [];
    const done = (fn, v) => {
      chrome.downloads.onChanged.removeListener(changed);
      fn(v);
    };
    const check = (d) => {
      if (d.id !== id) return;
      if (d.state?.current === 'complete') done(resolve);
      else if (d.state?.current === 'interrupted') {
        const why = d.error?.current;
        done(reject, new Error(why === 'USER_CANCELED' ? tr('exportCanceled') : tr('exportInterrupted', why || '?')));
      }
    };
    const changed = (d) => (id === undefined ? early.push(d) : check(d));
    chrome.downloads.onChanged.addListener(changed);
    chrome.downloads
      .download({ url, filename })
      .then(async (i) => {
        id = i;
        $('status').textContent = tr('exportStarted');
        for (const d of early.splice(0)) check(d);
        const [item] = await chrome.downloads.search({ id });
        if (item) check({ id, state: { current: item.state }, error: { current: item.error } });
      })
      .catch((e) => done(reject, e));
  });
}

$('export').addEventListener('click', () =>
  run(tr('exporting'), async () => {
    $('export-result').textContent = '';
    setBox($('export-error'));
    try {
      const data = await send({ type: 'export' });
      const json = formatExchange(data);
      const blob = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      try {
        await save(blob, `helium-workspaces-${data.exported.slice(0, 10)}.json`);
      } finally {
        URL.revokeObjectURL(blob);
      }
      const n = sum(data.workspaces, (w) => w.tabs.length);
      const wss = plural(data.workspaces.length, 'workspaces');
      $('export-result').textContent = data.pinned.length
        ? tr('exportDonePinned', wss, tabs(n), plural(data.pinned.length, 'pinnedTabsDative'))
        : tr('exportDone', wss, tabs(n));
      const warn = exchangeLimitError(data, json);
      if (warn) showError($('export-error'), tr('exportNotImportable'), warn);
    } catch (e) {
      $('export-result').textContent = tr('exportFailed', errorText(e));
    }
  }),
);

function renderAuto(a) {
  autoOff = !!a.incognito; // #354
  $('auto-text').textContent = autoOff ? tr('autoBackupIncognito') : tr('autoText', a.dir, a.keep);
  $('auto').disabled = autoOff || busy;
  fillSelect($('auto'), a.choices, autoLabel, a.days);
  const { last, error } = a;
  $('auto-info').textContent = !last ? '' : last.file ? tr('autoLast', when(last.at), last.file) : tr('autoLastAt', when(last.at));
  setBox($('auto-error'), error && [h('p', 'msg', tr('autoFailed', when(error.at))), linkedText('detail', errorText(error.message))]);
}
$('auto').addEventListener('change', () => {
  const days = Number($('auto').value);
  run(tr('saving'), async () => {
    try {
      renderAuto(await send({ type: 'autoBackup', days }));
    } catch (e) {
      await refreshAuto();
      $('auto-info').textContent = `${tr('settingFailed')} ${errorText(e)}`;
    }
  });
});
send({ type: 'autoBackupState' }).then(renderAuto, (e) => ($('auto-info').textContent = errorText(e)));

function resetConfirm() {
  const b = $('import');
  b.className = 'btn primary';
  b.textContent = tr('importButton');
  delete b.dataset.confirm;
}
function resetImport() {
  text = earlierAt = preview = null;
  document.querySelectorAll('#earlier-list li').forEach((el) => el.classList.remove('chosen'));
  modeEl('merge').checked = true;
  $('preview').hidden = true;
  setBox($('error'));
  resetConfirm();
}
const settingText = ({ key, value }) =>
  key === 'muteStash'
    ? tr('settingValue', tr('muteStash'), value ? tr('settingOn') : tr('settingOff'))
    : key === 'unloadAfter'
      ? tr('settingValue', tr('unloadAfter'), unloadLabel(value))
      : tr('settingValue', tr('autoHeading'), autoLabel(value));

function render() {
  const p = preview;
  const total = sum(p.workspaces, (w) => w.tabs);
  const groups = sum(p.workspaces, (w) => w.groups);
  const parts = [plural(p.workspaces.length, 'workspaces'), tabs(total), groups && plural(groups, 'tabGroups'), p.pinned && plural(p.pinned, 'pinnedTabs')].filter(Boolean);
  const date = p.exported && new Date(p.exported);
  $('summary').textContent = earlierAt
    ? tr('earlierSummary', when(earlierAt), parts.join(', '))
    : date && !isNaN(date)
      ? tr('fileValidDate', parts.join(', '), date.toLocaleString(tr('lang')))
      : tr('fileValid', parts.join(', '));
  $('file-list').replaceChildren(...p.workspaces.map((w) => h('li', '', wsInfo(w, tabs(w.tabs) + (w.groups ? `, ${plural(w.groups, 'groups')}` : '')))));
  const changed = p.settings.filter((s) => s.changed).map(settingText);
  $('settings').hidden = !p.settings.length;
  $('settings').textContent = changed.length ? tr('settingsPlan', changed.join(', ')) : tr('settingsSame');

  const skipPin = p.pinned - p.pinnedAdd;
  $('merge-list').replaceChildren(
    ...[
      p.mergeError && li(p.mergeError, 'warn'),
      ...p.workspaces.map((w) => {
        if (!w.target) return li(tr('mergeNew', w.name, tabs(w.tabs)));
        const { name, by } = w.target;
        const why = by === 'id' ? tr('mergeById') : tr('mergeByName');
        const skip = w.tabs - w.add;
        return li(!w.add ? tr('mergeNothing', name, why, tabs(w.tabs)) : skip ? tr('mergeAddSkip', name, why, w.add, skip) : tr('mergeAdd', name, why, w.add));
      }),
      p.pinned && li(skipPin ? tr('pinnedPlanSkip', p.pinnedAdd, skipPin) : tr('pinnedPlan', p.pinnedAdd)),
    ].filter(Boolean),
  );

  const failed = sum(p.current, (w) => w.failed);
  const names = p.current.map((w) => tr('quoted', w.name)).join(', ');
  $('replace-list').replaceChildren(
    ...[
      p.replaceError && li(p.replaceError, 'warn'),
      li(tr('replaceDelete', plural(p.current.length, 'workspaces'), names, tabs(closing())), 'warn'),
      failed && li(tr('replaceDiscard', plural(failed, 'notRestoredTabs')), 'warn'),
      li(tr('replaceCreate', plural(p.workspaces.length, 'workspaces'))),
      p.keep && li(tr('replaceKeep', tabs(p.keep))),
      li(tr('replacePinned')),
      li(tr('replaceUndo')),
    ].filter(Boolean),
  );
  syncModes();
  $('preview').hidden = false;
}

function loadSource(statusText, failText, getText, at = null) {
  run(statusText, async () => {
    resetImport();
    $('import-result').textContent = '';
    if (at !== null) $('file').value = '';
    try {
      const raw = await getText();
      if (raw == null) return;
      text = raw;
      preview = await send({ type: 'importPreview', text });
      earlierAt = at;
      if (at !== null) {
        $('earlier-list').querySelector(`li[data-at="${at}"]`)?.classList.add('chosen');
        modeEl('replace').checked = true;
      }
      render();
    } catch (e) {
      text = null;
      showError($('error'), failText, e);
    }
  });
}
$('file').addEventListener('change', () =>
  loadSource(tr('checkingFile'), tr('fileRejected'), () => {
    const file = $('file').files[0];
    if (!file) return null;
    if (file.size > EXCHANGE_LIMITS.bytes) throw new Error(tr('fileTooLarge'));
    return file.text();
  }),
);

function renderEarlier(list) {
  $('earlier').hidden = !list.length;
  $('earlier-list').replaceChildren(
    ...list.map((e) => {
      const parts = [plural(e.workspaces, 'workspaces'), tabs(e.tabs), e.pinned && plural(e.pinned, 'pinnedTabs')].filter(Boolean);
      return h(
        'li',
        { 'data-at': String(e.at) },
        h('span', 'name', when(e.at)),
        h('span', 'meta', parts.join(', ')),
        h('button', { class: 'btn', onclick: () => loadSource(tr('checkingEarlier'), tr('earlierRejected'), () => send({ type: 'earlierText', at: e.at }), e.at) }, tr('earlierButton')),
      );
    }),
  );
}
send({ type: 'earlier' }).then(renderEarlier, () => {});
document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', resetConfirm));

$('import').addEventListener('click', (e) => {
  if (!text || e.detail > 1) return;
  const m = mode();
  const b = $('import');
  if (m === 'replace' && !b.dataset.confirm) {
    run(tr('checkingCurrent'), async () => {
      $('error').hidden = true;
      try {
        preview = await send({ type: 'importPreview', text });
      } catch (err) {
        return showError($('error'), tr('fileRejected'), err);
      }
      render();
      if (preview.replaceError) return showError($('error'), tr('importFailed'), preview.replaceError);
      b.dataset.confirm = '1';
      b.className = 'btn danger';
      b.textContent = closing() ? tr('confirmReplaceTabs', tabs(closing())) : tr('confirmReplace');
    }).then(() => !b.disabled && b.focus());
    return;
  }
  run(tr('importing'), async () => {
    $('error').hidden = true;
    try {
      const r = await send({ type: 'import', text, mode: m, confirmed: m === 'replace' });
      const parts = [
        r.created && tr('resCreated', plural(r.created, 'workspaces')),
        r.merged && tr('resMerged', plural(r.merged, 'workspaces')),
        tr('resAdded', tabs(r.added)),
        r.skipped && tr('resSkipped', r.skipped),
        r.pinned && tr('resPinned', plural(r.pinned, 'pinnedTabs')),
        r.settings && tr('resSettings', plural(r.settings, 'settings')),
        r.removed && tr('resRemoved', plural(r.removed, 'oldWorkspaces'), tabs(r.closed)),
        r.kept && tr('resKept', tabs(r.kept)),
      ].filter(Boolean);
      const msg = r.failed ? tr('importDoneFailed', parts.join(', '), tabs(r.failed)) : tr('importDone', parts.join(', '));
      resetImport();
      $('file').value = '';
      $('import-result').textContent = msg;
      if (r.settings) await refreshAuto();
    } catch (err) {
      resetConfirm();
      showError($('error'), tr('importFailed'), err);
    }
  });
});

showKey($('key-value'), $('key-copy')).then((r) => r?.nativeHost === true && refreshAuto()); // #357
