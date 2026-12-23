# Device-only first sign-in photo comparison

This guide covers the professor demo and sites without photo storage. Eugene’s Railway site requires [encrypted photo storage during registration](../signup-photo-review.md). New members on that site complete the comparison before account creation.

An ordinary account can open the camera from `/account/verification` when the app has its local model assets. The same comparison can appear once for a new owner or renter at first sign-in. It compares the portraits on that device. It cannot authenticate a passport or card, establish certified liveness, or grant verified status.

## Setup

### Private Railway staging

The web service uses the validated `STAGING_ORIGIN` automatically after the restricted database check. No extra variable is needed. A conflicting `PHOTO_ONBOARDING_ORIGIN` or missing camera assets stop startup before the health check succeeds. The deployment prepares the models at build time. Keep the invitation gate in place.

Register a fresh member and choose **Start face comparison** on the dashboard. Consent to open the camera, photograph the document, take a selfie with the same document and follow the movement instruction. A cancelled or unsuccessful attempt remains pending. Once the comparison succeeds, choose **Continue** and sign in again to check that the prompt has cleared. Accounts created before this release can use **Account → Face comparison & trust** at `/account/verification`. They are not enrolled retroactively.

### Other deployments

1. Run `npm ci`, `npm run db:generate` and `npm run face:prepare`. Prepare the assets before the application starts and include `public/practice-face/` in the deployment. The preparation script checks the two model digests and installs the browser runtime.
2. For a regular app environment, use the standard Prisma `npm run db:migrate` workflow on the intended database with the migration principal. Migration `20261214120000_photo_onboarding` adds one empty table. A restricted application role needs `SELECT`, `INSERT ("userId")` and `UPDATE ("completedAt")` on `"PhotoOnboarding"` plus the existing ordinary user, staff association, reviewer and session reads. Provision grants separately.
3. To show the first sign-in step, set `PHOTO_ONBOARDING_ORIGIN` to the exact HTTPS origin, for example `https://app.example`, with no path or trailing slash. Preserve the original Host and Origin through the proxy. Development also accepts an HTTP loopback origin. Leave the setting unset to keep comparison voluntary. The isolated `npm run demo:professor` launcher takes care of its own migration, limited grants and origin and checks its workspace ownership.
4. Sign up a new ordinary user. The dashboard, listing view and listing creation page should show the camera step. After completion sign out and back in to confirm the app no longer prompts. The account page remains available to repeat the comparison.

## What persists

Registration creates a pending row in the same transaction as the user and session. Registrations made with an enabled origin are enrolled even if the model files are temporarily missing. A missing asset suppresses the prompt and the account page reports unavailability. Restoring assets restores existing pending prompts. Removing the origin disables enrollment and the acknowledgment endpoint without deleting records. Users registered without a configured origin stay outside onboarding.

The table stores only a user ID and a nullable completion time. On resume, the isolated launcher also carries over unfinished prompts from older professor workspaces. Previously finished walkthroughs never become verification or trust records. The migration never enrolls existing accounts.

The normal camera UI sends a session-bound acknowledgment after comparison succeeds. `POST /api/account/photo-onboarding` accepts only a JSON object containing `step`. The server checks the origin, current ordinary account and active session, and records the first acknowledged time. Repeat submissions leave that time unchanged. No image, document type, score, biometric template or trust flag belongs in this request or table.

The browser can report completion without proving that a match occurred. No authentication, booking, payment or trust decision reads this receipt as evidence. A production verification decision would need independent validation of document authenticity, liveness and face match, bound to the proper account, attempt and approved document policy.

## Private test number on primary staging

This compatibility release runs on the existing primary staging database. New members must enter a fictional Taiwan mobile or international test number and agree to private storage. The server checks the number, consent and origin before account creation. It uses the existing encrypted version 1 storage in the signup transaction. These records grant no investigator access. The phone is unverified and cannot be used for sign-in or password recovery.

Login requires only email and password and rejects phone fields. Members with and without a saved number can sign in. The web process cannot read, edit or delete a saved phone. There are no shared database changes in this build. The existing database remains on the old policies until both sites can move to the coordinated release together. Do not use this build after that upgrade.
