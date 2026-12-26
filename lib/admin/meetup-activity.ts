import { LOCATION_POLICY } from "../meetup/location";

export type Stage = "PICKUP" | "RETURN";
export type Party = "Owner" | "Renter";
export type Actor = Party | "Admin" | "System";
export type Participants = { ownerId: number; renterId: number };
export type Activity = {
  stage: Stage;
  at: Date;
  actor: Actor;
  label: string;
  appointment?: Date;
  reschedule?: "update" | "replacement";
  check?: { verified: boolean; expiresAt: Date };
};
type Check = {
  purpose: string;
  role: string;
  userId: number;
  outcome: string;
  reason: string;
  policyVersion: string;
  createdAt: Date;
  expiresAt: Date;
};

export function party(b: Participants, id: number) {
  return id === b.ownerId ? "Owner" : id === b.renterId ? "Renter" : null;
}

const failed: Record<string, string> = {
  DENIED: "Location permission denied",
  TIMEOUT: "Location check timed out",
  UNSUPPORTED: "Location unsupported",
  NO_VALIDATED_COORDINATES: "Station coordinates unavailable",
};

export function checkActivity(b: Participants, c: Check): Activity | null {
  const actor = party(b, c.userId);
  if (
    !actor ||
    c.role !== (actor === "Owner" ? "OWNER" : "BORROWER") ||
    (c.purpose !== "PICKUP" && c.purpose !== "RETURN")
  )
    return null;
  const simulation =
    c.reason === "TEST_LOCATION" || /^[a-f0-9]{32}$/.test(c.policyVersion);
  const verified =
    !simulation &&
    c.policyVersion === LOCATION_POLICY &&
    c.outcome === "VERIFIED";
  const label = verified
    ? "GPS check-in verified"
    : c.reason === "TEST_LOCATION"
      ? "Simulated check-in"
      : c.outcome === "OUTSIDE"
        ? "Outside the meeting area"
        : c.outcome === "INACCURATE"
          ? "Location too imprecise"
          : c.outcome === "UNAVAILABLE"
            ? Object.hasOwn(failed, c.reason)
              ? failed[c.reason]
              : "Location unavailable"
            : "Unrecognized check-in policy";
  return {
    actor,
    stage: c.purpose,
    at: c.createdAt,
    label: simulation ? "Developer Mode · " + label : label,
    check: { verified, expiresAt: c.expiresAt },
  };
}

// Display only known event labels. The check-in table owns attempts, including
// failures. Its parallel CHECKIN_* audit events must not double the counts.
const labels: Record<string, string> = {
  NEW_BOOKING_VERIFICATION: "Meetup verification enabled",
  PREVIEW_ENROLLED: "Meetup verification enabled",
  REDUCED_ASSURANCE_ACK: "Agreed to proceed without GPS verification",
  CHALLENGE_ISSUED: "Handoff code issued",
  CHALLENGE_VERIFIED: "Handoff code verified",
  VERIFY_WRONG_PARTICIPANT: "Code rejected for this participant",
  VERIFY_RATE_LIMIT: "Code verification rate limit reached",
  VERIFY_SECRET_FAILED: "Incorrect handoff code",
  PHYSICAL_RECEIPT_ACK: "Physical receipt confirmed",
  ASSISTANCE_REQUESTED: "Meetup issue reported",
  TEST_LOCATION_CREATED: "Developer Mode · Test location created",
  TEST_LOCATION_REVOKED: "Developer Mode · Test location cleared",
  TEST_LOCATION_ACK: "Developer Mode · Test location accepted",
  REQUEST_EXTEND: "Extension requested",
  REQUEST_RESCHEDULE: "Reschedule requested",
  REQUEST_ACCEPTED: "Schedule change accepted",
  REQUEST_DECLINED: "Schedule change declined",
  REQUEST_WITHDRAWN: "Schedule change withdrawn",
  PICKUP_MISS_2: "Automatic cancellation · no verified arrival by deadline (−2 trust points)",
  PICKUP_MISS_3: "Automatic cancellation · no verified arrival by deadline (−3 trust points)",
  ATTENDANCE_NOTE: "Attendance statement submitted",
  ATTENDANCE_OWNER: "Owner absence confirmed",
  ATTENDANCE_RENTER: "Renter absence confirmed",
  ATTENDANCE_DISMISS: "Attendance review dismissed",
  ATTENDANCE_REVERSE: "Attendance decision reversed",
  PLAN_PROPOSE: "Replacement return proposed",
  PLAN_ACCEPT: "Replacement return agreed",
  PLAN_DECLINE: "Replacement return declined",
  PLAN_MISSED: "Replacement return recorded as missed",
  VIDEO_ATTACHED: "Video evidence submitted",
};

