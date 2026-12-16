import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const serverFile = fileURLToPath(new URL("../dist/server.js", import.meta.url));

async function startApp(t, envFile = "", onMessage) {
  const directory = await mkdtemp(path.join(tmpdir(), "grafana-bank-test-"));
  await writeFile(path.join(directory, ".env"), `PORT=0\nDATABASE_PATH=:memory:\n${envFile}`);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      !name.startsWith("OTEL_") && !["PORT", "HOST", "DATABASE_PATH"].includes(name),
    ),
  );
  const child = spawn(process.execPath, ["--env-file-if-exists=.env", serverFile], {
    cwd: directory,
    env,
    stdio: ["ignore", "pipe", "pipe", ...(onMessage ? ["ipc"] : [])],
  });
  if (onMessage) child.on("message", (message) => onMessage(message, child));
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  await waitFor(() => output.includes("Grafana Bank demo started") || child.exitCode !== null, 30_000);
  const startup = output.split("\n").filter(Boolean).map((line) => JSON.parse(line))
    .find((record) => record.message === "Grafana Bank demo started");
  assert.ok(startup, `App failed to start: ${errors}`);
  return { url: `http://127.0.0.1:${startup.port}`, startup, child };
}

async function waitFor(condition, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for app or telemetry");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("loads local settings and serves the bank without cloud credentials", async (t) => {
  const { url, startup } = await startApp(t);
  assert.equal(startup.telemetryExport, "disabled");
  const response = await fetch(`${url}/api/health`);
  assert.deepEqual(await response.json(), { status: "ok", service: "grafana-bank" });
  const simulation = await fetch(`${url}/api/demo/simulation`);
  assert.equal(simulation.status, 200);
  assert.equal((await simulation.json()).available, false);
});

test("chat validates input before model calls and exposes exact transaction lookup", async (t) => {
  const { url } = await startApp(t);
  for (const body of [
    {}, { message: " " }, { message: "x".repeat(501) },
    { message: "Hello", conversationId: "../invalid" },
    { message: "Hello", conversationId: 123 },
  ]) {
    const response = await fetch(`${url}/api/chat`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 400);
    assert.equal(typeof (await response.json()).error, "string");
  }
  const found = await (await fetch(`${url}/api/transactions/txn-demo-001`)).json();
  assert.equal(found.outcome, "found");
  assert.equal(found.transaction.id, "txn-demo-001");
  assert.equal(found.transaction.status, "posted");
  assert.deepEqual(await (await fetch(`${url}/api/transactions/missing-id`)).json(),
    { outcome: "not_found", transactionId: "missing-id" });
});

test("transfer traffic control validates input and can start and stop", async (t) => {
  const { url } = await startApp(t);
  const route = `${url}/api/demo/transfer-traffic`;
  assert.deepEqual(await (await fetch(route)).json(), { active: false });
  const update = (active) => fetch(route, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ active }),
  });
  assert.equal((await update("false")).status, 400);
  assert.deepEqual(await (await update(true)).json(), { active: true });
  assert.deepEqual(await (await update(true)).json(), { active: true });
  assert.deepEqual(await (await update(false)).json(), { active: false });
  assert.deepEqual(await (await fetch(route)).json(), { active: false });
});

test("deployment identity reports the supplied commit rather than an assumed local branch", async (t) => {
  const commit = "b".repeat(40);
  const { url } = await startApp(t, `DEMO_COMMIT=${commit}\nDEMO_BRANCH=main\n`);
  const deployment = await (await fetch(`${url}/api/demo/deployment`)).json();
  assert.equal(deployment.commit, commit);
  assert.equal(deployment.branch, "main");
  assert.equal(deployment.repository, "gowthamsandaka/grafana-bank-demo");
  assert.equal(deployment.lastTransferStatus, null);
  const transfer = await fetch(`${url}/api/transfers`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAccountId: "acct-demo-1001", toAccountId: "acct-demo-1002",
      amountCents: 1, note: "Deployment identity verification" }),
  });
  await fetch(`${url}/api/demo/transfer-traffic`, {
    method: "POST", headers: { "content-type": "application/json" }, body: '{"active":true}',
  });
  let latest = deployment;
  for (let attempt = 0; attempt < 50 && latest.lastTransferStatus === null; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    latest = await (await fetch(`${url}/api/demo/deployment`)).json();
  }
  assert.equal(latest.lastTransferStatus, transfer.status);
});

