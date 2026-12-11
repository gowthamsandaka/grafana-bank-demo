import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  createDatabase,
  createTransfer,
  listAccounts,
  listTransactions,
} from "../dist/database.js";

const databases = [];

function testDatabase() {
  const db = createDatabase(":memory:");
  databases.push(db);
  return db;
}

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close();
  }
});

test("seeds fictional accounts and transaction history", () => {
  const db = testDatabase();
  assert.equal(listAccounts(db).length, 3);
  assert.equal(listTransactions(db).length, 6);
});

test("transfer updates both balances and creates matching ledger entries", () => {
  const db = testDatabase();
  const before = listAccounts(db);
  const senderBefore = before.find((account) => account.id === "acct-demo-1001");
  const recipientBefore = before.find((account) => account.id === "acct-demo-1002");

  createTransfer(db, "acct-demo-1001", "acct-demo-1002", 2500, "Test transfer");

  const after = listAccounts(db);
  assert.equal(
    after.find((account) => account.id === "acct-demo-1001")?.balanceCents,
    (senderBefore?.balanceCents ?? 0) - 2500,
  );
  assert.equal(
    after.find((account) => account.id === "acct-demo-1002")?.balanceCents,
    (recipientBefore?.balanceCents ?? 0) + 2500,
  );
  const ledger = listTransactions(db).filter((entry) => entry.description === "Test transfer");
  assert.equal(ledger.length, 2);
  assert.equal(ledger.reduce((sum, entry) => sum + entry.amountCents, 0), 0);
});

test("rejects insufficient funds without changing balances", () => {
  const db = testDatabase();
  const before = listAccounts(db);
  assert.throws(
    () => createTransfer(db, "acct-demo-1001", "acct-demo-1002", 999_999_999, "Too much"),
    /insufficient_funds/,
  );
  assert.deepEqual(listAccounts(db), before);
  assert.equal(listTransactions(db).length, 6);
});

test("rejects unknown accounts without changing balances", () => {
  const db = testDatabase();
  const before = listAccounts(db);
  assert.throws(
    () => createTransfer(db, "missing", "acct-demo-1002", 100, "Unknown"),
    /account_not_found/,
  );
  assert.deepEqual(listAccounts(db), before);
});
