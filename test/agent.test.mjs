import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { createDatabase, getTransaction, listAccounts, listTransactions } from "../dist/database.js";

let BankAgent;
let AgentBusyError;
let finishTelemetry;
let origin;
let unavailable = false;
let delayMs = 0;
let bankRequests = 0;
let bank;
let collector;
const received = [];
const db = createDatabase(":memory:");
const spans = () => received.flatMap((body) => body.resourceSpans ?? [])
  .flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans));
const attribute = (span, name) => span.attributes.find(({ key }) => key === name)?.value;

async function waitForSpan(predicate) {
  const deadline = Date.now() + 10_000;
  while (!spans().some(predicate)) {
    assert.ok(Date.now() < deadline, "Timed out waiting for agent telemetry");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return spans().find(predicate);
}

before(async () => {
  collector = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    received.push(JSON.parse(Buffer.concat(chunks).toString()));
    response.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  collector.listen(0, "127.0.0.1");
  await once(collector, "listening");
  Object.assign(process.env, {
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collector.address().port}`,
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
    OTEL_TRACES_EXPORTER: "otlp", OTEL_METRICS_EXPORTER: "otlp", OTEL_LOGS_EXPORTER: "otlp",
    OTEL_BSP_SCHEDULE_DELAY: "100", OTEL_BLRP_SCHEDULE_DELAY: "100",
    OTEL_METRIC_EXPORT_INTERVAL: "100", OTEL_METRIC_EXPORT_TIMEOUT: "100",
  });
  ({ BankAgent, AgentBusyError } = await import("../dist/agent.js"));
  ({ finishTelemetry } = await import("../dist/telemetry.js"));
  bank = createServer(async (request, response) => {
    bankRequests++;
    response.setHeader("content-type", "application/json");
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (unavailable) {
      response.writeHead(503).end('{"error":"Test bank unavailable"}');
      return;
    }
    const url = new URL(request.url, origin);
    if (url.pathname === "/api/accounts") response.end(JSON.stringify(listAccounts(db)));
    else if (url.pathname === "/api/transactions") {
      response.end(JSON.stringify(listTransactions(db, url.searchParams.get("accountId"))));
    } else {
      const id = decodeURIComponent(url.pathname.split("/").at(-1));
      const transaction = getTransaction(db, id);
      response.end(JSON.stringify(transaction ? { outcome: "found", transaction }
        : { outcome: "not_found", transactionId: id }));
    }
  });
  bank.listen(0, "127.0.0.1");
  await once(bank, "listening");
  origin = `http://127.0.0.1:${bank.address().port}`;
});

after(async () => {
  await finishTelemetry?.();
  db.close();
  for (const server of [bank, collector]) {
    server?.closeAllConnections();
    if (server) await new Promise((resolve) => server.close(resolve));
  }
});

function fakeRuntime(execute, reportUsage = true, disconnectError) {
  const handlers = new Map();
  const seen = { configs: [], prompts: [], disconnected: 0 };
  const client = {
    async createSession(config) {
      seen.configs.push(config);
      return {
        on(name, handler) { handlers.set(name, handler); },
        async sendAndWait({ prompt }) {
          seen.prompts.push(prompt);
          const answer = await execute(config.tools.definitions);
          handlers.get("assistant.message")?.({ data: { content: answer } });
          if (reportUsage) handlers.get("assistant.usage")?.({
            timestamp: new Date().toISOString(),
            data: { model: "test-model", inputTokens: 123, outputTokens: 17, duration: 7.5 },
          });
          return { data: { content: answer } };
        },
        async disconnect() {
          seen.disconnected++;
          if (disconnectError) throw disconnectError;
        },
        async abort() {},
      };
    },
    async stop() {},
  };
  return { agent: new BankAgent(client), seen };
}

async function invoke(tools, name, args) {
  const { context, ROOT_CONTEXT } = await import("@opentelemetry/api");
  return JSON.parse(await context.with(ROOT_CONTEXT, () =>
    tools.find((tool) => tool.name === name).handler(args, { toolCallId: `test-${name}` })));
}

test("exact holder lookup never substitutes all balances for a missing customer", async () => {
  const { agent, seen } = fakeRuntime(async (tools) => {
    const missing = await invoke(tools, "get_customer_balance", { holder: "Gowtham Sandaka" });
    assert.deepEqual(missing.accounts, []);
    assert.equal(missing.outcome, "not_found");
    const known = await invoke(tools, "get_customer_balance", { holder: "  alex MORGAN  " });
    assert.equal(known.accounts.length, 1);
    assert.equal(known.accounts[0].balanceCents, 284650);
    return "No matching customer found for Gowtham Sandaka.";
  });
  const result = await agent.run("What is Gowtham Sandaka's balance?", origin, "missing-customer");
  assert.equal(result.status, "ok");
  assert.deepEqual(result.usage, { inputTokens: 123, outputTokens: 17 });
  assert.equal(result.model, "test-model");
  assert.equal(seen.configs[0].enableConfigDiscovery, false);
  assert.ok(seen.configs[0].tools.availableTools.every((tool) => tool.startsWith("custom:")));
  const permission = seen.configs[0].permissions.onRequest;
  assert.equal(permission({ kind: "custom-tool", toolName: "get_customer_balance" }).kind, "approve-once");
  assert.equal(permission({ kind: "custom-tool", toolName: "shell" }).kind, "reject");
  assert.equal(permission({ kind: "custom-tool", toolName: "get_customer_balance", managedApprovalRequired: true }).kind, "reject");
  assert.equal(seen.disconnected, 1);
});

test("reads actual transaction status and reports the bounded activity coverage", async () => {
  const { agent, seen } = fakeRuntime(async (tools) => {
    const found = await invoke(tools, "get_transaction_status", { transactionId: "txn-demo-001" });
    assert.equal(found.transaction.status, "posted");
    const missing = await invoke(tools, "get_transaction_status", { transactionId: "no-such-id" });
    assert.equal(missing.outcome, "not_found");
    const report = await invoke(tools, "get_customer_activity_report", { holder: "Alex Morgan" });
    assert.equal(report.activity[0].transactionCount, 3);
    assert.equal(report.activity[0].debitCents, 11092);
    return "The requested ledger entry is posted.";
  }, false);
  const first = await agent.run("Check txn-demo-001", origin, "ledger-conversation");
  assert.equal(first.usage, null);
  await agent.run("Explain that status", origin, "ledger-conversation");
  assert.match(seen.prompts[1], /Check txn-demo-001/);
  assert.match(seen.prompts[1], /currentUserMessage/);
});

test("an actual HTTP failure exports failed agent and correlated tool spans, not success", async () => {
  const { agent } = fakeRuntime(async (tools) =>
    invoke(tools, "get_customer_balance", { holder: "Alex Morgan" }));
  unavailable = true;
  try {
    await assert.rejects(agent.run("Alex Morgan balance", origin, "failed-api"), /HTTP 503/);
  } finally {
    unavailable = false;
  }
  const failedAgent = await waitForSpan((span) =>
    span.name === "invoke_agent northstar-assistant" &&
    attribute(span, "gen_ai.conversation.id")?.stringValue === "failed-api");
  assert.equal(failedAgent.status.code, 2);
  assert.match(attribute(failedAgent, "gen_ai.input.messages").stringValue, /Alex Morgan balance/);
  const failedTool = spans().find(({ name, status }) =>
    name === "execute_tool get_customer_balance" && status.code === 2);
  assert.ok(failedTool);
  assert.equal(failedTool.traceId, failedAgent.traceId);
  assert.equal(failedTool.parentSpanId, failedAgent.spanId);
  assert.ok(spans().some(({ name, traceId, parentSpanId, status }) =>
    name === "bank.api.read" && traceId === failedAgent.traceId
      && parentSpanId === failedTool.spanId && status.code === 2));
  const generation = spans().find(({ name }) => name === "chat test-model");
  assert.ok(generation);
  assert.equal(BigInt(generation.endTimeUnixNano) - BigInt(generation.startTimeUnixNano), 7_500_000n);
  assert.ok(generation.attributes.some(({ key, value }) =>
    key === "gen_ai.usage.input_tokens" && value.intValue === 123));
  const missingTool = spans().find((span) =>
    span.name === "execute_tool get_customer_balance" &&
    attribute(span, "bank.lookup.outcome")?.stringValue === "not_found");
  assert.ok(missingTool);
  assert.notEqual(missingTool.status.code, 2);
});

test("slow real tool requests retain successful status, conversation text and measured latency", async () => {
  const answer = "Alex Morgan's balance was read from the bank.";
  const { agent } = fakeRuntime(async (tools) => {
    await invoke(tools, "get_customer_balance", { holder: "Alex Morgan" });
    return answer;
  });
  delayMs = 200;
  let result;
  try {
    result = await agent.run("Read Alex Morgan's balance", origin, "slow-api");
  } finally {
    delayMs = 0;
  }
  assert.equal(result.status, "ok");
  assert.ok(result.latencyMs >= 180, "Turn latency must include the actual API wait");
  const root = await waitForSpan((span) =>
    span.name === "invoke_agent northstar-assistant" &&
    attribute(span, "gen_ai.conversation.id")?.stringValue === "slow-api");
  assert.equal(root.status.code, 1);
  assert.match(attribute(root, "gen_ai.input.messages").stringValue, /Read Alex Morgan/);
  assert.equal(JSON.parse(attribute(root, "gen_ai.output.messages").stringValue)[0].parts[0].content, answer);
  const tool = spans().find((span) => span.name === "execute_tool get_customer_balance"
    && span.traceId === root.traceId);
  assert.equal(tool.status.code, 1);
  assert.ok(BigInt(tool.endTimeUnixNano) - BigInt(tool.startTimeUnixNano) >= 180_000_000n);
});

test("busy conversations return a distinguishable conflict and unlock after completion", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const { agent } = fakeRuntime(() => pending, false);
  const active = agent.run("First", origin, "busy-conversation");
  try {
    await assert.rejects(agent.run("Second", origin, "busy-conversation"), AgentBusyError);
  } finally {
    release("Completed");
    await active;
  }
  assert.equal((await agent.run("Third", origin, "busy-conversation")).status, "ok");
});

test("capacity eviction preserves a recently used conversation instead of creation order", async () => {
  const { agent, seen } = fakeRuntime(async () => "Answer", false);
  await agent.run("Remember this", origin, "active-conversation");
  for (let index = 0; index < 19; index++) {
    await agent.run("Hello", origin, `idle-conversation-${index}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 5));
  await agent.run("Still here", origin, "active-conversation");
  await agent.run("New arrival", origin, "new-conversation");
  await agent.run("Continue", origin, "active-conversation");
  assert.match(seen.prompts.at(-1), /Remember this/);
});

test("dot-segment transaction IDs cannot resolve to the ledger list", async () => {
  const before = bankRequests;
  for (const transactionId of [".", ".."]) {
    const { agent } = fakeRuntime((tools) =>
      invoke(tools, "get_transaction_status", { transactionId }));
    await assert.rejects(agent.run("Check this ID", origin), /valid transaction ID/);
  }
  assert.equal(bankRequests, before);
});

test("failed session cleanup is recorded as failure rather than a successful turn", async () => {
  const { agent } = fakeRuntime(async () => "A model answer", true, new Error("Disconnect failed"));
  await assert.rejects(agent.run("Hello", origin, "failed-disconnect"), /Disconnect failed/);
  const root = await waitForSpan((span) =>
    span.name === "invoke_agent northstar-assistant" &&
    attribute(span, "gen_ai.conversation.id")?.stringValue === "failed-disconnect");
  assert.equal(root.status.code, 2);
});
