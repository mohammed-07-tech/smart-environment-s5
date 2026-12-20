# Batch 6 release verification

The acceptance stacks used separate Compose projects and loopback ports 18080 and 18081. They have their own PostgreSQL and simulator volumes. All test writes went to those stacks. The normal dashboard port remains 8080, and the running review candidate is on [port 18081](http://127.0.0.1:18081/).

The `batch6-rc1` source snapshot is identified by [BATCH6_RC1.sha256](BATCH6_RC1.sha256). The manifest covers the executable source, dependencies, configuration and tests. The local credential file is excluded.

```mermaid
flowchart LR
  Simulator <-->|device MQTT| Broker
  Broker <-->|device and platform MQTT| Gateway
  Broker <-->|platform MQTT| Backend
  Backend <-->|SQL| PostgreSQL
  Dashboard <-->|HTTP API| Backend
  Browser <-->|loopback HTTP| Dashboard
```

The database and broker have private endpoints. The simulator and gateway report MQTT readiness after subscription acknowledgment. The dashboard checks its HTTP listener, and the backend checks API and storage readiness.

## Defects found during verification

| Finding | Correction and retest |
|---|---|
| The simulator failed to start on a fresh build because the `Room` constructor referenced an undefined parameter. | Restored the room-name parameter. Three simulator unit tests and the live three-room MQTT checks passed. |
| Docker showed exit 137 for the simulator and gateway during the first shutdown. | Both workers now handle SIGTERM and stop their MQTT clients. The final lifecycle probe asserts exit code 0 for all six services. |
| A Windows Docker clock adjustment made an OFF command look approximately 400 ms future-dated. The gateway dropped it and the backend recorded the missing feedback as unconfirmed. | Gateway validation, simulator validation and feedback correlation allow up to two seconds of issue-time skew. Expiry stays strict. New unit probes check an accepted one-second offset, a rejected three-second offset and expiry. |

## Reproduction

Run from the repository root with Docker Compose, Bun, Linux x86-64 containers, and the five project passwords configured in the ignored `.env`. To start a second fresh environment, use an unused project name beginning with `smart_environment_batch6_` and choose a free loopback port.

```powershell
$env:COMPOSE_PROJECT_NAME='smart_environment_batch6'
$env:DASHBOARD_PORT='18080'
$env:GOMAXPROCS='2'
$env:GOGC='30'
docker compose up -d --build --wait
bun install --frozen-lockfile
bun tests/release.ts

# Test clients control the simulator directly for these lower-layer checks.
docker compose stop backend
docker compose exec -T simulator python -m unittest -v test_model
docker compose exec -T gateway python -m unittest -v test_router
bun tests/mqtt.ts
bun tests/persistence.ts
bun tests/simulator.ts
bun tests/gateway.ts

docker compose up -d --wait
docker compose exec -T backend python -m unittest -v test_rules
bun tests/backend.ts --scenarios
bun tests/dashboard.ts
```

Run the commands in order and stop on the first failure. The PowerShell variables for Go reduce Windows Docker CLI memory pressure. The backend scenario suite starts the natural CO₂ and temperature scenarios and restores normal mode after recovery.

## Browser demonstration

```powershell
$env:CHROME_PATH='C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
$env:RELEASE_EVIDENCE='1'
New-Item -ItemType Directory -Force evidence-batch6 | Out-Null
bun tests/dashboard-browser.ts evidence-batch6
docker compose ps
```

The browser demonstration sends known readings through device MQTT topics to show exact Attention and Critical boundaries. The simulator still executes the actual commands. The run also checks the simulator's humidity scenario, browser offline and timeout indicators, and live recovery. It restores the simulator to its normal five-second mode. The Docker services capture displays the real `docker compose ps` result.

Use [the dashboard](http://127.0.0.1:18080/) for the isolated run. Each room has its own readings, command state and controls. The History, Alerts, Comparison and Thresholds sections are navigable from the sidebar.

## Requirements and acceptance observations

| Requirement | Expected | Observed |
|---|---|---|
| FR-01 | Protected reads and writes require sign-in. | The backend rejected unsigned reads and missing CSRF. Browser and dashboard tests exercised sign-in and sign-out. |
| FR-02 | Three timestamped device streams and a five-second default. | Gateway MQTT and lifecycle probes observed all room IDs and a 5,006 ms cadence on the fresh candidate. |
| FR-03 | Current reading, units, time and highest severity. | Chrome rendered all three cards. Controlled telemetry exercised the severity boundaries. |
| FR-04 | A single active alert with escalation, downgrade and resolution. | The live CO₂ ladder returned Attention, Critical, Attention and Normal on the same alert ID. |
| FR-05 | Either trigger starts AUTO ventilation; both recovery limits must be met. | Live CO₂ and temperature scenarios confirmed ON and recovery OFF. The controlled ladder held ON at 950 ppm. |
| FR-06 | Actual/requested separation and visible timeout. | Live commands confirmed by the simulator, a correlated rejection was retained, and the backend returned unconfirmed while actual state remained OFF. |
| FR-07 | History and latest confirmed state survive restart. | Reading, alert transition, command and actual report IDs survived backend restart. A measurement survived database restart and a separate UUID survived database container replacement. |
| FR-08 | Same-window room min/mean/max and explicit empty data. | The API passed arithmetic ordering and empty-window checks, and served-script integration rendered statistics for all three rooms. |
| FR-09 | Validate ordering, apply valid thresholds and retain history. | Invalid limits were rejected. A valid edit recomputed severity and commanded recovery immediately, and survived backend restart. |
| FR-10 | Manual ON/OFF and return to AUTO. | Dashboard controls received actual confirmations and restored AUTO. Backend integration held manual OFF during Critical and then restored automatic ON. |
| FR-11 | Stale after three missed intervals, fresh telemetry restores live. | The exact stale boundary passed unit tests. The browser displayed Offline and Stale after stopping the simulator, then all three rooms returned to Live. |
| FR-12 | Reject invalid inputs without interrupting valid rooms. | Live MQTT probes filtered malformed JSON, invalid humidity, missing fields and an unknown room topic. Valid abnormal telemetry and the three room streams continued. |
| FR-13 | Repeatable normal and abnormal simulation. | The simulator ran normal, high CO₂, high temperature and high humidity against the live stack. CO₂ and temperature drove confirmed ON and OFF. Humidity raised Attention while the fan stayed OFF, then returned to Normal. |
| NFR-01 | Display fresh telemetry within five seconds of receipt; aim for feedback within five seconds. | The final browser run rendered six fresh readings in 662–2,956 ms from backend receipt. The final integration rerun measured 231 ms for its first confirmed AUTO command. |
| NFR-02 | Recover from invalid messages and missed telemetry, with no AUTO decisions based on stale data. | Invalid input and stop/recovery probes passed. Restoring AUTO with stale data did not create a new command. |
| NFR-03 | Persist measurements, events, commands, actual state and settings. | History IDs, edited thresholds and MANUAL mode survived backend restart. The isolated database also passed restart and container replacement checks. |
| NFR-04 | Authentication and CSRF, ignored credentials, hashed operator password, private broker and storage. | Wrong credentials, missing CSRF, anonymous/invalid MQTT clients and cross-role access were denied. Verification found one salted operator hash and only a dashboard loopback publication. |
| NFR-05 | Fresh deployment on Docker-capable Windows/Linux. | Fresh named volumes and all six healthy containers passed on Windows Docker Desktop running Linux x86-64 containers. A separate native Linux Docker host remains unverified. |
| NFR-06 | Separate services, documented interfaces and configuration, helpful diagnostics. | Six-service and dependency checks passed. Malformed, expired and out-of-range inputs produced gateway diagnostics with scoped context. |
| NFR-07 | The operator can monitor, compare and control rooms. | Chrome checked the rendered dashboard at 1440, 768 and 390 px. Served-script integration confirmed comparison, threshold edit and ventilation controls against live services. |
| NFR-08 | Repeatable tests and actual results for the required operating and failure cases. | Eleven unit tests passed on the final images. Live regression commands cover MQTT authorization, persistence, simulator, gateway, backend and dashboard. |

## Compatibility limits

- Browser verification covers Chrome at desktop, tablet and mobile widths. Firefox and Safari are outside the tested browser matrix.
- The included offline Python wheels target Linux x86-64 containers. Docker Desktop was the execution host for this run.
- MQTT uses bounded transient queues and clean sessions. Telemetry can be missed during a broker outage. The dashboard displays stale data until a fresh sample arrives.
