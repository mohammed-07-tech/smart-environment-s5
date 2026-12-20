#!/bin/sh
set -eu
umask 077
passwords=/run/broker/passwords
printf '%s:%s\n' simulator "$MQTT_SIMULATOR_PASSWORD" gateway "$MQTT_GATEWAY_PASSWORD" backend "$MQTT_BACKEND_PASSWORD" > "$passwords"
mosquitto_passwd -U "$passwords"
unset MQTT_SIMULATOR_PASSWORD MQTT_GATEWAY_PASSWORD MQTT_BACKEND_PASSWORD
exec mosquitto -c /foundation/mosquitto.conf
