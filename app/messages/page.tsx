import { LocaleProvider } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { chatAvailable } from "@/lib/chat/config";
import { SiteHeader } from "@/components/site-header";
import { Inbox } from "@/components/chat/participant";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  return (
    <main>
      <SiteHeader />
      <div className="frame task-stack" lang="en">
        <h1 className="page-title">Messages</h1>
        {chatAvailable(user.id) ? (
          <LocaleProvider initialLocale={await readLocale()}>
            <Inbox key={user.id} userId={user.id} />
          </LocaleProvider>
        ) : (
          <p>Private chat is disabled for this account. You can still manage rentals from your dashboard.</p>
        )}
      </div>
    </main>
  );
}
