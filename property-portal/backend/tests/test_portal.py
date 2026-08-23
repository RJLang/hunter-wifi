import tempfile
import unittest
from pathlib import Path

from storage import MapStore
from sprinkler import SprinklerController


class PortalStorageTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.store = MapStore(Path(self.temp_dir.name) / "portal.sqlite")

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_store_round_trip(self):
        payload = {
            "name": "Front Yard",
            "map": {"bounds": [0, 0, 100, 90]},
            "markers": [{"id": "cam-1", "x": 25, "y": 35, "type": "camera"}],
        }
        saved = self.store.save_map(payload)
        loaded = self.store.load_map(saved["id"])
        self.assertEqual(loaded["name"], "Front Yard")
        self.assertEqual(loaded["markers"][0]["id"], "cam-1")

    def test_import_validation_rejects_invalid_payload(self):
        with self.assertRaises(ValueError):
            self.store.validate_import({"no_valid_fields": True})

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


if __name__ == "__main__":
    unittest.main()
