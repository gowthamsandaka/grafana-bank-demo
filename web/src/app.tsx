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
type Simulation = {
  available: boolean;
  busy: boolean;
  pendingSimulation: boolean;
  error: string | null;
  app: { lastTransferStatus: number | null; lastSlowDelayMs: number | null; lastAgentStatus: number | null; lastServiceStatus: number | null };
  activity: { at: string; operation: string; status: number; durationMs: number }[];
};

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

export function App() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [selectedAccount, setSelectedAccount] = useState("");
  const [toAccount, setToAccount] = useState("");
  const [amount, setAmount] = useState("25.00");
  const [note, setNote] = useState("Demo transfer");
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [simulation, setSimulation] = useState<Simulation | null>(null);
  const [simulationError, setSimulationError] = useState<string | null>(null);
  const [tab, setTab] = useState<"banking" | "simulation">("banking");
  const [transferTraffic, setTransferTraffic] = useState<boolean | null>(null);

  const totalBalance = useMemo(
    () => accounts.reduce((total, account) => total + account.balanceCents, 0),
    [accounts],
  );

  async function refresh(): Promise<void> {
    const [accountData, transactionData, traffic] = await Promise.all([
      api<Account[]>("/api/accounts"),
      api<Transaction[]>("/api/transactions"),
      api<{ active: boolean }>("/api/demo/transfer-traffic"),
    ]);
    setAccounts(accountData);
    setTransactions(transactionData);
    setTransferTraffic(traffic.active);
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

  useEffect(() => {
    let active = true;
    async function updateSimulation() {
      try {
        const status = await api<Simulation>("/api/demo/simulation");
        if (active) { setSimulation(status); setSimulationError(null); }
      } catch (error) {
        if (active) setSimulationError(error instanceof Error ? error.message : "Unable to read simulation status");
      }
    }
    void updateSimulation();
    const timer = setInterval(() => void updateSimulation(), 3000);
    return () => { active = false; clearInterval(timer); };
  }, []);

  const signals = simulation?.app;
  const healthy = signals?.lastTransferStatus === 201 &&
    signals.lastSlowDelayMs !== null && signals.lastSlowDelayMs < 2000 &&
    signals.lastAgentStatus === 200 && signals.lastServiceStatus === 200;
  const simulationMessage = simulationError ? `${simulationError}. Reconnecting automatically.`
    : simulation?.error ??
      (simulation?.busy || simulation?.pendingSimulation ? "Applying the simulation or deploying the repair. Please wait."
        : signals?.lastTransferStatus === 503 ? "Service error active: real transfers are returning HTTP 503."
          : signals?.lastTransferStatus === 400 ? "Validation error active: valid transfers are returning HTTP 400."
            : signals?.lastServiceStatus === 500 ? "Service error active: demo service requests are returning HTTP 500."
          : signals?.lastAgentStatus === 503 ? "Agent failure active: the simulated account tool is returning HTTP 503."
            : signals?.lastSlowDelayMs !== null && signals?.lastSlowDelayMs !== undefined && signals.lastSlowDelayMs >= 2000
              ? `High latency active: requests are taking ${signals.lastSlowDelayMs} ms.`
              : healthy ? "Normal operation: transfers HTTP 201, low latency, agent tool healthy."
                : "Waiting for live workload results.");

  async function simulate(scenario: "service" | "errors-400" | "latency" | "service-errors" | "agent") {
    if (!window.confirm("Start this production-like simulation? This deliberately changes code in the fictional bank's demo repository and deploys it automatically. The repair will still require your PR review and merge.")) return;
    await runAction(async () => {
      await api("/api/demo/simulation", {
        method: "POST",
        headers: { "x-demo-simulation": "confirmed" },
        body: JSON.stringify({ scenario, confirmed: true }),
      });
      setSimulation((current) => current && { ...current, busy: true });
      return "Simulation accepted. Its real workload will continue until the code is repaired.";
    });
  }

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

      <nav className="bank-tabs" role="tablist" aria-label="Northstar Bank">
        <button id="banking-tab" role="tab" aria-selected={tab === "banking"} aria-controls="banking-panel" onClick={() => setTab("banking")}>Banking</button>
        <button id="simulation-tab" role="tab" aria-selected={tab === "simulation"} aria-controls="simulation-panel" onClick={() => setTab("simulation")}>Simulation</button>
      </nav>
      <div id="banking-panel" role="tabpanel" aria-labelledby="banking-tab" hidden={tab !== "banking"}>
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

      </div>
      <section className="demo-lab" id="simulation-panel" role="tabpanel" aria-labelledby="simulation-tab" hidden={tab !== "simulation"}>
        <div className="lab-heading">
          <div><p className="eyebrow">SIMULATIONS</p><h2>Simulate a production issue</h2><p>Start one scenario, investigate it in Grafana, then ask Assistant to fix it and open a PR. After your approved repair deploys, repeat.</p></div>
          <span className="lab-spark">✳</span>
        </div>
        <p className={`notice ${healthy && !simulationError && !simulation?.error ? "success" : ""}`} role="status">{simulationMessage}</p>
        <p><a href="https://breezychinchilla635.grafana.net/a/grafana-assistant-app/watchers" target="_blank" rel="noreferrer">Open Grafana Watches</a></p>
        <div className="lab-actions">
          <button className="lab-action" disabled={busy || transferTraffic === null} onClick={() => void runAction(async () => {
            const result = await api<{ active: boolean }>("/api/demo/transfer-traffic", {
              method: "POST", body: JSON.stringify({ active: !transferTraffic }),
            });
            setTransferTraffic(result.active);
            return result.active ? "Continuous fictional transfer traffic started." : "Transfer traffic stopped; this does not repair the code.";
          })}><span><strong>Transfer demo traffic: {transferTraffic ? "ON" : "OFF"}</strong><small>Continuous fictional one-cent transfers</small></span></button>
          <button className="lab-action" disabled={busy} onClick={() => void runAction(async () => {
            const result = await api<{ generated: number }>("/api/demo/activity", { method: "POST" });
            return `Generated ${result.generated} fictional transactions.`;
          })}><span className="lab-icon activity">↗</span><span><strong>Generate activity</strong><small>Creates normal transaction traffic</small></span><b>→</b></button>
          {([
            ["service", "Simulate 503 Errors", "Real transfer requests fail with HTTP 503"],
            ["errors-400", "Simulate 400 Errors", "Valid transfer requests are incorrectly rejected"],
            ["latency", "Simulate High Latency", "Recurring requests become slow"],
            ["service-errors", "Simulate Service Errors", "Recurring demo service requests fail with HTTP 500"],
            ["agent", "Simulate AI Agent Issues", "Simulated account-tool failures; no external model"],
          ] as const).map(([id, label, detail]) => (
            <button key={id} className="lab-action" disabled={busy || !healthy || !simulation?.available || !!simulationError || simulation.busy || simulation.pendingSimulation} onClick={() => void simulate(id)}>
              <span className="lab-icon errors">!</span><span><strong>{label}</strong><small>{detail}</small></span><b>→</b>
            </button>
          ))}
          <button className="lab-action" disabled={busy} onClick={() => void runAction(async () => {
            const result = await api<{ answer: string }>("/api/demo/agent", { method: "POST" });
            return result.answer;
          })}><span className="lab-icon agent">✦</span><span><strong>Run AI-agent trace</strong><small>Simulates a tool call; no model/API key</small></span><b>→</b></button>
        </div>
        {notice && <p className={`notice ${notice.kind}`} role="status">{notice.message}</p>}
        <h2>Live request activity</h2>
        <p>Actual backend responses. Failed transfers do not create successful ledger entries.</p>
        <div className="table-wrap">
          <table>
            <thead><tr><th>TIME</th><th>REQUEST</th><th>HTTP STATUS</th><th>DURATION</th></tr></thead>
            <tbody>{simulation?.activity.map((event, index) => (
              <tr key={`${event.at}-${index}`}><td>{new Date(event.at).toLocaleTimeString()}</td><td>{event.operation}</td><td>{event.status}</td><td>{event.durationMs} ms</td></tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      <footer><span>Northstar Bank is a fictional observability demo. No real accounts, payments, or AI provider calls.</span><span>Built for Grafana Cloud · <b>DEMO</b></span></footer>
    </main>
  );
}
