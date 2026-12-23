import { requireAdminPage } from "@/lib/admin/auth";
import { integer } from "@/lib/chat/http";
import { ChatCase } from "@/components/chat/reviewer";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminPage();
  const id = integer((await params).id);
  return <ChatCase key={`${admin.id}-${id}`} id={id} adminId={admin.id} />;
}
