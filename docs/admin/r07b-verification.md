# CHECKPOINT 01 · R07B verification ledger

Implementation revision `7c82b1dce04f65a479bfc54f3b068e64954e05db`. Implementation tree `8006c403f693c289c09c7f3d3ad78ddc7cfce032`. Assignment and delivery branch: `feature/stephen/r07b-founder-continuity`. Central migration approval is pending. The proposed migration is kept outside Prisma's deployment directory. The runbook and six-part migration proposal are in [r07b-checkpoint.md](r07b-checkpoint.md).

## Preflight and sources

The initial checkout was clean on `work`, with no upstream, at `77aae95e950939483dd1418cf83c5261bc0ed67e`. Its local objects lacked the accepted SHA. Default sandbox Git access failed at the network proxy; a permission-scoped remote query succeeded. An initial write-scoped clone could not create the directory on the read-only filesystem. A separately approved isolated HTTPS clone succeeded. Its origin for fetch and push was `https://github.com/bubbl3gum-jpg/lend-ya.git`. Git verified the clean assigned branch tracking origin at `967672a74441f0941ba8dcc423743ada1d4d4d76`, tree `3061afe9be4b42d5a14746e614b48a9b854548e8`. The integration ref matched that commit and main matched the initial checkout. The code commit used the Codex author identity because the inherited local Git identity belonged to the other founder.

Sources used include the supplied Q89/Q91/Q92 and sensitive-identity requirements, the supplied CHECKPOINT 01 clarification, repository AGENTS.md, R07A implementation and operations guide, Admin entry-point inventory, Admin gap analysis and actual migration/authorization/session code. The separate full Master Charter, standalone accepted report and independent core-gap assessment were unavailable in the supplied checkout and attachment locations. Historical exhibits were not used as implementation.

## Reproduction

Use a clean Node 24 checkout, PostgreSQL 17 on a disposable loopback port, and a locally installed Chromium. For each invocation supply a fresh `MRT_TEST_DATABASE_URL` with a unique `hustlen_test_*` database name; the runner verifies ownership, creates a database, and starts a separate application server where needed. Use `MRT_BROWSER_PATH` for Chromium. Generate Prisma only from the pinned lockfile and schema in the checkout. For the final independent build and static checks the checkout and generated client were separate from the application suites.

```sh
git clone --single-branch --branch feature/stephen/r07b-founder-continuity https://github.com/bubbl3gum-jpg/lend-ya.git lend-ya-r07b
cd lend-ya-r07b
git rev-parse HEAD 'HEAD^{tree}'
git merge-base --is-ancestor 967672a74441f0941ba8dcc423743ada1d4d4d76 HEAD
git diff --name-status 967672a74441f0941ba8dcc423743ada1d4d4d76 HEAD
npm ci --no-audit --no-fund
npm run db:generate
npm run typecheck
npm run lint
npm run test:unit
node_modules/.bin/tsx tests/run-isolated.ts --founder-continuity
```

Compare HEAD and tree with the final delivery report before running tests. Set DATABASE_URL to a separate local development database for client generation if required. For the suites below, the command prefix is `node_modules/.bin/tsx tests/run-isolated.ts`. Append `--r07b-provisional` to apply the candidate after R07A on a newly owned fixture. The `--founder-continuity` suite instead populates the R07A tables and calls the proposal itself. The earlier R06 → R07A verification used the unmodified `--founder-migration` group. Counts include node:test aggregate parents.

## Verification by requirement

