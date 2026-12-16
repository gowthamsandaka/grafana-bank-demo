import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, openSync, closeSync } from "node:fs";
import { readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { repository, scenarios, getScenario, introduceDefect, matchesDeliberateDefect,
  validationAccepted, isSimulationRequest } from "./demo-release.mjs";

const execute = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stateDir = path.join(root, ".main-demo");
const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
const environment = () => ({ ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GH_PROMPT_DISABLED: "1" });

async function command(program, args, cwd = root) {
  try {
    const result = await execute(program, args, { cwd, env: environment(), windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
    return { code: 0, output: result.stdout + result.stderr, stdout: result.stdout.trim() };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, output: (error.stdout ?? "") + (error.stderr ?? "") };
  }
}
async function checked(program, args, cwd) {
  const result = await command(program, args, cwd);
  if (result.code !== 0) throw new Error(`${program} ${args[0]} failed: ${result.output.slice(-4000)}`);
  return result.stdout;
}
async function github(method, endpoint, body) {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", ["api", "--method", method, `repos/${repository}/${endpoint}`, "--input", "-"], {
      cwd: root, env: environment(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    let errors = "";
    child.once("error", reject);
    child.stdin.once("error", reject);
    child.stdout.on("data", (chunk) => {
      if (output.length + chunk.length > 2 * 1024 * 1024) {
        child.kill();
        reject(new Error("GitHub API response exceeded the expected size."));
      } else output += chunk;
    });
    child.stderr.on("data", (chunk) => { errors = (errors + chunk).slice(-4000); });
    child.once("close", (code) => {
      if (code !== 0) { reject(new Error(`GitHub ${method} ${endpoint} failed: ${errors}`)); return; }
      try { resolve(JSON.parse(output)); } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(body));
  });
}
function objectSha(result) {
  if (!/^[a-f0-9]{40}$/.test(result?.sha ?? "")) throw new Error("GitHub returned an invalid object identity.");
  return result.sha;
}

export function reconcileMainStatus(state, sha, failedInBackground) {
  if (sha !== state.deployedCommit) return false;
  if (failedInBackground && state.error !== null) {
    state.error = null;
    state.phase = state.deployedPhase;
  }
  return true;
}

export function deploymentRetryPending(failure, sha, now = Date.now()) {
  return failure?.commit === sha && now < failure.retryAt;
}

export async function waitForBankStartup(launched, commit, {
  request = fetch, now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 120_000,
} = {}) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (launched.error) throw launched.error;
    if (launched.process.exitCode !== null || launched.process.signalCode !== null) {
      throw new Error("Bank exited during startup.");
    }
    let ready = false;
    try {
      const result = await request("http://127.0.0.1:3001/api/demo/deployment", {
        signal: AbortSignal.timeout(2000),
      });
      ready = result.ok && (await result.json()).commit === commit;
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED" && error.name !== "TimeoutError") throw error;
    }
    if (ready) {
      const traffic = await request("http://127.0.0.1:3001/api/demo/transfer-traffic", {
        method: "POST", headers: { "content-type": "application/json" }, body: '{"active":true}',
        signal: AbortSignal.timeout(5000),
      });
      if (!traffic.ok) throw new Error("Could not resume real transfer traffic.");
      return;
    }
    await sleep(200);
  }
  throw new Error("Bank startup did not become ready within 120 seconds; the next check will reuse this process.");
}

export async function runQueuedSimulation(pendingPoll, state, action) {
  if (pendingPoll) {
    await pendingPoll;
    if (state.error !== null) return;
  }
  await action();
}

export async function assertValidatedCheckout(checkout, tree) {
  if (await checked("git", ["rev-parse", "HEAD^{tree}"], checkout) !== tree ||
      await checked("git", ["status", "--porcelain"], checkout)) {
    throw new Error("Validated simulation checkout changed; refusing artifact reuse.");
  }
}

