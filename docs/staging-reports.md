# Reporting on primary staging

Members can open **My rentals → My reports** (/reports) to see reports they filed and formal account warnings. To report a person, open their public profile and choose **Report this user**. The form groups concerns into safety, scam, harassment, impersonation and other. One pending report per person and category is allowed. The staging limit is ten new profile reports in a rolling 24 hours.

## Review

Open **Admin → Reports**. Open cases appear first by priority and then by oldest submission. Select **Closed** to review past outcomes, or **Repeated false reports** for the second and subsequent deliberate fabrication findings. Profile safety concerns, safety reports from meetups and safety concerns on listings remain urgent. Priority controls triage only. Listing search remains available separately.

| Report | Where to act | Safeguard |
| --- | --- | --- |
| Profile | Start review, then uphold with a warning or dismiss | Private notes and reasons stay with Admin |
| Listing | Follow the report link for the existing listing decision | Existing listing restrictions remain separate |
| Chat | Claim in Chat moderation, then review the assigned case | Explicit reviewer permission required |
| Meetup | Claim in Chat moderation and review the booking | Requesting help cannot result in a misconduct warning |
| Suspected theft | Open the investigation on the booking | Only the owner can file after pickup while the item remains outstanding |
| Rental dispute | Follow the link to Disputes | Existing evidence rules and settlement controls apply |

The queue indexes existing submissions. Chat system flags and appeals stay in Chat moderation. Unassigned reviewers cannot see case statements. The report queue has no financial authority.

An upheld profile report issues a formal warning. After dismissal of a profile, listing, chat or theft report, a reviewer may separately record intentional fabrication only with supporting evidence and an explicit confirmation. Dismissal, missing evidence, an honest mistake or reporting frequency alone never qualify. The system counts misconduct and deliberate fabrication separately. Subsequent findings issue a final warning. Repeated false reports flag the reporter for a separate account review. Account suspension still requires the existing authorized account action. No automatic trust change, ban, deposit deduction or police filing occurs.

## Theft evidence and documents

Owners may add photos to reports and updates. Renters can attach them to responses once review opens. Each person may submit up to three JPEG, PNG or WebP files per submission, 5 MB each and eight per case. Images are decoded, normalized and stripped of metadata. Only the uploader and non-party Admins can open those images. The private access ledger records image views and document generation.

The owner or a non-party Admin can choose **Open printable investigation record** on the booking, then **Print or save as PDF**. This is a staging record of booking dates, the listing title and case milestones. It excludes account contacts, ID images, statements, evidence photos, and borrowing decisions. Check the user-provided listing title before sharing. Use synthetic data only on staging. Set a retention policy and deletion procedure before any production rollout.

## Verification

Run the isolated staging suite with STAGING_TEST_PG_BIN pointing to a disposable PostgreSQL installation containing initdb and pg_ctl.

    node --import tsx --test --test-concurrency=1 tests/staging-database.integration.test.ts
    npm run typecheck
    npm test

The suite creates its own cluster and uses synthetic accounts. It exercises repeated provisioning, permissions, private history, reviewer revocation, duplicate and stale decisions, separate findings, evidence rollback and visibility, document redaction and the existing rental safeguards.
