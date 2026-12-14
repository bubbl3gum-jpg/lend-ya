import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { expect, type Page } from "playwright/test";
import { launchBrowser } from "./support/browser";
import { professorApp } from "./support/professor-app";

type VirtualCamera = {
  canvas: HTMLCanvasElement;
  tracks: MediaStreamTrack[];
  images: Set<string>;
  denyNext: boolean;
  storageWrites: string[];
};

declare global {
  interface Window {
    portraitTestCamera: VirtualCamera;
  }
}

// Only the browser's device input is substituted. Model selection, inference,
// comparison and account rendering go through the real application.
async function installSyntheticCamera(page: Page) {
  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 600;
    const camera: VirtualCamera = { canvas, tracks: [], images: new Set(), denyNext: false, storageWrites: [] };
    window.portraitTestCamera = camera;
    const store = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      camera.storageWrites.push("Web Storage");
      return store.call(this, key, value);
    };
    const idbPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      camera.storageWrites.push("IndexedDB put");
      return idbPut.apply(this, args);
    };
    const idbAdd = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      camera.storageWrites.push("IndexedDB add");
      return idbAdd.apply(this, args);
    };
    const cachePut = Cache.prototype.put;
    Cache.prototype.put = function (...args) {
      camera.storageWrites.push("Cache Storage");
      return cachePut.apply(this, args);
    };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = object => {
      const url = create(object);
      if (object instanceof Blob && object.type.startsWith("image/")) camera.images.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { camera.images.delete(url); revoke(url); };
    navigator.mediaDevices.getUserMedia = async () => {
      if (camera.denyNext) {
        camera.denyNext = false;
        throw new DOMException("Synthetic permission denial", "NotAllowedError");
      }
      const output = document.createElement("canvas");
      output.width = canvas.width;
      output.height = canvas.height;
      const context = output.getContext("2d")!;
      context.drawImage(canvas, 0, 0);
      const stream = output.captureStream(15);
      const track = stream.getVideoTracks()[0];
      const timer = setInterval(() => context.drawImage(canvas, 0, 0), 65);
      const stop = track.stop.bind(track);
      track.stop = () => { clearInterval(timer); stop(); };
      camera.tracks.push(track);
      return stream;
    };
  });
}

async function retainedCaptures(page: Page) {
  return page.evaluate(() => ({
    liveTracks: window.portraitTestCamera.tracks.filter(track => track.readyState === "live").length,
    imageUrls: window.portraitTestCamera.images.size,
  }));
}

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
  await expect(page.getByRole("button", { name: "Start photo practice" })).toBeVisible();
}

type Portrait = "a-front" | "a-selfie" | "a-left" | "a-right" | "b-front";

async function paintCameraFrame(page: Page, template: string, card: Portrait, person?: Portrait) {
  const load = async (name: Portrait) => "data:image/png;base64," + (await readFile(
    path.join("tests", "fixtures", "face-practice", name + ".png"),
  )).toString("base64");
  const sources = [template, await load(card)];
  if (person) sources.push(await load(person));
  await page.evaluate(async urls => {
    const [original, portrait, selfie] = await Promise.all(urls.map(async src => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return img;
    }));
    const cardCanvas = document.createElement("canvas");
    cardCanvas.width = 840;
    cardCanvas.height = 480;
    const cardContext = cardCanvas.getContext("2d")!;
    cardContext.drawImage(original, 0, 0, 840, 480);
    cardContext.drawImage(portrait, 34, 62, 353, 353);
    const frame = window.portraitTestCamera.canvas.getContext("2d")!;
    frame.fillStyle = "#363533";
    frame.fillRect(0, 0, 800, 600);
    if (selfie) {
      frame.drawImage(selfie, 24, 80, 390, 390);
      frame.drawImage(cardCanvas, 429, 202, 350, 200);
    } else {
      frame.drawImage(cardCanvas, 85, 120, 630, 360);
    }
  }, sources);
  await presentFrame(page);
}

