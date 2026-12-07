import Link from "next/link";
import { AuthForm } from "@/components/auth-form";

export default function Page() {
  return (
    <main className="auth-shell">
      <Link href="/" className="heritage-home-brand justify-self-start">Hustlen’</Link>
      <AuthForm mode="register" />
    </main>
  );
}
