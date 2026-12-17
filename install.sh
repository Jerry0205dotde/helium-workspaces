#!/bin/bash
# Richtet Helium Workspaces auf diesem Gerät ein: KWin-Skript, Native-Messaging-Host und die
# Erweiterung selbst, ohne git clone und ohne Rückfrage:
#   curl -fsSL https://github.com/Jerry0205dotde/helium-workspaces/releases/latest/download/install.sh | bash
# Allein aufgerufen (über curl) holt es das Paket des neuesten Releases und führt dessen install.sh
# aus. Installiert wird nach ${XDG_DATA_HOME:-~/.local/share}/helium-workspaces/app/.
# native-host.sh meldet install.sh bei Helium, Google Chrome, Chromium, Brave, Vivaldi und Edge an:
# Die Erweiterung schickt ihm bei jedem Start ihren Schlüssel für kwinrc, er schreibt die
# automatischen Sicherungen nach ~/.local/share/helium-workspaces/backups/ (bleiben auch nach
# --uninstall) und hält KWin-Skript und Host auf ihrem Stand (./install.sh --update <Version>).
# In Helium installiert install.sh die Erweiterung aus dem Chrome Web Store, wenn sie in keinem
# Profil ist, und stellt in Profilen mit ihr einmalig „Dort weitermachen, wo ich aufgehört habe“
# ein und heftet ihren Button an (läuft der Browser, sobald er beendet ist).
# Aufruf: ./install.sh [--browsers Liste] [Schlüssel]. Ein Schlüssel kommt zu den eingetragenen
# dazu (jedes Profil mit der Erweiterung hat einen eigenen), --remove <Schlüssel> trägt einen aus.
# --browsers: kommagetrennt die Fensterklassen (X11) bzw. App-IDs (Wayland) der Browser, deren
# Ablagen versteckt werden, z. B. helium,brave-browser; leer: Standardliste.
# --uninstall holt versteckte Ablagen zurück, entfernt das KWin-Skript samt Einträgen in kwinrc
# und meldet native-host.sh ab; die Erweiterung bleibt.
# --update [Version] holt den neuen Stand (im Klon ohne Version mit git pull) und richtet ihn neu
# ein, Schlüssel und Browserliste bleiben.
# Vorher prüft es Programme und KWin (qdbus6, qdbus-qt6 oder qdbus).
# ./install.sh --help zeigt diesen Text.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"

LOC="${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}"
case "$LOC" in C|C.*|POSIX|"") ;; *) LOC="${LANGUAGE:+$LANGUAGE:}$LOC" ;; esac
DE=""
IFS=: read -ra LANGS <<< "$LOC"
for l in "${LANGS[@]}"; do
  case "$l" in
    de|de_*|de.*|de@*) DE=1; break ;;
    en|en_*|en.*|en@*|C|C.*|POSIX) break ;;
  esac
