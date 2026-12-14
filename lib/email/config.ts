import { disposableDatabaseUrl } from "../disposable-database-url";
import { parseEmail } from "../api-validation";

export type EmailConfig = {
  mode: "local-inbox" | "professor-resend" | "resend-test" | "resend-production";
  workspace?: { runId: string; database: string };
  apiKey: string;
  encryptionKey: Buffer;
  origin: string;
  from: string;
  testRecipient?: string;
  clientIpHeader?: string;
};

export function readEmailConfig(env: Record<string, string | undefined> = process.env, requireApiKey = true): EmailConfig | null {
  if (!env.RECOVERY_EMAIL_MODE || env.RECOVERY_EMAIL_MODE === "disabled") return null;
  const mode = env.RECOVERY_EMAIL_MODE;
  const fail = () => { throw new Error("Recovery email configuration is invalid."); };
  if (mode !== "local-inbox" && mode !== "professor-resend" && mode !== "resend-test" && mode !== "resend-production") return fail();
  if ((mode !== "local-inbox" && requireApiKey && !env.RESEND_API_KEY) || /[\r\n]/.test(env.RESEND_API_KEY ?? "")) return fail();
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
  if (mode === "resend-test" && !testRecipient) return fail();
  if (mode === "resend-production" && (loopback || fromEmail.endsWith("@resend.dev"))) return fail();
  const clientIpHeader = env.RECOVERY_TRUSTED_IP_HEADER?.toLowerCase();
  if (clientIpHeader && !["x-real-ip", "cf-connecting-ip"].includes(clientIpHeader)) return fail();
  if (!loopback && !clientIpHeader) return fail();
  let workspace: EmailConfig["workspace"];
  if (mode === "professor-resend") {
    if (env.PROFESSOR_DEMO_ORIGIN !== appUrl.origin || appUrl.hostname !== "127.0.0.1" ||
        !appUrl.port || fromEmail.endsWith("@resend.dev") || !externalRecipient(fromEmail) ||
        (requireApiKey && !/^re_[A-Za-z0-9_-]+$/.test(env.RESEND_API_KEY ?? ""))) return fail();
  }
  if (mode === "local-inbox" || mode === "professor-resend") {
    const runId = env.MRT_TEST_RUN_ID;
    if (env.NODE_ENV !== "development" || !loopback || clientIpHeader ||
        !runId || !/^[a-f0-9]{24}$/.test(runId) || !testRecipient?.endsWith(".test") ||
        (mode === "local-inbox" && !fromEmail.endsWith(".test")) || env.DATABASE_URL !== env.MRT_TEST_DATABASE_URL) return fail();
    const url = disposableDatabaseUrl(env.DATABASE_URL, undefined, env);
    workspace = { runId, database: url.pathname.slice(1) };
  }
  return { mode, workspace, apiKey: env.RESEND_API_KEY ?? "", encryptionKey, origin: appUrl.origin,
    from: `Hustlen' <${fromEmail}>`, testRecipient: testRecipient ?? undefined, clientIpHeader };
}

// Local-only, reserved and synthetic addresses must never go to a mail provider.
function externalRecipient(email: string) {
  const domain = email.split("@")[1];
  return !!domain && /^[a-z0-9-]+(?:[.][a-z0-9-]+)*[.][a-z]{2,}$/.test(domain) &&
    !/(^|[.])(example[.](com|net|org)|test|example|localhost|invalid|local)$/.test(domain);
}

export function recipientAllowed(config: EmailConfig, email: string) {
  if (config.mode === "resend-production") return true;
  if (config.mode === "professor-resend" && externalRecipient(email)) return true;
  return config.testRecipient === email;
}
