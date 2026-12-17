# Stephen’s Railway rental candidate

## Integration evidence

- Began from a clean separate worktree at reviewed staging d21987779981a3b6b4cd6020bd655ea1b3d837c4. Git reported 0 left and 5 right. A fast-forward to ea7ca2af82c0e244c98456fe910268d9bbbef356 created exactly Eugene’s tree on feature/stephen/railway-rental-stabilization. The initial worktree at 77aae95 and the excluded photo checkout at b101a5019e56193e21bc1de05edebfe394b9f633 were clean. That separate photo commit is outside the history.
- Read-only deployment metadata matched d219877 on the original service and ea7ca2a on the second. Neither hosted site is a test target. No hosted config, data, deployment, role or shared migration changes.
- Reviewed 0a78691 and 7539f7e together. The separate preview configuration was added then removed. The repository Railway predeploy is still primary-oriented. Never copy that provisioning step to the second service.
- 16914e0 routes media and recovery only from the exact preview service and origin. The primary handles its own uploads and recovery. Local fixtures cover sessions, partial media, redirect refusal, missing storage, local form rendering and absence of self-proxying. No mail was sent.
- af5c843 added listing reports, station lookup changes and page and login input guards. ea7ca2a delays a first return decision at the application layer while the original SQL still permits it after 30 minutes. This distinction matters for a shared database.
- Checked AGENTS.md, the 14-stage roadmap, browser acceptance closure, rental custody and founder-decision records, staging trust, wallet, mobile and mail notes, package scripts, both Actions workflows, and the actual staging installers. Preserve the distinct approval paths and private evidence. No centralized approval for changing a shared procedure or role follows from this candidate.

## Regression evidence

