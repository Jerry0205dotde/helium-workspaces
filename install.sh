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
# Einen alten Eintrag der Erweiterung (ID vor 0.3.0, derselbe Ordner) entfernt es mit python3, sonst
# lädt der Browser sie nicht. Vorher prüft es Programme und KWin (qdbus6, qdbus-qt6 oder qdbus).
# ./install.sh --help zeigt diesen Text.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"

# Meldungen auf Deutsch oder Englisch, Vorrang wie bei gettext (LANGUAGE, LC_ALL, LC_MESSAGES, LANG)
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
# t "deutsch" "english" gibt die Meldung in der Sprache der Sitzung aus
t() { if [ -n "$DE" ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }

# Releases mit helium-workspaces.tar.gz (install.sh, native-host.sh, kwin/); HWS_RELEASES für Tests
RELEASES="${HWS_RELEASES:-https://github.com/Jerry0205dotde/helium-workspaces/releases}"
# Das Paket der Version $1 (leer: neuestes) ganz laden, dann nach $2 entpacken; https bleibt https
fetch_release() {
  local url="$RELEASES/latest/download/helium-workspaces.tar.gz" pkg="$2/.package.tar.gz" ok=0
  local https=()
  [ -z "$1" ] || url="$RELEASES/download/v$1/helium-workspaces.tar.gz"
  [[ "$url" != https://* ]] || https=(--proto "=https" --proto-redir "=https")
  mkdir -p "$2" || return 1
  if command -v curl >/dev/null; then
    curl -fsSL --retry 2 "${https[@]}" -o "$pkg" "$url" && tar -xzf "$pkg" -C "$2" || ok=1
  else
    wget -qO "$pkg" "$url" && tar -xzf "$pkg" -C "$2" || ok=1
  fi
  rm -f "$pkg"
  return $ok
}
# Ist alles da, was ein Release-Paket ausmacht?
complete_release() { [ -f "$1/install.sh" ] && [ -f "$1/native-host.sh" ] && [ -f "$1/kwin/metadata.json" ]; }

# Allein (curl … | bash, BASH_SOURCE leer) das neueste Release holen und ausführen. Ein if-Block,
# den bash ganz liest, bevor er läuft; stdin ist noch der Rest des Skripts, deshalb /dev/null.
if [ ! -f "${BASH_SOURCE[0]:-}" ] || ! complete_release "$DIR"; then
  for p in tar mktemp; do
    command -v "$p" >/dev/null || { t "Es fehlt $p." "$p is missing." >&2; exit 1; }
  done
  command -v curl >/dev/null || command -v wget >/dev/null \
    || { t "Zum Herunterladen braucht install.sh curl oder wget." "install.sh needs curl or wget to download." >&2; exit 1; }
  BOOT="$(mktemp -d)"
  trap 'rm -rf "$BOOT"' EXIT
  t "Lade Helium Workspaces herunter …" "Downloading Helium Workspaces …"
  if ! { fetch_release "" "$BOOT" && complete_release "$BOOT"; }; then
    t "Herunterladen fehlgeschlagen ($RELEASES)." "Download failed ($RELEASES)." >&2; exit 1
  fi
  bash "$BOOT/install.sh" "$@" </dev/null
  exit $?
fi

# Hierhin installiert install.sh sich, native-host.sh und das KWin-Skript; der Host läuft von dort
DATA="${XDG_DATA_HOME:-}"
[[ "$DATA" == /* ]] || DATA="$HOME/.local/share"
APP="$DATA/helium-workspaces/app"

# Browser (Ordner unter ~/.config:Name); die Erweiterung hat entpackt EXT_ID, aus dem Store STORE_ID (#51)
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
BROWSER_DIRS=("net.imput.helium:Helium" "google-chrome:Google Chrome" "chromium:Chromium"
  "google-chrome-beta:Google Chrome Beta" "google-chrome-unstable:Google Chrome Dev"
  "BraveSoftware/Brave-Browser:Brave" "vivaldi:Vivaldi" "microsoft-edge:Microsoft Edge")
EXT_ID=jchklfejnmfphkbcpnhdejmeoncejjbe
STORE_ID=lgbjnmadobikjaclledhpooneefdojao
# Name des Native-Messaging-Hosts, unter dem die Erweiterung native-host.sh aufruft (core.js)
HOST_NAME=helium_workspaces
host_manifest() { printf '%s/%s/NativeMessagingHosts/%s.json' "$CONFIG" "${1%%:*}" "$HOST_NAME"; }

# Läuft hier ein Browser mit diesem Ordner? SingletonLock zeigt auf <Rechner>-<PID>.
browser_running() {
  local lock pid
  lock="$(readlink "$1/SingletonLock" 2>/dev/null)" || return 1
  [ "${lock%-*}" = "$(uname -n)" ] || return 1
  pid="${lock##*-}"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null && RUNNING_PID="$pid"
}
all_alive() { local p; for p; do kill -0 "$p" 2>/dev/null || return 1; done; }
# Ruft "$@" für jedes Profil der Browser auf, mit entry, dir, profile, name und content
# (Preferences samt Secure Preferences)
for_profiles() {
  local entry dir prefs profile name content
  for entry in "${BROWSER_DIRS[@]}"; do
    dir="$CONFIG/${entry%%:*}"
    for prefs in "$dir/Default/Preferences" "$dir"/Profile\ */Preferences; do
      [ -f "$prefs" ] || continue
      profile="${prefs%/Preferences}"
      name="${entry#*:}: ${profile/#"$HOME"/\~}"
      content="$(<"$prefs")"
      [ ! -f "$profile/Secure Preferences" ] || content+="$(<"$profile/Secure Preferences")"
      "$@" || :
    done
  done
}
# Python mit gemeinsamen Helfern, das Skript auf stdin. Geschrieben wird in eine neue Datei mit
# denselben Rechten, auf Platte, dann ersetzt.
PY_LIB="import json, os, sys, tempfile
def load(f):
    with open(f, encoding='utf-8') as h:
        return json.load(h)
def save(profile, f, prefs):
    fd, tmp = tempfile.mkstemp(dir=profile, prefix='.' + os.path.basename(f) + '.', suffix='.tmp')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as h:
            json.dump(prefs, h, separators=(',', ':'), ensure_ascii=False)
            h.flush()
            os.fsync(h.fileno())
        os.chmod(tmp, os.stat(f).st_mode & 0o7777)
        os.replace(tmp, f)
    except BaseException:
        os.unlink(tmp)
        raise
"
py() { local code; code="$(</dev/stdin)"; python3 -I -c "$PY_LIB$code" "$@" 2>/dev/null; }

# ---- Starteinstellung und angehefteter Button
# Ohne „Dort weitermachen, wo ich aufgehört habe“ laden die Tabs der Ablagen nach dem Start neu und
# verlieren ihren Verlauf. In Profilen mit der Erweiterung stellt install.sh das einmalig ein, wenn
# noch der Standard „Neuer Tab“ gilt (5 oder kein Wert), und heftet ihren Button an; erledigte
# Profile ($DONE) fasst es nie wieder an. Unter Linux prüft Chromium protection.macs nicht. Nur bei
# beendetem Browser, sonst wartet install.sh --watch-prefs im Hintergrund.
STATE="$DATA/helium-workspaces"
DONE="$STATE/prefs-done"
PENDING_FILE="$STATE/prefs-pending"
# Die Erweiterung aus dem Store für Helium pro Nutzer (External Extensions): Chromium installiert
# sie beim nächsten Start ohne Rückfrage. Die Adresse ist Heliums Platzhalter für seinen Proxy;
# Googles eigene beantwortet Helium nur mit noupdate (Helium 0.22.7.1).
EXTERNAL_JSON='{"external_update_url": "https://update-url-to-be-replaced.qjz9zk"}'
external_file() { printf '%s/%s/External Extensions/%s.json' "$CONFIG" "$1" "$STORE_ID"; }

# Einstellungen eines Profils bei beendetem Browser ändern: $1 Profilordner, dahinter die IDs,
# deren Button angeheftet wird. Gibt restore aus, wenn es die Starteinstellung geändert hat.
patch_prefs() {
  py "$@" <<'EOF'
profile, *ids = sys.argv[1:]
f = os.path.join(profile, 'Preferences')
prefs = load(f)
before = json.dumps(prefs, sort_keys=True)
session = prefs.setdefault('session', {})
restore = session.get('restore_on_startup', 5) == 5
if restore:
    session['restore_on_startup'] = 1
ext = prefs.setdefault('extensions', {})
pinned = ext.get('pinned_extensions')
pinned = pinned if isinstance(pinned, list) else []
ext['pinned_extensions'] = pinned + [i for i in ids if i not in pinned]
if json.dumps(prefs, sort_keys=True) == before:
    sys.exit(0)
save(profile, f, prefs)
if restore:
    print('restore')
EOF
}

# Stellt in allen Profilen ein, was bei beendetem Browser geht. Danach stehen in PREFS_FIXED die
# mit geänderter Starteinstellung, in PREFS_WAITING die mit laufendem Browser (PIDs in WAIT_PIDS).
apply_prefs() {
  PREFS_FIXED=() PREFS_WAITING=() WAIT_PIDS=()
  command -v python3 >/dev/null || return 0
  for_profiles apply_profile
}
apply_profile() {
  local ids=() out
  ! grep -qxF "$profile" "$DONE" 2>/dev/null || return 0
  [[ "$content" != *"\"$EXT_ID\":{"* ]] || ids+=("$EXT_ID")
  [[ "$content" != *"\"$STORE_ID\":{"* ]] || ids+=("$STORE_ID")
  # Eben über External Extensions eingetragen, noch nicht installiert (und nicht entfernt): vorab anheften
  [[ ${#ids[@]} -gt 0 || "$profile" != "$dir/Default" || ! -f "$(external_file "${entry%%:*}")" \
    || "$content" =~ \"external_uninstalls\":\[[^]]*\"$STORE_ID\" ]] || ids+=("$STORE_ID")
  [ ${#ids[@]} -gt 0 ] || return 0
  if browser_running "$dir"; then
    PREFS_WAITING+=("$name"); WAIT_PIDS+=("$RUNNING_PID"); return 0
  fi
  out="$(patch_prefs "$profile" "${ids[@]}")" || return 0
  mkdir -p "$STATE" && printf '%s\n' "$profile" >> "$DONE"
  [ "$out" != restore ] || PREFS_FIXED+=("$name")
}

# install.sh --watch-prefs: einmal je Benutzer (flock) warten, bis ein Browser mit wartendem Profil
# endet, dann einstellen. Solange $PENDING_FILE da ist, startet native-host.sh es wieder.
if [ "${1:-}" = --watch-prefs ]; then
  exec 9>"${XDG_RUNTIME_DIR:-/tmp}/helium-workspaces-prefs.$UID.lock"
  flock -n 9 || exit 0
  # Nach einem neuen Schlüssel steht die Erweiterung womöglich noch nicht in Preferences (bis 10 s)
  grace=1
  while :; do
    [ -f "$PENDING_FILE" ] || exit 0
    apply_prefs
    if [ ${#PREFS_WAITING[@]} -eq 0 ]; then
      [ -n "$grace" ] && [ -s "$PENDING_FILE" ] && { grace=""; sleep 15; continue; }
      rm -f "$PENDING_FILE"; exit 0
    fi
    grace=""
    # Weiter, sobald einer der Browser beendet ist und Preferences geschrieben hat
    while all_alive "${WAIT_PIDS[@]}"; do sleep 2; done
    sleep 1
  done
fi

TOKENS=()
BROWSERS=""
SET_BROWSERS=""
UNINSTALL=""
UPDATE=""
REMOVE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --browsers)
      [[ $# -ge 2 && "$2" != -* ]] \
        || { t "--browsers braucht eine Liste, z. B. --browsers helium,brave-browser" \
               "--browsers needs a list, e.g. --browsers helium,brave-browser" >&2; exit 1; }
      BROWSERS="$2"; SET_BROWSERS=1; shift 2 ;;
    --browsers=*) BROWSERS="${1#*=}"; SET_BROWSERS=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --update) UPDATE=1; shift ;;
    --remove) REMOVE=1; shift ;;
    # Der Kommentar am Anfang dieser Datei, ohne die Zeile mit #!
    -h|--help) sed -n '2,/^[^#]/s/^# \{0,1\}//p' "$0"; exit 0 ;;
    -*) t "Unbekannte Option: $1" "Unknown option: $1" >&2; exit 1 ;;
    *) TOKENS+=("$1"); shift ;;
  esac
done
TOKEN="${TOKENS[0]:-}"

# Fehlt ein Programm, abbrechen, bevor etwas geändert ist
QDBUS=""
for q in qdbus6 qdbus-qt6 qdbus; do
  command -v "$q" >/dev/null && { QDBUS="$q"; break; }
done
MISSING=()
[ -n "$QDBUS" ] || MISSING+=("qdbus6 (qdbus-qt6, qdbus)")
# git nur für --update ohne Version in einem Klon des Repositorys, sonst curl oder wget
NEED_GIT=""
[[ -z "$UPDATE" || ${#TOKENS[@]} -gt 0 || ! -e "$DIR/.git" ]] || NEED_GIT=git
for p in kpackagetool6 kreadconfig6 kwriteconfig6 sed tr $NEED_GIT; do
  command -v "$p" >/dev/null || MISSING+=("$p")
done
if [ -n "$UPDATE" ] && [ -z "$NEED_GIT" ]; then
  for p in tar mktemp; do command -v "$p" >/dev/null || MISSING+=("$p"); done
  command -v curl >/dev/null || command -v wget >/dev/null || MISSING+=("curl (wget)")
fi
if [ ${#MISSING[@]} -gt 0 ]; then
  t "Es fehlen Programme, die install.sh braucht:" "Programs that install.sh needs are missing:" >&2
  printf '  %s\n' "${MISSING[@]}" >&2
  t "Siehe Voraussetzungen in der README." "See Requirements in the README." >&2
  exit 1
fi

# Die eingetragenen Schlüssel stehen kommagetrennt in kwinrc
read_keys() {
  local k
  KEYS=()
  IFS=, read -ra k <<< "$(kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token | tr -d '[:space:]')"
  for k in "${k[@]}"; do [ -z "$k" ] || has_key "$k" || KEYS+=("$k"); done
}
has_key() { local k; for k in "${KEYS[@]}"; do [ "$k" = "$1" ] && return 0; done; return 1; }
join_keys() { local IFS=,; printf '%s' "${KEYS[*]}"; }
# Wer den kopierten Befehl aus dem Popup einfügt, bekommt trotzdem nur den Schlüssel
clean_key() { local k="${1##*install.sh}"; printf '%s' "$k" | tr -d '[:space:]'; }
invalid_key() {
  t "Ungültiger Schlüssel. In der Erweiterung unter Exportieren / Importieren → \"Schlüssel für install.sh\" kopieren." \
    "Invalid key. Copy it in the extension under Export / import → \"Key for install.sh\"." >&2
  exit 1
}
# KWin-Skripting über D-Bus: $1 Methode, $2 (falls da) das Skript
kwin() { "$QDBUS" org.kde.KWin /Scripting "org.kde.kwin.Scripting.$1" ${2:+"$2"}; }
# Neu geladen übernimmt das Skript Schlüssel und Browserliste
reload_kwin() { kwin unloadScript helium-workspaces >/dev/null; kwin start >/dev/null; }
# Erreicht qdbus KWin nicht, bricht das Skript hier ab, bevor etwas geändert ist
check_kwin() { kwin isScriptLoaded helium-workspaces >/dev/null; }
kcfg() { kwriteconfig6 --file kwinrc --group "$@"; }

if [ -n "$UPDATE" ]; then
  # Eine Version darf dabei stehen, Schlüssel und Browserliste nicht
  UPDATE_VERSION="${TOKENS[0]:-}"
  [[ ${#TOKENS[@]} -le 1 && -z "$SET_BROWSERS$UNINSTALL$REMOVE" && ( ${#TOKENS[@]} -eq 0 || "$UPDATE_VERSION" =~ ^[0-9]+(\.[0-9]+){0,3}$ ) ]] \
    || { t "--update nimmt keine weiteren Angaben außer einer Version, Schlüssel und Browserliste bleiben wie eingetragen." \
           "--update takes no further arguments except a version, the key and the browser list stay as they are." >&2; exit 1; }
  check_kwin
  # Bereinigt wie beim Eintragen (#294)
  read_keys
  if [ -z "$UPDATE_VERSION" ] && [ -e "$DIR/.git" ]; then
    git -C "$DIR" pull --ff-only
    NEW="$DIR"
  else
    NEW="$(mktemp -d)"
    trap 'rm -rf "$NEW"' EXIT
    if ! { fetch_release "$UPDATE_VERSION" "$NEW" && complete_release "$NEW"; }; then
      t "Herunterladen fehlgeschlagen ($RELEASES), es bleibt beim bisherigen Stand." \
        "Download failed ($RELEASES), nothing changed." >&2; exit 1
    fi
  fi
  # Die geholte Fassung richtet alles ein; HWS_NO_EXT: kein Eintrag unter External Extensions
  HWS_NO_EXT=1 bash "$NEW/install.sh" ${KEYS[0]:+"$(join_keys)"} </dev/null
  if [ -f "$NEW/extension/manifest.json" ]; then
    VERSION="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$NEW/extension/manifest.json")"
    # Die deutschen Anführungszeichen sind gewollter Text, keine verirrten Shell-Quotes
    # shellcheck disable=SC1111
    t "Bei der entpackten Erweiterung jetzt in chrome://extensions bei „Workspaces für KDE Plasma“ auf Neu laden klicken. Danach zeigt das Popup unten rechts die Version $VERSION." \
      "For the unpacked extension, now click Reload on \"Workspaces for KDE Plasma\" in chrome://extensions. The popup then shows version $VERSION in the bottom right."
  fi
  exit 0
fi

if [ -n "$REMOVE" ]; then
  [[ ${#TOKENS[@]} -le 1 && -z "$SET_BROWSERS$UNINSTALL" ]] \
    || { t "--remove nimmt nur den Schlüssel, der ausgetragen werden soll." \
           "--remove only takes the key to remove." >&2; exit 1; }
  TOKEN="$(clean_key "$TOKEN")"
  [[ "$TOKEN" =~ ^[0-9a-f]{24}$ ]] || invalid_key
  check_kwin
  read_keys
  has_key "$TOKEN" || { t "Der Schlüssel $TOKEN ist nicht eingetragen." "The key $TOKEN is not set up." >&2; exit 1; }
  REST=()
  for k in "${KEYS[@]}"; do [ "$k" = "$TOKEN" ] || REST+=("$k"); done
  KEYS=("${REST[@]}")
  if [ ${#KEYS[@]} -gt 0 ]; then
    kcfg Script-helium-workspaces --key token "$(join_keys)"
  else
    kcfg Script-helium-workspaces --key token --delete
  fi
  # Neu geladen (auch wenn deaktiviert) holt das Skript die Ablagen dieses Schlüssels zurück
  kcfg Plugins --key helium-workspacesEnabled true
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
    || { t "--uninstall nimmt keine weiteren Angaben. Für einen einzelnen Schlüssel ./install.sh --remove <Schlüssel> ausführen." \
           "--uninstall takes no further arguments. To remove a single key, run ./install.sh --remove <key>." >&2; exit 1; }
  WAS_LOADED="$(kwin isScriptLoaded helium-workspaces)"
  INSTALLED=""
  kpackagetool6 --type=KWin/Script -s helium-workspaces >/dev/null 2>&1 && INSTALLED=1
  if [ -n "$INSTALLED" ]; then
    # Ohne Schlüssel neu geladen holt das Skript alle Ablagen zurück; zuerst diese Fassung
    kpackagetool6 --type=KWin/Script -u "$DIR/kwin" >/dev/null
    OLD_TOKEN="$(kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token)"
    OLD_ENABLED="$(kreadconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled)"
    ROLLBACK=1
    # Läuft nur über trap, das sieht ShellCheck nicht
    # shellcheck disable=SC2317,SC2329
    restore_uninstall() {
      [ -n "$ROLLBACK" ] || return 0
      ROLLBACK=""
      [ -z "$OLD_TOKEN" ] || kcfg Script-helium-workspaces --key token "$OLD_TOKEN" || true
      if [ -n "$OLD_ENABLED" ]; then
        kcfg Plugins --key helium-workspacesEnabled "$OLD_ENABLED" || true
      else
        kcfg Plugins --key helium-workspacesEnabled --delete || true
      fi
      kwin unloadScript helium-workspaces >/dev/null 2>&1 || true
      [ "$WAS_LOADED" != true ] || kwin start >/dev/null 2>&1 || true
    }
    trap restore_uninstall EXIT
    kcfg Script-helium-workspaces --key token --delete
    # Auch ein deaktiviertes Skript; KWin führt es erst kurz nach dem Laden aus, dann entladen
    kcfg Plugins --key helium-workspacesEnabled true
    reload_kwin
    sleep 1
    kwin unloadScript helium-workspaces >/dev/null
    kpackagetool6 --type=KWin/Script -r helium-workspaces >/dev/null
    ROLLBACK=""
    trap - EXIT
  else
    # Auch ohne Paket entladen, falls es noch im laufenden KWin steckt
    kwin unloadScript helium-workspaces >/dev/null
    kcfg Script-helium-workspaces --key token --delete
  fi
  kcfg Plugins --key helium-workspacesEnabled --delete
  kcfg Script-helium-workspaces --key browsers --delete
  for entry in "${BROWSER_DIRS[@]}"; do rm -f "$(host_manifest "$entry")"; done
  # Host, KWin-Paket und Merkzettel; die Sicherungen bleiben, ein wartender Helfer endet
  rm -rf "$APP" "$PENDING_FILE" "$DONE"
  t "KWin-Skript entfernt." "KWin script removed."
  exit 0
fi

if [ ${#TOKENS[@]} -gt 1 ]; then
  t "Zu viele Angaben. Mehrere Schlüssel mit Komma trennen, z. B. ./install.sh <Schlüssel1>,<Schlüssel2>." \
    "Too many arguments. Separate multiple keys with commas, e.g. ./install.sh <key1>,<key2>." >&2
  exit 1
fi

BROWSERS="$(printf '%s' "$BROWSERS" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
[[ -z "$BROWSERS" || "$BROWSERS" =~ ^[a-z0-9._][a-z0-9._-]*(,[a-z0-9._][a-z0-9._-]*)*$ ]] \
  || { t "Ungültige Browserliste: $BROWSERS. Erwartet werden Fensterklassen mit Kommas dazwischen, z. B. helium,brave-browser." \
         "Invalid browser list: $BROWSERS. Expected window classes separated by commas, e.g. helium,brave-browser." >&2; exit 1; }
if [ -n "$TOKEN" ]; then
  TOKEN="$(clean_key "$TOKEN")"
  [[ "$TOKEN" =~ ^[0-9a-f]{24}(,[0-9a-f]{24})*$ ]] || invalid_key
fi
check_kwin

read_keys
# Mehrere Schlüssel kommagetrennt (so gibt --update sie weiter), ohne bleiben die eingetragenen
if [ -n "$TOKEN" ]; then
  IFS=, read -ra NEW <<< "$TOKEN"
  for k in "${NEW[@]}"; do has_key "$k" || KEYS+=("$k"); done
fi

# Nach $APP: daneben aufbauen, dann tauschen (ein laufender Host liest die alte Datei weiter)
if [ "$(cd -P "$DIR" && pwd)" != "$(mkdir -p "$APP" && cd -P "$APP" && pwd)" ]; then
  # Eigene Namen je Lauf; scheitert der Tausch, kommt der alte Stand zurück
  APP_NEW="$(mktemp -d "$APP.new.XXXXXX")"
  APP_OLD="$APP.old.$$"
  cp -R "$DIR/install.sh" "$DIR/native-host.sh" "$DIR/kwin" "$APP_NEW/"
  chmod 755 "$APP_NEW" "$APP_NEW/install.sh" "$APP_NEW/native-host.sh"
  if ! mv "$APP" "$APP_OLD"; then rm -rf "$APP_NEW"; exit 1; fi
  if ! mv -T "$APP_NEW" "$APP"; then mv -T "$APP_OLD" "$APP" || true; rm -rf "$APP_NEW"; exit 1; fi
  rm -rf "$APP_OLD"
fi

# Erst nachsehen, ob das Paket da ist, damit ein Fehler beim Aktualisieren sichtbar bleibt
if kpackagetool6 --type=KWin/Script -s helium-workspaces >/dev/null 2>&1; then
  kpackagetool6 --type=KWin/Script -u "$DIR/kwin" >/dev/null
else
  kpackagetool6 --type=KWin/Script -i "$DIR/kwin" >/dev/null
fi
[ ${#KEYS[@]} -eq 0 ] || kcfg Script-helium-workspaces --key token "$(join_keys)"
if [ -n "$SET_BROWSERS" ]; then
  if [ -n "$BROWSERS" ]; then
    kcfg Script-helium-workspaces --key browsers "$BROWSERS"
  else
    kcfg Script-helium-workspaces --key browsers --delete
  fi
fi
kcfg Plugins --key helium-workspacesEnabled true
reload_kwin
[ "$(kwin isScriptLoaded helium-workspaces)" = true ] \
  || { t "KWin-Skript wurde nicht geladen (Paket und kwinrc wurden bereits aktualisiert)." \
         "KWin script was not loaded (package and kwinrc were already updated)." >&2; exit 1; }
# Überbleibsel älterer Versionen, die den Schlüssel als Datei abgelegt haben
rm -f "$DIR/extension/token.js"

# native-host.sh bei jedem vorhandenen Browser anmelden (Helium auch, wenn nur installiert)
HOST_PATH="$APP/native-host.sh"
HOST_PATH="${HOST_PATH//\\/\\\\}"
HOST_PATH="${HOST_PATH//\"/\\\"}"
for entry in "${BROWSER_DIRS[@]}"; do
  [ -d "$CONFIG/${entry%%:*}" ] || { [ "$entry" = "${BROWSER_DIRS[0]}" ] && command -v helium >/dev/null; } || continue
  manifest="$(host_manifest "$entry")"
  mkdir -p "${manifest%/*}"
  printf '{\n  "name": "%s",\n  "description": "Workspaces: key for the KWin script and automatic backups",\n  "path": "%s",\n  "type": "stdio",\n  "allowed_origins": ["chrome-extension://%s/", "chrome-extension://%s/"]\n}\n' \
    "$HOST_NAME" "$HOST_PATH" "$EXT_ID" "$STORE_ID" > "$manifest"
done

# Alte Einträge der Erweiterung (vor 0.3.0 entpackt geladen, alte ID, derselbe Ordner): Mit ihnen
# lädt Chromium beim Start keinen der beiden (ERR_BLOCKED_BY_CLIENT), chrome://extensions zeigt
# sie nicht. python3 entfernt sie samt Prüfsummen und Pins, bei laufendem Browser nur ein Hinweis.
# Chromium speichert den Ordner mit aufgelösten Symlinks.
EXT_DIR="$(cd -P "$DIR" && pwd)/extension"
EXT_DIR_JSON="${EXT_DIR//\\/\\\\}"
EXT_DIR_JSON="\"path\":\"${EXT_DIR_JSON//\"/\\\"}\""
STALE_REMOVED=()
STALE_RUNNING=()
STALE_MANUAL=()
stale_profile() {
  local rest removed
  # Ein Eintrag mit diesem Ordner ist normal, ab zwei ist einer davon alt
  rest="${content#*"$EXT_DIR_JSON"}"
  [[ "$rest" != "$content" && "$rest" == *"$EXT_DIR_JSON"* ]] || return 0
  if browser_running "$dir"; then STALE_RUNNING+=("$name"); return 0; fi
  if ! command -v python3 >/dev/null; then STALE_MANUAL+=("$name"); return 0; fi
  # Geht etwas schief, etwa kein gültiges JSON, bleiben die Dateien unverändert
  if ! removed="$(py "$profile" "$EXT_DIR" "$EXT_ID" <<'PY'
profile, ext_dir, ext_id = sys.argv[1:]
files = {}
for name in ('Preferences', 'Secure Preferences'):
    f = os.path.join(profile, name)
    if os.path.isfile(f):
        files[f] = load(f)
def same(p):
    return isinstance(p, str) and os.path.isabs(p) and os.path.realpath(p) == os.path.realpath(ext_dir)
stale = set()
# Ohne die feste ID ist das Profil noch nicht umgestiegen, der Eintrag mit der alten ID ist dann der einzige
if not any(ext_id in prefs.get('extensions', {}).get('settings', {}) for prefs in files.values()):
    files = {}
for prefs in files.values():
    for i, s in prefs.get('extensions', {}).get('settings', {}).items():
        if i != ext_id and isinstance(s, dict) and s.get('location') == 4 and same(s.get('path')):
            stale.add(i)
changed = []
for f, prefs in files.items():
    ext = prefs.get('extensions', {})
    before = json.dumps(prefs, sort_keys=True)
    for i in stale:
        ext.get('settings', {}).pop(i, None)
        for macs in ('settings', 'settings_encrypted_hash'):
            prefs.get('protection', {}).get('macs', {}).get('extensions', {}).get(macs, {}).pop(i, None)
    if isinstance(ext.get('pinned_extensions'), list):
        ext['pinned_extensions'] = [i for i in ext['pinned_extensions'] if i not in stale]
    # Die Tastenkürzel des alten Eintrags gehen an die feste ID (beim Umstieg ging sie leer aus),
    # außer sie hat für den Befehl schon eines. Medientasten tragen die ID im Schlüssel.
    cmds = ext.get('commands')
    if isinstance(cmds, dict):
        bound = {v.get('command_name') for v in cmds.values() if isinstance(v, dict) and v.get('extension') == ext_id}
        kept = {}
        for k, v in cmds.items():
            old = v.get('extension') if isinstance(v, dict) else None
            if old not in stale:
                kept[k] = v
                continue
            name = v.get('command_name')
            key = k[:-len(old)] + ext_id if k.endswith(':' + old) else k
            if isinstance(name, str) and name not in bound and (key == k or key not in cmds):
                kept[key] = dict(v, extension=ext_id)
                bound.add(name)
        ext['commands'] = kept
    if json.dumps(prefs, sort_keys=True) != before:
        changed.append((f, prefs))
# Erst schreiben, wenn alles vorbereitet ist
for f, prefs in changed:
    save(profile, f, prefs)
print(' '.join(sorted(stale)))
PY
)"; then
    STALE_MANUAL+=("$name"); return 0
  fi
  [ -z "$removed" ] || STALE_REMOVED+=("$name ($removed)")
}
for_profiles stale_profile
if [ ${#STALE_REMOVED[@]} -gt 0 ]; then
  printf '\n'
  t "Alte Einträge der Erweiterung entfernt, sie hätten verhindert, dass der Browser sie beim Start lädt:" \
    "Removed old entries of the extension that would have kept the browser from loading it on start:"
  printf '  %s\n' "${STALE_REMOVED[@]}"
  printf '\n'
fi
if [ ${#STALE_RUNNING[@]} -gt 0 ] || [ ${#STALE_MANUAL[@]} -gt 0 ]; then
  printf '\n'
  t "Achtung: In diesen Profilen steht noch ein alter Eintrag der Erweiterung (alte ID, derselbe Ordner):" \
    "Warning: these profiles still contain an old entry of the extension (old ID, same folder):"
  printf '  %s\n' "${STALE_RUNNING[@]}" "${STALE_MANUAL[@]}"
  t "Solange er da ist, lädt der Browser die Erweiterung beim Start nicht, die Ablagen zeigen ERR_BLOCKED_BY_CLIENT." \
    "As long as it is there, the browser does not load the extension on start, and the stashes show ERR_BLOCKED_BY_CLIENT."
  [ ${#STALE_RUNNING[@]} -eq 0 ] \
    || t "Abhilfe: den Browser beenden und ./install.sh erneut ausführen, die Schlüssel bleiben." \
         "Fix: quit the browser and run ./install.sh again, the keys are kept."
  [ ${#STALE_MANUAL[@]} -eq 0 ] \
    || t "Automatisch entfernen ging nicht, dafür braucht install.sh python3 und lesbare Einstellungen des Browsers." \
         "Removing it automatically failed, install.sh needs python3 and readable browser settings for that."
  printf '\n'
fi

# Helium bekommt die Erweiterung aus dem Store, wenn sie in keinem Profil ist, nicht eingetragen und
# nicht entfernt (external_uninstalls). Nur von Hand aufgerufen (nicht mit Schlüssel oder --update)
# und nicht aus einem Klon mit extension/. Die Datei bleibt auch nach --uninstall: Ohne sie
# entfernte Helium die Erweiterung samt allen Workspaces.
EXT_ADDED=""
helium_dir="$CONFIG/net.imput.helium"
if [ -z "$TOKEN" ] && [ -z "${HWS_NO_EXT:-}" ] && [ ! -d "$DIR/extension" ] && [ ! -f "$(external_file net.imput.helium)" ] \
  && { [ -d "$helium_dir" ] || command -v helium >/dev/null; }; then
  has_ext=""
  for prefs in "$helium_dir/Default/Preferences" "$helium_dir"/Profile\ */Preferences; do
    [ -f "$prefs" ] || continue
    content="$(<"$prefs")"
    [ ! -f "${prefs%/Preferences}/Secure Preferences" ] || content+="$(<"${prefs%/Preferences}/Secure Preferences")"
    if [[ "$content" == *"\"$EXT_ID\":{"* || "$content" == *"\"$STORE_ID\":{"* \
      || "$content" =~ \"external_uninstalls\":\[[^]]*\"$STORE_ID\" ]]; then
      has_ext=1; break
    fi
  done
  if [ -z "$has_ext" ]; then
    mkdir -p "$helium_dir/External Extensions"
    printf '%s\n' "$EXTERNAL_JSON" > "$(external_file net.imput.helium)"
    EXT_ADDED=1
  fi
fi

apply_prefs
if [ ${#PREFS_FIXED[@]} -gt 0 ]; then
  printf '\n'
  # Die deutschen Anführungszeichen sind gewollter Text, keine verirrten Shell-Quotes
  # shellcheck disable=SC1111
  t "„Dort weitermachen, wo ich aufgehört habe“ eingestellt:" \
    "Set \"Continue where you left off\":"
  printf '  %s\n' "${PREFS_FIXED[@]}"
fi
# Ein neuer Schlüssel kommt aus einem laufenden Browser, der die Erweiterung womöglich noch nicht in
# Preferences hat: Der Helfer sieht kurz danach noch einmal nach (nicht leere $PENDING_FILE)
NEW_KEY=""
if [ -n "$TOKEN" ] && [ ${#PREFS_WAITING[@]} -eq 0 ] && command -v python3 >/dev/null; then
  for entry in "${BROWSER_DIRS[@]}"; do browser_running "$CONFIG/${entry%%:*}" && NEW_KEY=1 && break; done
fi
if [ ${#PREFS_WAITING[@]} -gt 0 ] || [ -n "$NEW_KEY" ]; then
  mkdir -p "$STATE" && printf '%s' "$NEW_KEY" > "$PENDING_FILE"
  # Losgelöst, ohne die Sperre von native-host.sh (fd 9)
  if command -v setsid >/dev/null; then
    setsid -f bash "$APP/install.sh" --watch-prefs </dev/null >/dev/null 2>&1 9>&-
  else
    nohup bash "$APP/install.sh" --watch-prefs </dev/null >/dev/null 2>&1 9>&- &
  fi
fi
if [ ${#PREFS_WAITING[@]} -gt 0 ]; then
  printf '\n'
  # shellcheck disable=SC1111
  t "Sobald du den Browser beendest, stellt install.sh dort „Dort weitermachen, wo ich aufgehört habe“ ein und heftet den Button an:" \
    "As soon as you quit the browser, install.sh sets \"Continue where you left off\" there and pins the button:"
  printf '  %s\n' "${PREFS_WAITING[@]}"
fi

# Hinweis für Profile mit der Erweiterung, die install.sh nicht selbst einstellt: restore_on_startup
# nicht 1 (ohne Wert gilt 5); die gleichnamigen Prüfsummen sind Zeichenketten und passen nicht
RESTORE_RE='"restore_on_startup":([0-9]+)'
NOT_RESTORING=()
restore_profile() {
  [[ "$content" == *"\"$EXT_ID\":{"* || "$content" == *"\"$STORE_ID\":{"* ]] || return 0
  [[ "$(<"$profile/Preferences")" =~ $RESTORE_RE && "${BASH_REMATCH[1]}" = 1 ]] && return 0
  [[ " ${PREFS_WAITING[*]} " != *" $name "* ]] || return 0
  NOT_RESTORING+=("$name")
}
for_profiles restore_profile
if [ ${#NOT_RESTORING[@]} -gt 0 ]; then
  printf '\n'
  t "Achtung: In diesen Profilen ist die Erweiterung installiert, sie starten aber nicht mit" \
    "Warning: these profiles have the extension installed but do not start with"
  # Die deutschen Anführungszeichen sind gewollter Text, keine verirrten Shell-Quotes
  # shellcheck disable=SC1111
  t "„Dort weitermachen, wo ich aufgehört habe“:" "\"Continue where you left off\":"
  printf '  %s\n' "${NOT_RESTORING[@]}"
  t "Nach einem Neustart des Browsers laden die Tabs der Ablagen dort neu und verlieren ihren Verlauf." \
    "After a browser restart, the tabs of the stashes reload there and lose their history."
  t "Abhilfe: im Browser unter Einstellungen → Beim Start diese Option wählen." \
    "Fix: choose that option in the browser under Settings → On startup."
  printf '\n'
fi
# Die Version des KWin-Skripts ist dieselbe wie die der Erweiterung (test/static.test.js)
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
