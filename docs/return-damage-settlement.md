# Return damage and settlement on primary staging

This flow applies to wallet rentals with verified custody and a new physical return receipt. Existing receipts and open legacy disputes keep their original workflow. Do not switch an active case between service versions.

1. Finish pickup with the existing condition records. For the return, both parties follow the existing arrival and QR or code checks. The renter submits their return evidence. After scanning, the owner uses the in-app camera before confirming receipt. If the camera fails, report a meetup issue and retry. A scan or report alone cannot establish custody.
2. Receipt stops the rental clock. The owner compares the item with the pickup record and records an inspection. Accepting sends the bill to Admin. If the inspection window expires without an inspection, the bill becomes eligible for approval without generating a fictional inspection. The next read of the wallet queue reflects the deadline.
3. To claim damage, choose Problem found, identify the affected areas and evidence in the notes and enter the cost. The inspection, dispute and renter notice commit together. The renter sees the claim in My rentals and can agree, disagree or propose less with an explanation and optional photos. A response is final. An unanswered claim goes to review without implying fault.
4. Admin → Disputes shows cases ready to review, oldest target first. Compare both sides and check whether pickup photos cover the affected area. Wear, pre-existing damage, invalid or insufficient evidence and unsupported claims yield zero. Otherwise record justified actual cost, replacement of a missing accessory, reasonable repair or total loss. Never charge more than requested. The owner bears any amount above the actual deposit. Record separately proven conduct. A cooperative accident can have zero trust deduction. Silence alone is not deception.
5. Confirm a final decision with a reason. No AI or appeal step. Admin → Wallet → Review bill shows the deposit split. Approve and charge settles all movements together. Insufficient available credits plus the refundable remainder leaves payment pending. An Admin decision alone cannot spend the deposit.

| Window | Standard | Developer Mode |
| --- | --- | --- |
| Inspection from physical receipt | 24 hours | 1 minute |
| Renter response from in-app posting | 48 hours | 2 minutes |
| Admin target from response or timeout | 48 hours | 1 minute |

Timing is fixed at receipt. An overdue Admin target only flags the queue. The in-app notice records availability, not proof of reading. No external messages are sent.

For a 200 deposit and a 30 rental bill, a 40 award refunds 160 before fees and credits the owner 70. A 350 loss refunds zero and credits the owner 230. Wallet history records release of the original hold and the simultaneous damage debit and credit separately. No additional liability is recorded.

## Implementation and checks

The isolated predeploy transaction installs staging-only tables, read projections and restricted SQL functions. Booking locks serialize receipt, inspection, response and settlement. Changes to response evidence invalidate stale Admin revisions. Case resolution uses the existing session, founder and audit checks. Normal billing approval locks both wallets. Historical wallet entries and identity data are unchanged.

Run npm run typecheck, npm test and the staging integration suite with STAGING_TEST_PG_BIN pointing to the local PostgreSQL bin directory and node --import tsx --test --test-concurrency=1 tests/staging-database.integration.test.ts. The suite provisions a disposable cluster. Do not supply a live database. Camera capture is a browser workflow, not hardware attestation. This implementation uses simulated credits.