[Job 151898829199](https://github.com/bubbl3gum-jpg/lend-ya/actions/runs/49358511148/job/151898829199) passed the disputed-state checks including the persisted row before failing at the initial settle inside reopen. The document was complete. A non-prefetch RSC for the same path had started about 55 ms after navigation start. The logs cannot identify which participant issued it or prove the exact network ordering.

Both baseline helpers failed the same two isolated event replays. A refresh can start after a reload request but before the old page goes away. With no terminal event, that stream remained pending forever. Conversely, a failed navigation could prematurely clear a live stream. Track the replacement document response and retire previous streams only on its main-frame commit. Preserve current requests on ordinary history changes and aborted loads. No retry, extra sleep, change to the 30-second limit, app mutation or assertion removal.

The job used Node 24.19.0, Next 16.4.5 and Playwright test 1.64.0. Used the same Node and lockfile here with PostgreSQL 17.12, loopback-only, random credentials, fresh owned databases, isolated uploads, fake camera and Chromium 154.0.8037.57. The environment denied Playwright's Chrome 156.0.8078.4 download (HTTP 403). This is a Linux test with the installed browser. A locked-browser CI run is still needed.

Checkpoint before rental changes

- On d219877, the full browser test reproduced a complete document with an orphaned booking RSC, this time on line 642 after authorized closure. The dispute POST returned 201, a direct unauthorized resolution returned 403 and the founder decision requests returned 200. Two subtests passed, the dispute subtest failed, and the parent time budget ran out during the remaining tests. On ea7ca2a without the fix, all seven tests passed. This is intermittent in the browser.
- With the observer change both event replays and the actual two-party dispute and Admin subtest passed, including database assertions and both reopenings. Baseline verdict is a test synchronization defect. No evidence of a lost dispute. The exact timing of Chromium's missing terminal event remains uncertain.
- Initial independent Admin, moderation and MVP runs under concurrent load failed on user detail, login and report confirmation respectively. The first two had slow cold compilation. Ran each separately. An initial unit subprocess also lacked writable temporary space. The targeted observer, origin and email run passed 19/19 with writable test storage. Initial staging and wallet tests passed 25/25.
- The corrected full rental browser suite finished 7/7. Independent Admin passed 8/8, moderation 10/10 and MVP 13/13. The earlier MVP POST returned 201 after 5 seconds, including 4.8 seconds compiling. Retained the original assertions.

## Missed-return checkpoint

Admin can investigate an outstanding return immediately. Statements wait 30 minutes and the first decision waits 24 hours by default. No timer assigns fault. The proposed earlier path binds matching independent choices to a booking and appointment revision. A changed choice or terms invalidate the other choice, including after an edit and restoration. A statement is separate and private. The original reviewer, session, custody, dispute, review snapshot, audit and reversal checks still apply. The late-fee clock starts at the confirmed renter finding. Replacement appointments after a finding remain under the existing follow-up process.

The local SQL in tests/support/return-proposal.ts is deliberately outside Prisma and deployment scripts. It checks loopback, the disposable database, owner, markers and advisory lock. It adds two tables, two restricted procedures, a compatibility wrapper, views and database guards. Its earlier path is absent on unmodified services. The first install failed because the proposed timestamp precision differed from that of the existing views. Preserving timestamp(3) fixed the upgrade. Thirty staging, media, screen and wallet checks then passed including fresh/populated upgrade, repeat install, preserved history, rollback, sessions, competing choices, changed appointment, Admin race and grace. Tests use database-relative fixtures and fixed UI timestamps, never wait a day.

Release is blocked pending central review. A pre-upgrade original writer can still decide at 30 minutes. For a coordinated cutover freeze both writers, snapshot and reconcile, centrally provision and validate the guard and least-privilege procedures, update both bootstraps and both clients, then test legacy rejection before reopening. Old bootstrap scripts replace procedures and views. Do not run either against the proposal. A full rollback with writers paused restores prior views and names, revokes proposal access and preserves recorded votes and decisions. Keep the guard or keep writes closed until all serving versions enforce the agreed rule. Do not revert the database alone.

The separate MVP run passed 13/13. The unupgraded legacy writer reproduced a decision at 40 minutes in a disposable fixture. Repeating all 30 tests with this counterexample passed. The unit suite correctly detected the Admin route inventory mismatch after adding an appointment revision to return findings. Reviewed the two changed lines. The same adminMutation, checkAttendanceRequest, field allowlist, role and reviewer checks still apply. Updated only the trust route fingerprint for this candidate. The hash test remains intact.

## Pickup checkpoint

The new operation is POST /api/bookings/[id]/meetup/decline. It accepts optional reason and current challengeId. The existing meetup service authenticates the session, checks the request origin, locks the booking, confirms the renter, and requires eligible pickup arrivals or their valid redeemed challenge. The camera evidence and handoff must belong to the owner. A conflicting case, ambiguous custody or physical receipt blocks the change. Acceptance still requires condition checks, a valid QR and explicit physical receipt. A scan by itself does not transfer custody.

The inspection panel shows the owner's preparation record. A decline needs neither a completed checklist nor damage proof. Optional observations stay on the private booking. Ordinary Admin monitoring shows the outcome. A decline is an audited PICKUP_DECLINED event and CANCELLED state, with the original evidence retained. The action revokes open pickup challenges. Dropping the booking reservation leaves other bookings and listing restrictions in force. There is no fee, payout, completion award, public review or automatic penalty. A previous identical request replays the saved outcome. Changed input conflicts.

The wallet upgrade in tests/support/decline-proposal.ts is a local proposal under the same ownership checks. It restricts direct cancellation of a prepared handoff, validates the actor and evidence, and releases the positive frozen hold using the existing unique rental event under the wallet lock. There is no amount input. Missing terms for a legacy booking produce no refund. Inconsistent terms without an acceptance or with a prior release fail closed. Only marked, isolated wallet-free tests use the no-charge path. Ordinary deployments and the existing professor demo do not silently activate this change.

Wallet tests use the restricted runtime login with generated session credentials. A 2,000.00 balance becomes 1,500.00 available plus 500.00 held and returns to 2,000.00 available with zero held. The discounted fixture releases 450.05. Zero deposit and legacy fixtures post no credit. An injected error inside the release trigger is confirmed by a non-transactional sequence advancing while all business rows roll back. A separate injected API failure checks revocation and event rollback. HTTP receipt and decline compete on the booking lock. A separate wallet test races a synthetic receipt transaction with decline. A clean 55-minute fixture uses both receipt times, inspection and Admin approval, charging 12.50 once and awarding both parties two points once.

For central review, drain writers before changing procedures and grants. Check historic ledgers and immutable evidence against a snapshot. Install only a centrally approved version in a coordinated release. The local rollback removes the proposed write function and guards while retaining final cancellations, pickup history, releases and wallet movements. Restore compatible application readers and verify exact balances before reopening. Never replay refunds or reset custody to roll back code.

Listing reports still include inaccurate listings. There is no structured inspection-to-listing-accuracy feedback path for either accepted or declined items. That requires separate design and approval. The existing completed-rental review rules remain unchanged.

## Two-device rehearsal for joint review

Hardware checks are pending. This requires a separately authorized private HTTPS test instance serving this exact candidate with isolated test data and the reviewed proposals. The two existing Railway sites do not contain this candidate. A phone cannot use the Mac's loopback address. Do not expose an unprotected development server or use real identity documents.

1. Use one browser tab on Stephen's Mac as the owner and one on the phone as the renter. Use two synthetic members, a test tent, 2,000 credits and a 500-credit deposit. Request on the phone and accept on the Mac. Check the held balance.
2. Take the fresh item photo on the Mac and record condition notes. Meet at the agreed station. Allow precise location and camera access. Check in on both devices. Scan the pickup QR from the phone without confirming receipt.
3. Compare the photo with the item. On the phone choose **Decline item** or **拒收物品**, optionally note the tear, then confirm. Reload both tabs. Check the closed result, 500 released, 2,000 available, no fee and rejected reuse of the old QR.
4. On a second booking accept the item and confirm physical receipt. Use a prepared synthetic overdue appointment to check the two independent choices. Confirm the same finding separately. Sign out on the Mac and switch that one tab to the authorized Admin. Check **Trust reviews**, investigate both sides and verify only the agreed early choice is available. A different choice or appointment must require fresh agreement. No decision happens automatically.
5. For the clean control, use the normal return QR, physical receipt and inspection on another rental. Switch the Mac to Admin for bill approval and check the wallet and trust histories. Keep one tab per device throughout. Real GPS accuracy, camera permissions, optical QR scanning, touch layout and founder visual review remain unwitnessed.

## Reproduction and evidence by checkpoint

Use the committed lockfile and .node-version. Work in a clean checkout, with no app secrets. Use dedicated, disposable PostgreSQL 17 on numerical loopback with UTC and an empty cluster that you own. Point DATABASE_URL to its maintenance database and MRT_TEST_DATABASE_URL to a fresh hustlen_test_ name per suite. Check both hosts and database names first. Never use either service's credentials. The staging DB test starts a second loopback cluster. STAGING_TEST_PG_BIN can point to the PostgreSQL bin directory. Use ffmpeg and the browser paths from .github/workflows/verify.yml. Keep test output private and outside Git.

Ran the workflow commands locally in isolated copies at the indicated checkpoints. The copies used the same dependency installation. The application tree at f9a642b is the final application under test. The three subsequent test-only commits through c5bd940 address restart, session cleanup and navigation. Cloud used npm 11.9.0. The recorded job used 11.17.0. The unavailable browser download is noted above.

| Command | Local evidence |
| --- | --- |
| `npm ci`, `npx prisma validate --config prisma7.config.ts`, `npm run db:generate` | Passed. Dependency lockfile unchanged. |
| `npm run typecheck`, `npm run lint`, `npm run test:unit` | Passed, including 274 unit checks. |
| `npm run test:postgres-utc`, `npm run test:authorization`, `npm run test:login-readiness` | Passed 1, 8 and 1 at the return checkpoint. |
| `npm run test:baseline`, `npm run test:stability`, `npm run test:chat` | Passed 39 migrations and 81 tables plus failure cleanup, 8 stability checks and 16 chat checks at the return checkpoint. |
| `npm run test:meetup` | Passed 16/16. The restarted owner saw the same challenge. Physical receipt, QR camera input, lost responses and interrupted camera cleanup passed. |
| `npm run test:meetup-migration`, `npm run build:verify` | Passed the migration check and production build. |
| `npm run test:migration`, `npm run test:admin-migration` | Passed. The upgrade retained history, evidence and foreign keys, with an empty Prisma diff. The Admin migration passed 1/1. |
| `npm run test:integration` | Passed including station edits, both reservation races, rental lifecycle, logout and login. No browser errors. |
| `npm run test:rental-api`, `npm run test:rental-browser` | Passed 25/25 and 8/8. Both browser participants reopened the dispute and the authorized review closed it. |
| `npm run test:admin`, `npm run test:moderation`, `npm run test:mvp` | Passed 8/8, 10/10 and 13/13. |
| `node --import tsx --test --test-concurrency=1 tests/staging-*.test.ts tests/wallet.test.ts` | Passed 30/30, including both guarded upgrade proposals and rollback rehearsals. |
| `node --import tsx tests/run-isolated.ts --listing-media-journey` | Passed 2/2. |

### Attempts and limits

- Baseline browser runs above used `npm run test:rental-browser` once per reviewed SHA, followed by the corrected baseline. The first replay harness invocation on each baseline only reported a file failure. With individual event assertions, both failed 0/2 on each original helper. Both events pass on the corrected helper in `npm run test:unit`. Initial parallel Admin, moderation and MVP results were 6/8, 8/10 and 11/13 including the failed parents. Independent runs passed 8/8, 10/10 and 13/13.
- The temporary-directory issue affected one of 271 baseline unit checks. The Admin route inventory check caught one of 274 later. The first staging proposal run passed 29/30 before the timestamp fix. The pickup test first needed an explicit TypeScript result type. Subsequent checks above include the corrections.
- The first extended meetup run had 14 passes, one failing child and its parent. Both return and pickup QR scans succeeded. After the restart the booking GET took 17.8 seconds, including 14.5 seconds in Next.js. The browser observed aborted status reads. The checkbox missed the five-second assertion but existed in the diagnostic DOM immediately afterwards. The test now observes the browser's first returned status, checks HTTP 200, RETURN_PENDING, the original challenge ID and eligibility, then still requires the visible checkbox and explicit receipt action. No new timeout or retry.
- A second meetup run reached the restored challenge and returned HTTP 200 for the physical receipt but exceeded the unchanged 750-second parent budget. It reported 12 passed, 2 failed and 2 cancelled. The abandoned test browser was closed after cancellation to let fixture cleanup finish. The full subsequent run passed in 459 seconds with no concurrent browser suite. No app, check-in or QR deadline was changed.
- The first integrated rental browser run passed 8/8. A repeat during concurrent builds had one pass and seven failures including the parent. The owner POST succeeded before the refreshed form disappeared. A separate dispute POST took 4.7 seconds and returned 201, with a further 0.6-second page render. Dependent completed-state and later booking fixtures then failed. The helper now observes the actual refresh after evidence submission, and checks the exact dispute response and subsequent navigation before asserting the UI. Kept the database, two participant, unauthorized resolution and founder checks.
- Integration originally reported a 401 from unread polling. The mobile browser context had copied the borrower's session and remained signed in during an API-only logout test. The fixture now closes that additional context after its checks, before logout. The original empty browser error assertion passed, including the real negative authentication checks.
- Integrated concurrent Admin and moderation attempts reproduced 6/8 and 8/10 while compiling user detail and login. No change to those tests. Both passed again on the integrated candidate when run sequentially. The final rental browser run passed all eight checks including the English and Taiwan Traditional Chinese decline flow, and the integration run reported zero browser errors.
- Local runs covered the normal verification workflow. The separate optional multi-bundler browser-closure matrix and production camera comparison were not run. No hosted workflow was triggered. Hardware, live email and hosted deployment remain untested. Joint review of the policy and a centrally coordinated database change remain necessary before a shared rollout. No changes to either hosted site or to shared balances were made.

### File and revision inventory

The first five commits between d219877 and ea7ca2a are Eugene's unchanged history. The remaining code and test commits are Stephen's candidate. To inspect all files inherited from staging separately, run `git diff --name-status d219877 ea7ca2a`. The list below is the candidate's own delta from ea7ca2a, including this report.

```text
0a78691556cc6bf42398d32a802bbfe931928d3d Configure Eugene’s second staging web service without database provisioning
7539f7efc0dae3adf2626e3a472ad9125202fd25 Remove unused preview config after applying settings directly in Railway
16914e0eece2214c41c8eee5fd4c09f9986722e6 Share listing media and account recovery with the original staging service on Eugene's domain
af5c84366f26b57b62a25844713a81a5847f01de Offer reporting on listing details, simplify MRT search and harden page and login input handling
ea7ca2af82c0e244c98456fe910268d9bbbef356 Wait 24 hours before deciding a missed return on Eugene’s staging site
c76c1c1313bf3570b1ac77710acf7bddfb29e252 Check both staging origins against the reviewed five-commit baseline
e78e462b44a431886ef99411bd59f6584e75a50b Retire superseded RSC requests only on document replacement
e54581d4a6357eb65c93d5a01b83dfbbb6ed08c3 Coordinate overdue investigations and revision-bound return findings in isolation
7625e7da10e24523242c8752308df4b9d0f83782 Record reviewed Admin return revision input in the route inventory
ab749ad4598b357f0b813005a677e7e0984d49fb Serialize renter pickup refusal with custody and exact simulated hold release
f9a642b6b23b48bbfaab838c8ed4d78eb4427654 Show bilingual pickup inspection, decline and private receipt details
840546273ac97bbc3c0b64fd6a525cfe15275419 Verify restored return challenge before asserting physical receipt controls
22422607b371b528cea6d3cd209d5965a992be6e Finish the rental refresh and retire the copied mobile session before logout assertions
c5bd940697430643f231da32457298b3ebc824c6 Check the dispute POST and resulting navigation before reading both booking views

M	app/admin/trust/page.tsx
M	app/api/admin/trust/route.ts
M	app/api/bookings/[id]/attendance/route.ts
M	app/api/bookings/[id]/meetup/[operation]/route.ts
M	app/bookings/[id]/page.tsx
M	components/admin/trust-reviews.tsx
M	components/booking-actions.tsx
M	components/meetup-verification.tsx
M	components/rental-evidence-form.tsx
M	components/rental-evidence.tsx
M	components/trust-handoff.tsx
M	docs/admin/ADMIN_ENTRYPOINTS_PROFESSOR_DEMO.json
A	docs/rental/stephen-stabilization.md
M	lib/admin/data.ts
M	lib/i18n/catalogues.ts
A	lib/meetup/decline-ledger.ts
A	lib/meetup/pickup-decline.ts
M	lib/meetup/service.ts
M	lib/rental-custody.ts
M	lib/trust/attendance.ts
M	lib/trust/ledger.ts
M	lib/trust/policy.ts
M	lib/trust/service.ts
M	package.json
A	tests/dev-navigation.test.ts
M	tests/disputed-return.integration.test.ts
M	tests/localization.test.ts
M	tests/meetup.integration.test.ts
M	tests/mrt-integration.ts
M	tests/rental-browser.test.ts
M	tests/rental-lifecycle.integration.test.ts
M	tests/staging-database.integration.test.ts
A	tests/staging-origin-dependencies.test.ts
A	tests/staging-return-screens.test.ts
A	tests/support/decline-proposal-tests.ts
A	tests/support/decline-proposal.ts
M	tests/support/dev-navigation.ts
A	tests/support/local-staging-guard.ts
A	tests/support/return-proposal-tests.ts
A	tests/support/return-proposal.ts
```
