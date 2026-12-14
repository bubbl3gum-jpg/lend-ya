# Password recovery in private Railway staging

Email is optional and off by default. Leave `RECOVERY_EMAIL_MODE=disabled` and omit the worker for a no-mail test. The Mac's professor Gmail option uses a different transport. Keep the local settings and Google app password on that Mac.

## Before enabling email

1. Confirm the staging cost envelope. The worker continuously accesses PostgreSQL even when its queue is empty. A worker checking the queue every two seconds can prevent sleep. Recovery requests fail closed when the heartbeat is older than 30 seconds. An infrequent scheduled worker cannot satisfy this contract.
2. Confirm the managed HTTPS domain and direct Railway ingress. Verify that the edge replaces any supplied `X-Real-IP` with the actual client IP and that there is no unguarded route to the app. The request accepts one valid IP. It never trusts a client forwarding chain.
3. Enable the Gmail API for an OAuth client under the founders' control. Authorize the dedicated sender for offline access with only [the Gmail send scope](https://developers.google.com/workspace/gmail/api/auth/scopes), `https://www.googleapis.com/auth/gmail.send`. Use Google's [OAuth authorization flow](https://developers.google.com/identity/protocols/oauth2/web-server#offline) with a registered redirect under your control. Store the client and refresh credentials privately in the worker service. Never paste secrets into chat, Git or browser-visible settings. Google may expire test grants after seven days. Confirm the authorized account matches the sender because the API sends as the consenting account.
4. Restrict access to the sender's Sent folder, which may contain reset links. Confirm recipients are ordinary registered staging users with inboxes they control. Reserve external tests for explicitly authorized testers.

## Configuration

Both the web service and worker need the restricted staging database login in `DATABASE_URL`, the same verified Railway project and environment, `NODE_ENV=production`, `LENDYA_STAGING=1`, and the same web `STAGING_ORIGIN`. Never supply owner credentials to the worker.

| Variable | Where | Setting |
| --- | --- | --- |
| `RECOVERY_EMAIL_MODE` | Both | `gmail-api` |
| `RECOVERY_APP_ORIGIN` | Both | Exact public web HTTPS origin matching `STAGING_ORIGIN` |
| `RECOVERY_TRUSTED_IP_HEADER` | Both | `x-real-ip` |
| `RECOVERY_EMAIL_FROM` | Both | Plain dedicated Gmail address |
| `RECOVERY_EMAIL_ENCRYPTION_KEY` | Both | Same secret containing 32 random bytes encoded as base64 |
| `RECOVERY_GMAIL_CLIENT_ID` | Worker only | Google OAuth client ID |
| `RECOVERY_GMAIL_CLIENT_SECRET` | Worker only | OAuth client secret |
| `RECOVERY_GMAIL_REFRESH_TOKEN` | Worker only | Dedicated Gmail send-only grant |

Leave `RECOVERY_EMAIL_TEST_RECIPIENT`, `RECOVERY_GMAIL_APP_PASSWORD` and `RESEND_API_KEY` unset. Start one private worker with `npm run email:worker` from a build containing `tsx` and the generated Prisma client. Do not expose a public port on the worker. Keep the same provider, sender, origin and encryption key until the queue has drained. The existing [hosted Resend path](resend.md#hosted-application) remains available with a verified domain.

## Acceptance and shutdown

Use the ordinary Forgot password screen and open the received link on a separate device authenticated to the staging access gate. Confirm the HTTPS origin, change the password, verify rejection of replay and the old password, and check the change notice. Provider acceptance does not prove delivery. Gmail cannot safely replay uncertain sends. If a send is unconfirmed, check the inbox and spam folder before requesting a fresh link.

Disable email by setting the web mode to `disabled` and stopping the worker after pending jobs drain. Revoke the OAuth grant when retiring the test. Keep reset URLs, credentials and provider responses out of logs.
