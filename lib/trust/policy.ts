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
type Reschedule = { at: string; accepted: boolean; declined: boolean; version: number };
export type Stage = "PICKUP" | "RETURN";
export type Decision = "OWNER" | "RENTER" | "DISMISS" | "REVERSE";
export type TrustSummary = { score: number; base: number; rewarded: number; misses: number; ownerReturnMisses: number };
export type MemberHandoff = {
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
export type TrustRow = {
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
export function scoreHistory(base: number | null, points: number[]): TrustSummary {
  const start = Math.max(0, Math.min(100, base ?? STARTING_SCORE));
  const result = { score: start, base: start, rewarded: 0, misses: 0, ownerReturnMisses: 0 };
  for (const delta of points) {
    result.score = Math.max(0, Math.min(100, result.score + delta));
    if (delta > 0) result.rewarded++;
    if (delta < 0) result.misses++;
    if (delta === -OWNER_RETURN_POINTS) result.ownerReturnMisses++;
  }
  return result;
}
