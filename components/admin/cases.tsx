import { MeetupActivityLog } from "./meetup-activity";
import { HandoffVideos } from "@/components/handoff-videos";
import { ListingReviewQueue } from "./listing-reviews";
import { ReportCenter } from "@/components/report-center";
import { reportSession } from "@/lib/reporting";
import { DamageReview } from "../damage-review";
import { damageStatus, damageQueue } from "@/lib/damage";
import { prisma } from "@/lib/prisma";
import Link from "next/link";
import { CaseHistoryPreview } from "./case-history";
import { notFound } from "next/navigation";
import { requireAdminPage, AdminInputError } from "@/lib/admin/auth";
import { auditDirectories, caseDirectory, caseDetail, type CaseKind } from "@/lib/admin/cases";
import {
  adminRecordId,
  toSearchParams,
  type SearchParams,
} from "@/lib/admin/query";
import {
  AdminTitle,
  AdminRecordLink,
  AdminPanel,
  AdminTable,
  DetailFields,
  StatusBadge,
  adminDate,
  adminMoney,
} from "@/components/admin/ui";
import { stagingDisputeReview } from "@/lib/admin/staging-dispute";
import { StagingDispute } from "./staging-dispute";
import { founderPanel } from "@/lib/admin/founder-decisions";
import { FounderReview } from "@/components/admin/founder-review";
import { walletEnabled } from "@/lib/wallet/service";
import { AdminActionForm } from "@/components/admin/action-form";
import { RentalEvidence } from "@/components/rental-evidence";

