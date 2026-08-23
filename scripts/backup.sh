#!/usr/bin/env bash
set -eu

APP_DIR="${APP_DIR:-/opt/property-portal}"
BACKUP_DIR="${BACKUP_DIR:-/opt/property-portal-backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"

mkdir -p "${BACKUP_DIR}"

if [ -d "${APP_DIR}/data" ]; then
  tar -czf "${BACKUP_DIR}/property-portal-data-${STAMP}.tgz" -C "${APP_DIR}" data
fi

cp "${APP_DIR}/.env" "${BACKUP_DIR}/.env.${STAMP}" 2>/dev/null || true

printf 'Backup created in %s\n' "${BACKUP_DIR}"
