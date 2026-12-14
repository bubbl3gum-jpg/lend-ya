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
  if (!reviewer?.enabled) {
    return (
      <>
        <AdminTitle
          title="Chat moderation"
          description="This account needs separate chat reviewer access to see the queue. Only the reviewer assigned to a case can read its message evidence."
        />
        <Link className="action-secondary" href="/admin/support">
          Review listing reports and rental disputes
        </Link>
      </>
    );
  }
  return <ChatQueue />;
}
