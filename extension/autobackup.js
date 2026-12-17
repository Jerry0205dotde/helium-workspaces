// Automatische Sicherungen über native-host.sh (#215, #221, #245)

const AUTO_CHOICES = [0, 1, 7];
const AUTO_DEFAULT = 1;
const AUTO_KEEP = 10;
const AUTO_DIR = '~/.local/share/helium-workspaces/backups/';
const AUTO_TIMEOUT = 60000;
const HOUR = 3600000;

async function getAutoBackup() {
  if (INCOGNITO) return 0; // keine Inkognito-Tabs auf Platte schreiben
  const { autoBackup, nativeHost } = await getL(['autoBackup', 'nativeHost']);
  return autoBackup === undefined ? (nativeHost ? AUTO_DEFAULT : 0) : AUTO_CHOICES.includes(autoBackup) ? autoBackup : 0;
}

async function scheduleAutoBackup() {
  if (!(await getAutoBackup())) return chrome.alarms.clear('autoBackup');
  if (!(await chrome.alarms.get('autoBackup'))) await chrome.alarms.create('autoBackup', { delayInMinutes: 5, periodInMinutes: 60 });
}

async function setAutoBackup(days) {
  if (!AUTO_CHOICES.includes(days)) throw new Error(tr('autoBackupInvalid'));
  if (INCOGNITO && days) throw new Error(tr('autoBackupIncognito'));
  await setLocal({ autoBackup: days });
  await scheduleAutoBackup();
  return autoBackupIfDue();
}

let autoWriting = null;
async function autoBackupIfDue(force = false) {
  const days = await getAutoBackup();
  if (!days || autoWriting || (await getPending())) return null;
  const { autoBackupAt = 0, autoBackupCount = 0 } = await getL(['autoBackupAt', 'autoBackupCount']);
  if (!force && Date.now() - autoBackupAt < days * 24 * HOUR - HOUR / 2) return null;
  let msg;
  try {
    msg = await autoBackupMessage((autoBackupCount % AUTO_KEEP) + 1);
  } catch (e) {
    await autoBackupFailed(e);
    return null;
  }
  autoWriting = writeAutoBackup(msg, autoBackupCount).finally(() => (autoWriting = null));
  return { done: autoWriting };
}

async function autoBackupMessage(slot) {
  const data = await exportAll();
  const err = exchangeLimitError(data);
  if (err) throw new Error(err);
  const bytes = new Uint8Array(await new Response(new Blob([formatExchange(data)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { at: Date.parse(data.exported), msg: { backup: slot, profile: await ensureToken(), gzip: btoa(bin) } };
}

async function writeAutoBackup({ at, msg }, count) {
  let timer;
  try {
    const r = await Promise.race([
      chrome.runtime.sendNativeMessage(NATIVE_HOST, msg),
      new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(tr('autoBackupTimeout'))), AUTO_TIMEOUT))),
    ]);
    if (!r?.ok) throw new Error(r?.error === 'write' ? tr('autoBackupWriteFailed', r.file || '') : tr('autoBackupHostFailed', r?.error || ''));
    await setLocal({ autoBackupAt: at, autoBackupFile: r.file, autoBackupCount: count + 1 });
    await delLocal('autoBackupError');
  } catch (e) {
    await autoBackupFailed(/native messaging host not found/i.test(e?.message) ? new Error(tr('autoBackupNoHost')) : e);
  } finally {
    clearTimeout(timer);
  }
}

async function autoBackupFailed(e) {
  warn('Automatische Sicherung', e);
  await setLocal({ autoBackupError: { at: Date.now(), message: String(e?.message || e) } });
}

async function autoBackupState() {
  const [{ autoBackupAt, autoBackupFile, autoBackupError, token }, days] = await Promise.all([
    getL(['autoBackupAt', 'autoBackupFile', 'autoBackupError', 'token']),
    getAutoBackup(),
  ]);
  const dir = autoBackupFile ? autoBackupFile.replace(/[^/]*$/, '') : `${AUTO_DIR}${token ? `${token}/` : ''}`;
  return {
    days,
    choices: AUTO_CHOICES,
    keep: AUTO_KEEP,
    dir,
    last: autoBackupAt ? { at: autoBackupAt, file: autoBackupFile || '' } : null,
    error: days ? autoBackupError || null : null,
    incognito: INCOGNITO,
  };
}
