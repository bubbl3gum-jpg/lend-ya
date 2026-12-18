import Link from "next/link";
import { AdminTitle } from "@/components/admin/ui";
import { ChatLogs } from "@/components/chat/logs";
import { requireAdminPage } from "@/lib/admin/auth";

export default async function Page() {
  const admin = await requireAdminPage();
  return (
    <>
      <Link href="/admin/chat" className="mb-4 inline-block text-sm underline">← Chat moderation</Link>
      <AdminTitle title="Chat logs" description="Select a conversation and a review reason. Each page of messages you open is recorded in the audit log. Your own conversations are excluded." />
      <ChatLogs key={admin.id} adminId={admin.id} />
    </>
  );
}
