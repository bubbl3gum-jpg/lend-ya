import "server-only";
import { Pool } from "pg";
import { currentSessionToken, verifyPassword } from "@/lib/auth";
import { disposableDatabaseUrl } from "@/lib/disposable-database-url";
import { AdminInputError } from "./auth";

type Review = { slot: number; choice: "APPROVE" | "REJECT"; reason: string; reviewedAt: string };
export type FounderRevision = {
  id: string; revision: number; finding: string; outcome: string; reason: string;
  notes: string | null; proposer: number; createdAt: string; evidenceRevision: number;
  state: "EXECUTED" | "SUPERSEDED" | "REJECTED" | "AUTHORITY_CHANGED" | "EVIDENCE_CHANGED" | "SESSION_CHANGED" | "READY" | "AWAITING_REVIEWS";
  votes: Review[];
};
type Panel = { slot: number; revisions: FounderRevision[] };
const globalPool = globalThis as typeof globalThis & { founderReviewPool?: Pool };
function connection() {
  const binding = process.env.FOUNDER_DECISION_DATABASE_URL;
  if (!binding) return null;
  if (!globalPool.founderReviewPool) {
    const url = process.env.MRT_TEST_RUN_ID ? disposableDatabaseUrl(binding) : new URL(binding);
    const runtime = new URL(process.env.DATABASE_URL!);
    if (url.host !== runtime.host || url.pathname !== runtime.pathname || url.username === runtime.username)
      throw new Error("Founder review requires a distinct service principal on the application database.");
    globalPool.founderReviewPool = new Pool({ connectionString: url.toString(), max: 3 });
  }
  return globalPool.founderReviewPool;
}

export async function founderPanel(id: number): Promise<Panel | null> {
  const db = connection();
  const token = await currentSessionToken();
  if (!db || !token) return null;
  return (await db.query<{ panel: Panel | null }>(
    "SELECT founder_decision.inspect($1,$2) AS panel", [token,id],
  )).rows[0].panel;
}
const findingOptions = ["NO_ACTIONABLE_ISSUE","ISSUE_CONFIRMED","INSUFFICIENT_EVIDENCE"];
const outcomeOptions = ["CONTINUE_RETURN","RESUME_INSPECTION","CLOSE_RETURNED"];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function textField(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length>2000)
    throw new AdminInputError("A reason of 1–2000 characters is required.");
  return value.trim();
}
export async function founderAction(id: number, body: Record<string, unknown>) {
  const token = await currentSessionToken();
  const db = connection();
  if (!db || !token) throw new AdminInputError("Current founder authorization required.",403);
  const { operation, revision } = body;
  const fields = ["operation","revision"];
  if (operation === "PROPOSE") fields.push("finding","outcome","reason","adminNotes");
  else if (operation === "APPROVE" || operation === "REJECT") fields.push("reason","password");
  else if (operation !== "EXECUTE") throw new AdminInputError("Unsupported rental decision operation.");
  if (Object.keys(body).some(field => !fields.includes(field)) ||
      !(typeof revision === "string" && uuid.test(revision) || operation === "PROPOSE" && revision === null))
    throw new AdminInputError("Supply the exact decision revision and requested fields.");
  try {
    if (operation === "PROPOSE") {
      const reason = textField(body.reason);
      if (!findingOptions.includes(String(body.finding)) || !outcomeOptions.includes(String(body.outcome))
          || (body.adminNotes !== undefined && (typeof body.adminNotes !== "string" || body.adminNotes.length>2000)))
        throw new AdminInputError("Choose a supported finding and rental outcome, with notes up to 2000 characters.");
      return (await db.query("SELECT founder_decision.propose($1,$2,$3,$4,$5,$6,$7) AS id",
        [token,id,revision,body.finding,body.outcome,reason,body.adminNotes ?? null])).rows[0];
    }
    if (operation === "EXECUTE")
      return (await db.query("SELECT founder_decision.apply_decision($1,$2,$3) AS result",[token,id,revision])).rows[0].result;
    const reason = textField(body.reason);
    if (typeof body.password !== "string" || !body.password || body.password.length>1024)
      throw new AdminInputError("Confirm your current password.");
    const snapshot = (await db.query<{ password_hash:string; account_epoch:string }>(
      "SELECT * FROM founder_decision.review_credential($1)",[token])).rows[0];
    if (!snapshot || !await verifyPassword(body.password,snapshot.password_hash))
      throw new AdminInputError("Current founder credentials required.",403);
    await db.query("SELECT founder_decision.review($1,$2,$3,$4,$5,$6,$7)",
      [token,id,revision,operation,reason,snapshot.password_hash,snapshot.account_epoch]);
    return { recorded: true };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (error instanceof Error && code && ["F0403","F0404","F0409"].includes(code))
      throw new AdminInputError(error.message,Number(code.slice(2)));
    throw error;
  }
}
