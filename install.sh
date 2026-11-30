#!/bin/bash
# Installiert bzw. aktualisiert das KWin-Skript auf diesem Gerät und trägt den
# Schlüssel der Erweiterung in kwinrc ein. Die Erweiterung erzeugt ihn beim ersten Start,
# die Seite Exportieren / Importieren zeigt ihn unter "Schlüssel für install.sh".
# Aufruf: ./install.sh [--browsers Liste] [Schlüssel]. Ohne Schlüssel fragt das Skript danach,
# Enter ohne Eingabe lässt die Erweiterung ihn selbst eintragen (siehe unten).
# Dazu meldet install.sh native-host.sh bei Helium, Google Chrome und Chromium als
# Native-Messaging-Host an. Die Erweiterung schickt ihm bei jedem Start ihren Schlüssel, und er
# trägt ihn hier ein, falls er noch fehlt. Derselbe Host schreibt die automatischen Sicherungen
# nach ~/.local/share/helium-workspaces/backups/, sie bleiben auch nach --uninstall liegen.
# Jeder Browser bzw. jedes Profil mit der Erweiterung hat einen eigenen Schlüssel. Ein neuer
# Schlüssel kommt zu den eingetragenen dazu, ./install.sh --remove <Schlüssel> trägt einen aus.
# --browsers legt kommagetrennt die Fensterklassen (X11) bzw. App-IDs (Wayland) der Browser
# fest, deren Ablagen versteckt werden, z. B. --browsers helium,brave-browser. Eine leere
# Liste stellt die Standardliste wieder her, ohne --browsers bleibt die bisherige Einstellung.
# ./install.sh --uninstall holt versteckte Ablagen zurück in die Taskleiste, entlädt und entfernt
# dann das KWin-Skript samt seiner Einträge in kwinrc und meldet native-host.sh ab.
# ./install.sh --update holt mit git pull den neuen Stand und richtet das KWin-Skript ohne
# Rückfrage neu ein, Schlüssel und Browserliste bleiben.
# Nach der Installation weist das Skript auf Profile von Helium, Google Chrome und Chromium hin,
# in denen die Erweiterung installiert ist, die aber nicht mit „Dort weitermachen, wo ich
# aufgehört habe“ starten. Es ändert dort nichts. Steht in einem Profil noch ein Eintrag der
# Erweiterung mit ihrer alten ID (vor 0.3.0) und demselben Ordner, entfernt install.sh ihn mit
# python3, sonst lädt der Browser die Erweiterung beim Start nicht. Seine Tastenkürzel übernimmt
# die feste ID. Läuft der Browser, weist es nur darauf hin.
# Bevor es etwas ändert, prüft das Skript, ob alle benötigten Programme da sind und KWin erreichbar
# ist. Für qdbus6 nimmt es auch qdbus-qt6 (Fedora) oder qdbus. ./install.sh --help zeigt diesen Text.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"

# Meldungen auf Deutsch, wenn die Sprache der Sitzung Deutsch ist, sonst auf Englisch.
# Vorrang wie bei gettext: LC_ALL vor LC_MESSAGES vor LANG, davor die Sprachliste in
# LANGUAGE (setzt Plasma), außer die Locale ist C bzw. POSIX. Aus der Liste zählt die
# erste Sprache, die es gibt, also Deutsch oder Englisch (auch C bzw. POSIX).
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

# Browser, deren Profile install.sh kennt: Ordner unter ~/.config und Name. Die Erweiterung
# hat dort entpackt die feste ID aus dem Schlüssel in manifest.json, aus dem Chrome Web Store
# dessen eigene ID (#51).
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
BROWSER_DIRS=("net.imput.helium:Helium" "google-chrome:Google Chrome" "chromium:Chromium")
EXT_ID=jchklfejnmfphkbcpnhdejmeoncejjbe
STORE_ID=lgbjnmadobikjaclledhpooneefdojao
# Name des Native-Messaging-Hosts, unter dem die Erweiterung native-host.sh aufruft (core.js)
HOST_NAME=helium_workspaces
host_manifest() { printf '%s/%s/NativeMessagingHosts/%s.json' "$CONFIG" "${1%%:*}" "$HOST_NAME"; }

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

