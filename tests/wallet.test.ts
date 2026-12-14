import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parseGrant } from "../lib/wallet/input";
import { formatCredits } from "../lib/wallet/types";

test("simulated grants have a strictly positive two-place amount, member, reason and request key", () => {
  const valid = { userId: 17, reason: "  Introductory grant  ", requestId: randomUUID(), amount: "10.1" };
  assert.deepEqual(parseGrant(valid), { ...valid, amount: "10.10", reason: "Introductory grant" });
  assert.equal(parseGrant({ ...valid, amount: "0.01" })?.amount, "0.01");
  assert.equal(parseGrant({ ...valid, amount: "9999999999.99" })?.amount, "9999999999.99");
  for (const amount of ["", "00", "0", "0.00", "-1", "1.001", "1e3", "NaN", "Infinity", "10000000000", 10, null])
    assert.equal(parseGrant({ ...valid, amount }), null);
  for (const invalid of [{ userId: 0 }, { userId: 2 ** 31 }, { userId: "1" }, { actorId: 1 }, { requestId: "invalid" },
    { reason: "  " }, { reason: "x".repeat(301) }, { reason: "x\0" }])
    assert.equal(parseGrant({ ...valid, ...invalid }), null);
});

test("credit display retains fractional units exactly for large balances", () => {
  assert.equal(formatCredits("0"), "0.00");
  assert.equal(formatCredits("1000.5", "zh-TW"), "1,000.50");
  assert.equal(formatCredits("9007199254740993.01"), "9,007,199,254,740,993.01");
});
