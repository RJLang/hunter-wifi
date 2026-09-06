#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/property-portal}"
ARCHIVE_PATH="${1:-}"
MANIFEST_PATH="${ARCHIVE_PATH%.tar.gz}.sha256"
STAGING_DIR="$(mktemp -d)"

cleanup() {
  rm -rf "${STAGING_DIR}"
}
trap cleanup EXIT

if [[ -z "${ARCHIVE_PATH}" || ! -f "${ARCHIVE_PATH}" ]]; then
  printf 'Usage: APP_DIR=/path/to/property-portal %s /path/to/property-portal-<timestamp>.tar.gz\n' "$0" >&2
  exit 1
fi

if [[ ! -f "${MANIFEST_PATH}" ]]; then
  printf 'Missing checksum file: %s\n' "${MANIFEST_PATH}" >&2
  exit 1
fi

if tar -tzf "${ARCHIVE_PATH}" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
  printf 'Backup archive contains an unsafe path.\n' >&2
  exit 1
fi

(cd "$(dirname "${ARCHIVE_PATH}")" && sha256sum --check "$(basename "${MANIFEST_PATH}")")
tar -C "${STAGING_DIR}" -xzf "${ARCHIVE_PATH}"

if [[ ! -f "${STAGING_DIR}/restore/.env" || ! -d "${STAGING_DIR}/restore/data" ]]; then
  printf 'Backup archive is missing required portal configuration or data.\n' >&2
  exit 1
fi

read -r -p "Stop the portal and replace its saved data with this backup? Type RESTORE: " confirmation
if [[ "${confirmation}" != "RESTORE" ]]; then
  printf 'Restore cancelled.\n'
  exit 0
fi

(
  cd "${APP_DIR}"
  docker compose down
)

backup_current="${APP_DIR}/data.before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
if [[ -d "${APP_DIR}/data" ]]; then
  mv "${APP_DIR}/data" "${backup_current}"
fi
mkdir -p "${APP_DIR}/data"
tar -C "${STAGING_DIR}/restore/data" -cf - . | tar -C "${APP_DIR}/data" -xf -
cp "${STAGING_DIR}/restore/.env" "${APP_DIR}/.env"
chmod 600 "${APP_DIR}/.env"

if [[ -d "${STAGING_DIR}/restore/secrets" ]]; then
  rm -rf "${APP_DIR}/secrets"
  cp -a "${STAGING_DIR}/restore/secrets" "${APP_DIR}/secrets"
  chmod 700 "${APP_DIR}/secrets"
  chmod 600 "${APP_DIR}/secrets/"*
fi

(
  cd "${APP_DIR}"
  docker compose up -d
)

printf 'Restore complete. Previous data retained at: %s\n' "${backup_current}"
