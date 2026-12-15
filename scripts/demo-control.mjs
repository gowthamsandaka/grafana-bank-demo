import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { existsSync, mkdirSync, openSync, closeSync } from "node:fs";
import { readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import {
  repository, policyPath, introduceDefect, matchesDeliberateDefect, assertResetPR, validationAccepted, getScenario, scenarios,
} from "./demo-release.mjs";

const execute = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stateDir = path.join(root, ".main-demo");
const stateFile = path.join(stateDir, "state.json");
const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");

async function command(program, args, cwd = root) {
  try {
    const result = await execute(program, args, {
      cwd, maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat" },
      windowsHide: true,
    });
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

export function createControlServer({ token, onAction, getStatus, html }) {
  return createServer(async (request, response) => {
    const host = request.headers.host;
    if (!["localhost:3003", "127.0.0.1:3003"].includes(host)) {
      response.writeHead(403).end("Unrecognized local host");
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    try {
      if (request.method === "GET" && request.url === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
        return;
      }
      if (request.method === "GET" && request.url === "/api/status") {
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(await getStatus()));
        return;
      }
      if (request.method === "POST" && ["/api/reset", "/api/merge-reset", "/api/deploy", "/api/simulate"].includes(request.url)) {
        if (request.headers["x-demo-control"] !== token ||
            (request.headers.origin && request.headers.origin !== `http://${host}`)) {
          response.writeHead(403).end("Use this demo's local control page");
          return;
        }
        let body = "";
        for await (const chunk of request) {
          body += chunk;
          if (Buffer.byteLength(body) > 2048) {
            response.writeHead(413).end("Request too large");
            return;
          }
        }
        let input;
        try { input = JSON.parse(body || "{}"); } catch {
          response.writeHead(400).end("Invalid JSON");
          return;
        }
        await onAction(request.url, input);
        response.writeHead(200, { "content-type": "application/json" }).end('{"accepted":true}');
        return;
      }
      response.writeHead(404).end("Not found");
    } catch (error) {
      console.error("Demo control action failed:", error.message);
      response.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ error: error.message }));
    }
  });
}

export function reconcileMainStatus(state, sha, failedInBackground) {
  if (sha !== state.deployedCommit) return false;
  if (failedInBackground && state.error !== null) {
    state.error = null;
    state.phase = state.deployedPhase;
  }
  return true;
}

