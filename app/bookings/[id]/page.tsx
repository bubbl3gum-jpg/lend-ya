import { TrustBadge } from "@/components/trust-badge";
import { memberBadges } from "@/lib/trust/member-scores";
import { BookingReport } from "@/components/theft-report";
import { damageStatus, usesDamagePolicy } from "@/lib/damage";
import { DamageReview } from "@/components/damage-review";
import { ContextPanel, Disclosure } from "@/components/contextual-ui";
import { RentalProgress } from "@/components/rental-progress";
import {
  rentalCustody,
  custodyDescription,
  returnPhase,
} from "@/lib/rental-custody";
import { LocaleProvider } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";
import { readAppearance } from "@/lib/heritage/appearance";
import { agreementEnabled } from "@/lib/rental-documentation/service";
import { AgreedRentalDocumentation } from "@/components/documentation-agreement";
import { stationSelect, stationLabel } from "@/lib/mrt/network";
import { HandoffVideos } from "@/components/handoff-videos";
import { RentalEvidence } from "@/components/rental-evidence";
import { formatRentalTime, formatRentalPeriod, rentalDays } from "@/lib/booking-time";
import { VerifiedReviewForm } from "@/components/verified-review-form";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { bookingPoint } from "@/lib/meetup/counter-store";
import { MeetingPointCard } from "@/components/meeting-point";
import { BookingActions } from "@/components/booking-actions";
import { SiteHeader } from "@/components/site-header";
import { parsePathId } from "@/lib/api-validation";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { inspectionEnabled } from "@/lib/inspection/service";
import { rentalBilling } from "@/lib/wallet/service";
import { formatCredits } from "@/lib/wallet/types";
import { RentalCharges } from "@/components/rental-charges";
import { REWARD_POINTS } from "@/lib/trust/policy";
import { bookingTrust, bookingHandoffs } from "@/lib/trust/service";
import { TrustHandoff } from "@/components/trust-handoff";
import { ReturnCase } from "@/components/return-case";
import { primaryStagingService } from "@/lib/staging-config";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";
import { chatAvailable } from "@/lib/chat/config";
import { StartConversation } from "@/components/chat/participant";

async function bookingChat(booking: {
  id: number;
  ownerId: number;
  renterId: number;
  owner: { accountStatus: string };
  renter: { accountStatus: string };
  listing: { id: number; ownerId: number; status: string; adminRestricted: boolean };
}, userId: number, active: boolean, upcoming: boolean) {
  const { ownerId, renterId, listing } = booking;
  if (!chatAvailable(ownerId) || !chatAvailable(renterId) ||
      booking.owner.accountStatus !== "ACTIVE" || booking.renter.accountStatus !== "ACTIVE") return null;
  const [thread, blocked] = await Promise.all([
    prisma.conversation.findUnique({
      where: { listingId_ownerId_borrowerId: { listingId: listing.id, ownerId, borrowerId: renterId } },
      select: { id: true, participants: { select: { userId: true } } },
    }),
    prisma.userBlock.findFirst({
      where: { OR: [{ blockerId: ownerId, blockedId: renterId }, { blockerId: renterId, blockedId: ownerId }] },
      select: { blockerId: true },
    }),
  ]);
  if (blocked) return null;
  if (thread) {
    if (![ownerId, renterId].every(id => thread.participants.some(p => p.userId === id))) return null;
  } else if (listing.ownerId !== ownerId || listing.status !== "ACTIVE" || listing.adminRestricted) return null;

  const owner = userId === ownerId;
  function button(label: string, changeTime = false) {
    return thread ? (
      <Link href={`/messages/${thread.id}${changeTime ? `#handoff-${booking.id}` : ""}`} prefetch={false}
        className={changeTime ? "action-secondary" : "action-primary"}>{label}</Link>
    ) : (
      <StartConversation listingId={listing.id} userId={userId} label={label} changeTime={changeTime}
        {...(active ? { activeBookingId: booking.id } : { returnBookingId: booking.id })} />
    );
  }
  return {
    newThread: !active && !thread,
    action: button(owner ? "Message renter" : "Message owner"),
    change: upcoming ? button(owner ? "Reschedule or extend in chat" : "Extend in chat", true) : null,
  };
}

function formatDate(date: Date | string) {
  return formatRentalTime(date);
}

function formatPrice(value: string | number | { toString(): string }) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(Number(value.toString()));
}

