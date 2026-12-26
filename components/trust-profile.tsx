"use client";
import { TrustBadge } from "@/components/trust-badge";
import Link from "next/link";
import { formatRentalTime } from "@/lib/booking-time";
import { useState, type ReactNode } from "react";
import type { TrustProfileData } from "@/lib/trust-profile";

export function TrustProfile({
  profile,
  qualifyingRentals,
  initialRole = "renter",
  children,
}: {
  profile: TrustProfileData;
  qualifyingRentals?: number;
  children?: ReactNode;
  initialRole?: "renter" | "owner";
}) {
  const [role, setRole] = useState(initialRole);
  const stats = role === "renter" ? profile.renterStats : profile.ownerStats;
  return (
    <div className="space-y-6">
      <div className="context-grid">
        <header className="task-panel">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="page-title wrap-anywhere">{profile.name}</h1>
            <TrustBadge tier={profile.badge} />
          </div>
          <p className="mt-2">Member since {profile.memberSince.slice(0, 10)}</p>
        </header>
        <section className="rounded-2xl border bg-wash p-6">
          <h2 className="text-xl font-semibold">Lend Ya trust record</h2>
          <p className="my-2 text-3xl">
            {profile.trustScore === null
              ? "Score pending"
              : `${profile.trustScore} / 100`}
          </p>
          <p>
            {profile.completedBookings} completed {profile.completedBookings === 1 ? "booking" : "bookings"}
          </p>
          {qualifyingRentals !== undefined && (
            <p className="font-semibold">
              {qualifyingRentals} qualified for trust points
            </p>
          )}
          <p className="mt-2 text-sm text-muted">
            Confidence · {profile.confidenceIndicator ?? "Not assessed"}
          </p>
          <p className="mt-2 text-sm">
            {profile.calculatedScore
              ? "This score reflects rental activity."
              : "These records show confirmed rentals. A weighted score is unavailable."}
          </p>
        </section>
      </div>
      {children}
      <div role="tablist" aria-label="Track record" className="flex gap-3">
        {(["renter", "owner"] as const).map((r) => (
          <button
            key={r}
            id={`tab-${r}`}
            role="tab"
            aria-selected={role === r}
            aria-controls="track-record"
            onClick={() => setRole(r)}
            className={`rounded-xl px-4 py-3 ${role === r ? "bg-action text-white" : "bg-wash"}`}
          >
            {r === "renter" ? "Renter track record" : "Owner track record"}
          </button>
        ))}
      </div>
      <section
        id="track-record"
        role="tabpanel"
        aria-labelledby={`tab-${role}`}
        className="grid gap-4 sm:grid-cols-3"
      >
        {[
          ["Completed bookings", stats.completedBookings],
          ["Canceled bookings (context only)", stats.cancelledBookings],
          [
            role === "renter" ? "On-time returns" : "On-time handoffs",
            stats.onTimeRate === null
              ? "No confirmed evidence"
              : `${stats.onTimeRate}% (${stats.onTimeCount}/${stats.timedCount})`,
          ],
          ["Confirmed condition checks", stats.conditionConfirmedCount],
          [
            "Verified review rating",
            stats.reviewRating === null
              ? "No verified reviews"
              : `${stats.reviewRating.toFixed(1)} / 5 · ${stats.reviewCount} reviews`,
          ],
          ["Listing accuracy", "Not yet assessed"],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border bg-surface p-5">
            <p className="text-sm text-muted">{label}</p>
            <p className="mt-2 text-xl font-semibold">{value}</p>
          </div>
        ))}
      </section>
      <section className="rounded-2xl border p-6">
        <h2 className="text-xl font-semibold">Trust indicators</h2>
        <ul className="mt-3 space-y-2">
          <li>{stats.handoffConfirmedCount} bilateral handoff confirmations</li>
          <li>
            {stats.conditionConfirmedCount} inspected and confirmed returns
          </li>
          <li>
            {stats.resolvedConcerns} resolved concerns · resolution alone does
            not assign fault
          </li>
        </ul>
        <p className="mt-3 text-sm text-muted">
          On-time rates compare confirmed pickup and return times with the agreed
          schedule. Open disputes and missing times are excluded.
        </p>
      </section>
      <section className="rounded-2xl border p-6">
        <h2 className="text-xl font-semibold">
          Received verified reviews · latest 50
        </h2>
        {profile.receivedReviews.length ? (
          <ul className="mt-3 space-y-4">
            {profile.receivedReviews.map((review) => (
              <li key={review.id} className="min-w-0 break-words">
                <p>
                  <Link
                    className="underline"
                    href={`/profile/${review.author.id}`}
                  >
                    {review.author.name}
                  </Link>
                  <TrustBadge tier={review.authorBadge} />{" "}
                  · {review.rating} / 5 · {formatRentalTime(review.createdAt)}
                </p>
                <p className="mt-1 whitespace-pre-wrap">
                  {review.comment || "No comment."}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm">No received verified reviews.</p>
        )}
      </section>
    </div>
  );
}
