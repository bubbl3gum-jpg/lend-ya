import { RentalError } from "./rental-errors";
export const MAX_CLIP_BYTES = 30 * 1024 * 1024;
export const videoStages = {
  HANDOFF_OWNER: "Pickup · Owner preparation",
  HANDOFF_BORROWER: "Pickup · Renter receipt",
  RETURN_BORROWER: "Return · Renter handoff",
  RECEIPT_OWNER: "Return · Owner receipt",
  INSPECTION_OWNER: "Return · Owner inspection",
  DAMAGE_RESPONSE: "Damage claim · Renter response",
};
export type VideoStage = keyof typeof videoStages;
export function validClip(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      value,
    )
  );
}
export function parseClips(value: unknown): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every(validClip) ||
    new Set(value).size !== value.length
  )
    throw new RentalError("Check the attached videos.", 400);
  return value;
}
