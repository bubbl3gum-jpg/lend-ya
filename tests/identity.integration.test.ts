import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "playwright/test";
import { launchBrowser, collectBrowserErrors } from "./support/browser";
import { connectTestDatabase } from "./support/test-database";
import type { Simulation } from "../lib/identity/simulation";
test("13C real sessions, isolated synthetic transitions, forged success refusal, booking challenge and bilingual browser", { timeout: 120000 }, async t => {
 const db = await connectTestDatabase(), base = process.env.TEST_BASE_URL!, art = process.env.MRT_TEST_ARTIFACT_DIR!;
 t.after(async () => { await db.end(); });
 if (process.env.NODE_ENV === "production") {
  for (const route of ["/account/identity", "/api/dev/identity"]) for (const method of ["GET", "POST"]) {
   const r = await fetch(base + route, { method, headers: { Origin: base, "Content-Type": "application/json", "X-Hustlen-Identity": "1" }, ...(method === "POST" ? { body: JSON.stringify({ verified: true, provider: "forged" }) } : {}) });
   assert.equal(r.status, 404); assert.match(r.headers.get("cache-control")!, /private, no-store/);
  }
  return;
 }
 const actors = [];
 for (const name of ["Synthetic identity owner", "Synthetic identity borrower", "Synthetic unrelated account"]) {
  const email = randomUUID() + "@fixture.test", password = "Owned-identity-13c!";
  const r = await fetch(base + "/api/auth/register", { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ name, email, password }) });
  assert.equal(r.status, 201); actors.push({ id: (await r.json()).user.id, token: r.headers.get("set-cookie")!.match(/p2p_session=([^;]+)/)![1], email, password });
 }
 const [owner, borrower, other] = actors;
 const accountFlags = async (id: number) => (await db.query(
   'SELECT "identityVerified","verificationStatus" FROM "User" WHERE id=$1', [id],
 )).rows[0];
 const userBefore = await accountFlags(owner.id), borrowerBefore = await accountFlags(borrower.id);
 for (const flags of [userBefore, borrowerBefore]) {
   assert.deepEqual(flags, {identityVerified: false, verificationStatus: "UNVERIFIED"});
 }
 const read = (token?: string, query = "") => fetch(base + "/api/dev/identity" + query, { headers: token ? { Cookie: "p2p_session=" + token } : {} });
 const post = (token: string, body: unknown, overrides: Record<string, string> = {}) => fetch(base + "/api/dev/identity", { method: "POST", headers: { Cookie: "p2p_session=" + token, Origin: base, "Content-Type": "application/json", "X-Hustlen-Identity": "1", ...overrides }, body: JSON.stringify(body) });
 const dbName = (await db.query("SELECT current_database() n")).rows[0].n as string;
 assert.match(dbName, /^hustlen_test_[a-z0-9_]+$/);
 const marker = `hustlen-mrt-test:${process.env.MRT_TEST_RUN_ID}`;
 try {
  await db.query(`COMMENT ON DATABASE "${dbName}" IS 'not-this-run'`);
  assert.equal((await read(owner.token)).status, 404);
 } finally { await db.query(`COMMENT ON DATABASE "${dbName}" IS '${marker}'`); }
 assert.equal((await read()).status, 401); assert.equal((await read("invalid")).status, 401); assert.equal((await read(owner.token, "?userId=" + other.id)).status, 400);
 let s: Simulation = await (await read(owner.token)).json(); assert.equal(s.state, "NOT_STARTED");
 const begin = { action: "BEGIN", expectedVersion: 0, documentType: "TW_ARC", scenario: "SUCCESS" };
 for (const forged of [{ ...begin, verified: true }, { ...begin, userId: other.id }, { action: "CALLBACK", expectedVersion: 0, signature: "forged" }, { ...begin, image: "not-a-document" }]) assert.equal((await post(owner.token, forged)).status, 400);
 assert.equal((await post(owner.token, begin, { Origin: "https://attacker.invalid" })).status, 403);
 assert.equal((await post(owner.token, begin, { "X-Hustlen-Identity": "" })).status, 403);
 assert.equal((await post(owner.token, begin, { Origin: "" })).status, 403);
 assert.equal((await post(owner.token, { ...begin, scenario: "x".repeat(33000) })).status, 400);
 s = await (await post(owner.token, begin)).json();
 assert.equal((await post(owner.token, begin)).status, 409);
 const concurrent = await Promise.all([post(owner.token, { action: "ADVANCE", expectedVersion: s.version }), post(owner.token, { action: "ADVANCE", expectedVersion: s.version })]);
 assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
 s = await (await read(owner.token)).json();
 while (s.state === "PENDING") s = await (await post(owner.token, { action: "ADVANCE", expectedVersion: s.version })).json();
 assert.equal(s.state, "VERIFIED"); assert.equal(s.realEligibility, false);
 assert.deepEqual(await accountFlags(owner.id), userBefore);
 assert.equal((await (await read(borrower.token)).json()).state, "NOT_STARTED");
 // Every scripted outcome is exercised through real authenticated routes as well as pure boundary tests.
 for (const scenario of ["DOCUMENT_RETRY", "LIVENESS_RETRY", "MATCH_RETRY", "MANUAL_REVIEW", "REJECTED", "SUCCESS"]) {
  let b: Simulation = await (await read(borrower.token)).json();
  b = await (await post(borrower.token, { action: "BEGIN", expectedVersion: b.version, documentType: "TW_NATIONAL_ID", scenario })).json();
  while (b.state === "PENDING") b = await (await post(borrower.token, { action: "ADVANCE", expectedVersion: b.version })).json();
  assert.equal(b.realEligibility, false);
  assert.deepEqual(await accountFlags(borrower.id), borrowerBefore);
  assert.equal(b.state, scenario === "SUCCESS" ? "VERIFIED" : ["MANUAL_REVIEW", "REJECTED"].includes(scenario) ? scenario : "RETRY_REQUIRED");
 }
 let interrupted: Simulation = await (await read(borrower.token)).json();
 interrupted = await (await post(borrower.token, { action: "BEGIN", expectedVersion: interrupted.version, documentType: "TW_ARC", scenario: "SUCCESS" })).json();
 interrupted = await (await post(borrower.token, { action: "ADVANCE", expectedVersion: interrupted.version })).json();
 assert.equal(interrupted.stage, "LIVENESS");
 interrupted = await (await post(borrower.token, { action: "RESET", expectedVersion: interrupted.version })).json();
 assert.equal(interrupted.state, "NOT_STARTED");
 assert.equal(interrupted.realEligibility, false);
 assert.deepEqual(await accountFlags(borrower.id), borrowerBefore);
 const station = (await db.query('INSERT INTO "MrtStation"(code,name) VALUES($1,$2) RETURNING id', ["SYN13C", "Synthetic challenge station"])).rows[0].id;
 const listing = (await db.query(`INSERT INTO "Listing"("ownerId",title,description,category,price,condition,status,"updatedAt") VALUES($1,'Synthetic challenge item','Not an actual product','Cameras',10,'Good','ACTIVE',NOW()) RETURNING id`, [owner.id])).rows[0].id;
 const booking = (await db.query(`INSERT INTO "Booking"("listingId","ownerId","renterId","meetingStationId","startAt","endAt",status,"dailyPrice","totalPrice","updatedAt") VALUES($1,$2,$3,$4,'2027-01-01','2027-01-02','HANDOFF_PENDING',10,10,NOW()) RETURNING id`, [listing, owner.id, borrower.id, station])).rows[0].id;
 let unrelated: Simulation = await (await read(other.token)).json();
 unrelated = await (await post(other.token, { action: "BEGIN", expectedVersion: unrelated.version, documentType: "TW_ARC", scenario: "SUCCESS" })).json();
 for (let i = 0; i < 3; i++) unrelated = await (await post(other.token, { action: "ADVANCE", expectedVersion: unrelated.version })).json();
 assert.equal((await post(other.token, { action: "CHALLENGE", expectedVersion: unrelated.version, bookingId: booking })).status, 404);
 s = await (await post(owner.token, { action: "CHALLENGE", expectedVersion: s.version, bookingId: booking })).json(); assert.equal(s.challenge!.purpose, "PICKUP");
 assert.equal((await post(borrower.token, { action: "COMPLETE_CHALLENGE", expectedVersion: (await (await read(borrower.token)).json()).version, challengeId: s.challenge!.id })).status, 409);
 s = await (await post(owner.token, { action: "COMPLETE_CHALLENGE", expectedVersion: s.version, challengeId: s.challenge!.id })).json(); assert(s.challenge!.consumed);
 assert.equal((await post(owner.token, { action: "COMPLETE_CHALLENGE", expectedVersion: s.version, challengeId: s.challenge!.id })).status, 409);
 assert.equal((await db.query('SELECT status FROM "Booking" WHERE id=$1', [booking])).rows[0].status, "HANDOFF_PENDING");
 assert.equal(Number((await db.query('SELECT count(*) n FROM "MeetupEvent"')).rows[0].n), 0);
 // No synthetic challenge bypasses lifecycle prerequisites or manufactures handoff evidence.
 const forbiddenHandoff = await fetch(base + `/api/bookings/${booking}/handoff`, { method: "POST", headers: { Cookie: "p2p_session=" + owner.token, Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ action: "confirm" }) }); assert.notEqual(forbiddenHandoff.status, 200);
 await db.query('UPDATE "Booking" SET status=\'IN_USE\' WHERE id=$1', [booking]);
 assert.equal((await post(owner.token, { action: "CHALLENGE", expectedVersion: s.version, bookingId: booking })).status, 409);
 await db.query('UPDATE "Booking" SET status=\'RETURN_PENDING\' WHERE id=$1', [booking]);
 s = await (await post(owner.token, { action: "CHALLENGE", expectedVersion: s.version, bookingId: booking })).json(); assert.equal(s.challenge!.purpose, "RETURN");
 s = await (await post(owner.token, { action: "REVOKE", expectedVersion: s.version })).json(); assert.equal(s.state, "REVOKED"); assert.equal(s.challenge, null);
 // Positive browser context never receives intentionally negative HTTP tests; collector remains strict.
 const browser = await launchBrowser(); t.after(async () => { await browser.close(); });
 const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
 const errors: string[] = [], external: string[] = []; collectBrowserErrors(context, errors);
 context.on("request", r => { if (new URL(r.url()).origin !== base) external.push(new URL(r.url()).origin); });
 const page = await context.newPage();
 // Compile the authenticated destination before timing the actual browser form navigation.
 const warm = await fetch(base + "/dashboard", { headers: { Cookie: "p2p_session=" + owner.token } });
 assert.equal(warm.status, 200); await warm.text();
 await page.goto(base + "/login", { waitUntil: "domcontentloaded" }); await page.getByLabel("Email address", { exact: true }).fill(owner.email); await page.getByLabel("Password", { exact: true }).fill(owner.password);
 const response = page.waitForResponse(r => new URL(r.url()).pathname === "/api/auth/login" && r.request().method() === "POST");
 await page.getByRole("button", { name: "Log in", exact: true }).click();
 assert.equal((await response).status(), 200);
 await page.waitForURL(base + "/dashboard", { waitUntil: "commit" });
 assert.equal((await (await page.request.get(base + "/api/auth/me")).json()).user.id, owner.id);
 await page.goto(base + "/account/verification"); await page.getByRole("link", { name: /Identity assurance simulation/ }).click(); await expect(page.locator('[data-testid="identity-state"]')).toHaveText("Not started");
 await page.getByRole("button", { name: "Begin synthetic attempt", exact: true }).click();
 for (let i = 0; i < 3; i++) { await expect(page.getByRole("button", { name: "Run next scripted step", exact: true })).toBeEnabled(); await page.getByRole("button", { name: "Run next scripted step", exact: true }).click(); }
 await expect(page.locator('[data-testid="identity-state"]')).toHaveText(/Simulated verified/);
 for (const [name, width, height, locale] of [["desktop-en",1440,1000,"en"],["tablet-zh",820,1100,"zh-TW"],["mobile-zh",390,844,"zh-TW"]] as const) {
  await context.addCookies([{ name: "hustlen_locale", value: locale, url: base }]); await page.setViewportSize({ width, height }); await page.reload();
  await expect(page.locator('[data-testid="identity-state"]')).toHaveText(locale === "en" ? /Simulated verified/ : /模擬已通過/);
  await expect(page.locator("#experience-preferences")).toHaveAttribute("aria-busy", "false");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: path.join(art, `identity-${name}.png`), fullPage: true });
 }
 await page.keyboard.press("Tab"); assert(await page.evaluate(() => document.activeElement !== document.body));
 assert.deepEqual(errors, []); assert.deepEqual(external, []);
 await writeFile(path.join(art, "identity-browser.json"), JSON.stringify({ actualNativeLogin: true, isolatedNewSession: true, scriptedEnrollmentNotRealVerification: true, bilingual: true, viewports: [1440,820,390], noOverflow: true, keyboardFocus: true, browserErrors: errors, externalOrigins: external }, null, 2));
 await context.close();
 await db.query('UPDATE "User" SET "accountStatus"=\'SUSPENDED\' WHERE id=$1', [owner.id]); assert.equal((await read(owner.token)).status, 403);
 await db.query('UPDATE "User" SET "accountStatus"=\'ACTIVE\' WHERE id=$1', [owner.id]);
 await db.query('UPDATE "AuthSession" SET "expiresAt"=NOW()-interval \'1 minute\' WHERE "tokenHash"=$1', [createHash("sha256").update(other.token).digest("hex")]); assert.equal((await read(other.token)).status, 401);
 assert.equal((await fetch(base + "/api/auth/logout", { method: "POST", headers: { Cookie: "p2p_session=" + owner.token, Origin: base } })).status, 200); assert.equal((await read(owner.token)).status, 401);
 assert.equal((await fetch(base + "/api/listings")).status, 200); // Unverified anonymous browse remains available.
 assert.deepEqual((await db.query('SELECT "identityVerified","verificationStatus" FROM "User" WHERE id=$1', [owner.id])).rows[0], userBefore);
});

