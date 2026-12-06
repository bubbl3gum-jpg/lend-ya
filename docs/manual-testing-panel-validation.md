# Manual testing panel validation

The implementation under test was `018abd9dc7a09b9d26033ad5e73978bd40032c93`. It descends from `967672a74441f0941ba8dcc423743ada1d4d4d76` on `development/governance-mvp`. The final evidence update changes documentation only. The application schema, authentication handlers, QR verifier, booking writers and founder dispatcher retain their baseline Git contents.

## Environment and commands

Tests used synthetic fixtures on loopback PostgreSQL 17, Debian 13, Node 24.19.0, npm 11.9.0 and Chromium 154. Set `MRT_BROWSER_PATH=/usr/bin/chromium` for this environment. Headed runs used a private Xorg display (`DISPLAY=:79` and its private `XAUTHORITY` file). The database login in the example below belongs to an ephemeral test container. Use your own local synthetic setup connection when reproducing.

```bash
npm ci --no-audit --no-fund
npm run db:generate
export MRT_BROWSER_PATH=/usr/bin/chromium
export MRT_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:32768/hustlen_test_template
MANUAL_PANEL_VISIBLE_TEST=1 node_modules/.bin/tsx --test tests/manual-testing-panel.test.ts
npm run demo:testing
# Type stop in the terminal after it verifies all three actors.
npm run demo:testing -- --clean ID
npm run test:camera-reader
npm run typecheck
node_modules/.bin/eslint scripts/manual-testing.ts scripts/testing-panel/*.ts tests/manual-testing-panel.test.ts

for suite in auth-login-readiness rental-api meetup admin build; do
  MRT_TEST_DATABASE_URL="postgres://postgres@127.0.0.1:32768/hustlen_test_panelreg_${suite//-/_}" \
    node_modules/.bin/tsx tests/run-isolated.ts "--$suite"
done
```

## Results

| Check | Observed outcome |
| --- | --- |
| Headed launcher suite | 3 passed, 0 failed, 0 skipped. Two live workspaces used different app ports and disjoint accounts. Each app rejected the other workspace's browser session. |
| Three roles and selected rental | The real login endpoint and session endpoint verified each role. Renter created a booking. All three views followed its exact ID. Renter acceptance returned HTTP 403 and left it pending. Owner acceptance persisted CONFIRMED. The local report retained the failed browser attempt separately. |
| Reopen, preserve and resume | Closing and reopening the owner window restored its account. The second listing preserved the first rental. Resume recovered the same three IDs. Both a different Admin page and a foreign origin were denied controller access. |
| Database safety | 35 baseline migrations were available for normal deployment. An injected schema collision stopped startup before fixtures existed. Changing the ownership marker on that synthetic database prevented deletion. Cleanup succeeded after restoring the fixture's marker. |
| npm entry point | Headed launch, terminal stop and command-line cleanup passed on the synthetic development server. A second CLI run passed on password-authenticated PostgreSQL on another loopback port. |
| Camera reader | 1 passed. The checked-in public QR frame was decoded using the browser reader. |
| Type checking and targeted ESLint | Both commands exited 0 on the committed implementation. |
| Authentication readiness | 1 passed. |
| Rental API | 20 passed. |
| Meetup and QR | 16 passed. Coverage included actor and stage, expiry, replay, concurrent single consumption, consented test location, camera interruption, independent receipt and inspection. The repository browser regression uses a video fixture. |
| Admin | 7 passed, including API denials and authenticated desktop/mobile booking-detail navigation. |
| Production build | The isolated runner completed Next build with exit 0 and removed its owned test database. |

## Development attempts and limits

- The initial headless smoke suite passed 2 tests. Subsequent testing added actual participant-page checks, concurrent workspaces and a migration fault. Inspection identified a nonexistent owner start route. Both participant start windows now use the actual fixture listing and verify its rendered heading.
- Two intermediate headed runs passed the browser workflow and failed the migration diagnostic assertion. Prisma reported an aborted PostgreSQL transaction without emitting the assumed P3018 code. The launcher now retains the allowlisted transaction diagnostic and migration name. The final headed run passed all three tests.
- Two development typecheck attempts flagged child-process environment typing and a read-only test environment declaration. Both were corrected before the passing typecheck. Git's diff check also identified a trailing blank line in the runbook, which was removed.
- This environment returned HTTP 403 from the Playwright browser download CDN. Validation used the installed Chromium executable. Port 55433 was already allocated. Password-authenticated setup used a separate dynamically allocated loopback port.
- No physical camera was attached. The headed desktop, QR frame corpus and repository meetup regressions cover software behavior. The phone-photo pickup and return scans remain human acceptance items. Windows and macOS were not exercised. [Laptop acceptance steps](manual-testing-panel.md)
