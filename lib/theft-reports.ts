import "server-only";
import type { Prisma } from "@prisma/client";
import { currentSessionToken } from "./auth";
import { prisma } from "./prisma";
import { primaryStagingService } from "./staging-config";
import { verifiedStagingWorkspace } from "./staging-workspace";

export type TheftReport = {
  booking: number;
  latest: { action: string; at: string } | null;
  state: "OPEN" | "REVIEW" | "PAUSED" | "DISMISSED" | "RESOLVED";
  revision: number;
  outstanding: boolean;
  received: boolean;
  events: {
    action: string;
    actor: number | null;
    photos: number[];
    note: string;
    contact: string;
    at: string;
  }[];
};

export async function theftReports(actor: number, booking = 0) {
  if (!primaryStagingService(process.env)) return null;
  const token = await currentSessionToken();
  if (!token || !(await verifiedStagingWorkspace(prisma))) return null;
  const rows = await prisma.$queryRaw<{ item: TheftReport }[]>`
    SELECT manual_panel.theft_feed(${token},${actor}::int,${booking}::int) AS item`;
  return rows.map((row) => row.item);
}

export async function borrowingPaused(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  renter: number,
) {
  if (!primaryStagingService(process.env)) return false;
  const [row] = await db.$queryRaw<{ paused: boolean }[]>`
    SELECT manual_panel.borrowing_paused(${renter}::int) AS paused`;
  return row.paused;
}
