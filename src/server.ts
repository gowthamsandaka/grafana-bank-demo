import { context, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import {
  demoMeter as meter,
  demoTracer as tracer,
  emitLog,
  finishTelemetry,
  markSpanError,
} from "./telemetry.js";
import express, { type ErrorRequestHandler, type Response } from "express";
import { isTransferAvailable } from "./transfer-policy.js";
import { demoDelayMs } from "./latency-policy.js";
import { isAgentToolAvailable } from "./agent-policy.js";
import { AgentBusyError, BankAgent } from "./agent.js";
import { transferAmountCeiling } from "./transfer-limit.js";
import { isDemoServiceAvailable } from "./service-policy.js";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDatabase,
  createDemoTransaction,
  createTransfer,
  listAccounts,
  listTransactions,
  getTransaction,
} from "./database.js";

const app = express();
const port = Number(process.env.PORT ?? 3001);
const databasePath =
  process.env.DATABASE_PATH ?? path.resolve("data/grafana-bank.sqlite");
mkdirSync(path.dirname(databasePath), { recursive: true });
const db = createDatabase(databasePath);
const agent = new BankAgent();
const httpRequestCounter = meter.createCounter("http_server_requests_total", {
  description: "Number of HTTP requests handled by the demo service",
});
const httpRequestDuration = meter.createHistogram("http_server_request_duration_ms", {
  description: "HTTP request duration for the demo service",
  unit: "ms",
});
const transferCounter = meter.createCounter("bank_transfers_total", {
  description: "Number of completed demo bank transfers",
});
const demoErrorCounter = meter.createCounter("bank_demo_errors_total", {
  description: "Number of intentionally triggered demo errors",
});
const demoLatency = meter.createHistogram("bank_demo_latency_ms", {
  description: "Latency of intentionally delayed demo requests",
  unit: "ms",
});
const agentToolCalls = meter.createCounter("gen_ai_agent_tool_calls_total");
const agentDuration = meter.createHistogram("gen_ai_client_operation_duration", { unit: "s" });
type WorkerStatus = { busy: boolean; pendingSimulation: boolean; error: string | null };
let workerStatus: WorkerStatus = { busy: true, pendingSimulation: false, error: null };
const pendingSimulations = new Map<string, { response: Response; timer: NodeJS.Timeout }>();
const simulationActivity: { at: string; operation: string; status: number; durationMs: number }[] = [];
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
process.on("message", (message: unknown) => {
  if (!record(message)) { emitLog("warn", "Rejected invalid deployment message"); return; }
  if (message.type === "demo-status" && record(message.status)) {
    const status = message.status;
    if (typeof status.busy === "boolean" && typeof status.pendingSimulation === "boolean" &&
        (status.error === null || typeof status.error === "string")) {
      workerStatus = { busy: status.busy, pendingSimulation: status.pendingSimulation, error: status.error };
    } else emitLog("warn", "Rejected malformed deployment status");
  } else if (message.type === "simulation-result" && typeof message.id === "string") {
    const pending = pendingSimulations.get(message.id);
    if (!pending) { emitLog("warn", "Received an expired simulation response"); return; }
    pendingSimulations.delete(message.id);
    clearTimeout(pending.timer);
    if (typeof message.error === "string") pending.response.status(409).json({ error: message.error });
    else if (message.accepted === true) pending.response.json({ accepted: true });
    else pending.response.status(502).json({ error: "Invalid simulation acknowledgement" });
  } else emitLog("warn", "Unrecognized deployment message");
});
process.on("disconnect", () => {
  emitLog("error", "Automatic deployment connection closed");
  for (const { response, timer } of pendingSimulations.values()) {
    clearTimeout(timer);
    response.status(503).json({ error: "Automatic deployment disconnected. Check status before trying again." });
  }
  pendingSimulations.clear();
});

app.use(express.json({ limit: "16kb" }));

app.use((request, response, next) => {
  const route = /^\/api\/transactions\/[^/]+\/?$/.test(request.path)
    ? "/api/transactions/:id"
    : request.path.startsWith("/api/") ? request.path : "/*";
  const parentContext = propagation.extract(context.active(), request.headers);
  const startedAt = performance.now();
  const span = tracer.startSpan(`${request.method} ${route}`, {
    kind: SpanKind.SERVER,
    attributes: {
      "http.request.method": request.method,
      "http.route": route,
      "server.address": "grafana-bank",
    },
  }, parentContext);

  context.with(trace.setSpan(parentContext, span), () => {
    response.once("finish", () => {
      const duration = performance.now() - startedAt;
      if (["/api/transfers", "/api/demo/slow", "/api/demo/error", "/api/demo/agent"].includes(route)) {
        simulationActivity.unshift({
          at: new Date().toISOString(), operation: `${request.method} ${route}`,
          status: response.statusCode, durationMs: Math.round(duration),
        });
        simulationActivity.length = Math.min(simulationActivity.length, 30);
      }
      const attributes = {
        method: request.method,
        route,
        status_code: response.statusCode,
      };
      httpRequestCounter.add(1, attributes);
      httpRequestDuration.record(duration, attributes);
      span.setAttribute("http.response.status_code", response.statusCode);
      if (response.statusCode >= 500) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        emitLog("warn", "HTTP request completed with server error", attributes);
      } else {
        emitLog("info", "HTTP request completed", attributes);
      }
      span.end();
    });
    next();
  });
});

