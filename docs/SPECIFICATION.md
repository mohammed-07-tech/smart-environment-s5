# Smart Environment — approved project specification

Baseline approved 14 December 2026. The official assignment is included at [Projet_Cloud_IoT_S5.pdf](Projet_Cloud_IoT_S5.pdf). This file consolidates the approved decisions from Phases 1 and 2; implementation choices still open are resolved in the relevant batch. The official brief takes precedence if a conflict is discovered. The live backlog is https://docs.google.com/spreadsheets/d/1YhRYsCHVEABlXjm3Pqu7zbxWKqY7hs89G4VIkaKJD1I/edit.

## Scope and acceptance

### P1-02 — Define objective and scope

APPROVED 2026-12-09. OBJECTIVE: Local Docker Compose IoT platform monitoring Classroom A, Laboratory B and Office C with temperature, humidity, simulated CO₂, virtual ventilation, threshold states, alerts, automatic regulation, persistent history, secure authenticated access, edge gateway, bidirectional commands and device-reported status. SCOPE: All mandatory professor requirements plus three committed enhancements: room comparison/statistics, editable thresholds and manual ventilation with return to automatic mode. OUT OF SCOPE: physical hardware, paid cloud, standalone mobile app, ML predictions, multi-building and complex role management. Exact tools/database/protocol decided in Phase 2. User explicitly approved rooms, indicator, actuation and enhancements.

### P1-03 — Identify users and needs

APPROVED 2026-12-09 by project owner. Primary actor: one authenticated building operator (gestionnaire/exploitant); needs room monitoring, current/history/alerts, actual actuator status, comparison statistics, threshold management, manual ON/OFF and AUTO mode. Indirect beneficiaries: students, instructors and staff occupying rooms; benefit from automatic environmental regulation; no direct app account. Technical stakeholders: project team and professor; need reproducible docker compose deployment, simulated scenarios, evidence and documentation. No complex multi-role account model. Scope follows earlier proposed roles; professor PDF does not prescribe the roles.

### P1-04 — Define monitored spaces

APPROVED — P1-04. Room 1 Classroom A, ID classroom_a: high/changing occupancy, typically CO₂ accumulation during lessons. Room 2 Computer Laboratory B, ID lab_b: moderate occupancy, equipment heat increases temperature. Room 3 Office C, ID office_c: low occupancy, comparatively stable baseline. Each room has measurements for temperature, relative humidity and simulated CO₂ and one independent virtual ventilation actuator. The rooms have distinct profiles and IDs; exact simulation values and alarm thresholds deferred to P1-05 and P1-07. User explicitly approved on 2026-12-09.

### P1-05 — Define sensors and measurements

P1-05 APPROVED 2026-12-09. Professor PDF subject 1: temperature and humidity plus one third indicator (team chose simulated CO₂). Approved design: all 3 rooms produce temperature °C (1 decimal), relative humidity % (1 decimal), CO₂ ppm (integer); 3 channels per room, 9 channels total. Sample once every 5 seconds (configurable); include stable room/device identifier, ISO 8601 timestamp and JSON values. Room profile differences: classroom higher CO₂ during occupancy, lab temperature influenced by equipment, office stable/low occupancy. Simulate gradual variation, controllable high-CO₂ / high-temperature anomaly and return-to-normal, not arbitrary independent random values. Numerical baseline ranges and normal/attention/critical thresholds will be defined/justified in P1-07 and Phase 3; no medical/regulatory threshold implied. SOURCE: https://drive.google.com/file/d/1XM8L9XoRGACNIjK0taPQuElyEwV3tCbv/view.

### P1-06 — Define actuators and actions

APPROVED 2026-12-09. Each room has independent virtual ventilation. AUTO turns ON at either temperature or CO₂ trigger and OFF below both recovery limits. Humidity is monitored only. Authenticated operator may manually set ON/OFF per room until AUTO is restored, which immediately evaluates latest valid readings. Display requested and device-reported state separately; missing confirmation remains unconfirmed.

### P1-07 — Define states and thresholds

Approved 2026-12-09. Agreed simulation defaults, identical initially across rooms and editable per room. Temperature Attention ≥26 °C, Critical ≥30 °C, fan recovery <25 °C. CO₂ Attention ≥1000 ppm, Critical ≥1500 ppm, fan recovery <900 ppm. Humidity Attention outside 35–65% RH, Critical outside 25–75% RH; monitoring and alerts only. Critical takes precedence; otherwise Attention if any indicator is in Attention, else Normal. Alert once on entering Attention or Critical or changing severity; resolve at Normal. AUTO turns fan on at either ventilation trigger (Attention) and off below both recovery limits; otherwise retain current state. Validate threshold ordering before saving, then re-evaluate latest valid readings and alerts immediately; regulate only in AUTO. Preserve historical events. Defaults chosen for repeatable classroom demos and room comparison.

