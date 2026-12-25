import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { insufficientCredits } from "./staging-wallet";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { trustDeposit } from "../../lib/trust/deposit";
import { checkRentalDeposit, readWallet, recordGrant } from "../../lib/wallet/ledger";

// Synthetic scores at request time, real restricted-role holds and releases.
export async function exerciseTrustDeposit(db: PrismaClient, clusterOwner: Client) {
  const member = (name: string) => db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } });
  const { id: ownerId } = await member("deposit-owner");
  const { id: renterId } = await member("deposit-renter");
  const { id: admin } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const token = randomUUID();
  await db.authSession.create({ data: {
    userId: admin, tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 3_600_000),
  } });
  const fund = async (amount: string) => {
    assert.equal((await recordGrant(db, token, admin, {
      userId: renterId, amount, requestId: randomUUID(), reason: "Request funding",
    }))?.outcome, "created");
  };
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const item = (price: string, deposit: string) => db.listing.create({ data: {
    ownerId, title: "Deposit fixture", description: "Synthetic fixture", category: "Camping",
    price, deposit, condition: "Good", status: "ACTIVE",
    supportedStations: { create: [{ stationId: meetingStationId }] },
    media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
  } });
  const day = 86_400_000;
  const request = (listing: Awaited<ReturnType<typeof item>>, days: number, score = 80) => db.$transaction(async tx => {
    const startAt = new Date(Date.now() + day);
    const booking = await tx.booking.create({ data: {
      listingId: listing.id, ownerId, renterId, meetingStationId, startAt, endAt: new Date(+startAt + days * day),
      status: "PENDING", dailyPrice: listing.price, totalPrice: listing.price.mul(days),
      deposit: trustDeposit(listing.deposit, score),
    } });
    await activateNewBooking(tx, booking);
    return booking;
  });

  // 200 deposit + two days at 15. One cent short cannot create a request.
  const first = await item("15.00", "200.00");
  const second = await item("15.00", "200.00");
  await fund("229.99");
  await assert.rejects(request(first, 2), insufficientCredits);
  assert.equal(await db.booking.count({ where: { renterId } }), 0);
  await fund("0.01");
  for (const [listing, cancelledBy] of [[first, ownerId], [second, renterId]] as const) {
    const pending = await request(listing, 2);
    const wallet = await readWallet(db, renterId, false);
    assert.equal(wallet.available, "30.00");
    assert.equal(wallet.held, "200.00");
    assert.equal((await readWallet(db, ownerId, false)).available, "0.00");
    await assert.rejects(request(listing === first ? second : first, 2), insufficientCredits);
    assert.deepEqual(await readWallet(db, renterId, false), wallet);

    // Both an owner rejection and a renter cancellation release the pending hold once.
    const cancel = () => db.booking.updateMany({
      where: { id: pending.id, status: "PENDING" },
      data: { status: "CANCELLED", cancelledBy, cancelledAt: new Date() },
    });
    assert.equal((await cancel()).count, 1);
    assert.equal((await cancel()).count, 0);
    const released = await readWallet(db, renterId, false);
    assert.equal(released.available, "230.00");
    assert.equal(released.held, undefined);
    assert.deepEqual(released.entries.filter(e => e.kind !== "GRANT" && e.bookingId === pending.id)
      .map(e => [e.kind, e.amount]).sort(), [["DEPOSIT_HOLD", "-200.00"], ["DEPOSIT_RELEASE", "200.00"]]);
  }

  const accept = (id: number) => db.$transaction(async tx => {
    await checkRentalDeposit(tx, id, renterId);
    await tx.booking.update({ where: { id }, data: { status: "CONFIRMED" } });
  });
  // Simulate a pre-release pending request on this disposable cluster. The
  // restricted app role cannot remove requested_at; the cluster owner can.
  const legacy = await request(first, 2);
  await clusterOwner.query("UPDATE manual_panel.rental_terms SET requested_at=NULL WHERE booking_id=$1", [legacy.id]);
  assert.equal((await readWallet(db, renterId, false)).available, "230.00");
  const blocker = await request(second, 2);
  await assert.rejects(accept(legacy.id), /WALLET_DEPOSIT/);
  await db.booking.update({ where: { id: blocker.id }, data: {
    status: "CANCELLED", cancelledBy: ownerId, cancelledAt: new Date(),
  } });
  await accept(legacy.id);
  const accepted = await readWallet(db, renterId, false);
  assert.equal(accepted.available, "30.00");
  assert.equal(accepted.held, "200.00");
  await db.booking.update({ where: { id: legacy.id }, data: {
    status: "CANCELLED", cancelledBy: renterId, cancelledAt: new Date(),
  } });
  assert.equal((await readWallet(db, renterId, false)).available, "230.00");

  // At 750.05 only the discounted request is affordable. The deposit snapshot
  // survives a later listing edit and acceptance doesn't reserve it again.
  await fund("520.05");
  const listing = await item("300.00", "500.05");
  await assert.rejects(request(listing, 1, 89), insufficientCredits);
  const discounted = await request(listing, 1, 90);
  assert.equal(discounted.deposit?.toFixed(2), "450.05");
  const beforeAcceptance = await readWallet(db, renterId, false);
  assert.equal(beforeAcceptance.held, "450.05");
  assert.equal(beforeAcceptance.available, "300.00");
  await db.listing.update({ where: { id: listing.id }, data: { deposit: "600.00" } });
  await accept(discounted.id);
  assert.deepEqual(await readWallet(db, renterId, false), beforeAcceptance);
  await db.booking.update({ where: { id: discounted.id }, data: {
    status: "CANCELLED", cancelledBy: renterId, cancelledAt: new Date(),
  } });
  const released = await readWallet(db, renterId, false);
  assert.equal(released.available, "750.05");
  assert.equal(released.held, undefined);
  assert.deepEqual(released.entries.filter(e => e.kind === "DEPOSIT_RELEASE" && e.bookingId === discounted.id).map(e => e.amount), ["450.05"]);
}
