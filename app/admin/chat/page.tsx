import Link from "next/link";
import { AdminPanel, AdminTitle } from "@/components/admin/ui";
import { ChatLogs } from "@/components/chat/logs";
import { ChatQueue } from "@/components/chat/reviewer";
import { requireAdminPage } from "@/lib/admin/auth";
import { prisma } from "@/lib/prisma";

const sources = [
  ["Member reports", "A member reports a message or conversation through Safety."],
  ["Safety flags", "Chat rules flag a message for review or hold it before delivery."],
  ["Rental coordination", "A member requests help with a booking from the conversation."],
  ["Appeals", "A different reviewer checks a previous decision."],
];

export default async function Page() {
  const admin = await requireAdminPage();
  const reviewer = await prisma.chatReviewer.findUnique({
    where: { userId: admin.id },
    select: { enabled: true },
  });
  return (
    <>
      <AdminTitle title="Chat moderation" description="Look up conversations, review safety concerns and help members coordinate a rental." />
      {reviewer?.enabled ? (
        <ChatQueue key={admin.id} adminId={admin.id} />
      ) : (
        <section className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-wash p-5">
          <div className="max-w-2xl">
            <h2 className="font-semibold">Chat logs available · Review queue restricted</h2>
            <p className="mt-1 text-sm">You can look up conversations below. This account needs separate chat reviewer access to claim cases and make decisions. Ask the platform owner to arrange access if you handle reports.</p>
          </div>
          <Link className="action-secondary min-h-11" href="/admin/chat/logs">Browse chat logs</Link>
        </section>
      )}
      <div className="grid items-start gap-6 xl:grid-cols-[1.25fr_1fr]">
        <ChatLogs key={admin.id} adminId={admin.id} lookupOnly />
        <AdminPanel title="What enters the queue?">
          <dl className="divide-y divide-line text-sm">
            {sources.map(([name, text]) => (
              <div className="py-3 first:pt-0" key={name}>
                <dt className="font-semibold">{name}</dt>
                <dd className="mt-1 text-muted">{text}</dd>
              </div>
            ))}
          </dl>
          <p className="border-t border-line pt-4 text-sm">
            For item damage or a disputed return, open <Link href="/admin/disputes" className="font-medium text-brand underline">Rental disputes</Link>.
            {" "}For an item listing, open <Link href="/admin/reports" className="font-medium text-brand underline">Listing reports</Link>.
          </p>
        </AdminPanel>
      </div>
    </>
  );
}
