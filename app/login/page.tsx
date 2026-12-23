import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { registrationPhoneEnabled } from "@/lib/identity/registration-phone";
import { LocaleProvider } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";

export default async function Page() {
  return (
    <main className="auth-shell">
      <Link href="/" className="heritage-home-brand justify-self-start">Hustlen’</Link>
      <LocaleProvider initialLocale={await readLocale()}>
        <AuthForm mode="login" allowPhone={registrationPhoneEnabled()} />
      </LocaleProvider>
    </main>
  );
}
