"use strict";

const $ = id => document.getElementById(id);
const ROOMS = { classroom_a: "Classroom A", lab_b: "Computer Laboratory B", office_c: "Office C" };
const METRICS = {
  temperature_c: { label: "Temperature", short: "Temp.", unit: "°C", digits: 1 },
  humidity_pct: { label: "Humidity", short: "Humidity", unit: "% RH", digits: 1 },
  co2_ppm: { label: "Simulated CO₂", short: "CO₂", unit: "ppm", digits: 0 },
};
const OUTCOMES = {
  pending: "Awaiting confirmation", confirmed: "Confirmed", rejected: "Rejected",
  expired: "Expired before sending", unconfirmed: "Timed out · unconfirmed", superseded: "Superseded",
};
const GROUPS = [
  ["Temperature (°C)", 50, "any", [["temp_recovery", "Recovery"], ["temp_attention", "Attention"], ["temp_critical", "Critical"]]],
  ["Simulated CO₂ (ppm)", 3000, "1", [["co2_recovery", "Recovery"], ["co2_attention", "Attention"], ["co2_critical", "Critical"]]],
  ["Humidity (% RH)", 100, "any", [["rh_critical_low", "Critical low"], ["rh_attention_low", "Attention low"],
    ["rh_attention_high", "Attention high"], ["rh_critical_high", "Critical high"]]],
];
const escape = value => String(value ?? "—").replace(/[&<>"']/g, character =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const stamp = value => value ? date.format(new Date(value)) : "—";
const number = (value, digits) => value == null ? "—" :
  Number(value).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const badge = (text, style = "") => `<span class="badge ${escape(style)}">${escape(text)}</span>`;
const empty = message => `<p class="empty">${escape(message)}</p>`;
const table = (headers, rows) => `<table><thead><tr>${headers.map(title =>
  `<th scope="col">${escape(title)}</th>`).join("")}</tr></thead><tbody>${rows.map(row =>
  `<tr>${row.map((cell, index) => index ? `<td>${cell}</td>` : `<th scope="row">${cell}</th>`).join("")}</tr>`).join("")}</tbody></table>`;

let csrf = "";
let generation = 0;
let rooms = [];
let chart;
let roomRequest;
let thresholdSaving = false;
const requests = new Map();
const controls = new Map();

function status(id, message, kind = "") {
  const element = $(id);
  element.textContent = message;
  element.className = kind ? `notice ${kind}` : "muted";
}

function signedOut(message = "", retry = false) {
  generation++;
  csrf = "";
  document.querySelector(".skip").href = "#gate";
  for (const request of requests.values()) request.abort();
  requests.clear();
  roomRequest?.abort();
  rooms = [];
  controls.clear();
  chart?.destroy();
  chart = undefined;
  $("rooms").replaceChildren();
  $("threshold-fields").replaceChildren();
  $("threshold-form").hidden = true;
  $("statistics").replaceChildren();
  $("active-alerts").replaceChildren();
  $("alert-history").replaceChildren();
  $("history-table").replaceChildren();
  $("chart-wrap").hidden = true;
  $("history-data").hidden = true;
  $("workspace").hidden = true;
  $("gate").hidden = false;
  $("gate").removeAttribute("aria-busy");
  $("login").hidden = retry;
  $("retry-session").hidden = !retry;
  $("login").elements.password.value = "";
  status("login-status", message, message ? "error" : "");
}

async function api(path, { method = "GET", body, signal, auth = true } = {}) {
  const version = generation;
  const response = await fetch("/api" + path, {
    method, credentials: "same-origin", signal: signal || AbortSignal.timeout(12000),
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method !== "GET" && auth && csrf ? { "X-CSRF-Token": csrf } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(error => {
    if (error.name === "AbortError") throw error;
    throw new Error("The server could not be reached. Try again.");
  });
  if (version !== generation) throw new DOMException("Previous session", "AbortError");
  if (!response.ok) {
    if (auth && response.status === 401) signedOut("Your session ended. Sign in to continue.");
    const messages = {
      401: auth ? "Sign in to continue." : "The username or password was incorrect.",
      403: "Your security token was rejected. Refresh the page and try again.",
      422: "The server rejected these values. Check the inputs and try again.",
      429: "Please wait a moment before trying again.",
    };
    const error = new Error(messages[response.status] || "The request failed. Try again.");
    error.code = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

function signedIn(session) {
  generation++;
  csrf = session.csrf_token;
  document.querySelector(".skip").href = "#main";
  $("account").textContent = session.username || "operator";
  $("gate").hidden = true;
  $("workspace").hidden = false;
  $("rooms").setAttribute("aria-busy", "true");
  $("refresh-state").textContent = "Loading current readings…";
  $("workspace-error").hidden = true;
  $("main").focus({ preventScroll: true });
  refresh();
  loadHistory();
  loadComparison();
}

async function checkSession() {
  try {
    signedIn(await api("/session", { auth: false }));
  } catch (error) {
    if (error.code === 401) signedOut();
    else signedOut(error.message, true);
  }
}

$("retry-session").addEventListener("click", checkSession);
$("login").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  button.disabled = true;
  status("login-status", "Signing in…");
  try {
    const body = Object.fromEntries(new FormData(form));
    signedIn(await api("/login", { method: "POST", body, auth: false }));
    form.reset();
  } catch (error) {
    status("login-status", error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("logout").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api("/logout", { method: "POST" });
    signedOut();
    $("login").elements.username.focus();
  } catch (error) {
    if (csrf) showRefreshError(error);
  } finally {
    button.disabled = false;
  }
});

function showRefreshError(error) {
  $("workspace-error").hidden = false;
  $("workspace-error").textContent = error.message;
}

function renderRooms() {
  const { room: focusedRoom, target: focusedTarget } = document.activeElement?.dataset || {};
  $("rooms").innerHTML = rooms.length ? rooms.map(room => {
    const selected = room.control.mode === "AUTO" ? "AUTO" : room.control.target;
    const command = room.command;
    const severity = room.severity || "No reading";
    const control = controls.get(room.id);
    const metrics = Object.entries(METRICS).map(([key, metric]) =>
      `<div><dt>${metric.short}</dt><dd>${number(room.reading?.[key], metric.digits)}<small>${metric.unit}</small></dd></div>`).join("");
    return `<article data-room-id="${escape(room.id)}" class="room ${room.stale ? "offline" : escape(severity.toLowerCase())}">
      <div class="room-title"><h2>${escape(room.name)}</h2><div class="badges">
        ${badge(room.stale ? "Offline" : "Live", room.stale ? "offline" : "live")}
        ${badge(room.stale && room.reading ? `Last: ${severity}` : severity, severity.toLowerCase())}
      </div></div>
      <dl class="metrics">${metrics}</dl>
      <p class="meta">${room.stale && room.reading ? "Stale · " : ""}Last measurement:
        ${room.reading ? `<time datetime="${escape(room.reading.timestamp)}" data-received-at="${escape(room.reading.received_at)}">${stamp(room.reading.timestamp)}</time>` : "—"}</p>
      <div class="fan">
        <h3>Ventilation</h3>
        <dl><div><dt>Actual</dt><dd>${escape(room.actual?.actual || "Unknown")}</dd></div>
          <div><dt>Requested</dt><dd>${escape(command?.requested || "—")}</dd></div>
          <div><dt>Mode</dt><dd>${escape(room.control.mode)}</dd></div></dl>
        <div>${badge(command ? OUTCOMES[command.outcome] || command.outcome : "No commands", command?.outcome)}
          ${command ? `<span class="meta">${stamp(command.issued_at)}</span>` : ""}</div>
        ${command?.feedback_reason ? `<p class="meta">${escape(command.feedback_reason)}</p>` : ""}
        <p class="meta">Device report:
          ${room.actual ? `<time class="device-report" datetime="${escape(room.actual.timestamp)}">${stamp(room.actual.timestamp)}</time>` : "—"}</p>
        <div class="fan-actions" role="group" aria-label="Ventilation for ${escape(room.name)}">
          ${[["ON", "Manual ON"], ["OFF", "Manual OFF"], ["AUTO", "Return to AUTO"]].map(([target, text]) =>
            `<button type="button" data-room="${escape(room.id)}" data-target="${target}" aria-pressed="${selected === target}"
              ${control?.busy ? "disabled" : ""}>${text}</button>`).join("")}
        </div><p class="meta ${control?.error ? "error" : ""}" role="status">${escape(control?.message || "")}</p>
      </div></article>`;
  }).join("") : empty("No rooms are configured.");
  if (focusedRoom && focusedTarget) {
    [...$("rooms").querySelectorAll("button")].find(button =>
      button.dataset.room === focusedRoom && button.dataset.target === focusedTarget)?.focus({ preventScroll: true });
  }
}

$("rooms").addEventListener("click", async event => {
  const button = event.target.closest("button[data-room]");
  if (!button) return;
  const { room, target } = button.dataset;
  const version = generation;
  controls.set(room, { busy: true, message: "Sending request…" });
  renderRooms();
  try {
    await api(`/rooms/${room}/ventilation`, { method: "PUT", body: { target } });
    controls.set(room, { message: target === "AUTO" ? "Automatic mode requested." : "Request saved. Check device confirmation above." });
    await refresh(true);
  } catch (error) {
    if (version === generation) controls.set(room, { error: true, message: error.message });
  } finally {
    if (version === generation) {
      renderRooms();
      [...$("rooms").querySelectorAll("button")].find(item => item.dataset.room === room &&
        item.dataset.target === target)?.focus({ preventScroll: true });
    }
  }
});

async function refresh(force = false) {
  if (!csrf || (roomRequest && !force)) return;
  roomRequest?.abort();
  const request = new AbortController();
  roomRequest = request;
  try {
    const next = await api("/rooms", { signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]) });
    if (request.signal.aborted) return;
    rooms = next;
    renderRooms();
    if ($("threshold-form").hidden) renderThresholds();
    $("workspace-error").hidden = true;
    $("refresh-state").textContent = `Updated ${stamp(Date.now())}`;
    loadAlerts();
  } catch (error) {
    if (!request.signal.aborted && csrf && error.name !== "AbortError") {
      $("refresh-state").textContent = "Refresh failed";
      showRefreshError(error);
    }
  } finally {
    if (roomRequest === request) {
      roomRequest = undefined;
      $("rooms").removeAttribute("aria-busy");
    }
  }
}

$("refresh").addEventListener("click", () => {
  refresh(true);
  loadHistory();
  loadComparison();
});
setInterval(() => refresh(), 3000);

async function loadPanel(key, update, fail) {
  if (!csrf) return;
  requests.get(key)?.abort();
  const controller = new AbortController();
  requests.set(key, controller);
  try {
    await update(AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
  } catch (error) {
    if (!controller.signal.aborted && csrf && error.name !== "AbortError") fail(error);
  } finally {
    if (requests.get(key) === controller) requests.delete(key);
  }
}

function range(id) {
  const end = Date.now();
  return new URLSearchParams({ from: new Date(end - Number($(id).value) * 3600000).toISOString(),
    to: new Date(end).toISOString() });
}

function loadHistory() {
  $("chart-wrap").hidden = true;
  $("history-data").hidden = true;
  status("history-status", "Loading history…");
  return loadPanel("history", async signal => {
    const key = $("history-metric").value;
    const metric = METRICS[key];
    const params = range("history-period");
    params.set("room", $("history-room").value);
    params.set("limit", 1000);
    const rows = [];
    const limit = 1000;
    for (let offset = 0; offset <= 100000; offset += limit) {
      params.set("offset", offset);
      const page = await api(`/history/measurements?${params}`, { signal });
      rows.push(...page);
      if (page.length < limit) break;
    }
    if (signal.aborted) return;
    chart?.destroy();
    chart = undefined;
    if (!rows.length) {
      status("history-status", "No measurements for this room and period.");
      return;
    }
    status("history-status", rows.length === 101000 ? "Showing the most recent 101,000 measurements in this period."
      : `${rows.length.toLocaleString()} measurements`);
    $("history-table").innerHTML = table(["Time", metric.unit], rows.slice(0, 15).map(row =>
      [stamp(row.timestamp), number(row[key], metric.digits)]));
    $("history-data").hidden = false;
    if (!window.Chart) {
      status("history-status", "The chart library could not load. Readings are available below.", "error");
      return;
    }
    const data = rows.slice().reverse().map(row => ({ x: Date.parse(row.timestamp), y: Number(row[key]) }));
    $("chart-wrap").hidden = false;
    $("history-chart").setAttribute("aria-label", `${metric.label} trend for ${ROOMS[$("history-room").value]}`);
    chart = new Chart($("history-chart"), {
      type: "line",
      data: { datasets: [{ label: `${metric.label} (${metric.unit})`, data, borderColor: "#08766d",
        backgroundColor: "#bce6df80", fill: true, borderWidth: 2, pointRadius: data.length < 20 ? 2 : 0 }] },
      options: { responsive: true, maintainAspectRatio: false, parsing: false, animation: false,
        interaction: { intersect: false, mode: "nearest" },
        scales: { x: { type: "linear", ticks: { maxTicksLimit: 6, callback: value =>
          new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) } },
        y: { title: { display: true, text: metric.unit } } },
        plugins: { legend: { display: false }, decimation: { enabled: true, algorithm: "lttb" },
          tooltip: { callbacks: { title: items => stamp(items[0]?.parsed.x) } } } },
    });
  }, error => status("history-status", error.message, "error"));
}

function loadComparison() {
  $("statistics").replaceChildren();
  status("comparison-status", "Loading comparison…");
  return loadPanel("comparison", async signal => {
    const key = $("comparison-metric").value;
    const metric = METRICS[key];
    const params = range("comparison-period");
    const stats = await api(`/statistics?${params}`, { signal });
    if (signal.aborted) return;
    const digits = Math.max(metric.digits, 1);
    $("statistics").innerHTML = table(["Room", "Samples", `Minimum (${metric.unit})`,
      `Average (${metric.unit})`, `Maximum (${metric.unit})`], stats.map(room => [
      escape(ROOMS[room.room_id] || room.room_id), room.samples ? number(room.samples, 0) : "No data",
      ...["min", "avg", "max"].map(operation => number(room[`${key}_${operation}`], digits)),
    ]));
    status("comparison-status", stats.some(room => room.samples) ? "" : "No rooms have readings in this period.");
  }, error => status("comparison-status", error.message, "error"));
}

function contributors(indicators) {
  return Object.entries(indicators || {}).map(([key, detail]) =>
    `${METRICS[key]?.label || key} ${detail.value} ${detail.unit} (limit ${detail.limit})`).join(" · ");
}

function loadAlerts() {
  if (requests.has("alerts")) return;
  return loadPanel("alerts", async signal => {
    const [transitions, ...latest] = await Promise.all([
      api("/history/alert-transitions?limit=20", { signal }),
      ...Object.keys(ROOMS).map(room => api(`/history/alerts?room=${room}&limit=1`, { signal })),
    ]);
    if (signal.aborted) return;
    const active = latest.flat().filter(alert => !alert.resolved_at);
    $("active-alerts").innerHTML = active.length ? `<ul class="alert-list">${active.map(alert =>
      `<li>${badge(alert.severity, alert.severity.toLowerCase())} <strong>${escape(ROOMS[alert.room_id])}</strong>
        <p>${escape(contributors(alert.indicators))}</p><p class="meta">Opened ${stamp(alert.opened_at)}</p></li>`).join("")}</ul>`
      : empty("No active alerts.");
    $("alert-history").innerHTML = transitions.length ? `<div class="table-scroll">${table(["Room", "Severity", "Time", "Contributors"],
      transitions.map(row => [escape(ROOMS[row.room_id]), badge(row.severity, row.severity.toLowerCase()),
        stamp(row.timestamp), escape(contributors(row.indicators) || "—")]))}</div>` : empty("No recorded alert transitions.");
  }, error => {
    $("active-alerts").textContent = error.message;
    $("alert-history").textContent = "Alert history is unavailable.";
  });
}

function renderThresholds(message = "") {
  const room = rooms.find(item => item.id === $("threshold-room").value);
  $("threshold-form").hidden = !room;
  if (!room) {
    status("threshold-status", "Thresholds are unavailable.");
    return;
  }
  $("threshold-fields").innerHTML = GROUPS.map(([legend, max, step, fields]) => `<fieldset><legend>${legend}</legend>
    ${fields.map(([key, label]) => `<label>${label}<input type="number" name="${key}" min="0" max="${max}"
        step="${step}" value="${escape(room.thresholds[key])}" required></label>`).join("")}</fieldset>`).join("");
  status("threshold-status", message, message ? "success" : "");
}

$("threshold-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (thresholdSaving) return;
  const form = event.currentTarget;
  const body = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, Number(value)]));
  for (const [group, , , fields] of GROUPS) {
    if (fields.some(([key], index) => index && body[key] <= body[fields[index - 1][0]])) {
      status("threshold-status", `${group} thresholds must increase in the order shown.`, "error");
      return;
    }
  }
  const room = $("threshold-room").value;
  const version = generation;
  thresholdSaving = true;
  $("threshold-room").disabled = true;
  const buttons = [...form.querySelectorAll("button")];
  buttons.forEach(button => { button.disabled = true; });
  status("threshold-status", "Saving thresholds…");
  try {
    const saved = await api(`/rooms/${room}/thresholds`, { method: "PUT", body });
    const current = rooms.find(item => item.id === room);
    if (current) current.thresholds = saved;
    renderThresholds("Thresholds saved.");
    refresh(true);
  } catch (error) {
    if (version === generation) status("threshold-status", error.message, "error");
  } finally {
    thresholdSaving = false;
    $("threshold-room").disabled = false;
    buttons.forEach(button => { button.disabled = false; });
  }
});

function fillOptions(id, entries) {
  for (const [value, label] of entries) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    $(id).append(option);
  }
}
for (const id of ["history-room", "threshold-room"]) fillOptions(id, Object.entries(ROOMS));
for (const id of ["history-metric", "comparison-metric"]) {
  fillOptions(id, Object.entries(METRICS).map(([key, metric]) => [key, metric.label]));
}
$("history-filters").addEventListener("change", loadHistory);
$("comparison-filters").addEventListener("change", loadComparison);
$("threshold-room").addEventListener("change", () => renderThresholds());
$("reset-thresholds").addEventListener("click", () => renderThresholds("Unsaved changes discarded."));
checkSession();
