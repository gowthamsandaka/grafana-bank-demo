import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { introduceDefect, matchesDeliberateDefect, assertResetPR, validationAccepted, getScenario, isSimulationRequest } from "../scripts/demo-release.mjs";
import { deploymentRetryPending, reconcileMainStatus, promoteValidatedSimulation, runQueuedSimulation, waitForBankStartup } from "../scripts/demo-control.mjs";

test("slow bank startup survives refused and timed-out probes and resumes traffic only on the correct commit", async () => {
  let time = 0;
  const traffic = [];
  const launched = { process: { exitCode: null, signalCode: null }, error: null };
  await waitForBankStartup(launched, "repair", {
    now: () => time, sleep: async (ms) => { time += ms; },
    request: async (url) => {
      if (url.endsWith("transfer-traffic")) {
        traffic.push(time);
        return { ok: true };
      }
      if (time < 5000) throw Object.assign(new Error("Connection refused"), { cause: { code: "ECONNREFUSED" } });
      if (time < 12000) throw Object.assign(new Error("Slow probe"), { name: "TimeoutError" });
      return { ok: true, json: async () => ({ commit: time < 20000 ? "old" : "repair" }) };
    },
  });
  assert.deepEqual(traffic, [20000]);
});

test("a startup exceeding its deadline can complete on the same process on the next check", async () => {
  let time = 0;
  let ready = false;
  let resumed = 0;
  const launched = { process: { exitCode: null, signalCode: null }, error: null };
  const options = {
    now: () => time, sleep: async (ms) => { time += ms; },
    request: async (url) => {
      if (url.endsWith("transfer-traffic")) { resumed++; return { ok: true }; }
      return { ok: true, json: async () => ({ commit: ready ? "repair" : "old" }) };
    },
  };
  await assert.rejects(waitForBankStartup(launched, "repair", options), /next check will reuse this process/);
  assert.equal(time, 120000);
  assert.equal(resumed, 0);
  ready = true;
  await waitForBankStartup(launched, "repair", options);
  assert.equal(resumed, 1);
});

test("startup reports process exit, unexpected probe errors and rejected traffic instead of success", async () => {
  const launched = { process: { exitCode: 1, signalCode: null }, error: null };
  await assert.rejects(waitForBankStartup(launched, "repair"), /Bank exited/);
  launched.process.exitCode = null;
  const failure = new Error("Invalid deployment response");
  await assert.rejects(waitForBankStartup(launched, "repair", {
    request: async () => { throw failure; },
  }), (error) => error === failure);
  await assert.rejects(waitForBankStartup(launched, "repair", {
    request: async (url) => url.endsWith("transfer-traffic")
      ? { ok: false } : { ok: true, json: async () => ({ commit: "repair" }) },
  }), /Could not resume/);
});

test("a simulation queued behind a failed main deployment preserves its actual error", async () => {
  const state = { error: null, pendingSimulation: true };
  let releasePoll;
  const poll = new Promise((resolve) => { releasePoll = resolve; });
  let started = false;
  const queued = runQueuedSimulation(poll, state, () => { started = true; });
  state.error = "Build failed; refusing deployment.";
  state.pendingSimulation = false;
  releasePoll();
  await queued;
  assert.equal(started, false);
  assert.equal(state.error, "Build failed; refusing deployment.");
});

test("an accepted queued simulation runs after a successful poll or deployment, and an explicit retry can proceed", async () => {
  let attempts = 0;
  const state = { error: null, pendingSimulation: false };
  await runQueuedSimulation(Promise.resolve(), state, () => { attempts++; });
  state.error = "Previous simulation failed";
  await runQueuedSimulation(null, state, () => { attempts++; });
  assert.equal(attempts, 2);
});

