import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from model import FIELDS, PROFILES, Room


class ModelTests(unittest.TestCase):
    def test_clock_skew_does_not_extend_expiry(self):
        with tempfile.TemporaryDirectory() as directory:
            room = Room("classroom_a", Path(directory))
            at = datetime.fromisoformat("2026-12-14T00:00:00Z")
            command = dict(schema_version=1, message_id=str(uuid4()), room_id="classroom_a",
                           device_id="classroom_a_node", timestamp="2026-12-14T00:00:01Z",
                           expires_at="2026-12-14T00:00:05Z", values={"ventilation": "ON"})
            self.assertEqual(room.command(json.dumps(command).encode(), at)["result"], "applied")
            future = dict(command, message_id=str(uuid4()), timestamp="2026-12-14T00:00:03Z")
            self.assertEqual(room.command(json.dumps(future).encode(), at)["result"], "rejected")
            expired = room.command(json.dumps(command).encode(), datetime.fromisoformat(command["expires_at"]))
            self.assertEqual(expired["reason"], "expired")

    def test_normal_profiles(self):
        with tempfile.TemporaryDirectory() as directory:
            for name, baseline in PROFILES.items():
                room = Room(name, Path(directory))
                for elapsed in range(0, 300, 5):
                    values = room.sample(elapsed, 5, "normal")["values"]
                    for field, center, tolerance in zip(FIELDS, baseline, (0.3, 0.6, 13)):
                        self.assertLessEqual(abs(values[field] - center), tolerance)

    def test_anomalies_and_recovery(self):
        cases = [
            ("classroom_a", "high_co2", "co2_ppm", 1500, 900),
            ("lab_b", "high_temperature", "temperature_c", 30, 26),
            ("office_c", "high_humidity", "humidity_pct", 69, 65),
        ]
        with tempfile.TemporaryDirectory() as directory:
            for name, scenario, field, onset, recovered in cases:
                room = Room(name, Path(directory))
                values = [room.sample(t, 5, scenario)["values"][field] for t in range(0, 500, 5)]
                self.assertGreaterEqual(max(values), onset)
                self.assertLess(values[-1], recovered)
                repeat = Room(name, Path(directory))
                self.assertEqual(values, [repeat.sample(t, 5, scenario)["values"][field]
                                          for t in range(0, 500, 5)])

    def test_ventilation_gradually_lowers_temperature_and_co2(self):
        with tempfile.TemporaryDirectory() as directory:
            off = Room("classroom_a", Path(directory))
            on = Room("classroom_a", Path(directory))
            on.state["fan"] = "ON"
            first = on.sample(0, 5, "normal")["values"]
            self.assertGreater(first["temperature_c"], 21.5)
            self.assertGreater(first["co2_ppm"], 540)
            for elapsed in range(5, 90, 5):
                cooled = on.sample(elapsed, 5, "normal")["values"]
                ambient = off.sample(elapsed, 5, "normal")["values"]
            self.assertLess(cooled["temperature_c"], ambient["temperature_c"] - 1.5)
            self.assertLess(cooled["co2_ppm"], ambient["co2_ppm"] - 200)


if __name__ == "__main__":
    unittest.main()
