# Hiseeu C90 local dashboard

This Linux/Raspberry Pi bridge runs the proven browser-side Hiseeu KP2P
dashboard and converts its H.264/H.265 frames to local JPEG/MJPEG streams.
It listens on the shared container namespace interfaces so Docker can DNAT the
host-published port to the portal interface, and is not routed through Caddy.
Compose publishes port 8090 only as
`127.0.0.1:8090:8090`, so the dashboard is available only from the Pi at
`http://127.0.0.1:8090/`.

## Security model

- The HTTP and WebSocket listeners require a loopback remote address, or one
  exact configured Docker gateway address for host-loopback port forwarding.
  For `network_mode: service:portal`, Docker may instead present the shared
  portal namespace address (for example `172.18.0.3`); the bridge discovers
  and allows only its own non-loopback namespace addresses. They also require
  an exact `localhost` or `127.0.0.1` Host header and same-origin API requests.
- Chromium's top-level local navigation uses `Sec-Fetch-Site: none`; that value
  is accepted only after the same source and Host checks. Cross-site values and
  any non-loopback Origin remain denied.
- Binding `0.0.0.0` is required only inside the shared `service:portal`
  namespace for Docker's DNAT target. It does not expose a host LAN port:
  Compose binds the sole host port to `127.0.0.1`, and the application rejects
  all other source addresses.
- `C90_TRUSTED_DOCKER_GATEWAY` accepts one IP address only—never a subnet,
  private range, hostname, or forwarded header. It is needed because Docker's
  host-loopback proxy appears to the shared network namespace as its gateway.
- Each start generates an in-memory API token. It protects dashboard control
  APIs; it is never persisted.
- NVR credentials are read from `C90_CREDENTIAL_FILE` only when authentication
  is needed. They are not in Compose, environment values, source files, query
  strings, logs, local storage, or recordings.
- The vendor's browser SDK must receive credentials in transient page memory to
  perform its KP2P login. They are fetched only through the loopback,
  token-protected API and cleared after a successful login; do not open the
  dashboard through a remote browser or a reverse proxy.

## Configuration

The Compose service reads these non-secret values:

| Variable | Default | Purpose |
| --- | --- | --- |
| `CAMERA_BRIDGE_PORT` | `8090` | Loopback dashboard port |
| `C90_NVR_HOST` | unset | NVR hostname or IPv4 address |
| `C90_NVR_SDK_PORT` | `80` | Port used to fetch the Hiseeu browser SDK |
| `C90_NVR_KP2P_PORT` | `10000` | KP2P WebSocket port allowed by the dashboard CSP |
| `C90_CREDENTIAL_HOST_FILE` | `/dev/null` | Pi path mounted as a Docker secret |
| `C90_TRUSTED_DOCKER_GATEWAY` | unset | Exact Compose-network gateway used by Docker's loopback proxy |

Inside the container, Compose sets `C90_CREDENTIAL_FILE` to the read-only
secret path `/run/secrets/c90-nvr-credentials`. Without a configured host file,
the Pi mounts `/dev/null`, so the dashboard reports unavailable credentials
while the rest of the portal stack remains runnable. The secret is a JSON object
with `username` and `password` string fields.

## Pi provisioning and start

From `~/property-portal` on the Pi:

```bash
mkdir -p secrets data/camera-recordings data/camera-snapshots
chmod 700 secrets
umask 077
install -m 600 /dev/null secrets/c90-nvr-credentials.json
${EDITOR:-vi} secrets/c90-nvr-credentials.json
chmod 600 secrets/c90-nvr-credentials.json
printf '\nC90_CREDENTIAL_HOST_FILE=./secrets/c90-nvr-credentials.json\n' >> .env
gateway=$(docker network inspect "$(basename "$PWD")_default" --format '{{(index .IPAM.Config 0).Gateway}}')
test -n "$gateway"
printf 'C90_TRUSTED_DOCKER_GATEWAY=%s\n' "$gateway" >> .env
```

Enter the following structure in the editor, replacing only the placeholders
locally; do not put credentials in `.env` or source control:

```json
{"username":"<NVR username>","password":"<NVR password>"}
```

Set `C90_NVR_HOST` (and, if needed, the port variables) in the Pi's untracked
`.env`, then build and start:

```bash
docker compose up -d --build camera-bridge
curl --fail http://127.0.0.1:8090/status
```

The image uses `node:22-alpine`, installs FFmpeg while building, and installs
the lockfile-pinned Node dependency with `npm ci`; it performs no dependency
installation at container startup.

Do not replace the portal service's `127.0.0.1:8090:8090` mapping with
`8090:8090`, and do not route this service through Caddy. If Docker assigns a
different Compose-network gateway after a network recreation, re-run the
gateway discovery command and restart `camera-bridge`. The shared namespace
address is discovered automatically; no bridge subnet or private range is ever
trusted. If a request is denied, the bridge logs only
`remote="<address>" host="<host>"`; collect that line and compare it with the
configured gateway rather than broadening the allowance.

## Local media and limitations

Only explicitly requested live recording or MP4 download operations write to
`./data/camera-recordings`, mounted at `/var/lib/c90-recordings`. NVR recordings
are searched and played from the NVR; they are never copied automatically.
Last-frame JPEG snapshots are separately stored in
`./data/camera-snapshots`, mounted at `/var/lib/c90-snapshots`; this is a
fixed ten-file cache (`camera-1.jpg` through `camera-10.jpg`), not a recording
archive. Snapshot writes are atomic, are rate-limited to one per active camera
every five seconds, and are forced when a decoder stops or the bridge shuts
down. The bridge loads valid cached snapshots at startup and on a snapshot
request; interrupted temporary writes and invalid JPEGs are discarded.
The Pi needs enough CPU for one FFmpeg decoder per active stream and disk space
for any manual recordings/downloads. KP2P support depends on the NVR's
`/dist/import.js` SDK and LAN reachability on the configured SDK and KP2P
ports. This bridge is not a substitute for NVR recording retention or remote
access.

## Solar camera on-demand viewing

Camera 4 is the continuous camera. It opens normally when visible and keeps its
existing **Pause**/**Resume** control. Cameras 1–3 and 5–10 are solar/on-demand:
they start paused, including when selected into a grid tile. Select **Live** on
that tile to open its NVR stream. It automatically stops after one minute and
returns to the last frame successfully decoded for that exact camera. **Keep live**
prevents that timeout; clearing it starts a new one-minute countdown.

The latest frame is retained in memory and in the bounded snapshot cache, so it
remains available after a decoder or bridge restart. Snapshot requests use the
same exact local source, Host, and browser-context checks as every other
dashboard request; they do not add remote access. Layout, selected cameras,
Camera 4's pause state, and per-tile **Keep live** choices remain in the
dashboard's existing browser localStorage setting.

The live-only kiosk view starts a one-minute refresh of each visible solar camera
after it connects, then repeats the same refresh once per hour. Camera 4 remains
continuously live. This refresh updates only the bounded last-frame cache and
does not record video locally.
