# Northstar Bank: repeatable in-app simulations

## What the audience sees

Use the bank at http://localhost:3001. Its **Simulations** section contains:

- **Simulate service error**: real valid transfers repeatedly return HTTP 503.
- **Simulate high latency**: normal slow-route requests repeatedly take 2.5 seconds.
- **Simulate agent tool failure**: the simulated account tool repeatedly fails with
  HTTP 503 and records failed agent operations. No external model or API key is used.

There is no branch/commit banner, copied repair prompt, or separate presenter workflow.
Git identity remains available in backend telemetry for investigation.

## Each presentation

1. Start with **Normal operation** in the bank and **All clear** in the Watcher.
2. Click one simulation button and confirm the deliberate change to the fictional demo.
   The background deployment service creates a fresh labelled regression PR, merges
   that exact change normally, validates it and deploys main. No manual reset-PR steps
   are needed. Do not click repeatedly while it is applying.
   If preparation fails before merge, selecting a simulation and confirming again
   safely closes only its unchanged recorded pending PR and prepares a fresh attempt.
3. Wait for the bank's live simulation status to show the actual failure or latency.
   Recurring traffic continues after deployment; this is not a one-off synthetic click.
4. Open **Northstar Bank Watcher**, wait for detection or use **Run now**, then open
   the fresh finding's **Investigation**. Do not reuse an old incident as new evidence.
5. Examine the evidence. Ask Grafana Assistant in ordinary words, for example:
   **"Fix this issue and open a PR against main."**
   Its personal Northstar workflow rule supplies repository and repair conventions
   behind the scenes. No technical prompt needs to be copied during screen sharing.
6. Review the proposed fix and approve PR publication. If the Investigation already
   prepared a fix, use **Review / Create PR** rather than creating a duplicate.
7. Review the new repair PR, tests and Grafana Change review. A human merges it.
8. The background service validates and deploys the new main automatically. Verify
   normal operation in the bank, then Watcher **All clear** after old failures leave
   its observation window.
9. Choose the same simulation or another one for the next presentation. Each cycle
   creates fresh telemetry and PRs. Only one code regression is introduced at a time.

## Background setup

In PowerShell 7, from this folder:

```powershell
.\scripts\start-main-demo.ps1
```

The existing encrypted telemetry credential is reused, never sent to GitHub.
The deployment service on loopback port 3003 must keep running, but its page is not
part of the presentation. Keep the computer available. Only one bank uses port 3001.
The bank talks to the service server-to-server with a private per-process credential;
simulation POSTs also require the local bank origin and a custom request header.
`DEMO_CONTROL_PORT` overrides the bank's loopback service port for isolated testing.

## What is real, and what is deliberately simulated

- This is a local deployment of a fictional bank from GitHub main, not hosted production.
- Clicking a confirmed simulation really changes demo source on main. It automatically
  creates and merges a clearly labelled deliberate-regression PR. This permission does
  not authorize automatic repair merges or changes to any other repository.
- Real requests, delays, failed tool operations, metrics, logs and traces expose the
  deployed code behavior. The repair must fix the source, not turn off traffic or alerts.
- The exact one-file regression, recorded PR identity and known failing assertions are
  checked before deploying a deliberately broken version. Other failing releases are
  rejected. The simulation PR's CI is honestly red; branch protection is never bypassed.
- Main is polled every 15 seconds. Investigation, CI and deployment take variable time.
  The Watcher scans every five minutes. Transfer and agent checks use five-minute
  windows; the slow-route check uses two minutes and requires mean latency above 2 s.
- Human-reviewed repair PRs and deployment verification are realistic SDLC steps.
  Deliberately merging known-broken code with narrowly accepted test failures is demo-only.
- Assistant rules guide behavior but cannot guarantee arbitrary wording produces an
  identical result. Use the fresh Investigation as context and verify the actual PR.
- If an Assistant repair changes the policy contract or adds further failing assertions
  for the next reset, the guard stops for review; it does not accept arbitrary failures.
- Temporary GitHub polling failures do not stop the bank. Recovered polling errors
  clear only after current main is verified; action and rejected-release errors remain visible.
- Pause Watcher scanning between presentations when not needed to avoid ongoing usage.
