# First sign-in photo comparison

An ordinary account can open the camera from `/account/verification` when the app has its local model assets. The same comparison can appear once for a new owner or renter at first sign-in. It compares the portraits on that device. It cannot authenticate a passport or card, establish certified liveness, or grant verified status.

## Setup

### Private Railway staging

The web service uses the validated `STAGING_ORIGIN` automatically after the restricted database check. The camera works without an extra variable. Encrypted account storage requires a separate web service key. A conflicting `PHOTO_ONBOARDING_ORIGIN` or missing camera assets stop startup before the health check succeeds. The deployment prepares the models at build time. Keep the invitation gate in place.

Register a fresh member and choose **Start face comparison** on the dashboard. Consent to open the camera, photograph the document, take a selfie with the same document and follow the movement instruction. A cancelled or unsuccessful attempt remains pending. Once the comparison succeeds, choose **Continue** and sign in again to check that the prompt has cleared. Accounts created before this release can use **Account → Face comparison & trust** at `/account/verification`. They are not enrolled retroactively.

### Other deployments

1. Run `npm ci`, `npm run db:generate` and `npm run face:prepare`. Prepare the assets before the application starts and include `public/practice-face/` in the deployment. The preparation script checks the two model digests and installs the browser runtime.
2. For a regular app environment, use the standard Prisma `npm run db:migrate` workflow on the intended database with the migration principal. Migration `20261214120000_photo_onboarding` adds one empty table. A restricted application role needs `SELECT`, `INSERT ("userId")` and `UPDATE ("completedAt")` on `"PhotoOnboarding"` plus the existing ordinary user, staff association, reviewer and session reads. Provision grants separately.
3. To show the first sign-in step, set `PHOTO_ONBOARDING_ORIGIN` to the exact HTTPS origin, for example `https://app.example`, with no path or trailing slash. Preserve the original Host and Origin through the proxy. Development also accepts an HTTP loopback origin. Leave the setting unset to keep comparison voluntary. The isolated `npm run demo:professor` launcher takes care of its own migration, limited grants and origin and checks its workspace ownership.
4. Sign up a new ordinary user. The dashboard, listing view and listing creation page should show the camera step. After completion sign out and back in to confirm the app no longer prompts. The account page remains available to repeat the comparison.

## What persists

Registration adds a pending row in the same transaction as the user and session. An origin with no account photo key, including the standard isolated professor launcher, keeps only the first completion time. The older development simulation is independent and cannot upload pictures. These paths never create a private photo record.

### Matched photos on private staging

The **web service only** uses `ACCOUNT_PHOTO_KEY`, a dedicated random 32-byte secret encoded as 64 lowercase hexadecimal characters. Keep it separate from PostgreSQL, the mail service, other signing keys and client settings. Preserve it through deployments. Losing or changing the key makes previous photos unreadable, so key rotation requires a separate controlled migration. Never commit or print the key.

Before capture the member sees the storage notice and must opt in. The browser checks the ID, the selfie holding the ID and the prompted movement. Pressing **Compare faces** sends only the two original, unmirrored photos to the same origin after a local match. The additional movement frame stays on the device. A failed comparison, denied camera or cancellation before submission leaves no photos on the server. Leaving after submission may race a completed save.

The server authenticates the current ordinary account and checks the origin, session-bound step and consent version. It limits each image to 2 MiB, strips metadata, normalizes JPEGs and repeats the three-portrait comparison and held-document layout check in an isolated, credential-free process. The comparison does not retain face templates or scores. The server does not see the movement frame and cannot attest liveness, document authenticity, possession or legal identity. No verification flag, badge, trust score, payment, booking or marketplace permission changes.

The encrypted pair and the pending completion time are saved in one transaction. The user ID comes from the active session. Existing members can opt in at **Account → Face comparison & trust**. No previously cleared images can be recovered. Retrying a saved request cannot overwrite or extend a record. Additional comparisons while a pair exists stay on the device.

The `AccountPhotoPair` table references `User.id` with deletion cascading. It contains the two AES-256-GCM ciphertexts bound to the account, photo purpose and receipt, an opaque keyed retry receipt, consent version, save time and expiry. The web role can check receipt metadata but cannot select either photo or update the record. There is no member, admin or public photo reader. No images go to listing storage, booking evidence, chat or an external verification service.

The active database retains the pair for 30 days. An indexed expiry sweep runs at web startup and hourly while the service is awake. A sleeping service catches up at startup. Expiry preserves the onboarding timestamp. After expiry an account can opt in again at its next voluntary comparison. Backups have their own retention schedule. Before wider use, review the retention policy, privacy notice, data access and deletion procedures, key custody and backup lifecycle.

Migration `20261215000000_account_photo_pair` creates the empty table. Staging predeploy applies the web-role grants and row policies. The staging web container includes `scripts/staging-photo-check.ts`, tsx, Sharp, ONNX Runtime and the pinned models. Grant no photo access to additional roles. If processing is unavailable, the form offers a retry. An ordinary local professor demo does not require this key or permission changes.

Use synthetic fixtures to test the feature. Run `node --import tsx --test tests/account-photos.test.ts tests/account-photo-check.test.ts` after model preparation. The restricted-role suite is `STAGING_TEST_PG_BIN=/path/to/postgres/bin node --import tsx --test tests/staging-database.integration.test.ts`. The existing `npm run test:local-face-practice` suite includes a separate opt-in browser case with a disposable key and database.
