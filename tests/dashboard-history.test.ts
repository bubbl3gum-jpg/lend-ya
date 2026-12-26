import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { bookingWindow, historyHref, historyPages } from "../app/dashboard/history";

test("history pages keep the other role and link to the requested section", () => {
  const pages = historyPages({ lending: "2", borrowing: "3" }, 11, 30);
  assert.deepEqual(pages.owner, { page: 2, total: 11, last: 2 });
  assert.deepEqual(pages.borrower, { page: 3, total: 30, last: 3 });
  assert.equal(historyHref(pages, "owner", 1), "/dashboard?borrowing=3#owner-history");
  assert.equal(historyHref(pages, "borrower", 2), "/dashboard?lending=2&borrowing=2#borrower-history");
  assert.equal(historyHref(historyPages({}, 11, 0), "owner", 1), "/dashboard#owner-history");
});

test("invalid or stale page links fall back to the latest rentals", () => {
  for (const input of [undefined, ["2", "3"], "-1", "0", "1.5", "3", "2e0", "2x", "2147483648"]) {
    const pages = historyPages({ lending: input, borrowing: input }, 20, 0);
    assert.equal(pages.owner.page, 1);
    assert.deepEqual(pages.borrower, { page: 1, last: 1, total: 0 });
  }
});

test("only closed bookings are paged and the final query remains participant-scoped", async () => {
  const calls: Prisma.BookingFindManyArgs[] = [];
  const db = {
    user: { findUniqueOrThrow: async () => ({ _count: { bookingsAsOwner: 12, bookingsAsRenter: 1 } }) },
    booking: { findMany: async (args: Prisma.BookingFindManyArgs) => {
      calls.push(args);
      return calls.length === 1 ? [{ id: 2 }, { id: 1 }] : [{ id: 42 }];
    } },
  } as unknown as Prisma.TransactionClient;
  const { where } = await bookingWindow(db, 9, { lending: "2" });
  const closed = ["COMPLETED", "CANCELLED", "ADMIN_CLOSED"];
  const slice = { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 10, select: { id: true } };
  assert.deepEqual(calls, [
    { ...slice, skip: 10, where: { status: { in: closed }, ownerId: 9 } },
    { ...slice, skip: 0, where: { status: { in: closed }, renterId: 9 } },
  ]);
  assert.deepEqual(where, {
    OR: [{ ownerId: 9 }, { renterId: 9 }],
    AND: { OR: [{ status: { notIn: closed } }, { id: { in: [2, 1, 42] } }] },
  });
});

test("small histories avoid extra history ID lookups", async () => {
  const db = {
    user: { findUniqueOrThrow: async () => ({ _count: { bookingsAsOwner: 10, bookingsAsRenter: 9 } }) },
  } as unknown as Prisma.TransactionClient;
  const { where } = await bookingWindow(db, 9, {});
  assert.deepEqual(where, { OR: [{ ownerId: 9 }, { renterId: 9 }] });
});