test("posts a valid transfer and updates both account balances", async (t) => {
  const { url } = await startApp(t);
  const before = await (await fetch(`${url}/api/accounts`)).json();
  const amountCents = 100;
  const response = await fetch(`${url}/api/transfers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fromAccountId: "acct-demo-1001",
      toAccountId: "acct-demo-1002",
      amountCents,
      note: "Grafana incident recovery demo",
    }),
  });

  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { status: "posted" });

  const after = await (await fetch(`${url}/api/accounts`)).json();
  assert.equal(
    after.find(({ id }) => id === "acct-demo-1001").balanceCents,
    before.find(({ id }) => id === "acct-demo-1001").balanceCents - amountCents,
  );
  assert.equal(
    after.find(({ id }) => id === "acct-demo-1002").balanceCents,
    before.find(({ id }) => id === "acct-demo-1002").balanceCents + amountCents,
  );
});

test("normal demo requests respect the requested healthy delay", async (t) => {
  const { url } = await startApp(t);
  const started = performance.now();
  const response = await fetch(`${url}/api/demo/slow?ms=100`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).delayMs, 100);
  assert.ok(performance.now() - started >= 80, "The endpoint must actually delay the request");
});

test("removed synthetic agent endpoint is unavailable while bank accounts remain healthy", async (t) => {
  const { url } = await startApp(t);
  const response = await fetch(`${url}/api/demo/agent`, { method: "POST" });
  assert.equal(response.status, 404);
  const accounts = await fetch(`${url}/api/accounts`);
  assert.equal(accounts.status, 200);
  assert.equal((await accounts.json()).length, 3);
});

test("demo service is normally available", async (t) => {
  const { url } = await startApp(t);
  assert.equal((await fetch(`${url}/api/demo/error`)).status, 200);
});

test("bank simulation requires local confirmation and communicates only with its parent process", async (t) => {
  const requests = [];
  let reject = false;
  const { url, child } = await startApp(t, "", (message, worker) => {
    requests.push(message);
    worker.send({ type: "simulation-result", id: message.id,
      ...(reject ? { error: "Another simulation is active" } : { accepted: true }) });
  });
  const send = (headers = {}, body = '{"scenario":"service","confirmed":true}') => fetch(`${url}/api/demo/simulation`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body,
  });
  assert.equal((await send()).status, 403);
  assert.equal((await send({ origin: "https://example.com", "x-demo-simulation": "confirmed" })).status, 403);
  assert.equal(requests.length, 0);
  assert.equal((await send({ origin: url, "x-demo-simulation": "confirmed" }, '{"scenario":"unknown","confirmed":true}')).status, 400);
  child.send({ type: "demo-status", status: { busy: false, pendingSimulation: false, error: null } });
  const result = await send({ origin: url, "x-demo-simulation": "confirmed" });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { accepted: true });
  assert.equal(requests.length, 1);
  assert.match(requests[0].id, /^[a-f0-9]{32}$/);
  assert.deepEqual({ ...requests[0], id: null }, { type: "simulate", id: null, scenario: "service", confirmed: true });
  reject = true;
  const rejected = await send({ origin: url, "x-demo-simulation": "confirmed" });
  assert.equal(rejected.status, 409);
  assert.deepEqual(await rejected.json(), { error: "Another simulation is active" });
  let status = await (await fetch(`${url}/api/demo/simulation`)).json();
  assert.equal(status.available, true);
  assert.equal(status.busy, false);
  assert.equal(status.phase, null);
  const phase = "Checking the simulation before publishing";
  child.send({ type: "demo-status", status: { busy: true, pendingSimulation: true, error: null, phase } });
  for (let attempt = 0; attempt < 50 && status.phase !== phase; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    status = await (await fetch(`${url}/api/demo/simulation`)).json();
  }
  assert.equal(status.phase, phase);
  assert.equal(status.busy, true);
  assert.equal(status.pendingSimulation, true);
});

test("exports bank actions as OTLP request traces, metrics, and correlated logs", async (t) => {
  const received = [];
  const collector = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    received.push({ url: request.url, body: JSON.parse(Buffer.concat(chunks).toString()) });
    response.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  collector.listen(0, "127.0.0.1");
  await once(collector, "listening");
  t.after(() => new Promise((resolve) => {
    collector.closeAllConnections();
    collector.close(resolve);
  }));
  const { url } = await startApp(t, [
    `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:${collector.address().port}`,
    "OTEL_EXPORTER_OTLP_PROTOCOL=http/json",
    "OTEL_TRACES_EXPORTER=otlp",
    "OTEL_METRICS_EXPORTER=otlp",
    "OTEL_LOGS_EXPORTER=otlp",
    "OTEL_BSP_SCHEDULE_DELAY=100",
    "OTEL_BLRP_SCHEDULE_DELAY=100",
    "OTEL_METRIC_EXPORT_INTERVAL=100",
    "OTEL_METRIC_EXPORT_TIMEOUT=100",
  ].join("\n"));
  assert.equal((await fetch(`${url}/api/demo/error?kind=temporary`)).status, 503);
  const lookupTraceId = "1".repeat(32);
  for (const [id, parent] of [["txn-demo-001", "2"], ["missing-id", "3"]]) {
    const lookup = await fetch(`${url}/api/transactions/${id}`, {
      headers: { traceparent: `00-${lookupTraceId}-${parent.repeat(16)}-01` },
    });
    assert.equal(lookup.status, 200);
    await lookup.json();
  }
  const observed = [];
  for (const [route, init] of [
    ["/api/transfers", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fromAccountId: "acct-demo-1001", toAccountId: "acct-demo-1002", amountCents: 1,
        note: "Scenario telemetry verification" }),
    }],
    ["/api/demo/slow?ms=100", undefined],
    ["/api/demo/error", undefined],
  ]) {
    const response = await fetch(`${url}${route}`, init);
    await response.arrayBuffer();
    observed.push({ route: route.split("?")[0], status: response.status });
  }
  const exportedMetrics = () => received.flatMap(({ body }) => body.resourceMetrics ?? [])
    .flatMap(({ scopeMetrics }) => scopeMetrics.flatMap(({ metrics }) => metrics));
  await waitFor(() => observed.every(({ route, status }) => exportedMetrics()
    .filter(({ name }) => name === "http_server_requests_total")
    .flatMap(({ sum }) => sum.dataPoints)
    .some(({ attributes }) => attributes.some(({ key, value }) => key === "route" && value.stringValue === route) &&
      attributes.some(({ key, value }) => key === "status_code" && String(value.intValue) === String(status)))));
  const activity = (await (await fetch(`${url}/api/demo/simulation`)).json()).activity;
  assert.ok(observed.every(({ route, status }) => activity.some((event) =>
    event.operation.endsWith(route) && event.status === status && event.durationMs >= 0)));
  await waitFor(() => ["/v1/traces", "/v1/metrics", "/v1/logs"]
    .every((endpoint) => received.some(({ url }) => url === endpoint)));
  await waitFor(() => {
    const spans = received.flatMap(({ body }) => body.resourceSpans ?? [])
      .flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans));
    return spans.some(({ name }) => name === "GET /api/accounts") &&
      spans.filter(({ name }) => name === "GET /api/demo/slow").length >= 2;
  }, 30_000);
  const resources = received.flatMap(({ body }) => body.resourceSpans ?? []);
  const spans = resources.flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans));
  const logs = received.flatMap(({ body }) => body.resourceLogs ?? [])
    .flatMap(({ scopeLogs }) => scopeLogs.flatMap(({ logRecords }) => logRecords));
  const metrics = exportedMetrics();
  const lookupSpans = spans.filter(({ name }) => name === "GET /api/transactions/:id");
  assert.equal(lookupSpans.length, 2);
  assert.ok(lookupSpans.every(({ traceId }) => traceId === lookupTraceId));
  assert.deepEqual(new Set(lookupSpans.map(({ parentSpanId }) => parentSpanId)),
    new Set(["2".repeat(16), "3".repeat(16)]));
  const lookupRoutes = metrics.filter(({ name }) => name === "http_server_requests_total")
    .flatMap(({ sum }) => sum.dataPoints).flatMap(({ attributes }) => attributes)
    .filter(({ key, value }) => key === "route" && value.stringValue.startsWith("/api/transactions/"));
  assert.ok(lookupRoutes.length > 0);
  assert.ok(lookupRoutes.every(({ value }) => value.stringValue === "/api/transactions/:id"));
  const errorSpan = spans.find(({ name }) => name === "GET /api/demo/error");
  assert.ok(errorSpan);
  assert.equal(errorSpan.kind, 2);
  assert.equal(errorSpan.status.code, 2);
  assert.ok(logs.some((log) => log.traceId === errorSpan.traceId
    && log.body.stringValue === "HTTP request completed with server error"));
  assert.ok(!spans.some(({ name, attributes }) => name === "POST /api/demo/agent" ||
    attributes.some(({ key }) => key === "gen_ai.agent.name")));
  assert.ok(!metrics.filter(({ name }) => name === "http_server_requests_total")
    .flatMap(({ sum }) => sum.dataPoints).some(({ attributes }) =>
      attributes.some(({ key, value }) => key === "route" && value.stringValue === "/api/demo/agent")));
  assert.ok(metrics.some(({ name }) => name === "bank_demo_errors_total"));
  assert.ok(resources.every(({ resource }) => resource.attributes
    .some(({ key, value }) => key === "service.name" && value.stringValue === "grafana-bank")));
});

test("reports a port conflict as failure instead of announcing successful startup", async (t) => {
  const occupied = createTcpServer();
  occupied.listen(0, "127.0.0.1");
  await once(occupied, "listening");
  t.after(() => new Promise((resolve) => occupied.close(resolve)));
  const child = spawn(process.execPath, [serverFile], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(occupied.address().port),
      DATABASE_PATH: ":memory:",
      OTEL_SDK_DISABLED: "true",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const [code] = await once(child, "exit");
  assert.equal(code, 1);
  assert.ok(output.includes("Unable to start Grafana Bank demo"));
  assert.ok(!output.includes('"message":"Grafana Bank demo started"'));
});
