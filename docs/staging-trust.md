# Trust and overdue handoffs on Railway staging

## Testing on the two staging sites

Open **Admin → Overview → Developer Mode**. Both staging sites use the same database switch. Each site must run the unified build with its staging identity verified and `STAGING_DEVELOPER_MODE=1`. The switch applies to open handoffs, including existing bookings. A site without that opt-in uses normal timing for new decisions. Use synthetic rentals. Refresh an open booking and **Admin → Trust reviews** after changing modes. The meeting-point agreement is separate. Use the same site and running server for both participants because the simulated location and acknowledgements are held in memory. Both people still need to agree to use a simulated meeting point and complete normal check-in, QR and receipt steps.

| Action | Developer Mode on | Off | Clock starts at |
| --- | --- | --- | --- |
| Pickup statement and attendance review | 1 minute | 30 minutes | Scheduled pickup |
| Return visible to Admin for investigation | Immediately | Immediately | Scheduled return |
| Private return statement and new booking chat | 5 minutes | 30 minutes | Scheduled return |
| First return decision, including dismissal | 5 minutes | 24 hours | Scheduled return |
| Renter response and late-fee grace for a new renter no-show | 5 minutes | 24 hours | Admin confirmation |

A return due at 12:32 appears in **Trust reviews → Overdue returns** at 12:32. In Developer Mode, statements, new chat and attendance decisions open at 12:37. With the switch off, statements and new chat open at 1:02 PM, and the earliest decision is 12:32 the next day. The queue uses the database clock on load. Choose **Refresh reviews** to see new entries. In Developer Mode, once a decision is available, the **Check on** prompt flags a side without a verified arrival or a visible booking-linked message in the last five minutes. A new linked message temporarily clears that side’s prompt. Other chat, private statements and simulated locations do not establish verified attendance. Check with both people. The prompt never assigns fault, starts an investigation or sends a message.

If Admin reviews both sides and confirms the renter missed the return at 12:40, the simulated late-fee grace ends at 12:45. Refresh the estimate after 12:45. The bill still requires a receipt, inspection and approval. No finding means no separate no-show fee. The regular hourly rental rules still apply. An agreed replacement retains the normal 30-minute repeat review and the original 14-day limit.

Switch off to restore the normal waits described below. The saved decision records the mode used and keeps its deadlines. Existing decisions, submitted statements and issued bills stay intact. Both participants can still arrange an outstanding return in chat after a test dismissal, subject to normal contact and dispute restrictions. Each service opts in only for the current database transaction. Both read the saved response period and use it when estimating late fees, even after switching off. The switch and the staging environment checks are both required. When rolling back code, preserve the decision timing column and calculator for any outstanding Developer Mode decisions.

## If a return is overdue with Developer Mode off

1. Open **My rentals** and choose the booking. The owner and renter see a warning at the agreed return time. Keep the item safe and confirm receipt only once it has changed hands.
2. Both people can use **Add a private statement** to draft an explanation as soon as the return is due. Keep the page open until **Send statement** becomes available 30 minutes after the deadline. Unsent drafts are lost on refresh. On both sites, Admin can look into the delay immediately and must wait until 24 hours after the scheduled return to decide. Regular hourly billing can continue during this time. Admin can read the statement. The other participant cannot. Each person can submit once per handoff. Avoid personal details.
3. Choose **Arrange return in chat** to agree on a new meeting time. Existing conversations stay subject to chat permissions and blocks. A permitted participant can start a conversation for an active listing 30 minutes after the scheduled return. The button opens a thread without sending a message. Remain in the original booking and complete the normal check-ins, QR handoff, receipt and inspection. The chat does not edit the rental agreement or change the bill.
4. If the item cannot be recovered or the facts are disputed, **Go to dispute options** leads to the booking's existing dispute controls. Explain what happened there. A dispute is a separate case. Its description is visible to both parties.

## Who missed the appointment?

| What Admin confirms after hearing both sides | Trust change | Rental and next action |
| --- | --- | --- |
| Owner missed the return | Owner loses 7 | Stop counting hours at the original due time. The owner proposes a new time. The renter confirms or declines. |
| Renter missed the return | Renter loses 10 | End the base rental at the agreed due time. Start the 24-hour grace period at Admin confirmation. The renter proposes a new time and the owner confirms or declines. |
| Owner or renter missed pickup | That participant loses 10 | No hourly charge before verified pickup. The normal booking controls remain available. |
| Fault is unclear, including a missing scan | None | Get more information or dismiss. Check whether the item is still out. |
| Open return dispute | No new finding | Review the linked dispute. The normal dispute safeguards apply. |

