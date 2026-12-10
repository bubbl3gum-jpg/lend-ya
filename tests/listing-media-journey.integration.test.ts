import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import { message, type Locale } from "../lib/i18n/core";
import { browserLaunchOptions } from "./support/browser";
import { connectTestDatabase } from "./support/test-database";
import { developmentNavigation } from "./support/dev-navigation";

const locales = ["en", "zh-TW"] as const;
const widths = [1440, 390] as const;

async function checkLayout(page: Page, stage: string, locale: Locale, width: number) {
  const layout = await page.evaluate(async () => {
    await document.fonts.ready;
    return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth };
  });
  assert.equal(layout.width, width);
  assert.ok(layout.scrollWidth <= width + 1, `${stage} ${locale} overflows at ${width}px`);
  await page.screenshot({
    path: path.join(process.env.MRT_TEST_ARTIFACT_DIR!, `media-${stage}-${locale}-${width}.png`),
    animations: "disabled",
  });
}

async function chooseStation(page: Page, owner: boolean) {
  await page.getByRole("button", { name: owner ? "Choose pickup stations" : "Choose meeting station", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Taipei Main Station ·/ }).click();
  await dialog.getByRole("button", { name: owner ? "Confirm availability" : "Confirm meeting station", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test("owners publish and replace real media; renters inspect the persisted listing and request a quote", { timeout: 180000 }, async (t) => {
  const base = process.env.TEST_BASE_URL!;
  const artifacts = process.env.MRT_TEST_ARTIFACT_DIR!;
  const browser = await chromium.launch(browserLaunchOptions(process.env.MRT_BROWSER_PATH));
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
  context.setDefaultTimeout(15000);
  context.setDefaultNavigationTimeout(30000);
  const navigation = developmentNavigation();
  navigation.observeContext(context);
  const page = await context.newPage();
  const errors: string[] = [];
  let step = "owner sign-in";
  t.after(() => t.diagnostic(step + " on " + new URL(page.url()).pathname));
  page.on("pageerror", error => errors.push(error.message));
  const storageFiles = new Set<string>();
  t.after(async () => {
    for (const file of storageFiles) await rm(file, { force: true });
  });

  async function signIn(name: string) {
    const email = randomUUID() + "@fixture.test";
    const password = "Synthetic-Media-Review-93!";
    const registration = await fetch(base + "/api/auth/register", {
      method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, password }),
    });
    assert.equal(registration.status, 201);
    await page.goto(base + "/login");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await page.waitForURL(base + "/dashboard");
  }

  async function visit(route: string, locale: Locale) {
    await context.addCookies([{ name: "hustlen_locale", value: locale, url: base }]);
    await page.goto(base + route);
    await navigation.settle(page);
  }

  async function checkEditor(route: string, editing: boolean) {
    const stage = editing ? "edit" : "create";
    for (const locale of locales) {
      await visit(route, locale);
      for (const width of widths) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
        await expect(page.getByLabel(message(locale, "editor.title"), { exact: true })).toBeVisible();
        await expect(page.locator('input[type="file"]')).toHaveCount(2);
        await expect(page.getByLabel(message(locale, "editor.photos"), { exact: true })).toHaveCount(1);
        await expect(page.getByLabel(message(locale, "listing.video"), { exact: true })).toHaveCount(1);
        await expect(page.getByText(message(locale, "editor.choosePhotos"), { exact: true })).toBeVisible();
        const button = page.getByRole("button", { name: message(locale, editing ? "editor.save" : "editor.publish"), exact: true });
        await button.click({ trial: true });
        await page.getByText(message(locale, "editor.choosePhotos"), { exact: true }).evaluate(el => el.scrollIntoView({ block: "center" }));
        await checkLayout(page, stage, locale, width);
      }
    }
    await visit(route, "en");
  }

  type Media = { id: number; url: string; kind: "PHOTO" | "VIDEO" };
  async function submit(label: string, method: "POST" | "PATCH", route: string) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === base + route && r.request().method() === method),
      page.getByRole("button", { name: label, exact: true }).click(),
    ]);
    step = method + " persisted response";
    assert.equal(response.status(), method === "POST" ? 201 : 200);
    // The editor navigates immediately after a successful PATCH and doesn't read its body.
    // Read the independently persisted representation through the owner's normal session.
    const saved = method === "PATCH" ? await context.request.get(base + route) : response;
    assert.ok(saved.ok());
    const { listing } = await saved.json() as { listing: { id: number; media: Media[] } };
    for (const { url } of listing.media) {
      assert.match(url, /^\/api\/listing-media\/[0-9a-f-]{36}\.(webp|webm)$/);
      storageFiles.add(path.resolve("storage/listings", path.basename(url)));
    }
    step = method + " listing detail navigation";
    await page.waitForURL(base + "/listings/" + listing.id, { waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    return listing;
  }

  const clip = (name: string, color: string) => {
    const file = path.join(artifacts, name + ".webm");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=" + color + ":s=64x48:d=1", "-c:v", "libvpx", "-an", file]);
    return file;
  };
  const title = "Synthetic media review camera kit";
  const sourcePhotos = (names: string[]) => names.map(name => path.resolve("public/heritage", name + ".webp"));
  await signIn("Media fixture owner");
  await checkEditor("/listings/new", false);
  await page.getByLabel(message("en", "editor.title"), { exact: true }).fill(title);
  await page.getByLabel(message("en", "listing.condition"), { exact: true }).fill("Tested and working");
  await page.getByRole("textbox", { name: /^Description/ }).fill("Synthetic review kit with a camera, tripod and accessories.");
  const photos = page.getByLabel(message("en", "editor.photos"), { exact: true });
  const video = page.getByLabel(message("en", "listing.video"), { exact: true });
  await photos.setInputFiles(sourcePhotos(["plate-camera", "plate-laptop", "plate-tent"]));
  await page.getByRole("button", { name: message("en", "editor.removeSelectedPhoto", { number: 3, name: "plate-tent.webp" }), exact: true }).click();
  await video.setInputFiles(clip("original-video", "white"));
  await chooseStation(page, true);
  const published = await submit(message("en", "editor.publish"), "POST", "/api/listings");
  const listingRoute = "/listings/" + published.id;
  const oldPhotos = published.media.filter(m => m.kind === "PHOTO");
  const oldVideo = published.media.find(m => m.kind === "VIDEO")!;
  assert.equal(oldPhotos.length, 2);
  assert.ok(oldVideo);
  await page.getByRole("link", { name: message("en", "editor.edit"), exact: true }).click();
  await expect(page).toHaveURL(base + listingRoute + "/edit");
  await checkEditor(listingRoute + "/edit", true);
  // The rejected edit stays on screen. Reloading must restore both saved photos.
  for (const number of [1, 2]) {
    await page.getByRole("button", { name: message("en", "editor.removeSavedPhoto", { number }), exact: true }).click();
  }
  await page.getByRole("button", { name: message("en", "editor.save"), exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: message("en", "editor.keepPhoto") })).toBeVisible();
  await visit(listingRoute + "/edit", "en");
  await expect(page.getByRole("button", { name: /^Remove saved photo/ })).toHaveCount(2);
  await expect(video).toBeDisabled();
  await page.getByRole("button", { name: message("en", "editor.removeSavedPhoto", { number: 1 }), exact: true }).click();
  await page.getByRole("button", { name: message("en", "editor.removeSavedVideo"), exact: true }).click();
  await photos.setInputFiles(sourcePhotos(["plate-tool"]));
  await video.setInputFiles(clip("replacement-video", "green"));
  const edited = await submit(message("en", "editor.save"), "PATCH", "/api" + listingRoute);
  const savedPhotos = edited.media.filter(m => m.kind === "PHOTO");
  const savedVideo = edited.media.find(m => m.kind === "VIDEO")!;
  assert.equal(edited.media.length, 3);
  assert.equal(savedPhotos.length, 2);
  assert.ok(savedPhotos.some(m => m.id === oldPhotos[1].id));
  assert.ok(savedPhotos.some(m => !oldPhotos.some(old => old.id === m.id)));
  assert.ok(savedVideo && savedVideo.id !== oldVideo.id);
  step = "owner saved listing reload";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("article video")).toHaveAttribute("src", savedVideo.url);
  await expect(page.locator('article button[aria-haspopup="dialog"] img')).toHaveCount(2);

  step = "renter sign-in";
  await context.clearCookies();
  await signIn("Media fixture renter");
  for (const old of [oldPhotos[0], oldVideo]) {
    assert.equal((await context.request.get(base + old.url)).status(), 404);
  }
  for (const locale of locales) {
    step = "renter gallery " + locale;
    await visit(listingRoute, locale);
    for (const width of widths) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      await page.evaluate(() => scrollTo(0, 0));
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: message(locale, "editor.edit"), exact: true })).toHaveCount(0);
      await checkLayout(page, "listing", locale, width);
      const second = page.getByRole("button", { name: message(locale, "listing.viewPhoto", { number: 2, total: 2, title }), exact: true });
      await second.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("img")).toHaveAttribute("src", savedPhotos[1].url);
      await expect(dialog.getByRole("button", { name: message(locale, "listing.closePhoto"), exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(second).toBeFocused();
      const player = page.locator("article video");
      await expect(player).toHaveAccessibleName(message(locale, "listing.video"));
      await expect(player).toHaveAttribute("src", savedVideo.url);
      if (width === 390) {
        await page.getByRole("link", { name: message(locale, "listing.options"), exact: true }).click();
        await expect(page).toHaveURL(base + listingRoute + "#rental-options");
      }
      await page.getByLabel("Start date").click({ trial: true });
    }
  }
  step = "renter video playback and quote";
  const player = page.locator("article video");
  await player.evaluate(async (element: HTMLVideoElement) => { element.muted = true; await element.play(); });
  await expect.poll(() => player.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0);
  const range = await context.request.get(base + savedVideo.url, { headers: { Range: "bytes=0-15" } });
  assert.equal(range.status(), 206);
  assert.equal((await range.body()).length, 16);
  await chooseStation(page, false);
  await page.getByLabel("Start date").fill("2035-01-02T10:00");
  await page.getByLabel("End date").fill("2035-01-03T10:00");
  await page.getByRole("button", { name: "Review quotation", exact: true }).click();
  await expect(page.getByText(/Rental fee:/)).toBeVisible();
  step = "bilingual playback recovery";
  // Exercise the player’s recovery UI with an undecodable response after real playback passes.
  await page.route(base + savedVideo.url, route => route.fulfill({
    status: 200, contentType: "video/webm", body: "Synthetic invalid media fixture",
  }));
  for (const locale of locales) {
    await visit(listingRoute, locale);
    await expect(page.getByText(message(locale, "listing.videoPlaybackFailed"), { exact: false })).toBeVisible();
    await expect(page.getByRole("link", { name: message(locale, "listing.downloadVideo"), exact: true })).toHaveAttribute("href", savedVideo.url);
  }
  assert.deepEqual(errors, []);
});

