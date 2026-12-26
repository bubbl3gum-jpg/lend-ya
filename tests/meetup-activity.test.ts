import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkActivity,
  recordedActivity,
  summarizeStage,
  timing,
  type Stage,
} from "../lib/admin/meetup-activity";
import { LOCATION_POLICY } from "../lib/meetup/location";

const booking = { ownerId: 3, renterId: 7 };
const due = new Date("2026-12-25T08:00:00.000Z");
const at = (seconds: number) => new Date(due.getTime() + 1000 * seconds);
const check = (userId: number, seconds: number, purpose: Stage = "PICKUP") => ({
  userId,
  purpose,
  role: userId === 3 ? "OWNER" : "BORROWER",
  outcome: "VERIFIED",
  reason: "WITHIN_PILOT_AREA",
  policyVersion: LOCATION_POLICY,
  createdAt: at(seconds),
  expiresAt: at(seconds + 600),
});
const gps = (id: number, s: number, stage?: Stage) =>
  checkActivity(booking, check(id, s, stage))!;

test("arrival order is per stage, sorted by server time and anchored at the first successful check", () => {
  const events = [
    gps(3, 240),
    gps(7, 83),
    gps(3, -45),
    gps(7, -90, "RETURN"),
    gps(3, 0, "RETURN"),
    checkActivity(booking, {
      ...check(7, -60),
      outcome: "INACCURATE",
      reason: "LOW_ACCURACY",
    })!,
  ];
  const pickup = summarizeStage("PICKUP", due, events);
  const [owner, renter] = pickup.periods[0].rows;
  assert.equal(owner.order, "First");
  assert.equal(renter.order, "Second");
  assert.equal(owner.attempts, 2);
  assert.equal(renter.attempts, 2);
  assert.equal(timing(owner.first!.at, due), "45s before schedule");
  assert.equal(timing(renter.first!.at, due), "1m 23s after schedule");
  assert.equal(owner.latest?.at.getTime(), at(240).getTime());
  assert.equal(pickup.timeline.length, 4);
  assert.deepEqual(
    summarizeStage("RETURN", due, events).periods[0].rows.map((r) => r.order),
    ["Second", "First"],
  );
  assert.equal(timing(due, due), "At the scheduled time");
});

test("no GPS credit for failed checks, simulations, manual agreements, QR events or unknown policies", () => {
  const raw = check(7, 2);
  const checks = [
    { ...raw, outcome: "UNAVAILABLE", reason: "DENIED" },
    { ...raw, outcome: "INACCURATE", reason: "LOW_ACCURACY" },
    { ...raw, outcome: "OUTSIDE", reason: "OUTSIDE_PILOT_AREA" },
    {
      ...raw,
      outcome: "UNAVAILABLE",
      reason: "TEST_LOCATION",
      policyVersion: "a".repeat(32),
    },
    { ...raw, policyVersion: "f".repeat(32) },
    { ...raw, policyVersion: "unknown" },
  ];
  const events = [
    ...checks.map((c) => checkActivity(booking, c)!),
    recordedActivity(booking, "PICKUP", 7, "REDUCED_ASSURANCE_ACK", at(30))!,
    recordedActivity(booking, "PICKUP", 7, "CHALLENGE_VERIFIED", at(40))!,
  ];
  const [, renter] = summarizeStage("PICKUP", due, events).periods[0].rows;
  assert.equal(renter.attempts, checks.length);
  assert.equal(renter.first, undefined);
  assert.equal(renter.order, null);
  assert.match(events[3].label, /Developer Mode/);
  assert.equal(checkActivity(booking, { ...raw, role: "OWNER" }), null);
  assert.equal(checkActivity(booking, check(100, 4)), null);
  assert.equal(
    recordedActivity(booking, "PICKUP", 3, "CHECKIN_VERIFIED", due),
    null,
  );
  assert.equal(
    recordedActivity(booking, "PICKUP", 3, "private data", due),
    null,
  );
});

test("a missing check is distinct from a failed check, and ties never choose a winner", () => {
  const arr = (...ids: number[]) =>
    summarizeStage(
      "PICKUP",
      due,
      ids.map((id) => gps(id, 10)),
    ).periods[0].rows;
  assert.deepEqual(
    arr(7, 3).map((x) => x.order),
    ["Same time", "Same time"],
  );
  assert.deepEqual(
    arr(3).map((x) => [x.order, x.attempts]),
    [
      ["Only verified", 1],
      [null, 0],
    ],
  );
  assert.deepEqual(
    arr().map((x) => x.order),
    [null, null],
  );
});

test("only agreed appointments reset arrival order and previous evidence remains visible", () => {
  const events = [
    gps(3, 5, "RETURN"),
    recordedActivity(booking, "RETURN", 7, "PLAN_PROPOSE", at(12), at(1200))!,
    recordedActivity(booking, "RETURN", 3, "PLAN_DECLINE", at(15), at(1200))!,
    recordedActivity(booking, "RETURN", 3, "PLAN_ACCEPT", at(30), at(1800))!,
    gps(7, 1780, "RETURN"),
    gps(3, 1860, "RETURN"),
    recordedActivity(booking, "RETURN", 99, "PLAN_MISSED", at(3700), at(1800))!,
    recordedActivity(booking, "RETURN", 3, "PLAN_ACCEPT", at(3900), at(7200))!,
  ];
  const { timeline, periods } = summarizeStage("RETURN", due, events);
  assert.equal(timeline.length, 8);
  assert.deepEqual(
    periods.map((p) => p.rows.map((r) => r.order)),
    [
      ["Only verified", null],
      ["Second", "First"],
      [null, null],
    ],
  );
  assert.equal(
    timing(periods[1].rows[0].first!.at, periods[1].due),
    "1m after schedule",
  );
  const change = recordedActivity(
    booking,
    "PICKUP",
    7,
    "REQUEST_ACCEPTED",
    at(-300),
    at(600),
  )!;
  const revised = summarizeStage("PICKUP", at(600), [
    gps(7, -301),
    change,
    gps(3, 630),
  ]);
  assert.equal(revised.timeline.length, 3);
  assert.equal(revised.periods.length, 1);
  assert.equal(revised.periods[0].rows[1].attempts, 0);
});