app.get("/api/health", (_request, response) => {
  db.prepare("SELECT 1").get();
  response.json({ status: "ok", service: "grafana-bank" });
});

app.get("/api/accounts", (_request, response, next) => {
  try {
    response.json(listAccounts(db));
  } catch (error) {
    next(error);
  }
});

app.get("/api/transactions", (request, response, next) => {
  try {
    const accountId =
      typeof request.query.accountId === "string"
        ? request.query.accountId
        : undefined;
    response.json(listTransactions(db, accountId));
  } catch (error) {
    next(error);
  }
});

app.get("/api/transactions/:id", (request, response, next) => {
  try {
    const transaction = getTransaction(db, request.params.id);
    response.json(transaction ? { outcome: "found", transaction }
      : { outcome: "not_found", transactionId: request.params.id });
  } catch (error) {
    next(error);
  }
});

app.post("/api/chat", async (request, response, next) => {
  try {
    const { message, conversationId } = request.body ?? {};
    if (typeof message !== "string" || message.trim() === "" || message.length > 500) {
      response.status(400).json({ error: "message must be 1-500 characters" });
      return;
    }
    if (conversationId !== undefined &&
        (typeof conversationId !== "string" || !/^[\w-]{1,64}$/.test(conversationId))) {
      response.status(400).json({ error: "conversationId must be 1-64 letters, digits, underscores or hyphens" });
      return;
    }
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Bank server is not listening");
    const result = await agent.run(message.trim(), `http://127.0.0.1:${address.port}`, conversationId);
    response.json(result);
  } catch (error) {
    if (error instanceof AgentBusyError) {
      emitLog("warn", "Bank assistant request rejected", { reason: error.message });
      response.status(409).json({ error: error.message });
      return;
    }
    next(error);
  }
});

app.post("/api/transfers", (request, response, next) => {
  const { fromAccountId, toAccountId, amountCents, note } = request.body ?? {};
  if (
    typeof fromAccountId !== "string" ||
    typeof toAccountId !== "string" ||
    fromAccountId === toAccountId ||
    !Number.isSafeInteger(amountCents) ||
    amountCents <= 0 ||
    amountCents > transferAmountCeiling() ||
    typeof note !== "string" ||
    note.trim().length === 0 ||
    note.length > 100
  ) {
    response.status(400).json({ error: "Invalid transfer details" });
    return;
  }

  if (!isTransferAvailable(amountCents)) {
    emitLog("error", "Transfer availability policy rejected a valid request", {
      code_path: "src/transfer-policy.ts",
    });
    response.status(503).json({ error: "Transfer service unavailable" });
    return;
  }

  try {
    createTransfer(db, fromAccountId, toAccountId, amountCents, note.trim());
    transferCounter.add(1, { outcome: "success" });
    emitLog("info", "Demo transfer posted", { outcome: "success" });
    response.status(201).json({ status: "posted" });
  } catch (error) {
    if (error instanceof Error && error.message === "account_not_found") {
      response.status(404).json({ error: "Account not found" });
      return;
    }
    if (error instanceof Error && error.message === "insufficient_funds") {
      transferCounter.add(1, { outcome: "rejected" });
      emitLog("warn", "Demo transfer rejected", { outcome: "insufficient_funds" });
      response.status(409).json({ error: "Insufficient funds" });
      return;
    }
    next(error);
  }
});

app.post("/api/demo/activity", (_request, response, next) => {
  try {
    for (let index = 0; index < 3; index += 1) {
      createDemoTransaction(db);
    }
    response.status(201).json({ generated: 3 });
  } catch (error) {
    next(error);
  }
});

let transferTraffic: NodeJS.Timeout | undefined;
let nextTransferForward = true;
let lastTransferStatus: number | null = null;
let lastTransferAt: string | null = null;
let lastSlowDelayMs: number | null = null;
let lastAgentStatus: number | null = null;
let lastServiceStatus: number | null = null;

app.get("/api/demo/deployment", (_request, response) => {
  response.json({
    repository: "gowthamsandaka/grafana-bank-demo",
    branch: process.env.DEMO_BRANCH ?? "local",
    commit: process.env.DEMO_COMMIT ?? "unversioned",
    deployedAt: process.env.DEMO_DEPLOYED_AT ?? null,
    transferTraffic: Boolean(transferTraffic),
    lastTransferStatus,
    lastTransferAt,
    lastSlowDelayMs,
    lastAgentStatus,
    lastServiceStatus,
  });
});

