import assert from "node:assert/strict";
import { paintCameraFrame, presentFrame, retainedCaptures, installSyntheticCamera } from "./support/document-camera";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { expect, type Page } from "playwright/test";
import { launchBrowser } from "./support/browser";
import { faceRect, guides, type PhotoDocument } from "../lib/identity/practice-camera-frames";
import { professorApp } from "./support/professor-app";

async function browserStorage(page: Page) {
  return page.evaluate(async () => ({
    local: Object.entries(localStorage).sort(),
    session: Object.entries(sessionStorage).sort(),
    databases: (await indexedDB.databases()).map(db => [db.name, db.version]).sort(),
    caches: await caches.keys(),
  }));
}

async function login(page: Page, base: string, email: string, password: string) {
  const result = await page.request.post(base + "/api/auth/login", { headers: { Origin: base }, data: { email, password } });
  assert.equal(result.status(), 200);
  await page.goto(base + "/account/verification");
  await expect(page.getByRole("heading", { name: "Face comparison & trust" })).toBeVisible();
}

const journeys = [
  { onboarding: false, retention: false, name: "ordinary active account compares fictional portraits locally and remains unverified" },
  { onboarding: true, retention: false, name: "a new account completes the face comparison once without gaining verification" },
  { onboarding: true, retention: true, name: "retention stores only a matched ID and selfie for the registered account" },
];

