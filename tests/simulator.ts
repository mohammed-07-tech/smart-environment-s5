import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const compose = (...args: string[]) => execFileSync("docker", ["compose", ...args], { timeout: 60000 });
const credentials = '-u gateway -P "$MQTT_GATEWAY_PASSWORD"';
const stream = spawn("docker", ["compose", "exec", "-T", "broker", "sh", "-c",
  `exec mosquitto_sub ${credentials} -q 1 -W 40 -t 'smartenv/device/+/telemetry' -t 'smartenv/device/+/state' -F '%t %q %r %p'`]);
const records: any[] = [];
const lines = new TextDecoder();
let pending = "";
stream.stdout.on("data", bytes => {
  pending += lines.decode(bytes, { stream: true });
  const complete = pending.split("\n");
  pending = complete.pop()!;
  for (const line of complete) {
    const match = line.match(/^(\S+) (\d) (\d) (.+)$/);
    if (match) records.push({ topic: match[1], qos: match[2], retain: match[3], ...JSON.parse(match[4]) });
  }
});
async function wait(predicate: (row: any) => boolean, start = 0) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const row = records.slice(start).find(predicate);
    if (row) return row;
    await Bun.sleep(100);
  }
  assert.fail("Timed out waiting for simulator message");
}
const room = "classroom_a";
function command(fan: string, expired = false) {
  const now = Date.now();
  return { schema_version: 1, room_id: room, device_id: room + "_node", message_id: randomUUID(),
    timestamp: new Date(now - (expired ? 10000 : 0)).toISOString(),
    expires_at: new Date(now + (expired ? -5000 : 5000)).toISOString(), values: { ventilation: fan } };
}
function send(payload: string) {
  compose("exec", "-T", "broker", "sh", "-c",
    `exec mosquitto_pub ${credentials} -q 1 -t smartenv/device/classroom_a/command -m "$1"`, "probe", payload);
}
async function feedback(data: ReturnType<typeof command>, result: string, fan: string, reason?: string) {
  const start = records.length;
  send(JSON.stringify(data));
  const row = await wait(row => row.command_id === data.message_id, start);
  assert.equal(row.result, result);
  assert.equal(row.values.ventilation, fan);
  if (reason) assert.equal(row.reason, reason);
}
try {
  for (const name of [room, "lab_b", "office_c"]) {
    const row = await wait(row => row.topic === `smartenv/device/${name}/telemetry`);
    assert.equal(row.device_id, name + "_node");
    assert.equal(row.schema_version, 1);
    assert.match(row.timestamp, /Z$/);
    assert.equal(row.qos + row.retain, "10");
    assert.ok(Number.isInteger(row.values.co2_ppm));
    assert.ok(row.values.temperature_c >= 20 && row.values.temperature_c < 26);
    assert.ok(row.values.humidity_pct > 35 && row.values.humidity_pct < 65);
  }
  send("{bad json");
  await feedback(command("invalid"), "rejected",
    (await wait(row => row.room_id === room && row.result === "reported")).values.ventilation);
  const on = command("ON");
  await feedback(on, "applied", "ON");
  await feedback(on, "applied", "ON");
  await feedback(command("OFF", true), "rejected", "ON", "expired");
  const start = records.length;
  compose("up", "-d", "--no-deps", "--force-recreate", "simulator");
  await wait(row => row.room_id === room && row.result === "reported" && row.values.ventilation === "ON", start);
  await feedback(command("OFF"), "applied", "OFF");
  console.log("PASS three live telemetry streams, malformed and invalid commands, ON, duplicate, expiry, persisted ON after replacement, OFF");
} finally {
  stream.kill();
  stream.stdout.destroy();
  stream.stderr.destroy();
  stream.stdin.destroy();
}