### P1-08 — Define alert scenarios

Approved 2026-12-09. Tests with all unmentioned indicators Normal. Classroom A CO₂ 1100 → 1550 → 1200 → 950 ppm: open Attention, escalate to Critical, downgrade to Attention, resolve. In AUTO fan remains ON at 950 until CO₂ <900 and temperature <25. Lab B at 30 °C: Critical, heat alert. Office C at 70% RH: Attention; humidity alone does not start ventilation. One active alert per room; show room, severity, contributing measurements, units, crossed limits and timestamp. Update the same alert and retain transition history; resolve only when all indicators are Normal.

## Functional and non-functional requirements

### P1-09 — Write functional requirements

APPROVED 2026-12-09. 13 functional requirements.
FR-01 Access: signed-out users cannot read protected room data or issue commands. A signed-in operator can do both.
FR-02 Measurements: each approved room sends timestamped JSON via the edge gateway with its device ID and temperature, humidity and CO₂ at the configured interval (5 s by default). The gateway performs documented local preprocessing (e.g., validation/filtering or normalization) and relays commands to devices.
FR-03 Monitoring: display each room’s latest readings, units, timestamp and highest indicator severity using P1-07.
FR-04 Alerts: replay P1-08; maintain one active alert per affected room, record transitions and resolve when all indicators are Normal.
FR-05 AUTO ventilation: start the room fan at either temperature or CO₂ trigger and stop below both recovery limits. Humidity alone cannot trigger ventilation.
FR-06 Command feedback: show requested and device-reported states separately. If confirmation is missing, show the request as unconfirmed and flag a timeout after a configurable waiting period.
FR-07 History: after a service restart, retrieve previously stored readings, alert transitions, issued commands (including outcome) and reported fan states by room and time; display time-series charts for the three indicators.
Committed enhancements
FR-08 Compare rooms: for one selected period, show each room’s min, mean and max per indicator. A room with no samples shows no data.
FR-09 Edit limits: reject invalid threshold ordering; after a valid edit, immediately recompute the selected room’s severity and alert, and regulate in AUTO. Preserve history.
FR-10 Manual override: ON/OFF applies only to the selected room and persists until AUTO is restored. Returning to AUTO immediately evaluates the latest valid readings.
FR-11 Connectivity: after three missed sampling intervals, display the device as stale/offline and show its last update time and last known readings as stale. Restore live status on valid telemetry.
FR-12 Validation: reject malformed JSON, unknown device IDs, missing required fields and invalid measurement values, log errors, and keep processing valid data from other devices.
FR-13 Simulation: provide repeatable normal, high CO₂, high temperature and abnormal humidity scenarios to demonstrate P1-08. Demonstrate simulated degradation, receipt, alert, automatic command, actuator state feedback, gradual recovery and recorded events.

### P1-10 — Write non-functional requirements

APPROVED 2026-12-09 — non-functional requirements (local academic simulator)
NFR-01 Performance: at default 5-second sampling for 3 rooms (9 measurement channels), process and display valid latest readings within 5 seconds of receipt during normal local operation; target fan command feedback within 5 seconds or show unconfirmed/timeout.
NFR-02 Reliability: demonstrate malformed-message rejection, lost telemetry after 3 sample intervals and recovery on valid telemetry; stale data visibly flagged and not used to generate new automatic decisions. Errors in one room must not stop other rooms.
NFR-03 Persistence: preserve measurement history, alert events, issued commands and outcomes, confirmed actuator state, operator threshold configuration and operating mode through service restart using persistent storage; verify by restarting services and checking records.
NFR-04 Security: enforce authenticated access on backend protected endpoints and command/threshold APIs; keep credentials in .env excluded from version control; store operator passwords as hashes where stored by app, and avoid exposing broker/database ports unless required by the chosen architecture. Configure authenticated access for broker/service interfaces where applicable; no anonymous access to exposed application or IoT interfaces.
NFR-05 Deployability: reproduce all services on Docker-capable Windows/Linux with documented prerequisites and docker compose up; provide .env.example without real secrets, build instructions and documented local dashboard URL.
NFR-06 Maintainability: separate simulator, gateway, broker, backend/storage and dashboard responsibilities; centralized sampling/threshold configuration, readable code, meaningful logs and documented interfaces.
NFR-07 Usability: readable dashboard with units, timestamps, room names, distinct text-labelled severity and connectivity states, clear AUTO/MANUAL controls and feedback; verify the operator can monitor, compare and control a room on a desktop browser.
NFR-08 Testability: provide repeatable tests for normal/attention/critical transitions, recovery, command confirmation, invalid messages, offline recovery, persistence and access control. Record results for final report.
Targets are approved acceptance criteria for the local 3-room simulator. Detailed stack/configuration to be chosen in Phase 2.

