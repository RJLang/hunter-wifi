import json
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional


class MapStore:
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

        if "map" in payload and isinstance(payload["map"], dict):
            normalized = dict(payload)
            normalized["name"] = normalized.get("name") or normalized.get("title") or "Imported property map"
            return normalized

        if "markers" in payload or "zones" in payload or "layers" in payload:
            normalized = dict(payload)
            normalized["name"] = normalized.get("name") or normalized.get("title") or "Imported property map"
            return normalized

        raise ValueError("Invalid import payload: expected a sprinkler-map export, map object, or zone/marker data.")

    def save_map(self, payload: Any, name: Optional[str] = None) -> Dict[str, Any]:
        normalized = self.validate_import(payload)
        if name:
            normalized["name"] = name

        data = json.dumps(normalized, separators=(",", ":"))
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
