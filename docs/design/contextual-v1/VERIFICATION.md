# Candidate verification ledger

Baseline `114ac661f6a0f1756e2b7918062e13d4952389e2` matched the remote handoff-testing branch when fetched. The delivery branch did not exist then. Work used a separate checkout on Linux with Node 24, local PostgreSQL 17 and Chromium. The Windows reference draft and physical camera hardware were unavailable. The tables below distinguish test fixtures from human visual acceptance.

## Reproduce

From this candidate on an isolated development machine, run `npm ci`, `npm run db:generate` and install Chromium. Set `MRT_BROWSER_PATH` to its executable. Set `MRT_TEST_DATABASE_URL` to a **new** `hustlen_test_...` database name on the dedicated loopback PostgreSQL test server. The isolated runner creates the database, records its ownership and cleans it up. Run the browser suites sequentially. To regenerate the screenshot evidence:

```sh
MRT_VISUAL_REVIEW_DIR="$PWD/docs/design/contextual-v1/screens" npm run test:rental-browser
```

The gallery uses 1440 × 960 and 390 × 844 viewports. The test uses a real login per participant and reads or submits through the app. Listing media in this fixture comes from the repository’s sample camera illustration. Browser camera acceptance uses a synthetic video device. Persisted photos, explicit confirmation and invalid/expired/replayed requests are tested independently of visual appearance.

## Findings during implementation

- The first type check after moving conversation safety controls caught mismatched JSX. The first rental run had already completed booking, handoff, inspection, reviews and restart, then encountered the invalid module during hot reload. Fixed the panel nesting and repeated the suite.
- The next rental capture tried to resolve the Admin path against a blank page after restart. Passed the isolated server origin explicitly. A later run lost the second listing quotation during a development-page navigation. The dedicated rerun used a stable source tree with the original assertions and timeouts.
- The first camera regression expected the old meetup heading. Updated the assertion to the current pickup heading. The next attempt exposed a genuine UI defect: the server computes evidence readiness during preparation or return submission, while QR issuance comes later. The view now opens QR and receipt controls from the recorded pending pickup/return stage. The server still decides issuance and verification. Subsequent camera cases lost their server in that failed run; the finished failure worker was terminated to release the owned test environment.
- The first Admin navigation run reached its 12-second login navigation timeout during concurrent compilation. Its five preceding authorization, aggregate and data-read subtests passed. Retained the original timeout for the standalone rerun.
- The initial localization unit assertion expected 335 keys. Added translated copy has an explicit catalogue count and matching keys/interpolation in both locales. The discovery integration assertion also needed to locate the daily price in the new item heading.
- The account test detected a residual 0.01 ms transition under reduced motion. The shared rule now disables transitions and animations for that preference.
- Contrast calculated using WCAG relative luminance: primary ink on the light surface 12.67:1, secondary ink on the light canvas 5.50:1, white on the primary button 7.73:1, dark-theme secondary ink on surface 7.98:1. MRT line identities retain their original colors.

The [coverage register](COVERAGE.md) describes the retained gates and route families. The review branch has no new schema, auth role, production integration or public deployment.

## Executed checks

Application source through `b462f67`. The subsequent gallery and report commits contain review evidence. All commands ran from the candidate checkout. `MRT_TEST_DATABASE_URL` selected fresh owned databases on loopback port 32768, and `MRT_BROWSER_PATH=/usr/bin/chromium` selected Linux Chromium.

| Command | Observed result |
| --- | --- |
| `npm run typecheck`, `npm run lint` | Passed, including the camera-lifetime change. |
| `npm run test:unit` | 225 passed. |
| `npm run test:rental-browser` with `MRT_VISUAL_REVIEW_DIR="$PWD/docs/design/contextual-v1/screens"` | 7 passed in the final gallery run. Request, explicit acceptance, camera evidence, receipt and return, inspection, reviews, dispute and dual-founder decision, restart, loading, failed reads, historical dates and money. |
| `npm run test:admin` | 7 passed on the standalone rerun. Includes authenticated pages and denial paths, search, pagination, small screens and logout. |
| `npm run test:authorization` | 8 passed. |
| `npm run test:chat` | 14 passed, including two browser participants, restrictions, moderation and coordination while completing a rental. |
| `node_modules/.bin/tsx --test tests/manual-testing-panel.test.ts` | 3 passed. Three verified independent identities, reopen, workspace preservation, booking monitoring, camera requirement and report boundaries. |
| `npm run test:heritage-ui` | 1 passed. Theme persistence, System appearance, keyboard interaction, drawer focus, reduced motion and discovery preference behavior. |
| `npm run test:discovery-localization` | 2 passed after moving the localized price assertion to the item heading. Includes both locales, themes, form state, private record exclusion, and a failed-read path. |
| `npm run test:meetup-camera` | 8 passed on the final standalone run, including normal pickup and return QR decoding from synthetic video, explicit receipt, replay/expiry, denied permission, interruption and navigation cleanup. |
| `npm run test:account-design` | 1 passed after exercising mobile logout through the account drawer. Includes actual name persistence, validation, failure retry, keyboard focus and reduced motion. |
| `npm run build:verify` | Passed on the final source in a fresh isolated database. All app routes compiled. |

After the QR disclosure fix, the isolated camera run completed pickup but caught a lost camera-denial message on return. Polling cleanup was invalidating a new camera operation when server-rendered props caught up to the same recorded stage. Camera cleanup now follows the booking, participant, physical stage, session end, explicit stop and component unmount. The account test also reached small-screen logout and needed to open the account drawer to exercise that action.

The screenshot test waits for visible images to decode, waits for the original evidence image before capturing its gallery, and checks for horizontal overflow at both widths. The reviewed set contains 26 PNGs plus overview sheets. [Desktop](desktop-overview.jpg) · [Mobile](mobile-overview.jpg)

Remaining human checks are macOS camera permissions, phone-photo pickup and return scans, and both founders’ visual review. The gated pilots received shared layout and theme coverage; their complete internal workflows were not individually exercised. The prior Windows design draft was unavailable.

To verify the release independently, clone the delivery branch into a new directory, compare `git rev-parse HEAD` and `git rev-parse HEAD^{tree}` with the delivery report, and run `git merge-base --is-ancestor 114ac661f6a0f1756e2b7918062e13d4952389e2 HEAD`.
