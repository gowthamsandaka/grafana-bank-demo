import { useEffect, useMemo, useState, type FormEvent } from "react";

type Account = {
  id: string;
  holder: string;
  type: string;
  balanceCents: number;
};

type Transaction = {
  id: string;
  accountId: string;
  counterparty: string;
  description: string;
  amountCents: number;
  createdAt: string;
  status: string;
};

type Notice = { kind: "success" | "error"; message: string } | null;

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function money(cents: number): string {
  return currency.format(cents / 100);
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error ?? `Request failed (${response.status})`);
  }
  return body as T;
}

type ChatTurn = { role: "user" | "agent"; text: string; meta?: string };

function ChatPanel() {
  const [turns, setTurns] = useState<ChatTurn[]>([
    { role: "agent", text: "Hi, I’m the Northstar assistant. Ask about your balances or recent activity." },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState<string | undefined>();

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = input.trim();
    if (!message || busy) return;
    setInput("");
    setBusy(true);
    setTurns((current) => [...current, { role: "user", text: message }]);
    try {
      const result = await api<{
        conversationId: string;
        answer: string;
        usage: { inputTokens: number; outputTokens: number };
        latencyMs: number;
      }>("/api/chat", { method: "POST", body: JSON.stringify({ message, conversationId }) });
      setConversationId(result.conversationId);
      setTurns((current) => [...current, {
        role: "agent",
        text: result.answer,
        meta: `${result.usage.inputTokens} in / ${result.usage.outputTokens} out tokens · ${result.latencyMs} ms`,
      }]);
    } catch (error) {
      setTurns((current) => [...current, {
        role: "agent",
        text: error instanceof Error ? error.message : "The assistant is unavailable.",
      }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel chat-panel" aria-label="Northstar assistant">
      <div className="panel-heading">
        <div><p className="eyebrow">AI ASSISTANT</p><h2>Ask Northstar</h2></div>
        <span className="transfer-symbol">✦</span>
      </div>
      <div className="chat-log" aria-live="polite">
        {turns.map((turn, index) => (
          <div className={`chat-turn ${turn.role}`} key={index}>
            <p>{turn.text}</p>
            {turn.meta && <small>{turn.meta}</small>}
          </div>
        ))}
      </div>
      <form className="chat-form" onSubmit={send}>
        <input value={input} onChange={(event) => setInput(event.target.value)} maxLength={500} placeholder="e.g. What is my balance?" aria-label="Message" />
        <button className="button button-primary" type="submit" disabled={busy}>{busy ? "…" : "Send"}</button>
      </form>
    </section>
  );
}

export function App() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [selectedAccount, setSelectedAccount] = useState("");
  const [toAccount, setToAccount] = useState("");
  const [amount, setAmount] = useState("25.00");
  const [note, setNote] = useState("Demo transfer");
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);

  const totalBalance = useMemo(
    () => accounts.reduce((total, account) => total + account.balanceCents, 0),
    [accounts],
  );

  async function refresh(): Promise<void> {
    const [accountData, transactionData] = await Promise.all([
      api<Account[]>("/api/accounts"),
      api<Transaction[]>("/api/transactions"),
    ]);
    setAccounts(accountData);
    setTransactions(transactionData);
    setSelectedAccount((current) => current || accountData[0]?.id || "");
    setToAccount((current) =>
      current || accountData.find((account) => account.id !== accountData[0]?.id)?.id || "",
    );
  }

  useEffect(() => {
    void refresh().catch((error: unknown) =>
      setNotice({
        kind: "error",
        message: error instanceof Error ? error.message : "Unable to load demo data",
      }),
    );
  }, []);

  async function runAction(action: () => Promise<string>): Promise<void> {
    setBusy(true);
    setNotice(null);
    try {
      setNotice({ kind: "success", message: await action() });
      await refresh();
    } catch (error) {
      setNotice({
        kind: "error",
        message: error instanceof Error ? error.message : "The demo action failed",
      });
    } finally {
      setBusy(false);
    }
  }

  async function submitTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runAction(async () => {
      await api("/api/transfers", {
        method: "POST",
        body: JSON.stringify({
          fromAccountId: selectedAccount,
          toAccountId: toAccount,
          amountCents: Math.round(Number(amount) * 100),
          note,
        }),
      });
      return "Demo transfer posted.";
    });
  }

  const selectedHolder =
    accounts.find((account) => account.id === selectedAccount)?.holder ?? "Select account";

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Northstar Bank home">
          <span className="brand-mark">N</span>
          <span>northstar<span className="brand-light">bank</span></span>
        </a>
        <div className="topbar-right">
          <span className="demo-badge"><span /> DEMO ENVIRONMENT</span>
          <div className="avatar" aria-label="Alex Morgan">AM</div>
        </div>
      </header>

      <section className="welcome">
        <div>
          <p className="eyebrow">PERSONAL BANKING</p>
          <h1>Good morning, {selectedHolder.split(" ")[0]}.</h1>
          <p className="muted">Here’s your account overview. All data is fictional.</p>
        </div>
        <button className="button button-quiet" onClick={() => void refresh()}>
          <span aria-hidden="true">↻</span> Refresh
        </button>
      </section>

      {notice && (
        <div className={`notice ${notice.kind}`} role="status">
          {notice.message}
        </div>
      )}

      <section className="summary-grid" aria-label="Account summary">
        <article className="summary-card balance-card">
          <div className="card-label">TOTAL DEMO BALANCE <span className="info-dot">i</span></div>
          <div className="total-balance">{money(totalBalance)}</div>
          <div className="balance-foot"><span className="trend">↗</span> Sample data · Not a real account</div>
          <div className="balance-orbit orbit-one" />
          <div className="balance-orbit orbit-two" />
        </article>
        <article className="summary-card">
          <div className="card-label">ACCOUNTS</div>
          <div className="stat-number">{accounts.length}</div>
          <div className="stat-caption">Demo accounts</div>
          <div className="stat-icon blue">▣</div>
        </article>
        <article className="summary-card">
          <div className="card-label">RECENT ACTIVITY</div>
          <div className="stat-number">{transactions.length}</div>
          <div className="stat-caption">Transactions shown</div>
          <div className="stat-icon violet">↕</div>
        </article>
      </section>

      <section className="content-grid">
        <article className="panel accounts-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">YOUR MONEY</p>
              <h2>Accounts</h2>
            </div>
            <span className="panel-menu">•••</span>
          </div>
          <div className="account-list">
            {accounts.map((account, index) => (
              <div className="account-row" key={account.id}>
                <div className={`account-icon account-${index % 3}`}>{index === 0 ? "◈" : index === 1 ? "▤" : "▧"}</div>
                <div className="account-info">
                  <strong>{account.type} account</strong>
                  <span>{account.holder} · •••• {account.id.slice(-4)}</span>
                </div>
                <strong className="account-balance">{money(account.balanceCents)}</strong>
              </div>
            ))}
          </div>
          <div className="demo-callout">
            <span className="sparkle">✦</span>
            <div><strong>Observability sandbox</strong><span>Use the controls below to generate safe demo traffic.</span></div>
          </div>
        </article>

        <article className="panel transfer-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">MOVE MONEY</p>
              <h2>Quick transfer</h2>
            </div>
            <span className="transfer-symbol">↗</span>
          </div>
          <form onSubmit={submitTransfer}>
            <label>
              From account
              <select value={selectedAccount} onChange={(event) => setSelectedAccount(event.target.value)} required>
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.type} · {account.holder}</option>)}
              </select>
            </label>
            <label>
              To account
              <select value={toAccount} onChange={(event) => setToAccount(event.target.value)} required>
                {accounts.filter((account) => account.id !== selectedAccount).map((account) => <option key={account.id} value={account.id}>{account.type} · {account.holder}</option>)}
              </select>
            </label>
            <div className="form-row">
              <label>
                Amount
                <div className="amount-input"><span>$</span><input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" type="number" step="0.01" min="0.01" required /></div>
              </label>
              <label>
                Note
                <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={100} required />
              </label>
            </div>
            <button className="button button-primary full-width" type="submit" disabled={busy || accounts.length < 2}>
              {busy ? "Working…" : "Review transfer"} <span aria-hidden="true">→</span>
            </button>
            <p className="form-footnote">Transfers only update this local demo database.</p>
          </form>
        </article>
      </section>

      <section className="panel activity-panel">
        <div className="panel-heading activity-heading">
          <div>
            <p className="eyebrow">YOUR MONEY, IN MOTION</p>
            <h2>Recent transactions</h2>
          </div>
          <button className="text-button" onClick={() => void refresh()}>View latest <span>→</span></button>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>TRANSACTION</th><th>ACCOUNT</th><th>DATE</th><th>STATUS</th><th className="align-right">AMOUNT</th></tr></thead>
            <tbody>
              {transactions.slice(0, 8).map((transaction) => {
                const account = accounts.find((item) => item.id === transaction.accountId);
                return (
                  <tr key={transaction.id}>
                    <td><div className="transaction-name"><span className={transaction.amountCents > 0 ? "transaction-icon credit" : "transaction-icon"}>{transaction.amountCents > 0 ? "↓" : "↑"}</span><span><strong>{transaction.counterparty}</strong><small>{transaction.description}</small></span></div></td>
                    <td>{account?.type ?? "Demo account"}</td>
                    <td>{new Date(transaction.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</td>
                    <td><span className="status-pill">{transaction.status}</span></td>
                    <td className={`align-right amount ${transaction.amountCents > 0 ? "positive" : ""}`}>{transaction.amountCents > 0 ? "+" : "−"}{money(Math.abs(transaction.amountCents))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <ChatPanel />

      <section className="demo-lab">
        <div className="lab-heading">
          <div><p className="eyebrow">GRAFANA DEMO CONTROLS</p><h2>Generate observability signals</h2><p>These controls intentionally create telemetry patterns for investigation demos.</p></div>
          <span className="lab-spark">✳</span>
        </div>
        <div className="lab-actions">
          <button className="lab-action" disabled={busy} onClick={() => void runAction(async () => {
            const result = await api<{ generated: number }>("/api/demo/activity", { method: "POST" });
            return `Generated ${result.generated} fictional transactions.`;
          })}><span className="lab-icon activity">↗</span><span><strong>Generate activity</strong><small>Creates normal transaction traffic</small></span><b>→</b></button>
          <button className="lab-action" disabled={busy} onClick={() => void runAction(async () => {
            const result = await api<{ delayMs: number }>("/api/demo/slow?ms=2200");
            return `Slow request completed in ${result.delayMs} ms.`;
          })}><span className="lab-icon latency">◷</span><span><strong>Simulate high latency</strong><small>Creates a 2.2-second request</small></span><b>→</b></button>
          <button className="lab-action" disabled={busy} onClick={() => void runAction(async () => {
            try {
              await api("/api/demo/error");
              return "Unexpected success.";
            } catch (error) {
              if (error instanceof Error) throw error;
              throw new Error("Simulated HTTP 503 recorded.");
            }
          })}><span className="lab-icon errors">!</span><span><strong>Simulate service error</strong><small>Intentionally returns HTTP 503</small></span><b>→</b></button>
          <button className="lab-action" disabled={busy} onClick={() => void runAction(async () => {
            const result = await api<{ answer: string }>("/api/demo/agent", { method: "POST" });
            return result.answer;
          })}><span className="lab-icon agent">✦</span><span><strong>Run AI-agent trace</strong><small>Simulates a tool call; no model/API key</small></span><b>→</b></button>
        </div>
      </section>

      <footer><span>Northstar Bank is a fictional observability demo. No real accounts, payments, or AI provider calls.</span><span>Built for Grafana Cloud · <b>DEMO</b></span></footer>
    </main>
  );
}
