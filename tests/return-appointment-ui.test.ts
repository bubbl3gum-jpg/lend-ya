import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { jsx } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { TrustHandoff } from "../components/trust-handoff";
import { LocaleProvider } from "../components/i18n/locale";
import { ReturnAppointment } from "../components/return-appointment";
import type { ReturnPolicy } from "../lib/return-policy/types";

const hour = 3_600_000;
const stamp = (offset = 0) => new Date(Date.parse("2027-01-01T07:00:00Z") + offset).toISOString();
const base: ReturnPolicy = {
  now: stamp(), dueAt: stamp(), originalDueAt: stamp(), graceEndsAt: stamp(hour),
  renterAt: null, ownerAt: null, renterPresent: false, ownerPresent: false, revision: 0,
  proposal: null, reported: false, incident: null, resolved: false, received: false,
  canCheckIn: true, canArrange: true, extraSeconds: 0,
};
const ownerArrived = { ownerPresent: true, ownerAt: stamp() };
const renterArrived = { renterPresent: true, renterAt: stamp() };

function page(overrides: Partial<ReturnPolicy>, owner = false, zh = false, refreshNeeded = false) {
  const element = createElement(ReturnAppointment, {
    policy: { ...base, ...overrides }, bookingId: 12, owner, busy: false,
    testLocation: false, locationPending: false, refreshNeeded, onArrive() {}, async onUpdate() {},
  });
  return renderToStaticMarkup(jsx(LocaleProvider, {
    initialLocale: zh ? "zh-TW" : "en", children: element,
  }));
}

test("a suggested early return leaves GPS closed and only the other participant can approve", () => {
  const early = { now: stamp(-hour), canCheckIn: false };
  const mine = { at: stamp(-hour / 2), mine: true };
  const own = page({ ...early, proposal: mine });
  assert.match(own, /GPS check-in opens at the agreed time/);
  assert.match(own, /Waiting for the other person/);
  assert.doesNotMatch(own, /Arrived|Approve this time|Decline time/);
  const other = page({ ...early, proposal: { ...mine, mine: false } }, true);
  assert.match(other, /Approve this time/);
  assert.match(other, /Decline time/);
  assert.doesNotMatch(other, /Arrived/);
  assert.doesNotMatch(page({ proposal: { ...mine, mine: false } }, true), /Approve this time/);
  assert.match(page({ dueAt: mine.at, now: mine.at }), /Arrived/);
});

test("server time and check-in eligibility both gate GPS while the original grace deadline stays fixed", () => {
  assert.doesNotMatch(page({ now: stamp(-1) }), /Arrived/);
  assert.doesNotMatch(page({ canCheckIn: false }), /Arrived/);
  assert.match(page({}), /Arrived/);
  const moved = { dueAt: stamp(2 * hour), canCheckIn: false };
  const grace = page({ ...moved, now: stamp(hour - 1) });
  assert.match(grace, /one-hour grace period/);
  assert.match(grace, /dateTime="2027-01-01T08:00:00.000Z"/i);
  const later = page({ ...moved, now: stamp(hour) });
  assert.match(later, /Extra time is accumulating/);
  assert.match(later, /late rate and cap are pending/);
  assert.doesNotMatch(later, /Arrived|billing has stopped/);
});

test("only the renter can report the missing owner and their first valid arrival stops billing across appointments", () => {
  const renter = page(renterArrived);
  assert.match(renter, /Report missed handoff/);
  assert.match(renter, /Keep the item safe/);
  assert.match(renter, /Rental billing has stopped/);
  assert.match(renter, /physical receipt and inspection/);
  assert.doesNotMatch(page(renterArrived, true), /Report missed handoff/);
  assert.doesNotMatch(page({ ...renterArrived, reported: true }), /Report missed handoff/);
  assert.match(page(ownerArrived), /The owner has arrived/);
  assert.match(page(ownerArrived, true), /Wait for the renter/);
  assert.doesNotMatch(page(ownerArrived), /billing has stopped/);
  assert.match(page({ ...ownerArrived, ...renterArrived }), /Both arrivals verified/);
  const expired = page({ ...ownerArrived, ...renterArrived, extraSeconds: 3661 }, true, false, true);
  assert.match(expired, /Refresh expired GPS checks/);
  assert.match(expired, /Rental billing has stopped/);
  assert.match(expired, /01:01:01/);
  const later = page({ now: stamp(hour * 2), dueAt: stamp(hour * 3), renterAt: stamp(), canCheckIn: false });
  assert.match(later, /Rental billing has stopped/);
  assert.doesNotMatch(later, /Arrived|Extra time is accumulating/);
  assert.doesNotMatch(page({ ...ownerArrived, ...renterArrived, received: true }), /Arrived|Propose return time/);
});

test("only the owner sees a renter-silence report link and other outcomes make no assignment of fault", () => {
  const silent = { incident: "RENTER_SILENCE" } as const;
  assert.match(page(silent, true), /href="\/api\/bookings\/12\/return-incident"/);
  assert.match(page(silent), /deposit is frozen/);
  assert.doesNotMatch(page(silent), /return-incident/);
  for (const incident of ["OWNER_SILENCE", "NEITHER"] as const) {
    const owner = page({ incident }, true);
    assert.match(owner, /Responsibility is still undecided/);
    assert.doesNotMatch(owner, /deposit is frozen|return-incident/);
  }
  assert.doesNotMatch(page({ ...silent, resolved: true }), /deposit is frozen/);
});

test("Taiwan Traditional Chinese covers arrival, billing, escalation and rescheduling", () => {
  const banner = page({ ...renterArrived, incident: "OWNER_SILENCE" }, false, true);
  assert.match(banner, /我已抵達/);
  assert.match(banner, /租金已停止計費/);
  assert.match(banner, /已交由管理員審查/);
  assert.match(banner, /改約歸還時間/);
});

test("enrolled returns retain private statements at 30 minutes and hide legacy findings, penalties and timers", () => {
  function render(offset: number, arrivalPolicy = true) {
    const panel = createElement(TrustHandoff, { handoff: {
      arrivalPolicy, bookingId: 12, stage: "RETURN", dueAt: stamp(hour), asOf: stamp(hour + offset),
      note: null, decision: null, returnOutstanding: true,
      returnReview: { revision: 3, mine: null, agreed: null },
    } });
    return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as AppRouterInstance }, panel));
  }
  assert.match(render(hour / 2, false), /Optional early review/);
  assert.match(render(hour / 2 - 1), /disabled=""[^>]*>Send statement/);
  const eligible = render(hour / 2);
  assert.match(eligible, /Add a private statement/);
  assert.doesNotMatch(eligible, /disabled=""[^>]*>Send statement|Optional early review|Regular hourly charges/);
  assert.doesNotMatch(render(hour * 24), /trust penalty|late fees|hourly charges/);
});
