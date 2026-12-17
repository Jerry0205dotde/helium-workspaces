#!/bin/bash
# Native-Messaging-Host: Schlüssel eintragen, automatische Sicherung (#245), Zustand & Reparatur (#306, #353)
set -uo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
DATA="${XDG_DATA_HOME:-}"
[[ "$DATA" == /* ]] || DATA="$HOME/.local/share"

reply() {
  local LC_ALL=C
  local n=${#1}
  printf '%b%s' "\\x$(printf %02x $((n & 255)))\\x$(printf %02x $((n >> 8 & 255)))\\x00\\x00" "$1"
}
reply_err() { reply "{\"ok\":false,\"error\":\"$1\"${2:+,$2}}"; }
json() { local s="${1//\\/\\\\}"; printf '"%s"' "${s//\"/\\\"}"; }

LEN="$(head -c 4 | od -An -tu4 | tr -d '[:space:]')"
[[ "$LEN" =~ ^[0-9]+$ && "$LEN" -le $((64 * 1024 * 1024)) ]] || { reply_err message; exit 0; }
MSG="$(mktemp "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/helium-workspaces-host.XXXXXX")" || { reply_err message; exit 0; }
trap 'rm -f "$MSG" "${OUT:-}"' EXIT
head -c "$LEN" > "$MSG"

field() { LC_ALL=C grep -m1 -oE "\"$1\":$2" "$MSG"; }
export_data() { field gzip '"[A-Za-z0-9+/=]*"' | cut -d'"' -f4 | base64 -d | gzip -dc; }

if LC_ALL=C grep -q '"backup":' "$MSG"; then
  slot="$(field backup '[0-9]+')"; slot="${slot#*:}"
  profile="$(field profile '"[0-9a-f]{24}"')"; profile="${profile#*:\"}"; profile="${profile%\"}"
  [[ "$slot" =~ ^([1-9]|10)$ && -n "$profile" ]] || { reply_err message; exit 0; }
  dir="$DATA/helium-workspaces/backups/$profile"
  file="$dir/helium-workspaces-auto-$slot.json"
  umask 077
  if mkdir -p "$dir" 2>/dev/null && OUT="$(mktemp "$dir/.helium-workspaces-auto-$slot.XXXXXX")" \
    && export_data > "$OUT" 2>/dev/null && [ -s "$OUT" ] && mv -f "$OUT" "$file"; then
    reply "{\"ok\":true,\"file\":$(json "$file")}"
  else
    reply_err write "\"file\":$(json "$file")"
  fi
  exit 0
fi

msg="$(head -c 4096 "$MSG")"
known_keys() { kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token 2>/dev/null | tr -d '[:space:]'; }
version_in() { sed -n 's/^ *"Version": *"\([0-9.]*\)".*/\1/p' "$1" 2>/dev/null | head -n 1; }
installed_version() { version_in "$DATA/kwin/scripts/helium-workspaces/metadata.json"; }

kwin_reply() {
  local q v loaded=null ver=null sess=null
  for q in qdbus6 qdbus-qt6 qdbus; do
    command -v "$q" >/dev/null 2>&1 || continue
    case "$(timeout 5 "$q" org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces 2>/dev/null)" in
      true) loaded=true ;; false) loaded=false ;;
    esac
    break
  done
  v="$(installed_version)"
  [ -z "$v" ] || ver="\"$v\""
  if [ -n "${XDG_SESSION_TYPE:-}" ]; then sess="$(json "$XDG_SESSION_TYPE")"
  elif [ -n "${WAYLAND_DISPLAY:-}" ]; then sess='"wayland"'; fi
  reply "{\"ok\":true,$1\"loaded\":$loaded,\"version\":$ver,\"session\":$sess}"
}

status() {
  local known=null key="" keys
  [[ "$msg" =~ \"profile\":\"([0-9a-f]{24})\" ]] && key="${BASH_REMATCH[1]}"
  if [ -n "$key" ] && keys="$(known_keys)"; then
    case ",$keys," in *",$key,"*) known=true ;; *) known=false ;; esac
  fi
  kwin_reply "\"keyKnown\":$known,\"dir\":$(json "$DIR"),"
}

if [[ "$msg" =~ \"status\":true ]]; then status; exit 0; fi

lock() {
  command -v flock >/dev/null || return 0
  exec 9>"${XDG_RUNTIME_DIR:-/tmp}/helium-workspaces-host.$UID.lock"
  flock -w "$1" 9 || { reply_err busy; exit 0; }
}
older() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }

if [[ "$msg" =~ \"repair\":true ]]; then
  key="" want=""
  [[ "$msg" =~ \"profile\":\"([0-9a-f]{24})\" ]] && key="${BASH_REMATCH[1]}"
  [[ "$msg" =~ \"version\":\"([0-9]+(\.[0-9]+){0,3})\" ]] && want="${BASH_REMATCH[1]}"
  lock 120
  have="$(installed_version)"
  [ -n "$have" ] || have="$(version_in "$DIR/kwin/metadata.json")"
  if [ -n "$want" ] && [ -n "$have" ] && older "$have" "$want"; then
    timeout 300 bash "$DIR/install.sh" --update "$want" </dev/null >/dev/null 2>&1
  fi
  timeout 120 bash "$DIR/install.sh" ${key:+"$key"} </dev/null >/dev/null 2>&1
  status
  exit 0
fi

[[ "$msg" =~ \"key\":\"([0-9a-f]{24})\" ]] || { reply_err key; exit 0; }
KEY="${BASH_REMATCH[1]}"
lock 60
if [ -f "$DATA/helium-workspaces/prefs-pending" ] && command -v setsid >/dev/null; then
  setsid -f bash "$DIR/install.sh" --watch-prefs </dev/null >/dev/null 2>&1 9>&-
fi
case ",$(known_keys)," in *",$KEY,"*) kwin_reply ''; exit 0 ;; esac
if bash "$DIR/install.sh" "$KEY" </dev/null >/dev/null 2>&1; then
  kwin_reply '"added":true,'
else
  reply_err install
fi
