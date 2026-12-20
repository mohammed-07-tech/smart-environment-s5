# IoT simulator

The Python simulator models three virtual sensor nodes and three independent fans. The values are synthetic. Each room publishes every five seconds by default. The simulator applies explicit fan commands and reports actual simulated state. The backend owns alerts and automatic regulation.

| Room ID | Baseline °C | Baseline RH % | Baseline CO₂ ppm |
|---|---:|---:|---:|
| `classroom_a` | 23.3–23.7 | 50.5–51.5 | 768–792 |
| `lab_b` | 24.5–24.9 | 46.5–47.5 | 638–662 |
| `office_c` | 22.0–22.4 | 44.5–45.5 | 538–562 |

These normal fan-off bands reflect higher classroom occupancy, warmer lab equipment and a quieter office. The stable device ID appends `_node` to the room ID. Output bounds are 0–50 °C, 0–100% RH and 0–3000 ppm. Temperature and RH round to tenths, CO₂ to whole ppm. The model moves exponentially toward the current target with a 15-second time constant and small deterministic variation. Ventilation lowers the target by 2 °C and 240 ppm.

Set `SIMULATOR_INTERVAL` and `SIMULATOR_SCENARIO` in the shell or local Compose environment, then run `docker compose up -d --build simulator`. Restarting the simulator restarts the scenario clock.

| Scenario | Environmental target |
|---|---|
| `normal` | Room baseline with bounded variation |
| `high_co2` | Classroom targets 1100, 1550, 1200 and 950 ppm for 100 seconds each, then returns to baseline |
| `high_temperature` | Lab targets 32 °C for 120 seconds, then returns to baseline |
| `high_humidity` | Office targets 70% RH for 120 seconds, then returns to baseline |

The simulator uses the existing authenticated account and publishes device telemetry and state at QoS 1 without retention. It subscribes to device commands with a clean session and resubscribes on reconnect. Periodic, startup and reconnect state messages carry a null command ID. Correlatable rejects report the actual fan state and reason. Malformed messages without a usable ID are logged and dropped.

Compose readiness follows acknowledgment of the command subscription. A command may be issued up to two seconds ahead of the simulator clock, with strict expiry and supersession checks.

The `simulator_state` volume holds each fan state, latest applied command timestamp and unexpired applied IDs. An identical retry of the current command can receive a fresh applied report without changing the state. Expired and superseded commands are rejected. Successful state changes are written atomically before feedback. The pinned Paho MQTT wheel comes from PyPI and contains its upstream license metadata.

```sh
docker compose up -d --build --wait
docker compose exec -T simulator python -m unittest -v test_model
bun tests/simulator.ts
```

Run the integration probe with the normal scenario in a Batch 2 test stack. It sets the classroom fan ON, replaces the simulator container to check the volume, then sets that fan OFF.
