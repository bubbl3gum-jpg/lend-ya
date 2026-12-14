import "dotenv/config";
import { prisma } from "../lib/prisma";
import { assertRecoveryWorkspace } from "../lib/email/local-inbox";
import { readEmailConfig } from "../lib/email/config";
import { sendWithResend } from "../lib/email/resend";
import { processNextEmail, purgeExpiredEmails } from "../lib/email/worker";

// Operator feedback stays out of the public request. Never print an address, provider body or link.
const sendAndReport: typeof sendWithResend = async (key, job, message) => {
  const result = await sendWithResend(key, job, message);
  if (result.outcome === "accepted") {
    console.log("Resend accepted a message. Check the inbox and spam folder for delivery.");
  } else if (result.code === "PROVIDER_AUTH") {
    console.error("Resend refused the sending key. Check key permissions and restart the worker.");
  } else if (result.outcome === "permanent") {
    console.error("Resend rejected a message. Check Resend logs, the verified sender or the personal inbox address.");
  } else {
    console.warn("Resend is temporarily unavailable. Check the network and Resend sending limits.");
  }
  return result;
};

async function main() {
  if (process.argv.includes("--cleanup")) {
    try {
      const mode = process.env.RECOVERY_EMAIL_MODE;
      if (process.env.LENDYA_STAGING === "1" || mode === "gmail-api" || mode === "local-inbox" || mode?.startsWith("professor-")) {
        const config = readEmailConfig();
        if (!config) throw new Error("Recovery workspace configuration is missing.");
        await assertRecoveryWorkspace(prisma, config);
      }
      await purgeExpiredEmails(prisma);
    }
    finally { await prisma.$disconnect(); }
    return;
  }
  const config = readEmailConfig();
  if (!config) throw new Error("Recovery email delivery is disabled.");
  let stopping = false;
  process.once("SIGINT", () => { stopping = true; });
  process.once("SIGTERM", () => { stopping = true; });
  console.log(config.mode === "local-inbox" ? "Local recovery inbox worker started."
    : "Recovery email worker started. Provider acceptance does not establish inbox delivery.");
  try {
    do {
      const result = await processNextEmail(prisma, config, config.workspace ? sendAndReport : undefined);
      if (config.mode === "professor-gmail" || config.mode === "gmail-api") {
        if (result === "accepted") console.log("Gmail accepted a message. Check the inbox and spam folder.");
        if (result === "retry") console.warn("Gmail delivery delayed. Check connectivity and the Google sending credentials.");
        if (result === "failed") console.error("Gmail delivery could not be confirmed. Check the inbox before requesting another link.");
      }
      if (process.argv.includes("--once")) break;
      // Pace requests below the provider's default per-second sending limit.
      await new Promise((resolve) => setTimeout(resolve, result === "idle" || result === "paused" ? 2_000 : 1_000));
    } while (!stopping);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(() => {
  // Provider/DB errors can include sensitive parameters; keep process output generic.
  console.error("Email worker stopped. Check configuration and database availability; pending jobs remain stored.");
  process.exitCode = 1;
});
