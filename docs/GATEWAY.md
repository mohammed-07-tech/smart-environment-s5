# Edge gateway

The Python/Paho gateway uses its existing Mosquitto account and the private Compose network. It routes validated device telemetry and state to matching platform topics and platform commands to matching device topics. All routes use QoS 1 without retained messages. The backend owns thresholds, alerts and control decisions.

Telemetry is checked against the three approved node identities and the simulator's measurement bounds. The gateway rounds temperature and humidity to tenths, preserves CO₂ and the origin ID and timestamp, and adds a UTC gateway receipt timestamp. Command and state payloads retain their original bytes. The gateway drops expired commands and validates that device feedback has a result and the appropriate command ID. Invalid messages generate diagnostics without logging their raw payloads.

Command issue times can be up to two seconds ahead of the gateway clock. Expiry is checked without a grace period. Compose reports the gateway healthy after the broker acknowledges all three subscriptions.

For telemetry, the gateway suppresses copies while forwarding is in flight and for 60 seconds after broker acknowledgment. The acknowledgment cache holds up to 1000 IDs in memory. On disconnection the gateway discards in-flight state, reconnects with exponential delay capped at 10 seconds, and restores its three subscriptions in a fresh session. Messages can be lost during an outage. A fresh connection discards the old client's unacknowledged publications, so expired commands do not replay after a reconnect. Backend persistence and deduplication follow in Batch 4.

```sh
docker compose up -d --build --wait gateway simulator
docker compose exec -T gateway python -m unittest -v test_router
bun tests/gateway.ts
```

The live test requires the Batch 2 simulator and temporarily restarts the local broker. It sends ON and then OFF commands to the Classroom A fan. The test uses the backend MQTT account as a stand-in for Batch 4 and the simulator account to inject controlled telemetry.
