# Repeatable investigation-to-PR demonstration

This is an isolated, intentionally broken transfer application. It is not the chat/Pages
worktree, and it does not overwrite that worktree's uncommitted changes.
The branch `demo/remediation-baseline-v1` is the reusable broken starting point.
Never merge a fix into that baseline. A fresh audience gets a fresh `demo/session-*` branch.

## What is real

- Valid transfers fail because of a deliberate source-code defect, not because the traffic
  button substitutes a fake response. The existing valid-transfer regression test fails
  on the baseline and should pass after Grafana Assistant's fix.
- The new **Transfer demo traffic** UI button sends valid alternating one-cent transfers
  every five seconds. OFF stops requests; it does not repair the code.
- Light healthy account/slow-route requests continue every 15 seconds so the existing
  Watcher can observe fresh healthy data instead of retaining old unknown latency findings.
- The GitHub repository contains the running session's source, including the defect.
- Grafana Assistant is the PR author. Its linked GitHub account and repository settings
  must allow read access and PR publishing. Leave **Ask before publishing** enabled.
- Change review reviews the resulting PR; it is not the PR-creation button.
- Merging does not update localhost. The Deploy action below verifies the exact merged
  PR's session base, fast-forwards to its merge commit, runs tests/build and launches it.

## Before each audience

From this tooling worktree, use a unique name (replace `audience-01` throughout):
Use a **PowerShell 7 (`pwsh`)** terminal, which is the shell verified for these scripts.

```powershell
.\scripts\demo-session.ps1 -Action Prepare -Session audience-01
```

This creates and pushes a NEW session branch and a separate sibling worktree.
It refuses to reuse an existing session/remote branch; it never resets or force-pushes.
It prints the exact branch-specific prompt and saves it locally under `.demo-sessions`.

Stop the existing bank on port 3001 before switching versions. Run refuses an occupied
port and never kills any process. Keep only one bank instance exporting as `grafana-bank`
so healthy traffic from another version cannot hide the broken version.

```powershell
.\scripts\demo-session.ps1 -Action Run -Session audience-01
```

The launcher reuses the saved DPAPI token in the sibling `grafana-bank-demo` worktree.
If that file is elsewhere, supply `-TelemetryTokenFile` with its exact path.
Secrets are neither copied into GitHub nor printed.
Use Ctrl+C in its terminal, or from another PowerShell 7 terminal:

```powershell
.\scripts\demo-session.ps1 -Action Stop -Session audience-01
```

Stop checks the recorded PID, executable and process start time; it never stops a
different process by name. Use Stop before Deploy if the session is running in the background.

## Live presentation

1. Open localhost:3001. Turn **Transfer demo traffic ON**. Valid requests fail with 503.
2. The existing Northstar Watcher has a transfer-failure check. Use Run now after
   sufficient fresh transfer traffic exists; it retains its five-minute transfer window.
   The separate two-minute `/api/demo/error` window does NOT control this transfer bug.
3. Open the fresh investigation. Ask Grafana Assistant to investigate POST /api/transfers
   in this presentation's exact time range, using this session's GitHub branch.
   Do not reuse the intentional `/api/demo/error` simulation investigation as evidence.
4. Paste the generated session prompt in Grafana Assistant, replacing the investigation
   reference with the current conversation/link. Review the proposed change; approve
   publishing only when the target branch is the current `demo/session-*` branch.
5. Open the actual new PR. Show the code diff, regression test, GitHub Actions
   **Demo remediation validation**, and Grafana Change review. Do not promise that
   checks block merging unless GitHub branch protection/rulesets actually require them.
6. The owner reviews and merges in GitHub. No script here performs a merge.
7. Ctrl+C the broken app, then deploy the specific reviewed and merged PR:

```powershell
.\scripts\demo-session.ps1 -Action Deploy -Session audience-01 -PullRequest 2
```

Replace `2` with the actual new PR number; PR #1 belongs to an earlier presentation.
Deploy refuses an unmerged PR or a PR targeting another branch and runs tests before launch.
Turn transfer traffic ON again and confirm 201 responses, then Run now on the Watcher
after the old failures leave its actual transfer-check window. Do not call recovery
complete just because the PR merged or a build passed.

## Prompt (also generated with the exact branch for every session)

> Using this investigation's verified evidence, inspect gowthamsandaka/grafana-bank-demo
> on branch demo/session-audience-01. Reproduce the POST /api/transfers failure using
> valid transfer details. Identify and fix the smallest code defect on a NEW fix branch
> based on this session branch. Preserve demo traffic controls, telemetry and input
> validation. Run npm test and npm run build; add a focused regression test if needed.
> Open a PR targeting demo/session-audience-01 and cite this investigation and actual
> validation results. Ask before publishing. Do not merge or deploy. Do not target main.

## Reset for the next audience

Stop the previous session with Ctrl+C. Repeat Prepare with `audience-02`.
The new branch starts from the broken baseline, not the previous merged fix.
Previous branches and PRs remain as honest presentation history.

```powershell
.\scripts\demo-session.ps1 -Action Status -Session audience-01
```

## Important boundaries

- The baseline's failing valid-transfer test is intentional; a fix PR must turn it green.
- This application has the earlier demo UI, not the newer Northstar chat implementation.
- PR creation, investigation and review time are variable; keep a completed PR as a
  clearly labelled fallback rather than pretending it was created during the live slot.
- Never ask the Assistant to remove demo traffic or bypass a test to make the app green.
- Keep the reusable broken baseline unchanged. Use a new versioned baseline if it needs edits.
