import Link from "next/link";
import { AdminTitle } from "@/components/admin/ui";
import { requireAdminPage } from "@/lib/admin/auth";
import { prisma } from "@/lib/prisma";
import { ChatQueue } from "@/components/chat/reviewer";

export default async function Page() {
  const admin = await requireAdminPage();
  const reviewer = await prisma.chatReviewer.findUnique({
    where: { userId: admin.id },
    select: { enabled: true },
  });
  return (
    <>
      <Link className="action-secondary mb-4" href="/admin/chat/logs">
        Chat logs
      </Link>
      {reviewer?.enabled ? <ChatQueue /> : (
        <>
          <AdminTitle
            title="Chat moderation"
            description="This account needs separate chat reviewer access to see the queue. To review a full conversation, open Chat logs and choose a review reason."
          />
          <Link className="action-secondary" href="/admin/support">
            Review listing reports and rental disputes
          </Link>
        </>
      )}
    </>
  );
}
