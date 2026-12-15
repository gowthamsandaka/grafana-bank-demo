# Northstar Bank: one main branch, repeatable audiences

## The story

GitHub **main** is the deployed application's source. The controller checks main every
15 seconds, builds a clean checkout of its exact commit, validates it, and restarts the
bank. The app, controller and telemetry all identify that commit. There are no audience
branches in this flow.

The app and deployer run locally for this demonstration, but the code comes from GitHub
main. This is a local deployment of a fictional bank, not a hosted production service.

## Start once

In a PowerShell 7 terminal in this folder:

```powershell
.\scripts\start-main-demo.ps1
```

It reuses the saved encrypted telemetry token. Do not copy tokens into GitHub.
Only one bank should run on port 3001. Stop the old audience demo before using this flow.

- **Bank:** http://localhost:3001
- **Presenter controls:** http://localhost:3003
- **Source:** https://github.com/gowthamsandaka/grafana-bank-demo/tree/main
- **Watcher:** Northstar Bank health in the personal Grafana stack.

The controller refuses to stop an unmanaged application. It must remain running for
automatic deployment after merges. It does not create GitHub self-hosted runners or
send local ingestion credentials to GitHub Actions.

## Before the first audience

1. The setup PR must be reviewed and merged into main.
2. Start the controller and wait for **Deployed commit** to match **GitHub main**.
3. Confirm **Live transfer response: HTTP 201**. Real alternating one-cent transfers
   run every five seconds and remain active across deployments.
4. Confirm the Northstar Watcher is clear. If it is paused, use Run now or explicitly
   resume its existing five-minute schedule. A configured cadence is not proof it is active.

## Show / say: each presentation

### 1. Introduce the production-like issue

**Show:** Presenter controls → **Prepare production-issue PR**.
Open the generated reset PR's diff. It changes exactly one transfer-availability predicate.
Only after reviewing it, click **Approve and merge this deliberate demo defect** and accept
the confirmation. This merges into main normally; it does not bypass branch protection.

**Say:**

> "Our running application comes from GitHub main. I am deliberately introducing a small
> regression into this fictional demo repository. After it is merged and deployed,
> real valid transfer requests will fail. This is not a switch that fakes an error response."

The reset PR's valid-transfer test is expected to fail, along with the focused policy
unit test added by Grafana Assistant when present. The deployer accepts only these known
failures, with their expected assertion errors, when this exact reset PR was merged and
only the expected source file changed. Other failing releases are rejected. GitHub CI remains honestly red for the
intentional regression; it is not disguised as a passing release.

Wait for the deployed SHA to change and the live transfer response to become **HTTP 503**.

### 2. Watcher detects

**Show:** Northstar Bank health → Run now, then its fresh POST /api/transfers finding.

**Say:**

> "The Watcher detects failed transfers in the service telemetry. The running commit is
> attached to the logs and traces, so we can connect the observation to the deployed code."

The existing transfer check uses its own window, previously five minutes; it is not the
separate two-minute intentional `/api/demo/error` check. Use its actual current calibration.
Do not promise a one-minute schedule: the observed minimum schedule is five minutes.

### 3. Investigate

**Show:** The new transfer finding's Investigation. If it does not launch automatically,
click Investigate. Allow the investigation to query the fresh incident interval.

**Say:**

> "The Investigation checks metrics, logs and other available evidence to explain why
> transfers are failing. It can identify the deployed version and inspect the connected
> GitHub repository. We review its evidence before asking for a code change."

Do not reuse the previous synthetic `/api/demo/error` investigation as if it diagnosed this
source-code regression.

### 4. Grafana Assistant creates the repair PR

**Show:** Copy the current prompt from presenter controls into that Investigation's
Grafana Assistant conversation. It names the repository, main and actual deployed SHA.
Approve publishing when Grafana asks.

The Assistant can also proactively prepare the fix during an Investigation. If it has
already done so, open **Review** / **Proposed changes**, inspect the diff, and click
**Create PR**. Do not send the same repair request again or create a duplicate PR.

**Say:**

> "I am asking Grafana Assistant itself to fix the confirmed cause and open a PR targeting
> main. It should preserve the workload and observability, run the tests and explain its
> change. It must not silence an alert or remove a test just to make the symptoms disappear."

The fix branch is an ordinary temporary PR branch. The deployed code and PR target remain
main. The controller never authors the repair; only the deliberate reset is scripted.

### 5. Change review, human merge and deployment

**Show:** The actual new fix PR, its diff, GitHub validation and Grafana Change review.
Review the evidence, then merge the PR in GitHub when satisfied.

**Say:**

> "Change review examines the proposed change. I still review and merge it. After the merge,
> the deployer picks up main, runs the checks and starts that exact code version."

The controller does not auto-merge repair PRs. It validates and deploys a new main commit
only after it has already been merged. If validation fails, it reports the error and keeps
the previous process running whenever possible.

Wait for main and deployed SHA to match and for live transfers to return **HTTP 201**.
Then run the Watcher after old failures leave its actual observation window and verify
All clear. A merge or successful build alone is not proof of recovery.

## Second audience, later that day or another day

Leave main fixed after the first presentation. Before or during the next presentation,
use **Prepare production-issue PR** again. It creates a fresh, labelled reset PR against
the latest healthy main. Review and approve it, let main deploy, then repeat detection,
investigation, Grafana-authored repair PR, Change review, merge and recovery.

You do not reset Git history, force-push, undo an audience branch or reuse an old repair PR.
Every presentation has new telemetry, a new reset PR and a new Assistant repair PR.

## Important limits

- Review and merge only in `gowthamsandaka/grafana-bank-demo`, never an enterprise repo.
- If rules block the deliberately broken reset PR, stop and decide on an approved demo
  policy; the controller does not use administrator bypass.
- Keep the controller folder stable during a presentation. New main application commits
  deploy automatically; changes to the controller itself require a reviewed restart.
- The UI displays errors explicitly. Retry deployment only after reviewing the failure.
- A temporary GitHub connectivity failure does not stop the running bank. Once main
  can be checked again, a recovered polling error clears automatically if the deployed
  commit is still current. Explicit action errors and rejected new releases remain visible.
- Investigation, PR creation, CI, deployment and Watcher recovery take variable time.
  Use clearly labelled prior results as a fallback, not as pretend live output.
- The controlled reset recognizes the known policy predicate and its two focused
  regression tests. If later changes alter that contract, it stops for review instead
  of treating unrelated test failures as an approved demo defect.
