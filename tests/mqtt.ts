import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";

// Only the container expands password variables. No credentials travel in host arguments.
const clients = {
  simulator: '"$MQTT_SIMULATOR_PASSWORD"',
  gateway: '"$MQTT_GATEWAY_PASSWORD"',
  backend: '"$MQTT_BACKEND_PASSWORD"',
  anonymous: "",
  invalid: "intentionally-invalid",
} as const;
type Account = keyof typeof clients;

function mqtt(tool: "pub" | "sub", account: Account, args: string[]) {
  const username = account === "invalid" ? "gateway" : account;
  const auth = account === "anonymous" ? "" : `-u ${username} -P ${clients[account]}`;
  const child = spawn("docker", ["compose", "exec", "-T", "broker", "sh", "-c",
    `exec mosquitto_${tool} -V 5 -q 1 ${auth} "$@"`, "client", ...args],
    { timeout: 20000 });
  let output = "";
  child.stdin.end();
  child.stdout.on("data", chunk => output += chunk);
  child.stderr.on("data", chunk => output += chunk);
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", code => resolve({ code, output: output.trim() }));
  });
}

const routes = [
  ["device", "classroom_a", "telemetry", "simulator", "gateway"],
  ["platform", "classroom_a", "telemetry", "gateway", "backend"],
  ["platform", "lab_b", "command", "backend", "gateway"],
  ["device", "lab_b", "command", "gateway", "simulator"],
  ["device", "office_c", "state", "simulator", "gateway"],
  ["platform", "office_c", "state", "gateway", "backend"],
] as const;

for (const [side, room, kind, writer, reader] of routes) {
  const topic = `smartenv/${side}/${room}/${kind}`;
  const body = JSON.stringify({
    schema_version: 1, message_id: randomUUID(), room_id: room, device_id: room + "_node",
    timestamp: new Date().toISOString(),
    ...(kind === "command" && { expires_at: new Date(Date.now() + 5000).toISOString() }),
    ...(kind === "state" && { result: "reported", command_id: null }),
    values: kind === "telemetry" ? { temperature_c: 27.4, humidity_pct: 52.1, co2_ppm: 1100 }
      : { ventilation: "OFF" },
  });
  const receive = mqtt("sub", reader, ["-t", topic, "-C", "1", "-W", "8", "-F", "%t %q %r %p"]);
  // Repeating the same message ID accommodates subscriber startup on slower hosts.
  const sent = await mqtt("pub", writer, ["-t", topic, "-m", body, "--repeat", "5", "--repeat-delay", "0.3"]);
  assert.equal(sent.code, 0, sent.output);
  const received = await receive;
  assert.equal(received.code, 0, received.output);
  assert.equal(received.output, `${topic} 1 0 ${body}`);
  console.log(`PASS ${writer} → ${reader} ${topic} (QoS 1, retain 0, exact payload)`);
}

const command = "smartenv/platform/lab_b/command";
for (const account of ["anonymous", "invalid"] as const) {
  for (const tool of ["sub", "pub"] as const) {
    const result = await mqtt(tool, account, ["-t", command, ...(tool === "pub" ? ["-n"] : ["-W", "3"])]);
    assert.notEqual(result.code, 0);
    assert.match(result.output, /not authori[sz]ed|bad user name or password/i);
    console.log(`PASS ${account} ${tool} refused`);
  }
}
const denied = await mqtt("pub", "simulator", ["-t", command, "-n", "-d"]);
assert.match(denied.output, /not authori[sz]ed|RC:135/i);
console.log("PASS simulator publish to platform command denied");

// An authorized gateway observes the same publication the simulator must never see.
const watch = (account: Account) => mqtt("sub", account, ["-t", command, "-C", "1", "-W", "6"]);
const forbidden = watch("simulator");
const control = watch("gateway");
const marker = randomUUID();
const publish = await mqtt("pub", "backend", ["-t", command, "-m", marker, "--repeat", "8", "--repeat-delay", "0.4"]);
assert.equal(publish.code, 0);
assert.equal((await control).output, marker);
const filtered = await forbidden;
assert.match(filtered.output, /timed out|not authori[sz]ed/i);
assert.ok(!filtered.output.includes(marker));
console.log("PASS simulator read blocked while authorized gateway received the same publication");
