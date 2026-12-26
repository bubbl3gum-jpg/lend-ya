// Never reflect free-form report reasons, statements or private decision notes.
export function safeListingCategory(raw: string) {
  return ["Prohibited item", "Inaccurate listing", "Safety concern"].includes(raw)
    ? raw
    : "Other";
}

export type ListingNotice = {
  id: number;
  listingId: number;
  title: string;
  category: string;
  kind: "OPEN" | "DISMISSED" | "RESTRICTED" | "REMOVED" | "RESTORED";
  createdAt: string;
  acknowledgedAt: string | null;
  superseded: boolean;
  violationNumber: number | null;
  pausedUntil: string | null;
  escalated: boolean;
  removed: boolean;
  restricted: boolean;
  pending: boolean;
};
