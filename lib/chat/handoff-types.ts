export type HandoffStage = "PICKUP" | "RETURN";
export type HandoffKind = "EXTEND" | "RESCHEDULE";
export type HandoffPanel = {
  asOf: number;
  bookings: { bookingId: number; stage: HandoffStage; currentAt: string; returnAt: string }[];
  unavailable: { bookingId: number; stage: HandoffStage; currentAt: string; overdue: boolean }[];
  requests: {
    id: number; bookingId: number; stage: HandoffStage; kind: HandoffKind; requesterId: number;
    currentAt: string; proposedAt: string; createdAt: string; decidedAt: string | null;
    status: "PENDING" | "ACCEPTED" | "DECLINED" | "WITHDRAWN" | "EXPIRED";
  }[];
};
