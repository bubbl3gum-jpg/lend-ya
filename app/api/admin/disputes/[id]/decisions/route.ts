import { adminMutation } from "@/lib/admin/mutations";
import { adminRecordId } from "@/lib/admin/query";
import { founderAction } from "@/lib/admin/founder-decisions";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminMutation(request, async (_admin, body) => founderAction(adminRecordId((await params).id),body));
}
