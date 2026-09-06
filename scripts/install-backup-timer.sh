#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
USER_SYSTEMD_DIR="${HOME}/.config/systemd/user"

mkdir -p "${USER_SYSTEMD_DIR}"

cat > "${USER_SYSTEMD_DIR}/property-portal-backup.service" <<EOF
[Unit]
Description=Create a verified Property Portal backup

[Service]
Type=oneshot
ExecStart=${SCRIPT_DIR}/backup.sh
EOF

cat > "${USER_SYSTEMD_DIR}/property-portal-backup.timer" <<'EOF'
[Unit]
Description=Run Property Portal backups every night

[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true
RandomizedDelaySec=15m

[Install]
WantedBy=timers.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now property-portal-backup.timer
systemctl --user start property-portal-backup.service
systemctl --user status property-portal-backup.service --no-pager
systemctl --user list-timers property-portal-backup.timer --no-pager
