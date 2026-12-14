# Verification record

Source branch `feature/stephen/professor-demo-controls` was clean at `a030e296ec7dad04bd61ea9e966e011a2c89d0cf`. The remote matched when work began. Implementation commit `8132875fa562dc7d3e61646faf7c0d962bbcbcea` is on `feature/stephen/identity-email`. The earlier YuNet and SFace worker came from `eedc118c99110000f24912a1f25f3c61fc29d75d`. The scripted identity simulator has no part in this comparison.

## How the checks ran

The environment was Linux with Node 24, a copy of the starting checkout's installed packages and model assets, local PostgreSQL and system Chromium. No package versions changed. Setup verified model digests from the cached files. Database suites used separate owned synthetic databases via `MRT_TEST_DATABASE_URL`, Chromium via `MRT_BROWSER_PATH=/usr/bin/chromium` and separate Next outputs. The system had no physical video device.

| Command | Result |
| --- | --- |
| `npm run db:generate` and `npm run face:prepare` | Prisma client generated and model hashes verified |
| `npm run typecheck`, `npm run lint` and `npm run build:verify` | Passed, including the isolated production build and all 39 migrations |
| `npm run test:unit` | 245 passed |
| `CHROMIUM_PATH=/usr/bin/chromium npm run test:practice-model` | 10 passed including real model runs on fictional characters, a different held portrait, missing and multiple faces, wrong and stationary movement |
| `node_modules/.bin/tsx --test --test-concurrency=1 tests/email.test.ts tests/recovery-link.test.ts tests/document-continuity.test.ts tests/practice-camera-frames.test.ts` | 12 passed including mail preflight, six synthetic document layouts, shifts, brightness changes and unmirrored crops |
| `node_modules/.bin/tsx --test --test-concurrency=1 tests/portrait-workspace.test.ts tests/professor-workspace.test.ts` | 7 passed including restricted-role registration, credentials, listing publication, legacy onboarding, replay and session binding |
| `node_modules/.bin/tsx tests/run-isolated.ts --professor-recovery-migration` | 1 passed, populated approved UI upgrade from 36 to 39 migrations, status, repeat deployment and unchanged records, sessions and evidence |
| `npm run test:local-face-practice` | Both cases passed on two consecutive complete runs after the wait fix. Real inference on virtual camera frames, no storage or image egress, interruption, missing held ID, failed detector load, mismatch, successful comparison and one-time acknowledgment. Successful ordinary-user cases included Taiwan ID and passport framing. New signup used vertical student ID framing. |
| `npm run test:identity` and `npm run test:identity-production` | 2 passed in each. ARC framing in an ordinary account, permission denial, busy camera, retakes, navigation, camera disposal and unchanged authority. The separate development simulation remains blocked in the production build. |
| `npm run test:account-design` | 1 passed, account navigation, responsive themes, settings and access |
| `npm run test:professor-controls` | 3 passed, Admin location switch, pickup and return protocols with synthetic location and API QR inputs, disabled mail state and two distinct recipients through an intercepted Resend HTTP transport |
| `npm run test:professor-recovery` | 1 passed, explicit isolated test adapter, worker startup, sign-in, browser reset, old and new passwords, session invalidation, replay, expiry, staff exclusion and log review |

## Earlier attempts

- The first document fixture used a test helper that the TypeScript runner transformed into an unavailable browser symbol. Keeping the drawing methods within the evaluated page fixed it.
- The initial camera and identity browser runs reached the five-second screen assertion while the UI was still looking for the portrait. The tests now wait for model completion or a visible failure, then require the expected result. A timeout or an alert still fails the success case.
- Initial command sandbox restrictions on the mail test runner prevented IPC and child process creation. The scoped rerun succeeded. An early browser mail test stalled reading an acknowledgment body. It was interrupted and the form now consumes and validates the receipt. The mail integration passed independently and again with the full controls suite.
- The first production identity build caught a missing `NODE_ENV` in a test subprocess environment. Setting it to `test` fixed that compilation failure. Production identity and a separate clean build then passed.

The [screenshots](README.md) are from passing browser runs on fictional inputs. No external messages, real ID records, production writes or public deployment were used. These checks do not establish accuracy on Taiwanese documents, resistance to spoofing, physical-camera performance, on-site GPS or actual receipt from Resend. See [operator setup](resend.md) and [onboarding limits](onboarding.md) before testing.

## Handheld ID framing follow-up

Baseline `a8b31645962a56b91733e6670dbd8ffa24840d8c` on `feature/stephen/identity-email`. This change affects browser framing only. It preserves the document similarity cutoffs, three-way portrait comparison, prompted movement, data disposal and account permissions.

A synthetic horizontal student ID filled 86% of the first guide, then 122% of the second with a small shift, tilt and shadow. The old matcher accepted the initial shot and rejected the second. The new comparison aligns the layouts at different distances and angles and requires at least 75% overlap of the inner grid. A preview checks the ID region locally about three times per second. Each click checks the actual capture again.

| Command | Result |
| --- | --- |
| `node_modules/.bin/tsx --test --test-concurrency=1 tests/document-continuity.test.ts tests/practice-camera-frames.test.ts` | 2 passed. Includes the previous rejection, shadows, tilted and smaller cards, different layouts, blank cards, isolated portraits and preview alignment on wide and tall sensors. |
| `npm run test:local-face-practice` | 2 passed. The handheld student ID test used a virtual camera with a 20% oversized card and 3° tilt, then 18% and 2° during movement. The actual models ran. Removing the ID changed the hint and blocked capture. Restoring the ID cleared the warning. A mismatch or disconnect did not complete onboarding. Even a match left the account unverified. |
| `CHROMIUM_PATH=/usr/bin/chromium npm run test:practice-model` | 10 passed, including different portraits and incorrect or absent movement. |
| `npm run test:identity` and `npm run test:identity-production` | 2 passed in each, including the isolated production build. |
| `npm run typecheck`, `npm run lint`, `npm run test:unit` | Type check and lint passed. 245 unit tests passed. |

All camera inputs were fictional. The [live guidance screenshot](movement.png) comes from the handheld case. Real webcam focus, glare, image quality and document variations remain hardware checks. No identity images or data were used from a tester. The first preview crop test used an inline helper transformed by the TypeScript runner into a missing browser symbol (`__name`). Reading each pixel directly fixed the test before the passing rerun.
