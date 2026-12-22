import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma } from "@prisma/client";
import { readReturnIncident } from "../lib/return-policy/report";

const start = new Date("2026-12-21T10:00:00.000Z");
const due = new Date("2026-12-22T10:00:00.000Z");
const escalated = new Date("2026-12-23T10:00:00.000Z");
const secret = "private-reader@example.test";
const photo = "00000000-0000-0000-0000-000000000001";
const booking = {
  ownerId: 1, renterId: 2, renterName: "林小明", listingId: 3, meetingStationId: 4, category: "Camping & Outdoors",
  dailyPrice: "300.00", deposit: "500.00", startAt: start, pickupAt: start,
  pickupProvenance: "TEST_LOCATION", original_due_at: due, due_at: due, renter_at: null,
  owner_at: due, escalated_at: escalated, resolved_at: null,
  notes: secret, email: secret, phone: secret, name: secret, latitude: 99.23456,
};
function fixture(row: typeof booking | null) {
  const queries: string[] = [];
  const db = {
    $queryRaw: (strings: TemplateStringsArray) => {
      queries.push(strings.join("?"));
      if (queries.length === 1) return row ? [row] : [];
      return [
        { kind: "REPORT", actor_id: 1, at: due, appointment: null, note: secret },
        { kind: "PROPOSE", actor_id: 2, at: start, appointment: due },
        { kind: secret, actor_id: 2, at: due, appointment: null },
      ];
    },
    bookingEvidencePhoto: {
      findMany: (args: Prisma.BookingEvidencePhotoFindManyArgs) => {
        assert.deepEqual(args.select, { id: true, createdAt: true, stage: true });
        assert.deepEqual(args.where, {
          bookingId: 7, createdAt: { lte: escalated }, OR: [
            { uploaderId: 1, stage: "HANDOFF_OWNER" },
            { uploaderId: 2, stage: "HANDOFF_BORROWER" },
          ],
        });
        return [photo, secret].map(id => ({ id, createdAt: start, stage: "HANDOFF_OWNER", data: secret }));
      },
    },
    chatMessage: {
      findMany: (args: Prisma.ChatMessageFindManyArgs) => {
        assert.deepEqual(args.select, { senderId: true, createdAt: true });
        assert.deepEqual(args.where, {
          bookingId: 7, senderId: { in: [1, 2] }, createdAt: { gte: start, lte: escalated },
          status: { in: ["ALLOWED", "FLAGGED"] }, deliverySequence: { not: null },
          conversation: { listingId: 3, ownerId: 1, borrowerId: 2, participants: { some: { userId: 1 } } },
        });
        return [{ createdAt: due, senderId: 1, body: secret }];
      },
    },
  };
  return { db: db as unknown as Prisma.TransactionClient, queries };
}

test("return report stops before any evidence or contact reads for missing escalation or another viewer", async () => {
  for (const viewer of [1, 2, 3]) {
    const { db, queries } = fixture(viewer === 1 ? null : booking);
    assert.equal(await readReturnIncident(db, 7, viewer), null);
    assert.equal(queries.length, 1);
    assert.match(queries[0], /b\."ownerId" = \?/);
    assert.match(queries[0], /p.incident = 'RENTER_SILENCE' AND p.escalated_at IS NOT NULL/);
  }
});

test("owner report has neutral timing, pickup references and visible contact timestamps without free text", async () => {
  const old = process.env.CHAT_ENABLED;
  try {
    process.env.CHAT_ENABLED = "true";
    const { db, queries } = fixture(booking);
    const report = await readReturnIncident(db, 7, 1);
    assert.ok(report);
    for (const value of [
      "RET-7-", "Booking #7", "Renter account #2", "Public profile name  林小明", "Camping & Outdoors", "test location",
      "First eligible owner arrival  " + due.toISOString(), "First eligible renter arrival  none recorded",
      "Escalation  " + escalated.toISOString(), photo, "Owner reported a missed meeting",
      "Renter proposed a return time for " + due.toISOString(), "Owner message", "does not establish fault or theft", "/customer-service",
    ]) assert.ok(report.includes(value), value);
    assert.ok(!report.includes(secret));
    assert.ok(!report.includes("99.23456"));
    assert.doesNotMatch(queries.join(" "), /SELECT \*|statement|latitude|longitude|email|phone|note|token/i);

    process.env.CHAT_ENABLED = "false";
    const restricted = fixture({ ...booking, category: secret, renterName: secret, pickupProvenance: secret });
    const privateReport = await readReturnIncident(restricted.db, 7, 1);
    assert.ok(privateReport && !privateReport.includes(secret));
    assert.doesNotMatch(privateReport, /Owner message/);
  } finally {
    if (old === undefined) delete process.env.CHAT_ENABLED;
    else process.env.CHAT_ENABLED = old;
  }
});
