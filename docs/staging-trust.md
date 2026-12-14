# Trust and overdue handoffs on Railway staging

## If a return is overdue

1. Open **My rentals** and choose the booking. The owner and renter see a warning at the agreed return time. Keep the item safe and confirm receipt only once it has changed hands.
2. After 30 minutes either participant can use **Add a private statement**. Admin can read it. The other participant cannot. Each person can submit once per handoff. Avoid personal details.
3. Choose **Arrange return in chat** to agree on a new meeting time. Existing conversations stay subject to chat permissions and blocks. A permitted participant can start a conversation for an active listing once the grace period ends. The button opens a thread without sending a message. Remain in the original booking and complete the normal check-ins, QR handoff, receipt and inspection. The chat does not edit the rental agreement or change the bill.
4. If the item cannot be recovered or the facts are disputed, **Go to dispute options** leads to the booking's existing dispute controls. Explain what happened there. A dispute is a separate case. Its description is visible to both parties.

## Admin follow-up

Open **Admin → Trust reviews**. Use **Refresh reviews** for the latest records. Outstanding returns appear first because the owner has yet to confirm receipt. A return submission or a decision on attendance leaves the item here. Follow the linked case for an open dispute. It pauses new findings on attendance.

For an accepted pickup the clock starts at the scheduled start. For a rental with verified pickup it starts at the scheduled end. Only an incomplete handoff at least 30 minutes overdue is eligible for a new decision. If the handoff completes before judgment, it leaves that queue. Pending requests, cancellations, ambiguous custody and the wait for inspection are excluded.

Open the booking record and **Review attendance**. Read the two statements and check for a changed plan, technical problem or failed check-in. Follow up with both participants if a statement is missing. A check-in attempt and an absent scan cannot establish fault. Wait for more information or dismiss an inconclusive report. To record a confirmed absence, select the responsible party, attest that you reviewed both sides, enter a reason and save. A changed statement requires fresh review. **Reverse decision** removes a mistaken deduction and preserves an audit record. No action here changes custody, confirms receipt, cancels a booking or approves a payment.

## Scoring

Ordinary members start at 80. A pre-existing score is preserved as the starting value. Eligible past and future rentals count. Events apply in time order and the score stays between 0 and 100 after each event.

- Earn **2 points** once per qualifying completed rental, independently for each participant. Both physical receipts must use standard location verification and meet the 30-minute allowance. The owner must accept the inspection. Each member needs their own photos at both stages, including the owner's live preparation photo. Disputes, unreversed no-shows and test or reduced-assurance locations exclude the rental.
- A reviewed no-show costs **10 points** for the member who missed the specific pickup or return. A delay or report alone costs nothing. Only one finding and one reversal can be recorded for each stage.
- The public profile shows the score. Open **Account center → How your trust score works** in the trust section for your own breakdown. Statements and Admin reasons stay off public profiles.

The staging installer creates these records and views inside its existing guarded transaction. The web app uses the database clock when loading the queues. No new worker or recurring polling is required. Run `npm run test:unit` and `node --import tsx --test tests/staging-database.integration.test.ts` with the existing isolated staging test prerequisites.
