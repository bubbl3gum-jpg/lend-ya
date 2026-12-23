import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { HandoffBadge, TrustHandoff } from "../components/trust-handoff";
import { BookingReturnCase, TrustReviews } from "../components/admin/trust-reviews";
import { ReturnCase } from "../components/return-case";
import { attendanceReviewAt, noShowPoints, recoveryWindow, type MemberHandoff, type TrustRow } from "../lib/trust/policy";
import { trustDeposit } from "../lib/trust/deposit";
import { parseGrant } from "../lib/wallet/input";
import { formatCredits, rentalDuration } from "../lib/wallet/types";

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

test("return decisions identify who missed the handoff without showing the other member’s penalty", () => {
  const router = {
    back() {}, forward() {}, push() {}, replace() {}, prefetch() {}, refresh() {}, bfcacheId: "test",
  };
  const render = (decision: MemberHandoff["decision"], missedBy: MemberHandoff["returnMissedBy"], outstanding = true) => {
    const handoff: MemberHandoff = {
      bookingId: 11, stage: "RETURN", dueAt: "2026-12-23T04:32:00Z", asOf: "2026-12-23T04:58:00Z",
      decision, returnMissedBy: missedBy, returnOutstanding: outstanding, note: null,
    };
    return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router },
      createElement(HandoffBadge, handoff), createElement(TrustHandoff, { handoff })));
  };
  for (const [role, label, points] of [["RENTER", "Renter", 10], ["OWNER", "Owner", 7]] as const) {
    const cleared = render("CLEARED", role);
    const title = label + " missed the return · Item still due";
    assert.ok(cleared.includes("<strong>" + title + "</strong>"), "My rentals badge");
    assert.ok(cleared.includes(">" + title + "</h3>"), "booking detail");
    assert.match(cleared, /Your trust score is unchanged/);
    assert.doesNotMatch(cleared, /No penalty|point trust penalty/);
    assert.doesNotMatch(render("CLEARED", role, false), /still due|still needs to be returned/);
    assert.match(render("MISSED", role), new RegExp(points + "-point trust penalty"));
  }
  for (const decision of [null, "CLEARED", "REVERSED"] as const)
    assert.doesNotMatch(render(decision, null), /(?:Renter|Owner) missed the return/);
});

test("return cases separate owner actions, private Admin follow-up and historical receipts", () => {
  const router = {
    back() {}, forward() {}, push() {}, replace() {}, prefetch() {}, refresh() {}, bfcacheId: "test",
  };
  const asOf = "2026-12-23T05:00:00.000Z";
  const confirmedAt = "2026-12-23T04:50:00.000Z";
  const details = {
    confirmedAt, canRequest: true, requestedAt: null, update: null, contactedAt: confirmedAt,
    investigatedAt: null, reportedAt: null,
  };
  const props = { bookingId: 11, dueAt: confirmedAt, asOf, returnOutstanding: true,
    scheduledPickupAt: confirmedAt, pickupAt: confirmedAt, receivedAt: null, details };
  const render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router }, child));
  const panel = render(createElement(ReturnCase, props));
  assert.match(panel, /Request Admin follow-up/);
  assert.match(panel, /Download incident summary/);
  assert.doesNotMatch(panel, /Update owner|Open investigation/);
  const answered = { ...details, requestedAt: confirmedAt, update: { code: "CONTACTING" as const, at: asOf } };
  const reply = render(createElement(ReturnCase, { ...props, details: answered }));
  assert.match(reply, /Admin is trying to reach the renter/);
  assert.doesNotMatch(reply, /Request Admin follow-up/);
  assert.doesNotMatch(render(createElement(ReturnCase, { ...props, receivedAt: asOf })), /Request Admin follow-up/);
  const row: TrustRow = {
    bookingId: 11, stage: "RETURN", returnOutstanding: true, decision: "RENTER", decidedAt: confirmedAt,
    returnCase: { ...details, requestedAt: asOf }, dueAt: confirmedAt, asOf,
    title: "Tent", owner: "Owner", renter: "Renter", ownerCheckIn: null, renterCheckIn: null,
    ownerNote: null, renterNote: null, reason: null,
  };
  const admin = render(createElement(BookingReturnCase, { row }));
  assert.match(admin, /Owner requested follow-up/);
  assert.match(admin, /Update owner/);
  assert.match(admin, /Open investigation/);
  assert.equal(render(createElement(BookingReturnCase, { row: { ...row, returnOutstanding: false } })), "");
});

test("investigation, statements and first decisions use separate server deadlines", () => {
  const router = {
    back() {}, forward() {}, push() {}, replace() {}, prefetch() {}, refresh() {}, bfcacheId: "test",
  };
  const render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router }, child));
  const dueAt = "2026-12-23T04:32:00.000Z";
  const due = Date.parse(dueAt);
  const at = (minutes: number) => new Date(due + minutes * 60_000).toISOString();
  const member = (elapsed: number, reviewMinutes: number) => render(createElement(TrustHandoff, {
    handoff: { stage: "RETURN", dueAt, asOf: at(elapsed), reviewMinutes, decision: null,
      returnOutstanding: true, bookingId: 11, note: null },
    returnOptions: { owner: true, dispute: null, chat: { newThread: true, action: "Open new chat" } },
  }));
  assert.equal(attendanceReviewAt("PICKUP", due, 1), Date.parse(at(1)));
  assert.equal(attendanceReviewAt("RETURN", due, 5), Date.parse(at(5)));
  assert.equal(attendanceReviewAt("RETURN", due, 30), Date.parse(at(1440)));
  assert.match(member(0, 30), /Write your statement below/);
  assert.match(member(29, 30), /start a private chat 30 minutes/);
  assert.match(member(30, 30), /Open new chat/);
  assert.match(member(1439, 30), /You can send a private statement/);
  assert.match(member(1440, 30), /An Admin can now review attendance/);
  assert.match(member(4, 5), /start a private chat 5 minutes/);
  assert.doesNotMatch(member(4, 5), /24 hours/);
  assert.match(member(5, 5), /An Admin can now review attendance/);
  assert.match(member(5, 5), /Open new chat/);
  const admin = (decisionReady: boolean, reviewMinutes: number) => render(createElement(TrustReviews, {
    outstanding: [{ bookingId: 11, stage: "RETURN", dueAt, asOf: at(5), decision: null,
      decisionReady, reviewMinutes, title: "Tent", owner: "Owner", renter: "Renter",
      ownerNote: null, renterNote: null, ownerCheckIn: null, renterCheckIn: null, reason: null,
      returnOutstanding: true, decidedAt: null }], pending: [], reviewed: [],
  }));
  assert.match(admin(false, 30), /Check the booking and contact both people now/);
  assert.match(admin(false, 30), new RegExp(at(1440)));
  assert.doesNotMatch(admin(false, 30), /Review attendance/);
  assert.match(admin(true, 5), /Review attendance/);
  assert.doesNotMatch(admin(false, 5), /Review attendance/);
});