export async function AdminCaseDirectory({
  kind,
  searchParams,
}: {
  kind: CaseKind;
  searchParams: Promise<SearchParams>;
}) {
  await requireAdminPage();
  const params = toSearchParams(await searchParams),
    label =
      kind === "audit-logs"
        ? "Audit Logs"
        : kind[0].toUpperCase() + kind.slice(1);
  if(kind==="reports" && !Array.from(params.keys()).some(k=>["status","q","page","pageSize"].includes(k))){
    const session=await reportSession();
    if (session?.admin) return (
      <>
        <AdminTitle title="Reports" description="Review member concerns, meetup help and rental cases." />
        <ListingReviewQueue />
        <ReportCenter session={session} params={await searchParams} />
      </>
    );
  }
  let data: Awaited<ReturnType<typeof caseDirectory>> | undefined,
    inputError: string | undefined;
  try {
    data = await caseDirectory(kind, params);
  } catch (error) {
    if (error instanceof AdminInputError) inputError = error.message;
    else throw error;
  }
  if (inputError || !data)
    return (
      <>
        <AdminTitle title={label} description="Check the directory filters." />
        <p role="alert">{inputError}</p>
        <Link href={`/admin/${kind}`}>Reset filters</Link>
      </>
    );
  const { items, pagination: p } = data;
  const queue = kind==="disputes" && !params.size ? await damageQueue(prisma) : [];
  const href = (page: number) => {
    const q = new URLSearchParams(params);
    q.set("page", String(page));
    return `/admin/${kind}?${q}`;
  };
  return (
    <>
      <AdminTitle
        title={label}
        description={
          kind === "audit-logs"
            ? "Immutable records of persisted administrative decisions."
            : "Review the original submissions and record accountable decisions."
        }
      />
      {kind === "reports" && <ListingReviewQueue />}
      {kind === "reports" && <Link className="underline" href="/admin/reports">All reports</Link>}
      {queue.length>0 && <section className="mb-5 grid gap-2 rounded-2xl border border-line bg-wash p-4">
        <h2 className="font-semibold">Damage claims ready for review</h2>
        {queue.map(entry=><Link key={entry.id} className="underline" href={`/admin/disputes/${entry.id}`}>
          Booking #{entry.booking} · {entry.overdue ? "Overdue" : "Review by"} · {adminDate(entry.due)}
        </Link>)}
      </section>}
      <details className="disclosure mb-4" open={Object.keys(params).some(key => key !== "page")}><summary>Filter records</summary>
      <form
        className="mb-6 grid min-w-0 gap-3 rounded-2xl border bg-surface p-4 sm:grid-cols-2 lg:grid-cols-4"
        action={`/admin/${kind}`}
      >
        <label className="grid min-w-0 gap-1 text-sm">
          Search
          <input
            name="q"
            defaultValue={p.q}
            maxLength={120}
            className="min-w-0 rounded-lg border p-2"
          />
        </label>
        {kind !== "audit-logs" ? (
          <label className="grid gap-1 text-sm">
            Status
            <select
              name="status"
              defaultValue={p.status ?? ""}
              className="min-w-0 rounded-lg border p-2"
            >
              <option value="">All statuses</option>
              {(kind === "reports"
                ? ["OPEN", "REVIEWED", "DISMISSED"]
                : ["OPEN", "RESOLVED"]
              ).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        ) : (
          <>
            <label className="grid gap-1 text-sm">
              Target type
              <select
                name="targetType"
                defaultValue={p.targetType ?? ""}
                className="min-w-0 rounded-lg border p-2"
              >
                <option value="">All targets</option>
                {Array.from(auditDirectories.keys()).map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Action
              <select
                name="action"
                defaultValue={p.action ?? ""}
                className="min-w-0 max-w-full rounded-lg border p-2"
              >
                <option value="">All actions</option>
                {await walletEnabled() && (
                  <>
                    <option value="SIMULATED_CREDIT_GRANT">Simulated credit grants</option>
                    <option value="SIMULATED_RENTAL_APPROVED">Simulated rental approvals</option>
                  </>
                )}
                {[
                  "USER_SUSPENDED",
                  "USER_REACTIVATED",
                  "LISTING_RESTRICTED",
                  "LISTING_RESTORED",
                  "LISTING_REMOVED",
                  "REPORT_RESOLVED",
                  "LISTING_REVIEW_DECIDED",
                  "DISPUTE_RESOLVED",
      "EVIDENCE_VIEWED",
      "CHAT_CASE_CLAIMED", "CHAT_EVIDENCE_VIEWED", "CHAT_LOG_VIEWED", "SIGNUP_PHOTOS_VIEWED", "CHAT_CASE_DECIDED", "CHAT_WARNING", "CHAT_REVIEWER_GRANT",
                ].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            {p.targetId ? (
              <input type="hidden" name="targetId" value={p.targetId} />
            ) : null}
            {p.adminId ? (
              <input type="hidden" name="adminId" value={p.adminId} />
            ) : null}
          </>
        )}
        <label className="grid gap-1 text-sm">
          Page size
          <input
            name="pageSize"
            type="number"
            min={1}
            max={100}
            defaultValue={p.pageSize}
            className="min-w-0 rounded-lg border p-2"
          />
        </label>
        <button className="self-end justify-self-start rounded-lg bg-action px-4 py-2 text-sm text-white">
          Apply filters
        </button>
      </form></details>
      <AdminTable
        title={label}
        headers={
          kind === "audit-logs"
            ? [
                "Timestamp",
                "Administrator",
                "Action",
                "Target",
                "Reason",
                "State change",
              ]
            : kind === "reports"
              ? [
                  "Report",
                  "Listing",
                  "Owner",
                  "Reporter",
                  "Reason",
                  "Status",
                  "Submitted",
                ]
              : [
                  "Dispute / booking",
                  "Item",
                  "Owner",
                  "Borrower",
                  "Reason",
                  "Status",
                  "Opened",
                ]
        }
        rows={items.map((row) => {
          if ("targetType" in row) {
            const route = auditDirectories.get(row.targetType);
            const target = `${row.targetType} #${row.targetId}`;
            return {
              id: row.id,
              cells: [
                adminDate(row.createdAt),
                <Link key="admin" href={`/admin/users/${row.adminId}`}>
                  {row.admin.name} · #{row.adminId}
                </Link>,
                row.action === "SIMULATED_CREDIT_GRANT" ? "Simulated credit grant" : row.action,
                route ? (
                  <Link key="target" href={`/admin/${route}/${row.targetId}`}>
                    {target}
                  </Link>
                ) : target,
                <span
                  key="reason"
                  className="block max-w-xs whitespace-pre-wrap break-words"
                >
                  {row.reason}
                </span>,
                <span
                  key="states"
                  className="block max-w-md whitespace-pre-wrap break-words text-xs"
                >
                  {JSON.stringify(row.previousState)} →{" "}
                  {JSON.stringify(row.newState)}
                </span>,
              ],
            };
          }
          if ("listing" in row)
            return {
              id: row.id,
              cells: [
                <Link
                  key="id"
                  className="underline"
                  href={`/admin/reports/${row.id}`}
                >
                  #{row.id}
                </Link>,
                row.listing.title,
                row.listing.owner.name,
                row.reporter.name,
                row.reason,
                <StatusBadge key="status" status={row.status} />,
                adminDate(row.createdAt),
              ],
            };
          return {
            id: row.id,
            cells: [
              <Link
                key="id"
                className="underline"
                href={`/admin/disputes/${row.id}`}
              >
                #{row.id} / booking #{row.bookingId}
              </Link>,
              row.booking.listing.title,
              row.booking.owner.name,
              row.booking.renter.name,
              row.reason,
              <StatusBadge key="status" status={row.status} />,
              adminDate(row.createdAt),
            ],
          };
        })}
      />
      <nav
        aria-label="Pagination"
        className="mt-4 flex flex-wrap gap-4 text-sm"
      >
        <span>
          {p.total} records · Page {p.page} of {p.totalPages}
        </span>
        {p.page > 1 ? (
          <Link className="underline" href={href(p.page - 1)}>
            Previous
          </Link>
        ) : null}
        {p.page < p.totalPages ? (
          <Link className="underline" href={href(p.page + 1)}>
            Next
          </Link>
        ) : null}
      </nav>
    </>
  );
}
export async function AdminCaseDetail({
  kind,
  params,
  investigationContext,
  historySearchParams,
}: {
  kind: "reports" | "disputes";
  params: Promise<{ id: string }>;
  investigationContext?: React.ReactNode;
  historySearchParams?: Promise<SearchParams>;
}) {
  await requireAdminPage();
  let id: number;
  try {
    id = adminRecordId((await params).id);
  } catch {
    notFound();
  }
  const review = kind === "disputes" ? await stagingDisputeReview(id) : null;
  const record = await caseDetail(kind, id);
  if (!record) notFound();
  if ("listing" in record)
    return (
      <>
        <AdminTitle
          title={`Report #${id}`}
          description="Original allegation and recorded administrative decision."
        />
        {investigationContext}
        <AdminPanel title="Submitted report">
          <DetailFields
            fields={[
              [
                "Listing",
                <Link key="item" href={`/admin/listings/${record.listingId}`}>
                  {record.listing.title}
                </Link>,
              ],
              ["Owner", record.listing.owner.name],
              ["Reporter", record.reporter.name],
              ["Reason", record.reason],
              ["Original details", record.description],
              ["Status", <StatusBadge key="status" status={record.status} />],
              ["Submitted", adminDate(record.createdAt)],
              ["Resolved", adminDate(record.resolvedAt)],
              ["Administrator ID", record.resolvedBy],
              ["Administrative decision reason", record.decisionReason],
              [
                "Listing restriction",
                record.listing.removedAt
                  ? `Permanently removed · ${adminDate(record.listing.removedAt)}`
                  : record.listing.adminRestricted
                  ? "Restricted"
                  : "No admin restriction",
              ],
            ]}
          />
        </AdminPanel>
        {record.listing.bookings.length > 0 && (record.status === "OPEN" || record.listing.removedAt) && (
          <section className="mt-5 rounded-2xl border border-amber-200 bg-caution-surface p-5">
            <h2 className="font-semibold">Review accepted pickups</h2>
            <p className="my-2 text-sm">
              {record.listing.removedAt
                ? "Listing removed. Review these bookings before pickup."
                : "Removal keeps these bookings and flags them for review."}
              {" "}New handoffs are blocked on removed listings. Pickup deadlines still apply.
            </p>
            <ul className="space-y-1 text-sm">
              {record.listing.bookings.map((booking) => (
                <li key={booking.id}>
                  <Link className="underline" href={`/admin/bookings/${booking.id}`}>
                    Booking #{booking.id} · {adminDate(booking.startAt)}
                  </Link>
                </li>
              ))}
            </ul>
            {record.listing.removedAt && (
              <Link className="mt-3 inline-block text-sm underline" href="/admin/bookings?removedPickups=true">
                All pickups for removed listings
              </Link>
            )}
          </section>
        )}
        {record.status === "OPEN" ? (
          <AdminActionForm
            key={record.listing.updatedAt.toISOString()}
            title="Resolve listing report"
            allowEscalation
            endpoint={`/api/admin/reports/${id}/resolve`}
            options={[
              { value: "", label: "Choose a decision" },
              ...(record.listing.removedAt ? [
                { value: "UPHOLD", label: "Uphold report · listing already removed" },
              ] : [
                {
                  value: "REMOVE",
                  label: "Remove listing permanently",
                  warning: `This listing cannot be restored. Pending requests (${record.listing._count.bookings}) will be cancelled and their deposit holds released. Accepted bookings stay on record for review. This action does not automatically suspend the owner.`,
                  confirmation: `Permanently remove “${record.listing.title}” (#${record.listingId})? This cancels pending requests and releases their holds. Accepted bookings remain for review. This cannot be undone.`,
                  extra: { expectedUpdatedAt: record.listing.updatedAt.toISOString() },
                },
                { value: "UPHOLD", label: "Restrict listing temporarily" },
              ]),
              { value: "DISMISS", label: "Dismiss report" },
            ]}
          />
        ) : null}
        <CaseHistory type="REPORT" id={id} searchParams={historySearchParams} />
      </>
    );
  const panel = review ? null : await founderPanel(id);
  const endpoint = `/api/admin/disputes/${id}/decisions`;
  const b = record.booking,
    h = b.handoff,
    r = b.return;
  const status = review ? await damageStatus(prisma,b.id) : null;
  const damage = status?.disputeId===id ? status : null;
  return (
    <>
      <AdminTitle
        title={`Dispute #${id} · ${b.listing.title}`}
        description="Participant statements are attributed individually. Findings do not settle payments or legal liability."
      />
      {review && record.status === "OPEN" && (
        <p className="mb-4"><a className="action-secondary" href="#decide-dispute">Review and resolve dispute ↓</a></p>
      )}
      {investigationContext}
      <MeetupActivityLog bookingId={b.id} />
      <div className="context-grid"><AdminPanel title="Case and rental agreement">
        <DetailFields
          fields={[
            [
              "Booking",
              <Link key="booking" href={`/admin/bookings/${b.id}`}>
                #{b.id}
              </Link>,
            ],
            [
              "Listing",
              <Link key="listing" href={`/admin/listings/${b.listingId}`}>
                {b.listing.title}
              </Link>,
            ],
            [
              "Owner",
              <AdminRecordLink key="owner" kind="users" id={b.ownerId}>
                <bdi>{b.owner.name}</bdi> · #{b.ownerId} · {b.owner.email}
              </AdminRecordLink>,
            ],
            [
              "Borrower",
              <AdminRecordLink key="renter" kind="users" id={b.renterId}>
                <bdi>{b.renter.name}</bdi> · #{b.renterId} · {b.renter.email}
              </AdminRecordLink>,
            ],
            ["Opened by", `${record.opener.name} · #${record.openedBy}`],
            ["Original allegation", record.reason],
            ["Original description", record.description],
            ["Booking notes", b.notes],
            ["Pickup", adminDate(b.startAt)],
            ["Scheduled return", adminDate(b.endAt)],
            ["Meeting station", b.meetingStation.name],
            [
              "Daily price snapshot",
              b.dailyPrice === null ? "Not recorded" : adminMoney(b.dailyPrice),
            ],
            ["Rental fee snapshot", adminMoney(b.totalPrice)],
            ["Deposit snapshot", adminMoney(b.deposit)],
            [
              "Booking status",
              <StatusBadge key="booking-status" status={b.status} />,
            ],
            [
              "Case status",
              <StatusBadge key="status" status={record.status} />,
            ],
            ["Opened", adminDate(record.createdAt)],
            ["Resolved", adminDate(record.resolvedAt)],
            ["Decision administrator", record.resolvedBy],
            ["Finding", record.finding],
            ["Booking consequence", record.bookingOutcome],
            ["Participant-visible explanation", record.decisionSummary],
            ["Confidential internal notes", record.adminNotes],
          ]}
        />
      </AdminPanel>
      <section
        className="mt-6 grid min-w-0 gap-4 xl:grid-cols-2"
        aria-label="Investigation evidence"
      >
        <HandoffVideos bookingId={b.id} dispute={id} />
        <RentalEvidence
          bookingId={b.id}
          evidenceBase={`/api/admin/disputes/${id}/evidence`}
          title="Owner handoff statement"
          actor={`Owner #${h?.performedBy ?? b.ownerId}`}
          stage="HANDOFF_OWNER"
          submittedAt={h?.timestamp ?? null}
          notes={h?.conditionNotes ?? null}
          checklist={h?.checklist}
          serialNumber={h?.serialNumber}
          photos={b.evidencePhotos}
          confirmation={
            h?.ownerConditionConfirmed
              ? "Owner acknowledged"
              : "Owner acknowledgement missing"
          }
        />
        <RentalEvidence
          bookingId={b.id}
          evidenceBase={`/api/admin/disputes/${id}/evidence`}
          title="Borrower receipt statement"
          actor={`Borrower #${h?.confirmedBy ?? b.renterId}`}
          stage="HANDOFF_BORROWER"
          submittedAt={h?.confirmedAt ?? null}
          notes={h?.borrowerConditionNotes ?? null}
          checklist={h?.borrowerChecklist}
          photos={b.evidencePhotos}
          confirmation={
            h?.conditionConfirmed
              ? "Receipt confirmed"
              : "Receipt not confirmed"
          }
        />
        <RentalEvidence
          bookingId={b.id}
          evidenceBase={`/api/admin/disputes/${id}/evidence`}
          title="Borrower return statement"
          actor={`Borrower #${r?.initiatedBy ?? b.renterId}`}
          stage="RETURN_BORROWER"
          submittedAt={r?.timestamp ?? null}
          notes={r?.conditionNotes ?? null}
          checklist={r?.checklist}
          photos={b.evidencePhotos.filter(p=>!damage?.replyIds.includes(p.id))}
          confirmation={
            r?.returnConfirmed
              ? "Borrower submitted return"
              : "Return not recorded"
          }
        />
        {damage && damage.replyIds.length>0 && <RentalEvidence bookingId={b.id} evidenceBase={`/api/admin/disputes/${id}/evidence`}
          title="Renter response photos" actor={`Renter #${b.renterId}`} stage="RETURN_BORROWER"
          photos={b.evidencePhotos.filter(p=>damage.replyIds.includes(p.id))} notes={null} checklist={null} submittedAt={damage.repliedAt}/>}
        {damage && <RentalEvidence bookingId={b.id} evidenceBase={`/api/admin/disputes/${id}/evidence`}
          title="Owner photos at receipt" actor={`Owner #${b.ownerId}`} stage="INSPECTION_OWNER"
          photos={b.evidencePhotos.filter(p=>damage.photos.includes(p.id))} notes={null} checklist={null} submittedAt={null}/>}
        <RentalEvidence
          bookingId={b.id}
          evidenceBase={`/api/admin/disputes/${id}/evidence`}
          title="Owner inspection statement"
          actor={`Owner #${r?.inspectedBy ?? b.ownerId}`}
          stage="INSPECTION_OWNER"
          submittedAt={r?.inspectedAt ?? null}
          notes={r?.inspectionNotes ?? null}
          checklist={r?.inspectionChecklist}
          photos={b.evidencePhotos.filter(p=>!damage?.photos.includes(p.id))}
          confirmation={
            r?.inspectionAccepted === true
              ? "Acceptable"
              : r?.inspectionAccepted === false
                ? "Problem found"
                : "No inspection decision"
          }
        />
      </section>
      </div>
      {panel?.revisions.map(decision => (
        <AdminPanel key={decision.id} title={`Decision revision ${decision.revision}`}>
          <DetailFields fields={[
            ["Review status", decision.state], ["Proposed by", `Founder seat ${decision.proposer}`],
            ["Finding", decision.finding], ["Booking consequence", decision.outcome],
            ["Participant-visible explanation", decision.reason], ["Confidential internal notes", decision.notes],
            ["Evidence revision", decision.evidenceRevision], ["Proposed", adminDate(new Date(decision.createdAt))],
          ]}/>
          <ul>{decision.votes.map(v => <li key={v.slot+v.choice}>
            Founder seat {v.slot} · {v.choice} · {v.reason} · {adminDate(new Date(v.reviewedAt))}
          </li>)}</ul>
          {["AWAITING_REVIEWS","READY"].includes(decision.state) &&
            <FounderReview endpoint={endpoint} decision={decision} slot={panel.slot}/>}
          {["SESSION_CHANGED","AUTHORITY_CHANGED","EVIDENCE_CHANGED","REJECTED"].includes(decision.state) &&
            <p>Both founders must review a fresh decision revision.</p>}
        </AdminPanel>
      ))}
      {damage && review && <DamageReview key={review.revision} id={b.id} data={damage} revision={review.revision}/>}
      {!damage && review?.action && record.status === "RESOLVED" && (
        <p className="context-panel mt-6">
          {review.action === "DISMISS" ? "Dispute dismissed. No trust points deducted."
            : `Responsibility confirmed · ${review.subject === "OWNER" ? "Owner" : "Renter"} · −${review.deduction} trust ${review.deduction === 1 ? "point" : "points"}.`}
          {" "}The decision left wallet balances unchanged.
        </p>
      )}
      {!damage && record.status === "OPEN" && review && (
        <StagingDispute
          key={`${id}-${review.revision}`}
          id={id}
          revision={review.revision}
          owner={`${b.owner.name} · #${b.ownerId}`}
          renter={`${b.renter.name} · #${b.renterId}`}
          outcome={!r ? "CONTINUE_RETURN" : r.inspectedAt ? "CLOSE_RETURNED" : "RESUME_INSPECTION"}
        />
      )}
      {record.status === "OPEN" && !panel && !review && <p>Final rental decisions require two currently appointed founders.</p>}
      {record.status === "OPEN" && panel ? (
        <AdminActionForm
          title="Propose rental dispute decision"
          endpoint={endpoint}
          fixed={{ operation:"PROPOSE", revision:panel.revisions[0]?.id ?? null }}
          field="finding"
          dispute
          options={[
            {
              value: "NO_ACTIONABLE_ISSUE",
              label: "No actionable issue found",
            },
            { value: "ISSUE_CONFIRMED", label: "Issue confirmed" },
            { value: "INSUFFICIENT_EVIDENCE", label: "Insufficient evidence" },
          ]}
        />
      ) : null}
      <CaseHistory type="DISPUTE" id={id} searchParams={historySearchParams} />
    </>
  );
}
export async function CaseHistory({ type, id, searchParams }: { type: "USER" | "LISTING" | "REPORT" | "DISPUTE"; id: number; searchParams?: Promise<SearchParams> }) {
  if (type === "USER" || type === "LISTING") return <p className="mt-5 text-sm"><Link className="underline text-brand" href={`/admin/audit-logs?targetType=${type}&targetId=${id}`}>View decision history and reasons</Link></p>;
  return <CaseHistoryPreview kind={type} id={id} searchParams={searchParams ?? Promise.resolve({})}/>;
}
