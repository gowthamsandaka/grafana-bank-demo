# Grafana Bank Demo

Northstar Bank is the fictional application used for the demo.

A fictional full-stack banking application for demonstrating Grafana Cloud. It uses seeded, fake accounts and transactions only. It does not connect to payment networks, call an external AI model, or contain real customer information.

## What the demo includes

- React + TypeScript web UI, Node.js/Express API, and a persistent SQLite ledger.
- Safe transfer flow with atomic balance updates and a balanced two-entry ledger.
- Buttons to generate ordinary transactions, a slow request, an HTTP 503, and a simulated AI-agent/tool-call trace.
- OpenTelemetry SDK metrics, request spans, and structured logs, plus a simulated GenAI trace. The simulated agent makes no external model request.
- Docker-compatible image and Compose file for local container deployment.

## Run locally without containers

Requires Node.js 22.18 or newer.

```powershell
npm install
npm run build
npm start
```

Open `http://localhost:3001`. Port 3000 is left available for a local Grafana server. Data is stored in `data/grafana-bank.sqlite` by default. To use another file, set `DATABASE_PATH`. The app binds to loopback by default; Compose explicitly sets `HOST=0.0.0.0` inside its container.

For frontend hot reload during development:

```powershell
npm run dev
```

Open `http://localhost:5173`; the Vite server proxies `/api` to the backend on port 3001.

## Run in a local container engine

Docker Desktop or a running Podman machine is required.

```powershell
Copy-Item .env.example .env
# Fill the OTLP endpoint and headers from your own Grafana Cloud stack if you want remote telemetry.
podman compose up --build
```

Open `http://localhost:3001`. The Compose volume persists the demo ledger. No Kubernetes is required.

The local setup can run without Grafana credentials. In that case the OTLP exporters default to `none`, and telemetry stays local. To send traces, metrics, and logs, set `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_TRACES_EXPORTER=otlp`, `OTEL_METRICS_EXPORTER=otlp`, and `OTEL_LOGS_EXPORTER=otlp` in the untracked `.env` file. Copy the exact endpoint and authentication format from the OpenTelemetry connection page in your own Grafana Cloud stack. Never paste tokens into chat or commit `.env`.

`npm start` loads `.env` automatically. Restart the app after editing it. Use `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf` and `OTEL_METRIC_EXPORT_INTERVAL=15000` for direct OTLP/HTTP ingestion. Existing shell environment variables take precedence over `.env`. A startup message saying `configured` means an endpoint is present, not that Grafana Cloud has accepted the data.

### Personal demo stack: secure interactive start (Windows)

The personal stack is `https://breezychinchilla635.grafana.net`. Its OpenTelemetry connection page identifies ingestion endpoint `https://otlp-gateway-prod-ap-south-1.grafana.net/otlp` and instance ID `1961114`.

1. In that stack's OpenTelemetry connection setup, create a dedicated token named `grafana-bank-demo` with the provided telemetry-write scope set and a short expiry (for example 7 days). Do not use the earlier Kubernetes token.
2. Run `npm run start:cloud`, then paste the new token at the hidden PowerShell prompt. Do not paste it into chat.
3. Keep the terminal open and use `http://localhost:3001`. Requests produce logs and traces; metrics export every 15 seconds. Allow up to a minute for ingestion, then filter Grafana telemetry by service `grafana-bank`.

The script sends only this demo's telemetry, passes the credential through the child process environment, restores the shell environment on exit, and does not save the token to disk. The endpoint and instance ID are specific to this stack. The bank application does not configure Grafana Pages, Watchers, or Automations by itself, and an ingestion token does not give dashboard/Pages administration access.

API-backed actions (loading accounts, transfers, generated activity, slow/error scenarios, and the simulated agent) emit telemetry. Browser-only interactions, JavaScript errors, and browser performance are not instrumented by this server SDK.

## Demo sequence

1. Use **Generate activity** to create normal traffic.
2. Make a small transfer between the seeded accounts.
3. Use **Simulate high latency** and **Simulate service error** to create contrasting signals for Grafana investigations and watchers.
4. Use **Run AI-agent trace** to create a simulated GenAI/tool span without an API key.
5. In Grafana Cloud, inspect `grafana-bank` telemetry and ask Assistant to compare normal and simulated periods.

## Incident-to-fix demo: transfer service outage

This branch, `demo/transfer-service-outage`, contains an inverted outage guard: every positive transfer amount is incorrectly treated as a service outage and returns HTTP 503 before reaching the SQLite ledger. It is an isolated demo regression: it does not change `main`, contact a payment network, or modify account balances. The transfer success regression test is expected to fail on this branch until the route is fixed.

1. Run this branch locally with the personal demo stack's OTLP settings. If the main demo already uses port 3001, set `$env:PORT = '3002'` before `npm run start:cloud`. Keep the service on loopback; do not expose it publicly.
2. Submit a small transfer in the Northstar Bank UI. It should fail with 503, and Grafana should record a `POST /api/transfers` error in metrics, logs, and traces.
3. In Grafana Assistant, ask it to investigate the transfer failures, inspect the linked `gowthamsandaka/grafana-bank-demo` repository and this branch, fix the regression, add or keep a passing transfer test, and prepare a pull request. Do not merge.
4. Review the proposed code and test results. The GitHub integration is configured to ask before publishing a pull request.
5. After the fix is approved and deployed to the local demo app, submit another fictional transfer and confirm a 201 response and successful telemetry.

The app must be running from this branch for the incident telemetry to appear. The `npm test` failure on the deliberately broken branch is expected; the transfer test should pass after the Assistant's fix.

### Fix: `assistant/fix-transfer-503-guard`

The `assistant/fix-transfer-503-guard` branch repairs the inverted outage guard by removing the check that returned HTTP 503 for every positive `amountCents`. Valid transfers once again reach the SQLite ledger and `POST /api/transfers` returns 201, while invalid input still returns 400. The transfer success regression test passes on this branch. The fix has not been deployed; run it locally and repeat step 5 to confirm the 201 response and successful telemetry.

## API

- `GET /api/health`
- `GET /api/accounts`
- `GET /api/transactions?accountId=...`
- `POST /api/transfers`
- `POST /api/demo/activity`
- `GET /api/demo/slow?ms=2200` (delay is capped at 5 seconds)
- `GET /api/demo/error` (intentionally returns 503)
- `POST /api/demo/agent` (simulated agent span)

## Security and cost boundaries

- All balances and names are fictional. Transfers only affect the local SQLite database.
- Demo failure controls are intentionally available for local demonstrations; do not expose this service publicly.
- OTLP export is off by default. Enabling it sends telemetry to the endpoint configured in `.env`.
- Use only a dedicated Grafana Cloud ingestion credential with the minimum required write permissions. Do not reuse the Kubernetes onboarding token.
- The app has no user authentication and is for local demonstration only.
