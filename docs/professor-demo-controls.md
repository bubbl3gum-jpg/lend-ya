# Professor demo on one Mac

## Open your saved workspace

Use the same checkout, PostgreSQL container and **resume command** from your previous professor demo. The earlier three-window testing panel uses a different workspace. Running without a resume ID creates a fresh disposable database. If the Docker port changed, refresh it with the [desktop setup steps](professor-desktop-demo.md) before resuming.

On the first switch from the local face practice branch, stop the old launcher with Control-C. Run each line separately.

```sh
cd ~/lend-ya-professor-demo
git fetch origin feature/stephen/professor-demo-controls
git switch -c feature/stephen/professor-demo-controls FETCH_HEAD
```

If the branch is already on your Mac, use `git switch feature/stephen/professor-demo-controls` and `git merge --ff-only FETCH_HEAD` after fetching. Dependencies and models are unchanged from the prepared local face practice checkout. For a new installation, run `npm ci`, `npm run db:generate` and `npm run practice:prepare` first. Use the exact login address printed at startup. Use separate browser profiles for the three accounts.

**Forgot the Admin login?** The email is `admin@example.test`. In Finder press Shift–Command–G and paste `~/lend-ya-professor-demo/.test-artifacts/`. Open the folder named for the workspace printed at launch, then `sign-in.txt`. Use the ADMIN line privately. Keep it off the projector. Save it in Passwords on your Mac. Resuming the same workspace recreates this file from the private workspace keys. It does not reset changed passwords. Losing the entire workspace or its private keys is different from losing this file. Never share those files. Admin, staff and reviewer accounts are ineligible for email recovery.

## Try the handoff

1. Sign in as Admin. At the top of **Overview**, switch **Developer Mode** on. One switch covers all ordinary participants in this local workspace, including new accounts. Close the Admin tab if you like.
2. Request and accept a booking normally. The owner takes the required fresh preparation photo. On the booking, either person chooses **Use current location for testing**. Allow location access in both browser profiles.
3. The other person chooses **Agree to this test location**. At the temporary meeting point, both click **I’ve Arrived**. If the reading is inaccurate or outside the area, allow precise location and try again nearby. The agreed MRT station stays on the booking.
4. For pickup the owner displays the actual QR. The renter scans it and confirms physical receipt and the condition record. For a one-laptop rehearsal, photograph the QR with your phone and show that photo to the laptop camera. Renew expired codes in the issuing window. Close the camera in the other window first.
5. For return, repeat the location and check-in steps. The renter submits the return condition and displays the QR. The owner scans, explicitly receives the item and performs the separate inspection.
6. **Clear test location** cancels that temporary point. Switching **Developer Mode** off clears all current demo points and returns the booking screens to the ordinary rules. Allow the next automatic refresh. The Admin switch starts off on every launch. No participant needs to restart, enter coordinates or copy a booking number.

![Admin with Developer Mode off](professor-controls/admin-off.png)
![Admin with Developer Mode on](professor-controls/admin-on.png)
![Setting a pickup location](professor-controls/pickup-set.png)
![Acknowledging a simulated pickup](professor-controls/pickup-agree.png)
![Return requires its own point](professor-controls/return-set.png)

## First sign-in

A new ordinary demo account sees a one-time exercise on the dashboard and rental entry screens. Existing participants can open **ID photo practice & trust → Try sample portrait comparison**. Admin is excluded. Use a SAMPLE template with a permitted practice portrait. Never use a real identity document.

![First sign-in exercise](professor-controls/first-sign-in.png)

