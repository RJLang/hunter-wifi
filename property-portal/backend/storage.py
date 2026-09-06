import json
import math
import re
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional


class MapStore:
    ACTIVE_MAP_SETTING = "active_map_id"
    MAP_HISTORY_LIMIT = 50
    MAX_MAP_BYTES = 10 * 1024 * 1024
    MAX_MAP_ITEMS = 2_000
    SAFE_MAP_ID = re.compile(r"^[a-z0-9_-]{1,64}$", re.IGNORECASE)
    SAFE_IMAGE_DATA_URL = re.compile(r"^data:image/(?:png|jpe?g|webp);base64,[a-z0-9+/=\r\n]+$", re.IGNORECASE)
    MAP_ARRAY_FIELDS = ("zones", "elements", "readings", "checkLog", "savedPlaces", "buildings")
    SPRINKLER_ELEMENT_TYPES = {"head", "valve", "pipe", "zone-poly", "property", "pin"}
    HOME_LINE_TYPES = {"wall", "circuit-run"}
    HOME_POLY_TYPES = {"room"}
    HOME_POINT_TYPES = {"door", "window", "elec-panel", "outlet", "switch-el", "water-shutoff", "hvac", "gas-shutoff", "utility-pt"}
    HEAD_TYPES = {"spray", "rotor", "mp-rotator", "drip", "bubbler"}
    HEALTH_VALUES = {"unchecked", "ok", "suspected", "broken"}

    def __init__(self, db_path: str | Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        conn = self._connect()
        try:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS maps (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    data TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS notes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    body TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                )
                """
            )
            conn.commit()
        finally:
            conn.close()

    def validate_import(self, payload: Any) -> Dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("Map export must be a JSON object.")

        serialized = self._serialize(payload)
        if len(serialized.encode("utf-8")) > self.MAX_MAP_BYTES:
            raise ValueError("Map export is too large (maximum 10 MB).")

        if "zones" not in payload and "elements" not in payload:
            raise ValueError("Invalid import payload: expected a sprinkler-map-v2 export.")

        normalized = dict(payload)
        for field in self.MAP_ARRAY_FIELDS:
            normalized.setdefault(field, [])
            if not isinstance(normalized[field], list):
                raise ValueError(f'Map field "{field}" must be an array.')
            if len(normalized[field]) > self.MAX_MAP_ITEMS:
                raise ValueError(f'Map field "{field}" has too many items.')

        if not self._is_lat_lng(normalized.get("center")):
            raise ValueError("Map center is invalid.")
        if not self._is_finite_number(normalized.get("zoom")):
            raise ValueError("Map zoom is invalid.")

        self._validate_records(normalized)
        normalized["name"] = self._map_name(normalized)
        return normalized

    def save_map(self, payload: Any, name: Optional[str] = None) -> Dict[str, Any]:
        normalized = self.validate_import(payload)
        if name:
            normalized["name"] = name

        data = self._serialize(normalized)
        conn = self._connect()
        try:
            cursor = conn.execute(
                "INSERT INTO maps (name, data) VALUES (?, ?)",
                (normalized["name"], data),
            )
            map_id = cursor.lastrowid
            conn.commit()
        finally:
            conn.close()

        loaded = self.load_map(map_id)
        return loaded

    def save_active_map(
        self,
        payload: Any,
        name: Optional[str] = None,
        expected_active_map_id: Optional[int] = None,
        force: bool = False,
    ) -> Dict[str, Any]:
        """Validate and atomically replace the portal's active map."""
        normalized = self.validate_import(payload)
        if name:
            normalized["name"] = name
        data = self._serialize(normalized)

        conn = self._connect()
        try:
            with conn:
                current_row = conn.execute(
                    "SELECT value FROM settings WHERE key = ?",
                    (self.ACTIVE_MAP_SETTING,),
                ).fetchone()
                current_id = int(current_row["value"]) if current_row else None
                if not force and expected_active_map_id != current_id:
                    raise RuntimeError("The shared map changed in another browser. Reload it before saving.")
                cursor = conn.execute(
                    "INSERT INTO maps (name, data) VALUES (?, ?)",
                    (normalized["name"], data),
                )
                map_id = cursor.lastrowid
                conn.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (self.ACTIVE_MAP_SETTING, str(map_id)),
                )
                conn.execute(
                    """
                    DELETE FROM maps
                    WHERE id IN (
                        SELECT id FROM maps
                        WHERE id != ?
                        ORDER BY id DESC
                        LIMIT -1 OFFSET ?
                    )
                    """,
                    (map_id, self.MAP_HISTORY_LIMIT),
                )
        finally:
            conn.close()

        return self.load_map(map_id)

    def load_map(self, map_id: int) -> Dict[str, Any]:
        conn = self._connect()
        try:
            row = conn.execute("SELECT * FROM maps WHERE id = ?", (map_id,)).fetchone()
        finally:
            conn.close()
        if row is None:
            raise KeyError(f"Map {map_id} not found")
        return {"id": row["id"], "name": row["name"], **json.loads(row["data"])}

    def list_maps(self) -> List[Dict[str, Any]]:
        conn = self._connect()
        try:
            rows = conn.execute("SELECT * FROM maps ORDER BY updated_at DESC, id DESC").fetchall()
        finally:
            conn.close()
        return [{"id": row["id"], "name": row["name"], "created_at": row["created_at"]} for row in rows]

    def load_active_map(self) -> Optional[Dict[str, Any]]:
        active_id = self.get_setting(self.ACTIVE_MAP_SETTING)
        if active_id is not None:
            try:
                return self.load_map(int(active_id))
            except (KeyError, ValueError):
                pass

        # Databases created before active-map tracking used the latest row.
        rows = self.list_maps()
        return self.load_map(rows[0]["id"]) if rows else None

    def save_note(self, title: str, body: str) -> Dict[str, Any]:
        conn = self._connect()
        try:
            cursor = conn.execute(
                "INSERT INTO notes (title, body) VALUES (?, ?)",
                (title, body),
            )
            note_id = cursor.lastrowid
            conn.commit()
        finally:
            conn.close()
        return {"id": note_id, "title": title, "body": body}

    def list_notes(self) -> List[Dict[str, Any]]:
        conn = self._connect()
        try:
            rows = conn.execute("SELECT * FROM notes ORDER BY created_at DESC").fetchall()
        finally:
            conn.close()
        return [{"id": row["id"], "title": row["title"], "body": row["body"]} for row in rows]

    def set_setting(self, key: str, value: str) -> None:
        conn = self._connect()
        try:
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )
            conn.commit()
        finally:
            conn.close()

    def get_setting(self, key: str, default: Optional[str] = None) -> Optional[str]:
        conn = self._connect()
        try:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        finally:
            conn.close()
        return row["value"] if row else default

    @staticmethod
    def _serialize(payload: Any) -> str:
        try:
            return json.dumps(payload, separators=(",", ":"), allow_nan=False)
        except (TypeError, ValueError) as exc:
            raise ValueError("Map export contains unsupported values.") from exc

    @staticmethod
    def _is_finite_number(value: Any) -> bool:
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)

    @classmethod
    def _is_lat_lng(cls, value: Any) -> bool:
        return (
            isinstance(value, list)
            and len(value) == 2
            and cls._is_finite_number(value[0])
            and cls._is_finite_number(value[1])
            and -90 <= value[0] <= 90
            and -180 <= value[1] <= 180
        )

    @classmethod
    def _validate_records(cls, payload: Dict[str, Any]) -> None:
        for field in cls.MAP_ARRAY_FIELDS:
            for index, record in enumerate(payload[field]):
                if not isinstance(record, dict):
                    raise ValueError(f"{field}[{index}] must be an object.")
                record_id = record.get("id")
                if not isinstance(record_id, str) or not cls.SAFE_MAP_ID.fullmatch(record_id):
                    raise ValueError(f"{field}[{index}] has an invalid ID.")

        for index, zone in enumerate(payload["zones"]):
            color = zone.get("color")
            if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                raise ValueError(f"zones[{index}] has an invalid color.")
            if zone.get("headType", "spray") not in cls.HEAD_TYPES:
                raise ValueError(f"zones[{index}] has an invalid head type.")
            if zone.get("health", "unchecked") not in cls.HEALTH_VALUES:
                raise ValueError(f"zones[{index}] has an invalid health value.")
            hunter_zone = zone.get("hunterZone")
            if hunter_zone is not None and (
                not isinstance(hunter_zone, int)
                or isinstance(hunter_zone, bool)
                or hunter_zone < 0
                or hunter_zone > 12
            ):
                raise ValueError(f"zones[{index}] has an invalid controller zone.")
            schedule = zone.get("schedule")
            if schedule is not None:
                if not isinstance(schedule, dict) or not isinstance(schedule.get("days"), list):
                    raise ValueError(f"zones[{index}] has an invalid schedule.")
                if (
                    not all(isinstance(day, int) and not isinstance(day, bool) and 0 <= day <= 6 for day in schedule["days"])
                    or not isinstance(schedule.get("startTime"), str)
                    or not re.fullmatch(r"\d{2}:\d{2}", schedule["startTime"])
                    or not cls._is_finite_number(schedule.get("duration"))
                    or not 0 <= schedule["duration"] <= 120
                ):
                    raise ValueError(f"zones[{index}] has invalid schedule values.")

        for index, element in enumerate(payload["elements"]):
            element_type = element.get("type")
            if element_type not in (
                cls.SPRINKLER_ELEMENT_TYPES
                | cls.HOME_LINE_TYPES
                | cls.HOME_POLY_TYPES
                | cls.HOME_POINT_TYPES
            ):
                raise ValueError(f"elements[{index}] has an invalid type.")
            has_point = "latlng" in element
            has_line = "latlngs" in element
            if has_point == has_line:
                raise ValueError(f"elements[{index}] must have one map geometry.")
            needs_line = element_type in {"pipe", "zone-poly", "property"} | cls.HOME_LINE_TYPES | cls.HOME_POLY_TYPES
            if needs_line != has_line:
                raise ValueError(f"elements[{index}] has invalid map geometry.")
            if has_point and not cls._is_lat_lng(element["latlng"]):
                raise ValueError(f"elements[{index}] has an invalid map point.")
            if has_line:
                points = element["latlngs"]
                if not isinstance(points, list) or len(points) < 2 or not all(cls._is_lat_lng(point) for point in points):
                    raise ValueError(f"elements[{index}] has invalid map points.")
            photo = element.get("photo")
            if photo is not None and (not isinstance(photo, str) or not cls.SAFE_IMAGE_DATA_URL.fullmatch(photo)):
                raise ValueError(f"elements[{index}] has invalid photo data.")

        for index, building in enumerate(payload["buildings"]):
            floors = building.get("floors")
            if not isinstance(floors, list):
                raise ValueError(f"buildings[{index}] has invalid floors.")
            for floor_index, floor in enumerate(floors):
                if not isinstance(floor, dict):
                    raise ValueError(f"buildings[{index}].floors[{floor_index}] must be an object.")
                floor_id = floor.get("id")
                if not isinstance(floor_id, str) or not cls.SAFE_MAP_ID.fullmatch(floor_id):
                    raise ValueError(f"buildings[{index}].floors[{floor_index}] has an invalid ID.")
                plan = floor.get("planImage")
                if plan is not None and (
                    not isinstance(plan, dict)
                    or not isinstance(plan.get("dataUrl"), str)
                    or not cls.SAFE_IMAGE_DATA_URL.fullmatch(plan["dataUrl"])
                    or not isinstance(plan.get("bounds"), list)
                    or len(plan["bounds"]) != 2
                    or not all(cls._is_lat_lng(bound) for bound in plan["bounds"])
                    or not cls._is_finite_number(plan.get("opacity"))
                    or not 0 <= plan["opacity"] <= 1
                ):
                    raise ValueError(f"buildings[{index}].floors[{floor_index}] has invalid floor plan data.")

        for index, reading in enumerate(payload["readings"]):
            if not cls._is_finite_number(reading.get("value")):
                raise ValueError(f"readings[{index}] has an invalid value.")

    @staticmethod
    def _map_name(payload: Dict[str, Any]) -> str:
        for candidate in (payload.get("name"), payload.get("title")):
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip()[:200]
        return "Sprinkler Mapper map"
