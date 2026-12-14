import { createHmac } from "node:crypto";
import { disposableDatabaseUrl } from "../disposable-database-url";
import { stagingOrigin } from "../staging-config";
import { parseEmail } from "../api-validation";

export type EmailConfig = {
  mode: "local-inbox" | "gmail-api" | "professor-gmail" | "professor-resend" | "professor-resend-personal" | "resend-test" | "resend-production";
  workspace?: { runId: string; database: string };
  apiKey: string;
  gmail?: { user: string; appPassword: string };
  gmailApi?: { user: string; clientId: string; clientSecret: string; refreshToken: string };
  encryptionKey: Buffer;
  origin: string;
  from: string;
  testRecipient?: string;
  clientIpHeader?: string;
};

export function readEmailConfig(env: Record<string, string | undefined> = process.env, requireCredentials = true): EmailConfig | null {
  if (!env.RECOVERY_EMAIL_MODE || env.RECOVERY_EMAIL_MODE === "disabled") return null;
  const mode = env.RECOVERY_EMAIL_MODE;
  const fail = () => { throw new Error("Recovery email configuration is invalid."); };
  const gmail = mode === "professor-gmail";
  const gmailApi = mode === "gmail-api";
  const clientId = env.RECOVERY_GMAIL_CLIENT_ID;
  const clientSecret = env.RECOVERY_GMAIL_CLIENT_SECRET;
  const refreshToken = env.RECOVERY_GMAIL_REFRESH_TOKEN;
  if ((!gmailApi || !requireCredentials) && (clientId || clientSecret || refreshToken)) return fail();
  const professor = gmail || mode === "professor-resend" || mode === "professor-resend-personal";
  if (mode !== "local-inbox" && !professor && !gmailApi && mode !== "resend-test" && mode !== "resend-production") return fail();
  if (!gmail && env.RECOVERY_GMAIL_APP_PASSWORD) return fail();
  if ((!gmail && !gmailApi && mode !== "local-inbox" && requireCredentials && !env.RESEND_API_KEY) || /[\r\n]/.test(env.RESEND_API_KEY ?? "")) return fail();
  const encodedKey = env.RECOVERY_EMAIL_ENCRYPTION_KEY ?? "";
  const encryptionKey = Buffer.from(encodedKey, "base64");
  if (encryptionKey.length !== 32 || encryptionKey.toString("base64") !== encodedKey) return fail();
  let appUrl: URL;
  try { appUrl = new URL(env.RECOVERY_APP_ORIGIN ?? ""); } catch { return fail(); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(appUrl.hostname);
  if (appUrl.username || appUrl.password || appUrl.search || appUrl.hash || appUrl.pathname !== "/") return fail();
  if (appUrl.protocol !== "https:" && !(appUrl.protocol === "http:" && loopback && mode !== "resend-production")) return fail();
  const fromEmail = parseEmail(env.RECOVERY_EMAIL_FROM);
  if (!fromEmail || /[<>\r\n]/.test(fromEmail)) return fail();
  const testRecipient = parseEmail(env.RECOVERY_EMAIL_TEST_RECIPIENT);
  if (gmail && (env.RESEND_API_KEY || env.RECOVERY_EMAIL_TEST_RECIPIENT ||
      !validGmailSender(fromEmail, env.RECOVERY_GMAIL_APP_PASSWORD, requireCredentials))) return fail();
  let oauth: EmailConfig["gmailApi"];
  if (gmailApi) {
    if (env.LENDYA_STAGING !== "1" || env.NODE_ENV !== "production" || loopback || appUrl.protocol !== "https:" ||
        env.RESEND_API_KEY || env.RECOVERY_EMAIL_TEST_RECIPIENT || !validGmailSender(fromEmail, undefined, false))
      return fail();
    if (requireCredentials) {
      if (!clientId || !/^[a-zA-Z0-9_-]{1,256}\.apps\.googleusercontent\.com$/.test(clientId) ||
          !clientSecret || !/^[A-Za-z0-9_.-]{16,512}$/.test(clientSecret) ||
          !refreshToken || !/^[A-Za-z0-9_./~-]{16,4096}$/.test(refreshToken)) return fail();
      oauth = { user: fromEmail, clientId, clientSecret, refreshToken };
    }
  }
  if (mode === "resend-test" && !testRecipient) return fail();
  if (mode === "professor-resend-personal" &&
      !validPersonalSender(fromEmail, testRecipient, env.RESEND_API_KEY, requireCredentials)) return fail();
  if (mode === "resend-production" && loopback) return fail();
  if (mode === "resend-production" || mode === "professor-resend") {
    if (env.RECOVERY_EMAIL_TEST_RECIPIENT || !validResendSender(fromEmail, env.RESEND_API_KEY, requireCredentials)) return fail();
  }
  const clientIpHeader = env.RECOVERY_TRUSTED_IP_HEADER?.toLowerCase();
  if (clientIpHeader && !["x-real-ip", "cf-connecting-ip"].includes(clientIpHeader)) return fail();
  if (!loopback && !clientIpHeader) return fail();
  if (env.LENDYA_STAGING === "1" && (appUrl.origin !== stagingOrigin(env as NodeJS.ProcessEnv) ||
      clientIpHeader !== "x-real-ip" || (mode !== "resend-production" && !gmailApi))) return fail();
  let workspace: EmailConfig["workspace"];
  if (professor) {
    if (env.PROFESSOR_DEMO_ORIGIN !== appUrl.origin || appUrl.hostname !== "127.0.0.1" ||
        !appUrl.port) return fail();
  }
  if (mode === "local-inbox" || professor) {
    const runId = env.MRT_TEST_RUN_ID;
    if (env.NODE_ENV !== "development" || !loopback || clientIpHeader ||
        !runId || !/^[a-f0-9]{24}$/.test(runId) ||
        (mode === "local-inbox" && (!fromEmail.endsWith(".test") || !testRecipient?.endsWith(".test"))) || env.DATABASE_URL !== env.MRT_TEST_DATABASE_URL) return fail();
    const url = disposableDatabaseUrl(env.DATABASE_URL, undefined, env);
    workspace = { runId, database: url.pathname.slice(1) };
  }
  return { mode, workspace, apiKey: env.RESEND_API_KEY ?? "", encryptionKey, origin: appUrl.origin,
    gmailApi: oauth,
    gmail: gmail && requireCredentials ? { user: fromEmail, appPassword: env.RECOVERY_GMAIL_APP_PASSWORD! } : undefined,
    from: `Hustlen' <${fromEmail}>`, testRecipient: testRecipient ?? undefined, clientIpHeader };
}

// Local-only, reserved and synthetic addresses must never go to a mail provider.
function externalRecipient(email: string) {
  if (parseEmail(email) !== email || /[<>,:;"]/.test(email)) return false;
  const domain = email.split("@")[1];
  return !!domain && /^[a-z0-9-]+(?:[.][a-z0-9-]+)*[.][a-z]{2,}$/.test(domain) &&
    !/(^|[.])(example[.](com|net|org)|test|example|localhost|invalid|local)$/.test(domain);
}

export function validGmailSender(from: string, password: string | undefined, requirePassword = true) {
  return /^[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com$/.test(from) &&
    (requirePassword ? /^[a-z]{16}$/.test(password ?? "") : !password);
}

// Use a single bare mailbox in both the SMTP envelope and the visible To header.
// Reject address-list syntax and comments that mail parsers could reinterpret.
export function gmailRecipient(email: string) {
  return externalRecipient(email) && /^[a-z0-9.!#$%&'*+/=?^_{}|~-]+@/.test(email);
}

export const personalSender = "onboarding@resend.dev";

function validKey(key: string | undefined) {
  return /^re_[A-Za-z0-9_-]+$/.test(key ?? "");
}

// Resend's built-in sender can only email the Resend account holder.
// Restrict delivery here and in the worker even if the provider changes its policy.
export function validPersonalSender(from: string, recipient: string | null, apiKey: string | undefined, requireCredentials = true) {
  return from === personalSender && !!recipient && externalRecipient(recipient)
    && !recipient.endsWith("@resend.dev") && (!requireCredentials || validKey(apiKey));
}

export function validResendSender(from: string | undefined, apiKey: string | undefined, requireCredentials = true) {
  const address = parseEmail(from);
  return !!address && !address.endsWith("@resend.dev") && externalRecipient(address)
    && (!requireCredentials || validKey(apiKey));
}

// A stale local worker or a worker with a different encryption key cannot
// advertise availability for the live queue. Never expose the key itself.
export function deliveryHealthId(config: EmailConfig) {
  const binding = JSON.stringify([config.mode, config.from, config.origin, config.testRecipient]);
  return "mail-" + createHmac("sha256", config.encryptionKey).update("recovery-worker-v1:" + binding).digest("hex");
}

export function recipientAllowed(config: EmailConfig, email: string) {
  if (config.mode === "professor-gmail" || config.mode === "gmail-api") return gmailRecipient(email);
  if (config.mode === "resend-production" || config.mode === "professor-resend") return externalRecipient(email);
  if (config.mode === "professor-resend-personal") return config.testRecipient === email && externalRecipient(email);
  return config.testRecipient === email;
}
