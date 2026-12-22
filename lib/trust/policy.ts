// Staging policy shared by the database installer, server projection and user interface.
export const GRACE_MINUTES = 30;
export const STARTING_SCORE = 80;
export const REWARD_POINTS = 2;
export const NO_SHOW_POINTS = 10;
export const OWNER_RETURN_POINTS = 7;
export const TRUST_BENEFIT_SCORE = 90;
export const DEPOSIT_DISCOUNT_PERCENT = 10;
export function noShowPoints(stage: Stage, role: "OWNER" | "RENTER") {
  return stage === "RETURN" && role === "OWNER" ? OWNER_RETURN_POINTS : NO_SHOW_POINTS;
}
type Reschedule = { at: string; accepted: boolean; declined: boolean; missed?: boolean; version: number };
export type Stage = "PICKUP" | "RETURN";
export type Decision = "OWNER" | "RENTER" | "DISMISS" | "REVERSE";
export type ReturnFinding = Exclude<Decision, "REVERSE">;
type ReturnReview = {
  reviewAt?: string;
  returnReview?: {
    revision: number;
    mine: ReturnFinding | null;
    agreed: ReturnFinding | null;
  } | null;
};
export type TrustSummary = { score: number; base: number; rewarded: number; misses: number; ownerReturnMisses: number; disputePoints?: number };
// The first return decision is timed from the agreed end. A renter no-show
// finding starts a new, independent grace period for late fees.
export const RETURN_REVIEW_HOURS = 24;
export function attendanceReviewAt(stage: Stage, due: number) {
  return due + (stage === "RETURN" ? RETURN_REVIEW_HOURS * 3_600_000 : GRACE_MINUTES * 60_000);
}
export const RETURN_GRACE_HOURS = 24;
export const RETURN_LIMIT_HOURS = 14 * 24;
type RecoveryWindow = { graceEndsAt?: string; returnLimitAt?: string };
export function recoveryWindow(confirmedAt: Date | null): RecoveryWindow {
  if (!confirmedAt) return {};
  const after = (hours: number) => new Date(confirmedAt.getTime() + hours * 3_600_000).toISOString();
  return { graceEndsAt: after(RETURN_GRACE_HOURS), returnLimitAt: after(RETURN_LIMIT_HOURS) };
}

export type MemberHandoff = RecoveryWindow & ReturnReview & {
  arrivalPolicy?: boolean;
  lateEstimate?: { hours: number; fee: string; capped: boolean } | null;
  bookingId: number;
  stage: Stage;
  returnOutstanding?: boolean;
  reschedule?: Reschedule | null;
  dueAt: string;
  asOf: string;
  decision: "MISSED" | "CLEARED" | "REVERSED" | null;
  disputeOpen?: boolean;
  returnMissedBy?: "OWNER" | "RENTER" | null;
  note: string | null;
};
export type TrustRow = RecoveryWindow & ReturnReview & {
  ownerFinding?: ReturnFinding | null;
  renterFinding?: ReturnFinding | null;
  asOf?: string;
  followUp?: {
    contactedAt: string | null;
    investigatedAt: string | null;
    reportedAt: string | null;
    reference: string | null;
  } | null;
  bookingId: number;
  stage: Stage;
  returnOutstanding?: boolean;
  reschedule?: Reschedule | null;
  dueAt: string;
  openDisputeId?: number | null;
  title: string;
  owner: string;
  renter: string;
  ownerCheckIn: string | null;
  renterCheckIn: string | null;
  ownerNote: string | null;
  renterNote: string | null;
  decision: Decision | null;
  reason: string | null;
  decidedAt: string | null;
};

// Apply each event in time order. Points above 100 cannot mask a later deduction.
export type TrustChange = { stage: Stage | "COMPLETE" | "DISPUTE"; points: number };
export function scoreHistory(base: number | null, points: (number | TrustChange)[]): TrustSummary {
  const start = Math.max(0, Math.min(100, base ?? STARTING_SCORE));
  const result: TrustSummary = { score: start, base: start, rewarded: 0, misses: 0, ownerReturnMisses: 0 };
  for (const change of points) {
    const delta = typeof change === "number" ? change : change.points;
    result.score = Math.max(0, Math.min(100, result.score + delta));
    // A manually selected 7 or 10 is not an attendance finding.
    if (typeof change !== "number" && change.stage === "DISPUTE") {
      result.disputePoints = (result.disputePoints ?? 0) - delta;
      continue;
    }
    if (delta > 0) result.rewarded++;
    if (delta < 0) result.misses++;
    if (delta === -OWNER_RETURN_POINTS) result.ownerReturnMisses++;
  }
  return result;
}
