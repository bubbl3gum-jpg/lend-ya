# Face comparison and real reset email

## Open on Stephen’s Mac

Stop the previous launcher with Control-C. In Terminal, run each line separately the first time you switch.

```sh
cd ~/lend-ya-professor-demo
git fetch origin feature/stephen/identity-email
git switch -c feature/stephen/identity-email FETCH_HEAD
npm ci
npm run db:generate
npm run face:prepare
```

If you already have this branch locally, replace the third line with `git switch feature/stephen/identity-email` followed by `git merge --ff-only FETCH_HEAD`. Run `npm ci` even on a previous checkout to install the Gmail dependency. The [desktop guide](../professor-desktop-demo.md) covers PostgreSQL and changing Docker ports.

Use your saved **professor** resume command to keep your existing accounts and bookings. `npm run demo:professor` without a resume ID creates a separate workspace. Open the **/login** address printed in Terminal. The port belongs to that workspace. Keep the launcher running.

## Compare an ID with a selfie

In the professor demo, new owners and renters see this step at first sign-in. On sites with [photo storage](../signup-photo-review.md), new members must agree to storage before opening the camera and finish the comparison to create an account. An existing participant can open **Account center → Face comparison & trust**. Choose **Redo face comparison** to add a first pair of photos on sites with storage available. If a pair is already saved, another comparison runs only on the device. The screens below are from Chromium using fictional camera inputs.

The ID camera and both review photos show text the right way round. The live selfie preview starts mirrored. You can switch **Mirror preview** off at any time during the selfie or movement check. Once the guides turn green, hold still for one second. The bar fills as the camera confirms your position and resets if you move out of place. The shutter buttons still work manually. Keep an eye on the message beside the camera or just below it on a narrow screen.

Select your document type, choose vertical for a portrait-format student ID, review the privacy notice and open the camera.

![Choose an existing photo ID](choose-id.png)

### 1. Photograph your ID

Hold up just the front of the card or the photo page of your passport. Keep all four corners visible and tilt the document slightly if there’s glare. When you see **Portrait in view**, hold still for automatic capture. If the preview is blurry, retake it before continuing.

![The camera finds a fictional student ID portrait](card-guide.png)

### 2. Take the selfie

Open the selfie camera. Look straight ahead in the larger box and hold the same ID in the smaller box, photo facing the camera. With the mirror on, your face goes on the right and the card on the left. With it off, the boxes switch sides. If its edges are cut off, move just the ID a little farther away. Wait for **ID lined up · Face centered**. Keep both in place for one second to take the selfie automatically.

![Separate green ticks on the face and ID guides](selfie-guide.png)

### 3. Follow the arrow

Once the arrow appears, you can lower the ID. The app has already taken the selfie with your ID. Lean sideways a little while looking straight ahead. Watch which way your face moves **on screen**. With the mirror on, lean in the direction the arrow points. With it off, lean the other way.

![Direction to move in the preview](move-guide.png)

When the arrow becomes a tick, hold the pose for one second. The movement frame is checked and discarded. If you started too far off center, choose **Restart selfie** to try again with the same ID photo.

![The hold prompt when the movement is far enough](movement.png)

### 4. Review the photos

Check your face and both views of the printed portrait. Retake either shot if needed. Choose **Compare and create account** for a new signup with required storage. Existing members who agreed to storage before opening the camera can press **Compare and save if matched**. For device-only comparison, press **Compare faces**. After a successful first sign-in comparison select **Continue**.

![Review and retake either capture](photo-review.png)

If the camera is busy, close other camera tabs and try again. If access was denied, allow Camera in site settings and macOS Privacy & Security. Use HTTPS or loopback. Exit to clear the photos. Real webcam focus, lighting, document versions with secondary portraits and phone-camera performance still need device testing.

### What a match means

The app compares the first ID portrait, the centered selfie and the portrait visible alongside the face. It also checks a randomized movement and visual similarity between the two views of the document. This is real model inference on the user's device. Document choice selects framing only. No government, immigration, passport or university database is queried.

An appearance match cannot establish ownership, age, issuer, document validity or anti-spoofing. A moving photo could satisfy the movement check. The model can make mistakes. Student ID is available for photo comparison only and has no special authority. No one receives a verification badge, identity status change or rental permission from the browser. A server-validated check of authenticity, liveness and match under an approved document policy remains necessary for genuine account verification. The historical simulation stays confined to its separate development gate.

[Model provenance and accuracy limits](../identity/PRACTICE_MODEL.md) · [New-account setup and data handling](onboarding.md)

## Receive a real reset email

[Configure Gmail or Resend once](resend.md). Use a mailbox you control, registered in this same workspace. Choose **Forgot your password?** on the login screen. With the Mac launcher, open the emailed link on that Mac while the launcher is running. Hosted apps use their configured HTTPS origin. The app does not offer local folder delivery as a fallback. Reserved addresses such as `bob@example.test` cannot receive real email.

[Verification record](checks.md)
