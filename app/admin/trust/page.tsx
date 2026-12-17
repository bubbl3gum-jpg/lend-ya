import Link from "next/link";
import { notFound } from "next/navigation";
import { TrustReviews } from "@/components/admin/trust-reviews";
import { AdminTitle } from "@/components/admin/ui";
import { requireAdminPage } from "@/lib/admin/auth";
import type { SearchParams } from "@/lib/admin/query";
import { parsePathId } from "@/lib/api-validation";
import { GRACE_MINUTES, RETURN_REVIEW_HOURS } from "@/lib/trust/policy";
import { adminTrustQueue, trustEnabled } from "@/lib/trust/service";

export default async function AdminTrustPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireAdminPage();
  if (!(await trustEnabled())) notFound();
  const { page: value = "1" } = await searchParams;
  const page = typeof value === "string" ? parsePathId(value) : null;
  if (!page || page > 1_000_000) notFound();
  const {
    outstanding, pending, reviewed, moreOutstanding, morePending, moreReviewed,
  } = await adminTrustQueue(page);
  const hasNext = moreOutstanding || morePending || moreReviewed;
  return (
    <>
      <AdminTitle
        title="Trust reviews"
        description={`Investigate overdue returns immediately. The usual decision wait is ${RETURN_REVIEW_HOURS} hours for returns and ${GRACE_MINUTES} minutes for pickups. Review both sides first. No one loses points automatically.`}
      />
      <TrustReviews key={page} outstanding={outstanding} pending={pending} reviewed={reviewed} />
      {(page > 1 || hasNext) && (
        <nav aria-label="Trust review pages" className="mt-6 flex flex-wrap items-center gap-4">
          {page > 1 && <Link className="action-secondary" href={`/admin/trust?page=${page - 1}`}>Previous</Link>}
          <span aria-current="page">Page {page}</span>
          {hasNext && <Link className="action-secondary" href={`/admin/trust?page=${page + 1}`}>Next</Link>}
        </nav>
      )}
    </>
  );
}
