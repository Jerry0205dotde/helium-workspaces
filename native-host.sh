#!/bin/bash
# Native-Messaging-Host der Erweiterung für drei Dinge:
# - Schlüssel: Die Erweiterung schickt bei jedem Start ihren Schlüssel als
#   {"key":"<24 Hex-Ziffern>"}. Fehlt er in kwinrc, trägt ihn dieser Host mit install.sh ein,
#   das lädt auch das KWin-Skript neu. Steht er schon dort, ändert sich nichts.
# - Automatische Sicherung: {"backup":<1–10>,"profile":"<Schlüssel>","gzip":"<Base64>"}
#   schreibt den Export nach ${XDG_DATA_HOME:-~/.local/share}/helium-workspaces/backups/
#   <Schlüssel>/helium-workspaces-auto-<n>.json, außerhalb von Downloads und Browserprofil.
#   Der Export ist gzip-komprimiert (#245). Ältere Fassungen der Erweiterung, die nach einem
#   Update noch nicht neu geladen sind, schicken ihn unkomprimiert als "data":"<Base64>".
#   Je Profil ein Ordner, darin höchstens zehn Dateien, die die Erweiterung reihum
#   überschreibt. Erst in eine neue Datei daneben, dann umbenannt, so entsteht nie eine
#   halbe Datei. Die Antwort nennt den Pfad. Die Sicherungen bleiben auch nach
#   install.sh --uninstall liegen.
# - Zustand: {"status":true,"profile":"<Schlüssel>"} fragt, ob das KWin-Skript läuft, den Schlüssel
#   kennt und in welcher Version es installiert ist (status unten), ohne etwas zu ändern.
#   Nennt auch die Akzentfarbe von KDE (accent) für die Einstellung „Farbe“ im Popup.
# - Reparatur: {"repair":true,"profile":"<Schlüssel>","version":"<Version der Erweiterung>"}
#   bringt das KWin-Skript in Ordnung, ohne dass jemand ein Terminal öffnen muss: Ist es älter als
#   die Erweiterung, holt install.sh --update <Version> das passende Release (samt diesem Host),
#   sonst richtet install.sh es neu ein, trägt den Schlüssel ein und lädt es. Antwortet wie status.
# install.sh meldet den Host bei Helium, Google Chrome, Chromium und weiteren Browsern an, nur für
# die Erweiterung mit der festen ID und der aus dem Chrome Web Store (allowed_origins), und
# --uninstall meldet ihn wieder ab.
# Jede Nachricht beginnt mit ihrer Länge als 32-Bit-Zahl in der Bytereihenfolge des Rechners.
# stdout ist der Weg zurück zur Erweiterung, deshalb landet jede andere Ausgabe in /dev/null.
set -uo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"

