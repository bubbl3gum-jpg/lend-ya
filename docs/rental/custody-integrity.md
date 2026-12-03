# Physical custody and reservation consistency

R06 reconstructs the operational guard on the delivered R05 source. One Booking references one Listing, with no quantity or unit identifier. All reservations for that Listing compete for the same physical item. The system cannot correlate an object advertised under two listing IDs.

## Acquisition and release

The participant handoff POST delegates through `rentalStageRoute` to `submitRentalStage` for both enrolled and historical acknowledgements. Booking PATCH delegates its complete action to inspection and its enrolled inspect action to the physical return service. The service locks the acquiring Booking and checks the participant, stage, owner's preparation, independent condition acknowledgement and open case. `requirePickupAvailability` takes the Listing row lock. A separate statement under explicit READ COMMITTED sees earlier committed sibling writes after the wait. It reads the whole listing history without taking sibling booking locks. This includes the acquiring booking so a partial historical acknowledgement on that booking also blocks acquisition. A sibling with outstanding pickup, contradictory evidence, open case or pending inspection prevents acquisition. The conflict response contains no sibling identifiers. Proof completion, acknowledgement event, evidence photos, Handoff confirmation and Booking transition commit together. Preparing another reservation alone leaves both reservations intact.

The read-only RentalCustody projection remains the authority for physical evidence. The first eligible acquisition can commit. A competing transaction sees that commit after obtaining the listing lock. A sibling release in progress can cause a conservative refusal. A committed physical receipt removes the physical hold, while a separate inspection or open case may continue to prevent pickup. Return submission, elapsed scheduled time and scan alone leave possession outstanding. The same guard applies to limited-provenance bilateral historical pickups and to each enrolled assurance mode. A replay of an already committed acknowledgement checks the original actor and payload and never acquires custody again.

A persisted assignment with a unique index would require synchronizing another record with challenge, event, receipt and historical evidence. A cross-table trigger would need to coordinate writes across the same evidence tables and define behavior for intermediate states and legacy records. The shared guard covers the operational writer with one listing lock and no duplicated mutable facts. Privileged SQL, restoration tools and incompatible binaries lie outside this boundary.

## Writers and readers

| Entry point or service | Authority, lock order and effects |
| --- | --- |
| Marketplace, listing detail, listing status, quotation | Browse and quote use visibility, report, restriction, compatibility status and reservation-time predicates. They make no custody writes. A future time slot gives no physical entitlement. |
| Booking intake, accept and cancel | Renter intake locks account then listing in its serializable transaction. The booking endpoint locks its booking then listing for acceptance or cancellation. Overlap, actor, account and listing checks preserve reservation history. |
| Listing edit/delete and listing reports | Owner edit/delete check the active account then lock the listing and recheck authority. Existing booking or report history prevents deletion. Reports and restrictions govern visibility and eligibility. |
| POST handoff/return/inspection and booking PATCH compatibility actions | Authenticated scoped participant routes use the rental-stage service. Owner preparation takes booking, sorted participant account share locks and listing. Only renter confirmation takes the acquisition guard. An already prepared legitimate handoff retains the existing restriction contract. |
| Meetup issue, check-in, fallback, verification and renewal | The participant-scoped meetup service locks its booking. These writers store assurance and stage proof. Neither issuer nor scanner alone can complete the handoff. Owned simulation and bilateral fallback retain their separate gates. |
| Renter submission, owner receipt and inspection | Own booking first. Attributed return evidence, challenge completion with owner acknowledgement, and condition decisions remain distinct. Eligible legacy bilateral confirmation retains its historical assurance. Case-independent enrolled receipt uses the original completion time. |
| Participant dispute and meetup assistance | Own booking lock, permitted participant and existing evidence prerequisites. Case and compatibility state only. Eligible disputed return continues. |
| Admin account, listing and report moderation, case resolution | Actor revalidated under share lock before applicable target locks. Report moderation locks the listing. Resolution locks the booking and rechecks the open case and outcome prerequisites. Compatibility changes do not write receipt events. L-03 remains open. |
| Structured claims, Recovery Room | Owned-development gates, scoped actors and separate records. Claims lock actor/session then booking. Recovery Room locks the participant accounts and validates the linked case. These paths can represent case context but cannot acquire or release possession. |
| Item Studio, documentation and inspection previews | Studio and rental-documentation designation lock the actor/session and listing as applicable. Candidate designation retains its lifecycle and restriction checks. The documentation reader gets enrolled pickup time from RentalCustody. Inspection keeps established enrolled receipt and its deadline visible when the preview clock is behind it. Eligibility remains closed before receipt. |
| Seed, development fixtures and SQL | Seed and local fixture initialization can populate compatibility rows. The operational services do not delegate acquisition to a seed or repair script. Historical import and test principals with direct evidence-table write access require separate fencing. |
| PostgreSQL | Foreign keys take the necessary key-share locks on referenced parent rows. Evidence changes advance booking verification revisions through existing triggers. The guard takes no sibling row locks and introduces no new lock order on return or case writers. |

