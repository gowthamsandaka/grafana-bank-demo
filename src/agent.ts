import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { listAccounts, listTransactions } from "./database.js";
import { demoMeter, demoTracer, emitLog } from "./telemetry.js";

export const AGENT_NAME = "northstar-assistant";
export const AGENT_MODEL = "simulated-bank-assistant-1";
const PROVIDER = "grafana-bank-demo";
// Illustrative per-million-token prices for the simulated model, used only for demo cost panels.
const INPUT_USD_PER_MILLION = 0.5;
const OUTPUT_USD_PER_MILLION = 1.5;

const tokenUsage = demoMeter.createHistogram("gen_ai.client.token.usage", {
  description: "Input and output tokens used by the demo agent",
  unit: "{token}",
});
const operationDuration = demoMeter.createHistogram("gen_ai.client.operation.duration", {
  description: "Duration of demo agent operations",
  unit: "s",
});
const usageCost = demoMeter.createHistogram("gen_ai.usage.cost", {
  description: "Simulated cost in USD of demo agent requests",
  unit: "USD",
});
const timeToFirstToken = demoMeter.createHistogram("gen_ai.server.time_to_first_token", {
  description: "Simulated time to first token",
  unit: "s",
});
const toolCalls = demoMeter.createCounter("gen_ai.agent.tool_calls_total", {
  description: "Tool calls made by the demo agent",
});

type Tool = { name: string; run: () => string };

export type ChatResult = {
  conversationId: string;
  answer: string;
  model: string;
  tool: string | null;
  usage: { inputTokens: number; outputTokens: number };
  latencyMs: number;
};

// Rough, deterministic estimate (~4 characters per token) so the demo needs no model key.
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function pickTool(message: string, db: DatabaseSync): Tool | null {
  const text = message.toLowerCase();
  if (/balance|how much|accounts?/.test(text)) {
    return {
      name: "get_account_balances",
      run: () => {
        const accounts = listAccounts(db);
        const total = accounts.reduce((sum, account) => sum + account.balanceCents, 0);
        return `You have ${accounts.length} demo accounts with a combined balance of ${money(total)}.`;
      },
    };
  }
  if (/transaction|activity|spend|recent/.test(text)) {
    return {
      name: "list_recent_transactions",
      run: () => {
        const recent = listTransactions(db).slice(0, 3);
        if (recent.length === 0) return "There are no recent transactions.";
        return `Your latest activity: ${recent
          .map((item) => `${item.counterparty} (${money(Math.abs(item.amountCents))})`)
          .join(", ")}.`;
      },
    };
  }
  return null;
}

async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runAgent(
  db: DatabaseSync,
  message: string,
  conversationId: string = randomUUID(),
): Promise<ChatResult> {
  const startedAt = performance.now();
  const metricAttributes = {
    "gen_ai.operation.name": "invoke_agent",
    "gen_ai.provider.name": PROVIDER,
    "gen_ai.request.model": AGENT_MODEL,
    "gen_ai.agent.name": AGENT_NAME,
  };

  return demoTracer.startActiveSpan(
    `invoke_agent ${AGENT_NAME}`,
    {
      kind: SpanKind.CLIENT,
      attributes: {
        ...metricAttributes,
        "gen_ai.conversation.id": conversationId,
        "gen_ai.agent.description": "Fictional Northstar Bank support agent",
      },
    },
    async (agentSpan) => {
      try {
        const tool = pickTool(message, db);
        let toolOutput = "";
        if (tool) {
          toolOutput = await demoTracer.startActiveSpan(
            `execute_tool ${tool.name}`,
            {
              attributes: {
                "gen_ai.operation.name": "execute_tool",
                "gen_ai.tool.name": tool.name,
                "gen_ai.tool.type": "function",
                "gen_ai.conversation.id": conversationId,
              },
            },
            async (toolSpan) => {
              try {
                await pause(15);
                return tool.run();
              } finally {
                toolSpan.end();
              }
            },
          );
          toolCalls.add(1, { "gen_ai.tool.name": tool.name, "gen_ai.agent.name": AGENT_NAME });
        }

        const answer =
          toolOutput ||
          "I can help with balances and recent activity. Try asking about your accounts.";
        const inputTokens = estimateTokens(message) + (tool ? 40 : 25);
        const outputTokens = estimateTokens(answer);

        await demoTracer.startActiveSpan(
          `chat ${AGENT_MODEL}`,
          {
            kind: SpanKind.CLIENT,
            attributes: {
              "gen_ai.operation.name": "chat",
              "gen_ai.provider.name": PROVIDER,
              "gen_ai.request.model": AGENT_MODEL,
              "gen_ai.response.model": AGENT_MODEL,
              "gen_ai.conversation.id": conversationId,
              "gen_ai.usage.input_tokens": inputTokens,
              "gen_ai.usage.output_tokens": outputTokens,
              "gen_ai.response.finish_reasons": ["stop"],
              // Opts this span into Grafana Agent Observability; the content is fictional demo text.
              "agento11y.record": true,
              "gen_ai.agent.name": AGENT_NAME,
              "gen_ai.input.messages": JSON.stringify([
                { role: "user", parts: [{ type: "text", content: message }] },
              ]),
              "gen_ai.output.messages": JSON.stringify([
                { role: "assistant", parts: [{ type: "text", content: answer }] },
              ]),
            },
          },
          async (chatSpan) => {
            try {
              await pause(40);
            } finally {
              chatSpan.end();
            }
          },
        );

        const chatAttributes = {
          "gen_ai.operation.name": "chat",
          "gen_ai.provider.name": PROVIDER,
          "gen_ai.system": PROVIDER,
          "gen_ai.request.model": AGENT_MODEL,
          "gen_ai.response.model": AGENT_MODEL,
          "gen_ai.agent.name": AGENT_NAME,
        };
        tokenUsage.record(inputTokens, { ...chatAttributes, "gen_ai.token.type": "input" });
        tokenUsage.record(outputTokens, { ...chatAttributes, "gen_ai.token.type": "output" });
        usageCost.record(
          (inputTokens * INPUT_USD_PER_MILLION + outputTokens * OUTPUT_USD_PER_MILLION) / 1_000_000,
          chatAttributes,
        );
        timeToFirstToken.record(0.04, chatAttributes);
        operationDuration.record(0.04, chatAttributes);
        agentSpan.setAttribute("gen_ai.usage.input_tokens", inputTokens);
        agentSpan.setAttribute("gen_ai.usage.output_tokens", outputTokens);

        const latencyMs = Math.round(performance.now() - startedAt);
        emitLog("info", "Agent conversation turn completed", {
          "gen_ai.agent.name": AGENT_NAME,
          "gen_ai.conversation.id": conversationId,
          "tool.name": tool?.name ?? "none",
          input_tokens: inputTokens,
          output_tokens: outputTokens,
        });
        return {
          conversationId,
          answer,
          model: AGENT_MODEL,
          tool: tool?.name ?? null,
          usage: { inputTokens, outputTokens },
          latencyMs,
        };
      } catch (error) {
        agentSpan.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        operationDuration.record((performance.now() - startedAt) / 1000, metricAttributes);
        agentSpan.end();
      }
    },
  );
}
