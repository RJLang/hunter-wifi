#!/usr/bin/env bash
set -eu

PI_HOSTNAME="${PI_HOSTNAME:-property-portal}"
APP_DIR="${APP_DIR:-/opt/property-portal}"

sudo apt-get update
sudo apt-get install -y ca-certificates curl git docker.io docker-compose-plugin

sudo systemctl enable --now docker
sudo usermod -aG docker "${USER:-pi}"

mkdir -p "${APP_DIR}"
cd "${APP_DIR}"

if [ ! -f .env ]; then
  cp /path/to/repo/.env.example .env
fi

sudo hostnamectl set-hostname "${PI_HOSTNAME}"

printf '\nPi setup complete. Review .env, enable kiosk mode, and run docker compose up --build.\n'
