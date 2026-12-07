# Test one rental on a laptop

For this review branch, see the [contextual UI setup, camera walkthrough and screenshot gallery](design/contextual-v1/REVIEW.md).

Use a desktop with Node 24.19.0, npm 11, Docker, a camera and a phone. The launcher creates a disposable local database and three Chromium windows. Each window uses a separate signed-in browser profile. Keep its terminal open.

### First time

From the repository, run the following commands. The Docker command creates a dedicated local test server using the repository’s development credentials. If your existing local test server already uses port 55433 with those credentials, skip that line.

```sh
git fetch origin
git switch feature/stephen/uiux-contextual-v1
npm ci
npm run db:generate
npx playwright install chromium
docker run -d --name lend-ya-manual-db -p 127.0.0.1:55433:5432 -e POSTGRES_USER=p2p_user -e POSTGRES_PASSWORD=p2p_password postgres:17
npm run demo:testing
```

On a minimal Linux desktop, install Chromium's system dependencies with `npx playwright install-deps chromium`. If the browser download is unavailable, use an installed Chromium. On the tested Debian desktop, run `export MRT_BROWSER_PATH=/usr/bin/chromium` in the launcher terminal, then run `npm run demo:testing`. An existing dedicated local PostgreSQL installation can use `MRT_TEST_DATABASE_URL` with a loopback host, explicit port and a `hustlen_test_*` database name. If port 55433 belongs to another service, choose an unused loopback port for the test container and set this variable to that port. Its setup login needs permission to create databases and roles. Keep custom credentials in your private environment. The launcher creates its own uniquely named database and restricted application login.

### Update a Mac with an existing panel workspace

Copy the workspace ID printed at startup. In the running launcher terminal, type `stop` and press Return to preserve the rental. In that same terminal run:

```sh
git fetch origin feature/stephen/uiux-contextual-v1
git switch -c feature/stephen/uiux-contextual-v1 FETCH_HEAD
npm run db:generate
npm run demo:testing -- --resume YOUR_WORKSPACE_ID
```

If already on the review branch, use `git pull --ff-only origin feature/stephen/uiux-contextual-v1` in place of the two Git commands. Replace `YOUR_WORKSPACE_ID` with the copied ID. Reuse the same database container and `MRT_TEST_DATABASE_URL`. Run `npm run db:generate` after pulling. The launcher applies the photo-role migration to its owned workspace, including on resume. Earlier photos keep their original records. In Admin, select the pending booking, click **Follow in all windows** and confirm. Click **Open Owner**, then **Accept request** and **OK**. Cancel leaves the booking pending. The next Owner form is **Submit owner handoff**. Saving that form records condition evidence. Pickup still requires the real QR and renter receipt.

### Every session

1. Run **`npm run demo:testing`**. Wait for the terminal to verify OWNER, RENTER and ADMIN. Owner and renter open the fixture listing, and Admin opens the monitor. A new invocation creates a separate workspace.
2. In Renter, request the listing for available dates and select the meeting station. In Admin, choose the matching booking ID and click **Follow in all windows**. Both participants get their booking page and Admin gets the read-only booking detail in a second tab. If several bookings exist, select the one you want.
3. In Owner, accept the request. Click **Open preparation camera**, allow camera access, point the laptop at the item and click **Take photo**. This first camera photo is required. Under **Additional photos from your device (optional)**, you can attach saved pictures of a scratch or accessory. Attachments alone leave **Submit owner handoff** disabled. Complete the checklist and click **Submit owner handoff**. In Renter, open or refresh the same booking to see the submitted photos and time under **Owner handoff**. Both people can open those same photos at pickup and return. Both participants check in using the application controls. If you are away from the station, use **Use my current location as a temporary test meetup**, grant location access and follow the acknowledgements and check-in prompts in both windows. The resulting **TEST_LOCATION** records mean simulated location. If the browser cannot obtain a location, use the application's displayed instructions.
4. In Owner, click **Generate pickup QR** and photograph the displayed QR with your phone. Switch to Renter, click **Scan pickup QR**, allow the laptop camera and hold the phone photo in view. Complete the separate receipt and checklist. Check that the monitor records pickup.
5. For return, both participants check in and Renter records the return condition. In Renter, click **Generate return QR** and photograph it. In Owner, click **Scan return QR**, show the photo to the laptop camera, then acknowledge physical return. Check the return receipt and timestamp in Admin. Complete the owner inspection separately.

If a QR expires, the issuing participant clicks **Renew pickup QR** or **Renew return QR**. Take a new photo. Click **Stop camera** in the scanner or leave its booking page and wait for the camera light to go out before using the other window. The monitor refreshes every four seconds. Save participant drafts before following another booking or manually refreshing a participant page.

### Reopen, capture or stop

- Click **Open Owner**, **Open Renter** or **Open Admin booking detail** in the panel. If the panel itself is closed, type `admin` and press Enter in the launcher terminal. The terminal also accepts `owner` and `renter`.
- **Start another rental** creates a separate listing with the same accounts. Every preceding booking, inspection and receipt stays available in the booking selector.
- Under **Capture problem**, choose the actor, expected result and observation, then click **Save local report**. The panel displays the file path under `.test-artifacts/<workspace-id>/`. The JSON contains persisted facts, recent meetup events and browser-observed outcomes with a correlation ID when available. The fixed choices keep free-form credentials, tokens, notes and image data out of reports. Nothing is sent externally.
- Click **Stop and preserve** or type `stop`. Resume with `npm run demo:testing -- --resume ID`, using the ID printed on startup. Select the booking again after resuming. Keep the repository checkout, its private `.test-artifacts/ID` directory and the local database server.
- To delete the workspace, click **Stop and delete workspace** and confirm, or use `npm run demo:testing -- --clean ID` after stopping. Cleanup verifies ownership, deletes the database, runtime login and private launcher credentials, and retains the reports and compiler cache. To remove the reports too, delete that specific local artifact directory after cleanup. A startup migration failure preserves the database for diagnosis.
- If the dedicated Docker container is stopped, start it again with `docker start lend-ya-manual-db` before launching or resuming.

### Implementation boundary

The panel exists only in the launcher-controlled Admin page. Its actions require the page's local controller binding, the designated Admin session and the current database ownership marker. Ordinary app requests use the restricted synthetic login. The setup login stays in the controller and Prisma migration subprocess. Monitor reads use the existing Admin booking API and a projection of check-ins, meetup events and custody for the selected fixture booking. Browser request outcomes are shown separately from committed facts. This task adds no application routes, migrations, founder permissions or alternative scanning path.

Source baseline `967672a74441f0941ba8dcc423743ada1d4d4d76` comes from `development/governance-mvp` and includes R05/R06 custody and R07A founder decisions. R07B and 08A are on separate branches. Linux Chromium is the exercised platform. Physical laptop-camera acceptance requires the two scans above.

[Validation commands, results and limitations](manual-testing-panel-validation.md)
