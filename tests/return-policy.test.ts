import assert from "node:assert/strict";
import test from "node:test";
import { checkAppointment, parseChange, participantPolicy } from "../lib/return-policy/service";

const original = new Date("2026-12-22T07:00:00.000Z");
const current = new Date("2026-12-22T09:00:00.000Z");
const row = {
  now: current, due_at: current, original_due_at: original, revision: 2, after_check_id: 1,
  proposal_at: null, proposed_by: null, owner_at: null, renter_at: null,
  owner_present: false, renter_present: false, reported_at: null, incident: null, resolved_at: null,
};
const pickup = new Date(+original - 86_400_000);

test("Taipei 15:00 to 17:00 reschedule preserves the original 16:00 end of grace", () => {
  const atFive = participantPolicy(row, 1, true, null, pickup)!;
  assert.equal(atFive.graceEndsAt, "2026-12-22T08:00:00.000Z");
  assert.equal(atFive.extraSeconds, 3600);
  assert.ok(atFive.canCheckIn);
  const later = participantPolicy({ ...row, now: new Date(+current+86400000), renter_at: current }, 1, true, null, pickup)!;
  assert.equal(later.extraSeconds, 3600);
  assert.equal(later.received, false);
  assert.equal(later.canArrange, true);
  assert.equal(participantPolicy(row, 1, false, current, pickup)?.canCheckIn, false);
  assert.equal(participantPolicy(null, 1, true, null, pickup), null);
});

test("only a fresh sample from the approved appointment can count", () => {
  const input = { appointmentRevision: 2, timestamp: +current };
  assert.throws(() => checkAppointment({ ...row, now: new Date(+current - 1) }, input), { status: 409 });
  assert.throws(() => checkAppointment(row, { ...input, timestamp: +current - 1 }), { status: 409 });
  assert.throws(() => checkAppointment(row, { ...input, appointmentRevision: 1 }), { status: 409 });
  assert.throws(() => checkAppointment(row, {}), { status: 409 });
  checkAppointment(row, input);
  checkAppointment(null, {});
});

test("appointment actions never accept caller-supplied identities, rewards or alternative terms", () => {
  const action = { action: "ACCEPT", revision: 0 };
  const propose = { ...action, action: "PROPOSE", at: current.toISOString() };
  for (const bad of [{ ...action, owner: true }, { ...action, at: current.toISOString() },
    { ...action, revision: 1.5 }, { ...action, action: "EXTEND_FOR_FREE" }, { ...action, fee: 0 },
    { ...propose, at: "2026-02-31T07:00:00.000Z" }, { ...propose, at: "17:00" }])
    assert.throws(() => parseChange(bad), { status: 400 });
  assert.equal(parseChange(action).time, null);
  assert.deepEqual(parseChange(propose).time, current);
});
