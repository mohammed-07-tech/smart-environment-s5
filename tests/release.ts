import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const expected = ["backend", "broker", "dashboard", "database", "gateway", "simulator"];
assert.match(process.env.COMPOSE_PROJECT_NAME || "", /^smart_environment_batch6(?:_[a-z0-9]+)?$/,
  "Select an isolated Batch 6 Compose project before running lifecycle tests");
assert.ok(process.env.DASHBOARD_PORT && process.env.DASHBOARD_PORT !== "8080");
const base = `http://127.0.0.1:${process.env.DASHBOARD_PORT}/api`;
const compose = (...args: string[]) => execFileSync("docker", ["compose", ...args], {
  encoding: "utf8", timeout: 150000,
});

function services(all = false) {
  const result = compose("ps", ...(all ? ["-a"] : []), "--format", "json").trim();
  return result ? result.split(/\r?\n/).map(line => JSON.parse(line)) : [];
}

function verifyServices() {
  const rows = services();
  assert.deepEqual(rows.map(row => row.Service).sort(), expected);
  for (const row of rows) {
    assert.equal(row.Health, "healthy", row.Service);
    const ports = (row.Publishers || []).filter((publisher: { PublishedPort: number }) => publisher.PublishedPort);
    if (row.Service === "dashboard") {
      assert.equal(ports.length, 1);
      assert.equal(ports[0].URL, "127.0.0.1");
      assert.equal(ports[0].PublishedPort, Number(process.env.DASHBOARD_PORT));
    } else {
      assert.equal(ports.length, 0, row.Service);
    }
  }
}

async function until(check: () => Promise<boolean>, label: string, timeout = 30000) {
  const end = Date.now() + timeout;
  do {
    if (await check()) return;
    await Bun.sleep(400);
  } while (Date.now() < end);
  assert.fail(label);
}

const password = process.env.OPERATOR_PASSWORD;
assert.ok(password);
assert.ok(readFileSync(".env.example", "utf8").trim().split(/\r?\n/).every(row => /^[A-Z_]+=$/.test(row)));
execFileSync("git", ["check-ignore", "--quiet", ".env"]);
verifyServices();
const storedCredential = compose("exec", "-T", "database", "sh", "-c",
  'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -XAt -U postgres -h localhost -d smart_environment -c "$1"',
  "probe", "SELECT count(*)=1 AND bool_and(password_hash ~ '^[0-9a-f]{32}:[0-9a-f]{128}$') FROM users");
assert.equal(storedCredential.trim(), "t");
console.log("PASS ignored credentials, placeholder example, and one salted operator hash");
const login = await fetch(base + "/login", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: "operator", password }) });
assert.equal(login.status, 200);
const cookie = login.headers.get("set-cookie")!.split(";")[0];
const token = (await login.json()).csrf_token;
const get = async (path: string) => {
  const response = await fetch(base + path, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
};
async function live() {
  try {
    const rooms = await get("/rooms");
    return rooms.length === 3 && rooms.every((room: any) => !room.stale && room.reading && room.actual);
  } catch { return false; }
}
try {
  await until(live, "three live rooms");
  const rooms = await get("/rooms");
  assert.ok(rooms.every((room: any) => room.severity === "Normal" && room.actual.actual === "OFF"));
  assert.ok((await get("/history/alerts")).every((alert: any) => alert.resolved_at));
  const baseline = rooms.map((room: any) => [room.id, room.reading.temperature_c, room.reading.humidity_pct, room.reading.co2_ppm]);
  console.log("PASS normal fan OFF in all three rooms, observed baseline", JSON.stringify(baseline));
  const history = await get("/history/measurements?limit=30");
  const preserved = history[0].message_id;
  const five = history.filter((row: any) => row.room_id === history[0].room_id);
  if (five.length < 2) await Bun.sleep(5300);
  const samples = (await get("/history/measurements?limit=30")).filter((row: any) => row.room_id === history[0].room_id);
  const cadence = Date.parse(samples[0].timestamp) - Date.parse(samples[1].timestamp);
  assert.ok(cadence >= 4500 && cadence <= 5500, `Observed cadence ${cadence}ms`);
  console.log(`PASS default measurement cadence ${cadence} ms`);

  compose("stop");
  const stopped = services(true);
  assert.equal(stopped.length, 6);
  assert.ok(stopped.every(row => row.State === "exited"));
  assert.deepEqual(stopped.map(row => [row.Service, row.ExitCode]).sort(),
    expected.map(service => [service, 0]));
  compose("up", "-d", "--wait");
  verifyServices();
  await until(live, "fresh telemetry after all-service startup");
  assert.ok((await get("/history/measurements?limit=1000")).some((row: any) => row.message_id === preserved));
  compose("restart", "database");
  compose("up", "-d", "--wait", "database", "backend");
  await until(live, "database redelivery and recovery");
  verifyServices();
  assert.ok((await get("/history/measurements?limit=1000")).some((row: any) => row.message_id === preserved));
  console.log("PASS six healthy services, loopback exposure, all-service stop/start, database restart and persisted reading");
  const before = Date.now();
  compose("restart", "broker");
  compose("up", "-d", "--wait");
  verifyServices();
  await until(async () => {
    try {
      const rows = await get("/rooms");
      return rows.length === 3 && rows.every((room: any) => !room.stale && Date.parse(room.reading?.timestamp) > before);
    } catch { return false; }
  }, "all three rooms flow through the full stack after broker restart");
  console.log("PASS fresh telemetry in all room APIs after broker restart with the full stack enabled");
} finally {
  const logout = await fetch(base + "/logout", { method: "POST", headers: { Cookie: cookie, "X-CSRF-Token": token } });
  assert.equal(logout.status, 204);
}
