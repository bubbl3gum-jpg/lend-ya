# Password reset by email

The app queues reset links for eligible ordinary accounts. Its worker sends directly to each registered address through the Resend API. The professor launcher has no local mailbox fallback. Without a sender, the app remains usable and the reset screen says email is unavailable. Reserved test addresses, including the prepared demonstration accounts, cannot receive real mail. Admins, staff and reviewers remain outside self-service recovery.

## Try on one Mac

1. Verify a sending domain in Resend. Obtain a sending-only key for that domain. Disable link tracking and open tracking for recovery mail. Keep secrets out of chat, screenshots and Git.
2. In the project folder, create the ignored settings file with private permissions. If it already exists, keep its contents and edit it in place.

   ```sh
   touch .env.professor.local
   chmod 600 .env.professor.local
   open -e .env.professor.local
   ```

3. Save these three lines as plain text with the last two values replaced privately. Use a plain sender email address.

   ```dotenv
   RECOVERY_EMAIL_MODE=professor-resend
   RECOVERY_EMAIL_FROM=your-sender-address
   RESEND_API_KEY=your-sending-only-key
   ```

4. Run `npm run demo:professor -- --check-mail` to validate the file format and permissions without sending. Resume the same workspace with its saved resume command. For a new workspace use `npm run demo:professor`. It starts the worker automatically.
5. Register with a mailbox you control or use an existing eligible account in that workspace. Sign out, choose **Forgot your password?** and request a link. In the real inbox, open **Reset your Hustlen' password** on the same Mac while the app is running. The link points to the Mac’s loopback server. Choose a new password, sign in and check for the separate change notice.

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
