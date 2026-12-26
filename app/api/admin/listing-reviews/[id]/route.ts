import { adminMutation, decideListingReview } from "@/lib/admin/mutations";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return adminMutation(request, async (adminId, body) =>
    decideListingReview((await params).id, adminId, body),
  );
}
