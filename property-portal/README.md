# Property Portal MVP

This folder contains a modular Raspberry Pi portal designed around the installed Hunter sprinkler controller, the Sprinkler Mapper, and a future camera/NVR module.

The goal is a maintainable local portal that runs in kiosk mode on a 10-inch touch display, supports a LAN-only deployment, and keeps camera, automation, and sprinkler concerns separated.

## Architecture

- `frontend/` – shared kiosk shell and navigation UI
- `backend/` – API, persistence, and safety guards for sprinkler control
- `camera-bridge/` – localhost-only Hiseeu C90 KP2P dashboard/bridge; see its README for Pi provisioning and secret-file setup
- `docker-compose.yml` in the repo root – local deployment stack
- `scripts/` – setup, backup, and restore tasks

## MVP scope

- property dashboard/home screen
- hosted Sprinkler Mapper experience
- server-side configuration and map persistence
- sprinkler status and guarded control via the authenticated ESP8266 API
- full-screen kiosk behavior for the Pi touchscreen
- health checks and degraded-mode handling for optional modules

## Important safety rules

- No real zone is energized without explicit user confirmation in the UI or API call
- Controller safety logic remains in the ESP8266 firmware; the portal never bypasses it
- Zone 8 remains flagged as a field-side issue and is not treated as a normal zone for routine scheduling
- Secrets live in `.env` and are never committed to the repository

## Local deployment

1. Copy `.env.example` to `.env`.
2. Update `SPRINKLER_CONTROLLER_URL`, `SPRINKLER_USERNAME`, and `SPRINKLER_PASSWORD` using your local secrets.
3. Run:

```bash
docker compose up --build
```

4. Open the portal at:

- http://localhost:8000 for the portal shell
- http://localhost for the Caddy reverse-proxy URL when enabled

## Kiosk mode

Install the Labwc kiosk launcher on the Pi so Chromium opens the portal after every
desktop login:

```bash
./scripts/install-kiosk.sh
```

It waits for `http://localhost/` to respond, then starts Chromium in fullscreen kiosk
mode with the basic password store to avoid a desktop keyring prompt. Override the
startup URL when needed with `PORTAL_URL=... ./scripts/install-kiosk.sh`.

## Sprinkler Mapper persistence

Open the Mapper at `http://localhost/mapper/`. It loads the active map from the
portal's SQLite database through the same-origin `/api/map` endpoint. Browser
`sprinkler-map-v2` storage is retained only as an offline cache if the portal
cannot be reached. Map edits, notes, data points, and embedded photos are
automatically saved to the Pi shortly after each change. Browsers check for a
new shared map every 15 seconds while they have no unsaved changes, so a saved
edit appears on other devices without a manual export.

To move an existing phone map to the Pi, open the Mapper, choose **Import to
Portal**, select `sprinkler-map.json`, and confirm the replacement. The Mapper
validates the file locally, sends it to the portal for transactional validation
and persistence, then updates its browser cache only after the portal confirms
the new active map. **Save to Portal** intentionally replaces the active map
with the currently displayed one; export still creates the compatible
`sprinkler-map.json` format. If two browsers edit at once, the second stale save
is rejected rather than overwriting the first. Reload the Mapper, reapply that
device's changes, and save again. The portal keeps the active map plus its 50
most recent previous versions for recovery.

## Modules to keep separate

- `Sprinkler Mapper` owns the map and property layers
- `NVR/camera` owns recordings and live streams
- `Home Assistant` owns automation/state logic when added later
- `Portal API` coordinates and exposes health/status without owning the actual automation stack

## Recovery and backup

The nightly backup includes the portal SQLite database, uploaded media, cached camera
frames, `.env`, and Pi-only secret files. It excludes NVR recordings by default: the
NVR remains authoritative and copied video can fill the Pi's SD card quickly.

Install the nightly 3:15 AM backup timer and create the first backup immediately:

```bash
./scripts/install-backup-timer.sh
```

Backups are retained for 14 days in `~/property-portal-backups/`. They include a
SHA-256 checksum and are verified as they are created. To include manually captured
recordings in a one-off backup, use `INCLUDE_RECORDINGS=1 ./scripts/backup.sh`.

To restore a backup, first ensure the portal source has been deployed, then run:

```bash
APP_DIR=~/property-portal ./scripts/restore.sh \
  ~/property-portal-backups/property-portal-<timestamp>.tar.gz
```

Restore requires typing `RESTORE`, checks the archive checksum and paths before
stopping the stack, preserves the prior data directory, restores configuration and
secrets with owner-only permissions, then starts the containers. Keep a copy of the
backup directory on separate storage when available; backups stored only on the Pi's
SD card do not protect against card failure.

## Windows operator toolkit

Run `scripts/install-windows-operator-toolkit.ps1` from the repository on the
Windows maintenance computer. It creates a **Property Portal Tools** Desktop
folder with screen-control, backup, restore, diagnostics, secure sprinkler
password, and local Ollama agent shortcuts. The complete operating scenarios
are documented in `property-portal/operator-toolkit/Portal Operations.md`.

This structure is intentionally modular so the app remains repairable and easier to extend later without becoming a fragile monolith.