test("ordinary account practices two fresh photos locally, can retry and loses all images on exit", { timeout: 90000 }, async t => {
  const base = process.env.TEST_BASE_URL!;
  const db = await connectTestDatabase();
  t.after(() => db.end());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const registration = await page.request.post(base + "/api/auth/register", {
    headers: { Origin: base },
    data: { name: "Synthetic card practice", email: randomUUID() + "@fixture.test", password: "Synthetic-practice-12!" },
  });
  assert.equal(registration.status(), 201);
  const { user } = await registration.json();
  const authority = async () => (await db.query(
    'SELECT "accountStatus", "verificationStatus", "identityVerified", role FROM "User" WHERE id=$1', [user.id],
  )).rows[0];
  const before = await authority();

  assert.equal((await page.request.get(base + "/account/verification")).status(), 200);
  await page.goto(base + "/account");
  await page.getByRole("navigation", { name: "Account sections" }).getByRole("link", { name: "ID photo practice & trust" }).click();
  await page.waitForURL(base + "/account/verification");
  await expect(page.getByRole("heading", { name: "ID photo practice & trust" })).toBeVisible();
  await expect(page.getByText(/Automated identity verification \(eKYC\) is unavailable/)).toBeVisible();
  await page.waitForLoadState("load");
  const practice = page.locator('section[aria-labelledby="photo-practice-title"]');
  const start = practice.getByRole("button", { name: "Start photo practice" });
  type Probe = { calls: number; tracks: MediaStreamTrack[]; urls: Set<string> };
  await page.evaluate(() => {
    const probe: Probe = { calls: 0, tracks: [], urls: new Set() };
    Object.assign(window, { practiceProbe: probe });
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = object => {
      const url = create(object);
      if (object instanceof Blob && object.type === "image/jpeg") probe.urls.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { probe.urls.delete(url); revoke(url); };
    // Authored camera frames only. This exercises capture lifecycle, never a physical camera or a face.
    navigator.mediaDevices.getUserMedia = async () => {
      probe.calls++;
      if (probe.calls === 1) throw new DOMException("Test", "NotAllowedError");
      if (probe.calls === 2) throw new DOMException("Test", "NotReadableError");
      const canvas = document.createElement("canvas");
      canvas.width = 320; canvas.height = 240;
      const context = canvas.getContext("2d")!;
      const stream = canvas.captureStream(12);
      const track = stream.getVideoTracks()[0];
      const timer = setInterval(() => {
        context.fillStyle = "#d9e3c9"; context.fillRect(0, 0, 320, 240);
        context.fillStyle = "#143521"; context.font = "32px sans-serif";
        context.fillText("SAMPLE " + probe.calls, 40, 125);
      }, 60);
      const stop = track.stop.bind(track);
      track.stop = () => { clearInterval(timer); stop(); };
      probe.tracks.push(track);
      return stream;
    };
  });

  const counts = () => page.evaluate(() => {
    const p = Reflect.get(window, "practiceProbe") as Probe;
    return [p.urls.size, p.tracks.filter(track => track.readyState === "live").length];
  });
  const storageState = () => page.evaluate(() => [Object.entries(localStorage), Object.entries(sessionStorage)]);
  const storageBefore = await storageState();
  const outboundWrites: string[] = [];
  page.on("request", request => {
    if (!["GET", "HEAD"].includes(request.method())) outboundWrites.push(new URL(request.url()).pathname);
  });
  const btn = (name: string) => practice.getByRole("button", { name, exact: true });
  const take = async () => { await btn("Take photo").click(); await expect.poll(async () => (await counts())[1]).toBe(0); };
  await start.click();
  await btn("Photograph sample card").click();
  await expect(practice.getByRole("alert")).toHaveText(/access was denied/);
  await btn("Try camera again").click();
  await expect(practice.getByRole("alert")).toHaveText(/camera is busy/);
  await btn("Try camera again").click();
  await take();
  await btn("Take selfie with sample card").click();
  await take();
  await expect(page.getByRole("img", { name: "Sample ID", exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Selfie with sample card", exact: true })).toBeVisible();
  await expect.poll(counts).toEqual([2, 0]);
  for (const retake of ["Retake sample card", "Retake selfie"]) {
    await btn(retake).click();
    await take();
    await expect.poll(counts).toEqual([2, 0]);
  }
  await btn("Retake selfie").click();
  await expect(btn("Take photo")).toBeVisible();
  await btn("Cancel camera").click();
  await expect.poll(counts).toEqual([2, 0]);
  await btn("Complete practice").click();
  await expect(page.getByRole("heading", { name: "Practice complete" })).toBeVisible();
  await expect.poll(counts).toEqual([0, 0]);

  await btn("Practice again").click();
  await btn("Photograph sample card").click();
  await take();
  await btn("Take selfie with sample card").click();
  await expect(btn("Take photo")).toBeVisible();
  await btn("Exit practice").click();
  await expect.poll(counts).toEqual([0, 0]);
  assert.deepEqual(await authority(), before);
  await start.click();
  await btn("Photograph sample card").click();
  await take();
  await btn("Take selfie with sample card").click();
  await expect(btn("Take photo")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await expect.poll(counts).toEqual([0, 0]);
  await expect(start).toBeVisible();
  assert.deepEqual(await storageState(), storageBefore);
  assert.deepEqual(outboundWrites, []);
  assert.deepEqual(await authority(), before);
});
