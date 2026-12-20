import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

const compose = (...args: string[]) => execFileSync("docker", ["compose", ...args], { timeout: 60000, encoding: "utf8" });
const room = "classroom_a";
const base = (values: object) => ({ schema_version: 1, room_id: room, device_id: room + "_node",
  message_id: randomUUID(), timestamp: new Date().toISOString(), values });
const login = (role: "backend" | "simulator") => `-u ${role} -P "$MQTT_${role.toUpperCase()}_PASSWORD"`;
function publish(role: "backend" | "simulator", path: string, body: string) {
  compose("exec", "-T", "broker", "sh", "-c",
    `exec mosquitto_pub ${login(role)} -q 1 -t "$1" -m "$2"`, "probe", `smartenv/${path}`, body);
}

async function observe(action: () => void, inspect: (rows: any[]) => void, wait = 9) {
  const listener = Bun.spawn(["docker", "compose", "exec", "-T", "broker", "sh", "-c",
    `exec mosquitto_sub ${login("backend")} -q 1 -W ${wait} -t 'smartenv/platform/+/telemetry' -t 'smartenv/platform/+/state' -F '%t %q %r %p'`],
  { stdout: "pipe", stderr: "pipe" });
  const output = new Response(listener.stdout).text();
  await Bun.sleep(1200);
  action();
  const rows = (await output).trim().split("\n").filter(Boolean).map(line => {
    const [topic, qos, retain] = line.split(" ", 3);
    assert.equal(qos + retain, "10");
    return { topic, ...JSON.parse(line.slice(topic.length + 5)) };
  });
  await listener.exited;
  inspect(rows);
}

function command(ventilation: string, expiry: number) {
  return { ...base({ ventilation }), expires_at: new Date(Date.now() + expiry).toISOString() };
}

const valid = base({ temperature_c: 30.36, humidity_pct: 52.14, co2_ppm: 1550 });
const invalid = base({ temperature_c: 25, humidity_pct: 101, co2_ppm: 800 });
const missing = base({ humidity_pct: 52, co2_ppm: 800 });
const unknown = { ...valid, message_id: randomUUID(), room_id: "unknown", device_id: "unknown_node" };
const expired = command("OFF", -1000);
let on: ReturnType<typeof command>;
await observe(() => {
  const device = `device/${room}/telemetry`;
  publish("simulator", device, "{malformed");
  publish("simulator", device, JSON.stringify(invalid));
  publish("simulator", device, JSON.stringify(missing));
  publish("simulator", "device/unknown/telemetry", JSON.stringify(unknown));
  publish("simulator", device, JSON.stringify(valid));
  publish("simulator", device, JSON.stringify(valid));
  publish("backend", `platform/${room}/command`, JSON.stringify(expired));
  on = command("ON", 5000);
  publish("backend", `platform/${room}/command`, JSON.stringify(on));
}, rows => {
  const match = rows.filter(row => row.message_id === valid.message_id);
  assert.equal(match.length, 1);
  assert.equal(match[0].topic, `smartenv/platform/${room}/telemetry`);
  assert.equal(match[0].timestamp, valid.timestamp);
  assert.deepEqual(match[0].values, { temperature_c: 30.4, humidity_pct: 52.1, co2_ppm: 1550 });
  const invalidIds = new Set([invalid.message_id, missing.message_id, unknown.message_id]);
  assert.ok(!rows.some(row => invalidIds.has(row.message_id) || row.command_id === expired.message_id));
  const actual = rows.find(row => row.command_id === on.message_id);
  assert.equal(actual?.topic, `smartenv/platform/${room}/state`);
  assert.equal(actual?.result, "applied");
  assert.equal(actual?.values.ventilation, "ON");
}, 14);
console.log("PASS normalized abnormal telemetry, filtered duplicates and invalid inputs, rejected expiry, actual ON feedback");

const gateway = compose("ps", "-q", "gateway").trim();
assert.ok(gateway);
compose("restart", "broker");
compose("up", "-d", "--wait", "broker");
assert.equal(compose("ps", "-q", "gateway").trim(), gateway);
await Bun.sleep(2500);
let off: ReturnType<typeof command>;
await observe(() => {
  off = command("OFF", 5000);
  publish("backend", `platform/${room}/command`, JSON.stringify(off));
}, rows => {
  const telemetry = new Set(rows.filter(row => row.topic.endsWith("/telemetry")).map(row => row.room_id));
  assert.deepEqual(telemetry, new Set([room, "lab_b", "office_c"]));
  const actual = rows.find(row => row.command_id === off.message_id);
  assert.equal(actual?.result, "applied");
  assert.equal(actual?.values.ventilation, "OFF");
});
console.log("PASS same gateway container recovered all three telemetry streams and command/feedback after broker restart");
