import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { knownStagingService } from "@/lib/staging-config";

// Deleted records still exist for history. Fail closed if the staging registry
// cannot distinguish a deletion from an ordinary reversible restriction.
export async function deletedIds(
  kind: "USER" | "LISTING",
  ids: number[],
): Promise<Set<number>> {
  if (!ids.length || !knownStagingService()) return new Set();
  const rows = await prisma.$queryRaw<{ target_id: number }[]>`
    SELECT target_id FROM manual_panel.admin_deletion
    WHERE kind = ${kind} AND target_id IN (${Prisma.join(ids)})`;
  return new Set(rows.map((row) => row.target_id));
}
