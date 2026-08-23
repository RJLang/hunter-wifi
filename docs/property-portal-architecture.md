# Property portal architecture

## Hardware and deployment assumptions

This design is based on the installed system described by the user and by the existing sprinkler controller work:

- Raspberry Pi 4 Model B, 2 GB RAM
- 10.1-inch IPS capacitive touchscreen, 1024x600, connected via HDMI
- LAN-only operation with no port forwarding or public exposure
- Hiseeu Solar Camera Wireless Outdoor NVR with 500 GB HDD (`WK-4TD504-EG`)
- No Home Assistant installation yet
- No SSD or SD card is available yet; use a spare microSD or USB SSD for the Pi OS and portal data

This is a strong fit for a single-device, secure local portal: the Pi acts as the local control plane, not as a replacement for Home Assistant, the NVR, or the controller firmware.

## Core design principles

- Shared portal/navigation layer, not a monolithic app
- Controller safety remains with the ESP8266 firmware; the portal only reads status and issues guarded requests
- Sprinkler Mapper owns the property model and zone map; camera/NVR owns video storage; Home Assistant owns automation/state when present
- Keep modules independently maintainable and separately deployable
- Fail gracefully: camera and automation issues must not prevent sprinkler control or kiosk operation
- Keep kiosk mode full-screen and simple, while also supporting normal browser mode for maintenance

## Proposed architecture

```mermaid
flowchart LR
    user[Touchscreen / browser]
    subgraph pi[Raspberry Pi 4 / Docker Compose]
        caddy[Caddy reverse proxy]
        portal[Portal shell + property dashboard]
        mapper[Sprinkler Mapper frontend]
        api[Portal API / SQLite / filesystem storage]
        bridge[Camera bridge\nlocalhost MJPEG / snapshot]
        sched[Backup, health checks, kiosk launcher]
    end

    controller[ESP8266 controller\nhttp://192.168.12.240]
    nvr[Hiseeu NVR / web API / recordings]
    ha[Home Assistant\noptional future]
    cam[Cameras / RTSP or NVR streams]

    user --> caddy
    caddy --> portal
    portal --> mapper
    portal --> api
    portal --> bridge
    api --> controller
    api --> nvr
    api --> ha
    mapper --> api
    cam --> nvr
    bridge --> cam
```

### Camera bridge pattern from the local Hiseeu monitor work

The earlier local Hiseeu camera-monitor session proved the practical pattern: run a small localhost-only bridge that accepts the camera's native stream, converts it to JPEG/MJPEG endpoints, and exposes those endpoints to a local viewer without opening any camera ports to the Internet. That is the pattern this Pi portal should use for the Hiseeu NVR or camera feeds.

The bridge is intentionally separate from the portal so camera outages do not prevent sprinkler control or kiosk operation.

## Module boundaries

### 1. Portal shell and kiosk

- Shared navigation across Home, Property Map, Sprinklers, Cameras, Status, Settings
- Large touch targets, landscape layout optimized for 1024x600
- Fullscreen kiosk mode with timeout, lock screen, and a simple override path
- Browser mode for maintenance and diagnostics remains available

### 2. Sprinkler Mapper integration

- Host the existing Sprinkler Mapper as the spatial property map and controller interface
- Preserve compatibility with existing `sprinkler-map-v2` exports and `sprinkler-map.json` payloads
- Store the map and config in SQLite or JSON files in the portal data store
- Import validation rejects malformed or malicious payloads before persistence

### 3. Portal API and persistence

- SQLite for structured state: maps, notes, settings, imports, controller metadata
- Filesystem for photos and exported media, with retention and size caps
- No browser-localStorage dependency for persisted state
- Secrets remain in environment variables or a local secret store, not in application data

### 4. Sprinkler control guardrails

- Controller calls remain authenticated and session-scoped
- API enforces: zones 1-12 only; one active zone max; seconds 30-900; explicit confirmation required for live control requests; Zone 8 warnings remain visible; no hidden zone remapping is exposed to the user
- `off` is always easy to access and must work even when camera or map modules fail

### 5. Camera and NVR module

