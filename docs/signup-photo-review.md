# Signup photo review

The first sign-in camera flow offers a separate, unchecked storage choice at review. The user can finish with an on-device comparison alone. The professor practice workspace keeps comparisons on the device.

On sites with photo storage enabled, active members without saved photos can open **Account center → Face comparison & trust → Redo face comparison**. This includes older accounts and anyone who previously chose an on-device comparison. Take fresh photos, select the optional upload checkbox at review and press **Compare and save if matched**. For a device-only comparison, leave the checkbox unchecked. Earlier captures cannot be recovered.

The voluntary step expires 30 minutes after the account page issues it and is bound to the current member and sign-in session. Reload the page for a new step. The server checks eligibility again before saving. This flow leaves the original first-sign-in record alone. Once the account shows **ID and selfie saved**, further comparisons run on the device and cannot replace the saved pair.

On opt-in, the browser submits two JPEGs after the local comparison and movement step. The server checks the current session, the first-sign-in or voluntary step, form shape, size, image format, card continuity and the three portrait regions. It removes metadata, rechecks the cleaned frames locally and encrypts the successful pair. It does not send photos to an external service, save movement frames or persist face embeddings. A mismatch or cancellation before submission saves no photos. A lost response after commitment can still mean the photos were saved. The same submission can be retried without replacing the original pair.

The browser checks the same photo criteria before upload that the server enforces independently on the cleaned JPEGs. The ID must be visible in the retained frontal selfie. Users may lower it during the separate directional movement check. The detector can brighten a dim crop for analysis without altering the saved photos.

For storage, both views of the printed portrait must agree at an SFace cosine similarity of at least 0.50. The selfie must score at least 0.45 against the full ID photo and 0.363 against the smaller held portrait. The weighted mean of those two scores must also reach 0.45, with twice the weight on the full ID. All three comparisons are required. A device-only comparison still requires 0.363 for each pair. These are similarity scores, not probabilities. Synthetic tests cover changed appearance and mismatched faces. The thresholds have not been calibrated on real people or documents. Increased tolerance can increase false matches. The result cannot prove document authenticity, ownership, liveness or identity and never changes account verification or trust.

## Admin access and retention

Open **Admin → Users → account → Signup photos**. Choose an identity review or account security reason. Each successful request requires an active admin session for a different account and writes a `SIGNUP_PHOTOS_VIEWED` event before either image can leave the server. The response is private and non-cacheable. The page revokes the image URLs after one minute, when hidden or on exit. Treat any image displayed to a human as potentially copyable.

PostgreSQL stores one AES-256-GCM record per consenting account in `SignupPhotoPair`. Authenticated data binds both images to the user ID, consent version and time. Deleting the account row removes the pair by foreign key cascade. Suspension keeps the account and pair intact. Database backups follow their own retention schedule. Preserve the dedicated encryption secret for the lifetime of all records, including recoverable backups. A lost or replaced key leaves previous records unreadable.

## Staging setup

Use only synthetic test data. Run `npm run face:prepare` and `npm run db:generate` before `npm run test:signup-photos` with a disposable local test database. Keep the private `SIGNUP_PHOTO_KEY` in the web service's secret store. Generate 32 cryptographically random bytes encoded as unpadded base64url. Do not commit the key, put it in shared variables, expose it to the browser or replace an existing key.

On Eugene's secondary Railway service, the one-time pre-deploy command `node --import tsx scripts/staging-database.ts --signup-photos-only` can install just the new table and grant SELECT and INSERT using the existing staging owner binding. It refuses unclaimed databases and checks the service, origin, role, ownership markers and provisioning lock. Remove the owner binding after provisioning. The web process always runs with the restricted application role. Startup checks privileges, key format and account deletion behavior when storage is enabled. The regular migration is idempotent if the primary deployment later adopts this branch.