## Approved architecture and stack

```mermaid
flowchart TD
    S["Python simulator: three rooms"] <-->|"MQTT"| M["Mosquitto broker"]
    G["Python edge gateway"] <-->|"MQTT"| M
    M <-->|"MQTT"| B["FastAPI backend"]
    B <-->|"SQL"| D[("PostgreSQL")]
    B <-->|"Protected REST API"| W["Nginx + HTML/CSS/JS/Chart.js"]
    W <-->|"Browser"| U["Operator"]
```

All device measurements, commands and state feedback go through the same broker and gateway using separate device and platform topic namespaces. The backend alone owns room severity, alerts and AUTO/MANUAL decisions. The gateway validates, normalizes, filters and routes. The simulator executes commands and reports actual state. Database access is backend-owned.

### P2-03 — Define MQTT topics

P2-03 APPROVED 2026-12-09 — MQTT topic convention.
Topic structure: smartenv/{side}/{room_id}/{message_type}; all lowercase ASCII, room IDs classroom_a, lab_b, office_c. side=device for simulator↔gateway; side=platform for gateway↔backend. Topic room must match payload room/device identity. + subscription wildcard selects one room level; publishers always specify actual room IDs.
TOPIC | PUBLISHER | SUBSCRIBER
smartenv/device/+/telemetry | simulator | gateway
smartenv/platform/+/telemetry | gateway | backend
smartenv/platform/+/command | backend | gateway
smartenv/device/+/command | gateway | simulator
smartenv/device/+/state | simulator | gateway
smartenv/platform/+/state | gateway | backend
Examples: smartenv/device/classroom_a/telemetry, smartenv/platform/classroom_a/command, smartenv/device/classroom_a/command, smartenv/device/classroom_a/state.
All six message streams QoS 1 (at least once), retain=false. Deduplicate telemetry using stable message ID and commands/feedback via command ID; actuator operations set absolute ON/OFF, never toggle. Feedback acknowledges applicable command ID and reports actual state; simulator also reports state on startup/reconnect and periodically. Backend stores history/latest confirmed state. Non-retained commands and clean sessions prevent replay of stale retained/queued commands; do not promise message delivery while disconnected. On timeout flag unconfirmed; on reconnect re-establish subscriptions and resume telemetry; use latest valid data for fresh AUTO decisions. Payload timestamp/IDs, command expiry and validation in P2-04.
Stable unique MQTT client IDs for one shared simulator instance (smartenv-simulator), gateway (smartenv-gateway), backend (smartenv-backend); room identity in topic/payload. Use distinct authenticated accounts and least-privilege topic ACLs: simulator publish device telemetry/state and subscribe device command; gateway consume device telemetry/state + platform command, publish platform telemetry/state + device command; backend consume platform telemetry/state and publish platform command. No direct simulator/backend routes. Dashboard uses protected backend API; no MQTT credentials in browser. Broker credentials from .env, network/ACL details in P2-09. Project owner approved the topic structure and configuration.

### P2-04 — Define payload schema