for (const { onboarding, retention, name } of journeys) test(name, { timeout: 240000 }, async t => {
  const { workspace, ids, base, env } = await professorApp(t, null, { retention });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const admin = await browser.newPage();
  await login(admin, base, workspace.email("ADMIN"), workspace.keys.passwords.ADMIN);
  await expect(admin.getByRole("button", { name: "Start face comparison" })).toHaveCount(0);
  await admin.close();

  const page = await browser.newPage({
    serviceWorkers: "block",
    ...(onboarding ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {}),
  });
  page.setDefaultTimeout(15000);
  const signup = { name: "New participant", email: "new@example.test", password: crypto.randomUUID() };
  let userId = ids.RENTER;
  if (onboarding) {
    await page.goto(base + "/register");
    const form = page.locator('form[data-auth-ready="true"]');
    await form.getByPlaceholder("Alex Tan").fill(signup.name);
    await form.getByPlaceholder("you@example.com").fill(signup.email);
    await form.locator('[type="password"]').fill(signup.password);
    await form.locator("button").click();
    await page.waitForURL(base + "/dashboard");
    await expect(page.getByRole("heading", { name: "Complete your one-time face comparison" })).toBeVisible();
    await page.screenshot({ path: path.join(workspace.dir, "first-sign-in.png") });
    userId = (await (await page.request.get(base + "/api/auth/me")).json()).user.id;
    assert.notEqual(userId, ids.RENTER);
    assert.equal((await page.request.post(base + "/api/account/photo-onboarding",
      { headers: { Origin: base }, data: { step: "invalid" } })).status(), 403);
    await page.reload();
  } else {
    await login(page, base, workspace.email("RENTER"), workspace.keys.passwords.RENTER);
    assert.equal((await (await page.request.get(base + "/api/auth/me")).json()).user.id, ids.RENTER);
  }
  const account = async () => (await workspace.db.query(
    'SELECT role, "accountStatus", "identityVerified", "verificationStatus" FROM "User" WHERE id=$1', [userId],
  )).rows[0];
  const finished = async () => (await workspace.db.query(
    'SELECT "completedAt" IS NOT NULL AS done FROM "PhotoOnboarding" WHERE "userId"=$1', [userId],
  )).rows[0]?.done;
  assert.equal(await finished(), onboarding ? false : undefined);
  // Compare only encrypted byte lengths, signatures and hashes. Never print the captures.
  const pairs = async () => (await workspace.db.query(`SELECT "userId", "savedAt",
    octet_length(card) > 28 AND octet_length(selfie) > 28 AND card <> selfie
      AND left(encode(card,'hex'),6) <> 'ffd8ff' AND left(encode(selfie,'hex'),6) <> 'ffd8ff' AS opaque,
    md5(card) || md5(selfie) AS fingerprint FROM "AccountPhotoPair"`)).rows;
  assert.equal((await pairs()).length, 0);
  const before = await account();
  assert.deepEqual(before, { role: "USER", accountStatus: "ACTIVE", identityVerified: false, verificationStatus: "UNVERIFIED" });
  const panel = page.getByTestId("face-comparison");
  const button = (name: string | RegExp) => panel.getByRole("button", { name, exact: typeof name === "string" });
  const start = button("Start face comparison");
  await expect(page.getByText(/sample portrait|photo practice/i)).toHaveCount(0);
  await expect(start).toBeVisible();

  // Let the route and its initial icon requests finish before isolating the
  // camera exercise. Keep the request allowlist strict throughout all captures.
  await page.waitForLoadState("networkidle");
  await installSyntheticCamera(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const storage = await browserStorage(page);
  const rejectedRequests: string[] = [];
  let acknowledgements = 0;
  // Only the synthetic test keeps a copy to check the exact reviewed pair,
  // exercise idempotent retries and reject replays after the session changes.
  let reviewed: string[] = [];
  let mismatched: string[] = [];
  let submitted = "";
  const submit = async (data: object) => (await page.request.post(base + "/api/account/photo-onboarding",
    { headers: { Origin: base }, data })).status();
  let modelUnavailable = false;
  let failedModelLoads = 0;
  await page.context().route(/^https?:/, async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (onboarding && req.method() === "POST" && req.url() === base + "/api/account/photo-onboarding") {
      const body = req.postData() ?? "";
      if (!retention && /^\{"step":"[a-f0-9]{64}"\}$/.test(body)) {
        acknowledgements++;
        await route.continue();
        return;
      }
      if (retention && reviewed.length === 2) {
        const data = JSON.parse(body);
        if (Object.keys(data).sort().join() === "card,consent,layout,selfie,step" &&
            /^[a-f0-9]{64}$/.test(data.step) && data.consent === "account-photos-v1" &&
            data.layout === "standard" && data.card === reviewed[0] && data.selfie === reviewed[1] &&
            (!submitted || body === submitted)) {
          submitted = body;
          // The first attempt fails in transit. Retry must reuse the review.
          if (++acknowledgements === 1) await route.fulfill({ status: 503 });
          else await route.continue();
          return;
        }
      }
    }
    const asset = url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/practice-face/");
    const localFont = req.resourceType() === "font" && /^\/(?:__nextjs_font|_next\/static\/media)\/[a-zA-Z0-9_.-]+\.woff2?$/.test(url.pathname);
    if (url.origin === base && ["GET", "HEAD"].includes(req.method()) && (asset || localFont) && !url.search) {
      if (modelUnavailable && url.pathname === "/practice-face/assets/detector.onnx") {
        failedModelLoads++;
        await route.fulfill({ status: 503 });
      } else {
        await route.continue();
      }
    } else {
      // Never print request bodies, credentials, query strings or captures.
      rejectedRequests.push(req.method() + " " + req.resourceType());
      await route.abort("blockedbyclient");
    }
  });
  const noCaptures = async () => {
    await expect(panel.locator('video, canvas[role="img"]')).toHaveCount(0);
    await expect.poll(() => retainedCaptures(page)).toEqual({ liveTracks: 0, imageUrls: 0 });
    assert.deepEqual(await account(), before);
    assert.deepEqual(await browserStorage(page), storage);
    assert.deepEqual(await page.evaluate(() => window.portraitTestCamera.storageWrites), []);
    assert.deepEqual(rejectedRequests, []);
  };
  // Model operations are asynchronous. Wait for the busy state to finish or a
  // specific alert, then assert the expected screen without hiding failures.
  const modelResult = async (next: string, kind: PhotoDocument) => {
    await expect(button(next).or(panel.getByRole("alert"))).toBeVisible({ timeout: 60000 });
    assert.deepEqual(await panel.getByRole("alert").allTextContents(), [], kind + " camera result");
    await expect(button(next)).toBeVisible();
  };
  const expectCoach = async (state: "ready" | "move" | "missing" | "recenter" | "center-left" | "center-right", instruction: string | RegExp, screenshot?: string) => {
    const coach = panel.getByTestId("camera-coach");
    await expect(coach).toBeVisible();
    await expect(coach).toHaveAttribute("data-state", state, { timeout: 60000 });
    await expect(coach).toContainText(instruction);
    if (screenshot) await panel.screenshot({ path: path.join(workspace.dir, screenshot) });
  };
  const expectMirror = async (selector: string, count: number, mirrored: boolean) => {
    const media = panel.locator(selector);
    await expect(media).toHaveCount(count);
    // Drawing a video on a canvas ignores CSS. Check the actual preview,
    // review canvases and their wrappers for both ways CSS can flip them.
    const flipped = await media.evaluateAll(nodes => nodes.some(node => {
      for (let el: Element | null = node; el; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (style.transform !== "none" && new DOMMatrixReadOnly(style.transform).a < 0) return true;
        if (Number.parseFloat(style.scale) < 0) return true;
      }
      return false;
    }));
    assert.equal(flipped, mirrored, selector + " orientation");
  };
  const begin = async (kind: PhotoDocument, horizontalStudent = false) => {
    await start.click();
    await expect(panel.getByRole("radio")).toHaveCount(4);
    await expect(panel.getByText(/sample|template|print|QR code/i)).toHaveCount(0);
    await expect(button("Open camera")).toBeDisabled();
    await panel.locator('input[value="' + kind + '"]').check();
    if (kind === "student") {
      const vertical = panel.getByLabel("My student ID is vertical");
      if (horizontalStudent) await expect(vertical).not.toBeChecked();
      else await vertical.check();
    }
    await expect(button("Open camera")).toBeDisabled();
    const consent = panel.getByLabel(/I agree/);
    await expect(consent).not.toBeChecked();
    if (retention) {
      await expect(panel).toContainText(/upload my ID photo and selfie/i);
      await expect(panel).toContainText(/encrypted in my private account record/i);
      await expect(panel).toContainText(/movement image stays on this device/i);
      await expect(panel).not.toContainText(/stay in this tab/i);
    }
    await consent.check();
    return kind;
  };

  await begin("national");
  await panel.screenshot({ path: path.join(workspace.dir, "choose-id.png") });
  await paintCameraFrame(page, "national", "a-front");
  await page.evaluate(() => { window.portraitTestCamera.denyNext = true; });
  await button("Open camera").click();
  await expect(panel.getByRole("alert")).toContainText(/denied|permission/i);
  assert.deepEqual(await account(), before);
  await button("Exit comparison").click();
  await noCaptures();

  const outcomes = retention ? ["different", "same"] : onboarding ? ["interrupted", "unavailable", "different", "same"] :
    ["interrupted", "unavailable", "different", "passport", "handheld-student", "same"];
  for (const outcome of outcomes) {
    t.diagnostic("Camera case " + outcome);
    assert.equal(acknowledgements, 0);
    assert.equal(await finished(), onboarding ? false : undefined);
    const horizontalStudent = outcome === "handheld-student";
    const automatic = outcome === "same" || horizontalStudent;
    const card = await begin(outcome === "interrupted" ? "national" : outcome === "unavailable" ? "arc" :
      outcome === "different" || outcome === "passport" ? "passport" :
      retention ? "national" : onboarding || horizontalStudent ? "student" : "national", horizontalStudent);
    const portrait = outcome === "different" ? "b-front" : "a-front";
    const paint = (person?: "a-selfie" | "a-left" | "a-right") =>
      paintCameraFrame(page, card, portrait, person, horizontalStudent);
    await paint();
    const cardStart = await page.evaluate(() => performance.now());
    await button("Open camera").click();
    await expect(button("Take ID photo")).toBeEnabled();
    await presentFrame(page);
    if (automatic) {
      await expectMirror("video", 1, false);
      await expect(panel.getByLabel("Mirror preview")).toHaveCount(0);
      await expectCoach("ready", "1 second", horizontalStudent ? "card-guide.png" : undefined);
    } else {
      await button("Take ID photo").click();
    }
    await modelResult("Open selfie camera", card);
    if (automatic) assert(await page.evaluate(() => performance.now()) - cardStart >= 1000, "ID captured too soon");
    await paint("a-selfie");
    modelUnavailable = outcome === "unavailable";
    await button("Open selfie camera").click();
    await expect(button("Start movement challenge")).toBeEnabled();
    await presentFrame(page);
    const aligned = panel.getByRole("status").filter({ hasText: /ID lined up/i });
    await expect(aligned).toBeVisible({ timeout: 15000 });
    const mirror = panel.getByLabel("Mirror preview");
    await expect(mirror).toBeChecked();
    if (automatic) {
      await expectMirror("video", 1, true);
      const faceLabel = await panel.getByText(/Your face$/).first().boundingBox();
      const idLabel = await panel.getByText(/Same ID$/).first().boundingBox();
      assert(faceLabel && idLabel && faceLabel.x > idLabel.x, "mirrored guides must follow the image");
    }
    if (horizontalStudent) await expectCoach("ready", "1 second", "selfie-guide.png");
    if (outcome === "unavailable") {
      await expect(panel.getByTestId("camera-coach")).toContainText(/live hints unavailable/i, { timeout: 20000 });
      await expect(button("Start movement challenge")).toBeEnabled();
    }
    const challenge = panel.locator("[data-direction]");
    if (outcome === "interrupted" || outcome === "same") {
      // The printed portrait is still visible when the participant leaves the frame.
      await expectCoach("ready", "1 second");
      await page.evaluate(({ x, y, w, h }) => {
        const ctx = window.portraitTestCamera.canvas.getContext("2d")!;
        ctx.fillStyle = "#363533";
        ctx.fillRect(x, y, w, h);
      }, faceRect);
      await presentFrame(page);
      await expectCoach("missing", /face/i);
      await expect(aligned).toBeVisible({ timeout: 15000 });
      await expect(button("Start movement challenge")).toBeEnabled();
      // Keep the face absent beyond the full capture window. Restoring
      // it must start a new hold, not resume or finish the previous one.
      await page.waitForTimeout(1100);
      await expect(challenge).toHaveCount(0);
      await expectCoach("missing", /face/i);
      const restored = await page.evaluate(() => performance.now());
      await paint("a-selfie");
      await expectCoach("ready", "1 second", onboarding && automatic ? "selfie-phone.png" : undefined);
      if (automatic) {
        await challenge.waitFor({ state: "visible", timeout: 60000 });
        assert(await page.evaluate(() => performance.now()) - restored >= 1000, "lost face did not reset the hold");
      }
    }
    if (outcome === "interrupted") {
      await page.evaluate(({ x, y, w, h }) => {
        const ctx = window.portraitTestCamera.canvas.getContext("2d")!;
        ctx.fillStyle = "#363533";
        ctx.fillRect(x, y, w, h);
      }, guides(card, false).held);
      await presentFrame(page);
      await expect(panel.getByRole("status").filter({ hasText: /move it back/i })).toBeVisible();
      await button("Start movement challenge").click();
      await expect(panel.getByRole("alert")).toContainText(/match the held ID/i);
      await expect(button("Capture movement")).toHaveCount(0);
      assert.deepEqual(await account(), before);
      await paint("a-selfie");
      await expect(aligned).toBeVisible({ timeout: 15000 });
      await expect(panel.getByRole("alert")).toHaveCount(0);
      // Deliberately click too soon. An off-center starting image cannot
      // be repaired by following the arrow from the wrong starting pose.
      await paint("a-left");
      await expectCoach("center-left", /left on screen/i);
      await mirror.uncheck();
      await expectMirror("video", 1, false);
      await expectCoach("center-right", /right on screen/i);
      await mirror.check();
      await expectCoach("center-left", /left on screen/i);
    }
    if (!automatic) await button("Start movement challenge").click();
    if (outcome === "interrupted") {
      await expectCoach("recenter", /restart selfie/i);
      await expect(button("Capture movement")).toHaveCount(0);
      await expect(panel.getByText(/lean sideways/i)).toHaveCount(0);
      await button("Restart selfie").click();
      await paint("a-selfie");
      await expect(button("Capture movement")).toHaveCount(0);
      await expect(panel.locator("[data-direction]")).toHaveCount(0);
      await expectCoach("ready", "1 second");
      await button("Start movement challenge").click();
      await expect(button("Capture movement")).toBeVisible();
      await page.evaluate(() => {
        // A user-agent device disconnect fires ended. Calling stop() alone does not.
        const track = window.portraitTestCamera.tracks.find(item => item.readyState === "live")!;
        track.stop();
        track.dispatchEvent(new Event("ended"));
      });
      await expect(panel.getByRole("alert")).toContainText(/camera is unavailable/i);
      await expect(button("Compare faces")).toHaveCount(0);
      await button("Exit comparison").click();
      await noCaptures();
      continue;
    }
    if (outcome === "different") {
      // Hold perfectly still for the first challenge; motion needs observed evidence.
      await button("Capture movement").click();
      await expect(panel.getByRole("alert")).toContainText(/requested movement was unclear/i, { timeout: 60000 });
      await expect(button("Compare faces")).toHaveCount(0);
      assert.deepEqual(await account(), before);
      await button("Start movement challenge").click();
    }
    await expect(challenge).toBeVisible({ timeout: 60000 });
    const direction = await challenge.getAttribute("data-direction");
    assert(["left", "right"].includes(direction ?? ""), "visible movement challenge has a supported direction");
    if (horizontalStudent || (onboarding && automatic)) {
      // The worker reads unflipped pixels. The user follows the opposite
      // arrow while mirrored, with the same challenge and camera stream.
      const screenLeft = direction === "right";
      await expectCoach("move", screenLeft ? /lean a little to your left/i : /lean a little to your right/i, "move-guide.png");
      const arrow = await panel.getByText(screenLeft ? "←" : "→", { exact: true }).boundingBox();
      const video = await panel.locator("video").boundingBox();
      const coach = await panel.getByTestId("camera-coach").boundingBox();
      assert(arrow && video && coach);
      assert(arrow.x > video.x + video.width / 2, "arrow should follow the mirrored face guide");
      await mirror.uncheck();
      await expectMirror("video", 1, false);
      await expect(panel.getByText(screenLeft ? "→" : "←", { exact: true })).toBeVisible();
      await expectCoach("move", screenLeft ? /move right on screen/i : /move left on screen/i);
      await mirror.check();
      await expect(panel.getByText(screenLeft ? "←" : "→", { exact: true })).toBeVisible();
      assert(arrow.y >= video.y + video.height * (faceRect.y + faceRect.h) / 600 - 0.5, "arrow overlaps face");
      assert(arrow.y + arrow.height <= video.y + video.height, "arrow outside preview");
      if (onboarding) {
        assert(coach.y + coach.height - video.y <= page.viewportSize()!.height, "camera and instructions should fit together on a phone");
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
    }
    const moveStart = await page.evaluate(() => performance.now());
    await paint(direction === "left" ? "a-left" : "a-right");
    if (automatic) {
      await expectCoach("ready", "1 second", horizontalStudent ? "handheld-student.png" : "movement.png");
      await expect(panel.getByText(/Hold still. Keep facing the camera/)).toBeVisible();
      await expect(panel.getByText(/lean sideways/i)).toHaveCount(0);
    }
    if (!automatic) await button("Capture movement").click();
    if (outcome === "unavailable") {
      await expect(panel.getByRole("alert")).toContainText(/unavailable/i, { timeout: 60000 });
      assert(failedModelLoads > 0, "the app requested the unavailable local model");
      assert.deepEqual(await account(), before);
      await button("Exit comparison").click();
      modelUnavailable = false;
      await noCaptures();
      continue;
    }
    await modelResult("Compare faces", card);
    await expect(panel.getByRole("img")).toHaveCount(2);
    if (automatic) {
      assert(await page.evaluate(() => performance.now()) - moveStart >= 1000, "movement captured too soon");
      await expectMirror('canvas[role="img"]', 2, false);
      await expect.poll(() => retainedCaptures(page)).toEqual({ liveTracks: 0, imageUrls: 0 });
      await panel.screenshot({ path: path.join(workspace.dir, "photo-review.png") });
      assert.equal(acknowledgements, 0, "review must wait for an explicit comparison");
      assert.equal(await finished(), onboarding ? false : undefined);
      assert.deepEqual(await account(), before);
    }
    if (outcome === "different") {
      await button("Retake selfie").click();
      await expect(button("Start movement challenge")).toBeVisible();
      await button("Cancel camera").click();
      await expect(panel.getByRole("img")).toHaveCount(2);
      await button("Retake ID photo").click();
      await paint();
      await button("Take ID photo").click();
      await modelResult("Compare faces", card);
      await expect(panel.getByRole("img")).toHaveCount(2);
    }
    if (retention) {
      const photos = await panel.locator('canvas[role="img"]').evaluateAll(nodes =>
        nodes.map(node => (node as HTMLCanvasElement).toDataURL("image/jpeg", 0.94).split(",")[1]));
      assert.equal(photos.length, 2);
      if (outcome === "different") mismatched = photos;
      else reviewed = photos;
      assert.equal((await pairs()).length, 0);
      assert.equal(acknowledgements, 0);
    }
    await button("Compare faces").click();
    if (retention && outcome === "same") {
      await expect(panel.getByRole("alert")).toContainText(/couldn’t confirm the save/i, { timeout: 60000 });
      await expect(panel.getByRole("img")).toHaveCount(2);
      assert.equal(acknowledgements, 1);
      const data = JSON.parse(submitted);
      assert.equal(await submit({ step: data.step }), 403);
      assert.equal(await submit({ ...data, consent: false }), 403);
      assert.equal(await submit({ ...data, userId: ids.RENTER }), 403);
      // The server must independently decline an incorrect client verdict.
      assert.equal(await submit({ ...data, layout: "passport", card: mismatched[0], selfie: mismatched[1] }), 422);
      assert.equal((await pairs()).length, 0);
      assert.equal(await finished(), false);
      await button("Compare faces").click();
    }
    if (outcome === "different") {
      await expect(panel.getByRole("alert")).toContainText(/faces didn’t match/i, { timeout: 60000 });
      await expect(panel.getByRole("heading", { name: "Faces matched" })).toHaveCount(0);
      assert.deepEqual(await account(), before);
      await button("Exit comparison").click();
    } else {
      await expect(panel.getByRole("heading", { name: "Faces matched" })).toBeVisible({ timeout: 60000 });
      if (outcome === "passport" || horizontalStudent) assert.equal(acknowledgements, 0);
    }
    await noCaptures();
  }
  if (onboarding) {
    await expect(button("Continue")).toBeVisible();
    assert.equal(acknowledgements, retention ? 2 : 1);
    assert.equal(await finished(), true);
    const saved = await pairs();
    assert.equal(saved.length, retention ? 1 : 0);
    if (retention) {
      await expect(panel.getByRole("status")).toContainText(/encrypted and saved/i);
      assert.equal(saved[0].userId, userId);
      assert.equal(saved[0].opaque, true);
      assert.equal(await submit(JSON.parse(submitted)), 204);
      assert.deepEqual(await pairs(), saved);
    }
    await page.context().unrouteAll({ behavior: "wait" });
    await button("Continue").click();
    await expect(panel).toHaveCount(0);
    await page.request.post(base + "/api/auth/logout", { headers: { Origin: base } });
    assert.equal((await page.request.post(base + "/api/auth/login", { headers: { Origin: base }, data: signup })).status(), 200);
    if (retention) {
      assert.equal(await submit(JSON.parse(submitted)), 403);
      assert.deepEqual(await pairs(), saved);
      await page.goto(base + "/account/verification");
      await expect(page.getByText(/Your ID photo and selfie are encrypted and saved/)).toBeVisible();
      await start.click();
      await expect(panel.getByLabel(/I agree/)).toBeVisible();
      await expect(panel).toContainText(/stay in this tab/i);
      await expect(panel).not.toContainText(/upload my ID photo/i);
      const logs = await readFile(path.join(workspace.dir, "browser-server.log"), "utf8");
      const sensitive = [env.ACCOUNT_PHOTO_KEY!, JSON.parse(submitted).step, ...reviewed, ...mismatched];
      assert(!sensitive.some(value => logs.includes(value.slice(0, 64))), "sensitive data leaked to logs");
    }
    await page.goto(base + "/dashboard");
    await expect(page.locator("h1")).toBeVisible();
    await expect(panel).toHaveCount(0);
    assert.deepEqual(await account(), before);
  }
});
