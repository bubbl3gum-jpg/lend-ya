# Hustlen’ return policy for joint review

Stephen’s candidate is on `feature/stephen/overdue-return-policy`. It has no deployment hook, shared migration or hosted activation. The ordinary app continues using its existing agreement for bookings without an enrollment record.

## Starting point

- Fetched Eugene’s Railway branch and main at `d25407bd723fe320ed24ae6a9d2f1b3734649418`. His six commits since `ea7ca2af82c0e244c98456fe910268d9bbbef356` cover booking-linked chat and moderation, audited reads, consented matching and photo storage, existing members and camera adjustments.
- Merged Stephen’s reviewed `94597a8b706b26df33a5b10bdcd614286aa3be8c` with that work in `4171684a61d280a1a395cf0e3e8a031f338eac57`. The Git workspace default attributed that local integration commit to Eugene. Subsequent implementation commits use the Codex identity. There are no changes to contributor Git configuration.
- Sources include the [stabilization record](stephen-stabilization.md), [signup photo review](../signup-photo-review.md), current custody, trust, wallet and staging permissions, and the founders’ 22 December policy discussion. Earlier deployment and founder approval boundaries still apply.

## What a member sees

After verified pickup, the booking shows the agreed return time in Taipei. Either member can propose a different time before or after the appointment while the return is still outstanding. Proposing affirms the sender’s choice. Only the other signed-in participant can approve the current proposal. Until then the previous appointment remains binding. Replacing a proposal invalidates stale replies. The API also checks the request origin and session.

At or after the agreed time, each member can use **I've Arrived**. The server validates their location independently. Expiration or a later meeting requires fresh GPS for the handoff. Neither changes the first verified timestamps. Test locations and reduced assurance never count as verified arrivals. They retain the existing custody safeguards. A scan alone never proves receipt.

The first eligible renter arrival stops the meter. If the owner is absent, the renter can report the missed handoff, leave with the item, keep it safe and agree on another time. Both parties still need to complete the return, QR, receipt and inspection. A pending dispute retains its separate controls. The booking panel refreshes automatically in English and Taiwan Traditional Chinese.

For a 15:00 original deadline, the grace hour ends at 16:00 even if both parties reschedule to 17:00. A first verified renter arrival at 17:00 records one hour beyond grace. The existing hourly formula applies to base time through the earliest of original due, renter arrival and physical receipt. A verified early arrival therefore shortens the base rental. Receipt is the final cutoff if no verified arrival exists. Grace never moves and no owner action waives time.

The ledger records the exact extra interval. An unpriced interval or an unresolved incident pauses settlement, including deposit release. Clearing an incident alone never pays out the deposit. Admin may approve a clean, completed, priced bill through existing controls. The established payout and completion bonus still happen once.

## Silence, investigation and privacy

| At the current appointment | Response |
| --- | --- |
| Both verified | Continue to handoff. Neither can be blamed automatically. |
| Owner only | After 24 hours of renter silence, open an Admin case, hold the deposit, block new borrowing requests and acceptance, and make the report available to the owner. |
| Renter only | Stop billing at the first eligible arrival. The renter can report the missed handoff immediately. After 24 hours of owner silence, open an Admin case. |
| Neither verified | Show the overdue transaction for investigation. At 24 hours open a neutral case without a borrowing restriction or fault assignment. |

Time is evaluated in PostgreSQL. For one-sided arrivals the silence clock starts at the agreed appointment or the missing person’s latest explicit response, whichever is later. The proposal counts appointment actions, **I’m reachable**, and delivered messages from that member in this booking’s conversation. A private statement, unrelated thread or held message cannot substitute. This is a review assumption. A button or delivered message proves activity. It cannot establish intent. Admin can still see the overdue booking and coordinate with Customer Service. A reply after a complete 24 hours cannot suppress escalation between sweeps.

