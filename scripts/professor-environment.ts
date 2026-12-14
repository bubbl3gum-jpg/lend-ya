import { hkdfSync } from "node:crypto";
import { readFile, lstat } from "node:fs/promises";
import { parse } from "dotenv";
import { parseEmail } from "../lib/api-validation";
import { readEmailConfig, validGmailSender, validPersonalSender, validResendSender } from "../lib/email/config";
import { childEnvironment } from "./local-app-process";
import { DemoError, type Workspace } from "./testing-panel/workspace";

type Mail = { from: string } & (
  | { key: string; testRecipient?: string; gmailAppPassword?: never }
  | { gmailAppPassword: string; key?: never; testRecipient?: never }
);

export function workerMailEnv(mail: Mail | null) {
  return { RESEND_API_KEY: mail?.key ?? "", RECOVERY_GMAIL_APP_PASSWORD: mail?.gmailAppPassword ?? "" };
}

export const mailFile = ".env.professor.local";

export function parseProfessorMail(settings: Record<string, string>): Mail {
  const from = parseEmail(settings.RECOVERY_EMAIL_FROM);
  const key = settings.RESEND_API_KEY;
  const gmailAppPassword = settings.RECOVERY_GMAIL_APP_PASSWORD;
  if (settings.RECOVERY_EMAIL_MODE === "professor-gmail") {
    if (from && !key && !settings.RECOVERY_EMAIL_TEST_RECIPIENT && validGmailSender(from, gmailAppPassword))
      return { from, gmailAppPassword };
    throw new DemoError("Use a dedicated Gmail address and its 16-letter Google app password.");
  }
  if (gmailAppPassword) throw new DemoError("Choose one email provider in npm run mail:setup.");
  if (settings.RECOVERY_EMAIL_MODE === "professor-resend-personal") {
    const testRecipient = parseEmail(settings.RECOVERY_EMAIL_TEST_RECIPIENT);
    if (from && testRecipient && validPersonalSender(from, testRecipient, key))
      return { from, key, testRecipient };
  } else if (settings.RECOVERY_EMAIL_MODE === "professor-resend" && from &&
             !settings.RECOVERY_EMAIL_TEST_RECIPIENT && validResendSender(from, key)) {
    return { from, key };
  }
  throw new DemoError("Check the address and Resend sending key. Run npm run mail:setup to configure delivery.");
}

// Explicit, private opt-in. Never inherit a production sender from the shell.
export async function professorMailSettings(): Promise<Mail | null> {
  const file = mailFile;
  try {
    const info = await lstat(file);
    if (!info.isFile() || (process.platform !== "win32" && (info.mode & 0o077))) throw new Error();
    const settings = parse(await readFile(file));
    // Explicit disable (including older local-inbox preferences) never starts a worker.
    if (settings.RECOVERY_EMAIL_MODE === "disabled" || settings.RECOVERY_EMAIL_MODE === "local-inbox") return null;
    return parseProfessorMail(settings);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new DemoError("Check .env.professor.local, its private permissions (600), delivery mode, sender and credentials. Run npm run mail:setup to update settings.");
  }
}

export async function professorEnvironment(w: Workspace, origin: string, mail: Mail | null) {
  const env: NodeJS.ProcessEnv = {
    ...await childEnvironment(), DATABASE_URL: w.appUrl.toString(), MRT_TEST_DATABASE_URL: w.appUrl.toString(),
    PHOTO_ONBOARDING_ORIGIN: origin, HUSTLEN_PROFESSOR_ONBOARDING: "once",
    MRT_TEST_RUN_ID: w.id, NEXT_TELEMETRY_DISABLED: "1", FOUNDER_DECISION_DATABASE_URL: "",
    MEETUP_CODE_SECRET: w.keys.qr, MEETUP_CONFIRMATION_TTL_SECONDS: "900",
    MEETUP_CHALLENGE_TTL_SECONDS: "180", MEETUP_CHECKIN_TTL_SECONDS: "600",
    MEETUP_STATION_RADII_JSON: "{}", MEETUP_STATION_RADIUS_M: "200", MEETUP_INTERCHANGE_RADIUS_M: "350",
    MEETUP_MAX_ACCURACY_M: "100", MEETUP_TEST_LOCATION_ENABLED: "admin-controlled", MEETUP_TEST_LOCATION_USER_IDS: "",
    MEETUP_PREVIEW_USER_IDS: "", PROFESSOR_DEMO_ORIGIN: origin,
    RECOVERY_EMAIL_MODE: !mail ? "disabled" : mail.gmailAppPassword ? "professor-gmail" : mail.testRecipient ? "professor-resend-personal" : "professor-resend",
    RECOVERY_APP_ORIGIN: origin,
    RECOVERY_EMAIL_FROM: mail?.from ?? "",
    RECOVERY_EMAIL_TEST_RECIPIENT: mail?.testRecipient ?? "", RECOVERY_TRUSTED_IP_HEADER: "", ...workerMailEnv(null),
    RECOVERY_EMAIL_ENCRYPTION_KEY: Buffer.from(hkdfSync("sha256", Buffer.from(w.keys.qr, "hex"), w.id, "professor-recovery-outbox", 32)).toString("base64"),
  };
  try {
    readEmailConfig({ ...env, ...workerMailEnv(mail) });
  } catch {
    throw new DemoError("Invalid professor recovery configuration. Check the sender domain, key and local workspace.");
  }
  return env;
}