# Fehlt ein Programm, abbrechen, bevor etwas geändert ist. qdbus6 heißt nicht überall so.
QDBUS=""
for q in qdbus6 qdbus-qt6 qdbus; do
  command -v "$q" >/dev/null && { QDBUS="$q"; break; }
done
MISSING=()
[ -n "$QDBUS" ] || MISSING+=("qdbus6 (qdbus-qt6, qdbus)")
for p in kpackagetool6 kreadconfig6 kwriteconfig6 sed tr ${UPDATE:+git}; do
  command -v "$p" >/dev/null || MISSING+=("$p")
done
if [ ${#MISSING[@]} -gt 0 ]; then
  t "Es fehlen Programme, die install.sh braucht:" "Programs that install.sh needs are missing:" >&2
  printf '  %s\n' "${MISSING[@]}" >&2
  t "Siehe Voraussetzungen in der README." "See Requirements in the README." >&2
  exit 1
fi

# Die eingetragenen Schlüssel stehen kommagetrennt in kwinrc. Ältere Fassungen trugen genau einen ein.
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
# Erreicht qdbus KWin nicht, bricht das Skript hier ab, bevor etwas geändert ist.
check_kwin() {
  "$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces >/dev/null
}

if [ -n "$UPDATE" ]; then
  [[ ${#TOKENS[@]} -eq 0 && -z "$SET_BROWSERS$UNINSTALL$REMOVE" ]] \
    || { t "--update nimmt keine weiteren Angaben, Schlüssel und Browserliste bleiben wie eingetragen." \
           "--update takes no further arguments, the key and the browser list stay as they are." >&2; exit 1; }
  check_kwin
  # Bereinigt wie beim Eintragen: Leerzeichen oder leere Einträge, etwa von Hand in kwinrc,
  # lehnte die geholte Fassung sonst erst nach git pull als ungültigen Schlüssel ab (#294)
  read_keys
  [ ${#KEYS[@]} -gt 0 ] || { t "Noch kein Schlüssel eingetragen. Zuerst ./install.sh ohne --update ausführen." \
                               "No key set up yet. Run ./install.sh without --update first." >&2; exit 1; }
  git -C "$DIR" pull --ff-only
  # Die eben geholte Fassung von install.sh richtet das KWin-Skript ein, sie kann neuer sein als diese
  bash "$DIR/install.sh" "$(join_keys)"
  VERSION="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$DIR/extension/manifest.json")"
  # Die deutschen Anführungszeichen sind gewollter Text, keine verirrten Shell-Quotes
  # shellcheck disable=SC1111
  t "Bei der entpackten Erweiterung jetzt in chrome://extensions bei „Workspaces für KDE Plasma“ auf Neu laden klicken. Danach zeigt das Popup unten rechts die Version $VERSION." \
    "For the unpacked extension, now click Reload on \"Workspaces for KDE Plasma\" in chrome://extensions. The popup then shows version $VERSION in the bottom right."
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
    kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token "$(join_keys)"
  else
    kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token --delete
  fi
  # Neu geladen holt das KWin-Skript die Ablagen mit diesem Schlüssel zurück in die Taskleiste,
  # auch wenn es in den Systemeinstellungen deaktiviert war, wie bei der Installation
  kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled true
  "$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces >/dev/null
  "$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.start >/dev/null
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
  # Erreicht qdbus KWin nicht, bricht das Skript hier ab, bevor etwas entfernt ist.
  WAS_LOADED="$("$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces)"
  INSTALLED=""
  kpackagetool6 --type=KWin/Script -s helium-workspaces >/dev/null 2>&1 && INSTALLED=1
  if [ -n "$INSTALLED" ]; then
    # Ohne Schlüssel neu geladen holt das KWin-Skript alle versteckten Ablagen zurück in die
    # Taskleiste. Ältere Fassungen tun das nicht, deshalb zuerst die aus diesem Ordner.
    # Erst das Paket aktualisieren, bevor Schlüssel oder Einstellungen angefasst werden.
    kpackagetool6 --type=KWin/Script -u "$DIR/kwin" >/dev/null
    OLD_TOKEN="$(kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token)"
    OLD_ENABLED="$(kreadconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled)"
    ROLLBACK=1
    # Läuft nur über trap, das sieht ShellCheck nicht
    # shellcheck disable=SC2317,SC2329
    restore_uninstall() {
      [ -n "$ROLLBACK" ] || return 0
      ROLLBACK=""
      if [ -n "$OLD_TOKEN" ]; then
        kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token "$OLD_TOKEN" || true
      fi
      if [ -n "$OLD_ENABLED" ]; then
        kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled "$OLD_ENABLED" || true
      else
        kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled --delete || true
      fi
      "$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces >/dev/null 2>&1 || true
      if [ "$WAS_LOADED" = true ]; then
        "$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.start >/dev/null 2>&1 || true
      fi
    }
    trap restore_uninstall EXIT
    kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token --delete
    # Auch ein in den Systemeinstellungen deaktiviertes Skript, sonst lädt KWin es nicht
    kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled true
    # KWin führt das Skript erst kurz nach dem Laden aus, deshalb die Pause.
    "$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces >/dev/null
    "$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.start >/dev/null
    sleep 1
    # Dann entladen, sonst läuft das Skript bis zum nächsten Start von KWin weiter
    "$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces >/dev/null
    kpackagetool6 --type=KWin/Script -r helium-workspaces >/dev/null
    ROLLBACK=""
    trap - EXIT
  else
    # Auch ohne Paket noch entladen, falls das Skript noch im laufenden KWin steckt
    "$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces >/dev/null
    kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token --delete
  fi
  kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled --delete
  kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key browsers --delete
  for entry in "${BROWSER_DIRS[@]}"; do rm -f "$(host_manifest "$entry")"; done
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
OLD="$(join_keys)"
if [ -z "$TOKEN" ]; then
  if [ -n "$OLD" ]; then
    ENTER_DE="behält $OLD"; ENTER_EN="keeps $OLD"
  else
    ENTER_DE="trägt die Erweiterung selbst ein"; ENTER_EN="the extension sets it up itself"
  fi
  read -rp "$(t "Schlüssel aus dem Popup der Erweiterung (Enter: $ENTER_DE): " \
              "Key from the extension's popup (Enter: $ENTER_EN): ")" TOKEN || true
  TOKEN="${TOKEN:-$OLD}"
  # Während der Frage kann native-host.sh einen Schlüssel eingetragen haben, der bleibt
  read_keys
  TOKEN="$(clean_key "$TOKEN")"
  [ -z "$TOKEN" ] || [[ "$TOKEN" =~ ^[0-9a-f]{24}(,[0-9a-f]{24})*$ ]] || invalid_key
fi
# Mehrere Schlüssel kommagetrennt, so gibt --update die eingetragenen weiter. Leer bleibt er
# nur nach Enter ohne eingetragenen Schlüssel, dann schickt ihn die Erweiterung an native-host.sh.
if [ -n "$TOKEN" ]; then
  IFS=, read -ra NEW <<< "$TOKEN"
  for k in "${NEW[@]}"; do has_key "$k" || KEYS+=("$k"); done
fi

# Erst nachsehen, ob das Paket da ist, damit ein Fehler beim Aktualisieren sichtbar bleibt,
# statt in einem Installationsversuch mit irreführender Meldung zu enden
if kpackagetool6 --type=KWin/Script -s helium-workspaces >/dev/null 2>&1; then
  kpackagetool6 --type=KWin/Script -u "$DIR/kwin" >/dev/null
else
  kpackagetool6 --type=KWin/Script -i "$DIR/kwin" >/dev/null
fi
[ ${#KEYS[@]} -eq 0 ] || kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key token "$(join_keys)"
if [ -n "$SET_BROWSERS" ]; then
  if [ -n "$BROWSERS" ]; then
    kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key browsers "$BROWSERS"
  else
    kwriteconfig6 --file kwinrc --group Script-helium-workspaces --key browsers --delete
  fi
fi
kwriteconfig6 --file kwinrc --group Plugins --key helium-workspacesEnabled true
# Skript neu laden, damit es Schlüssel und Browserliste übernimmt
"$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript helium-workspaces >/dev/null
"$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.start >/dev/null
[ "$("$QDBUS" org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces)" = true ] \
  || { t "KWin-Skript wurde nicht geladen (Paket und kwinrc wurden bereits aktualisiert)." \
         "KWin script was not loaded (package and kwinrc were already updated)." >&2; exit 1; }
# Überbleibsel älterer Versionen, die den Schlüssel als Datei abgelegt haben
rm -f "$DIR/extension/token.js"

# native-host.sh bei jedem Browser anmelden, den es auf diesem Gerät gibt. Der Pfad zeigt in
# dieses Repository, ein erneuter Aufruf (auch --update) schreibt ihn neu. Sonderzeichen im
# Pfad für JSON maskieren.
HOST_PATH="$DIR/native-host.sh"
HOST_PATH="${HOST_PATH//\\/\\\\}"
HOST_PATH="${HOST_PATH//\"/\\\"}"
for entry in "${BROWSER_DIRS[@]}"; do
  [ -d "$CONFIG/${entry%%:*}" ] || continue
  manifest="$(host_manifest "$entry")"
  mkdir -p "${manifest%/*}"
  printf '{\n  "name": "%s",\n  "description": "Workspaces: key for the KWin script and automatic backups",\n  "path": "%s",\n  "type": "stdio",\n  "allowed_origins": ["chrome-extension://%s/", "chrome-extension://%s/"]\n}\n' \
    "$HOST_NAME" "$HOST_PATH" "$EXT_ID" "$STORE_ID" > "$manifest"
done

# Alte Einträge der Erweiterung: Wer vor 0.3.0 (ohne key im Manifest) über „Entpackte Erweiterung
# laden“ installiert hat, behält nach dem Umstieg auf die feste ID unter extensions.settings einen
# Eintrag mit der alten ID und demselben Ordner. Beim nächsten Start lädt Chromium dann keinen
# der beiden, die Ablage-Seiten zeigen ERR_BLOCKED_BY_CLIENT. chrome://extensions zeigt keinen
# davon, Entfernen geht dort also nicht. Läuft der Browser, schreibt er seine Einstellungen beim
# Beenden zurück, dann nur ein Hinweis. Sonst entfernt python3 die Einträge samt Prüfsummen und
# angehefteten Symbolen, ihre Tastenkürzel übernimmt die feste ID. Alles andere bleibt, wie es
# ist. Chromium speichert den Ordner mit aufgelösten Symlinks.
EXT_DIR="$(cd -P "$DIR" && pwd)/extension"
EXT_DIR_JSON="${EXT_DIR//\\/\\\\}"
EXT_DIR_JSON="\"path\":\"${EXT_DIR_JSON//\"/\\\"}\""
STALE_REMOVED=()
STALE_RUNNING=()
STALE_MANUAL=()
# Läuft auf diesem Gerät ein Browser mit diesem Ordner? SingletonLock zeigt auf <Rechner>-<PID>.
browser_running() {
  local lock pid
  lock="$(readlink "$1/SingletonLock" 2>/dev/null)" || return 1
  [ "${lock%-*}" = "$(uname -n)" ] || return 1
  pid="${lock##*-}"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}
for entry in "${BROWSER_DIRS[@]}"; do
  dir="$CONFIG/${entry%%:*}"
  for prefs in "$dir/Default/Preferences" "$dir"/Profile\ */Preferences; do
    [ -f "$prefs" ] || continue
    profile="${prefs%/Preferences}"
    content="$(<"$prefs")"
    [ ! -f "$profile/Secure Preferences" ] || content+="$(<"$profile/Secure Preferences")"
    # Ein Eintrag mit diesem Ordner ist normal, ab zwei ist einer davon alt
    rest="${content#*"$EXT_DIR_JSON"}"
    [[ "$rest" != "$content" && "$rest" == *"$EXT_DIR_JSON"* ]] || continue
    name="${entry#*:}: ${profile/#"$HOME"/\~}"
    if browser_running "$dir"; then STALE_RUNNING+=("$name"); continue; fi
    if ! command -v python3 >/dev/null; then STALE_MANUAL+=("$name"); continue; fi
    # Geht etwas schief, etwa kein gültiges JSON, bleiben die Dateien unverändert, dann nur der Hinweis
    if ! removed="$(python3 -I - "$profile" "$EXT_DIR" "$EXT_ID" 2>/dev/null <<'PY'
import json, os, sys, tempfile
profile, ext_dir, ext_id = sys.argv[1:]
files = {}
for name in ('Preferences', 'Secure Preferences'):
    f = os.path.join(profile, name)
    if os.path.isfile(f):
        with open(f, encoding='utf-8') as h:
            files[f] = json.load(h)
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
    # Die Tastenkürzel des alten Eintrags gehen an die feste ID. Chromium vergibt die Kürzel aus
    # dem Manifest nur beim Installieren oder Aktualisieren und nur, wenn sie frei sind. Beim
    # Umstieg hatte der alte Eintrag sie noch, die feste ID ging leer aus, etwa bei Alt+W.
    # Ein Befehl, für den die feste ID schon ein Kürzel hat, behält es. Der Schlüssel der Kürzel
    # ist eindeutig, belegt ist es also nur durch den alten Eintrag. Medientasten tragen die
    # ID im Schlüssel. extensions.commands hat keine Prüfsumme unter protection.macs.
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
# Erst schreiben, wenn alles vorbereitet ist. Neue Datei mit Rechten 0600, auf Platte, dann ersetzen.
for f, prefs in changed:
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
print(' '.join(sorted(stale)))
PY
)"; then
      STALE_MANUAL+=("$name"); continue
    fi
    [ -z "$removed" ] || STALE_REMOVED+=("$name ($removed)")
  done
done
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
    || t "Abhilfe: den Browser beenden und ./install.sh erneut ausführen (Enter behält den Schlüssel)." \
         "Fix: quit the browser and run ./install.sh again (Enter keeps the key)."
  [ ${#STALE_MANUAL[@]} -eq 0 ] \
    || t "Automatisch entfernen ging nicht, dafür braucht install.sh python3 und lesbare Einstellungen des Browsers." \
         "Removing it automatically failed, install.sh needs python3 and readable browser settings for that."
  printf '\n'
fi

# session.restore_on_startup ist 1 bei „Dort weitermachen, wo ich aufgehört habe“. Fehlt der
# Wert, gilt der Standard „Neuer Tab“ (5). Die gleichnamigen Prüfsummen unter protection.macs
# sind Zeichenketten und passen deshalb nicht auf das Muster. Profile ohne die Erweiterung
# zählen nicht: Ihre Einstellungen unter extensions.settings stehen je nach Browser in
# Preferences oder Secure Preferences, unter der festen ID oder der ID aus dem Store.
RESTORE_RE='"restore_on_startup":([0-9]+)'
NOT_RESTORING=()
for entry in "${BROWSER_DIRS[@]}"; do
  dir="$CONFIG/${entry%%:*}"
  for prefs in "$dir/Default/Preferences" "$dir"/Profile\ */Preferences; do
    [ -f "$prefs" ] || continue
    profile="${prefs%/Preferences}"
    content="$(<"$prefs")"
    secure=""
    [ ! -f "$profile/Secure Preferences" ] || secure="$(<"$profile/Secure Preferences")"
    [[ "$content$secure" == *"\"$EXT_ID\":{"* || "$content$secure" == *"\"$STORE_ID\":{"* ]] || continue
    [[ "$content" =~ $RESTORE_RE && "${BASH_REMATCH[1]}" = 1 ]] && continue
    NOT_RESTORING+=("${entry#*:}: ${profile/#"$HOME"/\~}")
  done
done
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
if [ ${#KEYS[@]} -eq 0 ]; then
  t "Noch kein Schlüssel eingetragen. Die Erweiterung trägt ihn selbst ein, sobald du ihr Popup öffnest." \
    "No key set up yet. The extension sets it up itself as soon as you open its popup."
  t "Sonst unter Exportieren / Importieren → \"Schlüssel für install.sh\" auf Kopieren klicken und den Befehl hier ausführen." \
    "Otherwise click Copy under Export / import → \"Key for install.sh\" and run the command here."
fi
KWIN_VERSION="$(sed -n 's/^ *"Version": *"\([^"]*\)".*/\1/p' "$DIR/kwin/metadata.json")"
t "Fertig, KWin-Skript $KWIN_VERSION installiert." "Done, KWin script $KWIN_VERSION installed."
