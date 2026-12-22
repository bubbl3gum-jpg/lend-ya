import "server-only";
import type { Prisma } from "@prisma/client";
import { databaseMarker } from "../disposable-database-markers";
import { prisma } from "../prisma";
import { stagingOrigin } from "../staging-config";
import { verifiedStagingWorkspace } from "../staging-workspace";
import { declineCapabilities, pickupBill } from "./decline-ledger";

// Never cancel without the wallet on a staged workspace. The no-wallet path
// exists only in the marked, disposable rental test database.
export async function pickupDeclineAvailable(db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma) {
  if (stagingOrigin()) {
    if (!await verifiedStagingWorkspace(db)) return false;
    const { wallet, upgraded } = await declineCapabilities(db);
    return wallet && upgraded;
  }
  const run = process.env.MRT_TEST_RUN_ID;
  if (!run || !/^[0-9a-f]{24}$/.test(run) || !process.env.DATABASE_URL ||
      process.env.PROFESSOR_DEMO_ORIGIN || process.env.LENDYA_STAGING) return false;
  const row = await databaseMarker(db);
  return row?.name === new URL(process.env.DATABASE_URL).pathname.slice(1) &&
    row.marker === `hustlen-mrt-test:${run}` && !(await declineCapabilities(db)).wallet;
}

export async function pickupDecline(bookingId: number, userId: number) {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, status: "CANCELLED", OR: [{ ownerId: userId }, { renterId: userId }] },
    select: {
      renterId: true, cancelledBy: true, cancellationReason: true,
      meetup: { select: { events: {
        where: { purpose: "PICKUP", kind: "PICKUP_DECLINED" },
        select: { actorId: true }, take: 1,
      } } },
    },
  });
  if (!booking || booking.cancelledBy !== booking.renterId ||
      booking.meetup?.events[0]?.actorId !== booking.renterId) return null;
  // Historical outcomes remain readable when the proposed writer is drained
  // or rolled back. The event and wallet movement outlive the write function.
  const { wallet } = await declineCapabilities(prisma);
  const bill = wallet ? await pickupBill(prisma, bookingId) : null;
  return { released: bill?.released ?? "0.00", reason: booking.cancellationReason };
}
