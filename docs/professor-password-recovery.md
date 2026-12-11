# Password recovery in the professor demo

The sign-in page links to **Forgot your password?**. Use the synthetic email configured for this workspace. Select **Request recovery email**, open the latest recovery message in the workspace’s private inbox, and copy its full link into the same computer’s browser. Choose a new password, then sign in again. The original password and previous device sessions lose access after the reset commits.

Local delivery requires a running app and a separate worker with the same environment and checkout directory. The ordinary worker command is `npm run email:worker`. The local message folder is `.test-artifacts/<workspace-id>/inbox/`. Each text file is a complete generated email private to the current OS user. The link expires after 30 minutes, can be used once, and is superseded by a new issue. A second request for the same email is subject to a one-minute cooldown. Opening the link prepares the form. Submitting the new password consumes it. Refreshing clears the token from the form, so reopen the latest message if needed.

## Operator bindings

For the local worker and app, use `NODE_ENV=development`, `RECOVERY_EMAIL_MODE=local-inbox`, an exact loopback `RECOVERY_APP_ORIGIN`, a synthetic `RECOVERY_EMAIL_FROM` and `RECOVERY_EMAIL_TEST_RECIPIENT` ending in `.test`, and the same privately generated 32-byte base64 `RECOVERY_EMAIL_ENCRYPTION_KEY`. `DATABASE_URL` and `MRT_TEST_DATABASE_URL` must match the same local `hustlen_test_*` database. The verified database ownership marker must match the 24-hex-digit `MRT_TEST_RUN_ID`. The local worker writes mode-0600 messages into a mode-0700 inbox and uses no external provider. Keep it private and remove local messages when the workspace is retired. Automated acceptance deletes the messages it opens.

External delivery is disabled by default. Using Resend requires explicit configuration of a sending-restricted `RESEND_API_KEY`, `RECOVERY_EMAIL_MODE=resend-test` with an approved exact `RECOVERY_EMAIL_TEST_RECIPIENT`, or `resend-production` with a verified sender domain. Both require `RECOVERY_EMAIL_FROM`, a stable `RECOVERY_EMAIL_ENCRYPTION_KEY`, the genuine `RECOVERY_APP_ORIGIN`, and the worker. Public origins require HTTPS and a `RECOVERY_TRUSTED_IP_HEADER` overwritten by the trusted ingress. Provider acceptance records submission. Only a received external message can establish live inbox delivery.

## Implementation and acceptance

The recovery and email migrations, hashed single-use credentials, database-backed rate limits, encrypted outbox, worker, and fragment-only request/reset pages were adapted from `7700f4538f1c6bc70373c5d3f483ac7aabb0f86e`. That source referenced an unfinished acceptance command. This candidate supplies `npm run test:professor-recovery` through the isolated runner. Registration, sign-in and reset retain the checkout’s raw 8–128-code-unit new-password policy and existing legacy sign-in behavior. Account eligibility is rechecked at issuance, queued processing and reset. Accounts with an Admin role, staff association or reviewer record cannot recover via this flow. Recovery leaves suspensions and marketplace authority intact.

The test uses the ordinary sign-up, sign-in and recovery screens, real workers and a private file inbox, validates expiry, role elevation, replay and revocation, and checks logs for the generated test secrets. Its redacted result is `.test-artifacts/<run-id>/professor-recovery.json`.

## Isolated verification ledger

The recovery source change is `71067c7`; `103dc0f` wires the isolated runner. Chromium used `/usr/bin/chromium` against PostgreSQL 17 on loopback 55433 with a new `hustlen_test_prof_recovery` for each run. Run `MRT_BROWSER_PATH=/usr/bin/chromium MRT_TEST_DATABASE_URL="$your_fresh_test_database_url" npm run test:professor-recovery`. Each reported attempt removed its owned test database. Recovery message contents and credentials are excluded from this ledger.

| Run under .test-artifacts | Outcome |
| --- | --- |
| `f1ec9c367e677cba65d2afed` | Reached registration and second-device sign-in, then timed out before recovery submission. Also observed a temporary incomplete dashboard import during concurrent work. The test now targets the hydrated forgot-password form after navigation. |
| `08e85e89b8eff58956389ad1` | Timed out while the cold register page compiled. Added explicit HTTP route startup checks. |
| `674d6db4035b50a0232b5e89` | Cold register compilation exceeded the interactive timeout again. Gave cold HTTP compilation its own timeout and retained the interactive control limit. |
| `c5b91703b1023ed7ec34a307` | A neutral browser HTTP 202 and an encrypted pending recovery message were recorded. The browser test stalled before reading its inbox and was stopped. The test now checks the HTTP status and visible acknowledgment directly. Independent API comparisons verify the actual neutral response body. |
| `e99dc2e62f92b8635ca11756` | PASS. Both recovery migrations deployed in the 38-migration chain. The six checks in `professor-recovery.json` passed, including denied staff/Admin/reviewer recovery, two-session revocation, old-password denial, fresh login, expiry and replay. Real local inbox files were removed at the end. One browser test passed in 74.7 seconds. |

`node --import tsx --test --test-isolation=none tests/email.test.ts tests/recovery-link.test.ts` passed eight checks covering encryption, local-workspace restrictions, token parsing, link construction, provider idempotency and bounded error handling. Provider calls in that suite used an injected test transport. The external sender and real inbox delivery were not exercised.

The existing authenticated-password-change regression also ran with `MRT_BROWSER_PATH=/usr/bin/chromium MRT_TEST_DATABASE_URL="$your_fresh_test_database_url" npm run test:password-change` on the same isolated server. Run `da360a66d2a5898275937280` timed out on a five-second dashboard assertion after a successful browser login while the route compiled. Run `77b74e11b825d9d6980a4183` hit a transient missing control rectangle during a language/theme switch. The revised assertions require the actual successful login response and exact dashboard document, and all three password fields plus the submit button to meet the original 44-pixel touch target after the new preferences are applied. This also avoids printing a password form snapshot on navigation failure.

Run `403aee9132cbe8f55c740289` passed the development regression in 81.6 seconds. Its `password-change.json` records actual credential changes, session revocation, audit rollback, concurrent operations, permission denials, bilingual controls and preservation of unrelated input. The runner removed its owned database.
