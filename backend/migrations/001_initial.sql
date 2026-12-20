CREATE TABLE users (username text PRIMARY KEY, password_hash text NOT NULL);
CREATE TABLE sessions (
    token_hash text PRIMARY KEY, username text NOT NULL REFERENCES users,
    csrf text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE rooms (id text PRIMARY KEY, name text NOT NULL, profile text NOT NULL);
INSERT INTO rooms VALUES ('classroom_a','Classroom A','occupancy'),
    ('lab_b','Computer Laboratory B','equipment heat'), ('office_c','Office C','low occupancy');
CREATE TABLE thresholds (room_id text PRIMARY KEY REFERENCES rooms, limits jsonb NOT NULL);
INSERT INTO thresholds SELECT id, '{"temp_recovery":25,"temp_attention":26,"temp_critical":30,
    "co2_recovery":900,"co2_attention":1000,"co2_critical":1500,
    "rh_critical_low":25,"rh_attention_low":35,"rh_attention_high":65,"rh_critical_high":75}' FROM rooms;
CREATE TABLE control_settings (
    room_id text PRIMARY KEY REFERENCES rooms,
    mode text NOT NULL DEFAULT 'AUTO' CHECK (mode IN ('AUTO','MANUAL')),
    target text CHECK (target IN ('ON','OFF'))
);
INSERT INTO control_settings (room_id) SELECT id FROM rooms;
CREATE TABLE measurements (
    message_id uuid PRIMARY KEY, room_id text NOT NULL REFERENCES rooms,
    device_id text NOT NULL, timestamp timestamptz NOT NULL, received_at timestamptz NOT NULL,
    temperature_c numeric NOT NULL CHECK (temperature_c BETWEEN 0 AND 50),
    humidity_pct numeric NOT NULL CHECK (humidity_pct BETWEEN 0 AND 100),
    co2_ppm integer NOT NULL CHECK (co2_ppm BETWEEN 0 AND 3000)
);
CREATE INDEX measurements_history ON measurements (room_id,timestamp DESC,message_id DESC);
CREATE TABLE alerts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, room_id text NOT NULL REFERENCES rooms,
    severity text NOT NULL CHECK (severity IN ('Attention','Critical')),
    indicators jsonb NOT NULL, opened_at timestamptz NOT NULL, resolved_at timestamptz
);
CREATE UNIQUE INDEX one_active_alert ON alerts (room_id) WHERE resolved_at IS NULL;
CREATE INDEX alerts_history ON alerts (room_id,opened_at DESC);
CREATE TABLE alert_transitions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, alert_id bigint NOT NULL REFERENCES alerts,
    timestamp timestamptz NOT NULL, severity text NOT NULL CHECK (severity IN ('Normal','Attention','Critical')),
    indicators jsonb NOT NULL
);
CREATE INDEX alert_transition_history ON alert_transitions (alert_id,timestamp DESC);
CREATE TABLE commands (
    id uuid PRIMARY KEY, room_id text NOT NULL REFERENCES rooms,
    requested text NOT NULL CHECK (requested IN ('ON','OFF')),
    issued_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, deadline timestamptz NOT NULL,
    sent_at timestamptz, outcome text NOT NULL CHECK (outcome IN
        ('pending','confirmed','rejected','expired','unconfirmed','superseded')),
    feedback_at timestamptz, feedback_result text, feedback_reason text
);
CREATE INDEX commands_history ON commands (room_id,issued_at DESC);
CREATE UNIQUE INDEX one_pending_command ON commands (room_id) WHERE outcome='pending';
CREATE TABLE actuator_states (
    message_id uuid PRIMARY KEY, room_id text NOT NULL REFERENCES rooms,
    device_id text NOT NULL, timestamp timestamptz NOT NULL,
    actual text NOT NULL CHECK (actual IN ('ON','OFF')), command_id uuid,
    result text NOT NULL CHECK (result IN ('reported','applied','rejected')), reason text
);
CREATE INDEX actuator_history ON actuator_states (room_id,timestamp DESC,message_id DESC);
