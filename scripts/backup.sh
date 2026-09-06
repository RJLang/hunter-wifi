#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/property-portal}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/property-portal-backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
INCLUDE_RECORDINGS="${INCLUDE_RECORDINGS:-0}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_NAME="property-portal-${STAMP}"
STAGING_DIR="$(mktemp -d)"
ARCHIVE_PATH="${BACKUP_DIR}/${BACKUP_NAME}.tar.gz"
MANIFEST_PATH="${BACKUP_DIR}/${BACKUP_NAME}.sha256"

cleanup() {
  rm -rf "${STAGING_DIR}"
}
trap cleanup EXIT

if [[ ! -f "${APP_DIR}/docker-compose.yml" ]]; then
  printf 'Portal directory does not contain docker-compose.yml: %s\n' "${APP_DIR}" >&2
  exit 1
fi

if ! [[ "${RETENTION_DAYS}" =~ ^[1-9][0-9]*$ ]]; then
  printf 'BACKUP_RETENTION_DAYS must be a positive whole number.\n' >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}" "${STAGING_DIR}/restore"
chmod 700 "${BACKUP_DIR}"

cp "${APP_DIR}/.env" "${STAGING_DIR}/restore/.env"
chmod 600 "${STAGING_DIR}/restore/.env"

if [[ -d "${APP_DIR}/secrets" ]]; then
  cp -a "${APP_DIR}/secrets" "${STAGING_DIR}/restore/secrets"
fi

mkdir -p "${STAGING_DIR}/restore/data"
if [[ -d "${APP_DIR}/data" ]]; then
  if [[ "${INCLUDE_RECORDINGS}" == "1" ]]; then
    cp -a "${APP_DIR}/data/." "${STAGING_DIR}/restore/data/"
  else
    tar -C "${APP_DIR}/data" --exclude="./camera-recordings" -cf - . |
      tar -C "${STAGING_DIR}/restore/data" -xf -
  fi
fi

cat > "${STAGING_DIR}/restore/README.txt" <<EOF
Property Portal backup created: ${STAMP}
Application directory: ${APP_DIR}
NVR recordings included: ${INCLUDE_RECORDINGS}

Restore with:
  APP_DIR="${APP_DIR}" ./scripts/restore.sh "${ARCHIVE_PATH}"
EOF

tar -C "${STAGING_DIR}" -czf "${ARCHIVE_PATH}" restore
sha256sum "${ARCHIVE_PATH}" > "${MANIFEST_PATH}"
chmod 600 "${ARCHIVE_PATH}" "${MANIFEST_PATH}"

sha256sum --check "${MANIFEST_PATH}" >/dev/null
tar -tzf "${ARCHIVE_PATH}" >/dev/null

find "${BACKUP_DIR}" -maxdepth 1 -type f \
  \( -name 'property-portal-*.tar.gz' -o -name 'property-portal-*.sha256' \) \
  -mtime +"${RETENTION_DAYS}" -delete

printf 'Verified backup created: %s\n' "${ARCHIVE_PATH}"
