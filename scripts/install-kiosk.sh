#!/usr/bin/env bash
set -euo pipefail

PORTAL_URL="${PORTAL_URL:-http://localhost:8090/?mode=live}"
AUTOSTART_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/labwc"
AUTOSTART_FILE="$AUTOSTART_DIR/autostart"

mkdir -p "$AUTOSTART_DIR"
cat >"$AUTOSTART_FILE" <<EOF
#!/usr/bin/env bash
set -eu

until curl --fail --silent --max-time 5 "$PORTAL_URL" >/dev/null; do
  sleep 2
done

wayvnc --gpu --render-cursor --max-fps=15 127.0.0.1 5900 \
  >/tmp/property-portal-wayvnc.log 2>&1 &

exec chromium \\
  --ozone-platform=wayland \\
  --kiosk \\
  --password-store=basic \\
  "$PORTAL_URL"
EOF
chmod 700 "$AUTOSTART_FILE"

printf 'Installed kiosk autostart at %s\n' "$AUTOSTART_FILE"
