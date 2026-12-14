# Password reset by email

The app queues reset links for eligible ordinary accounts. Its worker sends directly to each registered address through the Resend API. The professor launcher has no local mailbox fallback. Without a sender, the app remains usable and the reset screen says email is unavailable. Reserved test addresses, including the prepared demonstration accounts, cannot receive real mail. Admins, staff and reviewers remain outside self-service recovery.

## Try on one Mac

1. Sign in to [Resend](https://resend.com/api-keys) and create a **Sending access** API key. Keep the key private. Never put it in chat, a screenshot, source code or a shell command.
2. In the project folder, run `npm run mail:setup`. Choose a sending option below and paste the key only at the hidden prompt. Press Return even though the key stays invisible.
3. Stop the running professor app with Control-C. Run your saved `npm run demo:professor -- --resume ID` command with the workspace ID printed on startup. This keeps your existing accounts and starts the worker automatically. Running without an ID creates a separate database.
4. Use a regular account registered in this workspace with an inbox you control. Register first if needed. Sign out, choose **Forgot your password?**, enter that same address and choose **Request recovery email**.
5. Open **Reset your Hustlen' password** on this same Mac while the app is running. The link points to this Mac. Choose a new password, sign in with it and check for the separate password change notice.

| Setup option | What to enter | Who can receive email |
| --- | --- | --- |
| 1 · Personal inbox | Your Resend sign-up address | Only that exact address, once registered in this workspace. Uses Resend’s built-in sender `onboarding@resend.dev`. No domain needed. |
| 2 · Verified domain | A sender address on a [domain verified by Resend](https://resend.com/domains) | Every eligible account, at its own registered address. Use a key scoped to your domain. Disable click and open tracking for password recovery. |

Setup writes a Git-ignored `.env.professor.local` with owner-only permissions. It performs local checks without sending a message. Run `npm run demo:professor -- --check-mail` to check the selected mode again. The launcher ignores sender settings in the ordinary `.env`. Only the worker receives the sending key.

To switch to option 2, run setup again and confirm replacement of the mail settings. Resume the same workspace. Ask for a fresh link after switching. Messages queued under another sender are cancelled. In personal mode, other users’ messages are never forwarded to the chosen mailbox.

## How the app checks the address

The server trims and lowercases the address like registration, checks the current database and its account permissions, and applies the configured delivery restriction before creating a reset credential. It rechecks the saved recipient before contacting Resend. An unknown address, a reserved demo address or a protected account gets no reset link. The response stays the same so strangers cannot look up account membership. A database match alone cannot prove someone controls the mailbox. They must use the single-use link to reset the password.

If the page says email is unavailable, check the launcher output. Once configured, the terminal distinguishes Resend acceptance, refusal and temporary failures without printing addresses, links or keys. Personal mode requires the same mailbox used to sign up for Resend. Resend acceptance still needs a separate inbox check.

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

The request checks for a recent, unpaused worker matching the mode, sender, origin, recipient restrictions and encryption key. A neutral confirmation protects account privacy. It does not guarantee delivery. Resend acceptance confirms submission to the provider. Confirm receipt in the mailbox itself. If mail is missing, check the correct workspace, the sender verification and API key permissions, worker health, Resend delivery status, spam filtering and rate limits. Never paste the reset link or full provider responses into a report.

The link lasts 30 minutes, works once and is replaced by a newer issued link. A successful reset revokes existing sessions. The original account, bookings and evidence remain intact. A test-only local adapter remains available to the isolated browser regression suite. Setting `RECOVERY_EMAIL_MODE=disabled` in the professor settings file and restarting turns recovery off.
