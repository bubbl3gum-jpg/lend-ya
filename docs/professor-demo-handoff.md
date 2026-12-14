# Professor rental demonstration

## Source and scope

The starting checkout was clean on `feature/stephen/uiux-media-integration` at `6b8a21f1a08ca0e0494d37748f5dec5c431edef9`. It contains the redesigned UI, listing media, participant handoff and fresh owner preparation photo. The available main, contextual UI and manual-testing checkouts had older code. The founders’ unpushed Mac files were unavailable. All implementation and tests used a separate branch and synthetic databases.

## Identity provenance

The search covered 81 published branch heads, one available pull-request head, commit history and GitHub pull-request searches for face match, selfie, identity assurance and eKYC. It found the 13C development simulator, introduced by `13b114330535c0ba8a9066230dba29d9a8f23666` (Git author Stephen Lee). The published branch `feature/identity-assurance-foundation-batch-13c` points to `a7286ab0ba6958504d580723bb5051789b49e6f8`. Comparing the simulator, account route, handler and unit tests to the starting tree found no missing matcher changes or dependencies. Some new candidate commits use the workspace's configured Eugene author name. Those commits record Codex work on this demonstration and are unrelated to the provenance of the 13C implementation.

On the gated identity screen, **Advance** submits a versioned command through `/api/dev/identity`. The handler checks workspace ownership and the signed-in session. At the match step, `SyntheticIdentityStore.apply` reads a named scenario. It returns a retry or simulated result without comparing photographs or writing account verification flags. The ordinary account screen uses the browser camera to capture a sample card and a selfie for local practice. Completing it releases both images and produces **Practice complete**. The simulator receives neither photograph.

No separate Eugene matcher surfaced. Its repository and branch or commit are needed to check it against this baseline. The current source establishes no genuine Taiwan ID/ARC authenticity, portrait match, or liveness decision. [Practice flow and production feasibility](identity/PHOTO_PRACTICE_FEASIBILITY.md)

## Desktop review

The launcher provides ordinary sessions and a private local mail worker. A real handoff requires the configured meeting location, fresh check-ins, valid QR codes and explicit receipt. Automated station coordinates, sample video streams and QR fixtures exercise the software. Physical Mac webcam capture, a phone photograph scanned through the laptop camera, Android scanning and on-site accuracy still need hardware review. [Mac startup and walkthrough](professor-desktop-demo.md) · [Password recovery and worker configuration](professor-password-recovery.md)

## Verification

The test environment used Linux, Node 24.19.0, npm 11.9.0, local PostgreSQL 17 and Chromium 154. Each integration run received a distinct loopback `MRT_TEST_DATABASE_URL` ending in `hustlen_test_…` and an ownership marker. Browser runs used `MRT_BROWSER_PATH=/usr/bin/chromium`. Tests used generated fixture accounts and media. No founder device or live mail provider was available.

| Command | Result |
| --- | --- |
| `npm run db:generate` | Generated the Prisma client. |
| `npm run test:unit` | 239 passed, including the reset-link, worker guard and simulated identity cases. |
| `npm run test:migration` | Passed. Preserved historical rows, cancellation and dispute records, private evidence bytes and original checksums. |
| `node_modules/.bin/tsx tests/run-isolated.ts --professor-recovery-migration` | Passed on first run. The populated UI baseline had 36 migrations. Normal upgrade added two. Repeated deployment preserved credentials, active sessions, the booking, saved preparation photo metadata and all 94 fixture image bytes. |
| `npm run test:professor-recovery` | Passed with two ordinary browser sessions and a real locally delivered email. Both prior sessions were revoked. Old password, replay, expiry and privilege elevation were denied. Earlier runs hit a transitory compile error, cold-route timing or an unbounded test-side response read. Details are in the recovery guide. |
| `node --import tsx --test tests/professor-workspace.test.ts` | Passed. The restricted synthetic runtime registered ordinary accounts and could not set privileged identity fields or change staff credentials. The launcher smoke used normal logins for all three roles, opened Admin and both profiles, resumed at the same URL twice and completed Bob’s reset using the retained inbox message. |
| `npm run test:identity` and `node --import tsx --test tests/identity.test.ts` | 2/2 integrated scenarios and 6/6 unit tests passed. After a scripted mismatch, interrupted liveness check, and scripted success, queries returned false and UNVERIFIED for the same account. The ordinary browser test checked denial, a busy camera, retry, separate retakes, cancellation, leaving the page, stopped tracks, discarded object URLs and unchanged persisted account fields. Earlier failed runs identified a test fixture compilation problem, first-click readiness and a duplicate camera request in development. |
| `npm run test:rental-browser` | 7/7 passed. The owner and renter completed the real request, explicit acceptance, handoff, return and inspection. Saved private photos and prior records survived restart. The separate rejected return required existing case review. The tests also checked historical DST and amounts. |
| `node_modules/.bin/tsx --test tests/manual-testing-panel.test.ts` | 3/3 passed with separate synthetic sessions. Verified both public-profile links and Back, the date-picker field and icon, preserved keyboard input, and recovery from denied/busy camera with form and supporting image retained. Two earlier runs passed 2/3 and hit cold-compilation timeouts. This existing harness was used for automation. The professor launcher opens the ordinary app directly. |
| `npm run test:homepage`, `npm run test:heritage-ui`, `npm run test:localization`, `npm run test:discovery-localization` | Passed 1/1, 1/1, 1/1 and 3/3 respectively. Checked EN and zh-TW, saved appearance, keyboard/touch navigation and silence for an earlier sound opt-in. Failed attempts used a stopped DB endpoint, old landmark selectors or cold redirect timing. Redirect and active-page assertions remain in place. |
| `npm run test:password-change` | Passed with session revocation, audit rollback and concurrent credential changes. Earlier runs reached the auth assertions then failed on cold dashboard navigation and touch geometry during a theme rerender. |
| `npm run typecheck`, `npm run lint`, `npm run build:verify` | Passed on the combined checkout. Type checking initially caught mismatched Playwright declarations and an untyped browser probe. The final run used an owned database and the locked Next 16.4.5 production build. |
| `npm run test:meetup` | Twelve subtests passed, including stale and outside-area check-ins, pickup/return role and evidence gates, single-use challenges, cancellation, disputed paths, separate receipt, inspection and suspended-participant obligations. The full suite reached its 750-second deadline in the browser-camera portion. The failed run is recorded separately from the focused camera suite. |
| `npm run test:meetup-camera` | Separate focused rerun passed 8/8. Chromium decoded the issued pickup and return QR codes using generated video fixtures, verified their challenges and then recorded explicit receipts through the ordinary UI. Tested response loss, invalid video, interruption, cancellation and camera cleanup. Physical optics, Android and onsite GPS remain untested. |

