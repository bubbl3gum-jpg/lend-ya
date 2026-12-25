# Simulated wallet

A wallet starts at zero for every ordinary member, including newly registered accounts. Credits have no cash value. Only an active Admin can grant them. A grant is final in this version. Members can spend credits on eligible rentals only. There are no cash payments, self top-ups, withdrawals or direct transfers. New requests between ordinary members in private Railway staging and the professor app use the wallet. Existing bookings keep their recorded terms.

## How much a renter needs

A quote shows the required balance without reserving any credits. When the renter submits a request, the server checks that **available credits cover the refundable deposit plus the estimated rental fee**. The estimate uses the requested pickup and return times. Any applicable trust discount reduces the deposit before the check.

For two days at 15 credits per day with a 200-credit deposit, the renter needs **230 credits**.

| Available before submission | Result | Available afterward | Held for this request |
| ---: | --- | ---: | ---: |
| 229.99 | Insufficient credits | 229.99 | 0.00 |
| 230.00 | Request sent to owner | 30.00 | 200.00 |
| 300.00 | Request sent to owner | 100.00 | 200.00 |

Hustlen’ holds only the deposit. The estimated fee stays available until settlement, so it can still be used elsewhere. If another request requires an 800-credit deposit, the renter needs another 800 available plus that rental’s estimate. This applies even when two requests arrive together.

The owner receives no funds when a request arrives or when they accept. Admin approves the actual bill after completion. A longer rental or later spending can leave the renter short at settlement.

## Try a rental with three sessions

1. Use this checkout and the [professor demo setup](professor-desktop-demo.md). Start a new isolated workspace with `npm run demo:professor`, or reopen one with `npm run demo:professor -- --resume WORKSPACE_ID`. Keep using the same workspace to retain its history.
2. Open the same workspace in separate browser profiles for Admin, Bob (renter) and Alice (owner). Use the private sign-in file for the professor demo. On Railway, use your own staging accounts.
3. In Admin, choose **Operations → Wallet**. Search by name, email or member ID. Open Bob's wallet and check the address. Inactive accounts are view-only. Administrators, staff and chat reviewers cannot receive grants.
4. Enter `1000` and a brief reason without personal details. Choose **Review grant**. Check the recipient and amount. **Edit** returns to the form. **Confirm grant** records the change. If the connection drops, use **Retry this grant**. After closing the tab, check the history before starting a new grant.
5. In Bob's dashboard, open **Wallet** and select **Refresh balance**. For a fresh account the balance is now 1,000.00 credits. Reload to confirm. The wallet shows the latest 50 movements. The balance includes the full history. Only Admin sees grant reasons and operator IDs.
6. Request Alice's tent for 26 hours at 300 credits per day with a 500-credit deposit. The estimate is 325 credits, so Bob needs 825 available to submit. Before Alice accepts, check Bob's wallet for 500 available and 500 held. Have Alice accept. The balance stays the same and the wallet shows one hold for the booking.
7. Complete pickup and return, including physical receipts. After Alice accepts the inspection, the booking is complete. The deposit remains held and the bill is unpaid. For this example the fee uses the elapsed time between the pickup and return receipts.
8. Open **Admin → Wallet → Rental bills**. Choose **Refresh bills** if the page was already open. Select **Review bill** to see the parties, verified timestamps, duration, fee and deposit. **Approve and charge** releases the 500-credit deposit and transfers the fee to Alice together. Check **Recently paid bills** and both member wallets. For 26 actual hours Bob has 675 and Alice has 325. If you run through the demo in a few minutes, the first hour costs 12.50, giving Bob 987.50 and Alice 12.50.

## Timing and exceptions

- The estimate uses the requested time. Standard billing uses the verified pickup and return receipts, even if the actual rental is shorter or longer than requested. Existing overdue-return and late-fee rules still apply. Round the elapsed duration up to the next whole hour. Multiply by the frozen daily rate, divide by 24 and round the final amount to two decimal places. At 300 credits per day, two hours cost 25 and 24 hours plus one minute cost 312.50. Later listing edits and time waiting for inspection or Admin have no effect. The existing booking price snapshot and documentation references stay unchanged.
- If the owner rejects a pending request or either participant cancels it, the deposit returns to the renter’s available balance once. Permitted cancellation after acceptance also releases it once. An unanswered request remains pending until someone acts. The renter can cancel it to free the deposit.
- A rental with no deposit still requires enough available credit to cover the estimate at submission. It creates no hold. Admin approval is still required to settle the fee.
- A problem inspection, open case or administrative closure cannot authorize a fee or transfer the deposit. Funds stay held for the existing dispute process. If a case resumes normal inspection, an accepted inspection can complete billing. There is no automatic damage award or settlement on administrative closure.
- The renter can use the returned deposit toward this bill. If the available balance plus this deposit cannot cover the full bill, approval leaves the entire deposit held and the fee unpaid. Other deposits are protected. Admin can review the renter’s wallet, make a separate grant if appropriate, then refresh and retry. Suspended or ineligible wallets cannot be charged or paid.
- The bill goes to the in-app queue. No email is sent. Admin can review approvals under **Audit Logs**.