Once Admin confirms a missed return, reopen the booking. Use **Reschedule the return** to suggest a future time in Asia/Taipei. Use **Check for updates** to see the latest proposal. The person receiving the proposal can choose **Confirm return time** or **Decline time**. The proposer can revise an unconfirmed time. Confirmation keeps both the original due time and the agreed station intact. Expired proposals cannot be accepted. A new time never counts as physical delivery.

Hourly billing starts at verified pickup and rounds partial hours up. If Admin confirms the owner missed the return, the bill uses the earlier of the scheduled end and actual receipt. The owner cannot earn extra hours for this delay. Admin must still approve the completed bill to settle the fee and release the deposit. A reversal before completion removes the cutoff. A later reversal corrects the score and preserves the finalized bill.

## When the renter misses the return

Both deadlines start when Admin confirms the renter was absent after reviewing both sides. The 24-hour wait before the initial return decision is independent of these deadlines. Admin cannot restart either deadline by recording contact, opening an investigation or reviewing another meetup.

1. **First 24 hours** — Get in touch privately, ask the renter to propose a time and ask the owner to confirm it. Admin can record completed outreach. The booking shows both deadlines in Taipei time. No late fee accrues while Admin reviews the initial incident or during these 24 hours.
2. **After 24 hours** — Each started hour costs the agreed daily rate divided by 24. The charge includes the wait for an available owner when the original absence was the renter’s. Stop at the earliest of a verified return receipt, a mutually confirmed new meetup or 14 days after the original finding. Proposals alone do not stop billing. The late fee cannot exceed the actual deposit agreed for this booking, including any trust discount. A zero deposit gives a zero late fee. The limit applies only to the late fee.
3. **If the replacement fails** — Admin waits 30 minutes, checks with both people about that particular meeting and selects **Review replacement meetup** only for a confirmed repeat absence by the renter. Record a reason. This removes the replacement cutoff, allows another proposal within the same window and continues the original late calculation. The original 10-point deduction remains. There is no second deduction or second free day. If it was the owner who couldn’t meet or responsibility remains unclear, keep the agreed cutoff.
4. **At 14 days** — Further rescheduling closes and the booking directs members to dispute or support options. The normal handoff and receipt remain available. The deadline does not establish theft, transfer funds, mark the item returned or release the deposit.

For example, Admin confirms a renter no-show on Monday at noon. Late fees start after Tuesday noon. If both parties agree to Wednesday noon and the item is received then, the extra 24 hours at 300 credits per day cost 300. With a 500-credit deposit, 40 started late hours reach the cap. With a discounted 450-credit deposit, 36 reach it. The base rental is billed separately from verified pickup to the earlier of receipt and the original due time. Base and late charges round separately to cents after multiplying by their respective started hours.

**Refresh estimate** shows the late fee as of the server time. A preview does not debit the wallet. Completion freezes the invoice. Admin approval releases the hold and transfers the combined bill once. An outstanding dispute prevents approval. If the item is still missing, funds stay held for the existing settlement process. Finalized bills keep their prior terms.

## Private investigation and police reports

In **Admin → Trust reviews → Overdue returns**, open the booking and reach out privately through authorized support channels. **Record private contact** logs contact already made. **Open investigation** records a private non-return review, including while a dispute is open. Neither action sends a message. Review the booking, statements and custody checkpoints. Private evidence remains subject to the existing dispute access rules.

After a confirmed renter absence the owner can open **Return case** on the booking. **Download incident summary** saves a text record of booking and handoff dates, receipt status, follow-up milestones and the last owner update. The owner sees times for contact, investigation and an existing police report. Private statements, references, direct contact details, signup photos and staff identities stay out of this view and download.

After the original response deadline (5 minutes for a Developer Mode finding, 24 hours otherwise), the owner can select **Request Admin follow-up** and confirm once. An agreed future meetup defers the request until that time. The server rechecks the outstanding return and active finding. Admin can use **Review owner requests** on Overview or open the booking directly. Choose **Update owner**, preview a preset and select **Publish to owner’s booking**. The owner selects **Refresh case** to read it. Only a published update answers a pending request. This uses no external messaging service. Reversal or physical receipt stops new case actions. Historical records stay intact. Older code can ignore the additive staging event table on rollback.

If an item is still outstanding, keep the evidence. If theft is suspected, use the dispute process and report the facts directly to local police. Do not publish identity documents or contact details or try to locate the renter. Only authorized staff should handle a verified lawful request from authorities for any necessary private records.

After an investigation starts, **Record police report** saves the reference of a report already filed. Enter only the reference. The system records who performed each action and when. Participants cannot access private case references. The app never files a report, determines theft or shares identity data with the other party. The trust finding remains in place unless Admin reverses it.

## Admin follow-up

Open **Admin → Trust reviews**. Use **Refresh reviews** for the latest records. Outstanding returns appear first because the owner has yet to confirm receipt. A return submission or a decision on attendance leaves the item here. Follow the linked case for an open dispute. It pauses new findings on attendance.