Photograph the template with the card outline, square code and bottom strip visible. Hold the same sample card beside your face, follow the randomized movement prompt and compare both portraits. Retake an unclear or different portrait. A cancelled attempt can be restarted. After **Practice complete**, select **Continue**. [How to prepare the sample card](identity/HELD_CARD_REVIEW.md#try-the-first-review)

The comparison runs in the browser. Only a session-bound completion acknowledgement goes back to the server. No picture, score or face embedding is uploaded. This is a demo onboarding requirement. A modified client can claim completion. It confers no verification, trust, badge, sign-in or rental permission. Real identity verification still needs document authenticity checks and a validated liveness service. Keep ordinary password login.

## Password resets

By default, Bob’s `bob@example.test` messages go to the private inbox in the workspace folder. The login page points to **Forgot your password?**. The recovery screen explains the active delivery mode.

To enable real email, an operator must supply a verified Resend sending domain and a sending key. Keep the key out of chat, Git, terminal history and the browser. From the checkout root on your Mac, open an owner-only file once and save the settings privately.

```sh
touch .env.professor.local && chmod 600 .env.professor.local && open -e .env.professor.local
```

Replace the sender and key placeholders in this file.

```dotenv
RECOVERY_EMAIL_MODE=professor-resend
RECOVERY_EMAIL_FROM=your-sender@your-verified-domain
RESEND_API_KEY=your-private-resend-sending-key
```

Resume the launcher after configuring delivery. It starts the mail worker automatically and prints the delivery mode. Eligible ordinary registered addresses receive their own email. Reserved domains stay off the provider. Bob still uses his private inbox. Use a consented test mailbox. Open the delivered link on the **same Mac** with the demo running because it points to loopback. Resend acceptance alone cannot establish inbox delivery. Set the file’s mode value to `local-inbox` and restart to disable external delivery. The hosted production mode still requires its own HTTPS origin, trusted proxy and sender configuration.

## Operational boundaries

The launcher adds two private tables in the existing owned `manual_panel` schema and limited grants to the runtime role. It applies no new shared Prisma migration. Existing registrations, rental records and photos are preserved. Only new signups receive a `manual_panel.onboarding` row. It stores only the account ID and completion time. The browser can report completion only in the matching session.

The active Admin API checks ownership, loopback origin, JSON, a custom header and a current revision. `manual_panel.location_event` records each startup reset and each switch change, actor, time and revision. The runtime can append events but cannot rewrite them. Participant operations lock the booking first, then take a shared transaction lock on the mode when using a demo point. Admin changes take the exclusive mode lock. A fresh revision, stage and random centre generation prevent old permissions becoming valid after a toggle, receipt or restart.

Coordinates stay in the single dev server’s memory for up to one hour. The ordinary freshness, distance and accuracy rules still apply around that point. A simulated reading is stored as UNAVAILABLE with reason TEST_LOCATION. Meetup events separately record the creator, acknowledgement, check-ins and manual revocation without GPS coordinates. A simulated check-in never proves an MRT arrival or changes the original station. Switching off invalidates pending simulated challenges and receipts, including a QR already scanned and awaiting receipt. Completed custody history remains intact. For a rollback, switch off, stop the launcher and return to the previous checkout. Preserve the workspace and both private tables.


## Automated review

Starting revision `c62bbd08837fda46287208e20d650e2594f55978` on `feature/stephen/local-face-practice`. Review branch `feature/stephen/professor-demo-controls`. Implementation commit `eed7da3644e8a5c2f6fd233d847e14f0d69026ff`. Linux, Node 24, local PostgreSQL, headless Chromium and synthetic records only. Browser runs used `MRT_BROWSER_PATH=/usr/bin/chromium`. The isolated runner used a unique local `MRT_TEST_DATABASE_URL` with a fresh `hustlen_test_controls_` database name for each invocation. The professor tests allocate their own random databases and restricted application users.

| Command | Observed result |
| --- | --- |
| `npm ci --prefer-offline --no-audit`, `npm run db:generate`, `npm run practice:prepare` | Installed locked packages, generated the Prisma client and verified the local models. |
| `node --import tsx --test tests/portrait-workspace.test.ts tests/professor-workspace.test.ts tests/meetup-test-location.test.ts` | 11 passed, covering ownership, runtime permissions, expiry, revocation and proximity. |
| `npm run test:professor-controls` | 2 passed. Isolated three-account browser and API flow, plus recovery to two distinct accounts using an intercepted Resend HTTP transport. The launcher and worker never received a live provider key. |
| `node --import tsx --test --test-concurrency=1 tests/practice-sample-card.test.ts tests/local-face-practice.integration.test.ts tests/practice-camera-frames.test.ts` | 5 passed. Virtual camera frames with fictional portraits, real local model inference, wrong face, missing card, denied and interrupted camera, stationary movement, model failure, no observed image storage or upload, one-time completion and fresh sign-in. |
| `npm run test:professor-recovery` | Passed the real local worker and reset-link journey, privileged exclusions, rate limits, invalid and expired links, old-password denial, change notice, session invalidation and log checks. |
| `npm run test:unit` | 239 passed on rerun. |
| `npm run typecheck`, `npm run lint` | Both passed. |
| `npm run test:login-navigation` | 7 passed. Covered registration, Admin destination, failed sign-in, logout and login in independent browser sessions. |
| `npm run test:meetup-camera` | 8 passed on the separate rerun with browser camera fixtures. Covered generated QR decoding, separate receipt, return and inspection, interrupted and invalid camera input, and camera cleanup on navigation. |
| `npm run build:verify` | Isolated normal migrations and production build passed. |
| `node --import tsx scripts/professor-demo.ts --resume ID` | Two launches of a new owned test workspace. Both started the worker and authenticated the synthetic Admin. Removing the test sign-in file between runs recreated the same private login with mode 0600, preserved the port and reset the previous ON setting to OFF. |

The Admin and booking images above show real application controls with simulated browser geolocation. The location test used the ordinary API for booking, acceptance, synthetic preparation image, QR issuance, redemption and separate receipt. It checked off-site denial, one-sided consent denial, stale switch requests, foreign origin and role rejection, and both stage-specific locations with Admin closed. A pre-scan switch-off rejected redemption. A further run switched off after scanning, rejected the pending receipt, then completed pickup and return with fresh checks. The database retained the station and recorded the simulated events.

A separate configuration check in a temporary directory called `professorMailSettings()` with a dummy key. It ignored ambient credentials, loaded a private file, rejected a group/world-readable file and honored a switch back to local delivery.

### Earlier attempts

* The first camera regression run passed the handoff journeys but missed the existing five-second dashboard navigation assertion during camera cleanup. The server logged a dashboard compilation. The same command passed in isolation without changing the test, its timeout or the application. Timing sensitivity under concurrent load remains possible.

* The initial location test passed an unsupported file wrapper to Playwright. Passing the normal multipart FormData fixed the test. The next two runs passed, followed by a passing run with the stronger post-scan revocation check.
* The first broad unit run had two failures out of 239. The new Admin route needed an inventory entry. Its digest now participates in the existing guard test. An unrelated 20 ms vision adapter timeout assertion also failed under parallel load and passed unchanged on the separate rerun. That timing sensitivity remains.
* One new-account camera exercise rejected a generated card. The original decoder rejected 12 of 300 controlled fictional-portrait images. Cropping and a different QR version still missed 10 and 4 images respectively. Both experiments were discarded. The final generator checks the blank artwork at both guide sizes and changes the QR mask when needed. The same 300 cases passed. The actual capture still requires the correct random marker and separate stripe.

Physical Mac webcam, Android camera, phone-to-laptop scans, real GPS accuracy and live email delivery remain external checks. No production identity provider, customer data, production permissions or external messages were used.
