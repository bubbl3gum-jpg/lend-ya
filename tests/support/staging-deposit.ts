import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { trustDeposit } from "../../lib/trust/deposit";
import { checkRentalDeposit, readWallet, recordGrant } from "../../lib/wallet/ledger";

// Synthetic scores at request time, real restricted-role holds and releases.
export async function exerciseTrustDeposit(db: PrismaClient) {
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
  assert.equal((await recordGrant(db, token, admin, {
    userId: renterId, amount: "450.05", requestId: randomUUID(), reason: "Discounted deposit only",
  }))?.outcome, "created");
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const listing = await db.listing.create({ data: {
    ownerId, title: "Deposit fixture", description: "Synthetic fixture", category: "Camping",
    price: "300.00", deposit: "500.05", condition: "Good", status: "ACTIVE",
    supportedStations: { create: [{ stationId: meetingStationId }] },
    media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
  } });
  const day = 86_400_000;
  const request = (score: number, offset: number) => db.$transaction(async tx => {
    const startAt = new Date(Date.now() + offset * day);
    const booking = await tx.booking.create({ data: {
      listingId: listing.id, ownerId, renterId, meetingStationId, startAt, endAt: new Date(+startAt + day),
      status: "PENDING", dailyPrice: listing.price, totalPrice: listing.price,
      deposit: trustDeposit(listing.deposit, score),
    } });
    await activateNewBooking(tx, booking);
    return booking;
  });
  const earlier = await request(89, 1);
  const discounted = await request(90, 3);
  assert.equal(earlier.deposit?.toFixed(2), "500.05");
  assert.equal(discounted.deposit?.toFixed(2), "450.05");
  await db.listing.update({ where: { id: listing.id }, data: { deposit: "600.00" } });
  const accept = (id: number) => db.$transaction(async tx => {
    await checkRentalDeposit(tx, id, renterId);
    await tx.booking.update({ where: { id }, data: { status: "CONFIRMED" } });
  });
  await assert.rejects(accept(earlier.id), /WALLET_DEPOSIT/);
  await accept(discounted.id);
  const held = await readWallet(db, renterId, false);
  assert.equal(held.available, "0.00");
  assert.equal(held.held, "450.05");
  await db.booking.update({ where: { id: discounted.id }, data: {
    status: "CANCELLED", cancelledBy: renterId, cancelledAt: new Date(),
  } });
  const released = await readWallet(db, renterId, false);
  assert.equal(released.available, "450.05");
  assert.equal(released.held, undefined);
  assert.deepEqual(released.entries.filter(e => e.kind === "DEPOSIT_RELEASE").map(e => e.amount), ["450.05"]);
}
