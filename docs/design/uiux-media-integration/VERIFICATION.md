# Listing media integration review

The merge commit `e4ae9766d48b36911a832fc6d9427cc8ba1492fe` has Stephen’s UI commit `3cb71818a47acafaef4d68f82eeda8c75df6dc1c` as its first parent and Eugene’s media commit `7192821f7f2757f907ae8381e5d03f11482707e9` as its second. Their verified common ancestor is `114ac661f6a0f1756e2b7918062e13d4952389e2`. Commit `7c897b5883899935d168f766c6149572e229aaab` adds an independent read of the saved listing to the browser test.

## What to review

- The create and edit screens each have one photo input and one optional video input. The editor shows saved previews and pending selections. Owners can remove media, replace it, and see the changes after reloading. Removing the final photo from an active listing is refused. A media edit preserves a historical category the current editor no longer offers.
- Listing detail puts the owner’s edit action below the heading. Renters can enlarge a photo, close it with Escape and return to its thumbnail. The optional video uses the existing authorized media URL with byte-range support and a download link on playback failure. The rental form sits beside the gallery on desktop. A button above the gallery jumps to the form on narrow screens.
- The four conflicts were in listing detail, the edit route, the create form and the catalogue test. The combined forms use the redesigned layout, Eugene’s saved-media query and shared picker. The test checks exact key count, key and placeholder parity, and rendered labels. The 403 entries in each catalogue include the gallery, editor, media feedback and registration-to-login link. Listing data stays in its original language. The shared MRT picker and booking quotation retain their existing English copy.
- The media route, transactional listing update, upload validation, Prisma error reporting and operational error allowlists match Eugene’s pinned implementation. The tests check correlation IDs and redaction, scoped removal, blocked private-media reads, authorized partial reads and concurrent attempts to remove the last active photo. The integration uses the existing schema and migrations.

[Mac one-tab walkthrough](../../listing-media-review.md) · [12 application screenshots](review.webp)

## Release checks

The release profile used Linux, Node 24.19.0, PostgreSQL 17 on loopback and headless Chromium. The checked-out lockfile matched the dependency donor’s lockfile byte-for-byte. Installed package versions were checked, the isolated checkout received its own dependency tree, and `npm run db:generate` generated Prisma Client 7.10.1. The release builds used Next.js 16.4.5.

For the commands below, `MEDIA_PG` represents the local synthetic PostgreSQL connection prefix including the port, without a trailing slash. The checks used port 32768. Each database runner creates, marks, verifies and removes its own database. For a local rerun, choose an unused `hustlen_test_…` name. Run suites sequentially.

```sh
export MRT_BROWSER_PATH=/usr/bin/chromium
npm run typecheck
npm run lint
npm run test:unit
npm run test:vision-adapter
MRT_TEST_DATABASE_URL="$MEDIA_PG/hustlen_test_media_mvp_locked" npm run test:mvp
MRT_TEST_DATABASE_URL="$MEDIA_PG/hustlen_test_media_final_discovery" npm run test:discovery-localization
MRT_TEST_DATABASE_URL="$MEDIA_PG/hustlen_test_media_final_discovery_retry" npm run test:discovery-localization
MRT_TEST_BUNDLER=webpack MRT_TEST_DATABASE_URL="$MEDIA_PG/hustlen_test_media_journey" node_modules/.bin/tsx tests/run-isolated.ts --listing-media-journey
MRT_TEST_BUNDLER=webpack MRT_TEST_DATABASE_URL="$MEDIA_PG/hustlen_test_one_tab_review_locked" npm run demo:listing-media
```

| Check | Observed result |
| --- | --- |
| Type check and lint | Both passed against the corrected browser test. |
| Unit suite | First locked run passed 229/230. The unchanged vision adapter cancellation test observed zero calls while expecting one during concurrent checks. Its focused retry passed 6/6. The standalone full retry passed 230/230 with unchanged assertions. |
| Bilingual discovery and registration | First locked run passed 2/3. The English keyboard navigation assertion expired after five seconds during a concurrent browser run. The link had the correct destination and the server returned HTTP 200. A standalone retry on a fresh owned database passed 3/3 with the same source and timeout. The intermittent trigger is unconfirmed. |
| MVP regression and production build | 13/13 passed. The runner executed `next build`, then tested real authentication, listing media, visibility, byte ranges and browser navigation. Production cookies and browse hydration also passed against `next start`. |
| Combined owner and renter browser journey | 2/2 passed. The owner created, removed and replaced media and reviewed the saved listing. The renter enlarged a photo, played a WebM, received a real quotation and saw the localized fallback for a controlled decoding failure. The second test preserved a legacy listing category and its details. |
| One-tab walkthrough | Alice and Bob used normal sign-ins sequentially. The prepared tent contained two photos and a two-second MP4. A saved photo edit survived reload, playback advanced and a 16-byte range returned HTTP 206. Desktop and 390 px booking entry worked. Ctrl-C ended the launcher and checks confirmed removal of the disposable database and four upload files for this run. |

The passing locked runs recorded the MVP/build under `.test-artifacts/90e17fa57cd9b0ea84ab3324/`, discovery retry under `.test-artifacts/af03912a46a1ae5aeb4b3f4c/`, combined journey under `.test-artifacts/7185d56969fb6295bfb874f2/` and the one-tab review under `.test-artifacts/749826b7af05dba032cf1b18/` in the verification workspaces. A fresh run generates a new ID.

The browser journey generated 12 screenshots covering creation, editing and renter detail in English and Taiwan Traditional Chinese at 1440 px and 390 px. Full-resolution screenshots are regenerated under the run’s ignored `.test-artifacts/<run-id>/` directory. The screenshot sheet above shows all twelve. No horizontal overflow or media covering the booking entry was observed. A development badge can touch the edge of a scrolled narrow screen.

## Attempts and outstanding checks

- An initial cached dependency tree contained Next.js 16.4.3. Preliminary runs were repeated using the locked packages. Early type checking also caught mixed Playwright types in the new regression. The test now uses the same package for the browser and navigation helper.
- The first browser attempt reached the login redirect after a five-second URL expectation expired. The test now waits for that navigation. A legacy-category test switched from a label selector to the actual combobox accessible name while retaining the assertion on its value.
- The combined test timed out reading a successful PATCH response body during navigation. The locked run recorded HTTP 200 and arrival on the listing detail page. The corrected assertion verifies the PATCH status and reads persisted media through the signed-in owner’s listing GET. The action, assertions on retained/replaced media, and overall test deadline were preserved.
- The initial walkthrough checked for the compact booking link at desktop width. The corrected walkthrough exercises the desktop booking form and the compact link at 390 px.

Linux Chromium exercised MP4 and WebM on synthetic fixtures. Physical MacBook Air file picking, Safari playback and both founders’ visual review remain pending. Baseline adoption and any eKYC assignment require separate decisions.
