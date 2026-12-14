import type { Metadata } from "next";
import { readEmailConfig } from "@/lib/email/config";
import { assertRecoveryWorkspace } from "@/lib/email/local-inbox";
import { RecoveryShell } from "@/components/recovery-shell";
import { RecoveryRequestForm } from "@/components/recovery-request-form";

export const metadata: Metadata = {
  title: "Forgot your password? · Hustlen’",
  robots: { index: false, follow: false },
};

async function demoDelivery() {
  if (!["local-inbox", "professor-resend"].includes(process.env.RECOVERY_EMAIL_MODE ?? "")) return null;
  try {
    const config = readEmailConfig(process.env, false);
    if (!config?.workspace) return null;
    const { prisma } = await import("@/lib/prisma");
    await assertRecoveryWorkspace(prisma, config);
    return { live: config.mode === "professor-resend", recipient: config.testRecipient ?? null };
  } catch {
    // Submission handles delivery availability. Never publish unverified fixture settings.
    return null;
  }
}

export default async function ForgotPasswordPage() {
  const demo = await demoDelivery();
  return <RecoveryShell>
    {demo?.live && <p className="mb-4 rounded-xl bg-wash p-4 text-sm">
      Email delivery is enabled for eligible accounts. Open the reset link on this computer while the demo is running.
      Messages for {demo.recipient} stay in the private demo folder.
    </p>}
    <RecoveryRequestForm localRecipient={demo && !demo.live ? demo.recipient : null} />
  </RecoveryShell>;
}
