# Independent physical custody

This reconstruction builds on R03 (04fe3bfea397ed278f67168fe47fc8aacfa3bf79). The migration and implementation are new source.

## Records and decisions

PostgreSQL's read-only `RentalCustody` view returns one row per booking. `lib/rental-custody.ts` supplies the participant description and return eligibility. The listing identifies the physical item. An accepted time slot reserves it. The handoff records the owner's and renter's independent acknowledgements. Return submission records the renter's evidence and obligation. Inspection records the owner's condition finding. Dispute owns the case lifecycle. Booking.status supplies the compatibility lifecycle for existing clients, reservations, cases and candidate guards.

| Evidence | Interpretation |
| --- | --- |
| Accepted reservation or owner handoff alone | No proven renter possession |
| Attributed bilateral pickup and corroborated enrolled verification | Renter holds the item, including after scheduled end |
| Attributed renter submission, issued challenge or successful scan | Successive steps awaiting explicit owner physical receipt |
| Completed enrolled challenge with corresponding attributable acknowledgement | Physical receipt at the original challenge completion instant |
| Historical bilateral handoff and return confirmations without enrollment | Limited historical confirmation, using recorded times |
| Owner inspection | A separate condition finding |
| Contradictory actors, missing proof underlying a closure, contradictory case label, unmatched acknowledgements | Evidence requires review. The acquisition check blocks unresolved sibling custody |
| Case opened or resolved | Case information. The facts above continue to derive from their original records |

Enrolled proof requires the same booking, stage, actors, submitted stage record, challenge, owner and renter arrivals, timely verification and acknowledgement, and matching issued, verified and physical-receipt events. Ordinary policy check-ins and bilateral reduced-location acknowledgements have distinct assurance. Paired owned simulator check-ins retain their test generation and test assurance, including the supported UNAVAILABLE outcome. The projection reports pending proof separately from proven possession. No migration creates historical events, challenge credentials or receipt times.

## Verification and replay

A new return challenge stores a digest of a versioned JSON tuple. It binds the booking, listing, monotonic return revision, participants, return submission, station and location policy, challenge identity, issuer and verifier, arrival and fallback references, and scan deadline. The immutable challenge lifecycle governs verification, revocation and the original separate confirmation deadline. The existing verification code revalidates current arrivals, eligibility, credentials and time limits. Case-only transitions preserve the return revision. Booking fact changes and handoff or return evidence replacements advance it, including change-and-restore. Existing pickup and pre-migration return challenges retain the original booking-state, version and updated-time checks. Stale historical proof requires authorized reissue.

Physical receipt completes the challenge and inserts the acknowledgement event in one booking-locked transaction. The writer requires corroborated custody before commit. Once received, a new issue or acknowledgement cannot begin. The existing role-, booking-, challenge- and payload-bound replay can acknowledge a committed response loss in a supported compatibility state. Case opening and receipt serialize on that booking. Either order preserves the open dispute and original receipt.

The participant can satisfy an outstanding return during a case, including under supported account suspension. Pickup and inspection retain their original restrictions. The legacy Admin writer still requires an active Admin, an open case, its existing outcome prerequisites and an audit record. RESUME_INSPECTION preserves receipt and returns an already received booking to inspection. It refuses a newly enabled path involving a return submission made after case opening. No R05 action supplies founder approval or settles liability.

## Transaction boundaries

| Writer | Relevant lock order |
| --- | --- |
| Intake | Renter account share, listing update, owner account eligibility and related foreign keys in the existing serializable transaction |
| Acceptance / cancellation | Own booking, then listing |
| Owner pickup preparation | Own booking, participant account share locks, listing |
| Renter acquisition, enrolled or historical | Own booking, then listing. Read sibling projections in a subsequent READ COMMITTED statement before challenge completion or handoff confirmation |
| Return submission, challenge issuance, verification and acknowledgement | Own booking, then stage records and related writes |
| Inspection and participant case creation | Own booking, then inspection or case, followed by compatibility status |
| Admin case decision | Active Admin share lock, own booking, case and audit |
| Account / listing moderation | Active Admin share lock, target account or listing update |
| Gated structured claim | Current actor/session, then booking, claim, evidence references and events in the existing serializable transaction |

Foreign keys and updates take their normal PostgreSQL locks. The existing booking trigger updates its own meetup session. No acquisition takes a sibling booking lock. Waiting on the listing serializes competing acquisitions and preserves a rejected booking's previous scan. Errors roll back preliminary evidence writes. The safeguard covers the operational renter acquisition transaction. Cross-writer inventory, historical conflict adjudication and incomplete-handoff recovery remain R06 work.

## Deployment and rollback

Drain incompatible booking, meetup, case and moderation writers before applying migration 20261203090000. Verify original migration checksums and test the upgrade with a populated copy. Activate compatible writers and readers together. Old writers can omit the listing guard, apply obsolete challenge binding and regress compatibility state. Privileged SQL can bypass application-level checks. Writer fencing is required.

During rollback, retain the additive columns, triggers, view, original evidence, valid receipts, verification times and case history. Fence affected writes until compatible writers are available. Future Q94 consumers can read the independent receipt instant and assurance. Q111 requires its own authorized settlement contract. Neither interface supplies financial execution.
