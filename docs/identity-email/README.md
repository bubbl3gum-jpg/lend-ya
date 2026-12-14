# Face comparison and real reset email

## Open on Stephen’s Mac

Stop the previous launcher with Control-C. In Terminal, run each line separately the first time you switch.

```sh
cd ~/lend-ya-professor-demo
git fetch origin feature/stephen/identity-email
git switch -c feature/stephen/identity-email FETCH_HEAD
npm run db:generate
npm run face:prepare
```

If you already have this branch locally, replace the third line with `git switch feature/stephen/identity-email` followed by `git merge --ff-only FETCH_HEAD`. A new checkout needs `npm ci` before generating the client. The [desktop guide](../professor-desktop-demo.md) covers PostgreSQL and changing Docker ports.

Use your saved **professor** resume command to keep your existing accounts and bookings. `npm run demo:professor` without a resume ID creates a separate workspace. Open the **/login** address printed in Terminal. The port belongs to that workspace. Keep the launcher running.

## Compare an ID with a selfie

New owners and renters see this step at first sign-in on the configured app. An existing participant can open **Account → Face comparison & trust → Start face comparison**. The screens below are from Chromium using fictional camera inputs. You do not need to make or print a card.

1. Select Taiwan National ID, Alien Resident Certificate (ARC), passport or student ID. Choose vertical for a portrait-format student ID. Review the privacy notice, give consent and open the camera.
2. Fit the entire front or passport photo page in the first guide. A small margin is fine. Keep the portrait upright. Remove glare and retry if the camera cannot find a single clear portrait.
3. Open the selfie camera. Put your face in the left guide and hold the same ID in the right one. When you see **ID lined up. Hold it steady.**, select **Start movement challenge**. Move your head in the arrow’s direction, keep the ID still and select **Capture movement**.
4. Check both shots. Retake either or choose **Compare faces**. After a successful first sign-in comparison select **Continue**. Try signing in again to confirm the one-time prompt is gone.

![Choose an existing identity document](choose-id.png)

![Live positioning hint below the preview with a slightly tilted fictional student ID](movement.png)

If the ID looks too large, move just the ID a little farther from the camera. Keep the portrait visible and tilt the card slightly to avoid glare. You can adjust it with the selfie camera still open. The hint checks the position of the ID. The app checks each photo again when you click, then compares faces only after you review both shots.

![Review and retake either capture](photo-review.png)

If the camera is busy, close other camera tabs and try again. If access was denied, allow Camera in site settings and macOS Privacy & Security. Use HTTPS or loopback. Exit to clear the photos. Real webcam focus, lighting, document versions with secondary portraits and phone-camera performance still need device testing.

### What a match means

The app compares the first ID portrait, the centered selfie and the portrait visible alongside the face. It also checks a randomized movement and visual similarity between the two views of the document. This is real model inference on the user's device. Document choice selects framing only. No government, immigration, passport or university database is queried.

An appearance match cannot establish ownership, age, issuer, document validity or anti-spoofing. A moving photo could satisfy the movement check. The model can make mistakes. Student ID is available for photo comparison only and has no special authority. No one receives a verification badge, identity status change or rental permission from the browser. A server-validated check of authenticity, liveness and match under an approved document policy remains necessary for genuine account verification. The historical simulation stays confined to its separate development gate.

[Model provenance and accuracy limits](../identity/PRACTICE_MODEL.md) · [New-account setup and data handling](onboarding.md)

## Receive a real reset email

[Configure Resend once](resend.md). Use a mailbox you control, registered in this same workspace. Choose **Forgot your password?** on the login screen. With the Mac launcher, open the emailed link on that Mac while the launcher is running. Hosted apps use their configured HTTPS origin. The app does not offer local folder delivery as a fallback. Reserved addresses such as `bob@example.test` cannot receive real email.

[Verification record](checks.md)
