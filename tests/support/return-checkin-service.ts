// Spawned from the restricted, disposable database suite. The samples are synthetic.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { checkIn, status, requireStageArrivals } from "../../lib/meetup/service";
import { stationCoordinates } from "../../lib/meetup/location";
import { prisma } from "../../lib/prisma";
import { disposableDatabaseUrl } from "../../lib/disposable-database-url";
import { stagingDatabase, stagingRole } from "../../lib/staging-workspace";

async function exercise() {
  const url = disposableDatabaseUrl(process.env.DATABASE_URL);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/" + stagingDatabase);
  assert.equal(url.username, stagingRole);
  const [early, open] = process.argv.slice(2).map(Number);
  const { renterId, ownerId, meetingStation } = await prisma.booking.findUniqueOrThrow({
    where: { id: open }, include: { meetingStation: true },
  });
  const station = stationCoordinates.find(s => s.id === meetingStation.canonicalId);
  assert.ok(station?.latitude && station.longitude);
  const sample = () => ({
    purpose: "RETURN", mode: "location", appointmentRevision: 0, requestKey: randomUUID(),
    latitude: station.latitude, longitude: station.longitude, accuracy: 5, timestamp: Date.now(),
  });
  const snapshot = async (id: number, userId: number) => {
    const s = await status(id, userId);
    assert.ok(s.enabled && "returnPolicy" in s && s.returnPolicy);
    assert.equal(s.physicalStage, "IN_USE");
    assert.equal(s.returnPolicy.received, false);
    return s.returnPolicy;
  };
  assert.equal((await snapshot(early, ownerId)).canCheckIn, false);
  await assert.rejects(checkIn(early, ownerId, sample()), { status: 409 });
  await assert.rejects(checkIn(open, renterId, { ...sample(), appointmentRevision: 9 }), { status: 409 });
  const failed = await checkIn(open, renterId, { ...sample(), latitude: 0 });
  assert.equal(failed.checkIn?.outcome, "OUTSIDE");
  assert.equal((await snapshot(open, ownerId)).renterAt, null);
  const first = sample();
  assert.equal((await checkIn(open, renterId, first)).checkIn?.outcome, "VERIFIED");
  const { renterAt, ownerAt } = await snapshot(open, ownerId);
  assert.ok(renterAt);
  assert.equal(ownerAt, null);
  assert.equal((await checkIn(open, renterId, first)).replayed, true);
  await assert.rejects(prisma.$transaction(tx => requireStageArrivals(tx, open, "RETURN")), { status: 409 });
  const results = await Promise.all([checkIn(open, ownerId, sample()), checkIn(open, renterId, sample())]);
  assert.ok(results.every(r => r.checkIn?.outcome === "VERIFIED"));
  const both = await snapshot(open, renterId);
  assert.equal(both.renterAt, renterAt);
  assert.ok(both.ownerAt && both.ownerPresent && both.renterPresent);
  await prisma.$transaction(tx => requireStageArrivals(tx, open, "RETURN"));
}

exercise().finally(() => prisma.$disconnect());