For an accepted pickup the clock starts at the scheduled start. For a rental with verified pickup it starts at the scheduled end. Pickup decisions open after 30 minutes. Outstanding returns appear at the scheduled end. In normal mode statements open after 30 minutes and the first return decision must wait 24 hours from the scheduled end. Use **Refresh reviews** at the time shown. Only cases ready for a decision count as pending. If the handoff completes before judgment, it leaves that queue. Pending requests, cancellations, ambiguous custody and the wait for inspection are excluded.

Open the booking record and **Review attendance**. Read the two statements and check for a changed plan, technical problem or failed check-in. Follow up with both participants if a statement is missing. A check-in attempt and an absent scan cannot establish fault. Wait for more information or dismiss an inconclusive report. To record a confirmed absence, select the responsible party, attest that you reviewed both sides, enter a reason and save. A changed statement requires fresh review. **Reverse decision** removes a mistaken deduction and preserves an audit record. The attendance finding is separate from custody, acceptance of the return, cancellation and payment approval.

## Scoring

Ordinary members start at 80. A pre-existing score is preserved as the starting value. Eligible past and future rentals count. Events apply in time order and the score stays between 0 and 100 after each event.

- Owner and renter each earn **2 points** once Admin successfully settles a completed bill. This uses the same unique approval as the wallet debit, deposit release and payout. An unpaid, failed or retried bill cannot add points. Earlier settled bookings count without recharging either member. No extra photos, separate location restrictions or 30-minute cutoff apply to the bonus. Both QR receipts, the required preparation photo and accepted inspection remain part of the rental workflow. A dispute or unreversed no-show excludes automatic rewards. See **My rentals → booking → Trust points** for the outcome.
- A confirmed missed return by the owner costs **7 points**. Other confirmed no-shows cost **10 points**. A delay or report alone costs nothing. Only one finding and one reversal can be recorded for each stage.
- The public profile shows the score. Open **Account center → How your trust score works** in the trust section for your own breakdown. Statements and Admin reasons stay off public profiles.

## Rental disputes on private staging

In **Admin → Disputes**, open the case and review the statements, receipts, and photos. Check with both participants. Choose **Review and resolve dispute**.

- **Dismiss dispute** deducts no points.
- **Confirm responsibility** requires the owner or renter and 1–100 whole trust points. The score stays between zero and 100. Only the affected member sees the deduction on their booking. It is counted separately from no-shows.

Enter an explanation that both participants may read. Keep private information out of it. Confirm that you reviewed both sides and select **Review decision**. Check the person, amount and rental outcome. **Save final decision** is final. New evidence invalidates the preview. A repeated submission of the same decision cannot apply a second penalty.

A rental still in use returns to the normal return flow. A submitted return waits for physical receipt or inspection as appropriate. An inspected return closes as **ADMIN_CLOSED** and does not receive the successful rental bonus. Decisions do not transfer or release credits. For an administratively closed return, any disputed deposit stays held pending a separate settlement policy.

Only the marked Railway test database without appointed founders permits this single-Admin operation. All other installations keep the standard two-founder requirement. Both decisions and deductions are recorded in the existing audit trail.

## Benefits at 90 points

For a new rental request, an eligible renter with 90 or more points gets a 10% smaller refundable deposit. A 500-credit deposit becomes 450. Only the deposit changes. The request saves the amount, so a later score change never reprices an existing booking. Owners with 90 or more points receive priority among visible listings in default Browse and on the home page. Search results keep their original order. Neither benefit changes who can book an item.

## Compatibility and rollback

The shared database checks the first decision deadline in `manual_panel.record_attendance` after locking the booking. The queue exposes `decision_ready` from the same deadline. Direct callers without the transaction binding use normal timing. A return may therefore appear in **Overdue returns** before it counts as awaiting a decision. A private statement, an unanswered message or the passage of time alone never assigns fault.

For a coordinated release, install the updated staging views and procedure once through the primary service before rolling out both applications. A previous client can show an earlier decision button, miscount pending decisions or display regular late fees on an accelerated booking. The database rejects an early initial decision from that client. Keep both clients on the same build for timing tests. To stop accelerated testing, switch off Developer Mode. If code needs to roll back, retain the deadline check, the saved decision flag and the six-argument calculator. Keep any outstanding accelerated cases on the unified build until they are settled. No earlier decision or finalized bill is rewritten.

The staging installer creates these records and views inside its existing guarded transaction. The web app uses the database clock when loading the queues. No new worker or recurring polling is required. Run `npm run test:unit` and `node --import tsx --test tests/staging-database.integration.test.ts` with the existing isolated staging test prerequisites.
