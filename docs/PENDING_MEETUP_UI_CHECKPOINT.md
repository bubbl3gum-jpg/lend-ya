# Pending-booking meetup UI checkpoint

2026-11-23. Recovery branch `recovery/candidate-validation-20261103`, starting
commit `460d0c3cfa329c9ff6f2f090b1ccee19b76d3f96`. The owner authorized preserving
the completed local implementation with a normal push to this exact branch.
This is a scoped recovery checkpoint, not release or wider visual approval.

## Implemented behavior

`BookingActions` no longer mounts `MeetupVerification` when the persisted booking
status is `PENDING`. This covers both participant booking-detail views and the
owner's inline pending dashboard actions. It removes the pending panel's status
polling, GPS/check-in, QR generation/scanning, verification refresh and meetup
assistance form rather than hiding them with CSS.

Pending owners see "Review this booking request." Pending borrowers see
"Waiting for the owner to accept." The borrower dashboard also shows the waiting
guidance. General Customer Service links remain visible, including the existing
documentation-bound owner-request path. Booking summaries, dates/station, prices,
status, detail links and existing role-appropriate actions remain available.

Successful acceptance uses the unchanged `router.refresh()` path. The accepting
owner's detail view reveals the existing eligible verification UI. A borrower
already viewing a pending page reloads to receive the accepted server state;
no logout is needed and no background pending verification poll is added.
All non-pending states retain their existing meetup rendering and workflow.

No backend authorization, required verification enrollment, evidence/history,
pricing, reservation rule, lifecycle transition, schema, migration, account role
or feature gate was changed. Styling reuses the existing operational surfaces;
this is not a redesign or translation expansion.

## Regression coverage and current results

The new `tests/pending-meetup-preview.browser.test.ts` is selected through the
existing owned runner:

```text
npm exec -- tsx tests/run-isolated.ts --pending-meetup-preview
```

Supply the existing runner's private, nonexisting local `MRT_TEST_DATABASE_URL`
and an available Chromium path. The test requires runner ownership, creates
separate synthetic owner/borrower/outsider sessions, and never uses the retained
manual database. The runner applies the existing migration chain only to its
fresh disposable database and removes that database and its recorded uploads.

The browser test checks both pending dashboards and detail pages at desktop and
narrow widths, retained actions/support/summary/detail navigation, zero pending
meetup requests across the existing polling interval, and zero geolocation or
camera API calls. It verifies acceptance refresh, restored verification polling,
the subsequent handoff/use/return/inspection/completion path, evidence visibility,
outsider API/page denial, and reject/cancel dashboard updates.

The later-stage setup uses the existing synthetic GPS/QR protocol fixture.
These are desktop Chromium UI/API regressions, not real-phone, actual camera
decoding, physical receipt or real-station GPS acceptance evidence. The test
permits one identical server-command retry only for Next's explicit upgrade
reminder, before creating user/booking fixtures; it does not suppress the warning
or upgrade dependencies.

| Check during checkpoint preservation | Actual result |
| --- | --- |
| Fresh isolated pending-meetup browser/API regression | PASS, 5 tests, 0 failures/skips |
| `npm run typecheck` | PASS |
| `npm run lint` | PASS |
| `npm run test:unit` | 215 PASS, 2 FAIL, 217 total, 0 skips |
| Migration install-boundary tests in unit suite | PASS; existing approved SQL hashes unchanged |
| Whitespace / staged artifact and secret checks | Verified before commit; final results reported in handover |
| Full production build | Not run; no new production-build acceptance claimed |

The two unit failures reproduce the known Windows offline-review symlink-denial
failure (`tests/ai-review.test.ts`) and native-versus-forward-slash Admin route
comparison (`tests/authorization-policy.test.ts`). Neither was fixed, suppressed
or attributed to this UI change. Next.js also continues to emit its existing
security-upgrade warning; no dependency remediation is part of this checkpoint.

The fresh browser run used `hustlen_test_issue1_checkpoint_f3c04ec9`; its runner
manifest reports passed with `preserved: false`. Logs/screenshots and local undo
checkpoints remain ignored and are not part of the commit. The four implementation
files matched the prior preview's saved post-edit hashes before current testing.

## Existing setup repair and excluded proposals

The setup/migration repair, original SQL archives, compatibility explanation,
regression tests and scoped attributes are already preserved by commit
`460d0c3cfa329c9ff6f2f090b1ccee19b76d3f96`; they are not recommitted here.
The four SQL files remain byte-identical to that commit. Earlier clean-checkout
results for `core.autocrlf=true` and `false` are reused only because that complete
setup commit tree and those SQL/attribute bytes are unchanged. See
[the compatibility record](migration-history/DDL_INSTALL_BOUNDARY_COMPATIBILITY.md).

The newer proposals to guide/simplify GPS fallback, change meeting-place
agreement, or reorder condition evidence/GPS/QR/receipt steps are **not
implemented by this patch**. Existing fallback/meeting behavior and stage order
remain intact; the shared verification component and backend services are
unchanged.

Only the two UI files, new regression test, its two-line runner registration and
this checkpoint note are included. Private environment/Compose settings, CA/key
material, database dumps, uploads, dependencies, generated output and local undo
artifacts remain local and excluded. No retained-database migration/seed/reset,
certificate/firewall update, main/consolidation change or deployment is part of
checkpoint preservation. Existing manual preview processes are left alone.
