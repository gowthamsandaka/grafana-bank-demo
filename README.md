# Grafana Bank Demo

Northstar Bank is the fictional application used for the demo.

For the repeatable **Watcher → Investigation → Grafana Assistant fix PR → Change review →
merge → automatic main deployment** presentation, see [MAIN-DEMO.md](MAIN-DEMO.md).
Use the existing bank's **Simulation** tab on localhost:3001. There is no separate
presenter application or deployment page.

A fictional full-stack banking application for demonstrating Grafana Cloud. It uses seeded, fake accounts and transactions only. It does not connect to payment networks or contain real customer information. **Ask Northstar** uses a real Copilot model and read-only bank tools.

## What the demo includes

- React + TypeScript web UI, Node.js/Express API, and a persistent SQLite ledger.
- Safe transfer flow with atomic balance updates and a balanced two-entry ledger.
- A repeatable **Simulate 503 Errors** action with automatic source injection and deployment.
- The original **Ask Northstar** chat with conversation context, real balances/status/activity tools, and actual Copilot usage.
- OpenTelemetry metrics, request spans, structured logs, and real agent/model/tool traces. The separate background simulated agent makes no external model request.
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

API-backed actions, including chat, emit telemetry. Conversation text and tool arguments/results are intentionally recorded for Agent Observability: use fictional data only. Browser-only interactions, JavaScript errors, and browser performance are not instrumented by this server SDK.

## Demo sequence

1. Make a small transfer between the seeded accounts; background traffic runs automatically under the main-demo launcher.
2. Use **Ask Northstar** to ask for Alex Morgan's balance or transaction `txn-demo-001`.
3. Inspect real conversations, tool outcomes and measured latency in Grafana Agent Observability, filtering `northstar-assistant` / `github-copilot`.
4. Follow [MAIN-DEMO.md](MAIN-DEMO.md) for the separate 503 Watch, Investigation, fix PR and recovery cycle.

## API

- `GET /api/health`
- `GET /api/accounts`
- `GET /api/transactions?accountId=...`
- `GET /api/transactions/:id` (exact ledger lookup; missing entries return `not_found`)
- `POST /api/chat` (`message`, optional `conversationId`; real Copilot assistant)
- `POST /api/transfers`
- `POST /api/demo/activity`
- `GET /api/demo/slow?ms=2200` (delay is capped at 5 seconds)
- `GET /api/demo/error` (healthy normally; `?kind=temporary` returns a one-shot 503)
- `POST /api/demo/agent` (simulated agent span)

## Security and cost boundaries

- All balances and names are fictional. Transfers only affect the local SQLite database.
- Demo failure controls are intentionally available for local demonstrations; do not expose this service publicly.
- OTLP export is off by default. Enabling it sends telemetry to the endpoint configured in `.env`.
- Use only a dedicated Grafana Cloud ingestion credential with the minimum required write permissions. Do not reuse the Kubernetes onboarding token.
- The app has no user authentication and is for local demonstration only.
- Bank chat requires an authenticated Copilot account and consumes its allowance. Missing model usage is reported as unavailable, never estimated. Recorded conversations and tool results are not redacted.
