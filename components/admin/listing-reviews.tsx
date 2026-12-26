import "server-only";
import Link from "next/link";
import { requireAdminPage } from "@/lib/admin/auth";
import { prisma } from "@/lib/prisma";
import { AdminActionForm } from "./action-form";
import { adminDate, AdminPanel } from "./ui";

const limit = 15;
const pending = {
  violationNumber: { not: null },
  reviewRequestedAt: { not: null },
  reviewedAt: null,
};
const orderBy = [{ reviewRequestedAt: "asc" }, { id: "asc" }] satisfies
  Array<{ reviewRequestedAt?: "asc"; id?: "asc" }>;

export async function ListingReviewQueue() {
  await requireAdminPage();
  const rows = await prisma.listingIncident.findMany({
    where: { ...pending, owner: { role: "USER" } },
    select: {
      id: true, reviewReportId: true, violationNumber: true, reviewRequestedAt: true,
      ownerId: true, owner: { select: { name: true } },
    },
    orderBy, take: limit + 1,
  });
  if (!rows.length) return null;
  return (
    <section className="mb-5 rounded-2xl border border-line bg-wash p-5">
      <h2 className="font-semibold">Listing violations awaiting account review · {rows.length > limit ? limit + "+" : rows.length}</h2>
      <p className="mt-1 text-sm text-muted">Oldest first. Read the report, then open the owner’s account to record a decision.</p>
      <ul className="mt-3 divide-y divide-line text-sm">
        {rows.slice(0, limit).map(row => (
          <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 wrap-anywhere">
            <Link className="font-semibold underline" prefetch={false}
              href={"/admin/users/" + row.ownerId + "#listing-review-" + row.id}>
              {row.owner.name} · #{row.ownerId}
            </Link>
            <span>Violation #{row.violationNumber}</span>
            <Link className="underline" prefetch={false} href={"/admin/reports/" + (row.reviewReportId ?? row.id)}>
              Report #{row.reviewReportId ?? row.id}
            </Link>
            <span className="text-muted">{adminDate(row.reviewRequestedAt)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export async function OwnerListingReviews({ ownerId, status }: {
  ownerId: number;
  status: string;
}) {
  const admin = await requireAdminPage();
  if (admin.id === ownerId) return null;
  const [count, rows] = await Promise.all([
    prisma.listingIncident.count({ where: { ownerId, violationNumber: { not: null } } }),
    prisma.listingIncident.findMany({
      where: { ...pending, ownerId, owner: { role: "USER" } },
      select: { id: true, reviewReportId: true, violationNumber: true, reviewRequestedAt: true, listing: { select: { title: true } } },
      orderBy, take: limit,
    }),
  ]);
  return (
    <div className="mt-5">
      <AdminPanel title={"Confirmed listing violations · " + count}>
        <p className="text-sm text-muted">
          One violation per incident. The first brings a formal warning, the second a final warning and the third a seven-day publishing pause.
          The fourth and subsequent violations require an account review. Serious cases can be escalated immediately.
        </p>
        {rows.map(row => (
          <section key={row.id} id={"listing-review-" + row.id} className="mt-5 scroll-mt-24 border-t border-line pt-4">
            <h3 className="font-semibold">{row.listing.title} · Violation #{row.violationNumber}</h3>
            <p className="mt-2 text-sm">
              <Link className="underline" href={"/admin/reports/" + (row.reviewReportId ?? row.id)}>
                Read report #{row.reviewReportId ?? row.id}
              </Link>
              {" "}· Review requested {adminDate(row.reviewRequestedAt)}
            </p>
            <AdminActionForm
              key={status}
              title={"Account review for incident #" + row.id}
              endpoint={"/api/admin/listing-reviews/" + row.id}
              fixed={{ expectedStatus: status }}
              options={[
                { value: "", label: "Choose a decision" },
                { value: "KEEP", label: status === "ACTIVE" ? "Keep account active" : "Keep account suspended" },
                ...(status === "ACTIVE" ? [{
                  value: "SUSPEND", label: "Suspend account",
                  confirmation: "Suspend this account and close this incident review? This action will be recorded in the audit log.",
                }] : []),
              ]}
            />
          </section>
        ))}
      </AdminPanel>
    </div>
  );
}
