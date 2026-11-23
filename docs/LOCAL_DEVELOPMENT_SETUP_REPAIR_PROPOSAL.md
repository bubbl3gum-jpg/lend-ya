# Ordinary development setup: investigation and approval checkpoint

2026-11-04, recovery checkout at `6b477c4194de0f618c7aa38a658a474d72e31fcb`.
This is new investigation, not a rerun or extension of R1–R7 acceptance.
**Status: owner approved the full proposal on 2026-11-04; implemented and the
retained development database recovered.** The proposal below is retained as
the pre-execution record; the actual results section at the end supersedes its
pending-status statements.

## Cause and supported environments

Commit `00eb14d5282edb90f52411d82ef96f843f4cf936` introduced
`20261025160000_support_private_channel_candidate` as a deliberately isolated
Batch 8C candidate. Its original contract explicitly required refusal **before
DDL** outside a newly created `hustlen_test_*` database with the runner's
`hustlen-mrt-test:<24 hex>` database comment. This was intentional, not accidental
test code. See `support/SUPPORT_CHANNEL_CONTRACT_BATCH_8C.md`, particularly
Storage and consistency / Safe setup and cleanup.

Commit `49955958d6915b41cc087cd997a28f62ffdeaeac` added the same initial DDL
restriction to `20261026010000_scoped_support_candidate` (Batch 8D). The latter
also has a separate **runtime** gate checking exact run ownership, protected
configuration, expiry and the actual PostgreSQL session principal. Its
`hustlen_support_candidate` namespace is managed by SQL, not the public Prisma
model. See `support/SUPPORT_ASSIGNMENT_REPLY_CONTRACT_BATCH_8D.md`.

Both files have remained in the one normal Prisma migration directory. R1's
baseline and build validation used the marked isolated runner, so their passing
results did not exercise an ordinary development database. README/setup guidance
incorrectly generalized that result to unmarked normal development databases.
There is currently no working documented ordinary `db:setup` path for all 33
migrations. A second migration would fail at the same kind of guard even if only
the first failure were repaired. A later forward migration cannot run first.

The preceding Support ticket migration demonstrates a distinct pattern: it
installs schema without a DDL ownership requirement, while its INSERT trigger
still requires owned test authority. Other later ownership checks found in the
chain are inside runtime functions/triggers, not initial DDL refusal blocks.
No conclusion here authorizes production installation or candidate operation.

## Read-only retained-database evidence

Inspected through `psql -X`, with `BEGIN READ ONLY`. No schema changes, ledger
resolution, marker creation, seeding or reset was performed.

- Retained database remains `hustlen_manual_0be15ebae3760b8731eb` on the dedicated
  local PostgreSQL 17.11 container; the database comment is NULL.
- 24 migration entries have a non-NULL `finished_at` and one has an unfinished
  `20261025160000_support_private_channel_candidate` attempt. That attempt has
  NULL `finished_at`, NULL `rolled_back_at`, `applied_steps_count=0`, and empty
  logs. Its checksum matches the unchanged checked-in migration:
  `de40878b8df2bf4211e06836b0f73f1f449b9e2f66a66150401a46d4504166d0`.
