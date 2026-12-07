# Run the contextual UI candidate

The review branch is `feature/stephen/uiux-contextual-v1`. The starting commit is `114ac661f6a0f1756e2b7918062e13d4952389e2` on Stephen’s handoff-testing branch. That commit includes the manual three-account launcher, explicit owner acceptance and required camera preparation photo. The candidate changes presentation. It uses the existing migrations, APIs, permissions, booking and custody records.

## Stephen’s existing Mac workspace

In the running demo terminal, enter `stop` and keep Docker running. From the same checkout:

```sh
cd ~/lend-ya-manual-testing
git fetch origin feature/stephen/uiux-contextual-v1
git switch -c feature/stephen/uiux-contextual-v1 FETCH_HEAD
npm run db:generate
printf 'Paste your workspace ID, then press Return: '
read -r rental_workspace_id
npm run demo:testing -- --resume "$rental_workspace_id"
```

Use the branch creation command on the first switch. On later updates, switch to the existing local branch and run `git pull --ff-only origin feature/stephen/uiux-contextual-v1`. Resume requires the matching private workspace directory and original local Docker database. For a new disposable rental workspace, run `npm run demo:testing`.

## First installation on another laptop

Use Node 24, npm 11, Docker and a camera. From a new working directory:

```sh
git clone --single-branch --branch feature/stephen/uiux-contextual-v1 https://github.com/bubbl3gum-jpg/lend-ya.git
cd lend-ya
npm ci
npm run db:generate
npx playwright install chromium
```

If a dedicated local demo PostgreSQL server is already running on port 55433, reuse it. Otherwise, for a first installation with an unused port and container name:

```sh
docker run -d --name lend-ya-manual-db -p 127.0.0.1:55433:5432 -e POSTGRES_USER=p2p_user -e POSTGRES_PASSWORD=p2p_password postgres:17
npm run demo:testing
```

The owner, renter and ordinary Admin open in separate signed-in windows. Create the request as renter. In Admin, select that exact booking and click **Follow in all windows**. Accept it as owner. Reopen a closed window by entering `owner`, `renter` or `admin` in the launcher terminal. **Start another rental** creates another listing and keeps the previous rental.

## Camera acceptance on the laptop

1. Open the preparation camera in Owner, grant browser and macOS camera access, photograph the item and save the condition statement. A supporting upload can accompany the required photo. View the saved camera photo from Renter.
2. Complete the existing pickup check-ins. For a permitted simulated location, open **Development location options** and follow both acknowledgements. The physical camera still supplies the scan.
3. Owner generates the pickup QR. Photograph it with the phone. In Renter, scan the phone display with the laptop camera. Inspect the item and explicitly confirm receipt. Check the recorded pickup and timestamp in Admin.
4. For return, complete the check-ins and renter’s condition submission. **Renter displays the return QR and Owner scans.** Owner explicitly acknowledges physical receipt, then records the separate inspection decision. If a challenge expires, the issuer renews it. Close the first camera before opening the next participant’s scanner.
5. Compare the same saved preparation photo at pickup and return. **Capture problem** saves a redacted report locally. Use **Stop and preserve** to resume later. **Stop and delete workspace** removes the verified disposable workspace.

The screenshot gallery uses synthetic listings and isolated browser sessions. Camera-fixture captures show the application interaction. Physical camera and macOS visual acceptance require a laptop review.

[Page and state coverage](COVERAGE.md) · [Verification ledger](VERIFICATION.md) · [Screenshots](screens/)