export default async function BookingPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const currentUser = await getCurrentUser();
  if (!currentUser) {
    redirect("/login");
  }

  const { id } = await params;
  const bookingId = parsePathId(id);
  if (bookingId === null) {
    notFound();
  }

  const bookingRecord = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      ownerId: true,
      renterId: true,
      status: true,
      meetup: {
        select: {
          bookingId: true,
          events: {
            where: { kind: "NEW_BOOKING_VERIFICATION" },
            select: { id: true },
            take: 1,
          },
        },
      },
      startAt: true,
      endAt: true,
      totalPrice: true,
      dailyPrice: true,
      deposit: true,
      notes: true,
      cancelledBy: true,
      cancelledAt: true,
      cancellationReason: true,
      listing: {
        select: {
          id: true,
          ownerId: true,
          status: true,
          adminRestricted: true,
          title: true,
          description: true,
          price: true,
        },
      },
      owner: { select: { id: true, name: true, accountStatus: true } },
      renter: { select: { id: true, name: true, accountStatus: true } },
      meetingStation: { select: stationSelect },
      reviews: {
        select: {
          id: true,
          authorId: true,
          rating: true,
          comment: true,
          createdAt: true,
          author: { select: { name: true } },
        },
        orderBy: { createdAt: "asc" },
      },
      handoff: {
        select: {
          performedBy: true,
          confirmedAt: true,
          serialNumber: true,
          ownerConditionConfirmed: true,
          borrowerConditionNotes: true,
          borrowerChecklist: true,
          checklist: true,
          confirmedBy: true,
          timestamp: true,
          conditionNotes: true,
          conditionConfirmed: true,
        },
      },
      return: {
        select: {
          initiatedBy: true,
          returnConfirmed: true,
          inspectedBy: true,
          inspectedAt: true,
          inspectionAccepted: true,
          inspectionNotes: true,
          inspectionChecklist: true,
          checklist: true,
          confirmedBy: true,
          timestamp: true,
          confirmedAt: true,
          conditionNotes: true,
          conditionConfirmed: true,
        },
      },
      evidencePhotos: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          preparationRole: true,
          stage: true,
          mimeType: true,
          uploaderId: true,
          createdAt: true,
        },
      },
      disputes: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          openedBy: true,
          finding: true,
          bookingOutcome: true,
          decisionSummary: true,
          resolvedAt: true,
          reason: true,
          description: true,
          status: true,
          createdAt: true,
        },
      },
    },
  });

  const booking = bookingRecord
    ? { ...bookingRecord, dispute: bookingRecord.disputes[0] ?? null }
    : null;
  if (!booking) {
    notFound();
  }
  if (
    booking.ownerId !== currentUser.id &&
    booking.renterId !== currentUser.id
  ) {
    notFound();
  }

  const [custody, billing, attendance, trust, point] = await Promise.all([
    rentalCustody(prisma, booking.id),
    rentalBilling(booking.id),
    bookingHandoffs(booking.id),
    booking.status === "COMPLETED" || booking.disputes.length ? bookingTrust(booking.id) : null,
    bookingPoint(prisma, booking.id),
  ]);
  const damagePolicy = custody.enrolled && await usesDamagePolicy(prisma,booking.id);
  const damage = damagePolicy && custody.receivedAt ? await damageStatus(prisma,booking.id) : null;
  const physicalStage = ["PENDING", "CONFIRMED", "HANDOFF_PENDING"].includes(
    booking.status,
  )
    ? booking.status
    : (returnPhase(custody) ??
      (custody.receivedAt ? "RECEIVED" : "UNAVAILABLE"));
  const ownerView = booking.ownerId === currentUser.id;
  const badges = await memberBadges([booking.ownerId, booking.renterId, ...booking.reviews.map(r => r.authorId)]);
  const zh = await readLocale() === "zh-TW";
  const openDispute = booking.disputes.findIndex(dispute => dispute.status === "OPEN");
  const videosEnabled = primaryStagingService(process.env) && await verifiedStagingWorkspace(prisma);
  const active = openDispute < 0 && ["CONFIRMED","HANDOFF_PENDING","IN_USE"].includes(booking.status) &&
    videosEnabled;
  const upcoming = active && (await prisma.$queryRaw<{ booking_id:number }[]>`
    SELECT booking_id FROM manual_panel.handoff_slot WHERE booking_id=${booking.id}`).length > 0;
  const outstanding = openDispute < 0 && attendance.some(h => h.stage === "RETURN" && h.returnOutstanding);
  const chat = active || outstanding ? await bookingChat(booking, currentUser.id, active, upcoming) : null;
  const taskTitle = (() => {
    if (physicalStage === "RETURN_PENDING")
      return ownerView
        ? "Receive the returned item"
        : "Waiting for return receipt";
    if (physicalStage === "IN_USE")
      return ownerView ? "Your item is with the renter" : "Prepare your return";
    switch (booking.status) {
      case "PENDING":
        return ownerView
          ? "Review the rental request"
          : "Waiting for the owner";
      case "CONFIRMED":
        return ownerView
          ? "Get your item ready"
          : `${booking.owner.name} is preparing your pickup`;
      case "HANDOFF_PENDING":
        return "Meet for pickup";
      case "INSPECTION":
        if (damage?.timedOut) return "Waiting for Admin payment approval";
        return booking.return?.inspectedAt
          ? "Review the recorded inspection"
          : ownerView
            ? "Inspect the returned item"
            : "Waiting for the owner’s inspection";
      case "DISPUTED":
        return "Review your rental case";
      default:
        return "Rental record";
    }
  })();
  return (
    <main className="rental-sheet min-h-screen bg-canvas text-ink">
      <SiteHeader />
      <div className="frame">
        <div className="rental-references">
          {inspectionEnabled() && (
            <p>
              <Link href="/dev/inspection">
                Open development inspection register (non-submitting)
              </Link>
            </p>
          )}
          <Link href="/dashboard" className="text-sm font-medium text-muted">
            ← Back to dashboard
          </Link>
          <p className="text-xs uppercase tracking-[0.15em] text-muted">
            Booking #{booking.id}
          </p>
        </div>

        <div className="min-w-0 break-words">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="page-title">{booking.listing.title}</h1>
            <span className="record-status" data-motion={booking.status === "COMPLETED" ? "confirm" : "replace"}>
              {booking.status}
            </span>
          </div>

          <RentalProgress custody={custody} />
          <div className="context-grid">
            <section className="task-panel task-stack">
              <h2 key={physicalStage} data-motion="replace" className="section-title">{taskTitle}</h2>
              {ownerView && booking.status === "PENDING" && (
                <p>Requested by <Link className="text-brand underline" href={`/profile/${booking.renterId}`}>{booking.renter.name}</Link><TrustBadge tier={badges.get(booking.renterId)} zh={zh} /></p>
              )}
              {agreementEnabled() && (
                <div
                  className="catalogue heritage documentation-agreement-surface"
                  data-theme={await readAppearance()}
                >
                  <LocaleProvider initialLocale={await readLocale()}>
                    <AgreedRentalDocumentation
                      key={bookingId}
                      bookingId={bookingId}
                    />
                  </LocaleProvider>
                </div>
              )}
              <p data-custody-phase={physicalStage}>
                {attendance.some(h => h.autoPickup?.cancelled) ? "Pickup cancelled · No item transfer recorded"
                  : damage?.timedOut ? "Item received · Inspection period ended without a decision" : custodyDescription(custody)}
                {custody.openCase && " · Dispute open"}
              </p>
              {trust?.bonus && (
                <div data-motion={trust.bonus === "EARNED" ? "confirm" : "notice"} className="rounded-2xl bg-wash p-4 text-sm">
                  <h2 className="font-semibold">Trust points</h2>
                  <p className="my-1">{{
                    EARNED: `+${REWARD_POINTS} for this paid rental. Your total is capped at 100.`,
                    AWAITING_APPROVAL: `+${REWARD_POINTS} pending. You and the other member earn points when Admin approves the bill.`,
                    NO_SHOW: "No automatic bonus because Admin confirmed a missed handoff.",
                    DISPUTE: "This rental had a dispute. Admin reviews trust deductions separately.",
                    INCOMPLETE: "The rental or payment record is incomplete. No bonus has been applied.",
                  }[trust.bonus]}</p>
                  <Link href="/account/verification" prefetch={false} className="text-brand underline">View my trust score</Link>
                </div>
              )}
              {point && booking.status==="PENDING" && <MeetingPointCard point={point} zh={await readLocale()==="zh-TW"} routes/>}
              {active && chat && (
                <div className="flex flex-wrap items-center gap-2">
                  {chat.action}
                  {chat.change}
                </div>
              )}
              {attendance.map(handoff => (
                <TrustHandoff
                  key={`${currentUser.id}-${booking.id}-${handoff.stage}`}
                  handoff={handoff}
                  ownerView={ownerView}
                  returnOptions={handoff.stage === "RETURN" && handoff.returnOutstanding ? {
                    owner: ownerView,
                    deposit: billing ? formatCredits(billing.deposit) : undefined,
                    chat: active && chat ? { newThread: false, action: null } : chat,
                    dispute: openDispute >= 0 ? "open"
                      : !damagePolicy && ["IN_USE", "RETURN_PENDING", "INSPECTION"].includes(booking.status) ? "available" : null,
                  } : undefined}
                >
                  {ownerView && handoff.stage === "RETURN" && handoff.returnMissedBy === "RENTER" &&
                    handoff.decision === "CLEARED" && handoff.returnCase && (
                      <ReturnCase
                        bookingId={booking.id}
                        details={handoff.returnCase}
                        asOf={handoff.asOf}
                        scheduledPickupAt={booking.startAt.toISOString()}
                        dueAt={handoff.dueAt}
                        pickupAt={custody.pickupAt?.toISOString() ?? null}
                        receivedAt={custody.receivedAt?.toISOString() ?? null}
                        reschedule={handoff.reschedule}
                        graceEndsAt={handoff.graceEndsAt}
                        returnLimitAt={handoff.returnLimitAt}
                        returnOutstanding={handoff.returnOutstanding}
                        disputeOpen={handoff.disputeOpen || openDispute >= 0}
                      />
                    )}
                </TrustHandoff>
              ))}
              <BookingReport actor={currentUser.id} booking={booking.id} owner={ownerView}
                eligible={custody.enrolled && !!returnPhase(custody)} />
              <LocaleProvider initialLocale={await readLocale()}>
                {damage && (damage.disputeId || booking.status==="INSPECTION" || damage.timedOut) ? (
                  <DamageReview id={booking.id} data={{...damage,conduct:null,concealed:null}} renter={!ownerView}
                    description={booking.disputes.find(d=>d.id===damage.disputeId)?.description}/>
                ) : null}
                <BookingActions
                  videosEnabled={videosEnabled}
                  damagePolicy={damagePolicy}
                  expired={damage?.timedOut}
                  acceptanceDeposit={billing?.state === "REQUESTED"
                    ? { amount: billing.deposit, held: billing.held }
                    : undefined}
                  physicalStage={physicalStage}
                  documentationPilot={agreementEnabled()}
                  meetupRequired={!!booking.meetup}
                  automaticMeetup={!!booking.meetup?.events.length}
                  bookingId={booking.id}
                  currentUserId={currentUser.id}
                  ownerId={booking.ownerId}
                  renterId={booking.renterId}
                  status={booking.status}
                  handoffPerformerId={booking.handoff?.performedBy}
                  hasDispute={booking.dispute?.status === "OPEN"}
                  inspectionRecorded={Boolean(booking.return?.inspectedAt)}
                />
              </LocaleProvider>
            </section>
            <ContextPanel title="Rental details">
              <a href="#condition-records" className="text-brand underline">
                View condition photos and records ↓
              </a>
              {billing && (
                <div>
                  <Link href="/account/wallet" prefetch={false} className="text-brand underline">
                    View my wallet
                  </Link>
                  <RentalCharges
                    bill={billing}
                    owner={ownerView}
                    detailed
                  />
                </div>
              )}
              <div className="booking-facts">
                <div className="rental-fact-group text-sm">
                  <div className="rental-fact-wide">
                    <p className="font-medium text-ink">Dates</p>
                    <p>
                      {formatRentalPeriod(booking.startAt, booking.endAt)}
                    </p>
                  </div>
                  <div className="rental-fact-wide">
                    <p className="font-medium text-ink">Meeting station</p>
                    <p>
                      {stationLabel(booking.meetingStation)}
                      {point ? <span className="mt-2 block text-sm">
                        {point.details.name} · {point.details.nameZh} · {point.details.floor} · {point.details.exits}
                      </span> : <span className="mt-2 block text-xs">
                        Agree on the floor and counter in chat before leaving the paid area.
                      </span>}
                    </p>
                  </div>
                  {!billing && (
                    <>
                      <div>
                        <p className="font-medium text-ink">Rental fee</p>
                        <p>{formatPrice(booking.totalPrice)}</p>
                        <Disclosure title="Daily rate breakdown">
                          <p>{rentalDays(booking.startAt, booking.endAt)} billable days
                            {booking.dailyPrice !== null ? ` at ${formatPrice(booking.dailyPrice)} per day` : ""}
                          </p>
                        </Disclosure>
                      </div>
                      <div>
                        <p className="font-medium text-ink">Deposit</p>
                        <p>{formatPrice(booking.deposit ?? 0)} · {Number(booking.deposit ?? 0) === 0 ? "No deposit required" : "Not collected"}</p>
                      </div>
                    </>
                  )}
                </div>

                <div className="rental-fact-group text-sm">
                  <div>
                    <p className="font-medium text-ink">Owner</p>
                    <Link
                      href={`/profile/${booking.ownerId}`}
                      className="underline"
                    >
                      {booking.owner.name}
                    </Link>
                    <TrustBadge tier={badges.get(booking.ownerId)} zh={zh} />
                  </div>
                  <div>
                    <p className="font-medium text-ink">Renter</p>
                    {ownerView && booking.status === "PENDING" ? booking.renter.name : (
                      <Link href={`/profile/${booking.renterId}`} className="underline">
                        {booking.renter.name}
                      </Link>
                    )}
                    <TrustBadge tier={badges.get(booking.renterId)} zh={zh} />
                  </div>
                  <div className="rental-fact-wide">
                    <p className="font-medium text-ink">Notes</p>
                    <p>{booking.notes || "No notes provided."}</p>
                  </div>
                </div>
              </div>
            </ContextPanel>
          </div>
          {booking.cancelledAt ? (
            <p className="mt-6 text-sm">
              {attendance.some(h => h.autoPickup?.cancelled) ? "Cancelled automatically"
                : booking.cancelledBy === booking.ownerId ? "Cancelled by owner"
                : booking.cancelledBy === booking.renterId ? "Cancelled by borrower" : "Cancelled"}{" "}
              at {formatDate(booking.cancelledAt)}{booking.cancellationReason && <> · {booking.cancellationReason}</>}
            </p>
          ) : null}
          <section
            className="mt-8 space-y-4 border-t border-line pt-6"
            id="condition-records"
          >
            <h2 className="section-title">
              Handoff and return condition records
            </h2>
            {!booking.handoff &&
              !booking.return &&
              !booking.evidencePhotos.length && (
                <p className="text-muted">
                  No condition evidence has been submitted.
                </p>
              )}
            {videosEnabled && <HandoffVideos bookingId={booking.id} />}
            <RentalEvidence
              bookingId={booking.id}
              title={
                booking.handoff &&
                booking.handoff.performedBy !== booking.ownerId
                  ? "Earlier handoff submission"
                  : "Owner handoff"
              }
              actor={
                booking.handoff?.performedBy === booking.renterId
                  ? booking.renter.name
                  : booking.owner.name
              }
              stage="HANDOFF_OWNER"
              photos={booking.evidencePhotos}
              notes={booking.handoff?.conditionNotes ?? null}
              checklist={booking.handoff?.checklist}
              submittedAt={booking.handoff?.timestamp ?? null}
              serialNumber={booking.handoff?.serialNumber}
              confirmation={
                booking.handoff?.ownerConditionConfirmed
                  ? "Owner condition confirmation recorded."
                  : undefined
              }
            />
            <RentalEvidence
              bookingId={booking.id}
              title={
                booking.handoff?.confirmedBy &&
                booking.handoff.confirmedBy !== booking.renterId
                  ? "Earlier handoff confirmation"
                  : "Borrower receipt"
              }
              actor={
                booking.handoff?.confirmedBy === booking.ownerId
                  ? booking.owner.name
                  : booking.renter.name
              }
              stage="HANDOFF_BORROWER"
              photos={booking.evidencePhotos}
              notes={booking.handoff?.borrowerConditionNotes ?? null}
              checklist={booking.handoff?.borrowerChecklist}
              submittedAt={booking.handoff?.confirmedAt ?? null}
              confirmation={
                booking.handoff?.conditionConfirmed
                  ? "Receipt confirmation recorded."
                  : undefined
              }
            />
            <RentalEvidence
              bookingId={booking.id}
              title="Borrower return"
              actor={booking.renter.name}
              stage="RETURN_BORROWER"
              photos={booking.evidencePhotos.filter(p=>!damage?.replyIds.includes(p.id))}
              notes={booking.return?.conditionNotes ?? null}
              checklist={booking.return?.checklist}
              submittedAt={booking.return?.timestamp ?? null}
              confirmation={
                booking.return?.returnConfirmed
                  ? "Borrower return submission confirmed."
                  : undefined
              }
            />
            {damage && damage.replyIds.length>0 && <RentalEvidence bookingId={booking.id} title="Renter response photos" actor={booking.renter.name}
              stage="RETURN_BORROWER" photos={booking.evidencePhotos.filter(p=>damage.replyIds.includes(p.id))}
              notes={null} checklist={null} submittedAt={damage.repliedAt}/>}
            {damage && <RentalEvidence bookingId={booking.id} title="Owner photos at receipt" actor={booking.owner.name}
              stage="INSPECTION_OWNER" photos={booking.evidencePhotos.filter(p=>damage.photos.includes(p.id))}
              notes={null} checklist={null} submittedAt={custody.receivedAt}/>}
            <RentalEvidence
              bookingId={booking.id}
              title="Owner return inspection"
              actor={booking.owner.name}
              stage="INSPECTION_OWNER"
              photos={booking.evidencePhotos.filter(p=>!damage?.photos.includes(p.id))}
              notes={booking.return?.inspectionNotes ?? null}
              checklist={booking.return?.inspectionChecklist}
              submittedAt={
                booking.return?.inspectedAt ??
                booking.return?.confirmedAt ??
                null
              }
              confirmation={
                booking.return?.inspectionAccepted === true
                  ? "Return accepted; rental completed."
                  : booking.return?.inspectionAccepted === false
                    ? damage?.disputeId ? "Problem reported in the damage claim." : "Problem found. Rental remains under inspection."
                    : booking.return?.conditionConfirmed
                      ? "Legacy return confirmed."
                      : undefined
              }
            />
            {booking.disputes.map((dispute, index) => (
              <div
                key={index}
                id={openDispute === index ? "active-booking-dispute" : undefined}
                tabIndex={openDispute === index ? -1 : undefined}
                className="rounded-xl bg-danger-surface p-4 text-sm text-danger"
              >
                <p className="font-semibold">
                  Dispute: {dispute.reason} · {dispute.status}
                </p>
                <p>{dispute.description}</p>
                <p>
                  {damage?.disputeId===dispute.id ? (damage.finding ? "Final Admin decision recorded." : damage.reviewable ? "Waiting for Admin review." : "Renter response period open.") :
                    dispute.status === "OPEN"
                    ? "Pending administrator review. Normal completion is blocked."
                    : `Resolved · ${dispute.finding ?? "Recorded decision"} · ${dispute.bookingOutcome ?? "See rental status"}`}
                </p>
                {dispute.id !== damage?.disputeId && dispute.finding === "NO_ACTIONABLE_ISSUE" && (
                  <p>Dispute dismissed. No trust points were deducted for this decision.</p>
                )}
                {trust?.deductions.filter(entry => entry.id === dispute.id).map(entry => (
                  <p key={entry.id} className="font-semibold">Your trust deduction for this dispute · −{entry.points} points</p>
                ))}
                {dispute.decisionSummary ? (
                  <p className="mt-2">
                    Administrator explanation: {dispute.decisionSummary}
                  </p>
                ) : null}
                {dispute.resolvedAt ? (
                  <p>{formatDate(dispute.resolvedAt)}</p>
                ) : null}
              </div>
            ))}
          </section>
          {booking.reviews.length ? (
            <section className="mt-6 space-y-3">
              <h2 className="section-title">Verified rental reviews</h2>
              {booking.reviews.map((review) => (
                <div key={review.id} className="rounded-xl border p-4">
                  <p>
                    {review.author.name}<TrustBadge tier={badges.get(review.authorId)} zh={zh} /> · {review.rating} / 5 ·{" "}
                    {formatDate(review.createdAt)}
                  </p>
                  <p className="whitespace-pre-wrap">
                    {review.comment || "No comment."}
                  </p>
                </div>
              ))}
            </section>
          ) : null}
          {booking.status === "COMPLETED" &&
          booking.handoff?.confirmedAt &&
          booking.handoff.conditionConfirmed &&
          booking.return?.confirmedAt &&
          booking.return.conditionConfirmed &&
          !booking.reviews.some(
            (review) => review.authorId === currentUser.id,
          ) ? (
            <VerifiedReviewForm bookingId={booking.id} />
          ) : null}
        </div>
      </div>
    </main>
  );
}
