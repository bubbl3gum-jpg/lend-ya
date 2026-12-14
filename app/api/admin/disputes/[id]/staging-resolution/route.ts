import { adminMutation } from "@/lib/admin/mutations";
import { adminRecordId } from "@/lib/admin/query";
import { decideStagingDispute } from "@/lib/admin/staging-dispute";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return adminMutation(request, async (actor, body) =>
    decideStagingDispute(request, actor, adminRecordId((await params).id), body),
  );
}
