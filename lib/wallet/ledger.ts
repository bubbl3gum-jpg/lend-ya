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

export function readWallet(db: Database, id: number, admin: true): Promise<AdminWallet>;
export function readWallet(db: Database, id: number, admin: false): Promise<Wallet>;
export async function readWallet(db: Database, id: number, admin: boolean): Promise<Wallet> {
  // One snapshot for both the complete balance and the last 50 entries.
  // Private Admin notes are excluded from participant queries at the source.
  const rows = await db.$queryRaw<(Wallet["entries"][number] & { available: string; actorId?: number; reason?: string })[]>`
    SELECT g.id::text, 'GRANT' AS kind, amount::text,
           to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
           (sum(amount) OVER ())::text AS available
           ${admin ? Prisma.sql`, actor_id AS "actorId", reason` : Prisma.empty}
      FROM manual_panel.wallet_grant g WHERE user_id = ${id}
     ORDER BY g.id DESC LIMIT 50`;
  return {
    available: rows[0]?.available ?? "0.00",
    entries: rows.map(({ id, kind, amount, createdAt, actorId, reason }) => {
      const entry = { id, kind, amount, createdAt };
      if (!admin) return entry;
      if (actorId === undefined || reason === undefined) throw new Error("Incomplete grant details.");
      return { ...entry, actorId, reason };
    }),
  };
}
