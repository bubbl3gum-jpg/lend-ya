import "server-only";
import { Prisma } from "@prisma/client";
import type { RentalBill, RentalBilling } from "./types";
import { cache } from "react";
import { getCurrentUser } from "@/lib/auth";
import { requireAdminPage } from "@/lib/admin/auth";
import { parsePathId } from "@/lib/api-validation";
import { prisma } from "@/lib/prisma";
import { ownsProfessorWorkspace } from "@/lib/professor-workspace";
import { stagingOrigin } from "@/lib/staging-config";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";
import { arrivalCharges } from "./arrival";
import { readWallet } from "./ledger";

export const walletOrigin = cache(async () => {
  const staging = stagingOrigin();
  if (staging) return (await verifiedStagingWorkspace(prisma)) ? staging : null;
  const local = process.env.PROFESSOR_DEMO_ORIGIN;
  if (!local || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(local)) return null;
  return (await ownsProfessorWorkspace(prisma)) ? local : null;
});

export async function walletEnabled() {
  return !!await walletOrigin();
}

const ordinary = { role: "USER", chatReviewer: null, staffAssociation: null } as const;
const select = { id: true, name: true, email: true, accountStatus: true } as const;

export const memberWalletEnabled = cache(async (userId: number) =>
  await walletEnabled() && !!(await prisma.user.findFirst({
    where: { ...ordinary, id: userId }, select: { id: true },
  }))
);

export async function memberWallet(userId: number) {
  const user = await getCurrentUser();
  if (user?.id !== userId || user.role !== "USER" || !(await memberWalletEnabled(userId))) return null;
  return readWallet(prisma, userId, false);
}

