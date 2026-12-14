import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { readEmailConfig } from "@/lib/email/config";
import { assertRecoveryWorkspace } from "@/lib/email/local-inbox";
import { RecoveryShell } from "@/components/recovery-shell";
import { RecoveryRequestForm } from "@/components/recovery-request-form";

export const metadata: Metadata = {
  title: "Forgot your password? · Hustlen’",
  robots: { index: false, follow: false },
};

async function deliveryMode() {
  try {
    const config = readEmailConfig(process.env, false);
    if (config?.workspace) {
      const { prisma } = await import("@/lib/prisma");
      await assertRecoveryWorkspace(prisma, config);
    }
    return config?.mode;
  } catch {
    // Never disclose private configuration or unverified fixture settings.
    return undefined;
  }
}

export default async function ForgotPasswordPage() {
  await connection();
  const mode = await deliveryMode();
  if (!mode) return <RecoveryShell>
    <h1>Password reset email is unavailable</h1>
    <p>We can’t send reset links right now. Please try again later.</p>
    <div className="auth-form-footer"><Link href="/login">← Back to sign in</Link></div>
  </RecoveryShell>;
  return <RecoveryShell>
    {mode === "professor-resend" && <p className="rounded-xl bg-wash p-4 text-sm">
      Use a registered email address you can access. Open the reset link on this computer while the app is running.
    </p>}
    {mode === "local-inbox" && <p>Isolated test inbox only. No external email will be sent.</p>}
    <RecoveryRequestForm />
  </RecoveryShell>;
}
