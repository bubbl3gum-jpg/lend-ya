import { Prisma } from "@prisma/client";
import type { parseGrant } from "./input";
import type { AdminWallet, Wallet } from "./types";

type Database = Pick<Prisma.TransactionClient, "$queryRaw">;
type Grant = NonNullable<ReturnType<typeof parseGrant>>;
type Result =
  | { outcome: "created" | "replayed"; grant_id: string; available: string }
  | { outcome: "invalid" | "ineligible" | "conflict"; grant_id: null; available: null };

export async function recordGrant(db: Database, token: string, actorId: number, grant: Grant): Promise<Result | undefined> {
  const [result] = await db.$queryRaw<Result[]>`
    SELECT * FROM manual_panel.grant_credits(
      ${token}, ${actorId}::int, ${grant.userId}::int, ${grant.amount}::numeric,
      ${grant.reason}, ${grant.requestId}::uuid
    )`;
  return result;
}

type Approval = { outcome: "created" | "replayed" | "insufficient" | "unavailable" | "ineligible"; fee: string | null };

export async function approveRental(db: Database, token: string, actorId: number, bookingId: number): Promise<Approval | undefined> {
  const [result] = await db.$queryRaw<Approval[]>`
    SELECT * FROM manual_panel.approve_rental(${token}, ${actorId}::int, ${bookingId}::int)`;
  return result;
}

// The caller has locked the booking and checked that the owner can accept.
// Only legacy requests still need to fund their deposit on acceptance.
// The trigger repeats that check independently, including for other callers.
export async function checkRentalDeposit(db: Database, bookingId: number, renterId: number) {
  await db.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(182421, ${renterId}::int)`;
  const [bill] = await db.$queryRaw<{ eligible: boolean; sufficient: boolean }[]>`
    SELECT (SELECT count(*) FROM manual_panel.wallet_member WHERE active AND id IN (owner_id,renter_id)) = 2 AS eligible,
           (held OR manual_panel.wallet_available(renter_id) >= deposit) AS sufficient
      FROM manual_panel.rental_state WHERE booking_id = ${bookingId} AND renter_id = ${renterId}`;
  if (bill && !bill.eligible) throw new Error("WALLET_UNAVAILABLE");
  if (bill && !bill.sufficient) throw new Error("WALLET_DEPOSIT");
}

export function readWallet(db: Database, id: number, admin: true): Promise<AdminWallet>;
export function readWallet(db: Database, id: number, admin: false): Promise<Wallet>;
export async function readWallet(db: Database, id: number, admin: boolean): Promise<Wallet> {
  // One snapshot for the complete balance and most recent movements. Only
  // the Admin projection includes grant reasons and operator identities.
  type Entry = Wallet["entries"][number];
  type Row = Omit<Entry, "kind"> & {
    kind: Entry["kind"]; bookingId: number | null; available: string; held: string;
    actorId?: number | null; reason?: string;
  };
  const rows = await db.$queryRaw<Row[]>`
    SELECT id, kind, amount::text, booking_id AS "bookingId",
           to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
           (sum(amount) OVER ())::text AS available,
           coalesce(-sum(amount) FILTER (WHERE kind IN ('DEPOSIT_HOLD','DEPOSIT_RELEASE')) OVER (), 0.00)::text AS held
           ${admin ? Prisma.sql`, actor_id AS "actorId", reason` : Prisma.empty}
      FROM manual_panel.wallet_movement WHERE user_id = ${id}
     ORDER BY recorded_at DESC, id DESC LIMIT 50`;
  const held = rows[0]?.held;
  return {
    available: rows[0]?.available ?? "0.00",
    ...(held && held !== "0.00" ? { held } : {}),
    entries: rows.map(({ id, kind, amount, createdAt, bookingId, actorId, reason }) => {
      const entry: Entry = kind === "GRANT" ? { id, kind, amount, createdAt }
        : { id, kind, amount, createdAt, bookingId: bookingId! };
      if (!admin) return entry;
      if (actorId === undefined || reason === undefined) throw new Error("Incomplete movement details.");
      return { ...entry, actorId, reason };
    }),
  };
}
