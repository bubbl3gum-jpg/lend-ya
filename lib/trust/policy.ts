// Staging policy shared by the database installer, server projection and user interface.
export const GRACE_MINUTES = 30;
export const TEST_PICKUP_MINUTES = 1;
export const TEST_RETURN_MINUTES = 5;
export const TEST_RECOVERY_MINUTES = 5;
export const STARTING_SCORE = 80;
export const REWARD_POINTS = 2;
export const AUTO_PICKUP_POINTS = 2;
export const REPEAT_PICKUP_POINTS = 3;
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
export type TrustSummary = { score: number; base: number; rewarded: number; misses: number; ownerReturnMisses: number; autoPickupMisses?: number; autoPickupPoints?: number; disputePoints?: number };
// The first return decision is timed from the agreed end. A renter no-show
// finding starts a new, independent grace period for late fees.
export const RETURN_REVIEW_HOURS = 24;
export function attendanceReviewAt(stage: Stage, due: number, reviewMinutes?: number) {
  return due + (reviewMinutes ?? (stage === "RETURN" ? RETURN_REVIEW_HOURS * 60 : GRACE_MINUTES)) * 60_000;
}
export const RETURN_GRACE_HOURS = 24;
export const RETURN_LIMIT_HOURS = 14 * 24;
type RecoveryWindow = { reviewMinutes?: number; fastRecovery?: boolean; graceEndsAt?: string; returnLimitAt?: string };
export function recoveryWindow(confirmedAt: Date | null, fast = false): RecoveryWindow {
  if (!confirmedAt) return {};
  const after = (hours: number) => new Date(confirmedAt.getTime() + hours * 3_600_000).toISOString();
  return {
    ...(fast ? { fastRecovery: true } : {}),
    graceEndsAt: fast ? new Date(confirmedAt.getTime() + TEST_RECOVERY_MINUTES * 60_000).toISOString() : after(RETURN_GRACE_HOURS),
    returnLimitAt: after(RETURN_LIMIT_HOURS),
  };
}

// Presets prevent case notes or personal contact details reaching a participant.
export const returnUpdateText = {
  REVIEWING: "Admin is reviewing the return records and both participants’ accounts.",
  CONTACTING: "Admin is trying to reach the renter. Keep return arrangements in the booking chat.",
  ARRANGE_RETURN: "Check the proposed handoff time with the renter. Confirm receipt only when you have the item.",
  SUPPORT: "Contact customer service with your booking number if you have more information.",
  OUTSTANDING: "Recovery is still open. Keep your handoff records and tell Admin if the item is returned.",
} as const;
export type ReturnUpdateCode = keyof typeof returnUpdateText;
export type ReturnCase = {
  confirmedAt: string;
  requestedAt: string | null;
  contactedAt: string | null;
  investigatedAt: string | null;
  reportedAt: string | null;
  update: { code: ReturnUpdateCode; at: string } | null;
  canRequest: boolean;
};

export type MemberHandoff = RecoveryWindow & {
  autoPickup?: { points: number; ownerVerified: boolean; renterVerified: boolean; cancelled: boolean };
  returnCase?: ReturnCase | null;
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
export type TrustRow = RecoveryWindow & {
  returnCase?: ReturnCase | null;
  checkOn?: "OWNER" | "RENTER" | "BOTH" | null;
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
    if (typeof change !== "number" && change.stage === "PICKUP" &&
        (delta === -AUTO_PICKUP_POINTS || delta === -REPEAT_PICKUP_POINTS)) {
      result.autoPickupMisses = (result.autoPickupMisses ?? 0) + 1;
      result.autoPickupPoints = (result.autoPickupPoints ?? 0) - delta;
    }
    if (delta > 0) result.rewarded++;
    if (delta < 0) result.misses++;
    if (delta === -OWNER_RETURN_POINTS) result.ownerReturnMisses++;
  }
  return result;
}
