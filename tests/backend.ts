import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const room = "classroom_a";
const origin = `http://127.0.0.1:${process.env.DASHBOARD_PORT || 8080}/api`;
const password = process.env.OPERATOR_PASSWORD;
assert.ok(password, "Load the existing OPERATOR_PASSWORD from the ignored .env");
let cookie = "";
let csrf = "";
function compose(args: string[], extra: Record<string, string> = {}) {
  // Keep the Compose environment scoped to the subprocess and suppress output containing test parameters.
  execFileSync("docker", ["compose", ...args], { env: { ...process.env, ...extra }, timeout: 90000, stdio: "pipe" });
}
async function call(path: string, method = "GET", data?: object, status = 200, token = csrf) {
  const response = await fetch(origin + path, { method, headers: {
    ...(cookie && { Cookie: cookie }), ...(token && { "X-CSRF-Token": token }),
    ...(data && { "Content-Type": "application/json" }),
  }, body: data && JSON.stringify(data), signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, status, `${method} ${path}`);
  if (path === "/login" && status === 200) cookie = response.headers.get("set-cookie")!.split(";")[0];
  return status === 204 ? null : response.json();
}
const current = async (key = room) => (await call("/rooms")).find((row: any) => row.id === key);
async function wait<T>(label: string, probe: () => Promise<T>, timeout = 22000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await Bun.sleep(400);
  }
  assert.fail("Timed out: " + label);
}
const setFan = (target: string) => call(`/rooms/${room}/ventilation`, "PUT", { target });
const history = (kind: string, key = room) => call(`/history/${kind}?room=${key}`);

function send(co2: number, temperature = 23, humidity = 50, at = Date.now()) {
  return { schema_version: 1, room_id: room, device_id: room + "_node", message_id: randomUUID(),
    timestamp: new Date(at).toISOString(), values: { temperature_c: temperature, humidity_pct: humidity, co2_ppm: co2 } };
}
function publish(...messages: ReturnType<typeof send>[]) {
  compose(["exec", "-T", "broker", "sh", "-c",
    'for payload do mosquitto_pub -u gateway -P "$MQTT_GATEWAY_PASSWORD" -q 1 -t smartenv/platform/classroom_a/telemetry -m "$payload" || exit; done',
    "probe", ...messages.map(message => JSON.stringify(message))]);
}
function runScenario(name: string, interval = "5") {
  compose(["up", "-d", "--no-deps", "simulator"], { SIMULATOR_SCENARIO: name, SIMULATOR_INTERVAL: interval });
}

