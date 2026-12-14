// Owned database fixture for time-window and populated-upgrade tests. No application writer imports it.
import { randomUUID } from "node:crypto";
import type { Client } from "pg";

export async function historicalMeetupProof(
  db: Client, booking: number, owner: number, renter: number,
  purpose: "PICKUP" | "RETURN", completedAt: Date, location: "LOCATION" | "TEST_LOCATION" = "LOCATION",
) {
  // Match the app's test-location check-in representation: a shared generation
  // and two UNAVAILABLE checks, never two real MRT verifications.
  const testLocation = location === "TEST_LOCATION";
  const policy = testLocation ? randomUUID().replaceAll("-", "") : "mrt-location-pilot-1";
  const before = (milliseconds: number) => new Date(completedAt.getTime() - milliseconds);
  const checks: number[] = [];
  for (const [actor, role] of [[owner, "OWNER"], [renter, "BORROWER"]] as const) {
    const check = await db.query(`INSERT INTO "MeetupCheckIn"
      ("bookingId","userId",purpose,role,outcome,reason,"policyVersion","requestKey","requestHash","createdAt","expiresAt")
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,repeat('a',64),$9,$10) RETURNING id`,
      [booking, actor, purpose, role, testLocation ? "UNAVAILABLE" : "VERIFIED", location,
        policy, randomUUID(), before(5000), before(-60000)]);
    checks.push(check.rows[0].id);
  }
  const challenge = randomUUID();
  const [issuer, verifier] = purpose === "PICKUP" ? [owner,renter] : [renter,owner];
  await db.query(`INSERT INTO "MeetupChallenge"
    (id,"bookingId",purpose,"issuerId","issueKey","verifierId","bookingState","bookingVersion","bookingUpdatedAt",
     "ownerCheckId","borrowerCheckId","tokenHash","codeHash","createdAt","expiresAt","consumedAt","confirmationExpiresAt",
     "verificationKey","verificationHash","completedAt","completionHash")
    VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9,$10,repeat('a',64),repeat('b',64),$8,$11,$12,$13,$14,repeat('c',64),$15,repeat('d',64))`,
    [challenge,booking,purpose,issuer,randomUUID(),verifier,purpose === "PICKUP" ? "HANDOFF_PENDING" : "RETURN_PENDING",
      before(4000),...checks,before(-50000),before(2000),before(-60000),randomUUID(),completedAt]);
  for (const [kind, actor, time] of [["CHALLENGE_ISSUED",issuer,before(4000)],["CHALLENGE_VERIFIED",verifier,before(2000)],["PHYSICAL_RECEIPT_ACK",verifier,completedAt]] as const) {
    await db.query(`INSERT INTO "MeetupEvent"("bookingId","actorId",purpose,kind,"challengeId","createdAt") VALUES($1,$2,$3,$4,$5,$6)`,
      [booking,actor,purpose,kind,challenge,time]);
  }
  return challenge;
}
