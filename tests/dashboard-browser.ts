import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const origin = `http://127.0.0.1:${process.env.DASHBOARD_PORT || 8080}`;
const chrome = process.env.CHROME_PATH;
const password = process.env.OPERATOR_PASSWORD;
assert.ok(chrome && password, "Set CHROME_PATH and configure OPERATOR_PASSWORD locally");
const release = process.env.RELEASE_EVIDENCE === "1";
if (release) {
  assert.match(process.env.COMPOSE_PROJECT_NAME || "", /^smart_environment_batch6(?:_[a-z0-9]+)?$/);
  assert.ok(process.env.DASHBOARD_PORT && process.env.DASHBOARD_PORT !== "8080" && process.argv[2]);
}
const profile = await mkdtemp(join(tmpdir(), "smart-dashboard-chrome-"));
const browserEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !key.includes("PASSWORD") && !key.includes("TOKEN") && !key.includes("SECRET")));
const browser = Bun.spawn([chrome, "--headless=new", "--remote-debugging-port=0", "--no-first-run",
  "--no-default-browser-check", "--disable-renderer-backgrounding", "--no-proxy-server",
  "--disable-gpu", "--disable-extensions", "--disable-background-networking",
  `--user-data-dir=${profile}`, origin],
{ env: browserEnvironment, stdout: "ignore", stderr: "ignore" });
let socket: WebSocket | undefined;

async function until<T>(probe: () => Promise<T>, label: string, timeout = 25000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await Bun.sleep(120);
  }
  assert.fail("Browser timed out: " + label);
}

