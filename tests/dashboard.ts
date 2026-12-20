import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Window } from "happy-dom";

const origin = `http://127.0.0.1:${process.env.DASHBOARD_PORT || 8080}`;
const password = process.env.OPERATOR_PASSWORD;
assert.ok(password, "The local operator password must be configured in the ignored .env");
const asset = async (path: string) => {
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  return response.text();
};
const html = await asset("/");
assert.equal(html, await readFile("dashboard/index.html", "utf8"));
assert.equal(await asset("/styles.css"), await readFile("dashboard/styles.css", "utf8"));
const bundle = await asset("/chart.umd.min.js");
assert.equal(createHash("sha256").update(bundle).digest("hex"),
  "48444a82d4edcb5bec0f1965faacdde18d9c17db3063d042abada2f705c9f54a");
const app = await asset("/app.js");
assert.equal(app, await readFile("dashboard/app.js", "utf8"));
const window = new Window({ url: origin, settings: {
  enableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true,
} });
const { document } = window;
document.write(html);
const get = (id: string) => document.getElementById(id)!;
let cookie = "";
const requests: { path: string; method: string; status: number }[] = [];
let chartLabel = "";
Object.assign(window, {
  AbortController,
  AbortSignal,
  Chart: class {
    constructor(_canvas: unknown, config: { data: { datasets: { label: string; data: unknown[] }[] } }) {
      const series = config.data.datasets[0];
      chartLabel = series.label;
      assert.ok(series.data.length > 0);
    }
    destroy() {}
  },
  fetch: async (path: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    if (cookie) headers.set("Cookie", cookie);
    const response = await fetch(origin + path, { ...options, headers });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) {
      assert.match(setCookie, /HttpOnly/i);
      cookie = setCookie.split(";")[0];
    }
    if (options.method === "PUT" || path === "/api/logout") assert.ok(headers.get("X-CSRF-Token"));
    requests.push({ path, method: options.method || "GET", status: response.status });
    return response;
  },
});
const submit = (id: string) => get(id).dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
const text = (id: string) => get(id).textContent || "";
const change = (id: string, value: string) => {
  const select = get(id) as unknown as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
};
async function until(label: string, check: () => unknown, timeout = 25000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await Bun.sleep(100);
  }
  assert.fail(`Dashboard condition timed out: ${label}`);
}
const clickFan = (target: string) =>
  (document.querySelector(`button[data-room="classroom_a"][data-target="${target}"]`) as unknown as HTMLButtonElement).click();
const classroom = () => [...get("rooms").querySelectorAll("article")].find(card => card.textContent?.includes("Classroom A"))!;
const actualFan = () => classroom().querySelector(".fan dd")?.textContent;
const threshold = (name: string) => document.querySelector(`#threshold-form input[name="${name}"]`) as unknown as HTMLInputElement;
let original = "";
try {
  window.eval(app);
  await until("login visible", () => {
    if (!get("retry-session").hidden) assert.fail(text("login-status"));
    return !get("login").hidden;
  });
  assert.ok(get("workspace").hidden);
  const login = get("login") as unknown as HTMLFormElement;
  (login.elements.namedItem("username") as HTMLInputElement).value = "operator";
  (login.elements.namedItem("password") as HTMLInputElement).value = "incorrect test login";
  submit("login");
  await until("invalid credentials shown", () => text("login-status").includes("incorrect"));
  await Bun.sleep(550);
  (login.elements.namedItem("password") as HTMLInputElement).value = password;
  submit("login");
  await until("three live rooms", () => get("rooms").querySelectorAll("article.room").length === 3);
  assert.ok(!get("workspace").hidden);
  assert.match(classroom().textContent!, /Actual.*Requested/s);
  const roomReads = () => requests.filter(row => row.path === "/api/rooms" && row.status === 200).length;
  const initial = roomReads();
  await until("polling refresh", () => roomReads() > initial);
  await until("alert history populated", () => get("alert-history").querySelector("table") || text("alert-history").includes("No recorded"));
  change("history-room", "lab_b");
  change("history-metric", "co2_ppm");
  change("history-period", "6");
  await until("history filter reached backend and chart", () => requests.some(row => row.path.includes("room=lab_b")) &&
    chartLabel === "Simulated CO₂ (ppm)" && !get("history-data").hidden);
  change("comparison-metric", "humidity_pct");
  change("comparison-period", "24");
  await until("stats rendered", () => text("statistics").includes("Average (% RH)") &&
    get("statistics").querySelectorAll("tbody tr").length === 3);
  original = threshold("temp_attention").value;
  threshold("temp_attention").value = threshold("temp_recovery").value;
  const puts = () => requests.filter(row => row.method === "PUT" && row.path.endsWith("/thresholds")).length;
  const before = puts();
  submit("threshold-form");
  assert.match(text("threshold-status"), /must increase/);
  assert.equal(puts(), before);
  threshold("temp_attention").value = String(Number(original) + 0.1);
  submit("threshold-form");
  await until("threshold save", () => text("threshold-status") === "Thresholds saved.");
  const persisted = await fetch(origin + "/api/rooms", { headers: { Cookie: cookie } });
  assert.equal(persisted.status, 200);
  const persistedRoom = (await persisted.json()).find((room: { id: string }) => room.id === "classroom_a");
  assert.equal(persistedRoom.thresholds.temp_attention, Number(original) + 0.1);
  const beforeRefresh = roomReads();
  get("refresh").click();
  await until("manual refresh", () => roomReads() > beforeRefresh);
  get("reset-thresholds").click();
  assert.equal(Number(threshold("temp_attention").value), Number(original) + 0.1);
  clickFan("OFF");
  await until("initial manual OFF", () => actualFan() === "OFF" &&
    classroom().querySelector('[data-target="OFF"][aria-pressed="true"]'));
  clickFan("ON");
  await until("actual ON confirmed", () => classroom().textContent!.includes("Confirmed") &&
    actualFan() === "ON" &&
    classroom().querySelector('[data-target="ON"][aria-pressed="true"]'));
  clickFan("OFF");
  await until("actual OFF confirmed", () => classroom().textContent!.includes("Confirmed") &&
    actualFan() === "OFF");
  clickFan("AUTO");
  await until("AUTO restored", () => classroom().querySelector('[data-target="AUTO"][aria-pressed="true"]'));
  console.log("PASS served UI authentication, polling, chart filters, alert history, statistics, threshold validation/save, confirmed ON and OFF, and AUTO");
} finally {
  if (!get("workspace").hidden) {
    if (classroom()?.querySelector('[data-target="AUTO"][aria-pressed="false"]')) {
      clickFan("AUTO");
      await until("cleanup AUTO", () => classroom().querySelector('[data-target="AUTO"][aria-pressed="true"]'));
    }
    if (original) {
      threshold("temp_attention").value = original;
      submit("threshold-form");
      await until("restored threshold", () => text("threshold-status") === "Thresholds saved.");
    }
    const priorCookie = cookie;
    get("logout").click();
    await until("signed out and room data cleared", () => get("workspace").hidden && !get("rooms").textContent);
    const replay = await fetch(origin + "/api/rooms", { headers: { Cookie: priorCookie } });
    assert.equal(replay.status, 401);
  }
  await window.happyDOM.close();
}
console.log("PASS logout and protected API denial");
