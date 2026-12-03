import "server-only";
import type { Client, Pool } from "pg";
import { verifyPassword } from "@/lib/auth";
import { AdminInputError } from "./auth";

export async function confirmFounderCredential(db: Client | Pool, token: string, password: unknown) {
  if (typeof password !== "string" || !password || password.length > 1024)
    throw new AdminInputError("Confirm your current password.");
  const snapshot = (await db.query<{ password_hash: string; account_epoch: string }>(
    "SELECT * FROM founder_decision.review_credential($1)", [token],
  )).rows[0];
  if (!snapshot || !await verifyPassword(password, snapshot.password_hash))
    throw new AdminInputError("Current founder credentials required.", 403);
  return snapshot;
}

export async function reviewSyntheticRequest(db: Client | Pool, token: string, revision: string,
  choice: "APPROVE" | "REJECT", reason: string, password: unknown) {
  const snapshot = await confirmFounderCredential(db, token, password);
  await db.query("SELECT founder_decision.review_sensitive($1,$2,$3,$4,$5,$6)",
    [token, revision, choice, reason, snapshot.password_hash, snapshot.account_epoch]);
}
