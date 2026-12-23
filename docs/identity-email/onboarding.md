# First sign-in photo comparison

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

## Optional test phone on primary staging

New members can provide a fictional Taiwan mobile or international test number at registration. Existing members who skipped that field can select **Add a private phone number (optional)** on the sign-in page. Clearing the checkbox discards the entry. Leave it off to sign in normally. A previously saved number stays unchanged, including on retries and concurrent sign-ins.

Email and password are still required. The number is an unverified contact, with no SMS, phone sign-in or phone recovery. Owners, other members and Admin case downloads receive no phone information. The login response includes neither the number nor its presence. The camera consent and device-only photo handling above are unchanged.

Both forms require the primary service, restricted staging binding and a valid encryption key. The database allows the first encrypted insert during account creation or in the same transaction as a new, unexpired session for the same active member. The latter excludes administrators, staff and chat reviewers. The login handler checks origin and verifies the password before session creation. It rechecks the credential under the account lock. If a contact write fails, the new session rolls back. The runtime cannot read, replace or delete a phone record.

The staging installer applies the two insert policies on each release. To roll back sign-in collection, redeploy the previous web revision and have the database owner remove the `first_login_phone` policy from `manual_panel.registration_phone`. Keep existing ciphertext and the original `RECOVERY_EMAIL_ENCRYPTION_KEY` version. Phone encryption uses a separate versioned HKDF context. Future password recovery needs proof of phone ownership and a separate access review.
