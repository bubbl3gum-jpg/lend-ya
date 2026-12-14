# Password reset by email

The professor launcher supports Gmail and Resend. The worker sends each reset link to the address registered in the current workspace. There is no folder fallback or forwarding to a test mailbox. The prepared demo accounts have reserved addresses. Admin, staff and reviewer accounts cannot use self-service recovery.

## Send from Gmail without buying a domain

1. Sign in to a dedicated **@gmail.com** account. Turn on [2-Step Verification](https://myaccount.google.com/signinoptions/two-step-verification) and create an [app password](https://myaccount.google.com/apppasswords) named Lend-Ya. Google can restrict this option for some accounts. [Google’s guide](https://support.google.com/accounts/answer/185833) explains availability.
2. Stop the professor app with Control-C. From the project folder, install the updated dependencies with `npm ci` and run `npm run db:generate` once after updating.
3. Run `npm run mail:setup`. If replacing the old personal inbox setting, answer **y**. Choose **3**. Enter the dedicated Gmail address, press Return, then paste the app password and press Return. Both inputs stay hidden. Spaces in an app password are fine. Keep your usual Google password, app password and reset links private.
4. Setup checks sign-in with Google over TLS. It sends no email. If Google refuses sign-in, settings stay unchanged. Check that the app password belongs to the dedicated account and that the network allows outgoing SMTP on port 465.
5. Resume the same database and test a reset using the steps below. The sender needs no Lend-Ya account. The recipient needs no Google or Resend account.

Google can retain messages in Sent, including live reset links. Restrict access to the sending mailbox and revoke the app password if exposed. Gmail account limits and spam filtering apply. This option is limited to the owned development workspace on one computer. A hosted deployment still uses the separate production settings below.

## Try on one Mac

Run the saved `npm run demo:professor -- --resume ID` command with the workspace ID printed on startup. This keeps your accounts and starts the worker automatically. Omitting the ID creates a separate database.

1. Use an ordinary account registered in this workspace with a real address you control. Sign out, choose **Forgot your password?**, enter that address and choose **Request recovery email**.
2. Open **Reset your Hustlen' password** from the recipient inbox on this same Mac while the app is running. The link leads to a separate `/reset-password` page. Localhost links opened on a phone point to the phone itself.
3. Choose a new password, sign in with it and check for a separate password change notice.

Setup writes a Git-ignored `.env.professor.local` with owner-only permissions. Only the private setup process and the worker use the sending credential. The web app receives no sending secret. Run `npm run demo:professor -- --check-mail` to check the saved mode and file format locally. This command does not contact the provider.

## Resend options

Create a **Sending access** key at [Resend](https://resend.com/api-keys). Run `npm run mail:setup` and choose one of the two options below. Paste the key only at the hidden prompt. Resend setup checks the local format. Confirm provider acceptance through the reset flow.

| Setup option | What to enter | Who can receive email |
| --- | --- | --- |
| 1 · Personal inbox | Your Resend sign-up address | Only that exact address, once registered in this workspace. Uses Resend’s built-in sender `onboarding@resend.dev`. No domain needed. |
| 2 · Verified domain | A sender address on a [domain verified by Resend](https://resend.com/domains) | Every eligible account, at its own registered address. Use a key scoped to your domain. Disable click and open tracking for password recovery. |

To switch providers, stop the launcher, run setup again, confirm replacement of the mail settings and resume the same workspace. Request a fresh link. Messages queued under another sender are cancelled.

## How the app checks the address

The server trims and lowercases the address like registration, checks the current database and its account permissions, and applies the configured delivery restriction before creating a reset credential. It rechecks the saved recipient before contacting Gmail or Resend. An unknown address, a reserved demo address or a protected account gets no reset link. The response stays the same so strangers cannot look up account membership. A database match alone cannot prove someone controls the mailbox. They must use the single-use link to reset the password.

If the page says email is unavailable, check the launcher output. Once configured, the terminal reports provider acceptance or delivery issues without printing addresses, links or keys. Gmail delivery with an uncertain result is never retried automatically. Check the inbox and spam folder before requesting a fresh link. Personal mode requires the same mailbox used to sign up for Resend. Provider acceptance still needs a separate inbox check.

## Hosted application

Use the ordinary app with a trusted HTTPS origin. Configure both the web service and a dedicated `npm run email:worker` process for the same database. Inject the following through the deployment secret manager.

| Setting | Value |
| --- | --- |
| `RECOVERY_EMAIL_MODE` | `resend-production` |
| `RECOVERY_APP_ORIGIN` | Exact public HTTPS origin without a path |
| `RECOVERY_EMAIL_FROM` | Plain address at the verified domain |
| `RECOVERY_EMAIL_ENCRYPTION_KEY` | Stable private random 32 bytes encoded as base64, shared between web and worker |
| `RECOVERY_TRUSTED_IP_HEADER` | `x-real-ip` or `cf-connecting-ip` set by the trusted ingress |
| `RESEND_API_KEY` | Sending-only key in the worker environment only |

The ingress must strip and overwrite the selected IP header and block direct connections that evade it. Leave `RECOVERY_EMAIL_TEST_RECIPIENT` unset. Deploy existing migrations through Prisma. Coordinate web and worker restarts. Stop any old worker before switching modes, senders, origins or encryption keys. Never mix workers with different configurations on a shared outbox. Drain pending messages before changing keys.

## Interpreting the result

The request checks for a recent, unpaused worker matching the mode, sender, origin, recipient restrictions and encryption key. A neutral confirmation protects account privacy. It does not guarantee delivery. Provider acceptance confirms submission. Confirm receipt in the mailbox itself. If mail is missing, check the correct workspace, the sender verification and API key permissions, worker health, the provider delivery status, spam filtering and rate limits. Never paste the reset link or full provider responses into a report.

The link lasts 30 minutes, works once and is replaced by a newer issued link. A successful reset revokes existing sessions. The original account, bookings and evidence remain intact. A test-only local adapter remains available to the isolated browser regression suite. Setting `RECOVERY_EMAIL_MODE=disabled` in the professor settings file and restarting turns recovery off.
