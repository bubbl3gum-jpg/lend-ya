import type { BookingStatus, Prisma } from "@prisma/client";
import { bookingGroups } from "../../lib/booking-navigation";

const historyStatuses = (Object.keys(bookingGroups) as BookingStatus[]).filter(
  status => bookingGroups[status] === "history",
);
const history = { status: { in: historyStatuses } };
const pageSize = 10;
export const newestFirst: Prisma.BookingOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];
export type HistoryQuery = { lending?: string | string[]; borrowing?: string | string[] };

function historyPage(input: string | string[] | undefined, total: number) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  const page = typeof input === "string" && /^[1-9]\d{0,8}$/.test(input) && Number(input) <= last
    ? Number(input) : 1;
  return { total, page, last };
}

export function historyPages(query: HistoryQuery, lending: number, borrowing: number) {
  return {
    owner: historyPage(query.lending, lending),
    borrower: historyPage(query.borrowing, borrowing),
  };
}

export type HistoryPages = ReturnType<typeof historyPages>;

export function historyHref(pages: HistoryPages, role: keyof HistoryPages, page: number) {
  const params = new URLSearchParams();
  const lending = role === "owner" ? page : pages.owner.page;
  const borrowing = role === "borrower" ? page : pages.borrower.page;
  if (lending > 1) params.set("lending", String(lending));
  if (borrowing > 1) params.set("borrowing", String(borrowing));
  return `/dashboard${params.size ? "?" + params : ""}#${role}-history`;
}

// Only page closed rentals. Keep all active obligations visible and scope the
// final read to this participant even when a history page selects specific IDs.
export async function bookingWindow(db: Prisma.TransactionClient, userId: number, query: HistoryQuery) {
  const { _count } = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { _count: { select: {
      bookingsAsOwner: { where: history },
      bookingsAsRenter: { where: history },
    } } },
  });
  const pages = historyPages(query, _count.bookingsAsOwner, _count.bookingsAsRenter);
  const where: Prisma.BookingWhereInput = { OR: [{ ownerId: userId }, { renterId: userId }] };
  if (pages.owner.last > 1 || pages.borrower.last > 1) {
    const ids: number[] = [];
    for (const role of ["owner", "borrower"] as const) {
      if (!pages[role].total) continue;
      const rows = await db.booking.findMany({
        where: { ...history, ...(role === "owner" ? { ownerId: userId } : { renterId: userId }) },
        orderBy: newestFirst,
        skip: (pages[role].page - 1) * pageSize,
        take: pageSize,
        select: { id: true },
      });
      ids.push(...rows.map(row => row.id));
    }
    where.AND = { OR: [{ status: { notIn: historyStatuses } }, { id: { in: ids } }] };
  }
  return { where, pages };
}