if (process.env.DEMO_BASELINE !== "off") {
  setInterval(() => {
    const address = server.address();
    if (!address || typeof address === "string") return;
    for (const route of ["/api/accounts", "/api/demo/slow?ms=150", "/api/demo/agent", "/api/demo/error"]) {
      void fetch(`http://127.0.0.1:${address.port}${route}`, {
        method: route === "/api/demo/agent" ? "POST" : "GET",
      })
        .then(async (result) => {
          const body = await result.json();
          if (route.startsWith("/api/demo/slow")) lastSlowDelayMs = body.delayMs;
          if (route === "/api/demo/agent") lastAgentStatus = result.status;
          if (route === "/api/demo/error") lastServiceStatus = result.status;
          if (!result.ok) throw new Error(`HTTP ${result.status} on ${route}`);
        })
        .catch((error: unknown) => emitLog("error", "Remediation baseline traffic failed", {
          error: error instanceof Error ? error.message : String(error),
        }));
    }
  }, 15_000).unref();
}

async function sendDemoTransfer(): Promise<void> {
  const address = server.address();
  if (!address || typeof address === "string") return;
  const from = nextTransferForward ? "acct-demo-1001" : "acct-demo-1002";
  const to = nextTransferForward ? "acct-demo-1002" : "acct-demo-1001";
  nextTransferForward = !nextTransferForward;
  try {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/transfers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fromAccountId: from, toAccountId: to, amountCents: 1,
        note: "Repeatable remediation demo traffic",
      }),
    });
    await result.arrayBuffer();
    lastTransferStatus = result.status;
    lastTransferAt = new Date().toISOString();
    emitLog(result.ok ? "info" : "warn", "Remediation demo transfer completed", {
      status_code: result.status,
    });
  } catch (error) {
    emitLog("error", "Remediation demo traffic failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

app.get("/api/demo/transfer-traffic", (_request, response) => {
  response.json({ active: Boolean(transferTraffic) });
});

app.post("/api/demo/transfer-traffic", (request, response) => {
  if (typeof request.body?.active !== "boolean") {
    response.status(400).json({ error: "active must be a boolean" });
    return;
  }
  if (request.body.active && !transferTraffic) {
    void sendDemoTransfer();
    transferTraffic = setInterval(() => void sendDemoTransfer(), 5_000);
    transferTraffic.unref();
    emitLog("info", "Remediation demo transfer traffic started");
  } else if (!request.body.active && transferTraffic) {
    clearInterval(transferTraffic);
    transferTraffic = undefined;
    emitLog("info", "Remediation demo transfer traffic stopped");
  }
  response.json({ active: Boolean(transferTraffic) });
});

app.get("/api/demo/simulation", (_request, response) => {
  const available = Boolean(process.send && process.connected);
  response.json({
    available, ...workerStatus,
    error: available ? workerStatus.error : "Automatic deployment is not connected.",
    app: { lastTransferStatus, lastSlowDelayMs, lastAgentStatus, lastServiceStatus },
    activity: simulationActivity,
  });
});

app.post("/api/demo/simulation", (request, response) => {
  const address = server.address();
  const localPort = address && typeof address !== "string" ? address.port : port;
  const hosts = [`localhost:${localPort}`, `127.0.0.1:${localPort}`];
  if (!hosts.includes(request.headers.host ?? "") ||
      request.headers.origin !== `http://${request.headers.host}` ||
      request.headers["x-demo-simulation"] !== "confirmed") {
    emitLog("warn", "Rejected simulation request from an unrecognized origin");
    response.status(403).json({ error: "Use the simulation buttons in this local bank." });
    return;
  }
  const scenario: unknown = request.body?.scenario;
  if (!["service", "errors-400", "latency", "service-errors", "agent"].some((value) => value === scenario) ||
      request.body?.confirmed !== true) {
    response.status(400).json({ error: "Choose and confirm a supported simulation." });
    return;
  }
  if (!process.send || !process.connected) {
    response.status(503).json({ error: "Automatic deployment is not connected." });
    return;
  }
  const id = randomBytes(16).toString("hex");
  const timer = setTimeout(() => {
    pendingSimulations.delete(id);
    emitLog("error", "Simulation acknowledgement timed out");
    response.status(504).json({ error: "Simulation acknowledgement timed out. Check status before trying again." });
  }, 10_000);
  pendingSimulations.set(id, { response, timer });
  process.send({ type: "simulate", id, scenario, confirmed: true }, (error) => {
    if (error && pendingSimulations.delete(id)) {
      clearTimeout(timer);
      emitLog("error", "Simulation request delivery failed", { error: error.message });
      response.status(503).json({ error: "Could not deliver the simulation request." });
    }
  });
});

app.get("/api/demo/slow", async (request, response) => {
  const requestedDelay = Number(request.query.ms ?? 1_500);
  const delayMs = Number.isFinite(requestedDelay)
    ? demoDelayMs(Math.floor(requestedDelay))
    : 1_500;
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  demoLatency.record(delayMs, { scenario: "slow" });
  response.json({ scenario: "slow", delayMs });
});

app.get("/api/demo/error", (request, response) => {
  if (request.query.kind !== "temporary" && isDemoServiceAvailable()) {
    response.json({ status: "ok", scenario: "service" });
    return;
  }
  const scenario =
    request.query.kind === "temporary" ? "temporary" : "service-unavailable";
  demoErrorCounter.add(1, { scenario });
  response.status(request.query.kind === "temporary" ? 503 : 500).json({
    error: "Simulated demo failure",
    scenario,
    message: "This endpoint intentionally returns 503 for observability demos.",
  });
});

app.post("/api/demo/agent", async (_request, response, next) => {
  try {
    const result = await tracer.startActiveSpan(
      "demo-agent.run",
      {
        attributes: {
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.agent.name": "northstar-simulation-agent",
          "gen_ai.provider.name": "grafana-bank-demo",
          "gen_ai.request.model": "simulated-bank-assistant",
        },
      },
      async (span) => {
        const startedAt = performance.now();
        let outcome = "error";
        try {
          const available = isAgentToolAvailable();
          if (!available) {
            span.setStatus({ code: SpanStatusCode.ERROR, message: "Account tool unavailable" });
            span.addEvent("demo-agent.tool_call", { "tool.name": "list_demo_accounts", "tool.success": false });
            emitLog("error", "Simulated agent account tool unavailable", { code_path: "src/agent-policy.ts", outcome: "error" });
            return { error: "Simulated agent account tool unavailable. No external model was called." };
          }
          const accounts = listAccounts(db);
          outcome = "success";
          span.setAttribute("gen_ai.usage.input_tokens", 118);
          span.setAttribute("gen_ai.usage.output_tokens", 42);
          span.addEvent("demo-agent.tool_call", {
            "tool.name": "list_demo_accounts",
            "tool.success": true,
          });
          return {
            answer: `The demo bank has ${accounts.length} sample accounts. No external AI model was called.`,
            model: "simulated-bank-assistant",
          };
        } finally {
          const attributes = {
            "gen_ai.agent.name": "northstar-simulation-agent",
            "gen_ai.operation.name": "invoke_agent",
            outcome,
          };
          agentToolCalls.add(1, attributes);
          agentDuration.record((performance.now() - startedAt) / 1000, attributes);
          span.end();
        }
      },
    );
    response.status("error" in result ? 503 : 200).json(result);
  } catch (error) {
    next(error);
  }
});

const currentFile = fileURLToPath(import.meta.url);
const currentDirectory = path.dirname(currentFile);
const webDirectory = path.resolve(currentDirectory, "../web-dist");
if (existsSync(webDirectory)) {
  app.use(express.static(webDirectory));
  app.get("/{*path}", (_request, response) => {
    response.sendFile(path.join(webDirectory, "index.html"));
  });
}

const errors: ErrorRequestHandler = (error, _request, response, _next) => {
  emitLog("error", "Unhandled API error", {
    error_type: error instanceof Error ? error.name : "UnknownError",
  });
  markSpanError(error);
  if (!response.headersSent) {
    response.status(500).json({ error: "Internal server error" });
  }
};
app.use(errors);

const server = app.listen(port, process.env.HOST ?? "127.0.0.1", (error?: Error) => {
  if (error) {
    emitLog("error", "Unable to start Grafana Bank demo; check whether the port is in use", {
      port,
      error_type: error.name,
    });
    db.close();
    void finishTelemetry().then(
      () => { process.exitCode = 1; },
      () => {
        console.error("OpenTelemetry shutdown failed after server startup failure");
        process.exitCode = 1;
      },
    );
    return;
  }
  const address = server.address();
  console.log(
    JSON.stringify({
      level: "info",
      message: "Grafana Bank demo started",
      port: typeof address === "object" && address ? address.port : port,
      telemetryExport:
        process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.length
          ? "configured"
          : "disabled",
    }),
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      void agent.stop().catch((error: unknown) => {
        emitLog("error", "Bank assistant shutdown failed", {
          error_type: error instanceof Error ? error.name : "UnknownError",
        });
        process.exitCode = 1;
      }).then(() => finishTelemetry()).then(
        () => process.exit(process.exitCode ?? 0),
        (error: unknown) => {
          console.error("Assistant or telemetry shutdown failed", error);
          process.exit(1);
        },
      );
    });
  });
}
