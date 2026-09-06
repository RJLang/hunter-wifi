import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib import error, request

import app as portal_app
from storage import MapStore
from sprinkler import SprinklerController


class PortalStorageTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.store = MapStore(Path(self.temp_dir.name) / "portal.sqlite")

    def tearDown(self):
        self.temp_dir.cleanup()

    def mapper_payload(self):
        return {
            "zones": [{"id": "zone-1", "name": "Front Yard", "color": "#2ecc71"}],
            "elements": [{"id": "head-1", "type": "head", "latlng": [47.61, -122.33]}],
            "readings": [],
            "checkLog": [],
            "savedPlaces": [],
            "buildings": [],
            "center": [47.61, -122.33],
            "zoom": 17,
        }

    def test_active_mapper_map_round_trip(self):
        saved = self.store.save_active_map(self.mapper_payload())
        loaded = self.store.load_active_map()
        self.assertEqual(loaded["id"], saved["id"])
        self.assertEqual(loaded["zones"][0]["name"], "Front Yard")
        self.assertEqual(loaded["elements"][0]["id"], "head-1")

    def test_import_validation_rejects_invalid_payload(self):
        with self.assertRaises(ValueError):
            self.store.validate_import({"no_valid_fields": True})

    def test_invalid_import_does_not_replace_active_map(self):
        active = self.store.save_active_map(self.mapper_payload())
        invalid = self.mapper_payload()
        invalid["elements"][0]["latlng"] = ["not-a-latitude", -122.33]

        with self.assertRaises(ValueError):
            self.store.save_active_map(invalid)

        self.assertEqual(self.store.load_active_map()["id"], active["id"])

    def test_stale_shared_map_save_is_rejected(self):
        active = self.store.save_active_map(self.mapper_payload(), expected_active_map_id=None)
        updated = self.mapper_payload()
        updated["zones"][0]["name"] = "Back Yard"
        self.store.save_active_map(updated, expected_active_map_id=active["id"])

        with self.assertRaises(RuntimeError):
            self.store.save_active_map(self.mapper_payload(), expected_active_map_id=active["id"])

    def test_active_map_history_is_bounded(self):
        active_id = None
        for index in range(MapStore.MAP_HISTORY_LIMIT + 5):
            payload = self.mapper_payload()
            payload["zones"][0]["name"] = f"Map {index}"
            active = self.store.save_active_map(payload, expected_active_map_id=active_id)
            active_id = active["id"]

        conn = self.store._connect()
        try:
            count = conn.execute("SELECT COUNT(*) FROM maps").fetchone()[0]
        finally:
            conn.close()
        self.assertEqual(count, MapStore.MAP_HISTORY_LIMIT + 1)

    def test_forced_import_replaces_existing_active_map(self):
        active = self.store.save_active_map(self.mapper_payload(), expected_active_map_id=None)
        imported = self.mapper_payload()
        imported["zones"][0]["name"] = "Imported map"

        saved = self.store.save_active_map(imported, force=True)

        self.assertNotEqual(saved["id"], active["id"])
        self.assertEqual(self.store.load_active_map()["zones"][0]["name"], "Imported map")

    def test_note_round_trip(self):
        note = self.store.save_note("Maintenance", "Check zone 8")
        self.assertIn("Maintenance", note["title"])


class SprinklerSafetyTests(unittest.TestCase):
    def test_run_requires_explicit_confirmation(self):
        controller = SprinklerController("http://192.168.12.240", "admin", "secret")
        with self.assertRaises(PermissionError):
            controller.run_zone(3, 60, confirm=False)

    def test_zone_8_is_blocked_without_unsafe_override(self):
        controller = SprinklerController("http://192.168.12.240", "admin", "secret", allow_zone_8=False)
        with self.assertRaises(RuntimeError):
            controller.run_zone(8, 60, confirm=True)

    def test_auth_boundaries(self):
        with self.assertRaises(ValueError):
            SprinklerController("http://192.168.12.240", "", "secret")

    def test_invalid_zone_and_duration_are_rejected(self):
        controller = SprinklerController("http://192.168.12.240", "admin", "secret")
        with self.assertRaises(ValueError):
            controller.run_zone(0, 60, confirm=True)
        with self.assertRaises(ValueError):
            controller.run_zone(3, 15, confirm=True)


class PortalMapApiTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.previous_store = portal_app.store
        portal_app.store = MapStore(Path(self.temp_dir.name) / "portal.sqlite")
        self.server = portal_app.ThreadingHTTPServer(("127.0.0.1", 0), portal_app.PortalRequestHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()
        portal_app.store = self.previous_store
        self.temp_dir.cleanup()

    @staticmethod
    def mapper_payload(name="Front Yard"):
        return {
            "zones": [{"id": "zone-1", "name": name, "color": "#2ecc71"}],
            "elements": [{"id": "head-1", "type": "head", "latlng": [47.61, -122.33]}],
            "readings": [],
            "checkLog": [],
            "savedPlaces": [],
            "buildings": [],
            "center": [47.61, -122.33],
            "zoom": 17,
        }

    def post_map(self, payload, revision=None, path="/api/map"):
        headers = {"Content-Type": "application/json"}
        if revision is not None:
            headers["If-Match"] = revision
        req = request.Request(
            f"{self.base_url}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with request.urlopen(req) as response:
                return response.status, json.loads(response.read())
        except error.HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def test_shared_map_revision_protocol(self):
        status, response = self.post_map(self.mapper_payload())
        self.assertEqual(status, 428)
        self.assertIn("Missing shared-map revision", response["error"])

        status, response = self.post_map(self.mapper_payload(), "not-a-revision")
        self.assertEqual(status, 400)
        self.assertIn("Invalid shared-map revision", response["error"])

        status, response = self.post_map(self.mapper_payload(), "none")
        self.assertEqual(status, 200)
        map_id = response["map"]["id"]

        status, response = self.post_map(self.mapper_payload("Back Yard"), str(map_id))
        self.assertEqual(status, 200)

        status, response = self.post_map(self.mapper_payload("Stale"), str(map_id))
        self.assertEqual(status, 409)
        self.assertIn("shared map changed", response["error"])

    def test_legacy_import_is_an_explicit_force_replace(self):
        status, first = self.post_map(self.mapper_payload(), "none")
        self.assertEqual(status, 200)

        status, imported = self.post_map(self.mapper_payload("Imported"), path="/api/import")
        self.assertEqual(status, 200)
        self.assertNotEqual(imported["map"]["id"], first["map"]["id"])
        self.assertEqual(imported["map"]["zones"][0]["name"], "Imported")


if __name__ == "__main__":
    unittest.main()
