import { TRUST_BENEFIT_SCORE } from "./policy";

export type TrustTier = "trusted" | "champion";

export function trustTier(score: number | null | undefined): TrustTier | null {
  if (
    typeof score !== "number" ||
    !Number.isInteger(score) ||
    score < TRUST_BENEFIT_SCORE ||
    score > 100
  )
    return null;
  return score === 100 ? "champion" : "trusted";
}