export function recordedActivity(
  b: Participants,
  stage: string,
  id: number,
  kind: string,
  at: Date,
  appointment?: Date | null,
): Activity | null {
  if (
    (stage !== "PICKUP" && stage !== "RETURN") ||
    !Object.hasOwn(labels, kind)
  )
    return null;
  const review =
    kind === "PLAN_MISSED" ||
    (kind.startsWith("ATTENDANCE_") && kind !== "ATTENDANCE_NOTE");
  const actor = review
    ? "Admin"
    : kind === "NEW_BOOKING_VERIFICATION"
      ? "System"
      : party(b, id);
  if (!actor) return null;
  return {
    actor,
    stage,
    at,
    label: labels[kind],
    appointment: appointment ?? undefined,
    reschedule:
      kind === "PLAN_ACCEPT"
        ? "replacement"
        : kind === "REQUEST_ACCEPTED"
          ? "update"
          : undefined,
  };
}

export function timing(at: Date, due: Date) {
  const diff = at.getTime() - due.getTime();
  if (!diff) return "At the scheduled time";
  const seconds = Math.floor(Math.abs(diff) / 1000);
  const h = Math.floor(seconds / 3600),
    m = Math.floor((seconds % 3600) / 60),
    s = seconds % 60;
  const amount =
    [h && h + "h", m && m + "m", s && s + "s"].filter(Boolean).join(" ") ||
    "Under 1s";
  return amount + (diff > 0 ? " after schedule" : " before schedule");
}

export function summarizeStage(
  stage: Stage,
  scheduled: Date,
  events: Activity[],
) {
  const timeline = events
    .filter((e) => e.stage === stage)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const appointments = [{ due: scheduled, since: null as Date | null }];
  for (const e of timeline) {
    if (e.reschedule && e.appointment) {
      // Booking.startAt/endAt already contain accepted pre-handoff changes.
      // Recovery appointments are additional, the contractual return stays fixed.
      if (e.reschedule === "replacement")
        appointments.push({ due: e.appointment, since: e.at });
      else appointments[0] = { due: e.appointment, since: e.at };
    }
  }
  const periods = appointments.map(({ due, since }, index) => {
    const until = appointments[index + 1]?.since;
    const checks = timeline.filter(
      (e) => e.check && (!since || e.at >= since) && (!until || e.at < until),
    );
    const sides = (["Owner", "Renter"] as const).map((actor) => {
      const attempts = checks.filter((e) => e.actor === actor);
      const first = attempts.find((e) => e.check?.verified);
      return {
        actor,
        attempts: attempts.length,
        first,
        latest: attempts.at(-1),
      };
    });
    const firsts = sides.flatMap((side) =>
      side.first ? [side.first.at.getTime()] : [],
    );
    const rows = sides.map((side) => ({
      ...side,
      order: !side.first
        ? null
        : firsts.length === 1
          ? "Only verified"
          : firsts[0] === firsts[1]
            ? "Same time"
            : side.first.at.getTime() === Math.min(...firsts)
              ? "First"
              : "Second",
    }));
    return { due, rows };
  });
  return { stage, timeline, periods };
}
