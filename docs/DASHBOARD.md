# Operator dashboard

Open [Smart Environment](http://127.0.0.1:8080/) through Nginx and sign in as the configured operator. The dashboard uses the backend session cookie and sends its in-memory CSRF token on writes.

| Section | Behavior |
|---|---|
| Overview | Three-second polling for room measurements, severity, device connectivity and ventilation feedback. Offline rooms label retained readings as stale. |
| Ventilation | Manual ON/OFF and return to AUTO per room. Actual reports, requested states and command outcomes have separate labels. |
| History | Room and indicator filters with 1, 6 and 24-hour windows. A numerical table shows the latest 15 readings. |
| Alerts | Active alerts and the latest 20 recorded transitions, including contributors and timestamps. |
| Comparison | Backend minimum, average and maximum for all three rooms over a common window. |
| Thresholds | Per-room ordering and bounds validation, with save and error feedback. |

History and comparison refresh when you change filters or select Refresh. The browser paginates history within the backend offset limit and labels the cap if reached.

## Verification

```powershell
docker compose up -d --wait
bun install --frozen-lockfile
bun tests/dashboard.ts
$env:CHROME_PATH='C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
bun tests/dashboard-browser.ts
```

The first test runs the served scripts against the real local backend and simulator. It changes Classroom A ventilation and a threshold, then restores AUTO and the original threshold. The second test launches a temporary isolated Chrome profile and uses the local Chart.js bundle. Pass a writable output directory as its argument to save PNG captures. Interceptor preflight identified a missing test context, so isolated Chrome was used with approval. Browser verification covered Chrome at desktop, tablet and mobile widths.
