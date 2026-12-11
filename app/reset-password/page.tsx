import type { Metadata } from "next";
import { RecoveryShell } from "@/components/recovery-shell";
import { PasswordResetForm } from "@/components/password-reset-form";

export const metadata: Metadata = {
  title: "Choose a new password · Hustlen’",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ResetPasswordPage() {
  return <RecoveryShell><PasswordResetForm /></RecoveryShell>;
}
