import "server-only";
import type { Prisma } from "@prisma/client";
import { stagingLocationOrigin } from "../meetup/managed-location";
import { primaryStagingService } from "../staging-config";
import { prisma } from "../prisma";

// Called only after verifiedStagingWorkspace. This is a transaction-local
// service opt-in, never read from HTTP. The database still checks the audited
// switch. Serialize with mode changes, including when opening a new chat.
export function stagingTimersEnabled() {
  return primaryStagingService(process.env) && !!stagingLocationOrigin();
}

export function bindHandoffTiming(tx: Pick<Prisma.TransactionClient, "$queryRaw">) {
  return tx.$queryRaw`SELECT set_config('lendya.handoff_tests','on',true)
    FROM pg_advisory_xact_lock_shared(73491,2)`;
}

export async function handoffQuery<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
  if (!stagingTimersEnabled()) return query;
  const [, result] = await prisma.$transaction([bindHandoffTiming(prisma), query]);
  return result;
}