function simulationCheckout(t) {
  const root = mkdtempSync(path.join(tmpdir(), "northstar-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).trim();
  git("init", "--quiet");
  git("config", "user.name", "Release test");
  git("config", "user.email", "release@example.invalid");
  writeFileSync(path.join(root, ".gitignore"), "dist/\n");
  writeFileSync(path.join(root, "policy.ts"), "return amount > 0;\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "Healthy fixture");
  const base = git("rev-parse", "HEAD");
  const checkout = path.join(root, "candidate");
  git("worktree", "add", "--detach", checkout, base);
  writeFileSync(path.join(checkout, "policy.ts"), "return amount < 0;\n");
  git("-C", checkout, "add", "policy.ts");
  git("-C", checkout, "commit", "--quiet", "-m", "Validated fixture");
  const tree = git("-C", checkout, "rev-parse", "HEAD^{tree}");
  const commit = git("commit-tree", tree, "-p", base, "-m", "Published fixture");
  mkdirSync(path.join(checkout, "dist"));
  writeFileSync(path.join(checkout, "dist", "validated-build.txt"), "validated broken policy");
  return { git, checkout, release: path.join(root, "release"), base, tree, commit };
}

test("simulation promotion keeps built artifacts while checking out the exact published source tree", async (t) => {
  const fixture = simulationCheckout(t);
  const { checkout, release, commit, tree, git } = fixture;
  await promoteValidatedSimulation(checkout, release, commit, tree);
  assert.equal(existsSync(checkout), false);
  assert.equal(git("-C", release, "rev-parse", "HEAD"), commit);
  assert.equal(git("-C", release, "status", "--porcelain"), "");
  assert.equal(readFileSync(path.join(release, "dist", "validated-build.txt"), "utf8"), "validated broken policy");
});

test("simulation promotion rejects a changed checkout and a different published source tree", async (t) => {
  const { checkout, release, commit, tree, base } = simulationCheckout(t);
  await assert.rejects(promoteValidatedSimulation(checkout, release, base, tree), /differs from the validated/);
  writeFileSync(path.join(checkout, "policy.ts"), "unvalidated change\n");
  await assert.rejects(promoteValidatedSimulation(checkout, release, commit, tree), /checkout changed/);
  assert.equal(existsSync(release), false);
  assert.equal(existsSync(checkout), true);
});

test("a failed deployment retries after cooldown without blocking a newer main", () => {
  const failure = { commit: "failed", retryAt: 60_000 };
  assert.equal(deploymentRetryPending(failure, "failed", 59_999), true);
  assert.equal(deploymentRetryPending(failure, "failed", 60_000), false);
  assert.equal(deploymentRetryPending(failure, "failed", 60_001), false);
  assert.equal(deploymentRetryPending(failure, "new", 1), false);
  assert.equal(deploymentRetryPending(null, "new", 1), false);
});

test("successful main sync clears a recovered polling error but preserves action and new-release errors", () => {
  const state = {
    deployedCommit: "current", deployedPhase: "Main deployed; verify live transfer status below",
    phase: "Action failed", error: "GitHub temporarily unavailable",
  };
  assert.equal(reconcileMainStatus(state, "new", true), false);
  assert.equal(state.error, "GitHub temporarily unavailable");
  assert.equal(reconcileMainStatus(state, "current", false), true);
  assert.equal(state.error, "GitHub temporarily unavailable");
  assert.equal(reconcileMainStatus(state, "current", true), true);
  assert.equal(state.error, null);
  assert.equal(state.phase, "Main deployed; verify live transfer status below");
  state.phase = "Reset PR ready";
  assert.equal(reconcileMainStatus(state, "current", true), true);
  assert.equal(state.phase, "Reset PR ready");
  state.deployedPhase = "Demo defect deployed from main";
  state.phase = "Action failed";
  state.error = "GitHub temporarily unavailable";
  assert.equal(reconcileMainStatus(state, "current", true), true);
  assert.equal(state.error, null);
  assert.equal(state.phase, "Demo defect deployed from main");
});

test("reset changes only the known healthy predicate and refuses an already-broken policy", () => {
  const source = "export function isTransferAvailable(amountCents: number): boolean {\n  return amountCents > 0;\n}\n";
  const broken = introduceDefect(source);
  assert.equal(broken.replace("return amountCents < 0;", "return amountCents > 0;"), source);
  assert.throws(() => introduceDefect(broken), /expected healthy/);
  assert.throws(() => introduceDefect(source + source), /expected healthy/);
});

test("only the exact approved reset PR targeting main can be merged", () => {
  const reset = { number: 2, branch: "demo/reset-example", head: "a".repeat(40) };
  const pr = { number: 2, state: "OPEN", baseRefName: "main", headRefName: reset.branch, headRefOid: reset.head };
  assert.doesNotThrow(() => assertResetPR(pr, reset));
  for (const change of [{ baseRefName: "demo/session-audience-01" }, { headRefOid: "b".repeat(40) }, { state: "MERGED" }, { number: 3 }]) {
    assert.throws(() => assertResetPR({ ...pr, ...change }, reset), /identity changed/);
  }
});

test("exact reset comparison tolerates Windows checkout line endings but not other code changes", () => {
  const before = "export function isTransferAvailable(amountCents: number): boolean {\n  return amountCents > 0;\n}\n";
  const after = introduceDefect(before);
  assert.equal(matchesDeliberateDefect(before, after.replaceAll("\n", "\r\n")), true);
  assert.equal(matchesDeliberateDefect(before.replaceAll("\n", "\r\n"), after), true);
  assert.equal(matchesDeliberateDefect(before, before), false);
  assert.equal(matchesDeliberateDefect(before, after + "// unrelated change\n"), false);
});

test("a failing release is accepted only for the exact expected deliberately merged reset", () => {
  const expected = {
    code: 1,
    output: "not ok 3 - posts a valid transfer and updates both account balances\n  503 !== 201\n# fail 1\n",
  };
  assert.equal(validationAccepted({ code: 0, output: "# fail 0" }, false), true);
  assert.equal(validationAccepted(expected, true), true);
  assert.equal(validationAccepted(expected, false), false);
  assert.equal(validationAccepted({ ...expected, output: expected.output.replace("# fail 1", "# fail 2") }, true), false);
  assert.equal(validationAccepted({ ...expected, output: expected.output.replace("503 !== 201", "500 !== 201") }, true), false);
  assert.equal(validationAccepted({ ...expected, output: expected.output.replace("posts a valid transfer and updates both account balances", "unrelated test") }, true), false);
  const withPolicyTest = {
    code: 1,
    output: expected.output.replace("# fail 1", "# Subtest: isTransferAvailable allows only positive amounts\nnot ok 4 - isTransferAvailable allows only positive amounts\n  false !== true\n# fail 2"),
  };
  assert.equal(validationAccepted(withPolicyTest, true), true);
  assert.equal(validationAccepted(withPolicyTest, false), false);
  assert.equal(validationAccepted({ ...withPolicyTest, output: withPolicyTest.output.replace("false !== true", "503 !== 201") }, true), false);
  assert.equal(validationAccepted({ ...withPolicyTest, output: withPolicyTest.output.replaceAll("isTransferAvailable allows only positive amounts", "unrelated test") }, true), false);
});

test("each simulation rejects unrelated changes and failures from another scenario", () => {
  assert.equal(validationAccepted({ code: 0, output: "# fail 0\n" }, true), false);
  assert.equal(validationAccepted({ code: 0, output: "# fail 0\n" }, false), true);
  for (const [id, assertion] of [["latency", "2500 !== 100"], ["errors-400", "400 !== 201"], ["service-errors", "500 !== 200"]]) {
    const scenario = getScenario(id);
    const source = `export function policy() {\n  ${scenario.healthy}\n}\n`;
    const broken = introduceDefect(source, id);
    assert.equal(matchesDeliberateDefect(source, broken, id), true);
    assert.equal(matchesDeliberateDefect(source, broken + "// extra\n", id), false);
    assert.throws(() => introduceDefect(broken, id), /expected healthy/);
    const result = { code: 1, output: `not ok 1 - ${scenario.requiredTest}\n  ${assertion}\n# fail 1\n` };
    assert.equal(validationAccepted(result, true, id), true);
    assert.equal(validationAccepted(result, false, id), false);
    assert.equal(validationAccepted(result, true, id === "latency" ? "service-errors" : "latency"), false);
  }
  assert.throws(() => getScenario("toString"), /Unknown simulation/);
});

test("parent accepts only confirmed known simulation IPC messages", () => {
  const message = { type: "simulate", id: "a".repeat(32), scenario: "service", confirmed: true };
  for (const scenario of ["service", "errors-400", "latency", "service-errors"]) {
    assert.equal(isSimulationRequest({ ...message, scenario }), true);
  }
  for (const invalid of [null, [], {}, { ...message, confirmed: false }, { ...message, id: "../bad" },
    { ...message, scenario: "toString" }, { ...message, scenario: "agent" }, { ...message, type: "deploy" }]) {
    assert.equal(isSimulationRequest(invalid), false);
  }
});
