# Professor desktop demonstration

Use Node 24, npm 11, PostgreSQL 17 and a current browser. From the checkout of `feature/stephen/professor-demo-controls`, install the locked packages and generate the client once.

```sh
npm ci
npm run db:generate
npm run practice:prepare
```

If an existing **local test** PostgreSQL installation already listens on port 55433 with the repository’s development login, run `npm run demo:professor`. Otherwise use a dedicated container. Run the first command only when creating it. On subsequent visits use `docker start lend-ya-professor-pg` if it is stopped.

```sh
docker run -d --name lend-ya-professor-pg -p 127.0.0.1::5432 -e POSTGRES_USER=p2p_user -e POSTGRES_PASSWORD=p2p_password postgres:17
```

Run this block in the project directory each time Docker starts. It discovers the current database port and waits for PostgreSQL.

```sh
until docker exec lend-ya-professor-pg pg_isready -q -U p2p_user; do sleep 1; done
demo_pg_port=$(docker port lend-ya-professor-pg 5432/tcp | awk -F: '/^127\.0\.0\.1:/ { print $NF }')
export MRT_TEST_DATABASE_URL="postgres://p2p_user:p2p_password@127.0.0.1:${demo_pg_port}/hustlen_test_template"
npm run demo:professor
```

### Open the rental

See [the illustrated Admin and participant walkthrough](professor-demo-controls.md) for the classroom location switch, first sign-in and recovery setup.


1. Leave the terminal running. Open the printed **/login** URL in three separate browser profiles, for example Chrome for Alice, another Chrome profile for Bob and Safari for Admin. All use the same URL and their own ordinary login. Open the printed `sign-in.txt` locally for the three initial passwords.
2. In Bob’s session, open the printed **tent** URL, open Alice’s profile, go Back, choose start/end times and Taipei Main Station, then request the rental. One day costs 300 with a 500 refundable deposit. Alice can open Bob’s profile from the incoming request and return to accept. The Admin can observe the booking in the ordinary Admin area.
3. Alice opens the preparation camera and takes a fresh photo of the **item**. Complete the handoff form. Bob can open the saved evidence before pickup. At the agreed station, use the app’s normal location checks. Alice displays the pickup QR. Bob scans it with the laptop camera and confirms physical receipt separately. To use one laptop, photograph the displayed QR on a phone and show that image to the scanning session’s laptop camera. Close the previous camera before opening another. Renew an expired code in the issuing session and take a new photo.
4. At return, Bob submits return condition and displays the return QR after the required check-ins. Alice scans it, confirms receipt and performs the separate condition inspection. For a classroom handoff, Admin can enable Developer Mode. Set a new meeting point for each stage.
5. For recovery, use Bob’s email on **Forgot your password?** and open the new message in the terminal’s printed local inbox folder. Open its link, set a new password, then sign in again. After resetting, use Bob’s new password when resuming. For identity practice, open your account menu, choose **ID photo practice & trust**, and select **Start photo practice**. Use a sample card for both captures.

Newly registered participants see the sample-card movement challenge at first sign-in. Existing participants can try the same exercise in the account menu. Stay on this branch when following the capture instructions. [Held-card review on one laptop](identity/HELD_CARD_REVIEW.md)

Press Control-C to stop the web server and worker. The database, bookings, uploaded rental evidence and local inbox survive. The first terminal line gives the exact `npm run demo:professor -- --resume …` command. Run it from this checkout with the same PostgreSQL container. A fresh launch without `--resume` creates a separate database.

The database setup login stays with the launcher. The app and local mail worker share a restricted role inside that workspace. The launch uses actual station coordinates, camera permission, QR expiry, scanner checks and receipt requirements. It opens no testing panel or browser automation. Private login files, workspace keys and inbox messages live in the Git-ignored `.test-artifacts` directory.

### Reproduce the workspace check

With the local PostgreSQL settings above, `node --import tsx --test tests/professor-workspace.test.ts` creates its own database, deploys migrations, exercises Prisma registration and checks the application role’s account-write restrictions. It cleans up only that test’s marked database and role. On Mac, still verify the physical webcam, phone-photo QR scans and station geolocation in person.