await call("/rooms", "GET", undefined, 401);
await call("/login", "POST", { username: "operator", password: randomUUID() }, 401);
await Bun.sleep(600);
csrf = (await call("/login", "POST", { username: "operator", password })).csrf_token;
await call(`/rooms/${room}/ventilation`, "PUT", { target: "ON" }, 403, "");
const initial = await wait("normal room", async () => {
  const row = await current();
  return !row.stale && row.severity === "Normal" && row.actual?.actual === "OFF" && row;
});
const limits = initial.thresholds;
const since = new Date().toISOString();
try {
  // Keep the real actuator connected while controlled telemetry drives the exact threshold ladder.
  runScenario("normal", "60");
  await wait("simulator startup state", async () => {
    const state = (await current()).actual;
    return state && Date.parse(state.timestamp) >= Date.parse(since) && state.result === "reported";
  });
  await call(`/rooms/${room}/thresholds`, "PUT", { ...limits, co2_recovery: limits.co2_attention }, 422);
  const alarm = send(1100);
  publish(alarm, alarm);
  await wait("automatic Attention + confirmed ON", async () => {
    const row = await current();
    if (row.severity !== "Attention" || row.command?.outcome !== "confirmed" || row.actual.actual !== "ON") return false;
    const delay = Date.parse(row.command.feedback_at) - Date.parse(row.command.issued_at);
    assert.ok(delay >= 0 && delay <= 5000, `Actuator feedback took ${delay}ms`);
    console.log(`PASS first AUTO command confirmed in ${delay} ms`);
    return true;
  });
  publish(send(1550));
  await wait("Critical", async () => (await current()).severity === "Critical");
  publish(send(1200));
  await wait("downgrade", async () => (await current()).severity === "Attention");
  publish(send(950));
  await wait("normal severity with hysteresis", async () => {
    const row = await current();
    return row.severity === "Normal" && row.control.target === "ON";
  });
  publish(send(800, 23, 70));
  await wait("humidity alert with recovered fan", async () => {
    const row = await current();
    return row.severity === "Attention" && row.actual.actual === "OFF";
  });
  const archived = send(1600, 23, 50, Date.now() - 60000);
  publish(archived);
  await wait("old reading archived", async () => (await history("measurements")).some((m: any) => m.message_id === archived.message_id));
  assert.notEqual((await current()).severity, "Critical");
  const measurements = await history("measurements");
  assert.equal(measurements.filter((m: any) => m.message_id === alarm.message_id).length, 1);
  const transition = (await history("alert-transitions")).filter((row: any) => row.timestamp >= since);
  assert.deepEqual(transition.slice(0, 5).map((t: any) => t.severity), ["Attention", "Normal", "Attention", "Critical", "Attention"]);
  assert.equal(new Set(transition.slice(1, 5).map((t: any) => t.alert_id)).size, 1);
  console.log("PASS live severity lifecycle, hysteresis, humidity, duplicate and out-of-order telemetry");

  await setFan("OFF");
  publish(send(1600));
  await wait("manual override", async () => {
    const row = await current();
    return row.control.mode === "MANUAL" && row.severity === "Critical" && row.actual.actual === "OFF";
  });
  await setFan("AUTO");
  await wait("resume automatic ON", async () => (await current()).actual.actual === "ON");
  await call(`/rooms/${room}/thresholds`, "PUT", { ...limits, co2_attention: 1700, co2_critical: 2000, co2_recovery: 1650 });
  await wait("threshold update recomputed", async () => {
    const row = await current();
    return row.severity === "Normal" && row.actual.actual === "OFF";
  });
  await setFan("OFF");
  const savedCommand = (await history("commands"))[0].id;
  const savedReport = (await history("states"))[0].message_id;
  const savedTransition = (await history("alert-transitions"))[0].id;
  compose(["restart", "backend"]);
  await wait("backend restart", async () => {
    try { return (await current()).control.mode === "MANUAL"; } catch { return false; }
  });
  assert.equal((await current()).thresholds.co2_attention, 1700);
  assert.ok((await history("measurements")).some((m: any) => m.message_id === alarm.message_id));
  assert.ok((await history("commands")).some((row: any) => row.id === savedCommand));
  assert.ok((await history("states")).some((row: any) => row.message_id === savedReport));
  assert.ok((await history("alert-transitions")).some((row: any) => row.id === savedTransition));
  const statistics = await call(`/statistics?room=${room}&from=${encodeURIComponent(since)}`);
  assert.equal(statistics.length, 1);
  assert.ok(statistics[0].samples > 0 && statistics[0].co2_ppm_max >= 1600);
  assert.ok(statistics[0].co2_ppm_min <= statistics[0].co2_ppm_avg && statistics[0].co2_ppm_avg <= statistics[0].co2_ppm_max);
  assert.ok((await call("/statistics?from=2099-01-01T00:00:00Z")).every((row: any) => row.samples === 0));
  assert.ok((await history("states")).some((state: any) => state.result === "applied"));
  console.log("PASS manual override, return to AUTO, threshold validation and re-evaluation, persistence and statistics");

  compose(["stop", "simulator"]);
  await wait("stale after missed samples", async () => (await current()).stale);
  await setFan("ON");
  const rejected = await wait("dispatched pending command", async () => {
    const command = (await current()).command;
    return command?.outcome === "pending" && command.sent_at && command;
  });
  const feedback = { ...send(0), values: { ventilation: "OFF" }, command_id: rejected.id,
    result: "rejected", reason: "integration probe rejection" };
  compose(["exec", "-T", "broker", "sh", "-c",
    'exec mosquitto_pub -u gateway -P "$MQTT_GATEWAY_PASSWORD" -q 1 -t smartenv/platform/classroom_a/state -m "$1"',
    "probe", JSON.stringify(feedback)]);
  await wait("rejected feedback correlated", async () => {
    const command = (await current()).command;
    return command.id === rejected.id && command.outcome === "rejected";
  });
  await setFan("ON");
  await wait("unconfirmed command", async () => (await current()).command?.outcome === "unconfirmed");
  assert.equal((await current()).actual.actual, "OFF");
  await call(`/rooms/${room}/thresholds`, "PUT", limits);
  await setFan("AUTO");
  assert.equal((await current()).command.outcome, "unconfirmed");
  runScenario("normal");
  await wait("live restored", async () => !(await current()).stale);
  console.log("PASS stale detection and recovery, rejected feedback, timeout preserves actual state");

  if (process.argv.includes("--scenarios")) {
    for (const [scenario, key] of [["high_co2", room], ["high_temperature", "lab_b"]]) {
      const start = new Date().toISOString();
      runScenario(scenario);
      await wait(scenario + " confirmed regulation", async () => {
        const row = await current(key);
        return row.severity !== "Normal" && row.actual?.actual === "ON" &&
          row.command?.issued_at >= start && row.command.outcome === "confirmed";
      }, 110000);
      runScenario("normal");
      await wait(scenario + " recovery", async () => {
        const row = await current(key);
        return row.severity === "Normal" && row.actual?.actual === "OFF" && row.reading.timestamp >= start;
      }, 40000);
      console.log(`PASS ${scenario} triggered simulator ON via MQTT and recovered OFF`);
    }
  }
} finally {
  runScenario("normal");
  await call(`/rooms/${room}/thresholds`, "PUT", limits);
  await setFan("AUTO");
  await call("/logout", "POST", undefined, 204);
  await call("/rooms", "GET", undefined, 401);
}
console.log("PASS authenticated cookie and CSRF enforcement, logout invalidates session");
