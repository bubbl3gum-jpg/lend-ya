# Signup photo review

On the two consolidated staging sites and other sites configured for [photo storage](#candidate-setup), **Create your account** explains why the app needs the ID photo and selfie, who can view them and how long they are kept. Select **Continue**, choose an ID type and agree to the camera, comparison and storage before opening the camera. After checking the two previews, choose **Compare and create account**. There is no second consent prompt.

The browser sends the registration details and both photos together only after a local match. The server requires the current signup consent version (`signup-30d-v2`) and checks the pair independently. One transaction creates the member, stores the encrypted pair and consent receipt, marks onboarding complete and creates the session. Only then does the server set the session cookie. Skipping consent, cancelling before submission, a failed match or a failed save creates no account. If the response is lost after commit, try signing in with the same email.

The rule applies to this site's signup endpoint. Other deployments sharing the database can have different registration policies. The professor practice workspace uses the [device-only flow](identity-email/onboarding.md).

## Existing accounts

Members with an unfinished first-sign-in step on a storage-enabled site must agree to save their photos before opening the camera to finish that step. A device-only acknowledgement cannot complete it there.

Members who already finished signup without saving photos can open **Account center → Face comparison & trust → Redo face comparison**. Choose whether to upload the pair before opening the camera. For a device-only comparison, leave the optional upload box unchecked. Earlier captures cannot be recovered.

The voluntary step expires 30 minutes after the account page issues it and is bound to the current member and sign-in session. Reload the page for a new step. The server checks eligibility again before saving. This flow leaves the original first-sign-in record alone. Once the account shows **ID and selfie saved**, further comparisons run on the device and cannot replace the saved pair.

For existing accounts the server checks the current session and the first-sign-in or voluntary step, then records the existing consent version (`voluntary-30d-v2`) with the first saved pair. Retrying a completed upload with the same photos leaves the original pair intact.

## Photo checks

For both signup and existing accounts, the server bounds the request size, checks the form fields and image format, strips metadata and compares the three portrait regions on the cleaned JPEGs. The app sends no photos to an external service. It does not store movement frames or face embeddings. The movement check runs in the browser.

The browser checks the same photo criteria before upload that the server enforces independently on the cleaned JPEGs. The ID must be visible in the retained frontal selfie. Users may lower it during the separate directional movement check. The detector can brighten a dim crop for analysis without altering the saved photos.

For storage, both views of the printed portrait must agree at an SFace cosine similarity of at least 0.50. The selfie must score at least 0.45 against the full ID photo and 0.363 against the smaller held portrait. The weighted mean of those two scores must also reach 0.45, with twice the weight on the full ID. All three comparisons are required. A device-only comparison still requires 0.363 for each pair. These are similarity scores, not probabilities. Synthetic tests cover changed appearance and mismatched faces. The thresholds have not been calibrated on real people or documents. Increased tolerance can increase false matches. The result cannot prove document authenticity, ownership, liveness or identity and never changes account verification or trust.

## Admin access and retention

The candidate keeps one encrypted pair per account in PostgreSQL. AES-256-GCM binds the contents to the user, consent version and save time. For new pairs, access expires 720 hours after saving according to the database clock. The primary staging web process deletes expired v2 pairs at startup and hourly while running. Opening the account verification page can also trigger a cleanup of expired records. A sleeping service can delay deletion. Retention of backups requires separate review before deployment. Physical deletion would cascade to the pair. Administrative deletion retains the historical account row, so the existing photo retention and expiry rules still apply.

Earlier v1 rows remain encrypted and excluded from the new purpose. Do not relabel them, reissue consent, change keys or delete them in a rollout. The founders need to agree how to retire legacy records. A member can make a new voluntary submission after v2 expiry and cleanup. A successful comparison does not establish identity or change trust.

**Admin → Trust reviews → Overdue returns → Booking** shows the private section after an investigation has been opened and the renter response period has ended. The server checks the booking, active session, confirmed renter absence, current investigator and continued eligibility under lock before each reveal. A return plan, reversal, recorded return, subsequent verified arrival, fallback acknowledgement or open dispute blocks this review. Access requires the Admin who recorded the investigation. Ordinary users, owners, participants and other Admins cannot use it.

Photo requests never return a phone. A separate phone request requires a recorded police report and investigator confirmation that the number is necessary for suspected theft documentation. No number is sent to the owner. The server records a booking-scoped `RETURN_PRIVATE_RECORD_VIEWED` event before it releases any contact or images. A failed audit aborts the request. Each response is private and uncached. The viewer hides details after a minute or when the page is hidden. Sharing them in chat or owner reports is outside the purpose of this review.

## Candidate setup

Use synthetic fixtures and a disposable database. Prepare the Prisma client and pinned face assets before running `npm run test:signup-photos`. Use the restricted-role staging database suite for reviewer, expiry and purge tests. See [joint review](railway-consolidation.md) before any hosted rollout.
