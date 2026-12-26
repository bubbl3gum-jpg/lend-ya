import assert from "node:assert/strict";
import { resolveReport } from "../../lib/admin/mutations";
import { prisma } from "../../lib/prisma";
import { stagingDatabase, stagingRole } from "../../lib/staging-workspace";
import { readWallet } from "../../lib/wallet/ledger";

// Called from the disposable staging cluster test with its synthetic booking.
async function exerciseRemoval() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.username, stagingRole);
  assert.equal(url.pathname, "/" + stagingDatabase);
  const accepted = await prisma.booking.findUniqueOrThrow({ where: { id: Number(process.argv[2]) } });
  const { listingId, ownerId, renterId, meetingStationId } = accepted;
  const { id: adminId } = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const where = { id: listingId };
  const listing = await prisma.listing.update({
    where, data: { adminRestricted: false, deposit: 50 },
  });
  const wallet = () => readWallet(prisma, renterId, false);
  const before = await wallet();
  const pending = await prisma.booking.create({ data: {
    listingId, ownerId, renterId, meetingStationId, dailyPrice: 300, totalPrice: 12.5,
    startAt: accepted.endAt, endAt: new Date(+accepted.endAt + 3_600_000), deposit: 50,
  } });
  assert.equal((await wallet()).held, "50.00");
  const report = await prisma.listingReport.create({ data: {
    listingId, reporterId: renterId, reason: "Prohibited item",
  } });
  await resolveReport(String(report.id), adminId, {
    decision: "REMOVE", reason: "Confirmed prohibited item",
    expectedUpdatedAt: listing.updatedAt.toISOString(),
  });
  const notices = await prisma.listingNotice.findMany({
    where: { incident: { ownerId, listingId } }, orderBy: { id: "asc" },
    include: { incident: true },
  });
  assert.deepEqual(notices.map(n => n.kind), ["OPEN", "REMOVED"]);
  assert.equal(notices[0].superseded, true);
  assert.equal(notices[0].acknowledgedAt, null, "a decision must not record owner acknowledgement");
  assert.equal(notices[1].incident.violationNumber, 1);
  assert.equal((await wallet()).available, before.available);
  assert.equal((await wallet()).held, before.held);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: pending.id } })).status, "CANCELLED");
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: accepted.id } })).status, "CONFIRMED");
  for (const data of [{ removedAt: null }, { status: "ACTIVE" as const }, { adminRestricted: false }]) {
    await assert.rejects(prisma.listing.update({ where, data }), /Removed listings must stay inactive and restricted/);
  }
}

exerciseRemoval().finally(() => prisma.$disconnect());
