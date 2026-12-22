import { Prisma } from "@prisma/client";

// Legacy ledgers (including professor workspaces) have no arrival projection.
// Only dates and settlement state are needed here, never incident details.
export async function arrivalCharges(db: Pick<Prisma.TransactionClient, "$queryRaw">) {
  const [result] = await db.$queryRaw<{ installed: boolean }[]>`
    SELECT to_regclass('manual_panel.arrival_charges') IS NOT NULL AS installed`;
  if (!result.installed) {
    return Prisma.sql`(SELECT NULL::int AS booking_id, NULL::json AS arrival, false AS blocked WHERE false)`;
  }
  return Prisma.sql`(
    SELECT booking_id, blocked, json_build_object(
      'baseEndAt',to_char(base_end_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'extraStartAt',to_char(late_start_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'extraEndAt',to_char(late_end_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'incidentOpen',incident_open,'blocked',blocked
    ) AS arrival FROM manual_panel.arrival_charges
  )`;
}
