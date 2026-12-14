# Simulated wallet

A wallet starts at zero for every ordinary member, including newly registered accounts. Credits have no cash value. Only an active Admin can grant them. A grant is final in this version. Members can spend credits on eligible rentals only. There are no cash payments, self top-ups, withdrawals or direct transfers. New requests between ordinary members in private Railway staging and the professor app use the wallet. Existing bookings, including requests pending at rollout, stay on their original terms.

## Try a rental with three sessions

1. Use this checkout and the [professor demo setup](professor-desktop-demo.md). Start a new isolated workspace with `npm run demo:professor`, or reopen one with `npm run demo:professor -- --resume WORKSPACE_ID`. Keep using the same workspace to retain its history.
2. Open the same workspace in separate browser profiles for Admin, Bob (renter) and Alice (owner). Use the private sign-in file for the professor demo. On Railway, use your own staging accounts.
3. In Admin, choose **Operations → Wallet**. Search by name, email or member ID. Open Bob's wallet and check the address. Inactive accounts are view-only. Administrators, staff and chat reviewers cannot receive grants.
4. Enter `1000` and a brief reason without personal details. Choose **Review grant**. Check the recipient and amount. **Edit** returns to the form. **Confirm grant** records the change. If the connection drops, use **Retry this grant**. After closing the tab, check the history before starting a new grant.
5. In Bob's dashboard, open **Wallet** and select **Refresh balance**. For a fresh account the balance is now 1,000.00 credits. Reload to confirm. The wallet shows the latest 50 movements. The balance includes the full history. Only Admin sees grant reasons and operator IDs.
6. Request Alice's tent for 26 hours at 300 credits per day with a 500-credit deposit. The estimate is 325 credits. Requesting costs nothing. After Alice accepts, Bob has 500 available and 500 held. Acceptance stays pending if Bob cannot cover the deposit. Alice can retry after an Admin grant.
7. Complete pickup and return, including physical receipts. After Alice accepts the inspection, the booking is complete. The deposit remains held and the bill is unpaid. Only elapsed time between the pickup and return receipts counts toward the fee.
8. Open **Admin → Wallet → Rental bills**. Choose **Refresh bills** if the page was already open. Select **Review bill** to see the parties, verified timestamps, duration, fee and deposit. **Approve and charge** releases the 500-credit deposit and transfers the fee to Alice together. Check **Recently paid bills** and both member wallets. For 26 actual hours Bob has 675 and Alice has 325. If you run through the demo in a few minutes, the first hour costs 12.50, giving Bob 987.50 and Alice 12.50.

## Timing and exceptions

- The estimate uses the requested time. Billing uses the verified pickup and return receipts, even if the actual rental is shorter or longer than requested. Round the elapsed duration up to the next whole hour. Multiply by the frozen daily rate, divide by 24 and round the final amount to two decimal places. At 300 credits per day, two hours cost 25 and 24 hours plus one minute cost 312.50. Later listing edits and time waiting for inspection or Admin have no effect. The existing booking price snapshot and documentation references stay unchanged.
- A rejected or cancelled pending request costs nothing. Permitted cancellation after acceptance releases the deposit once. A rental without a deposit skips the hold and still needs approval to pay the fee.
- A problem inspection, open case or administrative closure cannot authorize a fee or transfer the deposit. Funds stay held for the existing dispute process. If a case resumes normal inspection, an accepted inspection can complete billing. There is no automatic damage award or settlement on administrative closure.
- The renter can use the returned deposit toward this bill. If the available balance plus this deposit cannot cover the full bill, approval leaves the entire deposit held and the fee unpaid. Other deposits are protected. Admin can review the renter’s wallet, make a separate grant if appropriate, then refresh and retry. Suspended or ineligible wallets cannot be charged or paid.
- The bill goes to the in-app queue. No email is sent. Admin can review approvals under **Audit Logs**.

## How it works

The professor launcher and the private Railway staging pre-deploy step install the wallet tables, views, functions and booking trigger inside the existing, ownership-checked database setup. Repeating setup preserves existing entries. There is no new environment variable, background worker, payment provider or shared Prisma migration. The wallet stays unavailable outside these two environments.

The grant endpoint requires an active Admin session and an exact origin match. It accepts amounts between 0.01 and 9,999,999,999.99 credits with at most two decimal places and a reason of 1–300 characters. PostgreSQL locks the recipient, rechecks the actor's session and eligibility, and records the grant and Admin audit entry together. The web role cannot directly insert, change or delete ledger entries. A repeated request ID returns the original receipt for matching grant details. Reusing that ID with different details fails. A new confirmation uses a new ID, even if the amount and reason match a previous grant.

Enrollment snapshots the agreed price on a new booking. A booking status change and its wallet events commit together. The approval function rechecks the Admin session, the completed booking, custody evidence, eligibility and spendable credits under locks. The booking ID and event kind identify each action uniquely. One approved event produces both sides of the transfer and commits with its Admin audit entry. Retrying a completed approval returns the receipt. No late-payment worker or automatic approval runs.

## Checks

Run `npm run test:unit`, `npm run typecheck`, `npm run lint` and `npm run build`. For the staging database checks set `STAGING_TEST_PG_BIN` to the directory containing PostgreSQL 17's initdb and pg_ctl. The test creates its own disposable cluster. For the browser tests use the same local test database configuration as the professor demo and a Playwright browser.

```sh
node --import tsx --test --test-concurrency=1 tests/staging-*.test.ts tests/wallet.test.ts
node --import tsx --test --test-concurrency=1 tests/wallet-browser.test.ts tests/professor-workspace.test.ts tests/professor-controls.integration.test.ts
```

Set `WALLET_SCREENSHOTS=1` to save the synthetic browser views in the test artifact directory.
