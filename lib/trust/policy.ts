// Staging policy shared by the database installer, server projection and user interface.
export const GRACE_MINUTES = 30;
export const STARTING_SCORE = 80;
export const REWARD_POINTS = 2;
export const NO_SHOW_POINTS = 10;
export type Stage = "PICKUP" | "RETURN";
export type Decision = "OWNER" | "RENTER" | "DISMISS" | "REVERSE";
export type TrustSummary = { score: number; base: number; rewarded: number; misses: number };
export type MemberHandoff = {
  bookingId: number;
  stage: Stage;
  returnOutstanding?: boolean;
  dueAt: string;
  asOf: string;
  decision: "MISSED" | "CLEARED" | "REVERSED" | null;
  disputeOpen?: boolean;
  note: string | null;
};
export type TrustRow = {
  bookingId: number;
  stage: Stage;
  returnOutstanding?: boolean;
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
  const result = { score: start, base: start, rewarded: 0, misses: 0 };
  for (const delta of points) {
    result.score = Math.max(0, Math.min(100, result.score + delta));
    if (delta > 0) result.rewarded++;
    if (delta < 0) result.misses++;
  }
  return result;
}