P2-04 APPROVED 2026-12-14 — JSON payload schema v1. Every message is a UTF-8 JSON object with schema_version (integer 1), message_id (unique UUID string), room_id (classroom_a, lab_b, office_c), device_id (room_id + "_node", the logical simulated room device), timestamp (ISO 8601 UTC with Z; origin timestamp) and values (object). Room identity must agree with MQTT topic. Gateway preserves original message_id/timestamp when forwarding normalized content, may append gateway_received_at in UTC. All numeric values are finite JSON numbers, not strings. Units defined by field names. Invalid messages are logged and dropped.
TELEMETRY on device/platform telemetry: values.temperature_c (number, 1 decimal), values.humidity_pct (number, 0–100 inclusive, 1 decimal), values.co2_ppm (nonnegative integer). All required; temperature finite and within configurable simulator limits to be set Phase 3; CO₂ upper simulator bound also Phase 3. Backend deduplicates by message_id; rejects unknown identity, malformed JSON, unsupported version or bad values. Older valid readings may be archived but must not replace latest readings or trigger current regulation. 
Example:
{"schema_version":1,"message_id":"2f18aa00-02e7-4cd0-8d17-a90ba43e1801","room_id":"classroom_a","device_id":"classroom_a_node","timestamp":"2026-12-09T16:00:00Z","values":{"temperature_c":27.4,"humidity_pct":52.1,"co2_ppm":1100}}
COMMAND on platform/device command: same envelope; message_id is command ID, expires_at UTC (default 5s validity, configurable), values.ventilation ("ON" or "OFF"). Backend stores mode separately; command sets explicit target state. Reject expired/mismatched/invalid or superseded commands; deduplicate command IDs and do not reapply. Gateway relays identity and expiry unchanged.
Example:
{"schema_version":1,"message_id":"2f18aa00-02e7-4cd0-8d17-a90ba43e1802","room_id":"classroom_a","device_id":"classroom_a_node","timestamp":"2026-12-09T16:00:01Z","expires_at":"2026-12-09T16:00:06Z","values":{"ventilation":"ON"}}
STATE on device/platform state: same envelope; command_id equals command message_id for command feedback, null for startup/reconnect/periodic state; values.ventilation actual device state ("ON" or "OFF"); result ("applied","rejected","reported"), optional reason (required if rejected). Rejected commands report actual current state and reason; periodic reports use reported. Backend correlates command outcome, does not treat a periodic state as command acknowledgement, times out unanswered commands, preserves history, and uses newest actual report for current state. Duplicate or late messages cannot overwrite newer state.
Example:
{"schema_version":1,"message_id":"2f18aa00-02e7-4cd0-8d17-a90ba43e1803","room_id":"classroom_a","device_id":"classroom_a_node","timestamp":"2026-12-09T16:00:02Z","command_id":"2f18aa00-02e7-4cd0-8d17-a90ba43e1802","result":"applied","values":{"ventilation":"ON"}}
Tests: valid telemetry, missing fields/type errors, wrong room ID, invalid humidity/CO₂, duplicated telemetry/command, old timestamp, expired command, rejected feedback, missing feedback timeout, reconnect report. Exact simulator profile limits Phase 3; timestamps from local services (UTC), stale detection based on arrival of valid recent readings. Project owner approved all three schemas and validation rules.

### P2-05 — Design edge processing

P2-05 APPROVED 2026-12-14 — gateway processing and rule ownership.
1. Subscribe as smartenv-gateway to smartenv/device/+/telemetry, smartenv/device/+/state, smartenv/platform/+/command using approved QoS 1 and authenticated ACLs. Use explicit matching room ID when publishing.
2. TELEMETRY: parse JSON, check schema version, UUID, known room/device, topic/payload identity, UTC timestamp, required fields, finite numbers, humidity 0–100, CO₂ nonnegative integer, configurable simulator bounds (Phase 3). Normalize temperature and humidity to one decimal; preserve CO₂ integers, origin timestamp and message ID. Append gateway_received_at in UTC. Forward to smartenv/platform/{room_id}/telemetry. Keep a bounded in-memory cache of successfully forwarded telemetry IDs (proposed 60s TTL, max 1000 IDs) to suppress repeated QoS 1 copies; mark forwarded only after publishing succeeds/acknowledges. Backend still deduplicates persistently and handles out-of-order readings. Preserve legitimate anomalous readings for alerts and history; no smoothing or aggregation of valid samples.
3. COMMAND: validate origin/target room, allowed ON/OFF, ID and expiry; check expiry before relaying to smartenv/device/{room_id}/command, preserving all command fields. Log invalid/expired commands and drop. Do not generate a false actuator acknowledgement; backend times out if no actual reply. Allow valid command retries through; simulator checks expiry, duplicates and ordering, performs idempotent state set and returns actual state.
4. STATE: validate room identity, actual ON/OFF, timestamp, result and command_id consistency; forward to smartenv/platform/{room_id}/state with original ID/timestamp. Backend correlates confirmation/rejection with command; periodic reports update latest confirmed state; timeout and late feedback preserve history. Gateway does not invent or infer actual state.
5. Reliability: structured logs (timestamp, room, message type, message ID when available, error reason), no credentials in logs; isolate malformed messages and continue processing other rooms. On disconnect, reconnect/resubscribe; resume forwarding current valid data. Clean sessions; bounded transient queue, no stale command replay. Backend handles missing telemetry and pending command timeout. No persistence requirement on gateway; persistent truth resides in backend/database.
6. Rule ownership: backend revalidates messages and exclusively evaluates thresholds, severity, alerts, mode, stale detection and control decisions. Threshold edits/mode changes remain backend operations; gateway routes resulting messages. Simulator exclusively executes commands and reports actual fan state. Gateway filtering cannot suppress valid high readings.
Acceptance tests: valid normalized telemetry (e.g. classroom_a 27.36°C -> 27.4°C, RH 52.14 -> 52.1%, CO₂ 1100 unchanged); malformed JSON/unknown room/invalid humidity dropped with log; duplicate telemetry forwards once within cache window; legitimate alarm reading forwarded; correct room command/feedback routed unchanged; expired command dropped; reconnect restores subscriptions; backend remains responsible for state/alerts. Project owner approved gateway responsibilities and processing rules.

