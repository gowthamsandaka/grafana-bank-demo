# Northstar Bank: repeatable in-app simulations

## What the audience sees

Use the bank at http://localhost:3001. Open its **Simulation** tab:

- **Simulate 503 Errors**: real valid transfers repeatedly return HTTP 503.
- **Simulate 400 Errors**: valid transfers are incorrectly rejected with HTTP 400.
- **Simulate High Latency**: normal slow-route requests repeatedly take 2.5 seconds.
- **Simulate Service Errors**: recurring demo-service requests return HTTP 500.
- **Simulate AI Agent Issues**: the simulated account tool repeatedly fails with
  HTTP 503 and records failed agent operations. No external model or API key is used.

There is no branch/commit banner, copied repair prompt, or separate presenter workflow.
Git identity remains available in backend telemetry for investigation.

## Each presentation

1. Start with **Normal operation** in the bank and **All clear** in the Watcher.
2. Click one simulation button and confirm the deliberate change to the fictional demo.
   The background worker validates a narrowly defined one-file source regression,
   creates its blob, tree and labelled commit through the GitHub API, advances demo
   main without force, and deploys it. No manual Git steps or prepared PR are needed.
   Concurrent main changes and branch protection are not bypassed.
   Do not click repeatedly while it is applying. Errors are shown explicitly.
3. Wait for the bank's live simulation status to show the actual failure or latency.
   Recurring traffic continues after deployment; this is not a one-off synthetic click.
4. Open the scenario's Grafana **Watch**, wait for detection or use **Run now**, then open
   the fresh finding's **Investigation**. Do not reuse an old incident as new evidence.
5. Examine the evidence. Ask Grafana Assistant in ordinary words, for example:
   **"Fix this issue and open a PR against main."**
   Its personal Northstar workflow rule supplies repository and repair conventions
   behind the scenes. No technical prompt needs to be copied during screen sharing.
6. Review the proposed fix and approve PR publication. If the Investigation already
   prepared a fix, use **Review / Create PR** rather than creating a duplicate.
7. Review the new repair PR, tests and Grafana Change review. A human merges it.
8. The background service validates and deploys the new main automatically. Verify
   normal operation in the bank and its real request activity, then **All clear** after old failures leave
   its observation window.
9. Choose the same simulation or another one for the next presentation. Each cycle
   creates fresh telemetry and PRs. Only one code regression is introduced at a time.

## Background setup

In PowerShell 7, from this folder:

```powershell
.\scripts\start-main-demo.ps1
```

The existing encrypted telemetry credential is reused, never sent to GitHub.
The background worker must keep running, but has no HTTP listener or page.
Only the existing bank listens on port 3001. There is no port 3003/3030 application.
The bank communicates privately with its parent process over Node IPC; simulation
POSTs require the local bank origin, confirmation and a custom request header.
Keep this computer available. The worker uses the existing authenticated GitHub
connection; missing permissions are errors, never bypassed.

Grafana Assistant uses its own **Grafana Cloud** managed sandbox, not an external
coding-agent handoff. Its repository GitHub connection needs Read Access, Open Pull
Requests and Change review. This public repository uses **Ask before publishing**:
Grafana requires a **Create PR** approval; automatic publication is private-repository
only. Human merge approval remains separate.

The sandbox's default image does not include Node/npm. After merging setup, refresh
this repository's managed-sandbox environment to build [.grafana/Dockerfile](.grafana/Dockerfile).
It extends Grafana's supplied image with Node/npm while preserving its existing
tools. Verify a successful image build and actual test execution; do not infer them
from a green static change review.

## What is real, and what is deliberately simulated

- This is a local deployment of a fictional bank from GitHub main, not hosted production.
- Clicking a confirmed simulation really changes demo source on main. It automatically
  publishes a clearly labelled deliberate-regression commit. This permission does
  not authorize automatic repair merges or changes to any other repository.
- Real requests, delays, failed tool operations, metrics, logs and traces expose the
  deployed code behavior. The repair must fix the source, not turn off traffic or alerts.
- The exact one-file regression, recorded commit identity and known failing assertions are
  checked before deploying a deliberately broken version. Other failing releases are
  rejected. The deliberate commit's CI is honestly red; branch protection is never bypassed.
- Main is polled every 15 seconds. Investigation, CI and deployment take variable time.
  Configure one Watch for each scenario. Five-minute scanning is not one-minute
  detection. Observation windows also affect detection and recovery. The 400 Watch
  must explicitly monitor HTTP 400; a 5xx Watch cannot detect that scenario.
- Human-reviewed repair PRs and deployment verification are realistic SDLC steps.
  Deliberately publishing known-broken code with narrowly accepted test failures is demo-only.
- Assistant rules guide behavior but cannot guarantee arbitrary wording produces an
  identical result. Use the fresh Investigation as context and verify the actual PR.
- If an Assistant repair changes the policy contract or adds further failing assertions
  for the next reset, the guard stops for review; it does not accept arbitrary failures.
- Temporary GitHub polling failures do not stop the bank. Recovered polling errors
  clear only after current main is verified; action and rejected-release errors remain visible.
- A rejected deployment retries its full build and tests after a 60-second cooldown.
  A newer main is checked immediately. No failed validation is treated as success;
  the last running bank stays in place until the replacement passes every guard.
- Pause Watcher scanning between presentations when not needed to avoid ongoing usage.

## Source contracts for investigations

The deployed `service_version` identifies the exact source to investigate. Repairs
must preserve these healthy policy contracts and their callers so the next simulation
can reproduce the same defect. Do not change the simulation engine to mask a fault.

| Scenario | Source | Healthy behavior |
| --- | --- | --- |
| Transfer 503 | [transfer-policy](src/transfer-policy.ts) | Positive transfer amounts are available |
| Transfer 400 | [transfer-limit](src/transfer-limit.ts) | Ceiling is `Number.MAX_SAFE_INTEGER` |
| Latency | [latency-policy](src/latency-policy.ts) | Minimum requested delay is 100 ms, not 2500 ms |
| Service 500 | [service-policy](src/service-policy.ts) | Demo service is available |
| Agent failure | [agent-policy](src/agent-policy.ts) | Simulated account tool is available |

`GET /api/demo/error?kind=temporary` retains the existing one-shot HTTP 503 action.
The default service route is healthy HTTP 200 until its policy is broken. Banking
balances and ledger entries are never fabricated to display failed requests.

Local tests/builds are not proof of a complete Grafana repair cycle. Verify actual
ingestion, each saved Watch, fresh Investigation, Assistant-authored PR, approved
merge, recovery and re-simulation separately before presenting them as tested.
