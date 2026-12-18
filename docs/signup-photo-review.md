# Signup photo review

On Eugene’s Railway site and other sites configured for [photo storage](#staging-setup), **Create your account** explains why the app needs the ID photo and selfie, who can view them and how long they are kept. Select **Continue**, choose an ID type and agree to the camera, comparison and storage before opening the camera. After checking the two previews, choose **Compare and create account**. There is no second consent prompt.

The browser sends the registration details and both photos together only after a local match. The server requires the current signup consent version (`signup-required-v1`) and checks the pair independently. One transaction creates the member, stores the encrypted pair and consent receipt, marks onboarding complete and creates the session. Only then does the server set the session cookie. Skipping consent, cancelling before submission, a failed match or a failed save creates no account. If the response is lost after commit, try signing in with the same email.

The rule applies to this site's signup endpoint. Other deployments sharing the database can have different registration policies. The professor practice workspace uses the [device-only flow](identity-email/onboarding.md).

## Existing accounts

Members with an unfinished first-sign-in step on a storage-enabled site must agree to save their photos before opening the camera to finish that step. A device-only acknowledgement cannot complete it there.

Members who already finished signup without saving photos can open **Account center → Face comparison & trust → Redo face comparison**. Choose whether to upload the pair before opening the camera. For a device-only comparison, leave the optional upload box unchecked. Earlier captures cannot be recovered.

The voluntary step expires 30 minutes after the account page issues it and is bound to the current member and sign-in session. Reload the page for a new step. The server checks eligibility again before saving. This flow leaves the original first-sign-in record alone. Once the account shows **ID and selfie saved**, further comparisons run on the device and cannot replace the saved pair.

For existing accounts the server checks the current session and the first-sign-in or voluntary step, then records the existing consent version (`account-lifetime-v1`) with the first saved pair. Retrying a completed upload with the same photos leaves the original pair intact.

## Photo checks

For both signup and existing accounts, the server bounds the request size, checks the form fields and image format, strips metadata and compares the three portrait regions on the cleaned JPEGs. The app sends no photos to an external service. It does not store movement frames or face embeddings. The movement check runs in the browser.

The browser checks the same photo criteria before upload that the server enforces independently on the cleaned JPEGs. The ID must be visible in the retained frontal selfie. Users may lower it during the separate directional movement check. The detector can brighten a dim crop for analysis without altering the saved photos.

For storage, both views of the printed portrait must agree at an SFace cosine similarity of at least 0.50. The selfie must score at least 0.45 against the full ID photo and 0.363 against the smaller held portrait. The weighted mean of those two scores must also reach 0.45, with twice the weight on the full ID. All three comparisons are required. A device-only comparison still requires 0.363 for each pair. These are similarity scores, not probabilities. Synthetic tests cover changed appearance and mismatched faces. The thresholds have not been calibrated on real people or documents. Increased tolerance can increase false matches. The result cannot prove document authenticity, ownership, liveness or identity and never changes account verification or trust.

## Admin access and retention

Open **Admin → Users → account → View signup photos**. The page requests images only on click. Each successful request requires an active admin session for a different account and writes a `SIGNUP_PHOTOS_VIEWED` event with the admin, account, time and fixed reason `SIGNUP_PHOTO_REVIEW` before either image can leave the server. The response is private and non-cacheable. The page revokes the image URLs after one minute, when hidden or on exit. Treat any image displayed to a human as potentially copyable.

PostgreSQL stores one AES-256-GCM record per consenting account in `SignupPhotoPair`. Authenticated data binds both images to the user ID, consent version and time. Deleting the account row removes the pair by foreign key cascade. Suspension keeps the account and pair intact. Database backups follow their own retention schedule. Preserve the dedicated encryption secret for the lifetime of all records, including recoverable backups. A lost or replaced key leaves previous records unreadable.

## Staging setup

Use only synthetic test data. Run `npm run face:prepare` and `npm run db:generate` before `npm run test:signup-photos` with a disposable local test database. Keep the private `SIGNUP_PHOTO_KEY` in the web service's secret store. Generate 32 cryptographically random bytes encoded as unpadded base64url. Do not commit the key, put it in shared variables, expose it to the browser or replace an existing key.

On Eugene's secondary Railway service, the one-time pre-deploy command `node --import tsx scripts/staging-database.ts --signup-photos-only` can install just the new table and grant SELECT and INSERT using the existing staging owner binding. It refuses unclaimed databases and checks the service, origin, role, ownership markers and provisioning lock. Remove the owner binding after provisioning. The web process always runs with the restricted application role. Startup checks privileges, key format and account deletion behavior when storage is enabled. The regular migration is idempotent if the primary deployment later adopts this branch.