done
t() { if [ -n "$DE" ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }
die() { t "$1" "$2" >&2; exit 1; }
list_msg() { printf '\n'; t "$1" "$2"; shift 2; printf '  %s\n' "$@"; }

RELEASES="${HWS_RELEASES:-https://github.com/Jerry0205dotde/helium-workspaces/releases}"
fetch_release() {
  local path=latest/download pkg="$2/.package.tar.gz" ok=0 https=()
  [ -z "$1" ] || path="download/v$1"
  local url="$RELEASES/$path/helium-workspaces.tar.gz"
  [[ "$url" != https://* ]] || https=(--proto "=https" --proto-redir "=https")
  mkdir -p "$2" || return 1
  if command -v curl >/dev/null; then
    if ! curl -fsSL --retry 2 "${https[@]}" -o "$pkg" "$url" || ! tar -xzf "$pkg" -C "$2"; then ok=1; fi
  elif ! wget -qO "$pkg" "$url" || ! tar -xzf "$pkg" -C "$2"; then
    ok=1
  fi
  rm -f "$pkg"
  return $ok
}
complete_release() { [ -f "$1/install.sh" ] && [ -f "$1/native-host.sh" ] && [ -f "$1/kwin/metadata.json" ]; }

# Einzeln (curl … | bash) das neueste Release laden und ausführen; stdin auf /dev/null
if [ ! -f "${BASH_SOURCE[0]:-}" ] || ! complete_release "$DIR"; then
  for p in tar mktemp; do command -v "$p" >/dev/null || die "Es fehlt $p." "$p is missing."; done
  command -v curl >/dev/null || command -v wget >/dev/null \
    || die "Zum Herunterladen braucht install.sh curl oder wget." "install.sh needs curl or wget to download."
  BOOT="$(mktemp -d)"
  trap 'rm -rf "$BOOT"' EXIT
  t "Lade Helium Workspaces herunter …" "Downloading Helium Workspaces …"
  if ! { fetch_release "" "$BOOT" && complete_release "$BOOT"; }; then
    die "Herunterladen fehlgeschlagen ($RELEASES)." "Download failed ($RELEASES)."
  fi
  bash "$BOOT/install.sh" "$@" </dev/null
  exit $?
fi

DATA="${XDG_DATA_HOME:-}"
[[ "$DATA" == /* ]] || DATA="$HOME/.local/share"
STATE="$DATA/helium-workspaces"
APP="$STATE/app"
DONE="$STATE/prefs-done"
PENDING_FILE="$STATE/prefs-pending"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
BROWSER_DIRS=("net.imput.helium:Helium" "google-chrome:Google Chrome" "chromium:Chromium"
  "google-chrome-beta:Google Chrome Beta" "google-chrome-unstable:Google Chrome Dev"
  "BraveSoftware/Brave-Browser:Brave" "vivaldi:Vivaldi" "microsoft-edge:Microsoft Edge")
EXT_ID=jchklfejnmfphkbcpnhdejmeoncejjbe # feste entpackte ID (#51)
STORE_ID=lgbjnmadobikjaclledhpooneefdojao
HOST_NAME=helium_workspaces
EXTERNAL_JSON='{"external_update_url": "https://update-url-to-be-replaced.qjz9zk"}'

host_manifest() { printf '%s/%s/NativeMessagingHosts/%s.json' "$CONFIG" "${1%%:*}" "$HOST_NAME"; }
external_file() { printf '%s/%s/External Extensions/%s.json' "$CONFIG" "$1" "$STORE_ID"; }
json_esc() { local s="${1//\\/\\\\}"; printf '%s' "${s//\"/\\\"}"; }
has_ext() { [[ "$content" == *"\"$EXT_ID\":{"* || "$content" == *"\"$STORE_ID\":{"* ]]; }
ext_uninstalled() { [[ "$content" =~ \"external_uninstalls\":\[[^]]*\"$STORE_ID\" ]]; }

browser_running() {
  local lock pid
  lock="$(readlink "$1/SingletonLock" 2>/dev/null)" || return 1
  [ "${lock%-*}" = "$(uname -n)" ] || return 1
  pid="${lock##*-}"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null && RUNNING_PID="$pid"
}
all_alive() { local p; for p; do kill -0 "$p" 2>/dev/null || return 1; done; }

read_prefs() {
  content="$(<"$1")"
  [ ! -f "${1%/Preferences}/Secure Preferences" ] || content+="$(<"${1%/Preferences}/Secure Preferences")"
}

patch_prefs() {
  python3 -I - "$@" 2>/dev/null <<'EOF'
import json, os, sys, tempfile
profile, *ids = sys.argv[1:]
f = os.path.join(profile, 'Preferences')
with open(f, encoding='utf-8') as h:
    prefs = json.load(h)
before = json.dumps(prefs, sort_keys=True)
session = prefs.setdefault('session', {})
restore = session.get('restore_on_startup', 5) == 5
if restore: session['restore_on_startup'] = 1
ext = prefs.setdefault('extensions', {})
pinned = ext.get('pinned_extensions')
pinned = pinned if isinstance(pinned, list) else []
ext['pinned_extensions'] = pinned + [i for i in ids if i not in pinned]
if json.dumps(prefs, sort_keys=True) != before:
    fd, tmp = tempfile.mkstemp(dir=profile, prefix='.Preferences.', suffix='.tmp')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as h:
            json.dump(prefs, h, separators=(',', ':'), ensure_ascii=False)
            h.flush(); os.fsync(h.fileno())
        os.chmod(tmp, os.stat(f).st_mode & 0o7777)
        os.replace(tmp, f)
    except BaseException:
        os.unlink(tmp); raise
    if restore: print('restore')
EOF
}

apply_prefs() {
  local entry dir prefs profile name ids out
  PREFS_FIXED=() PREFS_WAITING=() WAIT_PIDS=()
  command -v python3 >/dev/null || return 0
  for entry in "${BROWSER_DIRS[@]}"; do
    dir="$CONFIG/${entry%%:*}"
    for prefs in "$dir/Default/Preferences" "$dir"/Profile\ */Preferences; do
      [ -f "$prefs" ] || continue
      profile="${prefs%/Preferences}"
      ! grep -qxF "$profile" "$DONE" 2>/dev/null || continue
      read_prefs "$prefs"
      ids=()
      [[ "$content" != *"\"$EXT_ID\":{"* ]] || ids+=("$EXT_ID")
      [[ "$content" != *"\"$STORE_ID\":{"* ]] || ids+=("$STORE_ID")
      [[ ${#ids[@]} -gt 0 || "$profile" != "$dir/Default" || ! -f "$(external_file "${entry%%:*}")" ]] \
        || ext_uninstalled || ids+=("$STORE_ID")
      [ ${#ids[@]} -gt 0 ] || continue
      name="${entry#*:}: ${profile/#"$HOME"/\~}"
      if browser_running "$dir"; then PREFS_WAITING+=("$name"); WAIT_PIDS+=("$RUNNING_PID"); continue; fi
      out="$(patch_prefs "$profile" "${ids[@]}")" || continue
      mkdir -p "$STATE" && printf '%s\n' "$profile" >> "$DONE"
      [ "$out" != restore ] || PREFS_FIXED+=("$name")
    done
  done
}

# --watch-prefs: wartet im Hintergrund (flock), bis laufende Browser schließen, setzt dann Preferences
if [ "${1:-}" = --watch-prefs ]; then
  exec 9>"${XDG_RUNTIME_DIR:-/tmp}/helium-workspaces-prefs.$UID.lock"
  flock -n 9 || exit 0
  grace=1
  while :; do
    [ -f "$PENDING_FILE" ] || exit 0
    apply_prefs
    if [ ${#PREFS_WAITING[@]} -eq 0 ]; then
      [ -n "$grace" ] && [ -s "$PENDING_FILE" ] && { grace=""; sleep 15; continue; }
      rm -f "$PENDING_FILE"; exit 0
    fi
    grace=""
    while all_alive "${WAIT_PIDS[@]}"; do sleep 2; done
    sleep 1
  done
fi

TOKENS=() BROWSERS="" SET_BROWSERS="" UNINSTALL="" UPDATE="" REMOVE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --browsers)
      [[ $# -ge 2 && "$2" != -* ]] \
        || die "--browsers braucht eine Liste, z. B. --browsers helium,brave-browser" \
               "--browsers needs a list, e.g. --browsers helium,brave-browser"
      BROWSERS="$2"; SET_BROWSERS=1; shift 2 ;;
    --browsers=*) BROWSERS="${1#*=}"; SET_BROWSERS=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --update) UPDATE=1; shift ;;
    --remove) REMOVE=1; shift ;;
    -h|--help) sed -n '2,/^[^#]/s/^# \{0,1\}//p' "$0"; exit 0 ;;
    -*) die "Unbekannte Option: $1" "Unknown option: $1" ;;
    *) TOKENS+=("$1"); shift ;;
  esac
done
TOKEN="${TOKENS[0]:-}"

QDBUS=""
for q in qdbus6 qdbus-qt6 qdbus; do command -v "$q" >/dev/null && { QDBUS="$q"; break; }; done
MISSING=()
[ -n "$QDBUS" ] || MISSING+=("qdbus6 (qdbus-qt6, qdbus)")
NEED_GIT=""
[[ -z "$UPDATE" || ${#TOKENS[@]} -gt 0 || ! -e "$DIR/.git" ]] || NEED_GIT=git
for p in kpackagetool6 kreadconfig6 kwriteconfig6 sed tr ${NEED_GIT:+"$NEED_GIT"}; do
  command -v "$p" >/dev/null || MISSING+=("$p")
done
if [ -n "$UPDATE" ] && [ -z "$NEED_GIT" ]; then
  for p in tar mktemp; do command -v "$p" >/dev/null || MISSING+=("$p"); done
  command -v curl >/dev/null || command -v wget >/dev/null || MISSING+=("curl (wget)")
fi
if [ ${#MISSING[@]} -gt 0 ]; then
  t "Es fehlen Programme, die install.sh braucht:" "Programs that install.sh needs are missing:" >&2
  printf '  %s\n' "${MISSING[@]}" >&2
  die "Siehe Voraussetzungen in der README." "See Requirements in the README."
fi

kpkg() { kpackagetool6 --type=KWin/Script "$@"; }
kget() { kreadconfig6 --file kwinrc --group "$1" --key "$2"; }
kcfg() { kwriteconfig6 --file kwinrc --group "$@"; }
ktok() { kcfg Script-helium-workspaces --key token "$@"; }
kbrw() { kcfg Script-helium-workspaces --key browsers "$@"; }
kenable() { kcfg Plugins --key helium-workspacesEnabled "$@"; }
kwin() { "$QDBUS" org.kde.KWin /Scripting "org.kde.kwin.Scripting.$1" ${2:+"$2"}; }
reload_kwin() { kwin unloadScript helium-workspaces >/dev/null; kwin start >/dev/null; }
check_kwin() { kwin isScriptLoaded helium-workspaces >/dev/null; }

read_keys() {
  local k
  KEYS=()
  IFS=, read -ra k <<< "$(kget Script-helium-workspaces token | tr -d '[:space:]')"
  for k in "${k[@]}"; do [ -z "$k" ] || has_key "$k" || KEYS+=("$k"); done
}
has_key() { local k; for k in "${KEYS[@]}"; do [ "$k" = "$1" ] && return 0; done; return 1; }
join_keys() { local IFS=,; printf '%s' "${KEYS[*]}"; }
clean_key() { local k="${1##*install.sh}"; printf '%s' "$k" | tr -d '[:space:]'; }
invalid_key() {
  die "Ungültiger Schlüssel. In der Erweiterung unter Exportieren / Importieren → \"Schlüssel für install.sh\" kopieren." \
      "Invalid key. Copy it in the extension under Export / import → \"Key for install.sh\"."
}

if [ -n "$UPDATE" ]; then
  UPDATE_VERSION="${TOKENS[0]:-}"
  [[ ${#TOKENS[@]} -le 1 && -z "$SET_BROWSERS$UNINSTALL$REMOVE" && ( ${#TOKENS[@]} -eq 0 || "$UPDATE_VERSION" =~ ^[0-9]+(\.[0-9]+){0,3}$ ) ]] \
    || die "--update nimmt keine weiteren Angaben außer einer Version, Schlüssel und Browserliste bleiben wie eingetragen." \
           "--update takes no further arguments except a version, the key and the browser list stay as they are."
  check_kwin
  read_keys # bereinigt wie beim Eintragen (#294)
  if [ -z "$UPDATE_VERSION" ] && [ -e "$DIR/.git" ]; then
    git -C "$DIR" pull --ff-only
    NEW="$DIR"
  else
    NEW="$(mktemp -d)"
    trap 'rm -rf "$NEW"' EXIT
    if ! { fetch_release "$UPDATE_VERSION" "$NEW" && complete_release "$NEW"; }; then
      die "Herunterladen fehlgeschlagen ($RELEASES), es bleibt beim bisherigen Stand." \
          "Download failed ($RELEASES), nothing changed."
    fi
  fi
  HWS_NO_EXT=1 bash "$NEW/install.sh" ${KEYS[0]:+"$(join_keys)"} </dev/null
  if [ -f "$NEW/extension/manifest.json" ]; then
    VERSION="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$NEW/extension/manifest.json")"
    # shellcheck disable=SC1111
    t "Bei der entpackten Erweiterung jetzt in chrome://extensions bei „Workspaces für KDE Plasma“ auf Neu laden klicken. Danach zeigt das Popup unten rechts die Version $VERSION." \
      "For the unpacked extension, now click Reload on \"Workspaces for KDE Plasma\" in chrome://extensions. The popup then shows version $VERSION in the bottom right."
  fi
  exit 0
fi

if [ -n "$REMOVE" ]; then
  [[ ${#TOKENS[@]} -le 1 && -z "$SET_BROWSERS$UNINSTALL" ]] \
    || die "--remove nimmt nur den Schlüssel, der ausgetragen werden soll." "--remove only takes the key to remove."
  TOKEN="$(clean_key "$TOKEN")"
  [[ "$TOKEN" =~ ^[0-9a-f]{24}$ ]] || invalid_key
  check_kwin
  read_keys
  has_key "$TOKEN" || die "Der Schlüssel $TOKEN ist nicht eingetragen." "The key $TOKEN is not set up."
  REST=()
  for k in "${KEYS[@]}"; do [ "$k" = "$TOKEN" ] || REST+=("$k"); done
  KEYS=("${REST[@]}")
  if [ ${#KEYS[@]} -gt 0 ]; then ktok "$(join_keys)"; else ktok --delete; fi
  kenable true
  reload_kwin
  if [ ${#KEYS[@]} -gt 0 ]; then
    t "Schlüssel ausgetragen. Noch eingetragen: $(join_keys)" "Key removed. Still set up: $(join_keys)"
  else
    t "Schlüssel ausgetragen. Es ist keiner mehr eingetragen, alle Ablagen sind wieder sichtbar." \
      "Key removed. No key is set up anymore, all stashes are visible again."
  fi
  exit 0
fi

if [ -n "$UNINSTALL" ]; then
  [[ ${#TOKENS[@]} -eq 0 && -z "$SET_BROWSERS" ]] \
    || die "--uninstall nimmt keine weiteren Angaben. Für einen einzelnen Schlüssel ./install.sh --remove <Schlüssel> ausführen." \
           "--uninstall takes no further arguments. To remove a single key, run ./install.sh --remove <key>."
  WAS_LOADED="$(kwin isScriptLoaded helium-workspaces)"
  if kpkg -s helium-workspaces >/dev/null 2>&1; then
    kpkg -u "$DIR/kwin" >/dev/null
    OLD_TOKEN="$(kget Script-helium-workspaces token)"
    OLD_ENABLED="$(kget Plugins helium-workspacesEnabled)"
    ROLLBACK=1
    # shellcheck disable=SC2317,SC2329
    restore_uninstall() {
      [ -n "$ROLLBACK" ] || return 0
      ROLLBACK=""
      [ -z "$OLD_TOKEN" ] || ktok "$OLD_TOKEN" || true
      if [ -n "$OLD_ENABLED" ]; then kenable "$OLD_ENABLED" || true; else kenable --delete || true; fi
      kwin unloadScript helium-workspaces >/dev/null 2>&1 || true
      [ "$WAS_LOADED" != true ] || kwin start >/dev/null 2>&1 || true
    }
    trap restore_uninstall EXIT
    ktok --delete
    kenable true
    reload_kwin
    sleep 1
    kwin unloadScript helium-workspaces >/dev/null
    kpkg -r helium-workspaces >/dev/null
    ROLLBACK=""
    trap - EXIT
  else
    kwin unloadScript helium-workspaces >/dev/null
    ktok --delete
  fi
  kenable --delete
  kbrw --delete
  for entry in "${BROWSER_DIRS[@]}"; do rm -f "$(host_manifest "$entry")"; done
  rm -rf "$APP" "$PENDING_FILE" "$DONE"
  t "KWin-Skript entfernt." "KWin script removed."
  exit 0
fi

[ ${#TOKENS[@]} -le 1 ] \
  || die "Zu viele Angaben. Mehrere Schlüssel mit Komma trennen, z. B. ./install.sh <Schlüssel1>,<Schlüssel2>." \
         "Too many arguments. Separate multiple keys with commas, e.g. ./install.sh <key1>,<key2>."
BROWSERS="$(printf '%s' "$BROWSERS" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
[[ -z "$BROWSERS" || "$BROWSERS" =~ ^[a-z0-9._][a-z0-9._-]*(,[a-z0-9._][a-z0-9._-]*)*$ ]] \
  || die "Ungültige Browserliste: $BROWSERS. Erwartet werden Fensterklassen mit Kommas dazwischen, z. B. helium,brave-browser." \
         "Invalid browser list: $BROWSERS. Expected window classes separated by commas, e.g. helium,brave-browser."
if [ -n "$TOKEN" ]; then
  TOKEN="$(clean_key "$TOKEN")"
  [[ "$TOKEN" =~ ^[0-9a-f]{24}(,[0-9a-f]{24})*$ ]] || invalid_key
fi
check_kwin

read_keys
if [ -n "$TOKEN" ]; then
  IFS=, read -ra NEW <<< "$TOKEN"
  for k in "${NEW[@]}"; do has_key "$k" || KEYS+=("$k"); done
fi

if [ "$(cd -P "$DIR" && pwd)" != "$(mkdir -p "$APP" && cd -P "$APP" && pwd)" ]; then
  APP_NEW="$(mktemp -d "$APP.new.XXXXXX")"
  APP_OLD="$APP.old.$$"
  cp -R "$DIR/install.sh" "$DIR/native-host.sh" "$DIR/kwin" "$APP_NEW/"
  chmod 755 "$APP_NEW" "$APP_NEW/install.sh" "$APP_NEW/native-host.sh"
  if ! mv "$APP" "$APP_OLD"; then rm -rf "$APP_NEW"; exit 1; fi
  if ! mv -T "$APP_NEW" "$APP"; then mv -T "$APP_OLD" "$APP" || true; rm -rf "$APP_NEW"; exit 1; fi
  rm -rf "$APP_OLD"
fi

if kpkg -s helium-workspaces >/dev/null 2>&1; then kpkg -u "$DIR/kwin" >/dev/null; else kpkg -i "$DIR/kwin" >/dev/null; fi
[ ${#KEYS[@]} -eq 0 ] || ktok "$(join_keys)"
if [ -n "$SET_BROWSERS" ]; then
  if [ -n "$BROWSERS" ]; then kbrw "$BROWSERS"; else kbrw --delete; fi
fi
kenable true
reload_kwin
[ "$(kwin isScriptLoaded helium-workspaces)" = true ] \
  || die "KWin-Skript wurde nicht geladen (Paket und kwinrc wurden bereits aktualisiert)." \
         "KWin script was not loaded (package and kwinrc were already updated)."

HOST_PATH="$(json_esc "$APP/native-host.sh")"
for entry in "${BROWSER_DIRS[@]}"; do
  [ -d "$CONFIG/${entry%%:*}" ] || { [ "$entry" = "${BROWSER_DIRS[0]}" ] && command -v helium >/dev/null; } || continue
  manifest="$(host_manifest "$entry")"
  mkdir -p "${manifest%/*}"
  printf '{\n  "name": "%s",\n  "description": "Workspaces: key for the KWin script and automatic backups",\n  "path": "%s",\n  "type": "stdio",\n  "allowed_origins": ["chrome-extension://%s/", "chrome-extension://%s/"]\n}\n' \
    "$HOST_NAME" "$HOST_PATH" "$EXT_ID" "$STORE_ID" > "$manifest"
done

EXT_ADDED=""
helium_dir="$CONFIG/net.imput.helium"
if [ -z "$TOKEN" ] && [ -z "${HWS_NO_EXT:-}" ] && [ ! -d "$DIR/extension" ] && [ ! -f "$(external_file net.imput.helium)" ] \
  && { [ -d "$helium_dir" ] || command -v helium >/dev/null; }; then
  has_ext_in_helium=""
  for prefs in "$helium_dir/Default/Preferences" "$helium_dir"/Profile\ */Preferences; do
    [ -f "$prefs" ] || continue
    read_prefs "$prefs"
    if has_ext || ext_uninstalled; then has_ext_in_helium=1; break; fi
  done
  if [ -z "$has_ext_in_helium" ]; then
    mkdir -p "$helium_dir/External Extensions"
    printf '%s\n' "$EXTERNAL_JSON" > "$(external_file net.imput.helium)"
    EXT_ADDED=1
  fi
fi

apply_prefs
if [ ${#PREFS_FIXED[@]} -gt 0 ]; then
  # shellcheck disable=SC1111
  list_msg "„Dort weitermachen, wo ich aufgehört habe“ eingestellt:" "Set \"Continue where you left off\":" "${PREFS_FIXED[@]}"
fi
NEW_KEY=""
if [ -n "$TOKEN" ] && [ ${#PREFS_WAITING[@]} -eq 0 ] && command -v python3 >/dev/null; then
  for entry in "${BROWSER_DIRS[@]}"; do
    if browser_running "$CONFIG/${entry%%:*}"; then NEW_KEY=1; break; fi
  done
fi
if [ ${#PREFS_WAITING[@]} -gt 0 ] || [ -n "$NEW_KEY" ]; then
  mkdir -p "$STATE" && printf '%s' "$NEW_KEY" > "$PENDING_FILE"
  if command -v setsid >/dev/null; then setsid -f bash "$APP/install.sh" --watch-prefs </dev/null >/dev/null 2>&1 9>&-
  else nohup bash "$APP/install.sh" --watch-prefs </dev/null >/dev/null 2>&1 9>&- & fi
fi
if [ ${#PREFS_WAITING[@]} -gt 0 ]; then
  # shellcheck disable=SC1111
  list_msg "Sobald du den Browser beendest, stellt install.sh dort „Dort weitermachen, wo ich aufgehört habe“ ein und heftet den Button an:" \
           "As soon as you quit the browser, install.sh sets \"Continue where you left off\" there and pins the button:" "${PREFS_WAITING[@]}"
fi

RESTORE_RE='"restore_on_startup":([0-9]+)'
NOT_RESTORING=()
for entry in "${BROWSER_DIRS[@]}"; do
  dir="$CONFIG/${entry%%:*}"
  for prefs in "$dir/Default/Preferences" "$dir"/Profile\ */Preferences; do
    [ -f "$prefs" ] || continue
    read_prefs "$prefs"
    has_ext || continue
    [[ "$(<"$prefs")" =~ $RESTORE_RE && "${BASH_REMATCH[1]}" = 1 ]] && continue
    profile="${prefs%/Preferences}"
    name="${entry#*:}: ${profile/#"$HOME"/\~}"
    waiting=""
    for w in "${PREFS_WAITING[@]}"; do [ "$w" = "$name" ] && { waiting=1; break; }; done
    [ -n "$waiting" ] || NOT_RESTORING+=("$name")
  done
done
if [ ${#NOT_RESTORING[@]} -gt 0 ]; then
  printf '\n'
  t "Achtung: In diesen Profilen ist die Erweiterung installiert, sie starten aber nicht mit" \
    "Warning: these profiles have the extension installed but do not start with"
  # shellcheck disable=SC1111
  t "„Dort weitermachen, wo ich aufgehört habe“:" "\"Continue where you left off\":"
  printf '  %s\n' "${NOT_RESTORING[@]}"
  t "Nach einem Neustart des Browsers laden die Tabs der Ablagen dort neu und verlieren ihren Verlauf." \
    "After a browser restart, the tabs of the stashes reload there and lose their history."
  t "Abhilfe: im Browser unter Einstellungen → Beim Start diese Option wählen." \
    "Fix: choose that option in the browser under Settings → On startup."
  printf '\n'
fi
[ ${#KEYS[@]} -lt 2 ] || t "Eingetragene Schlüssel: $(join_keys)" "Keys set up: $(join_keys)"
if [ -n "$EXT_ADDED" ]; then
  if browser_running "$helium_dir"; then
    t "Die Erweiterung kommt beim nächsten Start von Helium dazu und richtet sich dann selbst ein." \
      "The extension arrives with the next start of Helium and then sets itself up."
  else
    t "Die Erweiterung kommt beim Start von Helium dazu und richtet sich dann selbst ein." \
      "The extension arrives when Helium starts and then sets itself up."
  fi
elif [ ${#KEYS[@]} -eq 0 ]; then
  t "Noch kein Schlüssel eingetragen. Die Erweiterung trägt ihn selbst ein, sobald sie das nächste Mal startet oder du ihr Popup öffnest." \
    "No key set up yet. The extension sets it up itself the next time it starts or you open its popup."
fi
KWIN_VERSION="$(sed -n 's/^ *"Version": *"\([^"]*\)".*/\1/p' "$DIR/kwin/metadata.json")"
t "Fertig, KWin-Skript $KWIN_VERSION installiert." "Done, KWin script $KWIN_VERSION installed."