Admin can investigate from the agreed time and read private statements submitted after 30 minutes. Review requires a nonparticipant Admin, a current session, explicit confirmation, the current revision and an audit reason. Changed evidence or a new appointment can invalidate a submitted revision. The only new decision is to clear this review’s temporary restrictions. The original case remains recorded across rescheduling. An approved replacement can escalate independently. Existing pickup, dispute and appeal rules continue separately.

The owner’s download is a private text summary of the most recent renter-silence incident. It includes the reference, platform ID, a public profile name if safe to display, agreement, item category and reference, appointment, timestamps, authorized pickup photo paths and contact activity. It limits each contact channel to 40 entries and excludes free-text messages and titles, phone, email, ID, selfie, GPS coordinates and private statements. Contact activity does not establish receipt. Original photos require the existing signed-in evidence permissions. The report directs questions to Hustlen’ Customer Service. The owner decides whether to contact police. The app sends no police report and releases no protected information. A missed return does not establish theft.

## Reproducing the isolated checks

Use Node 24.19.0 and PostgreSQL 17 binaries as a non-root user in a clean checkout without a hosted environment file. The cluster test generates local logins, checks the actual data directory, applies migrations, tests the proposals and removes its own cluster. It never needs a Railway URL. The example assumes PostgreSQL 17 is installed with Homebrew on a Mac.

```sh
npm ci
npm run db:generate
npm run typecheck
npm run lint
npm run test:unit
export STAGING_TEST_PG_BIN="$(brew --prefix postgresql@17)/bin"
test -x "$STAGING_TEST_PG_BIN/initdb" && test -x "$STAGING_TEST_PG_BIN/pg_ctl" &&
  node --import tsx --test --test-concurrency=1 tests/staging-*.test.ts tests/return-*.test.ts tests/signup-contacts.test.ts tests/wallet.test.ts
```

A missing binary directory skips the PostgreSQL test. Check the skipped count. The running app cannot enable the proposal from a browser flag. The database fixture is temporary. It does not leave a server or a database running.

## Validation record

Implementation through `2160473bfb2f4b13dab5eb89106e22ab71563f88` was exercised on Linux with Node 24.19.0, PostgreSQL 17.12, Turbopack and system Chromium 154.0.8037.57. Only generated participants, temporary loopback databases, simulated credits and isolated media were used. Counts below overlap.

- Clean separate checkout at the implementation commit passed `npm ci`, Prisma generation and `build:verify`. Typecheck, lint and 295 unit tests passed.
- The targeted command above passed 49 checks without skips. The staging fixture exercises the restricted application role, both fresh and populated database states, first arrivals, stale proofs, the original grace deadline, delayed replies, two incidents on one booking, the idle sweep, disputed funds, member borrowing restrictions, owner-only reports, Admin authorization, settlement, rollback and contact challenges. The return proposal runs inside this fixture. Existing workflow suites run with the ordinary migrations.
- Rental API passed 25 checks. Meetup passed 16, including outside-area and expired GPS, QR, custody and inspection. Browser camera frames and location readings were simulated. The panel also ran with simulated responses in offline Chromium at 360 and 1230 pixels.
- During development, a test subprocess lost its isolated temporary directory, a contact expiry check exposed a time zone conversion and a threshold test exposed millisecond rounding. Preserving the temporary directory, using epoch milliseconds and truncating the database clock fixed these cases. An initial typecheck also caught an insufficiently narrowed test result. The first authorization command lacked its disposable database URL. It was rerun with its own cluster.
- The first run with a database found the general Admin test expected a 401 from the disabled signup-photo endpoint. That route intentionally returns 404 before authentication when storage is absent. Test-only commit `79a611d1e525eca4db26d7341e7440692279f68a` added the disabled route to the exact inventory and checked 404 plus private, non-cacheable headers even for an Admin. All 8 authorization tests passed on rerun. The enabled signup-photo suite passed 16 checks, including anonymous 401, member 403, audited Admin access, rejected mismatches, mobile redo and consent. The model installer used the pinned mirror after upstream downloads failed and verified the asset digests. Inputs were synthetic. No live records were accessed.
- Login readiness passed 1 check. Chat passed 19, including two sessions, moderation, booking references and restart. The PostgreSQL UTC check, migration, meetup migration and Admin migration passed. Reapplying baseline setup preserved all 82 public tables and 40 migrations. A deliberately failing child fixture left its parent's data and upload intact.
- Stability passed 8 checks. Integration passed listing creation and editing, media persistence, bilingual station choice, concurrent station changes and access checks with no browser errors. Rental browser passed 8 checks including both participants reopening a disputed rental, the subsequent Admin action and pickup decline before receipt. Admin passed 8, moderation passed 10 and MVP passed 13, including production cookies, restart and responsive marketplace checks.
- All commands listed in `.github/workflows/verify.yml` passed locally after the corrections above. No final test skip or cancellation was reported. The additional targeted tests cover the proposed database rules. The ordinary browser runs use existing migrations, so they do not prove the combined proposal on a live device.
- Browser tests used the installed Chromium build. Playwright's bundled browser, physical devices, live mobile networks, message delivery through a provider and hosted scheduling remain untested. PostgreSQL emitted a nonfatal warning about concurrent queries on one client in the staging fixture. Review before upgrading the driver.

