# Railway consolidation for joint review

## Provenance

The source is `bubbl3gum-jpg/lend-ya`. The first parent of the integration merge is Stephen’s primary deployment `8b6f46a818d86300478ab9148b74bc858f659129`. Eugene’s web deployment `d25407bd723fe320ed24ae6a9d2f1b3734649418` is its second parent. Their shared ancestor is `d21987779981a3b6b4cd6020bd655ea1b3d837c4`. The staging branch alone does not recover either tip. Keep both original branches.

The primary history includes the chat, wallet, media, Admin and MRT integrations. Camera comparison still uses the pinned OpenCV Zoo YuNet and SFace models with ONNX Runtime. The combined build keeps the camera guidance and retake explanations alongside a separate local server comparison before storing any pair. See [photo review](signup-photo-review.md) and [phone consent](identity-email/onboarding.md). No outside comparison service is involved. Synthetic results cannot measure accuracy on real users.

The preview keeps listing media on the primary service and sends password recovery there. Both services keep their own private invitation gate, origin, sessions and booking evidence paths. Listing reports, MRT search, blocked link evidence, the role-limited moderation queue and audited chat lookup are available together. The regular dashboard and Developer Mode use the same [timing rules](staging-trust.md) on both services. Opening a return investigation does not transfer a deposit, declare theft or show personal records to an owner.

## Before considering a rollout

1. Both founders review the retained signup requirement, phone consent, private investigator access, purge schedule, backup handling and treatment of earlier records. Obtain approval for the shared database procedures and grants. Use synthetic accounts only. Do not test with actual IDs.
2. Verify the existing primary and preview origins, Railway project, environment and service bindings. Keep the original media volume and mail worker. The preview must have its own volume for local data. Confirm both invitation configurations are compatible for the existing listing media proxy. Neither site should forward booking evidence or identity uploads.
3. Both web services must reference the **same existing** `SIGNUP_PHOTO_KEY` secret. Never regenerate it over existing records. The primary uses its existing `RECOVERY_EMAIL_ENCRYPTION_KEY` to derive a separate phone key. Supply only that derived 32-byte phone key, canonical base64, as `REGISTRATION_PHONE_ENCRYPTION_KEY` on preview via an approved secret manager. Never copy mail credentials to preview. Verify key consistency with a synthetic round trip in both directions before access. Startup validates key shape but cannot establish that the two sites have matching keys. Keep all secrets out of Git, build logs and chat.
4. Check `STAGING_DEVELOPER_MODE` on both sites before testing accelerated deadlines. Both should opt in if testing together. The audited Admin switch then controls the timers. Saved decisions keep their original response period. No ordinary client or query parameter can shorten it.
5. Plan a coordinated maintenance window. Disable both old writers first, verify a restorable database backup and review any pre-existing `SignupPhotoPair` table and migration history. Only the primary provisioning job runs the existing migrations and installs the updated restricted procedures. The secondary needs no database owner secret. Keep traffic closed until both sites run the reviewed SHA and the new role, camera and media checks pass. Never allow old clients to register phones without consent, approve a decision early or offer account-wide photo access.

## Rehearsal on disposable staging fixtures

Use separate browser profiles for a renter, an owner and an independent Admin. On a Mac and phone use one tab per participant and the same reviewed build. Use synthetic imagery on test devices. Check consent, cancel and retry, login with and without a test phone, a listing with a photo, an MRT search, reporting, chat link blocking and an ordinary rental through settlement.

For a missing return, enable Developer Mode on both services and check pickup review at one minute and return reporting and review at five. Confirm a renter no-show as Admin. Check separate owner and renter messages, the held deposit and a further five-minute response period. Record private contact and open an investigation. After grace, use the booking’s private section. Check the audit entry, automatic hiding, denial to a second Admin and absence of details from owner records. Repeat after a reschedule and return. Disable Developer Mode and confirm normal deadlines on a new booking. These steps require a separate witnessed rehearsal.

## Rollback

Before rollout the candidate is isolated. Either parent remains independently recoverable. After a future cutover, close writes and private access on both services first. Preserve all records, consent receipts, keys, case history, deadlines and audit logs. Keep expired records inaccessible. Do not roll back by running an old installer over the upgraded database or by re-enabling either old photo viewer. Use a reviewed compatibility build with the new access and timing guards or a coordinated, verified restoration on an isolated copy with new writes reconciled. Reopen traffic only after founder review.