- PostgreSQL's original log reports `Owned private-channel database required`
  in the initial anonymous DO block. Prisma's later `current transaction is
  aborted` is a secondary error while trying to persist migration logs.
- Catalog inspection finds 55 public tables, including `SupportTicket` and
  `SupportTicketEvent`. The three ticket functions and six ticket triggers from
  migration 24 exist. Users, bookings, tickets and ticket events each have zero
  rows.
- `SupportParticipantChannel` and `SupportMessage` are absent. The added
  `SupportTicket_requester_identity_key` constraint, both channel/message foreign
  keys, all channel/message functions and triggers are absent. The later
  `hustlen_support_candidate` namespace is absent.

Thus the earlier migrations committed, but none of the failing migration's
schema changes committed. This conclusion uses actual catalog inspection in
addition to SQL ordering and transaction syntax; zero steps / final error alone
would not have established rollback. No user/rental data needs repair based on
this inspected state. Recheck immediately before any approved recovery.

## Exact proposed correction — requires owner approval

This proposal intentionally changes the historical DDL-install boundary of two
candidate migrations to permit **dormant schema** installation for ordinary
development. That is a change to their original contracts; it cannot be silently
described as the old supported path. It does not authorize production or runtime
candidate activation. If preserving every historical migration byte is required,
do not apply this proposal: a separately designed/versioned ordinary migration
lineage would be needed instead. Do not improvise a transformed hidden migration
directory or mark unapplied schema as applied.

Proposed SQL edits, each at the start of its named file:

```diff
--- prisma/migrations/20261025160000_support_private_channel_candidate/migration.sql
+++ prisma/migrations/20261025160000_support_private_channel_candidate/migration.sql
@@
--- Isolated requester-only candidate. Refuse DDL outside a verified disposable DB.
+-- Dormant candidate schema; owned-test runtime checks remain mandatory.
 BEGIN;
-DO $$ BEGIN
- IF current_database() !~ '^hustlen_test_[a-z0-9_]+$' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND shobj_description(oid,'pg_database') ~ '^hustlen-mrt-test:[a-f0-9]{24}$') THEN RAISE EXCEPTION 'Owned private-channel database required' USING ERRCODE='23514'; END IF;
-END $$;
 ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_requester_identity_key" UNIQUE(id,"requesterUserId");
--- prisma/migrations/20261026010000_scoped_support_candidate/migration.sql
+++ prisma/migrations/20261026010000_scoped_support_candidate/migration.sql
@@
 -- SQL-managed isolated candidate schema. No production installer or role activation.
 BEGIN;
-DO $$ BEGIN
- IF current_database() !~ '^hustlen_test_[a-z0-9_]+$' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND shobj_description(oid,'pg_database') ~ '^hustlen-mrt-test:[a-f0-9]{24}$') THEN RAISE EXCEPTION 'Owned Support candidate required' USING ERRCODE='23514'; END IF;
-END $$;
 CREATE SCHEMA hustlen_support_candidate;
