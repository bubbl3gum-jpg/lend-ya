import "server-only";
import { memberTrustDisplay } from "@/lib/trust/member-scores";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// Match the owner track record without loading booking history or review comments.
export async function getOwnerReviewSummary(ownerId: number) {
  const { _avg, _count } = await prisma.verifiedReview.aggregate({
    where: {
      subjectId: ownerId,
      booking: {
        ownerId,
        status: "COMPLETED",
        handoff: { confirmedAt: { not: null }, conditionConfirmed: true },
        return: { confirmedAt: { not: null }, conditionConfirmed: true },
      },
    },
    _avg: { rating: true },
    _count: true,
  });
  return { rating: _avg.rating, count: _count };
}

// Only the signed-in member can receive the counts behind the displayed score.
export async function getOwnTrustProfile() {
  const user = await getCurrentUser();
  if (!user) return null;
  const record = await readTrustRecord(user.id);
  return record && { user, ...record };
}

export async function getTrustProfile(userId: number) {
  return (await readTrustRecord(userId))?.profile ?? null;
}

async function readTrustRecord(userId: number) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      createdAt: true,
      trustScore: true,
      confidenceIndicator: true,
    },
  });
  if (!user) return null;
  const bookingRows = await prisma.booking.findMany({
    where: { OR: [{ renterId: userId }, { ownerId: userId }] },
    select: {
      id: true,
      ownerId: true,
      renterId: true,
      status: true,
      startAt: true,
      endAt: true,
      handoff: {
        select: {
          timestamp: true,
          confirmedAt: true,
          conditionConfirmed: true,
        },
      },
      return: {
        select: {
          timestamp: true,
          confirmedAt: true,
          conditionConfirmed: true,
        },
      },
      disputes: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { status: true, resolvedAt: true },
      },
    },
  });
  const custody = await prisma.$queryRaw<{bookingId:number; pickupAt:Date|null; receivedAt:Date|null}[]>`
    SELECT c."bookingId",c."pickupAt",c."receivedAt" FROM "RentalCustody" c JOIN "Booking" b ON b.id=c."bookingId"
    WHERE b."ownerId"=${userId} OR b."renterId"=${userId}`;
  const byBooking = new Map(custody.map(row => [row.bookingId,row]));
  const bookings = bookingRows.map((b) => ({
    ...b,
    custody: byBooking.get(b.id),
    dispute: b.disputes[0] ?? null,
  }));
  const reviews = await prisma.verifiedReview.findMany({
    where: { subjectId: userId, booking: { status: "COMPLETED" } },
    select: { bookingId: true, rating: true },
  });
  const records = (role: "renter" | "owner") => {
    const own = bookings.filter((b) =>
      role === "renter" ? b.renterId === userId : b.ownerId === userId,
    );
    const completed = own.filter(
      (b) =>
        b.status === "COMPLETED" &&
        b.handoff?.confirmedAt &&
        b.handoff.conditionConfirmed &&
        b.return?.confirmedAt &&
        b.return.conditionConfirmed,
    );
    // Unconfirmed submissions never count as evidence. Pending disputes are withheld.
    const eligible = own.filter(
      (b) =>
        b.status !== "DISPUTED" &&
        (!b.dispute ||
          (b.dispute.status === "RESOLVED" && b.dispute.resolvedAt)),
    );
    const handoffs = eligible.filter(
      (b) => b.handoff?.confirmedAt && b.handoff.conditionConfirmed,
    );
    const returns = eligible.filter(
      (b) => b.return?.confirmedAt && b.return.conditionConfirmed,
    );
    const timed = eligible.flatMap(b => {
      const at = role === "renter" ? b.custody?.receivedAt : b.custody?.pickupAt;
      return at ? [at <= (role === "renter" ? b.endAt : b.startAt)] : [];
    });
    const onTime = timed.filter(Boolean).length;
    const roleReviews = reviews.filter((r) =>
      completed.some((b) => b.id === r.bookingId),
    );
    return {
      completedBookings: completed.length,
      cancelledBookings: own.filter((b) => b.status === "CANCELLED").length,
      handoffConfirmedCount: handoffs.length,
      conditionConfirmedCount: returns.length,
      onTimeCount: onTime,
      timedCount: timed.length,
      onTimeRate: timed.length
        ? Math.round((onTime / timed.length) * 100)
        : null,
      listingAccuracyRate: null,
      resolvedConcerns: own.filter(
        (b) => b.dispute?.status === "RESOLVED" && b.dispute.resolvedAt,
      ).length,
      reviewCount: roleReviews.length,
      reviewRating: roleReviews.length
        ? roleReviews.reduce((sum, r) => sum + r.rating, 0) / roleReviews.length
        : null,
    };
  };
  const received = await prisma.verifiedReview.findMany({
    where: { subjectId: userId, booking: { status: "COMPLETED" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
    select: {
      id: true,
      rating: true,
      comment: true,
      createdAt: true,
      author: { select: { id: true, name: true } },
    },
  });
  const ids = [...new Set([userId, ...received.map(r => r.author.id)])];
  const { scores, badges } = await memberTrustDisplay(ids);
  const scoring = scores.get(userId) ?? null;
  const renterStats = records("renter"),
    ownerStats = records("owner");
  const profile = {
    ...user,
    badge: badges.get(userId),
    trustScore: scoring?.score ?? user.trustScore,
    calculatedScore: scoring !== null,
    receivedReviews: received.map((r) => ({
      ...r,
      authorBadge: badges.get(r.author.id),
      createdAt: r.createdAt.toISOString(),
    })),
    memberSince: user.createdAt.toISOString(),
    createdAt: undefined,
    renterStats,
    ownerStats,
    completedBookings:
      renterStats.completedBookings + ownerStats.completedBookings,
  };
  return { profile, scoring };
}
export type TrustProfileData = NonNullable<
  Awaited<ReturnType<typeof getTrustProfile>>
>;