# Antwort mit vorangestellter Länge, little-endian wie auf x86 und ARM unter Linux. Die Länge
# zählt Bytes, nicht Zeichen, falls ein Pfad Umlaute enthält.
reply() {
  local LC_ALL=C
  local n=${#1}
  printf '%b' "\\x$(printf %02x $((n & 255)))\\x$(printf %02x $((n >> 8 & 255)))\\x00\\x00"
  printf '%s' "$1"
}
# Zeichenkette für JSON, Anführungszeichen und Backslash maskiert
json() { local s="${1//\\/\\\\}"; printf '"%s"' "${s//\"/\\\"}"; }

# Genau so viele Bytes lesen, wie die Länge sagt: Chromium lässt stdin danach offen. head -c
# liest nie mehr als verlangt. Eine Sicherung kann einige MB groß sein, deshalb in eine Datei.
LEN="$(head -c 4 | od -An -tu4 | tr -d '[:space:]')"
[[ "$LEN" =~ ^[0-9]+$ && "$LEN" -le $((64 * 1024 * 1024)) ]] || { reply '{"ok":false,"error":"message"}'; exit 0; }
MSG="$(mktemp "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/helium-workspaces-host.XXXXXX")" || { reply '{"ok":false,"error":"message"}'; exit 0; }
trap 'rm -f "$MSG" "${OUT:-}"' EXIT
head -c "$LEN" > "$MSG"

# Ein Feld der Nachricht. Base64 enthält kein Anführungszeichen, ein Feld kann also nicht in
# den Daten beginnen. Chromium schreibt die Felder in eigener Reihenfolge, deshalb einzeln suchen.
field() { LC_ALL=C grep -m1 -oE "\"$1\":$2" "$MSG"; }

# Der Export aus der Nachricht, auf stdout
export_data() {
  if LC_ALL=C grep -q '"gzip":' "$MSG"; then
    field gzip '"[A-Za-z0-9+/=]*"' | cut -d'"' -f4 | base64 -d | gzip -dc
  else
    field data '"[A-Za-z0-9+/=]*"' | cut -d'"' -f4 | base64 -d
  fi
}

backup() {
  local slot profile base dir file
  slot="$(field backup '[0-9]+')"; slot="${slot#*:}"
  profile="$(field profile '"[0-9a-f]{24}"')"; profile="${profile#*:\"}"; profile="${profile%\"}"
  [[ "$slot" =~ ^([1-9]|10)$ && -n "$profile" ]] || { reply '{"ok":false,"error":"message"}'; return; }
  base="${XDG_DATA_HOME:-}"
  [[ "$base" == /* ]] || base="$HOME/.local/share"
  dir="$base/helium-workspaces/backups/$profile"
  file="$dir/helium-workspaces-auto-$slot.json"
  # Die Sicherungen enthalten alle Adressen im Klartext, nur für diesen Benutzer lesbar
  umask 077
  if mkdir -p "$dir" 2>/dev/null && OUT="$(mktemp "$dir/.helium-workspaces-auto-$slot.XXXXXX")" \
    && export_data > "$OUT" 2>/dev/null \
    && [ -s "$OUT" ] && mv -f "$OUT" "$file"; then
    reply "{\"ok\":true,\"file\":$(json "$file")}"
  else
    reply "{\"ok\":false,\"error\":\"write\",\"file\":$(json "$file")}"
  fi
}

if LC_ALL=C grep -q '"backup":' "$MSG"; then
  backup
  exit 0
fi

msg="$(head -c 4096 "$MSG")"
known_keys() { kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token 2>/dev/null | tr -d '[:space:]'; }

# Zustand des KWin-Skripts (loaded, version, session) für status() und die Antwort auf key (#306, #353).
# loaded ist null, wenn KWin nicht erreichbar ist, version, wenn das Skript nicht installiert ist,
# session der Wert von XDG_SESSION_TYPE (z. B. "wayland" oder "x11"), sonst null.
kwin_info() {
  local q v base
  KWIN_LOADED=null
  KWIN_VERSION=null
  KWIN_SESSION=null
  for q in qdbus6 qdbus-qt6 qdbus; do
    command -v "$q" >/dev/null 2>&1 || continue
    case "$(timeout 5 "$q" org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces 2>/dev/null)" in
      true) KWIN_LOADED=true ;;
      false) KWIN_LOADED=false ;;
    esac
    break
  done
  # Dorthin installiert install.sh das Skript mit kpackagetool6
  base="${XDG_DATA_HOME:-}"
  [[ "$base" == /* ]] || base="$HOME/.local/share"
  v="$(sed -n 's/^ *"Version": *"\([0-9.]*\)".*/\1/p' "$base/kwin/scripts/helium-workspaces/metadata.json" 2>/dev/null | head -n 1)"
  [ -z "$v" ] || KWIN_VERSION="\"$v\""
  if [ -n "${XDG_SESSION_TYPE:-}" ]; then
    KWIN_SESSION="$(json "$XDG_SESSION_TYPE")"
  elif [ -n "${WAYLAND_DISPLAY:-}" ]; then
    KWIN_SESSION='"wayland"'
  fi
}

# Die Akzentfarbe von KDE als ,"accent":"#rrggbb", sonst leer: die selbst gewählte, sonst die des
# Farbschemas, unter KDE ohne beides das Blau von Breeze. KDE speichert sie als „61,174,233“.
accent() {
  local v
  command -v kreadconfig6 >/dev/null 2>&1 || return 0
  v="$(kreadconfig6 --file kdeglobals --group General --key AccentColor 2>/dev/null)"
  [ -n "$v" ] || v="$(kreadconfig6 --file kdeglobals --group Colors:View --key DecorationFocus 2>/dev/null)"
  [[ -n "$v" || "${XDG_CURRENT_DESKTOP:-}" != *KDE* ]] || v='#3daee9'
  if [[ "$v" =~ ^([0-9]{1,3}),([0-9]{1,3}),([0-9]{1,3})(,[0-9]+)?$ ]]; then
    v="$(printf '#%02x%02x%02x' "$((10#${BASH_REMATCH[1]}))" "$((10#${BASH_REMATCH[2]}))" "$((10#${BASH_REMATCH[3]}))")"
  fi
  [[ "$v" =~ ^#[0-9a-fA-F]{6}$ ]] && printf ',"accent":"%s"' "$v"
  return 0
}

# Zustand des KWin-Skripts für den Hinweis im Popup (#353), ändert nichts:
# {"status":true,"profile":"<Schlüssel>"} → {"ok":true,"loaded":…,"keyKnown":…,"version":…,"session":…,"dir":…,"accent":…}.
# keyKnown ohne Schlüssel in der Nachricht oder wenn kreadconfig6 scheitert. Der Schlüssel steht
# in profile, nicht in key: Ein älterer Host, der status nicht kennt, lehnt die Nachricht so ab,
# statt den Schlüssel einzutragen. dir ist der Ordner des Repositorys mit install.sh.
status() {
  local known=null key keys
  kwin_info
  [[ "$msg" =~ \"profile\":\"([0-9a-f]{24})\" ]] && key="${BASH_REMATCH[1]}"
  if [ -n "${key:-}" ] && keys="$(known_keys)"; then
    case ",$keys," in *",$key,"*) known=true ;; *) known=false ;; esac
  fi
  reply "{\"ok\":true,\"loaded\":$KWIN_LOADED,\"keyKnown\":$known,\"version\":$KWIN_VERSION,\"session\":$KWIN_SESSION,\"dir\":$(json "$DIR")$(accent)}"
}

if [[ "$msg" =~ \"status\":true ]]; then
  status
  exit 0
fi

# Die eingetragene Version des KWin-Skripts, leer wenn keins installiert ist
installed_version() {
  local base="${XDG_DATA_HOME:-}"
  [[ "$base" == /* ]] || base="$HOME/.local/share"
  sed -n 's/^ *"Version": *"\([0-9.]*\)".*/\1/p' "$base/kwin/scripts/helium-workspaces/metadata.json" 2>/dev/null | head -n 1
}
# a < b für Versionen wie 0.3.68
older() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }

if [[ "$msg" =~ \"repair\":true ]]; then
  [[ "$msg" =~ \"profile\":\"([0-9a-f]{24})\" ]] && key="${BASH_REMATCH[1]}"
  [[ "$msg" =~ \"version\":\"([0-9]+(\.[0-9]+){0,3})\" ]] && want="${BASH_REMATCH[1]}"
  # Nur eine Reparatur zugleich, auch über mehrere Profile hinweg
  if command -v flock >/dev/null; then
    exec 9>"${XDG_RUNTIME_DIR:-/tmp}/helium-workspaces-host.$UID.lock"
    flock -w 120 9 || { reply '{"ok":false,"error":"busy"}'; exit 0; }
  fi
  # Ohne installiertes Skript zählt der Stand, den install.sh von hier einrichten würde
  have="$(installed_version)"
  [ -n "$have" ] || have="$(sed -n 's/^ *"Version": *"\([0-9.]*\)".*/\1/p' "$DIR/kwin/metadata.json" 2>/dev/null | head -n 1)"
  if [ -n "${want:-}" ] && [ -n "$have" ] && older "$have" "$want"; then
    timeout 300 bash "$DIR/install.sh" --update "$want" </dev/null >/dev/null 2>&1
  fi
  # Trägt den Schlüssel ein, installiert ein fehlendes Skript und lädt es neu. install.sh liegt
  # nach einem Update unter demselben Pfad, $DIR ist dann schon der neue Stand.
  timeout 120 bash "$DIR/install.sh" ${key:+"$key"} </dev/null >/dev/null 2>&1
  status
  exit 0
fi

[[ "$msg" =~ \"key\":\"([0-9a-f]{24})\" ]] || { reply '{"ok":false,"error":"key"}'; exit 0; }
KEY="${BASH_REMATCH[1]}"

# Starten zwei Profile zugleich, tragen sie ihre Schlüssel nacheinander ein, sonst
# überschreibt einer den anderen in kwinrc. Ohne flock geht es auch, nur ohne diesen Schutz.
if command -v flock >/dev/null; then
  exec 9>"${XDG_RUNTIME_DIR:-/tmp}/helium-workspaces-host.$UID.lock"
  flock -w 60 9 || { reply '{"ok":false,"error":"busy"}'; exit 0; }
fi

# Wartet in einem Profil noch die Starteinstellung, weil der Browser beim Einrichten lief und der
# Helfer dafür seitdem verloren ging, etwa mit dem Ende der Sitzung: hier neu starten. Er wartet
# im Hintergrund, bis der Browser beendet ist (install.sh --watch-prefs).
pending="${XDG_DATA_HOME:-}"
[[ "$pending" == /* ]] || pending="$HOME/.local/share"
if [ -f "$pending/helium-workspaces/prefs-pending" ] && command -v setsid >/dev/null; then
  setsid -f bash "$DIR/install.sh" --watch-prefs </dev/null >/dev/null 2>&1 9>&-
fi

case ",$(known_keys)," in
  *",$KEY,"*)
    kwin_info
    reply "{\"ok\":true,\"loaded\":$KWIN_LOADED,\"version\":$KWIN_VERSION,\"session\":$KWIN_SESSION}"
    exit 0 ;;
esac
if bash "$DIR/install.sh" "$KEY" </dev/null >/dev/null 2>&1; then
  kwin_info
  reply "{\"ok\":true,\"added\":true,\"loaded\":$KWIN_LOADED,\"version\":$KWIN_VERSION,\"session\":$KWIN_SESSION}"
else
  reply '{"ok":false,"error":"install"}'
fi
