import json
import re
from datetime import datetime, timedelta
from uuid import UUID

ROUTE = {("device", "telemetry"): "platform", ("device", "state"): "platform",
         ("platform", "command"): "device"}
ROOMS = {"classroom_a", "lab_b", "office_c"}
BOUNDS = {"temperature_c": (0, 50), "humidity_pct": (0, 100), "co2_ppm": (0, 3000)}
CLOCK_SKEW = timedelta(seconds=2)


def timestamp(value):
    if not isinstance(value, str) or not re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z", value):
        raise ValueError("invalid UTC timestamp")
    return datetime.fromisoformat(value)


def identifier(value):
    if not isinstance(value, str):
        raise ValueError("missing UUID")
    try:
        return str(UUID(value))
    except ValueError:
        raise ValueError("invalid UUID") from None


def invalid_constant(_):
    raise ValueError("nonfinite JSON constant")


def route(topic, payload, now):
    prefix, side, room, kind = topic.split("/")
    destination = ROUTE.get((side, kind))
    if prefix != "smartenv" or room not in ROOMS or destination is None:
        raise ValueError("unapproved topic")
    body = json.loads(payload.decode("utf-8"), parse_constant=invalid_constant)
    if not isinstance(body, dict) or type(body.get("schema_version")) is not int or body["schema_version"] != 1:
        raise ValueError("invalid schema")
    if body.get("room_id") != room or body.get("device_id") != room + "_node":
        raise ValueError("identity mismatch")
    key = identifier(body.get("message_id"))
    issued = timestamp(body.get("timestamp"))
    values = body.get("values")
    if not isinstance(values, dict):
        raise ValueError("missing values")
    if kind == "telemetry":
        for field, (low, high) in BOUNDS.items():
            value = values.get(field)
            types = (int,) if field == "co2_ppm" else (int, float)
            if type(value) not in types or not low <= value <= high:
                raise ValueError(f"invalid {field}")
            if field != "co2_ppm":
                values[field] = round(float(value), 1)
        body["gateway_received_at"] = now.isoformat().replace("+00:00", "Z")
        payload = json.dumps(body, allow_nan=False).encode()
    else:
        if values.get("ventilation") not in ("ON", "OFF"):
            raise ValueError("invalid ventilation")
        if kind == "command":
            expiry = timestamp(body.get("expires_at"))
            if expiry <= now or expiry <= issued or issued > now + CLOCK_SKEW:
                raise ValueError("expired or invalid command time")
        else:
            result = body.get("result")
            if result not in ("applied", "rejected", "reported") or "command_id" not in body:
                raise ValueError("invalid state result")
            if result == "reported":
                if body["command_id"] is not None:
                    raise ValueError("periodic state has command ID")
            else:
                identifier(body["command_id"])
            reason = body.get("reason")
            if (("reason" in body or result == "rejected")
                    and (not isinstance(reason, str) or not reason.strip())):
                raise ValueError("invalid state reason")
    return f"smartenv/{destination}/{room}/{kind}", payload, key if kind == "telemetry" else None
