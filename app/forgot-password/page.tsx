import type { Metadata } from "next";
import { readEmailConfig } from "@/lib/email/config";
import { assertRecoveryWorkspace } from "@/lib/email/local-inbox";
import { RecoveryShell } from "@/components/recovery-shell";
import { RecoveryRequestForm } from "@/components/recovery-request-form";

export const metadata: Metadata = {
  title: "Forgot your password? · Hustlen’",
  robots: { index: false, follow: false },
};

async function localDemoRecipient() {
  if (process.env.RECOVERY_EMAIL_MODE !== "local-inbox") return null;
  try {
    const config = readEmailConfig();
    if (config?.mode !== "local-inbox") return null;
    const { prisma } = await import("@/lib/prisma");
    await assertRecoveryWorkspace(prisma, config);
    return config.testRecipient ?? null;
  } catch {
    // Submission handles delivery availability. Never publish unverified fixture settings.
    return null;
  }
}

export default async function ForgotPasswordPage() {
  return <RecoveryShell><RecoveryRequestForm localRecipient={await localDemoRecipient()} /></RecoveryShell>;
}
