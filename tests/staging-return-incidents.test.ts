import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ReturnIncidents } from "../components/admin/return-incidents";
import { parseIncidentReview, type ReturnIncident } from "../lib/return-policy/admin-queue";

const dueAt = new Date("2027-01-01T08:00:00Z");
const escalatedAt = new Date("2027-01-02T08:00:00Z");
const base: ReturnIncident = {
  bookingId: 3, revision: 0, incident: null, originalDueAt: dueAt, dueAt,
  renterPresent: false, ownerPresent: false, renterAt: null, ownerAt: null, reportedAt: null, escalatedAt: null,
  resolvedAt: null, receivedAt: null, renterNote: null, ownerNote: null,
};
function render(overrides: Partial<ReturnIncident>) {
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as AppRouterInstance },
    createElement(ReturnIncidents, { rows: [{ ...base, ...overrides }] })));
}

test("Admin can investigate a due return or reported handoff without prematurely clearing it", () => {
  const due = render({});
  assert.match(due, /Overdue · Awaiting return receipt/);
  assert.match(due, /\/admin\/bookings\/3/);
  assert.match(due, /Asia\/Taipei/);
  assert.doesNotMatch(due, /Clear restrictions|Deposit frozen/);
  const reported = render({ renterAt: dueAt, renterPresent: true, reportedAt: dueAt, renterNote: "<custom>" });
  assert.match(reported, /Missed handoff reported/);
  assert.match(reported, /Private return statements/);
  assert.match(reported, /Renter only/);
  assert.match(reported, /&lt;custom&gt;/);
  assert.doesNotMatch(reported, /Clear restrictions|<custom>/);
});

test("Admin escalation requires a reviewed reason and keeps receipt independent from restrictions", () => {
  for (const incident of ["OWNER_SILENCE", "NEITHER", "RENTER_SILENCE"] as const) {
    const html = render({ incident, escalatedAt, receivedAt: escalatedAt });
    assert.match(html, /Clear restrictions after review/);
    assert.match(html, /textarea[^>]*required/);
    assert.match(html, /checkbox[^>]*required/);
    assert.equal(html.includes("Deposit frozen"), incident === "RENTER_SILENCE");
    assert.doesNotMatch(html, /Review attendance|deduct points|Approve payout/i);
    const closed = render({ incident, escalatedAt, resolvedAt: escalatedAt });
    assert.match(closed, /Reviewed · Awaiting return receipt/);
    assert.doesNotMatch(closed, /Clear restrictions|Deposit frozen/);
  }
});

test("return review rejects injected decisions, amounts, actor data, invalid revisions and empty reasons", () => {
  const body = { bookingId: 3, stage: "RETURN", decision: "CLEAR_RETURN_INCIDENT", reviewed: true, revision: 1, reason: "  reviewed  " };
  assert.deepEqual(parseIncidentReview(body), { revision: 1, reason: "reviewed" });
  for (const change of [
    { reviewed: undefined }, { reviewed: false }, { reviewed: "true" },
    { actor: 2 }, { amount: 25 }, { deduction: 20 }, { stage: "PICKUP" }, { decision: "RENTER" },
    { reason: " " }, { reason: "a\0b" }, { reason: "a".repeat(501) }, { reason: null },
    ...[undefined, null, "1", -1, 1.5, 2147483648].map(revision => ({ revision })),
  ]) assert.equal(parseIncidentReview({ ...body, ...change }), null);
});