| Requirement | Implementation and evidence |
| --- | --- |
| A. Baseline and permissions | R07A founder, migration and rehearsal tests plus the restricted runtime/operator/review connections in founder-continuity. Empty roster, aliases, rehearsal IDs, direct function calls and writes, original fence and protected history. |
| B. Offboarding | depart, guard_departure, departure_replay; fixture tests cover rollback, repeated attribution, terminal memberships/grants, alias session deletion, MFA key/challenge revocation, role and reviewer regrant refusal and a denied later association. The disputed-return HTTP suite takes a departed borrower alias through fresh ordinary login and actual receipt during vacancy. |
| C. Succession | latest_seat, replace_founder and generation-aware founder helpers. The populated upgrade retains the original two reviewed rental votes and physical history. The successor and continuing founder cast fresh votes, and the database fence accepts the new executor. Historical people cannot regain old appointment authority. |
| D. Sensitive operations | Closed fixture selectors and immutable revision rows, reauthentication helper, original sessions and SQL-only receipt. Tests exercise eight material field changes, missing values, supersession, single/zero votes, wrong credentials, alias denial, restored credentials and expiry, concurrent receipt and audit failure. Runtime has no private reads. |
| E. Ordering | Dedicated database connections observe actual lock waits for offboarding vs review/execution and successor vs old rental execution. The two-executor trial yields exactly one committed receipt. R07A rental contention and receipt-vs-finalization regressions also run. |
| F. Migration and regressions | Fresh migration stack in isolated databases, populated R07A upgrade, immutable historical cases/reviews/physical records, least privilege, founder browser/API, custody, return, moderation, Admin, history and auth suites. Both 08A orders remain integration tests for central coordination. |

## Results from the implementation revision

The fresh independent HTTPS clone recovered the implementation commit and tree above. Clean install, client generation, `npm run typecheck`, `npm run lint`, `npm run test:unit` (224/224) and the runner's `--build --r07b-provisional` (Next production build) passed. No production principal or real data was used.

| Runner flag | Pass / fail nodes | Local evidence directory under .test-artifacts |
| --- | --- | --- |
| --admin | 7 / 0 | f9bfcd58afd3c9d488f9fbc2 |
| --auth-login-readiness | 1 / 0 | b260e8b216e2961e44567e65 |
| --authorization | 8 / 0 | d7ed222a0f1aa182a0153e2a |
| --case-history | 8 / 0 | 0312983d1b0e9f53c2da7b41 |
| --custody-integrity | 1 / 0 | 96544142d06e4e71185b5345 |
| --database-principals | 7 / 0 | d9ba6020f0732e016d8913e0 |
| --disputed-return | 15 / 0 | 91ca67e8a2bde86e19170331 |
| --execution-rehearsal | 18 / 0 | 045a3207721b735fd3fc7d8e |
| --founder-continuity | 1 / 0 | d035228914f2dd3214a1efc1 |
| --founder-decisions | 7 / 0 | 5379053d54ed7d3b67f54184 |
| --mfa | 16 / 0 | 6d05d9a0749a1b58561e98cd |
| --moderation | 8 / 2 | e6202bcb3a801112230c29f6 |
| --staff-session | 13 / 0 | 9f83eb4ad0c5eaf7c99fbe6e |


## Failed attempts and retries

* The first founder HTTP run passed five of seven nodes. The departing actor received HTTP 401 after database session removal; the R07A-only assertion still required 403. The provisional test now distinguishes that session from the continuing founder, who receives 403 during vacancy. The next run passed seven of seven.
* The first history browser run passed six of eight nodes. A locator matched both the application error and Next's route announcer. The test now checks the application alert's text. Both the retry and the implementation-revision run passed eight of eight.
* The earlier moderation run passed ten of ten. On the implementation revision one browser subtest failed after an HTTP 200 while waiting for the listing restriction control to display the new value. The aggregate parent also failed. An isolated retry in the fresh remote checkout passed 10/10, run 083c7572fa8a3cf1f4fd9392. The browser result remains intermittent. No application or timeout change was made for this observation.
* The R07B database suite passed during incremental development, then passed with populated rental history, races and changed-field cases, and again with immutable replay attribution and restricted principals. The implementation-revision run also checked a populated synthetic MFA key and pending challenge.
* Historical R06 → R07A migration and restricted-role test: one of one passed with local evidence directory 85d33227b866c317e055ff87. Earlier disputed-return run passed 14/14; after adding the actual departing alias it passed 15/15.

## Limits and restoration

Raw temporary logs may expire with the Cloud environment. The tracked ledger retains the commands, outcomes, failure causes, revision and per-run identifiers. Only synthetic databases and restricted roles were tested. External revocation remains explicitly unverified. The only schema delivery in this branch is the provisional SQL. Central coordination must compare Eugene's candidate and approve the identifier and order before moving it into the migration chain, verifying both upgrades, and accepting a shared baseline. Real appointment mandates, lawful grounds, external revocation and any retention, notification or additional expiry decisions remain external prerequisites.