test("a media-only edit preserves a historical category and its original details", async (t) => {
  const db = await connectTestDatabase();
  t.after(() => db.end());
  const browser = await chromium.launch(browserLaunchOptions(process.env.MRT_BROWSER_PATH));
  t.after(() => browser.close());
  const context = await browser.newContext();
  const base = process.env.TEST_BASE_URL!;
  const registration = await context.request.post(base + "/api/auth/register", {
    headers: { Origin: base },
    data: {
      name: "Legacy listing owner",
      email: randomUUID() + "@fixture.test",
      password: "Synthetic-Legacy-Media-93!",
    },
  });
  assert.equal(registration.status(), 201);
  const { user } = await registration.json();
  const categoryDetails = { fabric: "Synthetic fixture canvas" };
  const { rows: [listing] } = await db.query<{ id: number }>(
    `INSERT INTO "Listing"
       ("ownerId", title, description, category, price, condition, "categoryDetails", "updatedAt")
     VALUES ($1, 'Legacy tent', 'Synthetic fixture', 'Camping', 10, 'Good', $2, now())
     RETURNING id`,
    [user.id, categoryDetails],
  );
  await db.query(
    `INSERT INTO "ListingStation" ("listingId", "stationId")
     SELECT $1, id FROM "MrtStation" WHERE "canonicalId" = 'taipei-main'`,
    [listing.id],
  );
  await db.query(
    `INSERT INTO "ListingMedia" ("listingId", url, "mimeType", kind)
     VALUES ($1, '/heritage/plate-tent.webp', 'image/webp', 'PHOTO'),
            ($1, '/heritage/plate-camera.webp', 'image/webp', 'PHOTO')`,
    [listing.id],
  );
  context.setDefaultTimeout(15000);
  context.setDefaultNavigationTimeout(30000);
  const navigation = developmentNavigation();
  navigation.observeContext(context);
  const page = await context.newPage();
  await page.goto(base + `/listings/${listing.id}/edit`);
  await navigation.settle(page);
  await expect(page.getByRole("combobox", { name: "Category", exact: true })).toHaveValue("Camping");
  await page.getByRole("button", { name: "Remove saved photo 2", exact: true }).click();
  const [saved] = await Promise.all([
    page.waitForResponse(response =>
      response.url() === base + `/api/listings/${listing.id}` && response.request().method() === "PATCH"
    ),
    page.getByRole("button", { name: "Save listing", exact: true }).click(),
  ]);
  assert.equal(saved.status(), 200);
  await page.waitForURL(base + `/listings/${listing.id}`);
  const { listing: result } = await (await context.request.get(base + `/api/listings/${listing.id}`)).json();
  assert.equal(result.category, "Camping");
  assert.deepEqual(result.categoryDetails, categoryDetails);
  assert.deepEqual(result.media.map((item: { url: string }) => item.url), ["/heritage/plate-tent.webp"]);
});
