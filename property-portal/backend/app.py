import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib import request
from urllib.parse import parse_qs, urlparse

from storage import MapStore
from sprinkler import SprinklerController

APP_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_ROOT = APP_ROOT / "frontend"
DATA_DIR = Path(os.environ.get("DATA_DIR", str(APP_ROOT / "data")))
MEDIA_DIR = Path(os.environ.get("MEDIA_DIR", str(DATA_DIR / "media")))
DATA_DIR.mkdir(parents=True, exist_ok=True)
MEDIA_DIR.mkdir(parents=True, exist_ok=True)

store = MapStore(DATA_DIR / "portal.sqlite")
controller = SprinklerController(
    base_url=os.environ.get("SPRINKLER_CONTROLLER_URL", "http://192.168.12.240"),
    username=os.environ.get("SPRINKLER_USERNAME", "admin"),
    password=os.environ.get("SPRINKLER_PASSWORD", "change-me"),
    allow_zone_8=False,
)
CAMERA_BRIDGE_URL = os.environ.get("CAMERA_BRIDGE_URL", "http://127.0.0.1:8090").rstrip("/")


def json_response(handler, payload: dict, status: int = 200):
    body = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def fetch_camera_status():
    if not CAMERA_BRIDGE_URL:
        return {"ok": False, "error": "Camera bridge URL is not configured."}
    try:
        with request.urlopen(f"{CAMERA_BRIDGE_URL}/status", timeout=5) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except Exception as exc:  # pragma: no cover - camera may be unavailable
        return {"ok": False, "error": str(exc), "bridge": CAMERA_BRIDGE_URL}

    payload.setdefault("stream_mjpg", f"{CAMERA_BRIDGE_URL}/stream.mjpg")
    payload.setdefault("snapshot_jpg", f"{CAMERA_BRIDGE_URL}/snapshot.jpg")
    payload.setdefault("bridge", CAMERA_BRIDGE_URL)
    payload.setdefault("ok", bool(payload.get("ok", False)))
    return payload


def serve_static(handler, relative_path: str):
    if relative_path in ("", "/"):
        relative_path = "index.html"
    target = (FRONTEND_ROOT / relative_path.lstrip("/")).resolve()
    try:
        target.relative_to(FRONTEND_ROOT.resolve())
    except ValueError:
        handler.send_error(403, "Permission denied")
        return
    if not target.exists() or not target.is_file():
        handler.send_error(404, "Not found")
        return
    handler.send_response(200)
    if target.suffix == ".html":
        handler.send_header("Content-Type", "text/html; charset=utf-8")
    elif target.suffix == ".css":
        handler.send_header("Content-Type", "text/css; charset=utf-8")
    elif target.suffix == ".js":
        handler.send_header("Content-Type", "application/javascript; charset=utf-8")
    else:
        handler.send_header("Content-Type", "application/octet-stream")
    content = target.read_bytes()
    handler.send_header("Content-Length", str(len(content)))
    handler.end_headers()
    handler.wfile.write(content)


class PortalRequestHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            json_response(self, {"ok": True, "service": "property-portal"})
            return
        if parsed.path == "/api/system":
            json_response(
                self,
                {
                    "app_env": os.environ.get("APP_ENV", "local"),
                    "portal_mode": "lan-only",
                    "controller_url": controller.base_url,
                    "status": controller.status(),
                    "nvr": os.environ.get("NVR_BASE_URL", ""),
                    "camera_bridge": CAMERA_BRIDGE_URL,
                    "camera": fetch_camera_status(),
                    "kiosk": os.environ.get("KIOSK_MODE", "true").lower() == "true",
                },
            )
            return
        if parsed.path == "/api/status":
            json_response(self, controller.status())
            return
        if parsed.path == "/api/camera/status":
            json_response(self, fetch_camera_status())
            return
        if parsed.path == "/api/map":
            rows = store.list_maps()
            latest = rows[0] if rows else {"id": None, "name": "default"}
            map_payload = store.load_map(latest["id"]) if latest.get("id") is not None else {"name": "default", "map": {}}
            json_response(self, map_payload)
            return
        if parsed.path == "/api/notes":
            json_response(self, {"notes": store.list_notes()})
            return
        serve_static(self, parsed.path)

    def do_POST(self):
        parsed = urlparse(self.path)
        content_length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(content_length) if content_length else b"{}"

        try:
            payload = json.loads(body.decode("utf-8")) if body else {}
        except json.JSONDecodeError:
            json_response(self, {"ok": False, "error": "Request body must be valid JSON."}, 400)
            return

        if parsed.path == "/api/map":
            try:
                saved = store.save_map(payload)
                json_response(self, {"ok": True, "map": saved})
            except ValueError as exc:
                json_response(self, {"ok": False, "error": str(exc)}, 400)
            return

        if parsed.path == "/api/import":
            try:
                saved = store.save_map(payload)
                json_response(self, {"ok": True, "map": saved})
            except ValueError as exc:
                json_response(self, {"ok": False, "error": str(exc)}, 400)
            return

        if parsed.path == "/api/notes":
            title = str(payload.get("title", "New note"))
            body_text = str(payload.get("body", ""))
            json_response(self, {"ok": True, "note": store.save_note(title, body_text)})
            return

        if parsed.path == "/api/sprinklers/off":
            json_response(self, controller.off())
            return

        if parsed.path == "/api/sprinklers/run":
            params = parse_qs(parsed.query)
            zone = int(payload.get("zone", params.get("zone", ["0"])[0]))
            seconds = int(payload.get("seconds", params.get("seconds", ["0"])[0]))
            confirm = bool(payload.get("confirm", params.get("confirm", ["false"])[0].lower() == "true"))
            try:
                json_response(self, controller.run_zone(zone, seconds, confirm=confirm))
            except (PermissionError, ValueError, RuntimeError) as exc:
                json_response(self, {"ok": False, "error": str(exc)}, 400)
            return

        json_response(self, {"ok": False, "error": "Not found."}, 404)

    def log_message(self, format: str, *args):
        return


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), PortalRequestHandler)
    print(f"Property portal listening on http://0.0.0.0:{port}")
    server.serve_forever()