### Review the changes

Run `git diff --name-status 4171684..HEAD` on this candidate for the complete file list. The changes cover registration in `app/api/auth/register` and `lib/identity`, appointment and report routes in `app/api/bookings`, participant and Admin views in `components`, verification and policy in `lib/meetup` and `lib/return-policy`, billing and review in `lib/wallet` and `lib/trust`, the standalone `scripts/return-watch.ts` worker, tests and review notes. The proposed SQL lives only in the guarded fixture. Comparing against Eugene’s tip also includes Stephen’s prior stabilization work.

## Review and rollback

1. Decide the late rate, rounding and cap, who must authorize a full deposit payout, and any trust deduction. The candidate has no new automatic fine, full deposit forfeiture, trust penalty or reported-theft status. Decide how to handle recurring low-information responses and review report retention and export policy.
2. Review the [contact verification proposal](../signup-contacts-proposal.md) separately. Synthetic tests exercise both challenges and encrypted storage. Live provider configuration, user consent, retention and delivery validation remain prerequisites. The existing image comparison does not authenticate a government document or confer verified identity.
3. Coordinate schema, grants, functions and **both** service versions centrally. The local SQL in `tests/support` checks ownership and is never a deployment migration. Install the return policy, billing controls, statement guards and audit privileges together. Keep enrollment prospective. Rehearse with existing records and test old clients before switching traffic. An old client can show stale controls even when the database rejects its action. Re-running an old staging installer can replace views and procedures.
4. For an owned fixture, `npm run returns:watch` uses only the marked loopback database and restricted runtime login. It sweeps once per minute. The fixture tests run a single pass. Booking, Admin and borrowing activity also evaluate outstanding cases. A centrally approved and monitored scheduler is required for idle hosted services. No worker has been enabled on either site.
5. Before activation, discard a disposable fixture or abort the installation transaction. After enrollment, pause writers and the scheduler, retain a backup and preserve all case records, receipts, holds, terms and first-arrival times. Reconcile in-flight appointments and unpriced bills before restoring compatible readers and writers. Restoring a legacy writer alone can resume incorrect billing. Never drop evidence or use the isolated rollback rehearsal on a shared database.

### Two-device rehearsal after coordinated approval

Use synthetic accounts in separate sessions, one tab on the Mac and one on the phone over a trusted HTTPS origin. In one booking, try early arrival, propose a time, approve from the other device and use the agreed location. Check in as renter first. Verify the first timestamp, report a missed handoff and reschedule. Renew expired location proofs and check that billing still shows the original stop. Complete the live camera, scan, physical receipt and inspection. Switch the Mac to a separate authorized Admin session and inspect the clean bill. Use another booking for owner-first and the missing-renter pathway. Keep evidence private. No live device, on-site GPS, OTP delivery or police contact was part of the automated checks.