async function presentFrame(page: Page) {
  // Compare the camera's displayed pixels to its input in both active guides.
  // A callback alone can still present an older buffered camera frame.
  const video = page.getByTestId("portrait-practice").locator("video");
  if (!await video.count()) return;
  await video.scrollIntoViewIfNeeded();
  await expect.poll(() => video.evaluate(element => {
    const decoded = element as HTMLVideoElement;
    if (decoded.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return Number.POSITIVE_INFINITY;
    const actual = document.createElement("canvas");
    const source = window.portraitTestCamera.canvas;
    if (decoded.videoWidth !== source.width || decoded.videoHeight !== source.height) return Number.POSITIVE_INFINITY;
    actual.width = source.width;
    actual.height = source.height;
    const ctx = actual.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(decoded, 0, 0);
    const input = source.getContext("2d")!;
    let worst = 0;
    for (const [x, y, w, h] of [[429, 202, 350, 200], [24, 80, 390, 390]]) {
      // Compare at native resolution. Downscaling a video and a canvas separately
      // can alias the QR's fine edges differently even with identical input.
      const expected = input.getImageData(x, y, w, h).data;
      const observed = ctx.getImageData(x, y, w, h).data;
      let delta = 0;
      let count = 0;
      for (let row = 1; row < h; row += 3) {
        for (let col = 1; col < w; col += 3) {
          const offset = (row * w + col) * 4;
          for (let c = 0; c < 3; c++) delta += Math.abs(observed[offset + c] - expected[offset + c]);
          count += 3;
        }
      }
      worst = Math.max(worst, delta / count);
    }
    return worst;
  }), { message: "the live video now shows the generated card and face in both guides" }).toBeLessThan(5);
}

for (const onboarding of [false, true]) test(onboarding
    ? "a new account completes the local camera exercise once without gaining verification"
    : "ordinary active account compares fictional sample portraits locally and remains unverified", { timeout: 240000 }, async t => {
  const { workspace, ids, base } = await professorApp(t);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const admin = await browser.newPage();
  await login(admin, base, workspace.email("ADMIN"), workspace.keys.passwords.ADMIN);
  await expect(admin.getByRole("button", { name: "Try sample portrait comparison" })).toHaveCount(0);
  await admin.close();

  const page = await browser.newPage({ serviceWorkers: "block" });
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
    await expect(page.getByRole("heading", { name: "Complete your one-time camera practice" })).toBeVisible();
    await page.screenshot({ path: path.join(workspace.dir, "first-sign-in.png") });
    userId = (await (await page.request.get(base + "/api/auth/me")).json()).user.id;
    assert.notEqual(userId, ids.RENTER);
    assert.equal((await page.request.post(base + "/api/account/portrait-practice",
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
    "SELECT completed_at IS NOT NULL AS done FROM manual_panel.onboarding WHERE user_id=$1", [userId],
  )).rows[0]?.done;
  assert.equal(await finished(), onboarding ? false : undefined);
  const before = await account();
  assert.deepEqual(before, { role: "USER", accountStatus: "ACTIVE", identityVerified: false, verificationStatus: "UNVERIFIED" });
  const panel = page.getByTestId("portrait-practice");
  const button = (name: string | RegExp) => panel.getByRole("button", { name, exact: typeof name === "string" });
  const start = button("Try sample portrait comparison");
  await expect(start).toBeVisible();

  await installSyntheticCamera(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const storage = await browserStorage(page);
  const rejectedRequests: string[] = [];
  let acknowledgements = 0;
  let modelUnavailable = false;
  let failedModelLoads = 0;
  await page.context().route(/^https?:/, async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (onboarding && req.method() === "POST" && req.url() === base + "/api/account/portrait-practice"
        && /^\{"step":"[a-f0-9]{64}"\}$/.test(req.postData() ?? "")) {
      acknowledgements++;
      await route.continue();
      return;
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
  const begin = async () => {
    await start.click();
    await panel.getByRole("checkbox").check();
    const canvas = panel.locator("canvas[data-practice-sample-card]");
    await expect(canvas).toBeVisible();
    return canvas.evaluate(element => (element as HTMLCanvasElement).toDataURL());
  };

  const template = await begin();
  await paintCameraFrame(page, template, "a-front");
  await page.evaluate(() => { window.portraitTestCamera.denyNext = true; });
  await button("Open card camera").click();
  await expect(panel.getByRole("alert")).toContainText(/denied|permission/i);
  assert.deepEqual(await account(), before);
  await button("Exit comparison").click();
  await noCaptures();

  for (const outcome of ["interrupted", "unavailable", "different", "same"] as const) {
    assert.equal(acknowledgements, 0);
    assert.equal(await finished(), onboarding ? false : undefined);
    const card = await begin();
    const portrait = outcome === "different" ? "b-front" : "a-front";
    await paintCameraFrame(page, card, portrait);
    await button("Open card camera").click();
    await expect(button("Take card photo")).toBeEnabled();
    await presentFrame(page);
    await button("Take card photo").click();
    await expect(button("Open selfie camera")).toBeVisible();
    await paintCameraFrame(page, card, portrait, "a-selfie");
    modelUnavailable = outcome === "unavailable";
    await button("Open selfie camera").click();
    await expect(button("Start movement challenge")).toBeEnabled();
    await presentFrame(page);
    if (outcome === "interrupted") {
      await page.evaluate(() => {
        const ctx = window.portraitTestCamera.canvas.getContext("2d")!;
        ctx.fillStyle = "#363533";
        ctx.fillRect(429, 202, 350, 200);
      });
      await presentFrame(page);
      await button("Start movement challenge").click();
      await expect(panel.getByRole("alert")).toContainText(/sample card could not be matched/i);
      await expect(button("Capture movement")).toHaveCount(0);
      assert.deepEqual(await account(), before);
      await paintCameraFrame(page, card, portrait, "a-selfie");
    }
    await button("Start movement challenge").click();
    if (outcome === "interrupted") {
      await expect(button("Capture movement")).toBeVisible();
      await page.evaluate(() => {
        // A user-agent device disconnect fires ended. Calling stop() alone does not.
        const track = window.portraitTestCamera.tracks.find(item => item.readyState === "live")!;
        track.stop();
        track.dispatchEvent(new Event("ended"));
      });
      await expect(panel.getByRole("alert")).toContainText(/camera is unavailable/i);
      await expect(button("Compare sample portraits")).toHaveCount(0);
      await button("Exit comparison").click();
      await noCaptures();
      continue;
    }
    if (outcome === "same") {
      // Hold perfectly still for the first challenge; motion needs observed evidence.
      await button("Capture movement").click();
      await expect(panel.getByRole("alert")).toContainText(/requested movement was unclear/i, { timeout: 60000 });
      await expect(button("Compare sample portraits")).toHaveCount(0);
      assert.deepEqual(await account(), before);
      await button("Start movement challenge").click();
    }
    const challenge = panel.locator("[data-direction]");
    const direction = await challenge.getAttribute("data-direction");
    assert(["left", "right"].includes(direction ?? ""), "visible movement challenge has a supported direction");
    await paintCameraFrame(page, card, portrait, direction === "left" ? "a-left" : "a-right");
    if (outcome === "same") {
      // Only the generated character and anonymous sample card appear here.
      await panel.screenshot({ path: path.join(workspace.dir, "sample-card-movement.png") });
    }
    await button("Capture movement").click();
    if (outcome === "unavailable") {
      await expect(panel.getByRole("alert")).toContainText(/unavailable/i, { timeout: 60000 });
      assert(failedModelLoads > 0, "the app requested the unavailable local model");
      assert.deepEqual(await account(), before);
      await button("Exit comparison").click();
      modelUnavailable = false;
      await noCaptures();
      continue;
    }
    await button("Compare sample portraits").click();
    if (outcome === "different") {
      await expect(panel.getByRole("alert")).toContainText(/sample portraits differed/i, { timeout: 60000 });
      await expect(panel.getByRole("heading", { name: "Practice complete" })).toHaveCount(0);
      assert.deepEqual(await account(), before);
      await button("Exit comparison").click();
    } else {
      await expect(panel.getByRole("heading", { name: "Practice complete" })).toBeVisible({ timeout: 60000 });
    }
    await noCaptures();
  }
  if (onboarding) {
    await expect(button("Continue")).toBeVisible();
    assert.equal(acknowledgements, 1);
    assert.equal(await finished(), true);
    await page.context().unrouteAll({ behavior: "wait" });
    await button("Continue").click();
    await expect(panel).toHaveCount(0);
    await page.request.post(base + "/api/auth/logout", { headers: { Origin: base } });
    assert.equal((await page.request.post(base + "/api/auth/login", { headers: { Origin: base }, data: signup })).status(), 200);
    await page.goto(base + "/dashboard");
    await expect(page.locator("h1")).toBeVisible();
    await expect(panel).toHaveCount(0);
    assert.deepEqual(await account(), before);
  }
});
