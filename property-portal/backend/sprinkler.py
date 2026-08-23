import json
from dataclasses import dataclass
from typing import Any, Dict, Optional
from urllib import parse, request


@dataclass
class SprinklerController:
    base_url: str
    username: str
    password: str
    timeout_seconds: int = 10
    allow_zone_8: bool = False
    zone_8_warning: str = "Zone 8 has a known field-side valve or wiring fault; never energize without explicit confirmation."

    def __post_init__(self) -> None:
        if not self.base_url:
            raise ValueError("Controller URL is required")
        if not self.username or not self.password:
            raise ValueError("Controller username and password are required")

    def _auth_headers(self) -> Dict[str, str]:
        return {"Authorization": "Basic " + __import__("base64").b64encode(f"{self.username}:{self.password}".encode()).decode()}

    def _request_json(self, method: str, path: str, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        url = f"{self.base_url.rstrip('/')}{path}"
        data = None
        headers = self._auth_headers()
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = request.Request(url, method=method, data=data, headers=headers)
        with request.urlopen(req, timeout=self.timeout_seconds) as resp:
            body = resp.read().decode("utf-8")
            if not body:
                return {"ok": True}
            return json.loads(body)

    def status(self) -> Dict[str, Any]:
        try:
            payload = self._request_json("GET", "/status")
        except Exception as exc:  # pragma: no cover - network failure path
            return {"ok": False, "error": str(exc), "controller": self.base_url}
        payload.setdefault("controller", self.base_url)
        payload.setdefault("ok", True)
        return payload

    def off(self) -> Dict[str, Any]:
        try:
            return self._request_json("POST", "/off")
        except Exception as exc:  # pragma: no cover - network failure path
            return {"ok": False, "error": str(exc), "controller": self.base_url}

    def run_zone(self, zone: int, seconds: int, confirm: bool = False) -> Dict[str, Any]:
        if not isinstance(zone, int) or not 1 <= zone <= 12:
            raise ValueError("Zone must be an integer between 1 and 12.")
        if not isinstance(seconds, int) or not 30 <= seconds <= 900:
            raise ValueError("Run time must be an integer between 30 and 900 seconds.")
        if not confirm:
            raise PermissionError("Explicit confirmation is required before energizing a real zone.")
        if zone == 8 and not self.allow_zone_8:
            raise RuntimeError(self.zone_8_warning)

        status = self.status()
        if status.get("busy"):
            raise RuntimeError("Controller is already busy running another zone.")
        if status.get("active_zone") not in (None, zone):
            raise RuntimeError(f"Controller reports active zone {status.get('active_zone')}; wait for completion before a new run.")

        try:
            payload = self._request_json("GET", f"/test?relay={zone}&seconds={seconds}")
        except Exception as exc:  # pragma: no cover - network failure path
            return {"ok": False, "error": str(exc), "zone": zone, "seconds": seconds}
        payload.setdefault("ok", True)
        payload["zone"] = zone
        payload["seconds"] = seconds
        return payload
