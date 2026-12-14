#!/bin/bash
# Native-Messaging-Host der Erweiterung (install.sh meldet ihn an, --uninstall wieder ab):
# - Schlüssel: {"key":"<24 Hex-Ziffern>"} bei jedem Start. Fehlt er in kwinrc, trägt install.sh
#   ihn ein und lädt das KWin-Skript neu.
# - Automatische Sicherung: {"backup":<1–10>,"profile":"<Schlüssel>","gzip":"<Base64>"} (ältere
#   Erweiterungen: unkomprimiert als "data", #245) schreibt den Export nach
#   ${XDG_DATA_HOME:-~/.local/share}/helium-workspaces/backups/<Schlüssel>/helium-workspaces-auto-<n>.json,
#   erst in eine neue Datei, dann umbenannt. Die Antwort nennt den Pfad.
# - Zustand: {"status":true,"profile":"<Schlüssel>"} fragt, ob das KWin-Skript läuft, den Schlüssel
#   kennt und welche Version es hat, ohne etwas zu ändern.
# - Reparatur: {"repair":true,"profile":"<Schlüssel>","version":"<Version>"} holt ein älteres
#   KWin-Skript mit install.sh --update <Version> und richtet es neu ein. Antwortet wie status.
# Jede Nachricht beginnt mit ihrer Länge (32 Bit, Bytereihenfolge des Rechners). stdout ist der
# Weg zurück zur Erweiterung, jede andere Ausgabe landet in /dev/null.
set -uo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
DATA="${XDG_DATA_HOME:-}"
[[ "$DATA" == /* ]] || DATA="$HOME/.local/share"

# Antwort mit vorangestellter Länge in Bytes, little-endian wie auf x86 und ARM unter Linux
reply() {
  local LC_ALL=C
  local n=${#1}
  printf '%b' "\\x$(printf %02x $((n & 255)))\\x$(printf %02x $((n >> 8 & 255)))\\x00\\x00"
  printf '%s' "$1"
}
# Zeichenkette für JSON, Anführungszeichen und Backslash maskiert
json() { local s="${1//\\/\\\\}"; printf '"%s"' "${s//\"/\\\"}"; }

# Genau so viele Bytes lesen, wie die Länge sagt (Chromium lässt stdin offen), in eine Datei
LEN="$(head -c 4 | od -An -tu4 | tr -d '[:space:]')"
[[ "$LEN" =~ ^[0-9]+$ && "$LEN" -le $((64 * 1024 * 1024)) ]] || { reply '{"ok":false,"error":"message"}'; exit 0; }
MSG="$(mktemp "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/helium-workspaces-host.XXXXXX")" || { reply '{"ok":false,"error":"message"}'; exit 0; }
trap 'rm -f "$MSG" "${OUT:-}"' EXIT
head -c "$LEN" > "$MSG"

# Ein Feld der Nachricht (Base64 enthält kein Anführungszeichen, Felder in beliebiger Reihenfolge)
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
  local slot profile dir file
  slot="$(field backup '[0-9]+')"; slot="${slot#*:}"
  profile="$(field profile '"[0-9a-f]{24}"')"; profile="${profile#*:\"}"; profile="${profile%\"}"
  [[ "$slot" =~ ^([1-9]|10)$ && -n "$profile" ]] || { reply '{"ok":false,"error":"message"}'; return; }
  dir="$DATA/helium-workspaces/backups/$profile"
  file="$dir/helium-workspaces-auto-$slot.json"
  # Alle Adressen im Klartext: nur für diesen Benutzer lesbar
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
# Version aus einer metadata.json, leer ohne Datei
version_in() { sed -n 's/^ *"Version": *"\([0-9.]*\)".*/\1/p' "$1" 2>/dev/null | head -n 1; }
# Die eingetragene Version des KWin-Skripts (dorthin installiert es kpackagetool6)
installed_version() { version_in "$DATA/kwin/scripts/helium-workspaces/metadata.json"; }

# Zustand des KWin-Skripts (#306, #353): KWIN_LOADED null ohne KWin, KWIN_VERSION null ohne
# Skript, KWIN_SESSION aus XDG_SESSION_TYPE (z. B. "wayland" oder "x11"), sonst null
kwin_info() {
  local q v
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
  v="$(installed_version)"
  [ -z "$v" ] || KWIN_VERSION="\"$v\""
  if [ -n "${XDG_SESSION_TYPE:-}" ]; then
    KWIN_SESSION="$(json "$XDG_SESSION_TYPE")"
  elif [ -n "${WAYLAND_DISPLAY:-}" ]; then
    KWIN_SESSION='"wayland"'
  fi
}
kwin_reply() { kwin_info; reply "{\"ok\":true,$1\"loaded\":$KWIN_LOADED,\"version\":$KWIN_VERSION,\"session\":$KWIN_SESSION}"; }

# Zustand für den Hinweis im Popup (#353), ändert nichts. keyKnown null ohne Schlüssel oder wenn
# kreadconfig6 scheitert. Der Schlüssel steht in profile, nicht in key: Ein älterer Host lehnt die
# Nachricht so ab, statt ihn einzutragen. dir: der Ordner mit install.sh.
status() {
  local known=null key keys
  kwin_info
  [[ "$msg" =~ \"profile\":\"([0-9a-f]{24})\" ]] && key="${BASH_REMATCH[1]}"
  if [ -n "${key:-}" ] && keys="$(known_keys)"; then
    case ",$keys," in *",$key,"*) known=true ;; *) known=false ;; esac
  fi
  reply "{\"ok\":true,\"loaded\":$KWIN_LOADED,\"keyKnown\":$known,\"version\":$KWIN_VERSION,\"session\":$KWIN_SESSION,\"dir\":$(json "$DIR")}"
}

if [[ "$msg" =~ \"status\":true ]]; then
  status
  exit 0
fi

# Nur ein Eintragen bzw. eine Reparatur zugleich, auch über mehrere Profile (ohne flock ohne Schutz)
lock() {
  command -v flock >/dev/null || return 0
  exec 9>"${XDG_RUNTIME_DIR:-/tmp}/helium-workspaces-host.$UID.lock"
  flock -w "$1" 9 || { reply '{"ok":false,"error":"busy"}'; exit 0; }
}
# a < b für Versionen wie 0.3.68
older() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }

if [[ "$msg" =~ \"repair\":true ]]; then
  [[ "$msg" =~ \"profile\":\"([0-9a-f]{24})\" ]] && key="${BASH_REMATCH[1]}"
  [[ "$msg" =~ \"version\":\"([0-9]+(\.[0-9]+){0,3})\" ]] && want="${BASH_REMATCH[1]}"
  lock 120
  # Ohne installiertes Skript zählt der Stand, den install.sh von hier einrichten würde
  have="$(installed_version)"
  [ -n "$have" ] || have="$(version_in "$DIR/kwin/metadata.json")"
  if [ -n "${want:-}" ] && [ -n "$have" ] && older "$have" "$want"; then
    timeout 300 bash "$DIR/install.sh" --update "$want" </dev/null >/dev/null 2>&1
  fi
  # Trägt den Schlüssel ein, installiert ein fehlendes Skript und lädt es neu ($DIR ist nach einem
  # Update schon der neue Stand)
  timeout 120 bash "$DIR/install.sh" ${key:+"$key"} </dev/null >/dev/null 2>&1
  status
  exit 0
fi

[[ "$msg" =~ \"key\":\"([0-9a-f]{24})\" ]] || { reply '{"ok":false,"error":"key"}'; exit 0; }
KEY="${BASH_REMATCH[1]}"
# Zwei Profile zugleich überschrieben sich sonst in kwinrc
lock 60

# Ging der Helfer für die Starteinstellung verloren (install.sh --watch-prefs), hier neu starten
if [ -f "$DATA/helium-workspaces/prefs-pending" ] && command -v setsid >/dev/null; then
  setsid -f bash "$DIR/install.sh" --watch-prefs </dev/null >/dev/null 2>&1 9>&-
fi

case ",$(known_keys)," in
  *",$KEY,"*) kwin_reply ''; exit 0 ;;
esac
if bash "$DIR/install.sh" "$KEY" </dev/null >/dev/null 2>&1; then
  kwin_reply '"added":true,'
else
  reply '{"ok":false,"error":"install"}'
fi
