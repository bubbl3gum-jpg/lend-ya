import type { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { link, mkdir, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EmailConfig } from "./config";
import type { DeliveryResult } from "./resend";
import { verifiedStagingWorkspace } from "../staging-workspace";
import { ownsProfessorWorkspace } from "../professor-workspace";
import type { EmailMessage } from "./templates";

/** The marker distinguishes a created-by-this-run database from an unrelated local database. */
export async function assertRecoveryWorkspace(database: PrismaClient, config: EmailConfig) {
  if (config.mode === "gmail-api" || process.env.LENDYA_STAGING === "1") {
    if (config.origin !== process.env.STAGING_ORIGIN || !await verifiedStagingWorkspace(database))
      throw new Error("Recovery requires a verified staging database.");
    return;
  }
  if (config.mode === "professor-gmail" || config.mode === "professor-resend" || config.mode === "professor-resend-personal") {
    if (!config.workspace || config.workspace.runId !== process.env.MRT_TEST_RUN_ID ||
        config.origin !== process.env.PROFESSOR_DEMO_ORIGIN || !await ownsProfessorWorkspace(database))
      throw new Error("Email delivery requires an owned professor workspace.");
    return;
  }
  if (config.mode !== "local-inbox") return;
  const [row] = await database.$queryRaw<{ name: string; marker: string | null }[]>
    `SELECT current_database() AS name, shobj_description(oid, 'pg_database') AS marker
       FROM pg_database WHERE datname=current_database()`;
  if (!config.workspace || !row || row.name !== config.workspace.database || row.marker !== `hustlen-mrt-test:${config.workspace.runId}`) {
    throw new Error("Local recovery workspace ownership could not be verified.");
  }
}

/** Writes only a complete rendered message with owner-only permissions and one receipt per job. */
export async function deliverLocalMessage(config: EmailConfig, id: string, message: EmailMessage): Promise<DeliveryResult> {
  if (config.mode !== "local-inbox" || !config.workspace || message.to.length !== 1 ||
      message.to[0] !== config.testRecipient || !/^[a-f0-9-]{36}$/i.test(id)) {
    return { outcome: "permanent", code: "LOCAL_RECIPIENT_BLOCKED" };
  }
  const runDirectory = path.resolve(".test-artifacts", config.workspace.runId);
  if (await realpath(runDirectory) !== runDirectory) throw new Error("Invalid inbox directory.");
  const inbox = path.join(runDirectory, "inbox");
  await mkdir(inbox, { recursive: true, mode: 0o700 });
  if (await realpath(inbox) !== inbox) throw new Error("Invalid inbox directory.");
  const temp = path.join(inbox, `.${randomUUID()}.tmp`);
  await writeFile(temp, `From: ${message.from}\nTo: ${message.to[0]}\nSubject: ${message.subject}\n\n${message.text}\n`, { flag: "wx", mode: 0o600 });
  try {
    await link(temp, path.join(inbox, `${id}.txt`));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    await unlink(temp);
  }
  return { outcome: "accepted", providerId: id };
}
