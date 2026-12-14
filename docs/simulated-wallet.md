# Simulated wallet

A wallet starts at zero for every ordinary member, including newly registered accounts. Credits have no cash value. Only an active Admin can grant them. A grant is final in this version. Members cannot add, withdraw, transfer or spend credits. Bookings keep the same fee, deposit, handoff and dispute rules. A booking never checks or changes a wallet.

## Try it with two sessions

1. Use this checkout and the [professor demo setup](professor-desktop-demo.md). Start a new isolated workspace with `npm run demo:professor`, or reopen one with `npm run demo:professor -- --resume WORKSPACE_ID`. Keep using the same workspace to retain its history.
2. Open the printed login link in two separate browser profiles. Use the workspace's private sign-in file to sign in as Admin in one and Bob in the other.
3. In Admin, choose **Operations → Wallet**. Search by name, email or member ID. Open Bob's wallet and check the address. Inactive accounts are view-only. Administrators, staff and chat reviewers cannot receive grants.
4. Enter `1000` and a brief reason without personal details. Choose **Review grant**. Check the recipient and amount. **Edit** returns to the form. **Confirm grant** records the change. If the connection drops, use **Retry this grant**. After closing the tab, check the history before starting a new grant.
5. In Bob's dashboard, open **Wallet** and select **Refresh balance**. For a fresh account the balance is now 1,000.00 credits. Reload to confirm. The wallet shows the latest 50 grants. The balance includes all grants. Only Admin sees the reason and operator. Choose **View all grants in Audit Logs** to see older grants for this member.

## How it works

The professor launcher and the private Railway staging pre-deploy step install the table and function inside the existing, ownership-checked database setup. Repeating setup preserves existing entries. There is no new environment variable, background worker, payment provider or shared Prisma migration. The wallet stays unavailable outside these two environments.

The grant endpoint requires an active Admin session and an exact origin match. It accepts amounts between 0.01 and 9,999,999,999.99 credits with at most two decimal places and a reason of 1–300 characters. PostgreSQL locks the recipient, rechecks the actor's session and eligibility, and records the grant and Admin audit entry together. The web role cannot directly insert, change or delete ledger entries. A repeated request ID returns the original receipt for matching grant details. Reusing that ID with different details fails. A new confirmation uses a new ID, even if the amount and reason match a previous grant.

## Checks

Run `npm run test:unit`, `npm run typecheck`, `npm run lint` and `npm run build`. For the staging database checks set `STAGING_TEST_PG_BIN` to the directory containing PostgreSQL 17's initdb and pg_ctl. The test creates its own disposable cluster. For the browser tests use the same local test database configuration as the professor demo and a Playwright browser.

```sh
node --import tsx --test --test-concurrency=1 tests/staging-*.test.ts tests/wallet.test.ts
node --import tsx --test --test-concurrency=1 tests/wallet-browser.test.ts tests/professor-workspace.test.ts tests/professor-controls.integration.test.ts
```

Set `WALLET_SCREENSHOTS=1` to save the synthetic browser views in the test artifact directory.