async function main() {
  mkdirSync(stateDir, { recursive: true });
  const state = {
    repository, branch: "main", phase: "Starting", mainCommit: null,
    deployedCommit: null, deployedPhase: null, error: null, reset: null, app: null,
  };
  if (existsSync(stateFile)) state.reset = JSON.parse(await readFile(stateFile, "utf8")).reset ?? null;
  const save = async () => {
    await writeFile(`${stateFile}.tmp`, JSON.stringify({ reset: state.reset }, null, 2));
    await rename(`${stateFile}.tmp`, stateFile);
  };
  const token = randomBytes(32).toString("hex");
  let busy = false;
  let backgroundFailure = false;
  let bank = null;
  let failedCommit = null;

  async function exclusive(action, background = false) {
    if (busy) throw new Error("An operation is already running. Wait for its result.");
    busy = true;
    try { await action(); } catch (error) {
      backgroundFailure = background;
      state.phase = "Action failed";
      state.error = error.message;
      throw error;
    } finally { busy = false; }
  }
  async function fetchMain() {
    await checked("git", ["fetch", "origin", "main"]);
    const sha = await checked("git", ["rev-parse", "FETCH_HEAD"]);
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Cannot identify GitHub main.");
    state.mainCommit = sha;
    return sha;
  }
  const readPR = async (number) => JSON.parse(await checked("gh", [
    "pr", "view", String(number), "--repo", repository, "--json",
    "number,state,baseRefName,headRefName,headRefOid,mergeCommit,url",
  ]));

  async function validateCheckout(release, intentionalReset, scenario) {
    let build = await command(process.execPath, [npmCli, "run", "build"], release);
    if (build.code !== 0 && !existsSync(path.join(release, "node_modules"))) {
      await checked(process.execPath, [npmCli, "ci"], release);
      build = await command(process.execPath, [npmCli, "run", "build"], release);
    }
    if (build.code !== 0) throw new Error(`Build failed: ${build.output.slice(-3000)}`);
    const validation = await command(process.execPath, ["--test", "--test-reporter=tap", "test/*.test.mjs"], release);
    if (!validationAccepted(validation, intentionalReset, scenario)) {
      throw new Error(`Tests failed; refusing this release. ${validation.output.slice(-3000)}`);
    }
  }

  async function deploy() {
    const sha = await fetchMain();
    if (reconcileMainStatus(state, sha, backgroundFailure)) {
      backgroundFailure = false;
      return;
    }
    if (sha === failedCommit) return;
    state.error = null;
    state.phase = `Validating main ${sha.slice(0, 7)}`;
    try {
      const release = path.join(stateDir, "releases", sha);
      if (!existsSync(release)) {
        mkdirSync(path.dirname(release), { recursive: true });
        await checked("git", ["worktree", "add", "--detach", release, sha]);
      }
      if (await checked("git", ["rev-parse", "HEAD"], release) !== sha ||
          await checked("git", ["status", "--porcelain"], release)) {
        throw new Error("Release checkout is modified. Refusing deployment.");
      }
      if (!existsSync(path.join(release, policyPath))) {
        throw new Error("The main-based setup PR must be reviewed and merged before deployment.");
      }
      let intentionalReset = false;
      const scenario = state.reset?.scenario ?? "service";
      if (state.reset) {
        const pr = await readPR(state.reset.number);
        if (pr.state === "MERGED" && pr.baseRefName === "main" && pr.mergeCommit?.oid === sha) {
          const definition = getScenario(scenario);
          const changed = await checked("git", ["diff", "--name-only", state.reset.before, sha]);
          const before = await checked("git", ["show", `${state.reset.before}:${definition.path}`]);
          const after = await readFile(path.join(release, definition.path), "utf8");
          intentionalReset = changed === definition.path && matchesDeliberateDefect(before, after, scenario);
        }
      }
      await validateCheckout(release, intentionalReset, scenario);
      if (await fetchMain() !== sha) throw new Error("Main advanced during validation. Retry deployment of the new head.");
      if (!bank) {
        try {
          const existing = await fetch("http://127.0.0.1:3001/api/health", { signal: AbortSignal.timeout(2000) });
          if (existing.ok) throw new Error("Port 3001 already has an unmanaged app. Stop that demo first.");
        } catch (error) {
          if (error.message.includes("unmanaged app")) throw error;
          if (error.cause?.code !== "ECONNREFUSED") throw error;
        }
      } else {
        state.phase = "Restarting app from main";
        const stopped = new Promise((resolve) => bank.once("exit", resolve));
        bank.kill();
        await stopped;
      }
      const logFile = path.join(stateDir, "bank.log");
      const log = openSync(logFile, "a");
      bank = spawn(process.execPath, ["dist/server.js"], {
        cwd: release, stdio: ["ignore", log, log],
        env: {
          ...process.env, PORT: "3001", HOST: "127.0.0.1",
          DATABASE_PATH: path.join(stateDir, "bank.sqlite"),
          DEMO_COMMIT: sha, DEMO_BRANCH: "main", DEMO_DEPLOYED_AT: new Date().toISOString(),
          DEMO_CONTROL_TOKEN: token,
        },
        windowsHide: true,
      });
      closeSync(log);
      const launched = bank;
      launched.once("exit", (code, signal) => {
        if (bank !== launched) return;
        bank = null;
        state.deployedCommit = null;
        if (!busy) {
          failedCommit = sha;
          state.phase = "Bank process stopped unexpectedly";
          state.error = `Bank exited (${signal ?? code}). Review bank.log and retry deployment.`;
        }
      });
      let spawnError;
      launched.once("error", (error) => { spawnError = error; bank = null; });
      let ready = false;
      for (let attempt = 0; attempt < 50; attempt++) {
        if (spawnError) throw spawnError;
        if (!bank || bank.exitCode !== null) throw new Error(`App exited. See ${logFile}`);
        try {
          const response = await fetch("http://127.0.0.1:3001/api/demo/deployment", { signal: AbortSignal.timeout(2000) });
          if (response.ok && (await response.json()).commit === sha) { ready = true; break; }
        } catch (error) {
          if (error.cause?.code !== "ECONNREFUSED") throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (!ready) throw new Error(`App readiness timed out. See ${logFile}`);
      const traffic = await fetch("http://127.0.0.1:3001/api/demo/transfer-traffic", {
        method: "POST", headers: { "content-type": "application/json" }, body: '{"active":true}',
      });
      if (!traffic.ok) throw new Error("App started, but transfer workload could not be resumed.");
      state.deployedCommit = sha;
      state.deployedPhase = intentionalReset ? "Demo defect deployed from main" : "Main deployed; verify live transfer status below";
      state.phase = state.deployedPhase;
      state.error = null;
      failedCommit = null;
      console.log(`${state.phase}: ${sha}`);
    } catch (error) {
      failedCommit = sha;
      throw error;
    }
  }

  async function createReset(scenario = "service", replacePending = false) {
    const definition = getScenario(scenario);
    state.error = null;
    const sha = await fetchMain();
    if (sha !== state.deployedCommit) throw new Error("Wait until the latest main is deployed before introducing the next issue.");
    for (const [id, candidate] of Object.entries(scenarios)) {
      introduceDefect(await checked("git", ["show", `${sha}:${candidate.path}`]), id);
    }
    const source = await checked("git", ["show", `${sha}:${definition.path}`]);
    const broken = introduceDefect(source, scenario);
    if (state.reset) {
      const previous = await readPR(state.reset.number);
      if (previous.state === "OPEN") {
        if (!replacePending) throw new Error("The previous reset PR is still open. Review it instead of creating duplicates.");
        assertResetPR(previous, state.reset);
        await checked("gh", ["pr", "close", String(state.reset.number), "--repo", repository,
          "--comment", "Superseded by a newly confirmed in-bank simulation after the earlier operation did not complete. This regression was not merged."]);
        state.reset = null;
        await save();
      }
    }
    state.phase = "Creating deliberate demo regression PR";
    const id = `${Date.now()}-${randomBytes(3).toString("hex")}`;
    const branch = `demo/reset-${id}`;
    const worktree = path.join(stateDir, "resets", id);
    mkdirSync(path.dirname(worktree), { recursive: true });
    await checked("git", ["worktree", "add", "-b", branch, worktree, sha]);
    await writeFile(path.join(worktree, definition.path), `${broken.trim()}\n`);
    await checked("git", ["add", "--", definition.path], worktree);
    await checked("git", [
      "commit", "-m", `Demo reset: reproduce ${definition.name}`,
      "-m", `Intentional ${definition.name} defect in a fictional demo. The confirmed simulation continues until its source is repaired.`,
      "-m", "Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>",
    ], worktree);
    const head = await checked("git", ["rev-parse", "HEAD"], worktree);
    await checked("git", ["push", "-u", "origin", branch], worktree);
    const url = await checked("gh", [
      "pr", "create", "--repo", repository, "--base", "main", "--head", branch,
      "--title", `Demo simulation: ${definition.name}`,
      "--body", `Intentional regression for the fictional Northstar Bank demo only, explicitly confirmed through the bank simulation button. Changes only ${definition.path}. The regression test "${definition.requiredTest}" SHOULD FAIL. The local deployer accepts only this exact source change and its known assertion failures. Grafana Assistant must create the subsequent repair PR against main. No production service is involved.`,
    ], worktree);
    const match = url.match(/\/pull\/(\d+)$/);
    if (!match) throw new Error("Reset PR was requested, but its URL could not be verified. Check GitHub before retrying.");
    state.reset = { number: Number(match[1]), url, branch, head, before: sha, scenario };
    await save();
    state.phase = "Reset PR ready; review it before approving the intentional defect";
  }

  const html = '<!doctype html><title>Northstar Bank simulation service</title><p>Simulation service is running. <a href="http://localhost:3001">Open Northstar Bank</a>.</p>';
  const server = createControlServer({
    token, html,
    getStatus: async () => {
      try {
        const response = await fetch("http://127.0.0.1:3001/api/demo/deployment", { signal: AbortSignal.timeout(2000) });
        if (!response.ok) throw new Error(`Bank metadata returned HTTP ${response.status}`);
        state.app = await response.json();
        state.appError = null;
      } catch (error) { state.app = null; state.appError = error.message; }
      return { ...state, busy };
    },
    onAction: async (action, input) => {
      if (action === "/api/simulate") {
        getScenario(input.scenario);
        if (input.confirmed !== true) throw new Error("Confirm the deliberate demo code change first.");
        if (busy) throw new Error("A simulation or deployment is already running.");
        void exclusive(async () => {
          await createReset(input.scenario, true);
          state.phase = "Validating the confirmed simulation before merge";
          const checkout = path.join(stateDir, "resets", state.reset.branch.slice("demo/reset-".length));
          await validateCheckout(checkout, true, input.scenario);
          if (await fetchMain() !== state.reset.before) throw new Error("Main advanced during simulation preparation. Review the unmerged simulation PR.");
          assertResetPR(await readPR(state.reset.number), state.reset);
          state.phase = "Introducing confirmed simulation";
          await checked("gh", ["pr", "merge", String(state.reset.number), "--repo", repository, "--merge",
            "--match-head-commit", state.reset.head]);
          failedCommit = null;
          await deploy();
        }).catch((error) => console.error("Simulation failed:", error.message));
        return;
      }
      return exclusive(async () => {
      if (action === "/api/reset") return createReset();
      if (action === "/api/merge-reset") {
        if (!state.reset || input.head !== state.reset.head || input.number !== state.reset.number) {
          throw new Error("The reset approval does not match the displayed PR.");
        }
        assertResetPR(await readPR(state.reset.number), state.reset);
        await checked("gh", ["pr", "merge", String(state.reset.number), "--repo", repository, "--merge",
          "--match-head-commit", state.reset.head]);
        state.phase = "Reset merged; deployment will follow automatically";
        failedCommit = null;
        return;
      }
      failedCommit = null;
      await deploy();
      });
    },
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(3003, "127.0.0.1", resolve);
  });
  console.log("Northstar main demo control: http://localhost:3003");
  const poll = setInterval(() => {
    if (!busy) void exclusive(deploy, true).catch((error) => console.error("Main deployment:", error.message));
  }, 15_000);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
    clearInterval(poll);
    if (bank && bank.exitCode === null) bank.kill();
    server.close();
  });
  await exclusive(deploy, true).catch((error) => console.error("Initial deployment:", error.message));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
