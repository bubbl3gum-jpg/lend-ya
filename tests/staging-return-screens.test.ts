import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { TrustHandoff } from "../components/trust-handoff";
import { TrustReviews } from "../components/admin/trust-reviews";
import type { MemberHandoff, TrustRow } from "../lib/trust/policy";

const due = Date.parse("2027-01-01T08:00:00Z");
const stamp = (offset: number) => new Date(due + offset).toISOString();
const day = 24 * 3_600_000;
const first: MemberHandoff = {
  stage: "RETURN", bookingId: 14, dueAt: stamp(0), asOf: stamp(0), reviewAt: stamp(day),
  note: null, decision: null, returnOutstanding: true,
  returnReview: { revision: 3, mine: null, agreed: null },
};
const render = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(
  createElement(AppRouterContext.Provider, { value: {} as AppRouterInstance }, element),
);
const member = (props: Partial<MemberHandoff>) => render(createElement(TrustHandoff, { handoff: { ...first, ...props } }));
const admin = (props: Partial<TrustRow>) => {
  const row: TrustRow = {
    ...first, decision: null, title: "Tent", owner: "A", renter: "B",
    ownerCheckIn: null, renterCheckIn: null, ownerNote: null, renterNote: null,
    reason: null, decidedAt: null, ...props,
  };
  return render(createElement(TrustReviews, { outstanding: [row], pending: [], reviewed: [] }));
};

test("member sees the appointment and independent choices separately from the 30-minute statement gate", () => {
  assert.doesNotMatch(member({ asOf: stamp(-1) }), /Optional early review/);
  const page = member({});
  assert.match(page, /Optional early review/);
  assert.match(page, /Booking #14/);
  assert.match(page, /Owner missed the return/);
  assert.match(page, /Renter missed the return/);
  assert.match(page, /Dismiss without a deduction/);
  assert.match(member({ asOf: stamp(1_799_999) }), /You can send it from/);
  assert.match(member({ asOf: stamp(1_800_000) }), /You can send a private statement/);
  for (const props of [{ asOf: stamp(day) }, { returnReview: null }, { disputeOpen: true }]) {
    assert.doesNotMatch(member(props), /Optional early review/);
  }
});

test("Admin can investigate now, but has no decision action without matching confirmations or the elapsed day", () => {
  const page = admin({ ownerNote: "Owner statement", renterNote: "Renter statement" });
  assert.match(page, /Investigate return/);
  assert.doesNotMatch(page, /Review attendance/);
  assert.doesNotMatch(admin({ asOf: stamp(day - 1), returnReview: null }), /Review attendance/);
  assert.match(admin({ asOf: stamp(day), returnReview: null }), /Review attendance/);
  const returnReview = { revision: 4, mine: null, agreed: "OWNER" as const };
  assert.match(admin({ returnReview }), /Review attendance/);
  assert.doesNotMatch(admin({ returnReview, openDisputeId: 17 }), /Review attendance/);
});