try {
  const port = await until(async () => {
    try { return (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0].trim(); }
    catch { return ""; }
  }, "Chrome debug endpoint");
  console.log("Chrome isolated profile started");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find((item: { type: string }) => item.type === "page").webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket!.addEventListener("open", () => resolve(), { once: true });
    socket!.addEventListener("error", () => reject(new Error("Chrome debug connection failed")), { once: true });
  });
  let id = 0;
  const waiting = new Map<number, (result: any) => void>();
  const runtimeErrors: string[] = [];
  socket.addEventListener("message", event => {
    const frame = JSON.parse(event.data);
    if (frame.method === "Runtime.exceptionThrown") runtimeErrors.push("Uncaught browser exception");
    waiting.get(frame.id)?.(frame);
    waiting.delete(frame.id);
  });
  function command(method: string, params: object = {}) {
    const request = ++id;
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(request);
        reject(new Error(`Chrome timed out at ${method}`));
      }, 15000);
      waiting.set(request, response => {
        clearTimeout(timer);
        if (response.error) reject(new Error(`Chrome failed at ${method}`));
        else resolve(response.result);
      });
      socket!.send(JSON.stringify({ id: request, method, params }));
    });
  }
  async function evaluate(expression: string) {
    const response = await command("Runtime.evaluate", { expression, returnByValue: true });
    if (response.exceptionDetails) throw new Error("Browser evaluation failed");
    return response.result.value;
  }
  async function resize(width: number, height: number) {
    await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await Bun.sleep(200);
    const layout = await evaluate("({ width: innerWidth, scroll: document.documentElement.scrollWidth })");
    assert.equal(layout.width, width);
    assert.ok(layout.scroll <= width + 1, "Page overflows its viewport");
  }
  async function capture(filename: string) {
    if (!process.argv[2]) return;
    const { data } = await command("Page.captureScreenshot", { format: "png", fromSurface: true });
    await Bun.write(resolve(process.argv[2], filename), Buffer.from(data, "base64"));
  }

  const compose = (args: string[], extra: Record<string, string> = {}) =>
    execFileSync("docker", ["compose", ...args], { encoding: "utf8", timeout: 90000,
      env: { ...process.env, ...extra } });

  function telemetry(room: string, temperature_c: number, humidity_pct: number, co2_ppm: number) {
    const body = { schema_version: 1, message_id: randomUUID(), room_id: room, device_id: room + "_node",
      timestamp: new Date().toISOString(), values: { temperature_c, humidity_pct, co2_ppm } };
    compose(["exec", "-T", "broker", "sh", "-c",
      'exec mosquitto_pub -u simulator -P "$MQTT_SIMULATOR_PASSWORD" -q 1 -t "$1" -m "$2"',
      "probe", `smartenv/device/${room}/telemetry`, JSON.stringify(body)]);
    return Date.parse(body.timestamp);
  }

  await command("Runtime.enable");
  await command("Page.enable");
  await until(() => evaluate("!!document.querySelector('#login:not([hidden])')"), "sign-in form");
  await resize(1440, 1040);
  console.log("Chrome loaded the signed-out dashboard");
  await capture("batch5-sign-in.png");
  await evaluate(`(() => {
    const form = document.querySelector('#login');
    form.elements.username.value = 'operator';
    form.elements.password.value = ${JSON.stringify(password)};
    form.requestSubmit();
  })()`);
  await until(() => evaluate("document.querySelectorAll('.room').length === 3"), "room overview");
  await until(() => evaluate("!!window.Chart?.getChart('history-chart')"), "real Chart.js chart");
  console.log("Chrome rendered live rooms and the measurement chart");
  await resize(1440, 1040);
  await capture("batch5-overview.png");
  await evaluate("document.querySelector('#history').scrollIntoView()");
  await capture("batch5-history.png");
  await evaluate("document.querySelector('#history-room').value='lab_b'; document.querySelector('#history-room').dispatchEvent(new Event('change',{bubbles:true}))");
  await until(() => evaluate("document.querySelector('#history-chart').getAttribute('aria-label')?.includes('Laboratory') && !document.querySelector('#chart-wrap').hidden"), "room filter");
  await resize(768, 1024);
  await resize(390, 1040);
  await evaluate("scrollTo(0,0)");
  await capture("batch5-mobile.png");
  let performanceVerified = true;
  if (release) {
    await resize(1440, 1040);
    await capture("batch6-dashboard.png");
    await evaluate(`(() => {
      const seen = new Set();
      window.releaseLatencies = [];
      const sample = () => {
        for (const time of document.querySelectorAll('.room time[data-received-at]')) {
          const room = time.closest('.room').dataset.roomId;
          const key = room + time.dateTime;
          if (seen.has(key)) continue;
          seen.add(key);
          if (window.releaseLatencies.filter(row => row.room === room).length >= 2) continue;
          window.releaseLatencies.push({ room, elapsed: Date.now() - Date.parse(time.dataset.receivedAt) });
        }
      };
      for (const time of document.querySelectorAll('.room time[data-received-at]')) {
        seen.add(time.closest('.room').dataset.roomId + time.dateTime);
      }
      new MutationObserver(sample).observe(document.querySelector('#rooms'), { childList: true });
    })()`);
    const observed = await until(() => evaluate("window.releaseLatencies.length === 6 && window.releaseLatencies"),
      "six browser refresh observations");
    const latencies = observed.map((row: { elapsed: number }) => row.elapsed);
    performanceVerified = latencies.every((value: number) => value >= 0 && value <= 5000);
    console.log(`${performanceVerified ? "PASS" : "FAIL"} display delay after backend receipt (ms): ${latencies.join(", ")}`);
    try {
      const started = Date.now();
      compose(["up", "-d", "--no-deps", "--wait", "simulator"], { SIMULATOR_INTERVAL: "120", SIMULATOR_SCENARIO: "normal" });
      const card = (room: string, expression: string) =>
        evaluate(`(() => { const card = document.querySelector('[data-room-id="${room}"]'); return card && (${expression}); })()`);
      await until(() => card("classroom_a", `Date.parse(card.querySelector('.device-report')?.dateTime) >= ${started}`),
        "simulator reconnect state");
      const attentionAt = telemetry("classroom_a", 23, 52, 1100);
      await until(() => card("classroom_a", "card.classList.contains('attention') && card.querySelector('.fan dd').textContent === 'ON' && !!card.querySelector('.badge.confirmed')"), "Attention and confirmed AUTO ON");
      console.log(`PASS authenticated Attention and confirmed AUTO ON rendered in ${Date.now() - attentionAt} ms`);
      telemetry("classroom_a", 23, 52, 1550);
      await until(() => card("classroom_a", "card.classList.contains('critical') && card.querySelector('.fan dd').textContent === 'ON'"), "Critical with fan ON");
      await capture("batch6-critical-auto.png");
      telemetry("office_c", 22, 70, 550);
      await until(() => card("office_c", "card.classList.contains('attention') && card.querySelector('.fan dd').textContent === 'OFF'"), "humidity-only alert and fan OFF");
      await evaluate("document.querySelector('#alerts').scrollIntoView()");
      await until(() => evaluate("document.querySelector('#active-alerts').textContent.includes('Office C')"), "active alerts rendered");
      await capture("batch6-alerts.png");
      await evaluate("document.querySelector('#compare').scrollIntoView(); document.querySelector('#refresh').click()");
      await until(() => evaluate("document.querySelectorAll('#statistics tbody tr').length === 3"), "comparison rows");
      await capture("batch6-comparison.png");
      await evaluate("document.querySelector('#settings').scrollIntoView()");
      await capture("batch6-thresholds.png");
      telemetry("classroom_a", 23, 52, 950);
      await until(() => card("classroom_a", "card.classList.contains('normal') && card.querySelector('.fan dd').textContent === 'ON'"), "hysteresis keeps fan ON");
      telemetry("classroom_a", 23, 52, 800);
      telemetry("office_c", 22, 45, 550);
      await until(() => card("classroom_a", "card.classList.contains('normal') && card.querySelector('.fan dd').textContent === 'OFF' && !!card.querySelector('.badge.confirmed')"), "confirmed recovery OFF");
      await evaluate("scrollTo(0,0)");
      await capture("batch6-recovery.png");
      console.log("PASS Critical, humidity-only alert, display of comparison and threshold controls, hysteresis and confirmed recovery");
      compose(["up", "-d", "--no-deps", "--wait", "simulator"], { SIMULATOR_INTERVAL: "5", SIMULATOR_SCENARIO: "high_humidity" });
      await until(() => card("office_c", "card.classList.contains('attention') && card.querySelector('.fan dd').textContent === 'OFF'"),
        "native high-humidity scenario", 65000);
      compose(["up", "-d", "--no-deps", "--wait", "simulator"], { SIMULATOR_INTERVAL: "5", SIMULATOR_SCENARIO: "normal" });
      await until(() => card("office_c", "card.classList.contains('normal')"), "humidity scenario recovery");
      console.log("PASS simulator high-humidity mode produced Attention with fan OFF and recovered");
      compose(["stop", "simulator"]);
      await until(() => card("classroom_a", "card.classList.contains('offline') && card.textContent.includes('Stale')"),
        "visible stale warning");
      await card("classroom_a", 'card.querySelector("[data-target=ON]").click()');
      await until(() => card("classroom_a", "card.textContent.includes('Timed out') && card.querySelector('.fan dd').textContent === 'OFF'"),
        "timeout with actual OFF preserved");
      await capture("batch6-offline-timeout.png");
      await card("classroom_a", 'card.querySelector("[data-target=AUTO]").click()');
      await until(() => card("classroom_a", 'card.querySelector("[data-target=AUTO]").getAttribute("aria-pressed")==="true"'),
        "AUTO restored after timeout");
      console.log("PASS browser shows stale readings and timeout without changing actual OFF");
    } finally {
      compose(["up", "-d", "--no-deps", "--wait", "simulator"], { SIMULATOR_INTERVAL: "5", SIMULATOR_SCENARIO: "normal" });
    }
    await until(() => evaluate("document.querySelectorAll('.room .badge.live').length === 3"), "browser live recovery");
    const dockerStatus = compose(["ps", "--format", "table {{.Service}}\t{{.Status}}\t{{.Ports}}"]);
    assert.equal(dockerStatus.split(/\r?\n/).filter(line => line.includes("(healthy)")).length, 6);
    await evaluate(`(() => {
      const overlay = document.createElement('section');
      overlay.id = 'release-services-capture';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:1000;padding:40px;background:#102437;color:#effaff';
      const title = document.createElement('h1');
      title.textContent = 'Docker Compose services';
      const evidence = document.createElement('pre');
      evidence.style.cssText = 'margin-top:24px;font-size:18px;line-height:1.9';
      evidence.textContent = ${JSON.stringify(dockerStatus)};
      overlay.append(title, evidence);
      document.body.append(overlay);
    })()`);
    await capture("batch6-services.png");
    await evaluate("document.querySelector('#release-services-capture').remove()");
  }
  await evaluate("document.querySelector('#logout').click()");
  await until(() => evaluate("document.querySelector('#workspace').hidden"), "logout");
  assert.deepEqual(runtimeErrors, []);
  console.log("PASS isolated Chrome login, live overview, Chart.js, room filter, 1440/768/390 px layout and logout");
  assert.ok(performanceVerified, "One or more dashboard readings missed the five-second display target");
} finally {
  socket?.close();
  browser.kill();
  await browser.exited;
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