```

All remaining SQL, including BEGIN/COMMIT, ownership-checking INSERT triggers,
runtime gates, constraints, immutability, scoped privileges and PUBLIC revocations,
would remain unchanged. No role/configuration/allowlist/grant would be provisioned.
The 8D historical message stream backfill would remain: on this retained database
there are no existing messages to copy; on an already-applied database it must
not be replayed. Schema presence is not permission to operate a candidate.

### History compatibility, not automatic checksum repair

The original 8D SHA256 is
`8737984cfac36d264b7968fac48efe1a081c433ac41764bd1792f258e84701d5`.
Changing these files changes their checksums even though removing anonymous
pre-DDL checks creates no different persisted schema for a successful installation.

This retained database has **neither** successfully applied. Its first 24
successful migration rows/checksums must remain byte-for-byte unchanged. Its
failed row must remain as an explicit rolled-back attempt, followed by a new
successful row with the reviewed corrected file's checksum; do not overwrite
old rows or checksums.

Existing databases that successfully applied the original files are a separate
compatibility case. Preserve their old SQL archives and ledger checksums. Do
not resolve them as rolled back, replay DDL, edit ledger checksums or run reset.
Before accepting the corrected history for such a database, require a reviewed
two-version compatibility record (old/new exact hashes plus catalog equivalence
for these two migrations). Any checksum accommodation must be limited to those
exact hash pairs after schema verification; unknown drift still fails closed.
`lib/migration-history.ts` currently rejects changed checksums, so this proposal
does NOT claim existing ordinary preflight already supports that exception.
Prisma's own drift/history diagnostics may also flag historical edits: their
behavior must be validated, not suppressed. Production rollout is excluded.

The implementation approval would cover preparing this explicit compatibility
record/tooling and the two reviewed SQL corrections; it would not authorize
modifying any other retained database. If compatibility cannot be demonstrated,
stop rather than normalize a mismatched ledger.

### Proposed recovery of this exact retained database

Only after implementation passes fresh ordinary/owned tests and the owner
approves this database operation:

1. Recheck effective host/port/database, NULL database comment, original completed
   checksums, exactly the one known failed attempt, and catalog absence of every
   object the failed migration could have added. Capture a private backup plus
   schema/row/ledger fingerprints. No credentials in output or committed files.
2. Mark only the inspected failed attempt rolled back with the local pinned CLI:

   ```powershell
   node node_modules/prisma/build/index.js migrate resolve --rolled-back 20261025160000_support_private_channel_candidate --config prisma7.config.ts
   ```

   This deliberately modifies migration metadata, not application tables; it
   does not itself undo SQL. The catalog evidence is why this resolution can be
   proposed here. Do not run it for any other state or automatically from setup.
3. Run `npm.cmd run db:setup` using Node 24.19.0/npm 11.x. This retries the
   corrected failed migration, applies the remaining chain and imports MRT data.
   Confirm all current migration names/checksums, zero unresolved attempts and
   120 official stations. Preserve original successful history and all original
   application rows/identities; only expected new schema/MRT rows may appear.
4. Snapshot all table rows (exact PostgreSQL JSON text), ledger and schema; run
   setup again and require equality. The rolled-back attempt remains recorded.
5. Re-review seed guards and target. Seed only if the owned local database still
   contains solely reviewed disposable demo data; run seed separately, never
   inside setup. Verify seeded local access against README rather than invent it.
6. Start `npm.cmd run dev`, verify a real useful HTTP response before reporting a
   browser URL, and record the exact process/stop instructions in the handoff.

## Coverage and results in this follow-up

Added `npm run test:ordinary-setup` / `tests/ordinary-setup.integration.test.ts`.
An explicit private `ORDINARY_SETUP_ADMIN_URL` must designate local `/postgres`;
the test never adopts a supplied development database name. It creates a random
`hustlen_devcheck_*` database exclusively, records its actual OID, keeps its
comment NULL, refuses create collisions, and verifies OID/comment before every
setup and cleanup. It does not loosen or reuse the existing runner's marker
contract. Only its own freshly created database is dropped, without FORCE or
termination of unrelated sessions. Connection target overrides are refused.

The test runs the real `db:setup` twice, checks migration names/checksums and
120 stations, requires no demo users/bookings, compares all public and candidate
table rows including the ledger, and asserts Support gates/inserts still refuse
on this ordinary database. Those post-setup assertions cannot execute until the
migration defect is repaired. The existing isolated runner must reject its
ordinary name; existing ownership/configuration tests remain independent.

Actual results so far:

- Ordinary setup regression: **FAIL reproduced**, one test, at the exact known
  private-channel migration. Fresh disposable fixture cleanup completed; an
  independent maintenance query found zero `hustlen_devcheck_*` databases.
  This is useful failing regression evidence, **not passing setup acceptance**.
- Existing safety/ticket/channel input/config tests: **10 passed**, zero failures
  or skips. This does not substitute for real owned-database candidate tests.
- An initial typecheck of the new test caught its environment-object typing;
  corrected before final verification. Final full `npm run typecheck`: **PASS**.
  Focused ESLint on the new integration test: **PASS**. `git diff --check`:
  **PASS**. No dependencies or lockfile were changed.
- Retained database after regression cleanup: still unmarked, 24 completed
  migrations and one unresolved attempt. No retained data/schema/ledger writes.

After approval, update the historical channel migration regression that currently
expects missing-marker DDL refusal: it must instead prove dormant schema can be
installed without a marker while channel/message writes still refuse. Retain
its populated upgrade, injected rollback, replay, old-client and row/checksum
preservation assertions. Add/retain equivalent 8D unconfigured/production/scoped
principal denials. Run fresh ordinary setup, the owned baseline success/failure
cleanup suite, relevant Support migration/security suites and focused R1 checks.
Do not relabel original R1–R7 evidence as newly executed tests.

No migration SQL, runtime flag, retained database, private environment or Compose
configuration has been modified by this investigation. No seed/server/push/deploy.

## Approved execution and actual results — 2026-11-04

The owner subsequently approved the complete proposal and requested local startup.
The two exact SQL corrections above were applied; archived originals and pinned
old/new hashes are documented in
`migration-history/DDL_INSTALL_BOUNDARY_COMPATIBILITY.md`. No general checksum
exception was added: existing drift checks still refuse historical mismatches.

A private custom-format PostgreSQL backup was saved under ignored local repair
artifacts. Immediately before recovery, read-only inspection verified the exact
target, NULL marker, 24 original successful checksums and the single known failed
attempt, absence of its tables/constraint/functions, and zero user/booking/ticket
records. Only that failed attempt was resolved as rolled back. Complete setup
then applied the remaining nine migrations and imported 120 stations. There are
33 completed migration entries, the one preserved rolled-back attempt and zero
unresolved attempts. Every original successful ledger row was compared exactly
and preserved; pre-existing table row fingerprints were preserved apart from
the approved ledger recovery and MRT reconciliation.

| New check | Actual result |
| --- | --- |
| Fresh ordinary unmarked `test:ordinary-setup` | PASS, 1 test; complete chain, station import, second setup exact row/ledger equality and runtime candidate denial |
| Retained database complete `db:setup` rerun | PASS; 86 public/candidate tables and complete ledger fingerprint equality |
| Owned `test:baseline` | PASS on retry; all 76 public tables preserved through setup/seed reruns; intentional failing child's database/upload cleanup and parent preservation verified |
| `test:support-channel-migration` | PASS, 5 tests; populated rollback/recovery/replay, exact prior rows/checksums, markerless write denial and old-client reads |
| Isolated runner `--support-staff-migration` | PASS, 5 tests; scoped schema rollback/recovery/replay, historical message preservation, old-client reads and unconfigured markerless runtime denial |
| Focused ownership/config/history-boundary units | PASS, 12 tests |
| Final full typecheck and focused ESLint on all changed tests | PASS |
| Full unit suite | **215 passed, 2 failed, 217 total**, no skips; see below |
| HTTP smoke | Homepage/login page 200; documented demo login 200; authenticated dashboard 200 with participant sections; smoke session logout 200 |

The first owned baseline attempt passed row repeatability but failed its
cleanup-evidence path parser, which accepted `/` only while Windows printed `\`.
The parser now accepts either separator; no ownership/cleanup condition was
removed. The fresh retry passed all assertions. Support migration fixtures now
create their temporary directories under the runner's owned artifact directory
instead of an assumed `/tmp` path. Their old before-DDL-refusal tests were replaced
with the approved runtime-refusal tests, retaining populated preservation and
late SQL failure tests.

The full unit failures are in unchanged files:
`tests/authorization-policy.test.ts` compares native Windows paths to forward
slash literals; `tests/ai-review.test.ts` expects rejection of a symlink by the
offline CLI, but Windows returned success for that attempt. The latter is a real
platform limitation of the existing offline review file boundary and should be
addressed separately; it is not evidence of a passing Windows review workflow.
No test was skipped or expectation weakened to hide these failures. This repair
does not activate that CLI or any AI/candidate feature. No full production build,
hosted CI, physical-device test or complete browser lifecycle rerun is newly
claimed.

After successful setup and seed-target review, the explicitly requested local
demo seed ran against the retained disposable database. Seeded access is the
README's existing ordinary-user demo access; no administrator was created.
The dev server runs at **http://127.0.0.1:3000/**, bound only to loopback. The
background npm launcher PID is recorded privately in the handoff; stopping it
does not stop PostgreSQL or delete the volume. Independently verified zero
remaining repair-test, child-failure or ordinary-devcheck databases.

Private `.env`, Compose settings, credentials, original database/volume and all
feature gates were preserved. Generated clients, backup, logs and row/ledger
fingerprints remain ignored. No push, deployment, reset or database drop was
performed on the retained database. Changes remain uncommitted for review.

## Remote-preservation checkpoint — 2026-11-23

The owner authorized committing the reviewed non-secret repair and a normal push
only to `origin/recovery/candidate-validation-20261103`. Preflight verified this
checkout and the live destination branch both at
`6b477c4194de0f618c7aa38a658a474d72e31fcb`. This section records the current
preservation checks separately from the 2026-11-04 execution evidence above;
the earlier server-running statements are historical, not current availability.

Current checks used local Node 24.19.0 and npm 11.17.0:

| Check | Current result |
| --- | --- |
| `npm run typecheck` | PASS; Next route type generation and full project TypeScript checking |
| `npm run lint` | PASS; full configured ESLint run |
| Pinned Prisma CLI `validate --config prisma7.config.ts` | PASS; schema validation only, no migration or database writes |
| `npm run test:unit` | 215 PASS, 2 FAIL, 217 total, zero skips |
| Migration archive/install-boundary tests within unit suite | PASS; both exact archived/corrected hashes and installation-only transformations |
| Working-tree/staged whitespace checks | Checked before commit; final result reported in the preservation handover |
| Database integration/setup/baseline suites | Not rerun; configured Docker engine unavailable; retained database untouched |
| Full production build | Not run; requires an accessible initialized database; no new build acceptance claimed |

The two current unit failures reproduce the earlier Windows offline-review
symlink-rejection and Admin route-path comparison failures in unchanged files.
Neither was fixed or suppressed as part of preservation. Earlier ordinary/setup,
owned cleanup and populated Support migration passes remain dated evidence,
not current reruns. This is a recovery checkpoint, not release readiness.

Only the reviewed source, tests, setup documentation and original SQL archives
are included. Private environment/Compose configuration, certificate material,
backups, uploads, dependencies, generated output and local artifacts are excluded.
No migration files were further edited during preservation; no database ledger,
schema, data, feature gate or account role was changed. No website restart,
certificate/firewall update, main/consolidation push or deployment is included.

### Scoped line-ending correction and clean-checkout verification

Preservation initially stopped before commit/push because Git's inherited
`core.autocrlf=true` staged LF versions of the four SQL artifacts while the
approved files, checksum records and tests described their existing CRLF bytes.
The owner explicitly authorized a scoped attributes correction and completion
of the same recovery-branch push. Raw comparison of the working tree, index,
original source commits and R7 established that EOL conversion fully explained
every mismatch; no checksum expectation or SQL statement needed changing.

`.gitattributes` now disables conversion on exactly these four paths:

- `prisma/migrations/20261025160000_support_private_channel_candidate/migration.sql`
- `prisma/migrations/20261026010000_scoped_support_candidate/migration.sql`
- `docs/migration-history/original/20261025160000_support_private_channel_candidate/migration.sql`
- `docs/migration-history/original/20261026010000_scoped_support_candidate/migration.sql`

Each rule uses `-text` and
`whitespace=blank-at-eol,blank-at-eof,space-before-tab,cr-at-eol`. This preserves
the approved raw bytes while keeping normal whitespace checks. There is no
broad SQL rule, global Git configuration change or repository-wide
renormalization. All four staged blob hashes now match the unchanged approved
records. See the compatibility document for the LF historical Git blob versus
CRLF installation-byte distinction.

Isolated clean checkouts of the proposed commit contents passed with both Git
conversion modes, `core.autocrlf=true` and `core.autocrlf=false`. All four hashes
matched in each checkout, and `tests/migration-history.test.ts` plus
`tests/migration-install-boundary.test.ts` passed **7/7 in each**. These are actual
checkout tests on Windows, not a claim of execution on Linux. No dependency
installation, service startup or retained-database access was required.

The immediately preceding full typing/lint/Prisma-validation results above are
reused: this follow-up changes attributes and appends preservation evidence only.
The two known Windows unit failures remain unresolved. Database integration and
full build checks remain unverified in this preservation pass; this checkpoint
does not establish release readiness. The final handover supplies the actual
commit SHA and independently queried destination SHA after the authorized push.