## How it works

The professor launcher and the private Railway staging pre-deploy step install the wallet tables, views, functions and booking trigger inside the existing, ownership-checked database setup. Repeating setup preserves existing entries. There is no new environment variable, background worker, payment provider or shared Prisma migration. The wallet stays unavailable outside these two environments.

The grant endpoint requires an active Admin session and an exact origin match. It accepts amounts between 0.01 and 9,999,999,999.99 credits with at most two decimal places and a reason of 1–300 characters. PostgreSQL locks the recipient, rechecks the actor's session and eligibility, and records the grant and Admin audit entry together. The web role cannot directly insert, change or delete ledger entries. A repeated request ID returns the original receipt for matching grant details. Reusing that ID with different details fails. A new confirmation uses a new ID, even if the amount and reason match a previous grant.

The booking and deposit hold commit in the same database transaction. A failed request leaves no new booking or hold. Retrying a committed request with the same idempotency key and matching details returns the original booking. The server freezes the agreed price and deposit, and serializes changes to a renter’s spendable credits. Accepting a funded request records the owner’s decision without another debit. Later booking status changes and their wallet events also commit together. The approval function rechecks the Admin session, the completed booking, custody evidence, eligibility and spendable credits under locks. The booking ID and event kind identify each action uniquely. One approved event produces both sides of the transfer and commits with its Admin audit entry. Retrying a completed approval returns the receipt. No late-payment worker or automatic approval runs.

## Deployment and existing requests

The marked primary Railway staging service runs `scripts/staging-database.ts` before starting the web app. It verifies the database binding, then installs the handoff and simulated wallet definitions in one transaction. This path preserves the existing database and operator accounts. The secondary web service shares that database and does not install the wallet. All clients of that database see the same holds, even if an older client still describes the old timing.

- **New requests** have a `manual_panel.rental_terms.requested_at` timestamp. A positive deposit creates one `DEPOSIT_HOLD` in the wallet history at that time. Acceptance still records the owner’s decision. A zero deposit creates no movement.
- **Pending requests with older wallet terms** keep a null `requested_at`. Deployment places no retroactive hold. Acceptance still checks and holds just the original deposit. A rejection or cancellation before acceptance releases nothing.
- **Older bookings without wallet terms** stay outside wallet billing. Setup creates no retrospective terms, charges or grants.
- **Concurrency** uses a per-member advisory lock and a private `manual_panel.wallet_fence` version row. A transaction with an outdated snapshot cannot spend against a previous balance. The movement history remains the source of the balance.

After rollout, verify the request, acceptance and cancellation flows on isolated test data. Check for a single hold on submission, no extra hold on acceptance and one matching release on cancellation. Include a request that misses the required total by 0.01 credits and verify that neither a booking nor a hold persists.

**Rollback caution.** Once request-time holds exist, keep the updated wallet views, triggers and functions together. Reinstalling the old billing SQL could hide pending holds or count a release without its matching hold. An older web build can also incorrectly ask for a second available deposit at acceptance. Prefer a forward fix. If a web rollback is necessary, preserve the upgraded database definitions and reconcile wallet movements by booking before reopening writes.

## Checks

Run `npm run test:unit`, `npm run typecheck`, `npm run lint` and `npm run build`. For the staging database checks set `STAGING_TEST_PG_BIN` to the directory containing PostgreSQL 17's initdb and pg_ctl. The test creates its own disposable cluster. For the browser tests use the same local test database configuration as the professor demo and a Playwright browser.

```sh
node --import tsx --test --test-concurrency=1 tests/staging-*.test.ts tests/wallet.test.ts
node --import tsx --test --test-concurrency=1 tests/wallet-browser.test.ts tests/professor-workspace.test.ts tests/professor-controls.integration.test.ts
```

Set `WALLET_SCREENSHOTS=1` to save the synthetic browser views in the test artifact directory.
