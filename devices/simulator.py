import json
import logging
import math
import os
import signal
import time
from threading import Event, Lock
from datetime import datetime, timezone
from pathlib import Path

import paho.mqtt.client as mqtt

from model import PROFILES, SCENARIOS, Room


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    interval = float(os.getenv("SIMULATOR_INTERVAL", "5"))
    scenario = os.getenv("SIMULATOR_SCENARIO", "normal")
    if not math.isfinite(interval) or interval <= 0 or scenario not in SCENARIOS:
        raise SystemExit("Invalid simulator interval or scenario")
    rooms = {name: Room(name, Path("/state")) for name in PROFILES}
    state_lock = Lock()
    stop = Event()
    for signum in (signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, lambda *_: stop.set())
    ready = Path("/tmp/mqtt-ready")
    ready.unlink(missing_ok=True)
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, "smartenv-simulator",
                         clean_session=True, protocol=mqtt.MQTTv311)
    client.username_pw_set("simulator", os.environ["MQTT_SIMULATOR_PASSWORD"])
    client.max_queued_messages_set(30)

    def publish(kind, body):
        if client.is_connected():
            result = client.publish(f"smartenv/device/{body['room_id']}/{kind}",
                                    json.dumps(body, allow_nan=False), qos=1, retain=False)
            if result.rc != mqtt.MQTT_ERR_SUCCESS:
                logging.warning("Publish failed room=%s kind=%s rc=%s", body["room_id"], kind, result.rc)

    def connected(connection, userdata, flags, reason, properties):
        if reason.is_failure:
            logging.error("Broker refused connection: %s", reason)
            return
        connection.subscribe("smartenv/device/+/command", qos=1)

    def subscribed(connection, userdata, mid, reasons, properties):
        if len(reasons) != 1 or reasons[0].is_failure:
            logging.error("Simulator command subscription refused")
            return
        ready.touch()
        with state_lock:
            for room in rooms.values():
                publish("state", room.report())

    def disconnected(connection, userdata, flags, reason, properties):
        ready.unlink(missing_ok=True)

    def received(connection, userdata, packet):
        room = rooms.get(packet.topic.split("/")[2])
        if room is None:
            return
        with state_lock:
            feedback = room.command(packet.payload, datetime.now(timezone.utc), packet.retain)
            if feedback is not None:
                publish("state", feedback)
        if feedback is None or feedback["result"] == "rejected":
            logging.warning("Rejected command room=%s reason=%s", room.name,
                            feedback["reason"] if feedback else "uncorrelatable payload")

    client.on_connect = connected
    client.on_subscribe = subscribed
    client.on_disconnect = disconnected
    client.on_message = received
    client.connect_async("broker", 1883)
    start = deadline = time.monotonic()
    client.loop_start()
    try:
        while not stop.is_set():
            now = time.monotonic()
            if stop.wait(max(0, deadline - now)):
                break
            with state_lock:
                for room in rooms.values():
                    publish("telemetry", room.sample(time.monotonic() - start, interval, scenario))
                    publish("state", room.report())
            deadline = max(deadline + interval, time.monotonic())
    finally:
        client.disconnect()
        client.loop_stop()


if __name__ == "__main__":
    main()