- Treat the NVR as the authoritative recorder and stream source
- Provide a dedicated Cameras view that links to the NVR’s event grid and recordings without duplicating stored media
- Allow snapshots and live stream embeds only when the camera/NVR supports them reliably
- Avoid optional camera features from breaking the sprinkler module

### 6. Home Assistant integration (future)

- Keep Home Assistant as the automation state backbone if installed later
- Do not duplicate automation logic in the portal
- Expose a limited status feed and maybe a list of relevant entities, while the portal continues to be the local touch interface

## Phased implementation plan

### Phase 0: architecture and safety review

- Confirm the controller URL, auth model, and commissioning requirements
- Confirm the Pi touchscreen and boot-to-browser behavior
- Record the NVR/camera protocols and access paths
- Decide whether the portal should use direct RTSP, NVR web UI links, or both

### Phase 1: MVP

- Portal shell with navigation and kiosk/fullscreen layout
- Hosted Sprinkler Mapper and map storage
- Local persistence for maps, notes, layout, and config
- Sprinkler status and guarded run/off API
- Kiosk deployment with Docker Compose and startup scripts

### Phase 2: camera and NVR module

- Cameras page with NVR summary and working links to recordings/live grid
- Snapshot/camera markers on the property map
- Health checks and degraded-mode behavior when a camera or NVR is down

### Phase 3: HA integration and remote access

- Add optional Home Assistant connection after the local portal is proven stable
- Add Caddy reverse proxy and optional Tailscale, but only after core functionality works locally
- Keep the user experience LAN-first and secure

### Phase 4: resilience and operations

- Backup/restore process and recovery checklist
- Diagnostics for controller, camera, and portal failures
- Failed modules degrade independently and do not break the core sprinkler interface

## Hardware and performance risks

1. Raspberry Pi 4 + 2 GB RAM can run the portal and a local browser, but it should not be asked to perform heavy video decoding or AI workloads. Prefer to keep live video delegated to the NVR or a separate camera system.
2. The Hiseeu NVR may use legacy or unsupported hardware APIs. Prefer web-linking or low-overhead feed access rather than embedding a fragile app viewer.
3. The screens are small for dense menus; the portal must be tuned for 1024x600 and large touch targets.
4. Some camera streams may not be available over LAN or may require a custom authentication flow. This should not block the sprinkler control layer.
5. The Pi should avoid single points of failure: the portal must continue to control the controller even if the map or camera modules are temporarily inaccessible.

## Persistence and storage model

- Keep application data in `property-portal/data/` or a mounted volume
- SQLite database for map/config/notes, with structured tables and a small migration layer
- Filesystem for media and imported photos, with limits such as max file size and max total retention
- Export/import uses a versioned JSON payload with validation and transaction semantics
- Secrets remain in `.env` and not in the repo

## Restore and backup requirements

- Daily or on-demand backup of SQLite data and media folders
- Export of the active property map to a file that can be re-imported
- Restore procedure: stop the stack, restore the data volume, reapply `.env`, validate the site, then restart
- Keep all restore steps in documentation and provide a scripted recovery path

## Security and operations

- Bind services to LAN interfaces only unless explicitly remote access is added
- Do not store controller credentials in the repo or exporter JSON
- Use Caddy locally for a single portal URL and TLS termination, not port forwarding
- Prefer `.env` for secrets and `docker secrets` or a similar secret store if the deployment grows
- Keep local credentials and NVR URLs out of screenshots, exports, and logs

## Implementation decisions for this project

- Use Docker Compose to run the portal and Caddy locally on the Pi
- Keep the portal stateless as much as possible; all property state lives in local persistence
- Use a modular Python API for the portal because it is easy to validate and test on ARM64
- Continue to treat the ESP8266 firmware as the authoritative sprinkler controller with safety limits preserved
- Start with the property dashboard and sprinkler control as the main user flow; camera and HA features remain optional integrations

## MVP acceptance criteria

- The kiosk boots to the portal shell and stays in full-screen mode
- The user can navigate to Home, Property Map, Sprinklers, Cameras, Status, and Settings
- The sprinkler controller can report status and command all-off safely
- Imported property maps validate before being stored
- Data survives restarts via server-side persistence
- Camera and NVR failures do not break the sprinkler controller functionality
- The stack runs on the Pi without network port forwarding and is easy to restore