## Incomplete handoff and historical review

An owner preparation can await the renter's own checklist and confirmation. A verified scan can await acknowledgement within the original confirmation deadline. A lost issue response retains the existing explicit renewal path with a fresh request key. Valid response-loss replay keeps its original hash, bytes and timestamps. A stale, expired, superseded or wrongly attributed challenge requires the existing eligible reissue procedure. Normal persisted evidence survives process restart. The owned simulator's coordinates and generation exist only in its worker. A restart requires fresh authorized simulation setup. A successful acknowledgement retires only its own generation after database commit. A failed transaction leaves it available for retry until its original expiry.

The Admin Workbench and listing investigation show ambiguous histories and multiple possible holders. The view checks actor, stage, bilateral attribution, challenge/event relationships and compatibility anomalies. Limited historical confirmation and unfinished preparation retain their own descriptions. Staff can inspect original evidence. No adjudicator or corrective writer is added. Abandonment, disputed historical assignments, compensation and any change to inspection-release policy require separate governance work.

## Operations and rollback

1. Drain and stop old rental, meetup, moderation and case writers and any direct maintenance jobs. Fence their database credentials and terminate remaining writer sessions before enabling the compatible deployment. Keep compatible read-only access where required.
2. Verify the 34 delivered migrations, including the R05 evidence view and revision triggers. Review historical conflicts in the scoped Admin listing queue. Keep conflicted listings blocked pending authorized investigation.
3. Activate compatible writers together. Verify the shared acquisition boundary, receipt, independent case state and denial from a retired writer principal on a disposable copy.
4. To roll back, fence affected operations and keep all reservations, original condition records, challenge events, verified receipts and case history. Restore writers only when they enforce the same guard. Existing role inheritance or ownership can defeat a simple table privilege revocation and must be checked operationally.

## Measured projection cost

A PostgreSQL 17.12 fixture at commit b0a29c1 contained 32 listings, 640 bookings, 32 cases, 256 completed pickup challenges, 512 check-ins and 768 events. Each listing intentionally had eight plausible holders. The application query plans below used warmed buffers after fixture creation and ANALYZE.

| Query | Planning ms | Execution ms | Shared block hits |
| --- | ---: | ---: | ---: |
| One booking | 3.278 | 0.743 | 57 |
| One listing history | 3.267 | 1.106 | 468 |
| Acquisition holds | 2.485 | 0.640 | 324 |
| Participant fields | 1.995 | 0.241 | 39 |
| Admin booking checkpoint | 1.999 | 0.298 | 42 |
| Workbench queue counts | 2.852 | 10.942 | 11210 |

All six plans recorded zero shared block reads. The listing query for acquisition used Booking_listingId_status_idx, the booking/purpose challenge index, check-in primary key and booking-indexed events. Workbench examines histories across the whole dataset and had the greatest buffer traffic. These observations support retaining the existing indexes at the measured size.

The dedicated integrity test records PostgreSQL JSON plans for booking, listing, acquisition, participant, investigation and Workbench queries. Its synthetic histories intentionally include multiple holders. The listing-lock observer records waiting database requests and uses bounded polling. These measurements describe the test database only. L-23 transaction reliability remains open. Future founder authorization, claims and settlement may consume the evidence through their own authorized contracts. None of them establishes physical possession.
