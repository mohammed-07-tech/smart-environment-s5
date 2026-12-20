import json
import logging
import os
import time

import paho.mqtt.client as mqtt
import psycopg

from engine import expire, fresh, ingest, lock, now, wire_time
from storage import connect, latest


def dispatch(client):
    with connect() as db:
        expire(db, now())
    with connect() as db:
        rooms = db.execute("SELECT room_id FROM commands WHERE outcome='pending' AND sent_at IS NULL").fetchall()
        for item in rooms:
            room = item["room_id"]
            lock(db, room)
            at = now()
            command = db.execute("""SELECT * FROM commands WHERE room_id=%s AND outcome='pending'
                AND sent_at IS NULL AND expires_at>%s AND deadline>%s""", (room, at, at)).fetchone()
            if not command:
                continue
            mode = db.execute("SELECT mode FROM control_settings WHERE room_id=%s", (room,)).fetchone()["mode"]
            if mode == "AUTO" and not fresh(latest(db, "measurements", room), at):
                db.execute("UPDATE commands SET outcome='expired' WHERE id=%s", (command["id"],))
                continue
            payload = json.dumps(dict(schema_version=1, message_id=str(command["id"]), room_id=room,
                device_id=room + "_node", timestamp=wire_time(command["issued_at"]),
                expires_at=wire_time(command["expires_at"]), values={"ventilation": command["requested"]}))
            if client.publish(f"smartenv/platform/{room}/command", payload, qos=1, retain=False).rc == mqtt.MQTT_ERR_SUCCESS:
                db.execute("UPDATE commands SET sent_at=%s WHERE id=%s", (max(at, command["issued_at"]), command["id"]))


def run(stop):
    while not stop.is_set():
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, "smartenv-backend", protocol=mqtt.MQTTv5,
                             manual_ack=True)
        client.username_pw_set("backend", os.environ["MQTT_BACKEND_PASSWORD"])
        client.max_queued_messages_set(30)
        ready = False

        def connected(connection, userdata, flags, reason, properties):
            if reason.is_failure:
                connection.disconnect()
            else:
                connection.subscribe([("smartenv/platform/+/telemetry", 1), ("smartenv/platform/+/state", 1)])

        def subscribed(connection, userdata, mid, reasons, properties):
            nonlocal ready
            ready = len(reasons) == 2 and not any(reason.is_failure for reason in reasons)
            if not ready:
                connection.disconnect()

        def message(connection, userdata, packet):
            try:
                if packet.retain:
                    raise ValueError("retained input")
                received = now()
                for attempt in range(2):
                    try:
                        with connect() as db:
                            ingest(db, packet.topic, packet.payload, received)
                        break
                    except (psycopg.OperationalError, psycopg.errors.DeadlockDetected):
                        if attempt:
                            raise
                        time.sleep(0.25)
            except (ValueError, RecursionError, psycopg.DataError):
                logging.warning("Invalid backend input topic=%s", packet.topic)
            except psycopg.Error as error:
                logging.warning("Storage failed for topic=%s type=%s", packet.topic, type(error).__name__)
                connection.disconnect()
                return
            connection.ack(packet.mid, packet.qos)

        client.on_connect, client.on_subscribe, client.on_message = connected, subscribed, message
        try:
            client.connect("broker", 1883, keepalive=20, clean_start=True)
            next_poll = 0
            while not stop.is_set() and client.loop(timeout=0.2) == mqtt.MQTT_ERR_SUCCESS:
                if ready and time.monotonic() >= next_poll:
                    dispatch(client)
                    next_poll = time.monotonic() + 0.25
        except (OSError, psycopg.Error) as error:
            logging.warning("Backend MQTT worker retrying after %s", type(error).__name__)
        finally:
            client.disconnect()
        stop.wait(1)
