# Property Portal operations runbook

## Installed system

- Pi: Raspberry Pi 4 Model B, 2 GB RAM; Wi-Fi LAN only.
- Touchscreen: 10.1-inch Hosyond HDMI capacitive display.
- Portal: Docker Compose at `~/property-portal`, served locally through Caddy.
- Controller: Hunter relay controller at `192.168.12.240`; authenticated Basic API.
- Cameras: Hiseeu WK-4TD504-EG NVR at `192.168.12.179`; local C90/KP2P bridge only.
- Screen support: WayVNC binds only to Pi loopback; Windows uses an SSH tunnel.

## Normal addresses

- Portal: `http://192.168.12.204/` while its current DHCP lease remains unchanged.
- Mapper: `http://192.168.12.204/mapper/`.
- The screen shortcut connects through `property-portal.local`, so it does not depend on the current DHCP address.

T-Mobile Home Internet gateways do not provide DHCP reservations. Do not set a
Pi static address until its DHCP range is known; an accidental collision can
disconnect the portal. A downstream router is the long-term option for DHCP
reservations and stable LAN addressing.

## Backup

The Pi runs a user-level backup timer nightly around 3:15 AM. It retains 14
days in `~/property-portal-backups/`. Each backup contains:

- `data/`, including SQLite, property media, and camera last-frame snapshots
- `.env` and Pi-only secrets

NVR recordings are excluded unless a one-off backup explicitly sets
`INCLUDE_RECORDINGS=1`; the NVR remains authoritative for recordings.

Use **Backup Property Portal** for an immediate verified backup. Copy the
resulting `.tar.gz` and matching `.sha256` to separate storage as soon as
available. SD-card-only backups do not protect against SD-card failure.

## Restore

Use **Restore Property Portal** and enter a listed archive path. The Pi:

1. checks its SHA-256 file and rejects unsafe archive paths;
2. requires typing `RESTORE`;
3. stops the portal stack;
4. moves current data to `data.before-restore-<timestamp>`;
5. restores `data/`, `.env`, and Pi-only secrets;
6. starts the portal stack again.

The code and Compose deployment must already exist at `~/property-portal`.
For a replacement Pi, deploy the portal source and Docker first, copy the
backup pair to `~/property-portal-backups/`, then restore it. If the restored
portal fails, retain the `data.before-restore-*` directory and run
**Portal Diagnostics** before attempting another restore.

## Common scenarios

### Portal unavailable

1. Run **Portal Diagnostics**.
2. Confirm Pi Wi-Fi and power are connected.
3. Use **Open Property Portal Screen** to inspect the kiosk.
4. If Docker services are stopped, use the reported `docker compose ps` and
   logs; do not delete `data/` to troubleshoot.

### Camera dashboard unavailable

1. Open the Pi screen and return to the portal or camera view.
2. Run **Portal Diagnostics**. Camera bridge errors do not affect sprinklers.
3. Confirm the NVR has power and remains at `192.168.12.179`.
4. Camera 6 has known intermittent/no-signal behavior. It should show no
   signal, never a stale camera image.

### Sprinkler status unavailable

1. Run **Portal Diagnostics**. It performs read-only `/status`; it never opens
   a zone.
2. Verify the controller is powered and at `192.168.12.240`.
3. If it reports HTTP 401, run **Set Sprinkler Password** with the controller's
   device-local password. Do not place it in documentation, Git, or chat.
4. Zone 8 remains a field-side valve/wiring/hydraulic issue. Do not treat a
   successful voltage reading as a completed repair.

### Controlled zone test

Only perform this when physically ready to observe the irrigation:

1. Open the portal Sprinklers panel.
2. Confirm the displayed controller health is good and no zone is active.
3. Select a known-good zone, never Zone 8.
4. Explicitly confirm the short run in the UI.
5. Use **ALL OFF** immediately if anything unexpected occurs.

### Mapper migration

On the phone, export the existing Mapper state as `sprinkler-map.json`. Open
the phone or Pi at `/mapper/`, choose **Import to Portal**, select the export,
and confirm. The server validates and saves it transactionally; reload the Pi
Mapper afterward to confirm the Pi is the authoritative copy.

### NVR playback

In Cameras > Recordings, choose a camera/date and tap Search. Colored bars
represent NVR-owned scheduled, motion, alarm, and manual segments. Tapping a
bar starts NVR playback. Pause/resume and seeking use the native KP2P replay
commands; no video is copied unless an MP4 download is explicitly requested.

## Local Ollama agent

`Start Property Portal Agent.ps1` creates `property-portal-agent` from local
`qwen3:8b` and starts an interactive GPU-accelerated Vulkan session. It knows
this topology, safety rules, backup flow, and repository layout. Give it tasks such as:

- `Diagnose why the camera bridge is unavailable without exposing it to LAN.`
- `Plan and implement a Mapper feature; show the exact files and tests.`
- `Prepare a safe deployment checklist for the Pi.`

The model runs locally but does not receive passwords automatically. Never
paste credentials into its prompt. Treat generated commands as proposed changes:
review them, and require explicit confirmation before deployment or any
sprinkler action.
