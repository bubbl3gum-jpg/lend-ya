import Link from "next/link";
import type { ReactNode } from "react";
import "./recovery-form.css";

export function RecoveryShell({ children }: { children: ReactNode }) {
  return (
    <main className="auth-shell">
      <Link href="/" className="heritage-home-brand justify-self-start">Hustlen’</Link>
      <section className="recovery-sheet">{children}</section>
    </main>
  );
}
