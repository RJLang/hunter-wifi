# Local camera bridge

This is a localhost-only camera bridge that follows the same pattern used in the earlier Hiseeu camera monitor work: it converts a camera's live stream into local JPEG/MJPEG endpoints without exposing the feed to the Internet.

## Why this exists

The portal should not depend on the camera or NVR being healthy for sprinkler control to work. The bridge is kept separate from the property portal, but it exposes a stable local URL that the portal can use for snapshots and live feeds.

## Security model

- listen only on `127.0.0.1`
- do not forward camera ports
- keep credentials and stream URLs in `.env` or local config only
- do not duplicate recordings in the portal

## Environment variables

```bash
CAMERA_BRIDGE_PORT=8090
CAMERA_SNAPSHOT_URL=http://192.168.12.180/snapshot.jpg
CAMERA_STREAM_URL=http://192.168.12.180/stream.mjpg
CAMERA_RTSP_URL=rtsp://user:pass@192.168.12.180/stream1
CAMERA_FRAME_INTERVAL_MS=2000
```

Set either `CAMERA_SNAPSHOT_URL` or `CAMERA_RTSP_URL`; the bridge will serve the stream locally as:

- `http://127.0.0.1:8090/`
- `http://127.0.0.1:8090/snapshot.jpg`
- `http://127.0.0.1:8090/stream.mjpg`
- `http://127.0.0.1:8090/status`

## Start

```bash
cd property-portal/camera-bridge
npm install
npm start
```

## Notes

- If the camera exposes a proprietary Hiseeu stream, the bridge may need a camera-specific conversion step or a browser-assisted bridge as in the earlier local monitor work.
- This repository intentionally keeps the bridge modular so the property portal remains functional even when camera access is degraded.
