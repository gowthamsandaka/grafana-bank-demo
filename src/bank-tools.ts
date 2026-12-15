import { context, propagation, SpanStatusCode } from "@opentelemetry/api";
import { defineTool, type ToolInvocation } from "@microsoft/copilot-sdk";
import { demoTracer, emitLog } from "./telemetry.js";
import type { Account, Transaction } from "./database.js";

export function createBankTools(
  origin: string,
  conversationId: string,
  onCall: (name: string, failed: boolean) => void,
) {
  const agentContext = context.active();
  async function get<T>(pathname: string): Promise<T> {
    return demoTracer.startActiveSpan("bank.api.read", async (span) => {
      try {
        const headers: Record<string, string> = {};
        propagation.inject(context.active(), headers);
        const response = await fetch(new URL(pathname, origin), {
          headers,
          signal: AbortSignal.timeout(10_000),
        });
        span.setAttribute("http.response.status_code", response.status);
        if (!response.ok) throw new Error(`Bank API returned HTTP ${response.status}`);
        return await response.json() as T;
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        if (error instanceof Error) span.recordException(error);
        throw error;
      } finally {
        span.end();
      }
    });
  }

  function instrument<T>(name: string, run: (args: T) => Promise<object>) {
    return async (args: T, invocation: ToolInvocation) => demoTracer.startActiveSpan(`execute_tool ${name}`, {
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": name,
        "gen_ai.tool.type": "function",
        "gen_ai.conversation.id": conversationId,
        "gen_ai.tool.call.arguments": JSON.stringify(args),
        "gen_ai.tool.call.id": invocation.toolCallId,
      },
    }, agentContext, async (span) => {
      const started = performance.now();
      try {
        const result = await run(args);
        const outcome = "outcome" in result && typeof result.outcome === "string"
          ? result.outcome : "ok";
        span.setAttribute("bank.lookup.outcome", outcome);
        span.setAttribute("gen_ai.tool.call.result", JSON.stringify(result));
        span.setStatus({ code: SpanStatusCode.OK });
        onCall(name, false);
        emitLog("info", "Bank agent tool completed", {
          "gen_ai.conversation.id": conversationId,
          "gen_ai.tool.name": name,
          outcome,
          latency_ms: Math.round(performance.now() - started),
        });
        return JSON.stringify(result);
      } catch (error) {
        onCall(name, true);
        span.setStatus({ code: SpanStatusCode.ERROR });
        span.setAttribute("error.type", error instanceof Error ? error.name : "UnknownError");
        if (error instanceof Error) span.recordException(error);
        emitLog("error", "Bank agent tool failed", {
          "gen_ai.conversation.id": conversationId,
          "gen_ai.tool.name": name,
          error_type: error instanceof Error ? error.name : "UnknownError",
          latency_ms: Math.round(performance.now() - started),
        });
        throw error;
      } finally {
        span.end();
      }
    });
  }

  async function accountsFor(holder: string): Promise<Account[]> {
    if (!holder.trim()) throw new Error("A customer name is required");
    const accounts = await get<Account[]>("/api/accounts");
    return accounts.filter((account) =>
      account.holder.toLowerCase() === holder.trim().toLowerCase());
  }

  return [
    defineTool<{ holder: string }>("get_customer_balance", {
      description: "Read live fictional bank accounts for an exact customer name. Returns not_found if no customer matches. Never substitutes another customer's balance.",
      parameters: {
        type: "object", properties: { holder: { type: "string", description: "Full customer name" } },
        required: ["holder"], additionalProperties: false,
      },
      handler: instrument("get_customer_balance", async ({ holder }: { holder: string }) => {
        const accounts = await accountsFor(holder);
        return { outcome: accounts.length ? "found" : "not_found", holder, currency: "USD", accounts };
      }),
    }),
    defineTool<{ transactionId: string }>("get_transaction_status", {
      description: "Check whether a transfer/transaction really completed by reading its exact ledger ID. A missing ID is not a completed transfer.",
      parameters: {
        type: "object", properties: { transactionId: { type: "string" } },
        required: ["transactionId"], additionalProperties: false,
      },
      handler: instrument("get_transaction_status", async ({ transactionId }: { transactionId: string }) => {
        if (!transactionId.trim() || [".", ".."].includes(transactionId.trim())) {
          throw new Error("A valid transaction ID is required");
        }
        return get<object>(`/api/transactions/${encodeURIComponent(transactionId)}`);
      }),
    }),
    defineTool<{ holder: string }>("get_customer_activity_report", {
      description: "Build a current activity report for an exact customer. Calls the actual accounts API, then the transactions API for each matching account. Summarizes the most recent 50 entries per account; not a full historical audit.",
      parameters: {
        type: "object", properties: { holder: { type: "string" } },
        required: ["holder"], additionalProperties: false,
      },
      handler: instrument("get_customer_activity_report", async ({ holder }: { holder: string }) => {
        const accounts = await accountsFor(holder);
        const activity = await Promise.all(accounts.map(async (account) => {
          const transactions = await get<Transaction[]>(
            `/api/transactions?accountId=${encodeURIComponent(account.id)}`,
          );
          return {
            account,
            transactionCount: transactions.length,
            creditCents: transactions.reduce((sum, item) => sum + Math.max(0, item.amountCents), 0),
            debitCents: transactions.reduce((sum, item) => sum + Math.max(0, -item.amountCents), 0),
            transactions,
          };
        }));
        return { outcome: accounts.length ? "found" : "not_found", holder, currency: "USD", activity };
      }),
    }),
  ];
}
