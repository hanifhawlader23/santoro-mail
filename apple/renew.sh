#!/bin/bash
# Santoro Mail en el iPhone: la cuenta gratuita de Apple caduca la app a los 7 días.
# Este script (lo lanza el Mac cada 2 horas) la vuelve a instalar cuando lleva 4+ días,
# siempre que el iPhone esté en la misma Wi-Fi o con cable. Si algo falla, avisa en el Mac.
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
HERE="$(cd "$(dirname "$0")" && pwd)"
BASE="$HOME/SantoroMail-app"
STAMP="$BASE/last-install"
LOG="$BASE/renew.log"
DEV=00008150-001A239C1ED9401C
TEAM=Z6U4MM3L2Q
note() { osascript -e "display notification \"$2\" with title \"$1\" sound name \"Glass\"" >/dev/null 2>&1; }

last=$(stat -f %m "$STAMP" 2>/dev/null || echo 0)
age=$(( ($(date +%s) - last) / 86400 ))
[ "$age" -lt 4 ] && [ "$1" != "now" ] && exit 0

if ! xcrun devicectl list devices 2>/dev/null | grep "$DEV" | grep -qE '[[:space:]](available|connected)[[:space:]]'; then
  [ "$age" -ge 5 ] && note "Santoro Mail" "El iPhone no está cerca: conéctalo a la misma Wi-Fi o con cable para renovar la app (caduca en $((7-age)) días)."
  exit 0
fi

echo "== $(date) renovando (edad $age días)" >> "$LOG"
cd "$HERE/.." && git pull -q >> "$LOG" 2>&1
cd "$HERE"
RUN="$BASE/renew-last.log"
if bash build-ios.sh "$TEAM" > "$RUN" 2>&1; then
  cat "$RUN" >> "$LOG"
  touch "$STAMP"; echo "OK" >> "$LOG"
  note "Santoro Mail" "App del iPhone renovada 7 días más ✓"
else
  cat "$RUN" >> "$LOG"
  if grep -q "login details" "$RUN"; then
    note "Santoro Mail: inicia sesión" "Abre Xcode → Settings → Apple Accounts y vuelve a iniciar sesión con tu Apple ID."
  else
    note "Santoro Mail" "No se pudo renovar la app del iPhone. Mira $LOG"
  fi
fi
