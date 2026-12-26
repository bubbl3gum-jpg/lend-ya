import Link from "next/link";
import { notFound } from "next/navigation";
import { TrustReviews } from "@/components/admin/trust-reviews";
import { AdminTitle } from "@/components/admin/ui";
import { requireAdminPage } from "@/lib/admin/auth";
import type { SearchParams } from "@/lib/admin/query";
import { parsePathId } from "@/lib/api-validation";
import { primaryStagingService } from "@/lib/staging-config";
import { AUTO_PICKUP_POINTS, REPEAT_PICKUP_POINTS, GRACE_MINUTES, RETURN_REVIEW_HOURS, TEST_PICKUP_MINUTES, TEST_RETURN_MINUTES } from "@/lib/trust/policy";
import { adminTrustQueue, trustEnabled, fastHandoffsActive } from "@/lib/trust/service";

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
  const fast = await fastHandoffsActive();
  const hasNext = moreOutstanding || morePending || moreReviewed;
  return (
    <>
      <AdminTitle
        title="Trust reviews"
        description={!primaryStagingService(process.env)
          ? `Wait ${GRACE_MINUTES} minutes after a missed pickup or ${RETURN_REVIEW_HOURS} hours after the scheduled return before deciding. Read both statements first. No one loses points automatically.`
          : (fast
            ? `Developer Mode · Review older pickups after ${TEST_PICKUP_MINUTES} minute and overdue returns after ${TEST_RETURN_MINUTES} minutes. `
            : `Review older pickups and overdue returns after ${GRACE_MINUTES} minutes. `) +
            `Newly accepted pickups cancel automatically if either person lacks a verified arrival after ${GRACE_MINUTES} minutes. Only those without a verified arrival lose points (−${AUTO_PICKUP_POINTS} for the first miss, −${REPEAT_PICKUP_POINTS} for each repeat).`}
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
