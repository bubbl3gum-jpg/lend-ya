# Device-only first sign-in photo comparison

This guide covers the professor demo and sites without photo storage. The consolidated Railway sites require [encrypted photo storage during registration](../signup-photo-review.md). New members on those sites complete the comparison before account creation.

An ordinary account can open the camera from `/account/verification` when the app has its local model assets. The same comparison can appear once for a new owner or renter at first sign-in. It compares the portraits on that device. It cannot authenticate a passport or card, establish certified liveness, or grant verified status.

## Setup

### Private Railway staging

The review candidate uses the validated `STAGING_ORIGIN` after checking the restricted database. Both named web services require the same existing `SIGNUP_PHOTO_KEY` and the prepared camera assets. See [signup photo review](../signup-photo-review.md) for the separate registration flow and v2 consent. Use synthetic fixtures only.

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

## Optional test phone on staging

A consenting member can supply a test number on registration or sign-in. The first value is stored separately under the account ID, encrypted, until account deletion. Sign-in still requires an email and password. The phone is unverified and cannot reset passwords. The server checks the web origin and restricted role. The database checks that registration or session creation happened in this transaction.

Only v2 phone records include permission for an investigating Admin to view them after the response period of a confirmed missing return. The booking and audit checks also apply when no photos exist. A v1 record cannot be upgraded by editing its version. See [joint review](../railway-consolidation.md) for key separation.
