#!/bin/bash
# Santoro Mail en el iPhone: la cuenta gratuita de Apple hace caducar la app a los 7 días.
# El Mac lanza este script cada 10 minutos. Renueva la app cuando:
#   · al perfil instalado le quedan menos de 3 días, o
#   · pulsaste «Renovar ahora» en la app del iPhone.
# Necesita el iPhone en la misma Wi-Fi o con cable. Si algo falla, avisa en el Mac.
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
HERE="$(cd "$(dirname "$0")" && pwd)"
BASE="$HOME/SantoroMail-app"
LOG="$BASE/renew.log"; RUN="$BASE/renew-last.log"
DEV=00008150-001A239C1ED9401C
TEAM=Z6U4MM3L2Q
FLAG="https://hanif.jamalhanif2002.workers.dev/renew-flag/a6fc4b074f4b1f733ca003c2"
APP="$HERE/build-ios/Build/Products/Release-iphoneos/SantoroMail.app"
note() {   # como mucho un aviso cada 3 horas por tipo
  local k="$BASE/.note-$3"; [ -f "$k" ] && [ $(( $(date +%s) - $(stat -f %m "$k") )) -lt 10800 ] && return
  touch "$k"; osascript -e "display notification \"$2\" with title \"$1\" sound name \"Glass\"" >/dev/null 2>&1; }
report() { curl -s -m 10 -X POST -H 'content-type: application/json' -d "$1" "$FLAG" >/dev/null 2>&1; }
expiry() { security cms -D -i "$APP/embedded.mobileprovision" 2>/dev/null | plutil -extract ExpirationDate raw -o - - 2>/dev/null; }

exp=$(expiry); left=0
[ -n "$exp" ] && left=$(( ( $(date -j -u -f "%Y-%m-%dT%H:%M:%SZ" "$exp" +%s) - $(date +%s) ) / 3600 ))
asked=$(curl -s -m 10 "$FLAG" | grep -c '"renew":true')
[ "$left" -gt 72 ] && [ "$asked" = 0 ] && [ "$1" != "now" ] && exit 0

if ! xcrun devicectl list devices 2>/dev/null | grep "$DEV" | grep -qE '[[:space:]](available|connected)[[:space:]]'; then
  note "Santoro Mail" "Para renovar la app pon el iPhone en la misma Wi-Fi que el Mac o con cable (quedan $((left/24)) días)." near
  report "{\"ok\":false,\"why\":\"iphone\",\"left\":$left}"
  exit 0
fi

echo "== $(date) renovando (quedan ${left}h, pedido=$asked)" >> "$LOG"
cd "$HERE/.." && git pull -q >> "$LOG" 2>&1; cd "$HERE"
if bash build-ios.sh "$TEAM" > "$RUN" 2>&1; then
  cat "$RUN" >> "$LOG"; exp=$(expiry); echo "OK hasta $exp" >> "$LOG"
  report "{\"ok\":true,\"exp\":\"$exp\"}"
  note "Santoro Mail" "App del iPhone renovada ✓ (hasta $exp)" ok
else
  cat "$RUN" >> "$LOG"
  if grep -q "login details\|Unable to log in\|No Accounts" "$RUN"; then
    report "{\"ok\":false,\"why\":\"login\"}"
    note "Santoro Mail: inicia sesión" "Abre Xcode → Settings → Apple Accounts y vuelve a iniciar sesión." login
  else
    report "{\"ok\":false,\"why\":\"build\"}"
    note "Santoro Mail" "No se pudo renovar la app del iPhone. Mira $RUN" build
  fi
fi
