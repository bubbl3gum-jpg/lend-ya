import "server-only";
import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { stagingOrigin } from "@/lib/staging-config";
import { trustTier, type TrustTier } from "./badge";
import { Prisma } from "@prisma/client";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";
import { scoreHistory, type TrustChange, type TrustSummary } from "./policy";

type ScoreReader = Pick<Prisma.TransactionClient, "$queryRaw">;

export const trustEnabled = cache(
  async () =>
    Boolean(stagingOrigin()) && (await verifiedStagingWorkspace(prisma)),
);

async function ledgerScores(ids: number[], db: ScoreReader) {
  const scores = new Map<number, TrustSummary>();
  const active = new Set<number>();
  if (!ids.length || !stagingOrigin()) return { scores, active };
  if (
    !(db === prisma ? await trustEnabled() : await verifiedStagingWorkspace(db))
  )
    return { scores, active };
  const rows = await db.$queryRaw<
    {
      id: number;
      active: boolean;
      base: number | null;
      changes: TrustChange[];
    }[]
  >`
    SELECT u.id, u."accountStatus"='ACTIVE' AS active, u."trustScore" AS base,
      COALESCE(jsonb_agg(jsonb_build_object('stage', e.stage, 'points', e.points)
        ORDER BY e.at, e.booking_id, e.stage, e.points)
        FILTER (WHERE e.points IS NOT NULL), '[]'::jsonb) AS changes
    FROM "User" u LEFT JOIN manual_panel.trust_event e ON e.user_id=u.id
    WHERE u.id IN (${Prisma.join(ids)}) AND u.role='USER'
      AND NOT EXISTS (SELECT FROM "StaffAccountAssociation" s WHERE s."userId"=u.id)
      AND NOT EXISTS (SELECT FROM "ChatReviewer" r WHERE r."userId"=u.id)
    GROUP BY u.id, u."trustScore"`;
  for (const row of rows) {
    scores.set(row.id, scoreHistory(row.base, row.changes));
    if (row.active) active.add(row.id);
  }
  return { scores, active };
}

export const memberTrust = cache(
  async (id: number) => (await memberTrustScores([id])).get(id) ?? null,
);

export async function memberTrustScores(
  ids: number[],
  db: ScoreReader = prisma,
) {
  return (await ledgerScores(ids, db)).scores;
}

// The badge and score must reflect the same ledger snapshot. Keep the stored
// score fallback limited to environments without the staging trust ledger.
export async function memberTrustDisplay(memberIds: number[]) {
  const ids = [...new Set(memberIds)];
  const badges = new Map<number, TrustTier>();
  const { scores, active } = await ledgerScores(ids, prisma);
  if (ids.length && !stagingOrigin()) {
    const members = await prisma.user.findMany({
      where: {
        id: { in: ids },
        role: "USER",
        accountStatus: "ACTIVE",
        staffAssociation: null,
        chatReviewer: null,
      },
      select: { id: true, trustScore: true },
    });
    for (const member of members) {
      const tier = trustTier(member.trustScore);
      if (tier) badges.set(member.id, tier);
    }
  } else {
    for (const id of active) {
      const tier = trustTier(scores.get(id)?.score);
      if (tier) badges.set(id, tier);
    }
  }
  return { scores, badges };
}

// Only project public distinctions to chat and rental views.
export async function memberBadges(ids: number[]) {
  return (await memberTrustDisplay(ids)).badges;
}

export const memberBadge = cache(async (id: number) =>
  (await memberBadges([id])).get(id),
);
