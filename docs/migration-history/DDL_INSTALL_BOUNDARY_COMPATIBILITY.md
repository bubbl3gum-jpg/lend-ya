# Approved candidate schema installation correction

Owner approved on 2026-11-04. Scope: ordinary local development, not production
installation/activation. Only the initial anonymous before-DDL ownership blocks
in these two migrations were removed. The 8C opening comment was also corrected.
All persisted DDL, runtime ownership checks, constraints, function bodies,
privileges, backfill and BEGIN/COMMIT remain identical to the archived originals.

| Migration | Original SHA256 | Corrected SHA256 |
| --- | --- | --- |
| `20261025160000_support_private_channel_candidate` | `de40878b8df2bf4211e06836b0f73f1f449b9e2f66a66150401a46d4504166d0` | `b4be0c3f00602101d945d93130c141657db6927d312a432e16f03e051bed0246` |
| `20261026010000_scoped_support_candidate` | `8737984cfac36d264b7968fac48efe1a081c433ac41764bd1792f258e84701d5` | `a7207ca45ba96a7bd65d71dfa351687ec4e875cbe91ddf57f3e5510962363e1f` |

Original byte-for-byte files are retained under `original/<migration>/migration.sql`
in this directory. They are audit/history artifacts, not a second migration
directory to deploy. `tests/migration-install-boundary.test.ts` verifies both
exact versions and that the entire difference is the explicitly reviewed initial
DO block plus the 8C comment. It runs in `npm run test:unit`.

For a fresh ordinary database, apply the corrected chain with `db:setup`. No
test name, ownership comment or candidate flags are required. Live SQL tests
prove unmarked-database candidate operations remain denied. For a marked owned
test database, apply the same corrected chain with the existing isolated runner;
its create/adoption/ownership/cleanup rules remain unchanged.

For a database which already successfully applied an original version, **preserve
its existing ledger checksum**. The corrected migration produces the same stored
definitions on a successful installation, but this source equivalence test is
not inspection of that particular database's current schema. Do not replay it,
change checksums, or call `migrate resolve` merely because this record exists.
The existing preflight deliberately continues to reject checksum differences;
no blanket checksum bypass was added. A separately reviewed database-specific
catalog comparison is required before accepting an old/new history difference.
Prisma's own history/drift warnings must not be suppressed or treated as proof of
data loss. Existing production databases are outside this local repair.

For the one retained development database in the repair record, neither affected
migration was successfully applied. Read-only catalogs confirmed every object of
the failed first migration absent. After backup, only that failed attempt was
explicitly marked rolled back. `db:setup` then recorded new successful corrected
checksums; the original failed attempt and all 24 earlier successful ledger rows
were preserved. There was no rewriting of successful checksum history.

Original Batch 8C/8D documents describing refusal before DDL are historical
contracts superseded only for dormant schema installation by this approved local
correction. Their runtime, privacy, production, assignment, delivery and role
restrictions remain in force.

## Raw-byte preservation across Git checkouts

The approved hashes above describe the existing **CRLF bytes** used for the
reviewed Windows installation and original archives. They are not claims that
the archived files are byte-identical to the historical Git blobs. The original
8C/8D source commits and R7 store LF blobs whose SHA256 values are respectively
`0d7c71d7590123cb2852e8026f644aec375105e766b479420d400400529193b6`
and `562be0f2aa322645c9973f3d7a0935e68b2ceb3dd4d50b463d28c8212fcce7ce`.
The approved originals and those historical blobs are identical after EOL
normalization. The saved pre-repair 8C ledger also records the approved CRLF hash.
No historical source or archive was reconstructed to obtain a preferred hash.

During preservation, inherited `core.autocrlf=true` converted all four files to
LF in the index while leaving their working-tree CRLF bytes intact. That broke
the pinned raw hashes. The narrowly scoped `.gitattributes` rules now set `-text`
on exactly the two corrected migrations and two original archives. Their
`whitespace` attribute recognizes CRLF while retaining the default trailing-
whitespace and space-before-tab checks. Other SQL files are unaffected.

The approved file bytes, hash expectations and SQL statements were not changed.
Only those four index entries were refreshed under the new attributes; there
was no repository-wide renormalization or global configuration change. Isolated
clean checkouts of the staged proposal were exercised with both
`core.autocrlf=true` and `core.autocrlf=false`. Both retained all four approved
hashes and passed all seven focused migration-history/install-boundary tests.
This is Git conversion-mode coverage on Windows, not an executed Linux runtime
or a new database migration acceptance run. Existing successful database ledger
checksums must still be preserved and reviewed as described above.
