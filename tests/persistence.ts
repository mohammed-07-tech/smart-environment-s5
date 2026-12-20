import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

function compose(args: string[]) {
  const result = spawnSync("docker", ["compose", ...args], { encoding: "utf8", timeout: 90000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

const psql = 'exec psql -X -w -h 127.0.0.1 -U postgres -d smart_environment -At -v ON_ERROR_STOP=1 -c "$1"';
const sql = (statement: string) => compose(["exec", "-T", "database", "sh", "-c",
  'export PGPASSWORD="$POSTGRES_PASSWORD"; ' + psql, "probe", statement]);
const invalid = spawnSync("docker", ["compose", "exec", "-T", "database", "sh", "-c",
  'export PGPASSWORD=invalid-probe-password; ' + psql, "probe", "SELECT 1"], { encoding: "utf8" });
assert.notEqual(invalid.status, 0);
assert.match(invalid.stderr, /password authentication failed/);
console.log("PASS PostgreSQL refused incorrect password over TCP");

const marker = randomUUID();
const table = "batch1_probe_" + marker.replaceAll("-", "");
sql(`CREATE TABLE ${table}(marker uuid); INSERT INTO ${table} VALUES ('${marker}')`);
try {
  const before = compose(["ps", "-q", "database"]);
  assert.ok(before);
  compose(["up", "-d", "--no-deps", "--force-recreate", "--wait", "database"]);
  const after = compose(["ps", "-q", "database"]);
  assert.ok(after && after !== before);
  assert.equal(sql(`SELECT marker FROM ${table}`), marker);
  console.log("PASS exact committed UUID survived database container replacement");
} finally {
  sql(`DROP TABLE ${table}`);
}
