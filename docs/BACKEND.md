# Backend and persistent data

FastAPI listens on the private Compose network. Nginx forwards `http://127.0.0.1:8080/api/` to it on the same origin as the dashboard. The approved gateway and simulator retain their separate MQTT accounts. The backend publishes platform commands only and receives platform telemetry and state at QoS 1.

## PostgreSQL schema

| Table | Stored data and constraints |
|---|---|
| `rooms`, `thresholds`, `control_settings` | Stable room IDs, one set of validated limits and one mode/target per room |
| `measurements` | Unique MQTT UUID, device and room, origin/arrival timestamps, °C, RH %, simulated CO₂ ppm |
| `alerts`, `alert_transitions` | One open alert per room, contributors, severity changes and Normal resolution |
| `commands` | Requested state, issue/expiry/confirmation deadlines, send time, outcome and correlated feedback |
| `actuator_states` | Unique report UUID, actual state, originating device and time, result and optional command UUID |
| `users`, `sessions` | Salted scrypt password hash, hashed opaque session identifiers, CSRF token and expiry |

The backend applies numbered SQL migrations transactionally under a PostgreSQL advisory lock. Room mutation transactions lock the room row. Primary keys deduplicate MQTT retries across restarts. Older valid measurements remain queryable in history. Current readings and actual reports are ordered by origin time, with UUID as the deterministic tie-breaker. Room/time indexes support history and comparison.

The backend uses the approved boundary rules and stores severity transitions without opening additional alerts for the same room. AUTO uses written setpoints and hysteresis. Three missed sampling intervals make a room stale based on the earlier of origin and receipt. A stale room cannot trigger a new AUTO decision. The persisted command row acts as an outbound queue. It records pending, confirmed, rejected, expired, unconfirmed or superseded. A late report can update actual state and record feedback while preserving a terminal timeout. An outage can lose MQTT traffic. Unsent commands expire and the MQTT client does not replay its previous session's queued packets.

## API

| Method and path | Request or response |
|---|---|
| `GET /api/health` | Storage readiness |
| `POST /api/login` | JSON username and password, sets session cookie and returns CSRF token |
| `GET /api/session`, `POST /api/logout` | Inspect or invalidate the authenticated session |
| `GET /api/rooms` | Current reading, stale flag, severity, actual report, latest command, mode and thresholds |
| `GET /api/history/{kind}` | `measurements`, `alerts`, `alert-transitions`, `states`, or `commands` |
| `GET /api/statistics` | Sample count and min/avg/max for each indicator, with null aggregates for empty rooms |
| `PUT /api/rooms/{room}/thresholds` | Replace the room threshold object from `GET /api/rooms`, then re-evaluate the latest stored reading. AUTO requires a fresh reading. |
| `PUT /api/rooms/{room}/ventilation` | JSON such as `{"target":"ON"}` or `{"target":"AUTO"}` |

History and statistics accept optional `room`, inclusive `from`, and exclusive `to` filters. Use timezone-aware ISO 8601 timestamps. History accepts `limit` (1–1000) and `offset`. Protected calls require the operator cookie. Writes and logout also require the `X-CSRF-Token` header. The cookie is HttpOnly and SameSite Strict with an eight-hour server-side expiry. Local loopback uses HTTP. Enable Secure cookies with `SESSION_SECURE=1` in a TLS deployment.

Set `OPERATOR_PASSWORD` in the ignored `.env` before starting a fresh installation. The `operator` account is seeded once. The initial password must be at least 16 characters. The offline backend image build uses the included Linux x86-64 wheels and the existing digest-pinned Python image.

## Reproduction

```sh
docker compose up -d --build --wait
docker compose exec -T backend python -m unittest -v test_rules
bun tests/backend.ts --scenarios
```

Run the integration test on the local academic stack with default limits and a working normal simulator. It temporarily changes the classroom limits and mode, restarts the backend, stops/restarts the simulator, and restores normal settings. It writes real test history. To avoid the previous Windows Docker CLI allocation failure, set `$env:GOMAXPROCS='2'` and `$env:GOGC='30'` in PowerShell before running it.
