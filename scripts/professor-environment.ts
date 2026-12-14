import { hkdfSync } from "node:crypto";
import { readFile, lstat } from "node:fs/promises";
import { parse } from "dotenv";
import { readEmailConfig, validResendSender } from "../lib/email/config";
import { childEnvironment } from "./local-app-process";
import { DemoError, type Workspace } from "./testing-panel/workspace";

type Mail = { from: string; key: string };

// Explicit, private opt-in. Never inherit a production sender from the shell.
export async function professorMailSettings(): Promise<Mail | null> {
  const file = ".env.professor.local";
  try {
    const info = await lstat(file);
    if (!info.isFile() || (process.platform !== "win32" && (info.mode & 0o077))) throw new Error();
    const settings = parse(await readFile(file));
    // Explicit disable (including older local-inbox preferences) never starts a worker.
    if (settings.RECOVERY_EMAIL_MODE === "disabled" || settings.RECOVERY_EMAIL_MODE === "local-inbox") return null;
    if (settings.RECOVERY_EMAIL_MODE !== "professor-resend" ||
        settings.RECOVERY_EMAIL_TEST_RECIPIENT || !validResendSender(settings.RECOVERY_EMAIL_FROM, settings.RESEND_API_KEY)) throw new Error();
    return { from: settings.RECOVERY_EMAIL_FROM, key: settings.RESEND_API_KEY };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new DemoError("Check .env.professor.local, its private permissions (600), delivery mode, sender and API key.");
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
    RECOVERY_EMAIL_MODE: mail ? "professor-resend" : "disabled", RECOVERY_APP_ORIGIN: origin,
    RECOVERY_EMAIL_FROM: mail?.from ?? "",
    RECOVERY_EMAIL_TEST_RECIPIENT: "", RECOVERY_TRUSTED_IP_HEADER: "", RESEND_API_KEY: "",
    RECOVERY_EMAIL_ENCRYPTION_KEY: Buffer.from(hkdfSync("sha256", Buffer.from(w.keys.qr, "hex"), w.id, "professor-recovery-outbox", 32)).toString("base64"),
  };
  try {
    readEmailConfig({ ...env, RESEND_API_KEY: mail?.key ?? "" });
  } catch {
    throw new DemoError("Invalid professor recovery configuration. Check the sender domain, key and local workspace.");
  }
  return env;
}
