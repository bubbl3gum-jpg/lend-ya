import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminRecordLink, AdminTitle, adminDate } from "@/components/admin/ui";
import { RentalBills } from "@/components/admin/rental-bills";
import { WalletGrant } from "@/components/admin/wallet-grant";
import { requireAdminPage } from "@/lib/admin/auth";
import type { SearchParams } from "@/lib/admin/query";
import { parsePathId } from "@/lib/api-validation";
import { adminRentalBills, walletDesk, walletEnabled } from "@/lib/wallet/service";
import { formatCredits } from "@/lib/wallet/types";

export default async function AdminWalletPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireAdminPage();
  if (!(await walletEnabled())) notFound();

  const { q, userId } = await searchParams;
  const search = typeof q === "string" ? q.trim() : "";
  const id = typeof userId === "string" ? parsePathId(userId) : null;
  if (Array.isArray(q) || search.length > 254 || (userId !== undefined && !id)) notFound();

  const [{ accounts, selected, wallet }, bills] = await Promise.all([
    walletDesk(search, id),
    !id && !search ? adminRentalBills() : null,
  ]);
  if (!id) {
    return (
      <>
        <AdminTitle
          title="Member wallets"
          description="Review completed rentals or choose a member to grant credits. All credits are simulated and have no cash value."
        />
        {bills && <RentalBills bills={bills} />}
        <section className="surface" id="members">
          <form action="/admin/wallet" method="get" role="search">
            <label htmlFor="wallet-search" className="font-semibold">Find a member</label>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <input
                id="wallet-search"
                type="search"
                name="q"
                placeholder="Name, email or member ID"
                key={search}
                defaultValue={search}
                maxLength={254}
                className="min-h-12 min-w-0 flex-[1_1_16rem] rounded-xl border border-line px-4"
              />
              <button className="action-primary">Search</button>
              {search && <Link href="/admin/wallet" className="p-2 text-brand underline">Clear</Link>}
            </div>
          </form>
          {accounts.length === 50 && (
            <p className="mt-4 text-sm text-muted">
              Showing the 50 newest matches. Refine your search or enter a member ID to find an older account.
            </p>
          )}
          {accounts.length ? (
            <ul aria-label="Member results" className="mt-6 divide-y divide-line border-t border-line">
              {accounts.map((account) => (
                <li key={account.id}>
                  <Link
                    href={`/admin/wallet?userId=${account.id}`}
                    prefetch={false}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-2 py-4 hover:bg-wash"
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <strong>{account.name}</strong> <span className="text-sm text-muted">#{account.id}</span>
                      <span className="block text-sm text-muted">{account.email}</span>
                    </span>
                    <span className="text-sm font-semibold text-brand">
                      {account.accountStatus !== "ACTIVE" && <span className="mr-3 text-caution">View only</span>}
                      Open wallet <span aria-hidden="true">→</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-6 text-muted">
              {search ? "No matching members. Try another name, email or member ID." : "No member accounts yet."}
            </p>
          )}
        </section>
      </>
    );
  }

  if (!selected || selected.id !== id) notFound();
  if (!wallet) throw new Error("Member wallet unavailable.");
  return (
    <div className="task-stack [overflow-wrap:anywhere]">
      <Link href="/admin/wallet" className="justify-self-start text-sm text-brand underline">← All member wallets</Link>
      <header>
        <h1 className="page-title">{selected.name}</h1>
        <p className="mt-2 text-muted">
          <AdminRecordLink kind="users" id={id}>Member #{id}</AdminRecordLink> · {selected.email}
        </p>
      </header>
      <div className="context-grid">
        <aside className="context-panel md:col-start-2 md:row-start-1">
          <h2 className="font-medium">Available balance</h2>
          <p className="my-2 text-brand">
            <strong className="text-3xl tabular-nums">{formatCredits(wallet.available)}</strong> credits
          </p>
          {wallet.held && (
            <p className="mb-2 text-sm font-medium">Held deposits · {formatCredits(wallet.held)} credits</p>
          )}
          <p className="text-sm text-muted">Available credits exclude held deposits. Simulated credits have no cash value.</p>
        </aside>
        <section className="surface md:col-start-1 md:row-start-1">
          {selected.accountStatus === "ACTIVE" ? (
            <WalletGrant key={id} member={{ id, name: selected.name, email: selected.email }} />
          ) : (
            <p>This account is inactive. You can review its wallet, but only active members can receive credits.</p>
          )}
        </section>
      </div>
      <section className="surface" aria-labelledby="wallet-history">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title" id="wallet-history">Wallet history</h2>
          {wallet.entries.length > 0 && (
            <Link
              href={`/admin/audit-logs?action=SIMULATED_CREDIT_GRANT&targetType=USER&targetId=${id}`}
              className="py-2 text-sm text-brand underline"
              prefetch={false}
            >
              View all grants in Audit Logs
            </Link>
          )}
        </div>
        {!wallet.entries.length ? (
          <p className="mt-3 text-muted">No wallet activity yet.</p>
        ) : (
          <>
            {wallet.entries.length === 50 && <p className="mt-2 text-sm text-muted">Showing the latest 50 entries.</p>}
            <ol className="mt-4 divide-y divide-line">
              {wallet.entries.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 py-4">
                  <div className="min-w-0 flex-[1_1_18rem]">
                    <p className="whitespace-pre-wrap font-medium">{entry.reason}</p>
                    <p className="mt-1 text-sm text-muted">
                      {entry.kind !== "GRANT" && (
                        <>
                          <AdminRecordLink kind="bookings" id={entry.bookingId}>Booking #{entry.bookingId}</AdminRecordLink>
                          {" · "}
                        </>
                      )}
                      {entry.actorId === null ? "Automatic" : (
                        <AdminRecordLink kind="users" id={entry.actorId}>Admin #{entry.actorId}</AdminRecordLink>
                      )}
                      {" · "}<time dateTime={entry.createdAt}>{adminDate(entry.createdAt)}</time>
                    </p>
                  </div>
                  <strong className="tabular-nums">
                    {entry.amount.startsWith("-") ? "" : "+"}{formatCredits(entry.amount)} credits
                  </strong>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
    </div>
  );
}