### P2-06 — Design persistence model

P2-06 APPROVED 2026-12-14 — logical persistence model. Eight approved entities: Users (operator account and password hash); Rooms (stable ID, name, profile); Measurements (room/device, message ID, timestamp, temperature °C, relative humidity %, CO₂ ppm); Thresholds (per-room configurable limits, recovery values); Actuator states (room, actual ventilation ON/OFF, timestamp and source; historical reports); Commands (room, unique command ID, requested ON/OFF, timestamps, timeout, confirmation/rejection outcome); Alerts (room, severity, crossed indicators, message, open/resolve times, transition history); Control settings (per-room AUTO/MANUAL mode and target state). Room ID relates all room-specific data. Persist readings, events, commands and settings through restart. Query measurement ranges by room and time; compute minimum, average and maximum for each indicator over same period, show no-data explicitly. Track one active alert per room and retain severity transitions. Exact SQL tables, keys, indexes, migrations and constraints finalized during implementation (P2-07 database choice and Phase 5).

### P2-07 — Select technology stack

P2-07 APPROVED 2026-12-14 — selected technology stack: Python + Paho MQTT for simulator and gateway; Eclipse Mosquitto MQTT broker; Python FastAPI backend and protected REST API; PostgreSQL relational database; HTML/CSS/JavaScript and Chart.js for dashboard; Nginx to serve web UI and proxy API; Docker Compose deployment. Rationale: Python/MQTT/Docker familiarity; FastAPI structured APIs and validation; PostgreSQL relational history, integrity and statistical queries; lightweight custom web dashboard; dedicated services support testing and academic demonstration. Free local stack; no physical devices or paid cloud. Select compatible pinned versions at implementation.

### P2-08 — Plan containers

P2-08 APPROVED 2026-12-14 — six Compose services: simulator (Python), broker (Mosquitto, MQTT internal 1883), gateway (Python), backend (FastAPI internal 8000), database (PostgreSQL internal 5432), dashboard (Nginx, container port 80 mapped to host 127.0.0.1:8080). Private Compose networking and service-name addressing; browser uses http://localhost:8080 with Nginx reverse-proxy to backend API. Only dashboard port published by default. Named volumes postgres_data (historical data/config) and simulator_state (actual actuator states and recent command-processing information). docker-compose.yml, .env and .env.example, health checks, readiness/startup dependencies, service restart/reconnection, logs via Compose. Start docker compose up --build -d; inspect docker compose ps. Exact Dockerfiles and healthchecks during implementation.

### P2-09 — Review security

P2-09 APPROVED 2026-12-14 — security design: single operator with securely hashed password, expiring login session and logout; enforce authentication on protected backend read/write APIs, CSRF protection for state-changing browser requests; separate authenticated MQTT accounts, disallow anonymous access and enforce P2-03 ACLs by service (simulator device telemetry/state pub and device command sub; gateway device telemetry/state and platform command sub, platform telemetry/state and device command pub; backend platform command pub and platform telemetry/state sub). Dashboard only uses protected API; no MQTT/DB creds in browser. PostgreSQL password-protected and internal backend access; private Docker network, publish dashboard on loopback only. Secrets in .env outside code and excluded from Git; .env.example placeholder variable names; avoid logging credentials. Phase 7 tests: unauthenticated API denial, failed login, unauthorized MQTT publication denied, invalid/expired messages, secret exclusion, logout invalidates access.

## Final acceptance and report

- All 13 functional requirements and 8 non-functional requirements must be demonstrated with real test evidence.
- `docker compose up` launches the complete local platform; the operator opens the protected dashboard at `http://localhost:8080`.
- Deliver complete organized source, README with prerequisites/setup/launch/tests, Compose/config files, architecture diagram, and an 8–12-page report excluding appendices. The report covers context and need, justified technical choices, data flows, message formats/conventions, storage, security, enhancements, screenshots, tests, challenges and improvement perspectives.
- Demonstrate controlled degradation, incoming readings, alert, automatic fan command, actual state feedback, recovery and stored history. Show room statistics, editable thresholds, manual controls and return to AUTO.
- Submission deadline in the brief: 20 December 2026; group of two or three students.

