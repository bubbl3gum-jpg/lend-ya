import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { primaryStagingOrigin } from "@/lib/staging-config";
import { readEmailConfig } from "@/lib/email/config";
import { assertRecoveryWorkspace } from "@/lib/email/local-inbox";
import { ownsProfessorWorkspace } from "@/lib/professor-workspace";
import { RecoveryShell } from "@/components/recovery-shell";
import { RecoveryRequestForm } from "@/components/recovery-request-form";

export const metadata: Metadata = {
  title: "Forgot your password? · Hustlen’",
  robots: { index: false, follow: false },
};

async function deliveryMode() {
  try {
    const config = readEmailConfig(process.env, false);
    if (!config && process.env.NODE_ENV === "development" && process.env.PROFESSOR_DEMO_ORIGIN) {
      const { prisma } = await import("@/lib/prisma");
      if (await ownsProfessorWorkspace(prisma)) return "setup" as const;
    }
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
  // The delivery worker only accepts links for the original staging origin.
  const primary = primaryStagingOrigin();
  if (primary) redirect(primary + "/forgot-password");
  const mode = await deliveryMode();
  if (!mode || mode === "setup") return <RecoveryShell>
    <h1>Password reset email is unavailable</h1>
    {mode === "setup" ? <>
      <p>Email is switched off for this workspace. Connect Gmail or Resend once to send real reset links.</p>
      <p className="rounded-xl bg-wash p-4 text-sm">
        In the project folder, run <code>npm run mail:setup</code> and restart this workspace.
        Choose option 3 for Gmail if you don’t own a domain.
      </p>
    </> : <p>We can’t send reset links right now. Please try again later.</p>}
    <div className="auth-form-footer"><Link href="/login">← Back to sign in</Link></div>
  </RecoveryShell>;
  return <RecoveryShell>
    {mode === "professor-gmail" && <p className="rounded-xl bg-wash p-4 text-sm">
      Use the address registered in this workspace. Any email provider is welcome.
      Open the reset link on this computer while the app is running.
    </p>}
    {(mode === "professor-resend" || mode === "professor-resend-personal") && <p className="rounded-xl bg-wash p-4 text-sm">
      {mode === "professor-resend-personal"
        ? "Personal inbox mode. Only the Resend account email chosen during setup can receive mail. It must also be registered in this workspace."
        : "Use a registered email address you can access."}{" "}
      Open the reset link on this computer while the app is running.
    </p>}
    {mode === "local-inbox" && <p>Isolated test inbox only. No external email will be sent.</p>}
    <RecoveryRequestForm />
  </RecoveryShell>;
}
