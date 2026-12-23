# Railway consolidation for joint review

## Provenance

The source is `bubbl3gum-jpg/lend-ya`. The first parent of the integration merge is Stephen’s primary deployment `8b6f46a818d86300478ab9148b74bc858f659129`. Eugene’s web deployment `d25407bd723fe320ed24ae6a9d2f1b3734649418` is its second parent. Their shared ancestor is `d21987779981a3b6b4cd6020bd655ea1b3d837c4`. The staging branch alone does not recover either tip. Keep both original branches.

The primary history includes the chat, wallet, media, Admin and MRT integrations. Camera comparison still uses the pinned OpenCV Zoo YuNet and SFace models with ONNX Runtime. The combined build keeps the camera guidance and retake explanations alongside a separate local server comparison before storing any pair. See [photo review](signup-photo-review.md) and [phone consent](identity-email/onboarding.md). No outside comparison service is involved. Synthetic results cannot measure accuracy on real users.

The preview keeps listing media on the primary service and sends password recovery there. Both services keep their own private invitation gate, origin, sessions and booking evidence paths. Listing reports, MRT search, blocked link evidence, the role-limited moderation queue and audited chat lookup are available together. The regular dashboard and Developer Mode use the same [timing rules](staging-trust.md) on both services. Opening a return investigation does not transfer a deposit, declare theft or show personal records to an owner.

## Before considering a rollout

1. Both founders review the retained signup requirement, phone consent, private investigator access, purge schedule, backup handling and treatment of earlier records. Obtain approval for the shared database procedures and grants. Use synthetic accounts only. Do not test with actual IDs.
2. Verify the existing primary and preview origins, Railway project, environment and service bindings. Keep the original media volume and mail worker. The preview must have its own volume for local data. Confirm both invitation configurations are compatible for the existing listing media proxy. Neither site should forward booking evidence or identity uploads.
3. Both web services must reference the **same existing** `SIGNUP_PHOTO_KEY` secret. Never regenerate it over existing records. Before creating any version 2 phone records, set a dedicated random 32-byte key encoded as canonical base64 in `REGISTRATION_PHONE_ENCRYPTION_KEY` on the primary and reference it from preview. Keep that key stable and separate from the mail and photo keys. If version 2 records already exist, preserve the exact key that encrypted them. On older primary installations without this variable the key is still derived from `RECOVERY_EMAIL_ENCRYPTION_KEY`. An empty or malformed override fails closed. Version 1 records remain excluded. Never copy mail credentials to preview. Verify key consistency with a synthetic round trip in both directions before access. Startup validates key shape but cannot establish that the two sites have matching keys. Keep all secrets out of Git, build logs and chat.
4. Check `STAGING_DEVELOPER_MODE` on both sites before testing accelerated deadlines. Both should opt in if testing together. The audited Admin switch then controls the timers. Saved decisions keep their original response period. No ordinary client or query parameter can shorten it.
5. Plan a coordinated maintenance window. Disable both old writers first, verify a restorable database backup and review any pre-existing `SignupPhotoPair` table and migration history. Only the primary provisioning job runs the existing migrations and installs the updated restricted procedures. The secondary needs no database owner secret. Keep traffic closed until both sites run the reviewed SHA and the new role, camera and media checks pass. Never allow old clients to register phones without consent, approve a decision early or offer account-wide photo access.

## Rehearsal on disposable staging fixtures

Use separate browser profiles for a renter, an owner and an independent Admin. On a Mac and phone use one tab per participant and the same reviewed build. Use synthetic imagery on test devices. Check consent, cancel and retry, login with and without a test phone, a listing with a photo, an MRT search, reporting, chat link blocking and an ordinary rental through settlement.

For a missing return, enable Developer Mode on both services and check pickup review at one minute and return reporting and review at five. Confirm a renter no-show as Admin. Check separate owner and renter messages, the held deposit and a further five-minute response period. Record private contact and open an investigation. After grace, use the booking’s private section. Check the audit entry, automatic hiding, denial to a second Admin and absence of details from owner records. Repeat after a reschedule and return. Disable Developer Mode and confirm normal deadlines on a new booking. These steps require a separate witnessed rehearsal.

## Rollback

Before rollout the candidate is isolated. Either parent remains independently recoverable. After a future cutover, close writes and private access on both services first. Preserve all records, consent receipts, keys, case history, deadlines and audit logs. Keep expired records inaccessible. Do not roll back by running an old installer over the upgraded database or by re-enabling either old photo viewer. Use a reviewed compatibility build with the new access and timing guards or a coordinated, verified restoration on an isolated copy with new writes reconciled. Reopen traffic only after founder review.

## Upcoming handoffs in chat

In an accepted booking, use **Change handoff time in chat**. In the listing conversation, an owner chooses **Change time** and a renter chooses **Extend**. The form selects the upcoming pickup on a confirmed booking or the upcoming return on an in-use rental. Multiple bookings in the same thread have separate requests. Times use Taipei time.

- Either person can extend the selected handoff to a later time. An owner can also reschedule to a different future time. A pickup must remain before the unchanged return.
- Sending a request confirms only the sender's agreement. The other participant reviews the exact times and agrees or declines. The requester can withdraw. A message, an Admin or silence cannot accept.
- Both appointments must still be in the future when the answer is saved. Saving an owner preparation photo invalidates a pending request but allows a fresh one before check-in. Verified check-in, QR evidence, an open dispute or a changed appointment can close the request. Existing missed-return coordination stays separate. Documented bookings with immutable terms cannot be rewritten.
- Approval moves the appointment and attendance deadline together. Existing rate, original quote, deposit, receipt-based billing and missed-return fee rules remain in place. Neither the request nor the acceptance transfers custody.
- A chat receipt and a separate record of who requested and answered are saved together. Read the request status in the handoff panel to confirm the current agreement. The panel keeps pending requests and the latest 12 past requests.

For a rehearsal, use two unrelated synthetic member accounts on one listing. Check that the booking still shows the original pickup while the owner's proposal is pending. Decline it and verify the time is unchanged. Let the renter request a later pickup and the owner agree. Reload both bookings and complete the normal pickup. Try a return change before either person checks in. Verify the updated date on both sides and complete the usual return and inspection.

## One-time private staging cutover

The maintenance commit uses the two existing web volumes. Stop the preview writer first. The primary maintenance process checks deployment and database ownership, refuses pre-existing v2 phone data, then streams a PostgreSQL 17 custom archive into an authenticated, encrypted, root-only file. It verifies the entire archive with pg_restore in discard mode. No credentials or plaintext dumps belong in Git or logs. A successful archive check does not test restoring a running database.

Keep STAGING_ROLLOUT_BACKUP_KEY private to the primary. The normal startup removes this variable from the web environment. The encrypted file is under /app/storage/.rollout-8774751, outside all served listings. A timer removes it after 24 hours, or on the next startup if asleep. Never overwrite or reuse this cutover directory for another release. Preserve the key while the archive is needed. An authorized recovery must authenticate the whole file before restoring to a separate private target. Reconcile subsequent writes and access rules before any switch.

The primary installer binds both private keys to a one-time proof. Both web processes check that proof before readiness. An existing proof cannot be replaced by a redeploy. The preview must never be given database owner or email credentials. Deploy the exact web commit to primary first and then preview. Keep an older site closed if the shared procedures have been upgraded. Check both deployment IDs and startup checks before resuming testing.
