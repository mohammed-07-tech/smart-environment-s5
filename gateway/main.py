import os
import time
import logging
import signal
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from threading import Event

import paho.mqtt.client as mqtt

from router import ROUTE, route


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    recent = OrderedDict()
    ready = Path("/tmp/mqtt-ready")
    ready.unlink(missing_ok=True)
    stop = Event()
    for signum in (signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, lambda *_: stop.set())
    delay = 1
    while not stop.is_set():
        # Recreate the client after loss so Paho cannot resend old in-flight commands.
        pending = {}
        pending_ids = set()
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, "smartenv-gateway", protocol=mqtt.MQTTv5)
        client.username_pw_set("gateway", os.environ["MQTT_GATEWAY_PASSWORD"])
        client.max_queued_messages_set(30)

        def connected(connection, userdata, flags, reason, properties):
            if reason.is_failure:
                logging.error("Broker refused gateway: %s", reason)
                connection.disconnect()
                return
            connection.subscribe([(f"smartenv/{side}/+/{kind}", 1) for side, kind in ROUTE])

        def subscribed(connection, userdata, mid, reasons, properties):
            nonlocal delay
            if len(reasons) != len(ROUTE) or any(reason.is_failure for reason in reasons):
                logging.error("Gateway subscription refused")
                connection.disconnect()
                return
            delay = 1
            ready.touch()
            logging.info("Gateway subscriptions active")

        def acknowledged(connection, userdata, mid, reason, properties):
            key = pending.pop(mid, None)
            if key:
                pending_ids.discard(key)
                if not reason.is_failure:
                    recent[key] = time.monotonic() + 60
                    if len(recent) > 1000:
                        recent.popitem(last=False)
            if reason.is_failure:
                logging.warning("Broker rejected publication mid=%d reason=%s", mid, reason)

        def received(connection, userdata, packet):
            try:
                if packet.retain:
                    raise ValueError("retained input")
                target, payload, key = route(packet.topic, packet.payload, datetime.now(timezone.utc))
            except (ValueError, RecursionError) as error:
                logging.warning("Dropped invalid input topic=%s reason=%s", packet.topic, str(error))
                return
            now = time.monotonic()
            while recent and next(iter(recent.values())) <= now:
                recent.popitem(last=False)
            if key and (key in recent or key in pending_ids):
                return
            publication = connection.publish(target, payload, qos=1, retain=False)
            if publication.rc != mqtt.MQTT_ERR_SUCCESS:
                logging.warning("Forward failed topic=%s rc=%s", target, publication.rc)
            elif key:
                pending[publication.mid] = key
                pending_ids.add(key)

        client.on_connect = connected
        client.on_subscribe = subscribed
        client.on_message = received
        client.on_publish = acknowledged
        try:
            client.connect("broker", 1883, keepalive=15, clean_start=True)
            while not stop.is_set() and client.loop(timeout=1) == mqtt.MQTT_ERR_SUCCESS:
                pass
        except OSError:
            pass
        finally:
            ready.unlink(missing_ok=True)
            client.disconnect()
        if not stop.is_set():
            logging.warning("Gateway offline; retrying in %ss", delay)
        stop.wait(delay)
        delay = min(delay * 2, 10)


if __name__ == "__main__":
    main()
