import json
import unittest
from datetime import datetime, timezone
from uuid import uuid4

from router import route

NOW = datetime(2026, 12, 14, tzinfo=timezone.utc)
ROOM = "classroom_a"
TELEMETRY = f"smartenv/device/{ROOM}/telemetry"


def envelope(values, **fields):
    return dict(dict(schema_version=1, message_id=str(uuid4()), room_id=ROOM,
                     device_id=ROOM + "_node", timestamp="2026-12-13T23:59:59Z",
                     values=values), **fields)


def wire(body):
    return json.dumps(body).encode()


class RouterTests(unittest.TestCase):
    def test_clock_skew_does_not_extend_expiry(self):
        topic = f"smartenv/platform/{ROOM}/command"
        body = envelope(dict(ventilation="ON"), timestamp="2026-12-14T00:00:01Z",
                        expires_at="2026-12-14T00:00:05Z")
        self.assertEqual(route(topic, wire(body), NOW)[1], wire(body))
        with self.assertRaises(ValueError):
            route(topic, wire(dict(body, timestamp="2026-12-14T00:00:03Z")), NOW)
        with self.assertRaises(ValueError):
            route(topic, wire(body), datetime.fromisoformat(body["expires_at"]))

    def test_normalizes_without_losing_abnormal_readings(self):
        body = envelope(dict(temperature_c=30.36, humidity_pct=52.14, co2_ppm=1550))
        topic, data, key = route(TELEMETRY, wire(body), NOW)
        actual = json.loads(data)
        self.assertEqual(topic, f"smartenv/platform/{ROOM}/telemetry")
        self.assertEqual(key, body["message_id"])
        self.assertEqual(actual["timestamp"], body["timestamp"])
        self.assertEqual(actual["values"], dict(temperature_c=30.4, humidity_pct=52.1, co2_ppm=1550))

    def test_rejects_bad_inputs(self):
        values = dict(temperature_c=25, humidity_pct=55, co2_ppm=800)
        for payload in (b"{", b"\xff", b"[]", wire(envelope(values, room_id="lab_b")),
                        wire(envelope(values, schema_version=True)), wire(envelope(values, timestamp="2026-12-14")),
                        wire(envelope(dict(values, temperature_c=float("nan")))),
                        wire(envelope(dict(values, humidity_pct=101))),
                        wire(envelope(dict(values, co2_ppm=800.5))),
                        wire(envelope(dict(values, co2_ppm=-1))), wire(envelope({}))):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                route(TELEMETRY, payload, NOW)

    def test_command_and_feedback_preserve_bytes(self):
        command_topic = f"smartenv/platform/{ROOM}/command"
        body = envelope(dict(ventilation="ON"), expires_at="2026-12-14T00:00:04Z")
        data = wire(body)
        self.assertEqual(route(command_topic, data, NOW), (f"smartenv/device/{ROOM}/command", data, None))
        with self.assertRaises(ValueError):
            route(command_topic, wire(dict(body, expires_at="2026-12-14T00:00:00Z")), NOW)
        state_topic = f"smartenv/device/{ROOM}/state"
        report = envelope(dict(ventilation="OFF"), command_id=body["message_id"], result="rejected", reason="expired")
        self.assertEqual(route(state_topic, wire(report), NOW),
                         (f"smartenv/platform/{ROOM}/state", wire(report), None))
        with self.assertRaises(ValueError):
            route(state_topic, wire(dict(report, reason="")), NOW)
        with self.assertRaises(ValueError):
            route(state_topic, wire(dict(report, result="reported")), NOW)
