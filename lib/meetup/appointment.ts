import type { MemberHandoff } from "../trust/policy";

export type Appointment = { stage: "PICKUP" | "RETURN"; at: string };

// Chat approvals update the booking. After an attendance decision only the
// accepted replacement changes the meetup, never the original rental period.
export function appointmentFor(
  booking: { status: string; startAt: Date; endAt: Date },
  plan?: MemberHandoff["reschedule"],
): Appointment | null {
  if (booking.status === "CONFIRMED" || booking.status === "HANDOFF_PENDING")
    return { stage: "PICKUP", at: booking.startAt.toISOString() };
  if (booking.status !== "IN_USE" && booking.status !== "RETURN_PENDING") return null;
  const at = plan?.accepted && !plan.declined && !plan.missed ? new Date(plan.at) : booking.endAt;
  return { stage: "RETURN", at: at.toISOString() };
}

export function countdownParts(at: number, now: number, compact: boolean) {
  const delta = at - now;
  const step = compact ? 60_000 : 1000;
  // Keep the scheduled minute neutral. Elapsed time never implies fault.
  const phase: "until" | "now" | "since" = delta > 0 ? "until" : delta > -60_000 ? "now" : "since";
  const units = phase === "until" ? Math.ceil(delta / step) : Math.floor(-delta / step);
  const seconds = units * (step / 1000);
  const two = (n: number) => String(Math.floor(n)).padStart(2, "0");
  const hours = two((seconds / 3600) % 24);
  const minutes = two((seconds / 60) % 60);
  const time = compact ? hours + ":" + minutes : hours + ":" + minutes + ":" + two(seconds % 60);
  return {
    phase,
    time,
    days: Math.floor(seconds / 86400),
    next: phase === "now" ? 60_000 + delta : ((delta % step) + step) % step || step,
  };
}
