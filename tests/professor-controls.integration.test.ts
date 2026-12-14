import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { expect, type Page, type APIResponse } from "playwright/test";
import { checklistItems } from "../lib/rental-checklist";
import { withPreparationPhoto } from "./support/preparation-photo";
import { professorApp } from "./support/professor-app";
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
    ["2038-01-01T12:00+08:00", { fee: "25.00", days: 0, extraHours: 2 }],
    ["2038-01-02T11:01+08:00", { fee: "325.00", days: 1, extraHours: 2 }],
  ] as const) {
    const { quote } = await ok(await renter.request.post("/api/bookings", { data: {
      listingId: listing, meetingStationId: station, startAt: "2038-01-01T10:00+08:00", endAt, quote: true,
    } }));
    assert.deepEqual(quote.walletEstimate, expected);
  }
  // Request three days. Our pickup and return receipts will be less than an hour apart.
  const { booking } = await ok(await renter.request.post("/api/bookings", { data: {
    listingId: listing, meetingStationId: station, startAt: "2038-01-01T10:00+08:00", endAt: "2038-01-04T10:00+08:00",
  } }), 201);
  assert.equal(Number(booking.totalPrice), 900);
  const api = "/api/bookings/" + booking.id;
  const shot = (name: string) => path.join(workspace.dir, name + ".png");
  const captureWallet = async (page: Page, name: string) => {
    if (process.env.WALLET_SCREENSHOTS === "1") {
      await page.screenshot({ path: shot(name), fullPage: true, animations: "disabled", caret: "initial" });
    }
  };
  const accept = () => owner.request.patch(api, { data: { action: "accept" } });
  const wallet = "/api/admin/wallet";
  const postWallet = (page: Page, body: object, origin = base) =>
    page.request.post(wallet, { headers: { Origin: origin }, data: body });
  const approval = { action: "approveRental", bookingId: booking.id };
  const available = (page: Page) => page.locator("dt").filter({ hasText: /^Available balance$/ }).locator("..").locator("dd");
  const held = renter.locator("dt").filter({ hasText: /^Held deposits$/ }).locator("..").locator("dd");
  const entry = async (page: Page, label: string, amount: string) => {
    const row = page.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Booking #" + booking.id);
    await expect(row).toContainText(amount + " credits");
  };
  // Requesting is free. An unsuccessful acceptance must leave it possible to fund and retry.
  assert.equal((await accept()).status(), 409);
  assert.equal((await workspace.db.query('SELECT status FROM "Booking" WHERE id=$1', [booking.id])).rows[0].status, "PENDING");
  assert.deepEqual(await grants(), []);
  await ok(await postWallet(admin, {
    userId: ids.RENTER, amount: "1000", reason: "Tent rental", requestId: randomUUID(),
  }));
  await renter.goto("/account/wallet");
  await expect(available(renter)).toHaveText("1,000.00 credits");
  assert.equal((await ok(await accept())).booking.status, "CONFIRMED");
  assert.equal((await accept()).status(), 409);
  await renter.reload();
  await expect(available(renter)).toHaveText("500.00 credits");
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
  await expect(available(renter)).toHaveText("500.00 credits");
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
  await expect(available(renter)).toHaveText("500.00 credits");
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
  await expect(available(renter)).toHaveText("987.50 credits");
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

  // Bob can cover the 500 deposit but not a 1,200 estimated fee. Before pickup
  // only the deposit is due. Cancelling this booking releases it exactly once.
  const { booking: second } = await ok(await renter.request.post("/api/bookings", { data: {
    listingId: listing, meetingStationId: station, startAt: "2038-01-05T10:00+08:00", endAt: "2038-01-09T10:00+08:00",
  } }), 201);
  assert.equal(Number(second.totalPrice), 1200);
  const secondApi = "/api/bookings/" + second.id;
  await owner.goto("/bookings/" + second.id);
  await expect(ownerBill).toContainText("Estimated rental fee: 1,200.00 credits");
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
  assert.match(confirmation, /hold 500\.00 credits/);
  assert.match(confirmation, /verified pickup to return receipt/);
  assert.match(confirmation, /after completion and Admin approval/);
  await renter.reload();
  await expect(available(renter)).toHaveText("487.50 credits");
  const cancel = () => renter.request.patch(secondApi, { data: { action: "cancel" } });
  assert.equal((await ok(await cancel())).booking.status, "CANCELLED");
  assert.equal((await cancel()).status(), 409);
  assert.equal((await postWallet(desk, { ...approval, bookingId: second.id })).status(), 409);
  await renter.reload();
  await expect(available(renter)).toHaveText("987.50 credits");
  await expect(renter.getByText("Deposit released", { exact: true })).toHaveCount(2);
  await entry(renter, "Rental fee paid", "-12.50");
  assert.deepEqual(await grants(), [{ actor_id: ids.ADMIN, user_id: ids.RENTER, amount: "1000.00" }]);
});
