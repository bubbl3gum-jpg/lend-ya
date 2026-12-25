import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { expect, type Page, type APIResponse } from "playwright/test";
import { checklistItems } from "../lib/rental-checklist";
import { withPreparationPhoto } from "./support/preparation-photo";
import { professorApp } from "./support/professor-app";
import { nextTaipeiMonth, selectRentalPeriod } from "./support/booking-calendar";
import { launchBrowser } from "./support/browser";

test("Admin location mode preserves both handoffs, deposit safety and separate approval of a completed rental", async t => {
  const { workspace, ids, listing, base } = await professorApp(t);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const point = { latitude: 22.1, longitude: 121.1, accuracy: 10 };
  const makePage = () => browser.newPage({ baseURL: base, geolocation: point, permissions: ["geolocation"],
    viewport: { width: 1380, height: 910 }, colorScheme: "light" });
  const admin = await makePage(), owner = await makePage(), renter = await makePage();
  const endpoint = "/api/admin/locations/developer-mode";
  const headers = { Origin: base, "X-Demo-Location": "1" };
  const ok = async (response: APIResponse, expected = 200) => {
    assert.equal(response.status(), expected, new URL(response.url()).pathname + " returned " + response.status());
    return response.json();
  };
  assert.equal((await admin.request.get(endpoint)).status(), 401);
  const signIn = async (page: Page, role: "OWNER" | "RENTER" | "ADMIN") => {
    const result = await ok(await page.request.post("/api/auth/login", { data: {
      email: workspace.email(role), password: workspace.keys.passwords[role],
    } }));
    assert.equal(result.user.id, ids[role]);
  };
  await signIn(owner, "OWNER");
  await signIn(renter, "RENTER");
  await signIn(admin, "ADMIN");
  const initial = await ok(await admin.request.get(endpoint));
  assert.equal(initial.enabled, false);
  const data = { ...initial, enabled: true };
  assert.equal((await owner.request.get(endpoint)).status(), 403);
  assert.equal((await renter.request.post(endpoint, { headers, data })).status(), 403);
  for (const h of [{ ...headers, Origin: "https://foreign.invalid" }, { Origin: base }])
    assert.equal((await admin.request.post(endpoint, { headers: h, data })).status(), 403);

  const grants = async () => (await workspace.db.query(
    "SELECT actor_id, user_id, amount FROM manual_panel.wallet_grant",
  )).rows;
  assert.deepEqual(await grants(), []);
  const station = (await workspace.db.query('SELECT "stationId" FROM "ListingStation" WHERE "listingId"=$1', [listing])).rows[0].stationId;
  // The same daily rate also supports a short booking and partial hours.
  for (const [endAt, expected] of [
    ["2038-01-01T12:00+08:00", { fee: "25.00", days: 0, extraHours: 2, requiredBalance: "525.00", canRequest: false }],
    ["2038-01-02T11:01+08:00", { fee: "325.00", days: 1, extraHours: 2, requiredBalance: "825.00", canRequest: false }],
  ] as const) {
    const { quote } = await ok(await renter.request.post("/api/bookings", { data: {
      listingId: listing, meetingStationId: station, startAt: "2038-01-01T10:00+08:00", endAt, quote: true,
    } }));
    assert.deepEqual(quote.walletEstimate, expected);
  }
  const wallet = "/api/admin/wallet";
  const postWallet = (page: Page, body: object, origin = base) =>
    page.request.post(wallet, { headers: { Origin: origin }, data: body });
  // The request needs 500 deposit + 900 for the requested three days.
  // The two receipts later show less than an hour of actual usage.
  const rental = {
    listingId: listing, meetingStationId: station, startAt: "2038-01-01T10:00+08:00", endAt: "2038-01-04T10:00+08:00",
  };
  const requestKey = randomUUID();
  const request = (key = requestKey) => renter.request.post("/api/bookings", {
    headers: { "Idempotency-Key": key }, data: rental,
  });
  assert.equal((await request()).status(), 409);
  assert.deepEqual((await ok(await renter.request.get("/api/bookings"))).bookings, []);
  await ok(await postWallet(admin, {
    userId: ids.RENTER, amount: "1400", reason: "Tent rental", requestId: randomUUID(),
  }));
  const quote = async () => (await ok(await renter.request.post("/api/bookings", {
    data: { ...rental, quote: true },
  }))).quote.walletEstimate;
  assert.deepEqual(await quote(), { fee: "900.00", days: 3, extraHours: 0, requiredBalance: "1400.00", canRequest: true });
  const { booking } = await ok(await request(), 201);
  assert.equal(booking.status, "PENDING");
  assert.equal(Number(booking.totalPrice), 900);
  // A lost response can be replayed, but a new request can't reuse the hold.
  assert.equal((await ok(await request(), 201)).booking.id, booking.id);
  assert.equal((await quote()).canRequest, false);
  assert.equal((await request(randomUUID())).status(), 409);
  assert.equal((await ok(await renter.request.get("/api/bookings"))).bookings.length, 1);
  const api = "/api/bookings/" + booking.id;
  const shot = (name: string) => path.join(workspace.dir, name + ".png");
  const captureWallet = async (page: Page, name: string) => {
    if (process.env.WALLET_SCREENSHOTS === "1") {
      await page.screenshot({ path: shot(name), fullPage: true, animations: "disabled", caret: "initial" });
    }
  };
  const accept = () => owner.request.patch(api, { data: { action: "accept" } });
  const approval = { action: "approveRental", bookingId: booking.id };
  const available = (page: Page) => page.locator("dt").filter({ hasText: /^Available balance$/ }).locator("..").locator("dd");
  const held = renter.locator("dt").filter({ hasText: /^Held deposits$/ }).locator("..").locator("dd");
  const entry = async (page: Page, label: string, amount: string) => {
    const row = page.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Booking #" + booking.id);
    await expect(row).toContainText(amount + " credits");
  };
  await renter.goto("/account/wallet");
  await expect(available(renter)).toHaveText("900.00 credits");
  await expect(held).toHaveText("500.00 credits");
  await entry(renter, "Deposit held", "-500.00");
  await expect(renter.getByText("Rental fee paid", { exact: true })).toHaveCount(0);
  assert.equal((await ok(await accept())).booking.status, "CONFIRMED");
  assert.equal((await accept()).status(), 409);
  await renter.reload();
  await expect(available(renter)).toHaveText("900.00 credits");
  await expect(held).toHaveText("500.00 credits");
  await entry(renter, "Deposit held", "-500.00");
  await captureWallet(renter, "renter-wallet-held");
  assert.equal((await postWallet(admin, approval)).status(), 409);
  const op = (page: Page, name: string, body: object) => page.request.post(api + "/meetup/" + name, { data: body });
  const status = async () => ok(await owner.request.get(api + "/meetup/status"));
  // Compile the development status route before checking the arrival button.
  assert.equal((await status()).purpose, "PICKUP");
  const route = "/bookings/" + booking.id;
  const testButton = (page: Page) => page.getByRole("button", { name: "Use current location for testing" });
  const panel = (page: Page) => page.getByRole("region", { name: "Test meeting point" });
  await admin.goto("/admin");
  const toggle = admin.getByRole("switch", { name: "Developer Mode" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await admin.getByRole("region", { name: "Developer Mode" }).screenshot({ path: shot("admin-off") });
  for (const page of [owner, renter]) {
    await page.goto(route);
    await expect(page.getByText("I've Arrived", { exact: true })).toBeVisible();
    await expect(testButton(page)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Rental billing" })).toContainText("Deposit: 500.00 credits");
    await expect(page.getByRole("region", { name: "Rental billing" })).toContainText("Estimated rental fee: 900.00 credits");
  }
  assert.equal((await status()).temporaryLocation, null);
  const stale = { purpose: "PICKUP", action: "create", ...point, timestamp: Date.now(), acknowledged: true, revision: initial.revision };
  assert.equal((await op(owner, "test-location", stale)).status(), 403);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await admin.getByRole("region", { name: "Developer Mode" }).screenshot({ path: shot("admin-on") });
  assert.equal((await admin.request.post(endpoint, { headers, data })).status(), 409);
  assert.equal((await op(admin, "test-location", stale)).status(), 403);
  assert.equal((await op(owner, "test-location", stale)).status(), 409);
  const simulate = async (setter: Page, other: Page, phase: string) => {
    await expect(testButton(setter)).toBeVisible({ timeout: 12000 });
    await panel(setter).screenshot({ path: shot(phase + "-set") });
    await testButton(setter).click();
    const agree = other.getByRole("button", { name: "Agree to this test location" });
    await expect(agree).toBeVisible({ timeout: 12000 });
    await panel(other).screenshot({ path: shot(phase + "-agree") });
    const check = () => ({ purpose: phase, mode: "location", requestKey: randomUUID(), ...point, timestamp: Date.now() });
    assert.equal((await op(setter, "checkin", check())).status(), 409);
    const [agreement] = await Promise.all([
      other.waitForResponse(r => r.url().endsWith("/meetup/test-location") && r.request().method() === "POST"),
      agree.click(),
    ]);
    assert.equal(agreement.status(), 200);
    await expect(panel(other)).toContainText("You both agreed");
    if (phase === "PICKUP") {
      const outside = await ok(await op(other, "checkin", { ...check(), latitude: 22.5 }));
      assert.equal(outside.checkIn.outcome, "OUTSIDE");
    }
    for (const page of [setter, other]) {
      const saved = page.waitForResponse(r => r.url().endsWith("/meetup/checkin"));
      await page.getByText("I've Arrived", { exact: true }).click();
      const response = await saved;
      assert.equal(response.status(), 200);
      assert.equal((await response.json()).checkIn.outcome, "TEST_LOCATION");
    }
  };
  const evidence = { conditionConfirmed: true, returnConfirmed: true,
    checklist: Object.fromEntries(Object.keys(checklistItems).map(key => [key, "yes"])) };
  const sendPhoto = () => owner.request.post(api + "/handoff", { multipart: withPreparationPhoto(evidence) });
  await ok(await sendPhoto());
  // Confirm the renter can read the preparation photo before entering the timed
  // location flow. This also compiles the private evidence route on a cold dev server.
  const [photo] = (await ok(await renter.request.get(api))).booking.evidencePhotos;
  assert.equal(photo.stage, "HANDOFF_OWNER");
  const savedPhoto = await renter.request.get(api + "/evidence/" + photo.id);
  assert.equal(savedPhoto.status(), 200);
  assert.equal(savedPhoto.headers()["content-type"], "image/png");
  await simulate(owner, renter, "PICKUP");
  const issue = async (page: Page, purpose: string) => {
    const qr = await ok(await op(page, "issue", { purpose, requestKey: randomUUID() }));
    assert.equal(qr.assurance, "TEST_LOCATION");
    return { purpose, challengeId: qr.challengeId, qrPayload: qr.qrPayload, requestKey: randomUUID() };
  };
  const expired = await issue(owner, "PICKUP");
  await ok(await op(renter, "verify", expired));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(panel(renter)).toHaveCount(0, { timeout: 12000 });
  const off = await status();
  assert.equal(off.temporaryLocation, null);
  assert.equal(off.checks.owner.retired, true);
  assert.equal(off.challenge, null);
  assert.equal((await renter.request.post(api + "/handoff", { data: {
    ...evidence, meetupChallengeId: expired.challengeId, physicalReceipt: true,
  } })).status(), 409);
  assert.equal((await op(renter, "verify", expired)).status(), 409);
  const outside = await ok(await op(renter, "checkin", { purpose: "PICKUP", mode: "location", ...point,
    timestamp: Date.now(), requestKey: randomUUID() }));
  assert.equal(outside.checkIn.outcome, "OUTSIDE");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  assert.equal((await op(renter, "verify", expired)).status(), 409);
  assert.equal((await status()).temporaryLocation.active, null);
  await admin.close();
  await simulate(renter, owner, "PICKUP");
  const pickup = await issue(owner, "PICKUP");
  await ok(await op(renter, "verify", pickup));
  const receipt = { ...evidence, meetupChallengeId: pickup.challengeId, physicalReceipt: false };
  assert.equal((await renter.request.post(api + "/handoff", { data: receipt })).status(), 409);
  await ok(await renter.request.post(api + "/handoff", { data: { ...receipt, physicalReceipt: true } }));
  assert.equal((await status()).temporaryLocation.active, null);
  assert.equal((await renter.request.post(api + "/return", { data: evidence })).status(), 409);
  await expect.poll(async () => (await status()).purpose).toBe("RETURN");
  await expect(panel(renter)).toContainText("Return", { timeout: 12000 });
  await simulate(renter, owner, "RETURN");
  await ok(await renter.request.post(api + "/return", { data: evidence }));
  const returned = await issue(renter, "RETURN");
  await ok(await op(owner, "verify", returned));
  await ok(await op(owner, "receipt", { action: "inspect", meetupChallengeId: returned.challengeId, physicalReceipt: true }));
  const saved = await workspace.db.query('SELECT "meetingStationId", status FROM "Booking" WHERE id=$1', [booking.id]);
  assert.deepEqual(saved.rows[0], { meetingStationId: station, status: "INSPECTION" });
  const events = await workspace.db.query('SELECT kind, purpose FROM "MeetupEvent" WHERE "bookingId"=$1', [booking.id]);
  for (const purpose of ["PICKUP", "RETURN"]) for (const kind of ["TEST_LOCATION_CREATED", "TEST_LOCATION_ACK", "CHECKIN_TEST_LOCATION", "PHYSICAL_RECEIPT_ACK"])
    assert.ok(events.rows.some(row => row.purpose === purpose && row.kind === kind));
  const changes = await workspace.db.query("SELECT actor_id,enabled FROM manual_panel.location_event ORDER BY id");
  assert.deepEqual(changes.rows.slice(1), [true, false, true].map(enabled => ({ actor_id: ids.ADMIN, enabled })));

  // A verified receipt still needs a clean inspection. The Admin desk must
  // not offer a bill or accept an early approval at this stage.
  const desk = await makePage();
  await signIn(desk, "ADMIN");
  // An Admin cannot inspect for the owner. Exercise this endpoint before
  // opening the desk so a cold dev compilation won't reload the wallet.
  assert.equal((await desk.request.post(api + "/inspection", { data: { ...evidence, acceptable: true } })).status(), 403);
  await desk.goto("/admin/wallet");
  const bills = desk.getByRole("region", { name: "Rental bills" });
  const review = bills.getByRole("button", { name: "Review bill" });
  await expect(bills).toContainText("No completed rentals are awaiting approval.");
  await expect(review).toHaveCount(0);
  assert.equal((await postWallet(desk, approval)).status(), 409);
  await renter.goto("/account/wallet");
  await expect(available(renter)).toHaveText("900.00 credits");
  const inspect = () => owner.request.post(api + "/inspection", { data: { ...evidence, acceptable: true } });
  assert.equal((await ok(await inspect())).status, "COMPLETED");
  assert.equal((await inspect()).status(), 409);
  for (const member of [owner, renter]) assert.equal((await postWallet(member, approval)).status(), 403);
  assert.equal((await postWallet(desk, approval, "https://foreign.invalid")).status(), 403);
  assert.equal((await postWallet(desk, { ...approval, fee: "1.00" })).status(), 400);

  const ownerBill = owner.getByRole("region", { name: "Rental billing" });
  await owner.goto(route);
  await expect(ownerBill).toContainText("Awaiting Admin approval");
  await expect(ownerBill).toContainText("Held until Admin approval");
  await expect(ownerBill).toContainText("Rental fee: 12.50 credits");
  const [refreshed] = await Promise.all([
    desk.waitForResponse(r => new URL(r.url()).pathname === "/admin/wallet" &&
      r.headers()["content-type"]?.includes("text/x-component")),
    desk.getByRole("button", { name: "Refresh bills" }).click(),
  ]);
  assert.equal(refreshed.status(), 200);
  await expect(bills).toContainText("1 awaiting approval");
  await expect(bills).toContainText("Booking #" + booking.id);
  await expect(bills).toContainText("1 hour × (300.00 ÷ 24) credits");
  const timings = await workspace.db.query(`
    SELECT purpose, "completedAt" AT TIME ZONE 'UTC' AS at
      FROM "MeetupChallenge" WHERE "bookingId"=$1 AND "completedAt" IS NOT NULL ORDER BY purpose
  `, [booking.id]);
  assert.deepEqual(timings.rows.map(row => row.purpose), ["PICKUP", "RETURN"]);
  for (const [i, label] of ["Verified pickup", "Verified return"].entries()) {
    const time = bills.locator("p").filter({ hasText: label }).locator("time");
    await expect(time).toHaveAttribute("datetime", timings.rows[i].at.toISOString());
  }
  await expect(bills).toContainText("Deposit held · 500.00 credits");
  await captureWallet(desk, "rental-bill-queued");
  await review.click();
  const approve = desk.getByRole("button", { name: "Approve and charge" });
  await expect(approve).toBeVisible();
  await expect(bills).toContainText(`Transfer 12.50 credits from Bob (#${ids.RENTER}) to Alice (#${ids.OWNER})`);
  await expect(bills).toContainText("Approval also refunds 500.00 credits");
  await captureWallet(desk, "rental-bill-review");
  await desk.setViewportSize({ width: 390, height: 844 });
  await expect(approve).toBeVisible();
  assert.ok(await desk.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await captureWallet(desk, "rental-bill-review-narrow");
  await desk.setViewportSize({ width: 1380, height: 910 });
  await renter.reload();
  await expect(available(renter)).toHaveText("900.00 credits");
  await expect(held).toHaveText("500.00 credits");
  await expect(renter.getByText("Deposit released", { exact: true })).toHaveCount(0);
  await expect(renter.getByText("Rental fee paid", { exact: true })).toHaveCount(0);
  await owner.goto("/account/wallet");
  await expect(available(owner)).toHaveText("0.00 credits");

  // Race two approvals, then lose the browser response. The retry must not
  // return a second deposit, collect a second fee or pay the owner twice.
  await desk.route("**" + wallet, async route => {
    assert.deepEqual(route.request().postDataJSON(), approval);
    const responses = await Promise.all([route.fetch(), postWallet(desk, approval)]);
    const receipts = await Promise.all(responses.map(response => ok(response)));
    assert.deepEqual(receipts.map(receipt => receipt.replayed).sort(), [false, true]);
    for (const receipt of receipts) {
      assert.equal(receipt.bookingId, booking.id);
      assert.equal(receipt.fee, "12.50");
    }
    await route.abort("connectionfailed");
  }, { times: 1 });
  await approve.click();
  const retry = desk.getByRole("button", { name: "Retry approval" });
  await expect(retry).toBeVisible();
  const [replay] = await Promise.all([
    desk.waitForResponse(r => r.url() === base + wallet && r.request().method() === "POST"),
    retry.click(),
  ]);
  assert.equal(replay.status(), 200);
  assert.deepEqual(await replay.json(), { bookingId: booking.id, fee: "12.50", replayed: true });
  await expect(desk.getByRole("status").filter({ hasText: "Bill already paid" })).toBeVisible();
  await expect(bills.getByText("Recently paid bills", { exact: true })).toBeVisible();
  await desk.reload();
  await expect(review).toHaveCount(0);
  await bills.getByText("Recently paid bills", { exact: true }).click();
  await expect(bills.getByText("Bob paid Alice", { exact: true })).toBeVisible();
  await expect(bills).toContainText("Deposit refunded · 500.00 credits");
  await expect(bills).toContainText("Approved by Admin #" + ids.ADMIN);
  await captureWallet(desk, "rental-bill-paid");
  await renter.reload();
  await expect(available(renter)).toHaveText("1,387.50 credits");
  await expect(held).toHaveCount(0);
  await entry(renter, "Deposit released", "+500.00");
  await entry(renter, "Rental fee paid", "-12.50");
  await captureWallet(renter, "renter-wallet-paid");
  await owner.reload();
  await expect(available(owner)).toHaveText("12.50 credits");
  await entry(owner, "Rental income", "+12.50");
  await captureWallet(owner, "owner-wallet-paid");
  await owner.getByRole("link", { name: "Booking #" + booking.id, exact: true }).click();
  await expect(ownerBill).toContainText("Received in your wallet");
  await expect(ownerBill).toContainText("Returned to the renter");
  assert.equal(Number((await ok(await renter.request.get(api))).booking.totalPrice), 900);

  // Enough for the deposit and the four-day rental individually, but not together.
  const next = { ...rental, startAt: "2038-01-05T10:00+08:00", endAt: "2038-01-09T10:00+08:00" };
  assert.equal((await renter.request.post("/api/bookings", { data: next })).status(), 409);
  const shorter = { ...next, endAt: "2038-01-07T10:00+08:00" };
  const { booking: second } = await ok(await renter.request.post("/api/bookings", { data: shorter }), 201);
  assert.equal(Number(second.totalPrice), 600);
  const secondApi = "/api/bookings/" + second.id;
  await owner.goto("/bookings/" + second.id);
  await expect(ownerBill).toContainText("Estimated rental fee: 600.00 credits");
  let confirmation = "";
  owner.once("dialog", async dialog => {
    confirmation = dialog.message();
    await dialog.accept();
  });
  const [accepted] = await Promise.all([
    owner.waitForResponse(r => r.url() === base + secondApi && r.request().method() === "PATCH"),
    owner.getByRole("button", { name: "Accept request" }).click(),
  ]);
  assert.equal(accepted.status(), 200);
  assert.match(confirmation, /500\.00 credits is already held/);
  assert.match(confirmation, /verified pickup to return receipt/);
  assert.match(confirmation, /after completion and Admin approval/);
  await renter.reload();
  await expect(available(renter)).toHaveText("887.50 credits");
  const cancel = () => renter.request.patch(secondApi, { data: { action: "cancel" } });
  assert.equal((await ok(await cancel())).booking.status, "CANCELLED");
  assert.equal((await cancel()).status(), 409);
  assert.equal((await postWallet(desk, { ...approval, bookingId: second.id })).status(), 409);
  await renter.reload();
  await expect(available(renter)).toHaveText("1,387.50 credits");
  await expect(renter.getByText("Deposit released", { exact: true })).toHaveCount(2);
  await entry(renter, "Rental fee paid", "-12.50");

  // Either party can end a pending request. Neither action requires acceptance.
  for (const [page, action] of [[owner, "reject"], [renter, "cancel"]] as const) {
    const { booking: pending } = await ok(await renter.request.post("/api/bookings", { data: shorter }), 201);
    const finish = () => page.request.patch("/api/bookings/" + pending.id, { data: { action } });
    assert.equal((await ok(await finish())).booking.status, "CANCELLED");
    assert.equal((await finish()).status(), 409);
    await renter.reload();
    await expect(available(renter)).toHaveText("1,387.50 credits");
    await expect(held).toHaveCount(0);
  }
  await expect(renter.getByText("Deposit released", { exact: true })).toHaveCount(4);
  await expect(renter.getByText("Deposit held", { exact: true })).toHaveCount(4);
  assert.deepEqual(await grants(), [{ actor_id: ids.ADMIN, user_id: ids.RENTER, amount: "1400.00" }]);
});

test("Rental review blocks a short wallet and rechecks it without reserving a deposit", async t => {
  const { workspace, ids, listing, base } = await professorApp(t);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const admin = await browser.newPage({ baseURL: base });
  const renter = await browser.newPage({ baseURL: base, viewport: { width: 390, height: 844 } });
  for (const [page, role] of [[admin, "ADMIN"], [renter, "RENTER"]] as const) {
    const login = await page.request.post("/api/auth/login", { data: {
      email: workspace.email(role), password: workspace.keys.passwords[role],
    } });
    assert.equal(login.status(), 200);
  }
  await workspace.db.query('UPDATE "Listing" SET price=15, deposit=200 WHERE id=$1', [listing]);
  const grant = async (amount: string) => {
    const result = await admin.request.post("/api/admin/wallet", { headers: { Origin: base }, data: {
      userId: ids.RENTER, amount, reason: "Two-day rental test", requestId: randomUUID(),
    } });
    assert.equal(result.status(), 200);
  };
  await grant("229.99");
  await renter.goto("/listings/" + listing);
  await selectRentalPeriod(renter, nextTaipeiMonth(7) + "T10:00", nextTaipeiMonth(9) + "T10:00");
  const button = (name: string | RegExp) => renter.getByRole("button", { name });
  await button("Choose meeting station").click();
  await button(/^Taipei Main Station ·/).click();
  await button("Confirm meeting station").click();
  const form = renter.locator(".rental-request");
  const confirm = button("Confirm and submit request");
  await button("Review request").click();
  await expect(form).toContainText("230.00 credits", { timeout: 15000 });
  await expect(form.getByRole("alert")).toContainText("Insufficient available balance");
  await expect(confirm).toHaveCount(0);
  await grant("0.01");
  await button("Recheck balance").click();
  await expect(confirm).toBeEnabled();
  const holds = async () => (await workspace.db.query(
    "SELECT amount FROM manual_panel.wallet_movement WHERE user_id=$1 AND kind='DEPOSIT_HOLD'", [ids.RENTER],
  )).rows;
  assert.deepEqual(await holds(), []);
  await confirm.click();
  await renter.waitForURL(/\/bookings\/\d+$/);
  await expect(renter.getByRole("region", { name: "Rental billing" })).toContainText("Held since request");
  assert.deepEqual(await holds(), [{ amount: "-200.00" }]);
  const bookingPath = new URL(renter.url()).pathname;
  await admin.close();

  // Both dashboard views must preserve the actual reservation when a request
  // is still pending. Only 30 credits remain, so a second hold would fail.
  const owner = await browser.newPage({ baseURL: base, viewport: { width: 1366, height: 900 } });
  const login = await owner.request.post("/api/auth/login", { data: {
    email: workspace.email("OWNER"), password: workspace.keys.passwords.OWNER,
  } });
  assert.equal(login.status(), 200);
  for (const [page, anchor, theme] of [[renter, "borrowings", "dark"], [owner, "lending", "light"]] as const) {
    await page.context().addCookies([{ name: "hustlen_appearance", value: theme, url: base }]);
    await page.goto("/dashboard#" + anchor);
    const row = page.getByRole("article", { name: /: PENDING$/ });
    await expect(row.getByRole("link", { name: "Three-Person Camping Tent" })).toHaveAttribute("href", bookingPath);
    await expect(row.getByText("Deposit held", { exact: true })).toBeVisible();
    await expect(row.getByRole("region", { name: "Rental billing" })).toContainText("Held since request");
    for (const id of ["borrowings", "lending", "listings", "history"]) {
      await expect(page.locator("#" + id)).toHaveCount(1);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    if (process.env.WALLET_SCREENSHOTS === "1") {
      await page.screenshot({ path: path.join(workspace.dir, anchor + ".png"), fullPage: true,
        animations: "disabled", style: "nextjs-portal { display: none }" });
    }
  }
  const listings = owner.locator("#listings");
  await listings.getByText("Manage", { exact: true }).click();
  await expect(listings.getByRole("link", { name: "Edit listing" })).toHaveAttribute("href", "/listings/" + listing + "/edit");
  await listings.getByRole("button", { name: "Delete listing" }).click();
  const dialog = owner.getByRole("dialog");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  let message = "";
  owner.once("dialog", async prompt => {
    message = prompt.message();
    await prompt.accept();
  });
  const [response] = await Promise.all([
    owner.waitForResponse(r => r.url() === base + "/api" + bookingPath && r.request().method() === "PATCH"),
    owner.getByRole("button", { name: "Accept request" }).click(),
  ]);
  assert.equal(response.status(), 200);
  assert.match(message, /200\.00 credits is already held/);
  await expect(owner.getByRole("article", { name: /: CONFIRMED$/ })).toBeVisible();
  assert.deepEqual(await holds(), [{ amount: "-200.00" }]);
});
