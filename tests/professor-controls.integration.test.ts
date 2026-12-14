import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { expect, type Page, type APIResponse } from "playwright/test";
import { checklistItems } from "../lib/rental-checklist";
import { withPreparationPhoto } from "./support/preparation-photo";
import { professorApp } from "./support/professor-app";
import { launchBrowser } from "./support/browser";

test("Admin location mode is scoped, reversible and keeps both real handoff protocols", async t => {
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
  for (const [page, role] of [[owner, "OWNER"], [renter, "RENTER"], [admin, "ADMIN"]] as const) {
    const result = await ok(await page.request.post("/api/auth/login", { data: {
      email: workspace.email(role), password: workspace.keys.passwords[role],
    } }));
    assert.equal(result.user.id, ids[role]);
  }
  const initial = await ok(await admin.request.get(endpoint));
  assert.equal(initial.enabled, false);
  const data = { ...initial, enabled: true };
  assert.equal((await owner.request.get(endpoint)).status(), 403);
  assert.equal((await renter.request.post(endpoint, { headers, data })).status(), 403);
  for (const h of [{ ...headers, Origin: "https://foreign.invalid" }, { Origin: base }])
    assert.equal((await admin.request.post(endpoint, { headers: h, data })).status(), 403);

  const assertUnfunded = async () => {
    const grants = await workspace.db.query("SELECT 1 FROM manual_panel.wallet_grant LIMIT 1");
    assert.equal(grants.rowCount, 0);
  };
  await assertUnfunded();
  const station = (await workspace.db.query('SELECT "stationId" FROM "ListingStation" WHERE "listingId"=$1', [listing])).rows[0].stationId;
  const { booking } = await ok(await renter.request.post("/api/bookings", { data: {
    listingId: listing, meetingStationId: station, startAt: "2038-01-01T10:00+08:00", endAt: "2038-01-02T10:00+08:00",
  } }), 201);
  const api = "/api/bookings/" + booking.id;
  await ok(await owner.request.patch(api, { data: { action: "accept" } }));
  const op = (page: Page, name: string, body: object) => page.request.post(api + "/meetup/" + name, { data: body });
  const status = async () => ok(await owner.request.get(api + "/meetup/status"));
  // Unfunded accounts can still reach pickup. This first request also compiles
  // the development status route before the browser checks its arrival button.
  assert.equal((await status()).purpose, "PICKUP");
  const route = "/bookings/" + booking.id;
  const testButton = (page: Page) => page.getByRole("button", { name: "Use current location for testing" });
  const panel = (page: Page) => page.getByRole("region", { name: "Test meeting point" });
  const shot = (name: string) => path.join(workspace.dir, name + ".png");
  await admin.goto("/admin");
  const toggle = admin.getByRole("switch", { name: "Developer Mode" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await admin.getByRole("region", { name: "Developer Mode" }).screenshot({ path: shot("admin-off") });
  for (const page of [owner, renter]) {
    await page.goto(route);
    await expect(page.getByText("I've Arrived", { exact: true })).toBeVisible();
    await expect(testButton(page)).toHaveCount(0);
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
    await agree.click();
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
  await assertUnfunded();
  const events = await workspace.db.query('SELECT kind, purpose FROM "MeetupEvent" WHERE "bookingId"=$1', [booking.id]);
  for (const purpose of ["PICKUP", "RETURN"]) for (const kind of ["TEST_LOCATION_CREATED", "TEST_LOCATION_ACK", "CHECKIN_TEST_LOCATION", "PHYSICAL_RECEIPT_ACK"])
    assert.ok(events.rows.some(row => row.purpose === purpose && row.kind === kind));
  const changes = await workspace.db.query("SELECT actor_id,enabled FROM manual_panel.location_event ORDER BY id");
  assert.deepEqual(changes.rows.slice(1), [true, false, true].map(enabled => ({ actor_id: ids.ADMIN, enabled })));
});
