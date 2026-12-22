# Registration contact checks for founder review

Ordinary signup keeps its existing behavior when the server has no `SIGNUP_CONTACT_*` settings. Any partial configuration blocks registration. The candidate requires a development process bound to the owned loopback staging fixture and [the existing photo signup requirements](signup-photo-review.md). It refuses Railway and production. This proposal has no shared migration or provisioning hook.

## New registrations

1. Enter the account details and an international mobile number. Choose **Send email code**.
2. Enter the email code and choose **Verify email and send SMS**. A successful provider check is required before sending a text.
3. Enter the SMS code and choose **Verify phone**. Changing contact information restarts both steps. Each code step has a ten-minute upper bound, subject to the provider’s shorter expiry and attempt limits.
4. Finish the existing signup photo consent, comparison and submission within twenty minutes. The server still checks the actual image pair. Account creation, contact receipt, encrypted phone number, photo record and session share a transaction. A failure rolls them back together.

Email and phone checks only demonstrate access to those channels. The photo comparison has the limitations in the photo review. These checks confer no verified identity, account privileges or score. Existing accounts are unchanged. The contact receipt does not appear in incident reports, booking evidence, profiles or Admin views.

## Test and security boundaries

Run `node --import tsx --test tests/signup-contacts.test.ts` for synthetic email and SMS provider responses, stage binding, expired or altered proofs, registration protections and missing configuration. The disposable staging database suite also runs `tests/support/signup-contacts.ts`. The proposal creates an insert-only contact table for the restricted application role, probes rollback, replay and denied reads, then drops the synthetic table. No code, sender credential or plaintext phone number is stored there. A keyed receipt binds a single provider verification to one registration. The encrypted phone is bound to the original account ID, email, verification time and receipt. Physical account deletion cascades to the receipt. Preserve keys while records and recoverable backups exist.

## Before any activation

The proposed adapter targets one Twilio Verify service with SMS and an email integration. The isolated test harness injects a fake transport. Real delivery requires separate provider, cost, retention, consent and disclosure review. Do not use live credentials, real numbers or images in the fixture. Confirm provider support, anti-abuse and spending limits, delivery in Taiwan, key custody and rotation, and central database coordination across all signup writers before rollout.

The isolated configuration names are `SIGNUP_CONTACT_MODE` (accepted value `local-verify`), `SIGNUP_CONTACT_ACCOUNT_SID`, `SIGNUP_CONTACT_SERVICE_SID`, `SIGNUP_CONTACT_AUTH_TOKEN` and `SIGNUP_CONTACT_KEY`. The last is an independent random 32-byte secret encoded as unpadded base64url. Never reuse `SIGNUP_PHOTO_KEY`. There is no provider test bypass in the application.

For rollback, remove the contact settings together, leave the original photo policy in place and preserve any established records. The fixture teardown is only for the disposable cluster. Older services and deployments without the signup gate can still register accounts, so coordinated adoption remains a release requirement.
