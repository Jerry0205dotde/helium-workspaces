// Hintergrundlogik: automatische Sicherung als Datei. Damit Workspaces ein entferntes Profil
// überleben, schreibt native-host.sh regelmäßig einen Export außerhalb von Downloads und Profil
// (#221), je Profil in einen Ordner nach seinem Schlüssel (#215), reihum AUTO_KEEP Dateien.

// Option „Automatisch sichern“: alle so viele Tage, 0 = nie. Ohne eigene Wahl täglich, sobald
// native-host.sh einmal geantwortet hat, ohne ihn ginge jede Sicherung schief.
const AUTO_CHOICES = [0, 1, 7];
const AUTO_DEFAULT = 1;
const AUTO_KEEP = 10;
// Wo native-host.sh die Sicherungen ablegt, wenn XDG_DATA_HOME nicht gesetzt ist. Nach der
// ersten Sicherung zeigt die Exportseite den tatsächlichen Ordner.
const AUTO_DIR = '~/.local/share/helium-workspaces/backups/';
// So lange darf native-host.sh für eine Sicherung brauchen
const AUTO_TIMEOUT = 60000;
const HOUR = 3600000;

// In Inkognito nie: Die Sicherung schriebe Inkognito-Tabs auf die Festplatte, in den Ordner des
// normalen Profils (incognito.js)
async function getAutoBackup() {
  if (INCOGNITO) return 0;
  const { autoBackup, nativeHost } = await chrome.storage.local.get(['autoBackup', 'nativeHost']);
  if (autoBackup === undefined) return nativeHost ? AUTO_DEFAULT : 0;
  return AUTO_CHOICES.includes(autoBackup) ? autoBackup : 0;
}

// Ein Wecker prüft stündlich, ob eine Sicherung fällig ist. Ein Wecker im Abstand der
// Sicherung ginge verloren, wenn der Browser zu der Zeit nicht läuft.
async function scheduleAutoBackup() {
  if (!(await getAutoBackup())) return chrome.alarms.clear('autoBackup');
  if (!(await chrome.alarms.get('autoBackup'))) await chrome.alarms.create('autoBackup', { delayInMinutes: 5, periodInMinutes: 60 });
}

// Einschalten sichert gleich, damit eine Datei da ist und man sieht, wo sie liegt
async function setAutoBackup(days) {
  if (!AUTO_CHOICES.includes(days)) throw new Error(tr('autoBackupInvalid'));
  if (INCOGNITO && days) throw new Error(tr('autoBackupIncognito'));
  await chrome.storage.local.set({ autoBackup: days });
  await scheduleAutoBackup();
  return autoBackupIfDue();
}

// Fällig nach den eingestellten Tagen (eine halbe Stunde Spielraum für den Wecker); scheitert
// sie, nach einer Stunde wieder. force: auch, wenn nichts fällig ist („Jetzt sichern“).
// Ergibt { done }, damit serial() nicht auf native-host.sh wartet; der Export entsteht darin.
let autoWriting = null;
async function autoBackupIfDue(force = false) {
  const days = await getAutoBackup();
  if (!days || autoWriting || (await getPending())) return null;
  const { autoBackupAt = 0, autoBackupCount = 0 } = await chrome.storage.local.get(['autoBackupAt', 'autoBackupCount']);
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

// Die Nachricht an native-host.sh: Dateinummer, Profilordner und der Export gzip-komprimiert in
// Base64 (Chromium nimmt höchstens 64 MiB an, #245; ein älterer Host lehnt das Feld gzip ab).
// Über einer Importgrenze scheitert sie mit klarer Meldung, statt Sicherungen zu überschreiben.
async function autoBackupMessage(slot) {
  const data = await exportAll();
  const err = exchangeLimitError(data);
  if (err) throw new Error(err);
  const gzip = new Blob([formatExchange(data)]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(gzip).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { at: Date.parse(data.exported), msg: { backup: slot, profile: await ensureToken(), gzip: btoa(bin) } };
}

async function writeAutoBackup({ at, msg }, count) {
  let timer;
  try {
    const r = await Promise.race([
      chrome.runtime.sendNativeMessage(NATIVE_HOST, msg),
      new Promise((resolve, reject) => (timer = setTimeout(() => reject(new Error(tr('autoBackupTimeout'))), AUTO_TIMEOUT))),
    ]);
    if (!r?.ok) throw new Error(r?.error === 'write' ? tr('autoBackupWriteFailed', r.file || '') : tr('autoBackupHostFailed', r?.error || ''));
    await chrome.storage.local.set({ autoBackupAt: at, autoBackupFile: r.file, autoBackupCount: count + 1 });
    // autoBackupId: Download-ID aus Fassungen, die nach Downloads gesichert haben
    await chrome.storage.local.remove(['autoBackupError', 'autoBackupId']);
  } catch (e) {
    await autoBackupFailed(/native messaging host not found/i.test(e?.message) ? new Error(tr('autoBackupNoHost')) : e);
  } finally {
    clearTimeout(timer);
  }
}

async function autoBackupFailed(e) {
  console.warn('[workspaces] Automatische Sicherung', e);
  await chrome.storage.local.set({ autoBackupError: { at: Date.now(), message: String(e?.message || e) } });
}

// Stand für die Exportseite und das Popup. dir ist der Ordner der letzten Sicherung, vor der
// ersten der, in den sie ohne XDG_DATA_HOME käme. incognito: In der Inkognito-Instanz lässt
// sich nichts einschalten (setAutoBackup), die Exportseite sperrt dann die Auswahl.
async function autoBackupState() {
  const [{ autoBackupAt, autoBackupFile, autoBackupError, token }, days] = await Promise.all([
    chrome.storage.local.get(['autoBackupAt', 'autoBackupFile', 'autoBackupError', 'token']),
    getAutoBackup(),
  ]);
  const dir = autoBackupFile ? autoBackupFile.replace(/[^/]*$/, '') : `${AUTO_DIR}${token || ''}${token ? '/' : ''}`;
  const last = autoBackupAt ? { at: autoBackupAt, file: autoBackupFile || '' } : null;
  return { days, choices: AUTO_CHOICES, keep: AUTO_KEEP, dir, last, error: days ? autoBackupError || null : null, incognito: INCOGNITO };
}
