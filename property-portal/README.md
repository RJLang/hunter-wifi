# Property Portal MVP

This folder contains a modular Raspberry Pi portal designed around the installed Hunter sprinkler controller, the Sprinkler Mapper, and a future camera/NVR module.

The goal is a maintainable local portal that runs in kiosk mode on a 10-inch touch display, supports a LAN-only deployment, and keeps camera, automation, and sprinkler concerns separated.

## Architecture

- `frontend/` – shared kiosk shell and navigation UI
- `backend/` – API, persistence, and safety guards for sprinkler control
- `camera-bridge/` – localhost-only camera bridge pattern adapted from the earlier Hiseeu local monitor session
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
- http://localhost:8080 for the Caddy reverse-proxy URL when enabled

## Kiosk mode

Use the kiosk flag in the browser or configure the Pi to auto-open the portal in full screen:

```text
http://localhost:8000/?kiosk=1
```

The frontend can request fullscreen automatically when the `kiosk=1` query parameter is present.

## Modules to keep separate

- `Sprinkler Mapper` owns the map and property layers
- `NVR/camera` owns recordings and live streams
- `Home Assistant` owns automation/state logic when added later
- `Portal API` coordinates and exposes health/status without owning the actual automation stack

## Recovery and backup

- Use `scripts/backup.sh` to back up SQLite data and media
- Use `scripts/setup-pi.sh` to prepare a fresh Pi for the portal
- Restore by bringing the stack down, restoring the volume, reapplying `.env`, and validating basic health

This structure is intentionally modular so the app remains repairable and easier to extend later without becoming a fragile monolith.
