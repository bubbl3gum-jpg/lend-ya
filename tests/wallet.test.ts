import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { noShowPoints, recoveryWindow } from "../lib/trust/policy";
import { trustDeposit } from "../lib/trust/deposit";
import { parseGrant } from "../lib/wallet/input";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { RentalBills } from "../components/admin/rental-bills";
import { RentalCharges } from "../components/rental-charges";
import { formatCredits, rentalDuration, type RentalBill } from "../lib/wallet/types";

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
  assert.equal(formatCredits("-0.01"), "-0.01");
  assert.equal(formatCredits("-9876543210.23"), "-9,876,543,210.23");
  assert.equal(formatCredits("0"), "0.00");
  assert.equal(formatCredits("1000.5", "zh-TW"), "1,000.50");
  assert.equal(formatCredits("9007199254740993.01"), "9,007,199,254,740,993.01");
});

test("receipt display explains a started hour even one millisecond past the boundary", () => {
  const start = "2038-01-01T02:00:00.000Z";
  assert.equal(rentalDuration(start, "2038-01-02T03:00:00.001Z", 1, 2), "Elapsed 25h 0m 0.001s · 26 hours billed");
  assert.equal(rentalDuration(start, "2038-01-01T02:03:04.000Z", 0, 1), "Elapsed 0h 3m 4s · 1 hour billed");
});

test("only eligible renters receive 10% off the deposit, rounded once to cents", () => {
  const listed = new Prisma.Decimal("500.05");
  for (const score of [undefined, null, 80, 89, 101, Number.NaN])
    assert.equal(trustDeposit(listed, score), listed);
  for (const score of [90, 100]) {
    assert.equal(trustDeposit(listed, score)?.toFixed(2), "450.05");
    assert.equal(trustDeposit(new Prisma.Decimal("500"), score)?.toFixed(2), "450.00");
    assert.equal(trustDeposit(new Prisma.Decimal("9999999999.99"), score)?.toFixed(2), "8999999999.99");
    assert.equal(trustDeposit(new Prisma.Decimal("0.01"), score)?.toFixed(2), "0.01");
    assert.equal(trustDeposit(new Prisma.Decimal("0"), score)?.toFixed(2), "0.00");
    assert.equal(trustDeposit(null, score), null);
  }
  assert.equal(listed.toFixed(2), "500.05");
});

test("only an owner missing the return reduces the ten-point penalty", () => {
  assert.equal(noShowPoints("RETURN", "OWNER"), 7);
  assert.equal(noShowPoints("RETURN", "RENTER"), 10);
  for (const party of ["OWNER", "RENTER"] as const) assert.equal(noShowPoints("PICKUP", party), 10);
});

test("recovery dates use elapsed time from the finding across month and year boundaries", () => {
  assert.deepEqual(recoveryWindow(null), {});
  assert.deepEqual(recoveryWindow(new Date("2026-12-31T04:30:15.002Z")), {
    graceEndsAt: "2027-01-01T04:30:15.002Z",
    returnLimitAt: "2027-01-14T04:30:15.002Z",
  });
});

test("elapsed custody and the base rental are distinct on a late bill", () => {
  assert.equal(rentalDuration("2026-12-04T12:00:00Z", "2026-12-06T13:00:00Z", 1, 0, {
    baseFee: "300.00", fee: "12.50", hours: 1, dueAt: "2026-12-05T12:00:00Z",
    confirmedAt: "2026-12-05T12:30:00Z", startsAt: "2026-12-06T12:30:00Z",
    endsAt: "2026-12-06T13:00:00Z",
  }), "Elapsed 49h 0m 0s · Base rental 24 hours");
});

test("Admin cannot approve an unpriced or incident bill and the member sees why funds are held", () => {
  const base: RentalBill = {
    bookingId: 111, title: "Tent", ownerId: 1, renterId: 2, ownerName: "Owner", renterName: "Renter",
    days: 1, extraHours: 0, dailyPrice: "300.00", fee: "300.00", deposit: "500.00",
    completedAt: "2027-02-02T13:00:00Z", approvedAt: null, approvedBy: null,
    canPay: true, eligible: true, held: true, ownerCutoffAt: null, lateCharge: null,
    pickupAt: "2027-02-01T07:00:00Z", receivedAt: "2027-02-02T12:00:00Z",
  };
  const admin = (bill: RentalBill) => renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: {} as AppRouterInstance },
      createElement(RentalBills, { bills: [bill] })),
  );
  const arrival = {
    baseEndAt: "2027-02-02T07:00:00Z", extraStartAt: null, extraEndAt: null, blocked: false, incidentOpen: false,
  };
  assert.match(admin(base), /Review bill/);
  const allowed = admin({ ...base, arrival });
  assert.match(allowed, /Review bill/);
  assert.match(allowed, /Elapsed 24h/);
  assert.doesNotMatch(allowed, /Elapsed 29h/);
  for (const extra of [true, false]) {
    const bill = {
      ...base, canPay: false, arrival: { ...arrival, blocked: true, incidentOpen: !extra,
        extraStartAt: extra ? "2027-02-02T08:00:00Z" : null, extraEndAt: extra ? "2027-02-02T09:00:00Z" : null },
    };
    const screen = admin(bill);
    assert.match(screen, /0 awaiting approval · 1 paused/);
    assert.doesNotMatch(screen, /Review bill|Approve and charge|Insufficient credits/);
    const member = renderToStaticMarkup(createElement(RentalCharges, {
      bill: { ...bill, billed: true, state: "REVIEW" }, owner: false, detailed: true,
    }));
    assert.match(member, /Held for review/);
    for (const html of [screen, member]) {
      assert.match(html, extra ? /No extra fee has been charged/ : /resolves the return incident/);
      assert.doesNotMatch(html, /next 24 hours were free/);
    }
  }
});