export async function promoteValidatedSimulation(checkout, release, commit, tree) {
  await assertValidatedCheckout(checkout, tree);
  if (await checked("git", ["rev-parse", `${commit}^{tree}`], checkout) !== tree) {
    throw new Error("Published simulation differs from the validated source.");
  }
  await checked("git", ["checkout", "--detach", commit], checkout);
  mkdirSync(path.dirname(release), { recursive: true });
  await checked("git", ["worktree", "move", checkout, release], path.dirname(checkout));
}

async function main() {
  mkdirSync(stateDir, { recursive: true });
  const stateFile = path.join(stateDir, "state.json");
  const state = {
    repository, mainCommit: null, deployedCommit: null, deployedPhase: null,
    phase: "Starting", error: null, reset: null, busy: false, pendingSimulation: false,
  };
  if (existsSync(stateFile)) state.reset = JSON.parse(await readFile(stateFile, "utf8")).reset ?? null;
  const save = async () => {
    await writeFile(`${stateFile}.tmp`, JSON.stringify({ reset: state.reset }, null, 2));
    await rename(`${stateFile}.tmp`, stateFile);
  };
  let bank = null;
  let startingBank = null;
  let failedDeployment = null;
  let backgroundOperation = null;
  let backgroundFailure = false;
  let stopping = false;
  const publishStatus = () => {
    const status = { ...state, busy: state.busy && state.phase !== state.deployedPhase };
    if (bank?.connected) bank.send({ type: "demo-status", status }, (error) => {
      if (error && !stopping) console.error("Bank status delivery failed:", error.message);
    });
  };
  const setPhase = (phase) => {
    state.phase = phase;
    console.log(`[${new Date().toISOString()}] ${phase}`);
    publishStatus();
  };
  async function exclusive(action, background = false) {
    if (state.busy) throw new Error("An operation is already running.");
    state.busy = true;
    publishStatus();
    try { await action(); } catch (error) {
      backgroundFailure = background;
      state.pendingSimulation = false;
      state.phase = "Action failed";
      state.error = error.message;
      throw error;
    } finally { state.busy = false; publishStatus(); }
  }
  async function fetchMain() {
    await checked("git", ["fetch", "origin", "main"]);
    const sha = await checked("git", ["rev-parse", "FETCH_HEAD"]);
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Cannot identify GitHub main.");
    state.mainCommit = sha;
    return sha;
  }
  async function validateCheckout(checkout, intentional, scenario = "service") {
    setPhase(intentional ? "Building the simulation" : "Building the application update");
    let build = await command(process.execPath, [npmCli, "run", "build"], checkout);
    if (build.code !== 0 && !existsSync(path.join(checkout, "node_modules")) &&
        /Cannot find (?:module|package|type definition file)|(?:tsc|vite)[^\r\n]*(?:not found|not recognized)/i.test(build.output)) {
      setPhase("Preparing application dependencies");
      await checked(process.execPath, [npmCli, "ci", "--prefer-offline"], checkout);
      setPhase(intentional ? "Building the simulation" : "Building the application update");
      build = await command(process.execPath, [npmCli, "run", "build"], checkout);
    }
    if (build.code !== 0) throw new Error(`Build failed: ${build.output.slice(-3000)}`);
    setPhase(intentional ? "Checking the simulation before publishing" : "Checking the application update");
    const result = await command(process.execPath, ["--test", "--test-reporter=tap", "test/*.test.mjs"], checkout);
    if (!validationAccepted(result, intentional, scenario)) throw new Error(`Tests failed; refusing deployment. ${result.output.slice(-3000)}`);
  }
  async function simulate(scenario) {
    const definition = getScenario(scenario);
    state.error = null;
    setPhase("Preparing the requested simulation");
    const before = await fetchMain();
    if (before !== state.deployedCommit) throw new Error("Wait for the latest main to finish deploying.");
    for (const [id, policy] of Object.entries(scenarios)) {
      introduceDefect(await checked("git", ["show", `${before}:${policy.path}`]), id);
    }
    const original = await checked("git", ["show", `${before}:${definition.path}`]);
    const broken = `${introduceDefect(original, scenario).trim()}\n`;
    const checkout = path.join(stateDir, "simulations", `${Date.now()}-${randomBytes(3).toString("hex")}`);
    mkdirSync(path.dirname(checkout), { recursive: true });
    await checked("git", ["worktree", "add", "--detach", checkout, before]);
    let promoted = false;
    try {
      await writeFile(path.join(checkout, definition.path), broken);
      await checked("git", ["add", "--", definition.path], checkout);
      await checked("git", ["-c", "user.name=Copilot", "-c",
        "user.email=223556219+Copilot@users.noreply.github.com", "commit", "-m",
        "Validate the requested demo simulation\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"], checkout);
      const validatedTree = await checked("git", ["rev-parse", "HEAD^{tree}"], checkout);
      await validateCheckout(checkout, true, scenario);
      await assertValidatedCheckout(checkout, validatedTree);
      if (await fetchMain() !== before) throw new Error("Main advanced during validation. No bad change was published; try again.");
      const baseTree = await checked("git", ["rev-parse", `${before}^{tree}`]);
      setPhase("Publishing the confirmed simulation");
      const blob = await github("POST", "git/blobs", { content: Buffer.from(broken).toString("base64"), encoding: "base64" });
      const tree = await github("POST", "git/trees", {
        base_tree: baseTree, tree: [{ path: definition.path, mode: "100644", type: "blob", sha: objectSha(blob) }],
      });
      if (objectSha(tree) !== validatedTree) throw new Error("GitHub source differs from the validated simulation.");
      const commit = await github("POST", "git/commits", {
        message: `Demo simulation: ${definition.name}\n\nConfirmed deliberate regression in the fictional bank only.\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`,
        tree: objectSha(tree), parents: [before],
      });
      const sha = objectSha(commit);
      state.reset = { scenario, before, commit: sha, createdAt: new Date().toISOString() };
      await save();
      await github("PATCH", "git/refs/heads/main", { sha, force: false });
      state.pendingSimulation = true;
      failedDeployment = null;
      if (await fetchMain() !== sha) throw new Error("Main advanced after publishing. The newest version will be validated separately.");
      const release = path.join(stateDir, "releases", sha);
      setPhase("Starting the validated simulation");
      await promoteValidatedSimulation(checkout, release, sha, validatedTree);
      promoted = true;
      await deploy({ commit: sha, tree: validatedTree });
    } finally {
      if (!promoted && existsSync(checkout)) await checked("git", ["worktree", "remove", "--force", checkout]);
    }
  }
  function onBankMessage(message, source) {
    if (!isSimulationRequest(message)) {
      console.error("Rejected invalid bank simulation message.");
      return;
    }
    if (state.pendingSimulation || (state.busy && state.phase !== state.deployedPhase)) {
      source.send({ type: "simulation-result", id: message.id, error: "A simulation or deployment is already running." },
        (error) => { if (error) console.error("Simulation acknowledgement failed:", error.message); });
      return;
    }
    state.pendingSimulation = true;
    setPhase("Preparing the requested simulation");
    const pendingPoll = backgroundOperation;
    void runQueuedSimulation(pendingPoll, state, () => exclusive(() => simulate(message.scenario)))
      .catch((error) => console.error("Simulation failed:", error.message));
    source.send({ type: "simulation-result", id: message.id, accepted: true },
      (error) => { if (error) console.error("Simulation acknowledgement failed:", error.message); });
  }
  async function deploy(validated) {
    const sha = await fetchMain();
    if (reconcileMainStatus(state, sha, backgroundFailure)) { backgroundFailure = false; return; }
    if (startingBank?.commit === sha && bank === startingBank.process &&
        bank.exitCode === null && bank.signalCode === null) {
      state.error = null;
      setPhase("Waiting for the repaired application to become ready");
      await finishStartup(startingBank);
      return;
    }
    if (deploymentRetryPending(failedDeployment, sha)) return;
    state.error = null;
    setPhase("Preparing the application update");
    try {
      const release = path.join(stateDir, "releases", sha);
      if (!existsSync(release)) {
        mkdirSync(path.dirname(release), { recursive: true });
        await checked("git", ["worktree", "add", "--detach", release, sha]);
      }
      if (await checked("git", ["rev-parse", "HEAD"], release) !== sha ||
          await checked("git", ["status", "--porcelain"], release)) throw new Error("Release checkout is modified.");
      let intentional = false;
      const scenario = state.reset?.scenario ?? "service";
      if (state.reset?.commit === sha) {
        const definition = getScenario(scenario);
        const changed = await checked("git", ["diff", "--name-only", state.reset.before, sha]);
        const before = await checked("git", ["show", `${state.reset.before}:${definition.path}`]);
        intentional = changed === definition.path &&
          matchesDeliberateDefect(before, await readFile(path.join(release, definition.path), "utf8"), scenario);
      }
      if (validated?.commit === sha && intentional) {
        await assertValidatedCheckout(release, validated.tree);
      } else {
        await validateCheckout(release, intentional, scenario);
      }
      if (await fetchMain() !== sha) throw new Error("Main advanced during deployment validation. Retry the new head.");
      setPhase(intentional ? "Starting the validated simulation" : "Starting the repaired application");
      if (bank) {
        const stopped = new Promise((resolve) => bank.once("exit", resolve));
        bank.kill();
        await stopped;
      } else {
        try {
          const existing = await fetch("http://127.0.0.1:3001/api/health", { signal: AbortSignal.timeout(2000) });
          if (existing.ok) throw new Error("An unmanaged bank already uses port 3001. Stop it before starting this bank.");
        } catch (error) {
          if (error.cause?.code !== "ECONNREFUSED") throw error;
        }
      }
      const log = openSync(path.join(stateDir, "bank.log"), "a");
      bank = spawn(process.execPath, ["dist/server.js"], {
        cwd: release, stdio: ["ignore", log, log, "ipc"], windowsHide: true,
        env: {
          ...process.env, PORT: "3001", HOST: "127.0.0.1", DATABASE_PATH: path.join(stateDir, "bank.sqlite"),
          DEMO_COMMIT: sha, DEMO_BRANCH: "main", DEMO_DEPLOYED_AT: new Date().toISOString(),
        },
      });
      closeSync(log);
      const launched = bank;
      launched.on("message", (message) => onBankMessage(message, launched));
      const startup = { process: launched, commit: sha, intentional, error: null };
      startingBank = startup;
      launched.once("error", (error) => { startup.error = error; });
      launched.once("exit", (code, signal) => {
        if (bank !== launched) return;
        bank = null;
        state.deployedCommit = null;
        if (!state.busy && !stopping) {
          failedDeployment = { commit: sha, retryAt: Date.now() + 60_000 };
          state.phase = "Bank process stopped unexpectedly";
          state.error = `Bank exited (${signal ?? code}). Check its runtime log.`;
        }
      });
      await finishStartup(startup);
    } catch (error) {
      failedDeployment = { commit: sha, retryAt: Date.now() + 60_000 };
      throw error;
    }
  }
  async function finishStartup(startup) {
    await waitForBankStartup(startup, startup.commit);
    state.deployedCommit = startup.commit;
    state.pendingSimulation = false;
    state.deployedPhase = startup.intentional ? "Simulation active" : "Application deployed";
    state.phase = state.deployedPhase;
    state.error = null;
    failedDeployment = null;
    startingBank = null;
    console.log(`${state.phase}: ${startup.commit}`);
  }
  console.log("Northstar Bank: http://localhost:3001 (background automation has no HTTP listener)");
  const poll = setInterval(() => {
    if (!state.busy && !state.pendingSimulation) {
      backgroundOperation = exclusive(deploy, true)
        .catch((error) => console.error("Deployment:", error.message))
        .finally(() => { backgroundOperation = null; });
    }
  }, 15_000);
  const status = setInterval(publishStatus, 1000);
  status.unref();
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
    stopping = true;
    clearInterval(poll);
    clearInterval(status);
    if (bank && bank.exitCode === null) bank.kill();
  });
  await exclusive(deploy, true).catch((error) => console.error("Initial deployment:", error.message));
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