The final combined source used for type checking, lint, 239 unit checks and the production build was `77957303c7e32a04eb2a0f7e5f5c71f7e50ed142`. Evidence run IDs include populated upgrade `f5ead1ff313e7d6d79f63e8e`, local recovery `e99dc2e62f92b8635ca11756`, identity `83ac20f2d3aab3698a0bf52e`, rental browser `7eda15c93aca9e9f3d11b035`, full meetup `b3ccc880c80f0eb5cb33b54b` and focused camera `d0aeb5628f1122697b58143c`. Each run wrote evidence beneath its test checkout’s Git-ignored `.test-artifacts` directory.

## Demo-credit status at the original handoff

For the later Admin grant feature, see the [simulated wallet](simulated-wallet.md). The following describes the original demo.

The booking system records the quoted fee and deposit. This candidate has no spendable demo-credit balance or escrow. Automatic approval review rejected creating the proposed ledger and granting the restricted app login access in a professor workspace. A separate wallet view was retained locally pending that decision. Neither a grant nor a booking debit, payout or refund is presented as implemented. The 1,000 → 200 → 700/300 fixture remains unverified. The existing Q111 boundary also calls for a distinct settlement decision for disputed funds. Neither a QR receipt nor an Admin case closure specifies that allocation.

## Founder review revisions

Existing professor workspaces retain their accounts, bookings and evidence. Stop the launcher with Control-C, pull the professor branch with `git pull --ff-only origin feature/stephen/professor-rental-demo`, and repeat the exact resume command from the original terminal. Resume also reconciles the listing permissions in older professor workspaces.

| Founder observation | Change and check |
| --- | --- |
| Publishing failed with a PNG and Zhongshan selected. | Reproduced HTTP 500. The restricted professor workspace role now has the listing, station and media writes needed by the ordinary create/edit routes. On the same resumed workspace the owner received 201 on publish and 200 on photo replacement. After reload the renter could see the saved media, and a renter edit returned 403. No shared schema migration. |
| The station picker was unreadable in dark mode. | Checked owner and renter pickers in Light, Dark and both System settings. Minimum measured text contrast was 7.29:1 in dark and 5.50:1 in light. The trigger, search, selected row, map, focus indicator and footer follow the theme. [Dark-mode Chromium capture](review/station-picker-owner-dark.png) |
| No recovery message appeared in Gmail. | The owned demo now identifies the test recipient and local inbox before and after submission. Use Bob’s local inbox path from the running terminal. The normal worker delivered a usable local reset link. Live mail needs sender configuration. |
| eKYC was hard to find. | The account menu and settings now open **ID photo practice & trust**. The ordinary two-photo practice is available. The recheck covered 82 published heads and the available pull-request head. The only matching source found in Lend-Ya was the named-scenario simulator at `13b1143`. |

The revision checks passed with `npm run typecheck`, `npm run lint`, `npm run test:unit` (239), `npm run build:verify`, `npm run test:identity` (2), `npm run test:professor-recovery` (1), `node --import tsx --test tests/professor-workspace.test.ts` (2), and `node_modules/.bin/tsx tests/run-isolated.ts --station-contrast` (1 test covering eight combinations). The listing media browser journey (`node_modules/.bin/tsx tests/run-isolated.ts --listing-media-journey`) passed 2/2 on a fresh database on retry. Its first run recorded a hydration error during concurrent development edits; the cause of that one occurrence was not confirmed. Station test development also identified an insufficient intermediate contrast during the Confirm transition, fixed before the passing run. Physical Mac and Android cameras and live email delivery were outside these checks.
