import json
import math
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

PROFILES = json.loads(Path(__file__).with_name("profiles.json").read_text())
FIELDS = ("temperature_c", "humidity_pct", "co2_ppm")
SCENARIOS = {"normal", "high_co2", "high_temperature", "high_humidity"}
CLOCK_SKEW = timedelta(seconds=2)


def utc(value):
    if not isinstance(value, str) or not value.endswith("Z"):
        raise ValueError("expected UTC timestamp")
    return datetime.fromisoformat(value[:-1] + "+00:00")


def message(room, values, **extra):
    return dict(schema_version=1, message_id=str(uuid4()), room_id=room,
                device_id=room + "_node", values=values,
                timestamp=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"), **extra)


class Room:
    def __init__(self, name, directory):
        self.name = name
        self.path = directory / (name + ".json")
        self.state = {"fan": "OFF", "latest": None, "recent": {}}
        if self.path.exists():
            self.state = json.loads(self.path.read_text())
        self.readings = list(PROFILES[name])

    def sample(self, elapsed, step, scenario):
        target = list(PROFILES[self.name])
        if scenario == "high_co2" and self.name == "classroom_a":
            target[2] = (1100, 1550, 1200, 950, 780)[min(int(elapsed / 100), 4)]
        if scenario == "high_temperature" and self.name == "lab_b" and elapsed < 120:
            target[0] = 32
        if scenario == "high_humidity" and self.name == "office_c" and elapsed < 120:
            target[1] = 70
        phase = list(PROFILES).index(self.name)
        if self.state["fan"] == "ON":
            target[0] -= 2
            target[2] -= 240
        gain = -math.expm1(-step / 15)
        for i, amplitude in enumerate((0.2, 0.5, 12)):
            goal = target[i] + amplitude * math.sin(elapsed / 25 + phase)
            self.readings[i] += (goal - self.readings[i]) * gain
        values = (round(self.readings[0], 1), round(self.readings[1], 1), round(self.readings[2]))
        if not all(low <= value <= high for value, (low, high) in
                   zip(values, ((0, 50), (0, 100), (0, 3000)), strict=True)):
            raise ValueError("measurement bounds")
        return message(self.name, dict(zip(FIELDS, values, strict=True)))

    def report(self, command_id=None, result="reported", **extra):
        return message(self.name, {"ventilation": self.state["fan"]},
                       command_id=command_id, result=result, **extra)

    def command(self, payload, now, retained=False):
        try:
            data = json.loads(payload.decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("expected object")
            identifier = str(UUID(data["message_id"]))
        except (ValueError, KeyError, TypeError, AttributeError):
            return None
        try:
            if (type(data.get("schema_version")) is not int or data["schema_version"] != 1
                    or data.get("room_id") != self.name
                    or data.get("device_id") != self.name + "_node"):
                raise ValueError("invalid envelope or identity")
            issued, expires = utc(data["timestamp"]), utc(data["expires_at"])
            fan = data["values"]["ventilation"]
            if fan not in ("ON", "OFF") or retained or issued > now + CLOCK_SKEW or expires <= issued:
                raise ValueError("invalid command")
            if expires <= now:
                raise ValueError("expired")
            recent = self.state["recent"]
            if identifier in recent:
                if identifier == self.state.get("latest_id") and fan == self.state["fan"]:
                    return self.report(identifier, "applied")
                raise ValueError("duplicate")
            if self.state["latest"] and issued <= utc(self.state["latest"]):
                raise ValueError("superseded")
            state = {"fan": fan, "latest": data["timestamp"], "latest_id": identifier,
                     "recent": {**{key: end for key, end in recent.items() if utc(end) > now},
                                identifier: data["expires_at"]}}
            temporary = self.path.with_suffix(".tmp")
            with temporary.open("w") as stream:
                json.dump(state, stream)
                stream.flush()
                os.fsync(stream.fileno())
            temporary.replace(self.path)
            self.state = state
            return self.report(identifier, "applied")
        except (ValueError, KeyError, TypeError, OSError) as error:
            reason = str(error) if type(error) is ValueError and str(error) in (
                "expired", "superseded", "duplicate") else "invalid_or_unavailable"
            return self.report(identifier, "rejected", reason=reason)
