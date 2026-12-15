import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

export type Account = {
  id: string;
  holder: string;
  type: string;
  balanceCents: number;
};

export type Transaction = {
  id: string;
  accountId: string;
  counterparty: string;
  description: string;
  amountCents: number;
  createdAt: string;
  status: string;
};

export function createDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      holder TEXT NOT NULL,
      type TEXT NOT NULL,
      balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0)
    );
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      counterparty TEXT NOT NULL,
      description TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      status TEXT NOT NULL
    );
  `);

  const count = db.prepare("SELECT COUNT(*) AS count FROM accounts").get() as {
    count: number;
  };
  if (count.count === 0) {
    seedDatabase(db);
  }
  return db;
}

function seedDatabase(db: DatabaseSync): void {
  const insertAccount = db.prepare(
    "INSERT INTO accounts (id, holder, type, balance_cents) VALUES (?, ?, ?, ?)",
  );
  const insertTransaction = db.prepare(
    "INSERT INTO transactions (id, account_id, counterparty, description, amount_cents, created_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const now = Date.now();

  db.exec("BEGIN");
  try {
    insertAccount.run("acct-demo-1001", "Alex Morgan", "Everyday", 284650);
    insertAccount.run("acct-demo-1002", "Jamie Chen", "Savings", 812000);
    insertAccount.run("acct-demo-1003", "Taylor Reed", "Business", 1254300);

    const seedRows = [
      ["txn-demo-001", "acct-demo-1001", "Northwind Market", "Groceries", -6842, 0],
      ["txn-demo-002", "acct-demo-1001", "Payroll", "Salary deposit", 325000, 1],
      ["txn-demo-003", "acct-demo-1002", "Monthly savings", "Transfer in", 25000, 2],
      ["txn-demo-004", "acct-demo-1003", "Cloud hosting", "Business expense", -12900, 3],
      ["txn-demo-005", "acct-demo-1001", "City Transit", "Travel", -4250, 4],
      ["txn-demo-006", "acct-demo-1002", "Interest credit", "Interest", 1180, 5],
    ] as const;

    for (const [id, accountId, counterparty, description, amount, offset] of seedRows) {
      insertTransaction.run(
        id,
        accountId,
        counterparty,
        description,
        amount,
        new Date(now - offset * 3_600_000).toISOString(),
        "posted",
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function listAccounts(db: DatabaseSync): Account[] {
  return db
    .prepare(
      "SELECT id, holder, type, balance_cents AS balanceCents FROM accounts ORDER BY id",
    )
    .all() as Account[];
}

export function listTransactions(
  db: DatabaseSync,
  accountId?: string,
): Transaction[] {
  const query = accountId
    ? db.prepare(
        "SELECT id, account_id AS accountId, counterparty, description, amount_cents AS amountCents, created_at AS createdAt, status FROM transactions WHERE account_id = ? ORDER BY created_at DESC LIMIT 50",
      )
    : db.prepare(
        "SELECT id, account_id AS accountId, counterparty, description, amount_cents AS amountCents, created_at AS createdAt, status FROM transactions ORDER BY created_at DESC LIMIT 50",
      );
  return (accountId ? query.all(accountId) : query.all()) as Transaction[];
}

export function getTransaction(db: DatabaseSync, id: string): Transaction | undefined {
  return db.prepare(
    "SELECT id, account_id AS accountId, counterparty, description, amount_cents AS amountCents, created_at AS createdAt, status FROM transactions WHERE id = ?",
  ).get(id) as Transaction | undefined;
}

export function createTransfer(
  db: DatabaseSync,
  fromAccountId: string,
  toAccountId: string,
  amountCents: number,
  note: string,
): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const sender = db
      .prepare("SELECT balance_cents AS balanceCents FROM accounts WHERE id = ?")
      .get(fromAccountId) as { balanceCents: number } | undefined;
    const recipient = db
      .prepare("SELECT id FROM accounts WHERE id = ?")
      .get(toAccountId);

    if (!sender || !recipient) {
      throw new Error("account_not_found");
    }
    if (sender.balanceCents < amountCents) {
      throw new Error("insufficient_funds");
    }

    db.prepare("UPDATE accounts SET balance_cents = balance_cents - ? WHERE id = ?")
      .run(amountCents, fromAccountId);
    db.prepare("UPDATE accounts SET balance_cents = balance_cents + ? WHERE id = ?")
      .run(amountCents, toAccountId);

    const id = `txn-${randomUUID()}`;
    const createdAt = new Date().toISOString();
    const insert = db.prepare(
      "INSERT INTO transactions (id, account_id, counterparty, description, amount_cents, created_at, status) VALUES (?, ?, ?, ?, ?, ?, 'posted')",
    );
    insert.run(id, fromAccountId, toAccountId, note, -amountCents, createdAt);
    insert.run(
      `txn-${randomUUID()}`,
      toAccountId,
      fromAccountId,
      note,
      amountCents,
      createdAt,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function createDemoTransaction(db: DatabaseSync): void {
  const accounts = listAccounts(db);
  const account = accounts[Math.floor(Math.random() * accounts.length)];
  if (!account) {
    throw new Error("No demo accounts are available");
  }

  const amountCents = 100 + Math.floor(Math.random() * 20_000);
  const isCredit = Math.random() > 0.65;
  const signedAmount = isCredit ? amountCents : -amountCents;
  const counterparty = isCredit ? "Demo payroll" : "Demo purchase";

  db.exec("BEGIN IMMEDIATE");
  try {
    if (!isCredit && account.balanceCents < amountCents) {
      db.exec("ROLLBACK");
      return;
    }
    db.prepare("UPDATE accounts SET balance_cents = balance_cents + ? WHERE id = ?")
      .run(signedAmount, account.id);
    db.prepare(
      "INSERT INTO transactions (id, account_id, counterparty, description, amount_cents, created_at, status) VALUES (?, ?, ?, ?, ?, ?, 'posted')",
    ).run(
      `txn-${randomUUID()}`,
      account.id,
      counterparty,
      "Generated demo activity",
      signedAmount,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
