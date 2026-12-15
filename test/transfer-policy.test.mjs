import assert from "node:assert/strict";
import { test } from "node:test";
import { isTransferAvailable } from "../dist/transfer-policy.js";

test("isTransferAvailable allows only positive amounts", () => {
  assert.equal(isTransferAvailable(1), true);
  assert.equal(isTransferAvailable(0), false);
  assert.equal(isTransferAvailable(-1), false);
});
