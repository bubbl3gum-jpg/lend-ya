import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { parsePathId } from "@/lib/api-validation";
import { chatAvailable } from "@/lib/chat/config";
import { readLocale } from "@/lib/i18n/server";
import { LocaleProvider } from "@/components/i18n/locale";
import { SiteHeader } from "@/components/site-header";
import { ConversationView } from "@/components/chat/participant";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const id = parsePathId((await params).id);
  if (!id) notFound();

  return (
    <main className="flex h-dvh flex-col">
      <SiteHeader />
      <div className="mx-auto flex w-full max-w-[62rem] flex-1 flex-col sm:p-5" lang="en">
        {chatAvailable(user.id) ? (
          <LocaleProvider initialLocale={await readLocale()}>
            <ConversationView key={`${user.id}-${id}`} id={id} userId={user.id} />
          </LocaleProvider>
        ) : (
          <p>Private chat is disabled for this account.</p>
        )}
      </div>
    </main>
  );
}
