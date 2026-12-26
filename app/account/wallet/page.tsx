import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { memberWallet } from "@/lib/wallet/service";
import { T } from "@/components/i18n/locale";
import { CreditAmount, EntryTime, RefreshWallet } from "./display";

const entryLabels = {
  GRANT: "wallet.grant",
  DEPOSIT_HOLD: "wallet.depositHeld",
  DEPOSIT_RELEASE: "wallet.depositReleased",
  RENTAL_FEE: "wallet.rentalFee",
  DAMAGE_DEBIT: "wallet.damageDebit",
  DAMAGE_CREDIT: "wallet.damageCredit",
  OWNER_PAYOUT: "wallet.income",
} as const;

export default async function WalletPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "USER") notFound();

  const wallet = await memberWallet(user.id);
  if (!wallet) notFound();

  return (
    <section className="task-stack" aria-labelledby="wallet-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="wallet-title" className="section-title">
          <T id="wallet.title" />
        </h2>
        <RefreshWallet />
      </div>

      <div className="context-panel flex flex-wrap items-center justify-between gap-5">
        <dl className="min-w-0">
          <dt className="text-sm font-medium text-muted">
            <T id="wallet.available" />
          </dt>
          <dd
            aria-live="polite"
            className="mt-1 text-3xl font-semibold tracking-tight text-brand tabular-nums wrap-anywhere sm:text-4xl"
          >
            <CreditAmount value={wallet.available} />
          </dd>
        </dl>
        {wallet.held && (
          <dl className="min-w-0">
            <dt className="text-sm font-medium text-muted">
              <T id="wallet.held" />
            </dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums wrap-anywhere">
              <CreditAmount value={wallet.held} />
            </dd>
          </dl>
        )}
        <p className="max-w-xs text-sm text-muted">
          <T id="wallet.notice" />
        </p>
      </div>

      <section className="surface" aria-labelledby="wallet-history">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="wallet-history" className="text-xl font-semibold">
            <T id="wallet.history" />
          </h3>
          {wallet.entries.length > 0 && (
            <p className="text-sm text-muted">
              <T id="wallet.clock" />
            </p>
          )}
        </div>
        {wallet.entries.length === 0 ? (
          <p className="mt-3 text-muted">
            <T id="wallet.empty" />
          </p>
        ) : (
          <ol className="mt-4 divide-y divide-line border-t border-line">
            {wallet.entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 py-4 last:pb-0">
                <div>
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <strong className="font-medium"><T id={entryLabels[entry.kind]} /></strong>
                    {entry.kind !== "GRANT" && (
                      <Link href={`/bookings/${entry.bookingId}`} prefetch={false} className="text-sm text-brand underline underline-offset-4">
                        <T id="wallet.booking" values={{ id: entry.bookingId }} />
                      </Link>
                    )}
                  </div>
                  <EntryTime value={entry.createdAt} />
                </div>
                <span className={`font-semibold tabular-nums wrap-anywhere ${entry.amount.startsWith("-") ? "text-ink" : "text-brand"}`}>
                  <CreditAmount value={entry.amount} added={!entry.amount.startsWith("-")} />
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}
