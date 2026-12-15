import assert from "node:assert/strict";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { test } from "node:test";
import { introduceDefect, matchesDeliberateDefect, assertResetPR, validationAccepted, getScenario } from "../scripts/demo-release.mjs";
import { createControlServer, reconcileMainStatus } from "../scripts/demo-control.mjs";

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

test("latency and agent resets reject unrelated changes and failures from another scenario", () => {
  for (const [id, assertion] of [["latency", "2500 !== 100"], ["agent", "503 !== 200"]]) {
    const scenario = getScenario(id);
    const source = `export function policy() {\n  ${scenario.healthy}\n}\n`;
    const broken = introduceDefect(source, id);
    assert.equal(matchesDeliberateDefect(source, broken, id), true);
    assert.equal(matchesDeliberateDefect(source, broken + "// extra\n", id), false);
    assert.throws(() => introduceDefect(broken, id), /expected healthy/);
    const result = { code: 1, output: `not ok 1 - ${scenario.requiredTest}\n  ${assertion}\n# fail 1\n` };
    assert.equal(validationAccepted(result, true, id), true);
    assert.equal(validationAccepted(result, false, id), false);
    assert.equal(validationAccepted(result, true, id === "agent" ? "latency" : "agent"), false);
  }
  assert.throws(() => getScenario("toString"), /Unknown simulation/);
});

test("local presenter mutations require a same-origin approval token and valid JSON", async (t) => {
  const actions = [];
  const server = createControlServer({
    token: "test-token", html: "<h1>Local demo</h1>",
    getStatus: async () => ({ branch: "main" }),
    onAction: async (route, body) => actions.push({ route, body }),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const send = (headers = {}, body = "{}") => new Promise((resolve, reject) => {
    const request = httpRequest(`${url}/api/reset`, {
      method: "POST",
      headers: { host: "localhost:3003", "content-type": "application/json", ...headers },
    }, (response) => {
      response.resume();
      response.once("end", () => resolve({ status: response.statusCode }));
    });
    request.once("error", reject);
    request.end(body);
  });
  assert.equal((await send()).status, 403);
  assert.equal((await send({ "x-demo-control": "test-token", origin: "https://example.com" })).status, 403);
  assert.equal((await send({ "x-demo-control": "test-token" }, "{bad")).status, 400);
  assert.equal(actions.length, 0);
  assert.equal((await send({ "x-demo-control": "test-token", origin: "http://localhost:3003" })).status, 200);
  assert.deepEqual(actions, [{ route: "/api/reset", body: {} }]);
});
