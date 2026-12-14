import type { PrismaClient } from "@prisma/client";
import { ownsProfessorWorkspace } from "../professor-workspace";

/** Exposes the optional camera exercise only inside its owned local demo. */
export async function portraitPracticeAvailable(
  actor: { accountStatus: string; role: string },
  database: Pick<PrismaClient, "$queryRaw">,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return env.HUSTLEN_PORTRAIT_PRACTICE === "owned-sample-card"
    && actor.role === "USER" && actor.accountStatus === "ACTIVE"
    && await ownsProfessorWorkspace(database, env);
}
