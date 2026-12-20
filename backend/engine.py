import json
import math
import os
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from psycopg.types.json import Jsonb
from gateway_router import CLOCK_SKEW, route, timestamp
from rules import automatic, evaluate
from storage import latest


def seconds(name, default):
    value = float(os.getenv(name, default))
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f"invalid {name}")
    return value


STALE_AFTER = timedelta(seconds=3 * seconds("SIMULATOR_INTERVAL", "5"))
VALIDITY = timedelta(seconds=seconds("COMMAND_VALIDITY", "5"))
WAIT = timedelta(seconds=seconds("COMMAND_TIMEOUT", "5"))


def now():
    return datetime.now(timezone.utc)


def wire_time(value):
    return value.isoformat().replace("+00:00", "Z")


def fresh(reading, at):
    return bool(reading and at - min(reading["timestamp"], reading["received_at"]) < STALE_AFTER)


def lock(db, room):
    db.execute("SELECT id FROM rooms WHERE id=%s FOR UPDATE", (room,)).fetchone()


def expire(db, at, room=None):
    query = """UPDATE commands SET outcome=CASE WHEN sent_at IS NULL THEN 'expired' ELSE 'unconfirmed' END
        WHERE outcome='pending' AND (deadline<=%s OR (sent_at IS NULL AND expires_at<=%s))"""
    if room is not None:
        db.execute(query + " AND room_id=%s", (at, at, room))
    else:
        db.execute(query, (at, at))


def request(db, room, target, at):
    if target is None:
        return
    actual = latest(db, "actuator_states", room)
    pending = db.execute("SELECT * FROM commands WHERE room_id=%s AND outcome='pending'", (room,)).fetchone()
    if pending and pending["requested"] == target:
        return
    if pending:
        db.execute("UPDATE commands SET outcome='superseded' WHERE id=%s AND outcome='pending'", (pending["id"],))
    if pending or not actual or actual["actual"] != target:
        db.execute("""INSERT INTO commands (id,room_id,requested,issued_at,expires_at,deadline,outcome)
            VALUES (%s,%s,%s,%s,%s,%s,'pending')""",
                   (uuid4(), room, target, at, at + VALIDITY, at + WAIT))


def reconcile(db, room, at, *, reevaluate_stale=False):
    reading = latest(db, "measurements", room)
    live = fresh(reading, at)
    if not reading or (not live and not reevaluate_stale):
        return
    settings = db.execute("SELECT * FROM control_settings WHERE room_id=%s", (room,)).fetchone()
    limits = db.execute("SELECT limits FROM thresholds WHERE room_id=%s", (room,)).fetchone()["limits"]
    severity, indicators = evaluate(reading, limits)
    active = db.execute("SELECT id,severity FROM alerts WHERE room_id=%s AND resolved_at IS NULL",
                        (room,)).fetchone()
    if active and severity == "Normal":
        db.execute("UPDATE alerts SET resolved_at=%s WHERE id=%s", (at, active["id"]))
    elif active:
        db.execute("UPDATE alerts SET severity=%s,indicators=%s WHERE id=%s",
                   (severity, Jsonb(indicators), active["id"]))
    elif severity != "Normal":
        alert = db.execute("""INSERT INTO alerts (room_id,severity,indicators,opened_at)
            VALUES (%s,%s,%s,%s) RETURNING id""", (room, severity, Jsonb(indicators), at)).fetchone()
    if (active and active["severity"] != severity) or (not active and severity != "Normal"):
        db.execute("INSERT INTO alert_transitions (alert_id,timestamp,severity,indicators) VALUES (%s,%s,%s,%s)",
                   ((active or alert)["id"], at, severity, Jsonb(indicators)))
    if live and settings["mode"] == "AUTO":
        actual = latest(db, "actuator_states", room)
        previous = settings["target"] or (actual and actual["actual"])
        target = automatic(reading, limits, previous)
        db.execute("UPDATE control_settings SET target=%s WHERE room_id=%s", (target, room))
        request(db, room, target, at)


def ingest(db, topic, payload, at):
    if not topic.startswith("smartenv/platform/") or not topic.endswith(("/telemetry", "/state")):
        raise ValueError("unapproved backend topic")
    _, validated, _ = route(topic.replace("/platform/", "/device/", 1), payload, at)
    body = json.loads(validated)
    room, origin = body["room_id"], timestamp(body["timestamp"])
    if origin > at + CLOCK_SKEW:
        raise ValueError("future-dated MQTT message")
    lock(db, room)
    values = body["values"]
    if topic.endswith("/telemetry"):
        previous = latest(db, "measurements", room)
        inserted = db.execute("""INSERT INTO measurements VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT DO NOTHING""", (body["message_id"], room, body["device_id"], origin, at,
                                        values["temperature_c"], values["humidity_pct"], values["co2_ppm"]))
        if inserted.rowcount and (not previous or
                (origin, body["message_id"].lower()) > (previous["timestamp"], str(previous["message_id"]))):
            expire(db, at, room)
            reconcile(db, room, at)
        return
    stored = db.execute("""INSERT INTO actuator_states VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
        ON CONFLICT DO NOTHING""", (body["message_id"], room, body["device_id"], origin,
                                    values["ventilation"], body["command_id"], body["result"], body.get("reason")))
    if stored.rowcount and body["command_id"]:
        expire(db, at, room)
        db.execute("""UPDATE commands SET feedback_at=%s,feedback_result=%s,feedback_reason=%s,
            outcome=CASE WHEN outcome<>'pending' THEN outcome
                WHEN %s='applied' AND requested=%s THEN 'confirmed' ELSE 'rejected' END
            WHERE id=%s AND room_id=%s AND sent_at IS NOT NULL AND issued_at<=%s
              AND (feedback_at IS NULL OR feedback_at<%s)""",
                   (origin, body["result"], body.get("reason"), body["result"], values["ventilation"],
                    body["command_id"], room, origin + CLOCK_SKEW, origin))
