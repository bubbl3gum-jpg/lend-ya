# MRT meetup guide and countdown

Wayfinding review branch `feature/stephen/meetup-wayfinding`. No new hosted setup, shared grants or registered migrations.

## One-tab review

Use the repository's Node 24 and npm lockfile, local PostgreSQL with an account allowed to create a disposable database, and a clean checkout. Use an empty local environment with no Railway variables or shared .env file. For a local PostgreSQL server listening on 127.0.0.1 port 5432, configure your local PGUSER and PGPASSWORD privately, then run these commands from the repository. Adjust the port if needed. The launcher creates a fresh database and refuses to adopt an existing one.

```sh
npm ci
DATABASE_URL=postgresql://127.0.0.1:5432/postgres npm run db:generate
export MRT_TEST_DATABASE_URL=postgresql://127.0.0.1:5432/hustlen_test_meetup_review
export MRT_TEST_BUNDLER=webpack
```

Run `npm run demo:meetup:guide`. Open http://localhost:3000/login in one browser tab. Use the local seed accounts in `prisma/seed.ts`. The owner is Alice and the renter is Bob. The console gives the temporary local reviewer login. Use only synthetic records. Stop with Ctrl-C after review to remove the disposable database.

1. Sign in as Bob. Open My rentals and the confirmed camera booking. Compare the compact countdown with the full clock and scheduled Taipei time. Sign out and repeat as Alice. The remaining time naturally decreases between logins.
2. Look for the illustrated 詢問處 sign or the agreed counter. Open **Maps & outdoor compass** (or **Meeting tips** when coordinates are unavailable). Check the station pin and current check-in radius. Location permission is requested only on **Start outdoor compass** or the existing independent arrival action. Try denying permission, collapsing directions and switching tabs. A map link hands the destination to that provider if opened.
3. As the disposable reviewer, go to Admin → Locations. Select Taipei Main Station. Open **Information counters**. Test a clearly labelled synthetic record on the disposable database only. Add a second with a different stable code. Use both languages, direction text for each approach, the unpaid-side check and a review reason. Leave unverified pins and photos blank.
4. As Bob, request a new booking on Alice’s tent at the same station. A sole available point is displayed automatically. Choose one if there are several. Check the quoted request and the pending booking as Alice before accepting. Withdrawing or revising a counter flags the existing choice and never replaces it. The earlier camera booking keeps its station-only guide.
5. Use `npm run test:meetup-guide` with a fresh local test database target and `MRT_BROWSER_PATH` pointing to Chromium for the focused two-session test. `npm run test:meetup` includes these cases plus the existing verification suite. Test evidence is written under the run-specific .test-artifacts directory.

## What the clock means

The countdown uses an application server time sample and the scheduled pickup or return instant. Pending chat proposals retain the old time, while approved changes use the saved booking. An accepted replacement in a missed-return case uses the current return plan. Declined and missed replacements cannot move the clock. The clock reports the due minute and elapsed time neutrally. It cannot trigger fees, escalation, trust changes, check-ins or receipt. Booking details refresh through the existing status polling. Dashboard times reflect the last dashboard load and chat times the latest handoff panel response. Refresh after changing an appointment elsewhere. Display times can differ briefly with network latency, browser sleep or device clock changes.

## Sources and field verification

The catalogue in `data/mrt/official-network.json` cites Taipei Open Data, Metro Taipei and New Taipei Metro. The 2026-10-16 snapshot contains 120 physical stations, 109 with station coordinates. The other 11 retain signage guidance. Station coordinates identify areas, with no proof of a counter, exit, floor or paid-side access. Never reuse a station coordinate as a counter survey. Links to [Taipei Metro](https://web.metro.taipei/pages2026/WebRouteMap) and [New Taipei Metro](https://www.ntmetro.com.tw/basic/?node=10138) are starting points for operator checks.

Start with Tamsui R28, Hongshulin R27, Zhuwei R26, Beitou R22 and Taipei Main R10/BL12. Use one sheet row per counter. Check both approaches in person, especially where different exits or lines lead to disconnected concourses. Record relevant signs visible **before** leaving the paid area and a route from the street that requires no tap-in. Record any inaccessible or temporary route as unavailable. Keep the walkthrough clear of gates, queues and emergency routes. Photograph the signage only with permission. Exclude faces and personal details, strip metadata and verify usage rights. Store an approved WebP in `public/mrt-counters/<sha256>.webp` before a review build. The Admin field references that reviewed asset by its content digest. No remote images, uploads or unverified counter locations are bundled.

The compass uses [Turf bearing](https://github.com/Turfjs/turf/tree/master/packages/turf-bearing) and the existing spherical distance calculation. Fresh fixes with accuracy at most 50 m and age under 30 seconds support approximate outdoor guidance. The compass stops as soon as the reported accuracy circle touches the area around its target (configured station radius, with a 75 m minimum for guidance). Follow the gate signs from there. Stopping removes both sensors and prevents later drift from restarting the arrow. A low-accuracy fix, stale timestamp, timeout and permission denial have distinct messages. Signal bars measure cellular reception. Indoor satellite reception and permission for precise location can differ. The counter drawing is a generic sign example. It does not certify a floor, exit or counter. Without an absolute heading the guide shows a cardinal direction. Heading expires after five seconds. The watch stops on close, page hide, denial, unmount or ten minutes. It does not share live location with the other member. Indoors or across floors, use the agreed written landmark. The original geofence and physical QR process remain independent.

## Data and rollback

The counter proposal in `tests/support/meetup-counters.sql` is limited to a marked isolated test cluster. The server requires development mode, a localhost origin, matching disposable URLs and the owned database marker. Saving uses active Admin authorization, an origin check, locked revisions, a reason and an audit event. Counter associations are inserted in the booking transaction and protected from edits. No historical bookings are backfilled. Only the opted-in test workspace can offer counter selection. A station with no verified counter retains the existing station-level agreement.

Shared use still needs reviewed site records, a coordinated schema and permission review, all writers updated together, and operator checks for retirements. No live migration is included. Stop the local demo to remove its test data. Reverting the branch removes the UI and test proposal. Leave any future shared evidence intact and coordinate rollback before enabling it outside development.

Physical checks remain pending on iPhone Safari and Android Chrome, including sensor permissions, landscape heading, underground accuracy, weak network, both approaches and independent arrival followed by actual QR and handoff.