export async function walletDesk(search: string, userId: number | null) {
  await requireAdminPage();
  if (!(await walletEnabled())) throw new Error("Wallet unavailable.");
  if (userId !== null) {
    const selected = await prisma.user.findFirst({ where: { ...ordinary, id: userId }, select });
    return { accounts: [], selected, wallet: selected ? await readWallet(prisma, userId, true) : null };
  }
  const id = parsePathId(search.replace(/^#/, ""));
  const contains = search.replace(/[\\%_]/g, "\\$&");
  const accounts = await prisma.user.findMany({
    select,
    where: {
      ...ordinary,
      id: id ?? undefined,
      OR: search && !id ? [
        { email: { contains, mode: "insensitive" } },
        { name: { contains, mode: "insensitive" } },
      ] : undefined,
    },
    orderBy: { id: "desc" }, take: 50,
  });
  return { accounts, selected: null, wallet: null };
}

// Only the two parties can read the booking charge. Neither participant sees
// the other party's balance, grant history, or the approving administrator.
export async function rentalBillings(bookingIds: number[]) {
  const user = await getCurrentUser();
  if (!bookingIds.length || !user || !(await memberWalletEnabled(user.id))) return new Map<number, RentalBilling>();
  return readBillings(bookingIds, Prisma.sql`AND ${user.id} IN (owner_id,renter_id)`);
}

// Read the saved bill, never a current attendance decision or listing deposit.
// The local professor workspace has no staging attendance columns.
function attendanceCharges() {
  if (!stagingOrigin()) return Prisma.sql`NULL::text AS "ownerCutoffAt", NULL::json AS "lateCharge"`;
  return Prisma.sql`
    to_char(q.owner_cutoff_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "ownerCutoffAt",
    CASE WHEN q.late_fee IS NOT NULL THEN json_build_object(
      'baseFee', (q.fee - q.late_fee)::text, 'fee', q.late_fee::text, 'hours', q.late_hours,
      'dueAt', to_char(q.scheduled_end_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'confirmedAt', to_char(q.late_confirmed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'startsAt', to_char(q.late_start_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'endsAt', to_char(q.late_end_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ) END AS "lateCharge"`;
}

async function readBillings(bookingIds: number[], access: Prisma.Sql) {
  const bills = await prisma.$queryRaw<RentalBilling[]>`
    SELECT booking_id AS "bookingId", fee::text, days, deposit::text, held,
           daily_price::text AS "dailyPrice", extra_hours AS "extraHours", completed_at IS NOT NULL AS billed,
           to_char(pickup_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "pickupAt",
           to_char(received_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "receivedAt",
           ${attendanceCharges()}, a.arrival,
           to_char(approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "approvedAt",
           CASE WHEN approved_at IS NOT NULL THEN 'PAID'
                WHEN status='CANCELLED' THEN 'CANCELLED'
                WHEN a.blocked THEN 'REVIEW'
                WHEN clean AND completed_at IS NOT NULL THEN 'PENDING_APPROVAL'
                WHEN disputed OR inspected OR status IN ('COMPLETED','DISPUTED','ADMIN_CLOSED') THEN 'REVIEW'
                WHEN accepted THEN 'HELD'
                ELSE 'REQUESTED' END AS state
    FROM manual_panel.rental_state q LEFT JOIN ${await arrivalCharges(prisma)} a USING (booking_id)
    WHERE booking_id IN (${Prisma.join(bookingIds)}) ${access}`;
  return new Map(bills.map(bill => [bill.bookingId, bill]));
}

export async function rentalBilling(bookingId: number) {
  return (await rentalBillings([bookingId])).get(bookingId) ?? null;
}

export async function adminBookingBilling(bookingId: number) {
  await requireAdminPage();
  if (!(await walletEnabled())) return null;
  return (await readBillings([bookingId], Prisma.empty)).get(bookingId) ?? null;
}

export async function pendingBillCount() {
  await requireAdminPage();
  if (!(await walletEnabled())) return null;
  const [result] = await prisma.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM manual_panel.rental_state
    LEFT JOIN ${await arrivalCharges(prisma)} a USING (booking_id)
    WHERE a.blocked IS NOT TRUE AND completed_at IS NOT NULL AND approved_at IS NULL AND clean AND (held OR deposit=0)`;
  return result.count;
}

export async function adminRentalBills() {
  await requireAdminPage();
  if (!(await walletEnabled())) throw new Error("Wallet unavailable.");
  return prisma.$queryRaw<RentalBill[]>`
    WITH queue AS (
      SELECT s.*, row_number() OVER (PARTITION BY approved_at IS NULL ORDER BY approved_at DESC, booking_id DESC) AS position
        FROM manual_panel.rental_state s
       WHERE completed_at IS NOT NULL AND (approved_at IS NOT NULL OR (clean AND (held OR deposit=0)))
    )
    SELECT q.booking_id AS "bookingId", l.title, q.owner_id AS "ownerId", q.renter_id AS "renterId",
           o.name AS "ownerName", r.name AS "renterName", q.days, q.daily_price::text AS "dailyPrice",
           q.fee::text, q.deposit::text, q.approved_by AS "approvedBy",
           q.held, q.extra_hours AS "extraHours",
           to_char(q.pickup_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "pickupAt",
           to_char(q.received_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "receivedAt",
           ${attendanceCharges()}, a.arrival,
           to_char(q.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "completedAt",
           to_char(q.approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "approvedAt",
           coalesce(om.active AND rm.active, false) AS eligible,
           (q.approved_at IS NULL AND a.blocked IS NOT TRUE AND manual_panel.wallet_available(q.renter_id) + q.deposit >= q.fee) AS "canPay"
      FROM queue q JOIN "Booking" b ON b.id=q.booking_id JOIN "Listing" l ON l.id=b."listingId"
        JOIN "User" o ON o.id=q.owner_id JOIN "User" r ON r.id=q.renter_id
        LEFT JOIN manual_panel.wallet_member om ON om.id=q.owner_id
        LEFT JOIN manual_panel.wallet_member rm ON rm.id=q.renter_id
        LEFT JOIN ${await arrivalCharges(prisma)} a ON a.booking_id=q.booking_id
     WHERE q.approved_at IS NULL OR q.position <= 10
     ORDER BY q.approved_at DESC NULLS FIRST, q.completed_at, q.booking_id`;
}
