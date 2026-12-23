import { cataloguePlate } from "../lib/heritage/plates";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "playwright/test";
import { launchBrowser, collectBrowserErrors } from "./support/browser";
import { connectTestDatabase } from "./support/test-database";

test(
  "R1 heritage: real marketplace, live System appearance, reduced motion, silent discovery and accessible sheet",
  { timeout: 120000 },
  async () => {
    const db = await connectTestDatabase();
    const browser = await launchBrowser();
    const base = process.env.TEST_BASE_URL!;
    const artifact = process.env.MRT_TEST_ARTIFACT_DIR!;
    const errors: string[] = [];
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1100 },
      colorScheme: "dark",
    });
    collectBrowserErrors(context, errors);
    try {
      // Observe the real native audio API. No mocked playback, navigation or authorization.
      await context.addInitScript({
        content: `window.__heritageAudio={created:0,started:0,stopped:0,closed:0};const NativeAudio=window.AudioContext;if(NativeAudio){window.AudioContext=class extends NativeAudio{constructor(...args){super(...args);window.__heritageAudio.created++;}createBufferSource(){const s=super.createBufferSource(),start=s.start.bind(s),stop=s.stop.bind(s);s.start=(...args)=>{window.__heritageAudio.started++;return start(...args);};s.stop=(...args)=>{window.__heritageAudio.stopped++;return stop(...args);};return s;}close(){window.__heritageAudio.closed++;return super.close();}};}`,
      });
      const response = await fetch(base + "/api/auth/register", {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Heritage reader",
          email: randomUUID() + "@fixture.test",
          password: "Owned-heritage-fixture-93!",
        }),
      });
      assert.equal(response.status, 201);
      const { user } = await response.json();
      const token = response.headers
        .get("set-cookie")!
        .match(/p2p_session=([^;]+)/)![1];
      await context.addCookies([
        { name: "p2p_session", value: token, url: base },
      ]);
      const ids: number[] = [];
      for (const category of [
        "Cameras",
        "Outdoor & Camping",
        "Tools",
        "Electronics",
      ]) {
        const inserted = await db.query(
          `INSERT INTO "Listing" ("ownerId",title,description,category,price,condition,"updatedAt") VALUES ($1,$2,'Owned design-development fixture, not a real product.',$3,100,'Synthetic fixture',now()) RETURNING id`,
          [user.id, `Design fixture — ${category}`, category],
        );
        const id = inserted.rows[0].id;
        ids.push(id);
        // Original illustration is explicitly a fixture image, not product photography.
        await db.query(
          `INSERT INTO "ListingMedia" ("listingId",url,"mimeType",kind) VALUES ($1,$2,'image/webp','PHOTO')`,
          [id, cataloguePlate(category)],
        );
      }
      const restricted = await db.query(
        `INSERT INTO "Listing" ("ownerId",title,description,category,price,condition,"updatedAt","adminRestricted") VALUES ($1,'Hidden private fixture','Never public','SECRET',100,'Synthetic',now(),true) RETURNING id`,
        [user.id],
      );
      await db.query(
        `INSERT INTO "ListingMedia" ("listingId",url,"mimeType",kind) VALUES ($1,'/heritage/harvest-landscape.webp','image/webp','PHOTO')`,
        [restricted.rows[0].id],
      );
      const page = await context.newPage();
      await page.goto(base + "/account");
      const appearance = page.getByLabel("Appearance", { exact: true });
      await expect(appearance).toHaveValue("dark");
      await appearance.selectOption("system");
      await expect(appearance).toHaveValue("system");
      const root = page.locator(".heritage");
      const color = () =>
        page.locator("body").evaluate((e) => getComputedStyle(e).backgroundColor);
      const dark = await color();
      await page.emulateMedia({ colorScheme: "light" });
      await expect.poll(color).not.toBe(dark);
      const light = await color();
      await page.emulateMedia({ colorScheme: "dark" });
      await expect.poll(color).toBe(dark);
      await page.getByLabel("Appearance", { exact: true }).selectOption("dark");
      const html = await context.request.get(base + "/account");
      assert.ok((await html.text()).includes('data-theme="dark"'));
      // The real server emits the saved preference.
      await page.reload();
      await expect(root).toHaveAttribute("data-theme", "dark");
      await page
        .getByRole("button", { name: "Account center · Heritage reader" })
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).not.toBeVisible();
      await expect(
        page.getByRole("button", { name: "Account center · Heritage reader" }),
      ).toBeFocused();
      await page
        .getByRole("button", { name: "Account center · Heritage reader" })
        .click();
      await page.mouse.click(5, 500);
      await expect(page.getByRole("dialog")).not.toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await page
        .getByRole("button", { name: "Account center · Heritage reader" })
        .click();
      const dialog = page.getByRole("dialog");
      await page.keyboard.press("Shift+Tab");
      assert.ok(
        await dialog.evaluate((d) => d.contains(document.activeElement)),
      );
      await page.screenshot({
        path: path.join(artifact, "account-sheet-mobile.png"),
        fullPage: false,
      });
      await dialog
        .getByRole("link", { name: "Account settings", exact: true })
        .click();
      await expect(dialog).not.toBeVisible();
      await page.setViewportSize({ width: 1440, height: 1100 });
      await page
        .getByLabel("Display name", { exact: true })
        .fill("Heritage reader");
      const save = page.getByRole("button", { name: "Save settings" });
      await save.hover();
      await page.mouse.down();
      assert.notEqual(
        await save.evaluate((e) => getComputedStyle(e).transform),
        "none",
      );
      await page.screenshot({
        path: path.join(artifact, "account-press.png"),
        fullPage: true,
      });
      await page.mouse.up();
      await expect(page.getByRole("status")).toContainText("Settings saved.");
      const audio = () =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __heritageAudio: {
                  created: number;
                  started: number;
                  stopped: number;
                  closed: number;
                };
              }
            ).__heritageAudio,
        );
      assert.equal((await audio()).created, 0);
      await page.goto(base + "/catalogue");
      await expect(
        page.getByRole("heading", { name: /What would you like to borrow/ }),
      ).toBeVisible();
      assert.equal(await page.locator(".market-grid article").count(), 4);
      await expect(page.getByText("Hidden private fixture")).toHaveCount(0);
      await expect(page.getByText("SECRET", { exact: true })).toHaveCount(0);
      const controls = page.locator("header #experience-preferences");
      await expect(controls.getByRole("combobox")).toHaveCount(2);
      await expect(controls.getByRole("checkbox")).toHaveCount(0);
      await expect(page.locator("#experience-preferences")).toHaveCount(1);
      for (const [size, width, height] of [
        ["desktop", 1440, 1100],
        ["tablet", 820, 1180],
        ["mobile", 390, 844],
      ] as const) {
        await page.setViewportSize({ width, height });
        for (const theme of ["dark", "light"]) {
          await page
            .getByLabel("Appearance", { exact: true })
            .selectOption(theme);
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          );
          await page.screenshot({
            path: path.join(artifact, `marketplace-${theme}-${size}.png`),
            fullPage: true,
          });
        }
      }
      await page.setViewportSize({ width: 1440, height: 1100 });
      await page.getByLabel("Appearance", { exact: true }).selectOption("dark");
      const explore = page.getByRole("link", { name: "Explore items" });
      await explore.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".soil-burst i")).toHaveCount(9);
      await page.evaluate(() =>
        document
          .getAnimations()
          .filter(
            (a) =>
              a instanceof CSSAnimation && a.animationName === "discovery-feedback",
          )
          .forEach((a) => {
            a.pause();
            a.currentTime = 110;
          }),
      );
      await page.screenshot({
        path: path.join(artifact, "soil-keyboard-frame.png"),
        fullPage: true,
      });
      await expect(page.locator(".soil-burst")).toHaveCount(0);
      assert.equal((await audio()).created, 0);
      // A prior opt-in must not reactivate discovery sounds on interaction or reload.
      await page.evaluate(() => localStorage.setItem("hustlen:sound", "on"));
      await page.reload();
      await expect(controls).toHaveAttribute("aria-busy", "false");
      await controls.screenshot({ path: path.join(artifact, "header-preferences.png") });
      await page.locator("#discovery a").first().hover();
      await page.locator("#discovery").screenshot({ path: path.join(artifact, "category-hover.png") });
      await explore.click();
      await expect(page.locator(".soil-burst")).toHaveCount(0);
      assert.deepEqual(await audio(), { created: 0, started: 0, stopped: 0, closed: 0 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await explore.click();
      assert.equal(await page.locator(".soil-burst").count(), 0);
      assert.equal((await audio()).created, 0);
      // Honor existing motion opt-outs even when the OS allows animation.
      await page.evaluate(() => localStorage.setItem("hustlen:effects", "off"));
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.reload();
      await expect(controls).toHaveAttribute("aria-busy", "false");
      await explore.click();
      assert.equal(await page.locator(".soil-burst").count(), 0);
      assert.equal((await audio()).created, 0);
      await page
        .locator("#discovery a")
        .filter({ hasText: "Cameras" })
        .click();
      await expect(page).toHaveURL(/category=Cameras/);
      await expect(page.locator(".market-grid article")).toHaveCount(1);
      await expect(
        page.locator(".market-grid article").getByRole("link"),
      ).toHaveAttribute("href", `/listings/${ids[0]}`);
      await page.screenshot({
        path: path.join(artifact, "category-selected.png"),
        fullPage: true,
      });
      const texture = await page
        .locator(".market-feature")
        .screenshot({ path: path.join(artifact, "listing-feature.png") });
      assert.ok(texture.length > 1000);
      await page.goto(base + "/catalogue?category=SECRET");
      await expect(page.getByText("Hidden private fixture")).toHaveCount(0);
      assert.equal(await page.locator(".market-grid article").count(), 4);
      const fallbackContext = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
      });
      collectBrowserErrors(fallbackContext, errors);
      await fallbackContext.addInitScript({
        content: `Object.defineProperty(window,'AudioContext',{value:undefined});Storage.prototype.getItem=function(){throw Error('Fixture storage unavailable');};Storage.prototype.setItem=function(){throw Error('Fixture storage unavailable');};`,
      });
      const fallbackPage = await fallbackContext.newPage();
      await fallbackPage.goto(base + "/catalogue");
      await expect(fallbackPage.locator("header #experience-preferences")).toBeVisible();
      await fallbackPage
        .getByLabel("Appearance", { exact: true })
        .selectOption("dark");
      await expect(fallbackPage.locator(".heritage")).toHaveAttribute(
        "data-theme",
        "dark",
      );
      const touch = fallbackPage.getByRole("link", { name: "Explore items" });
      await touch.tap();
      await expect(fallbackPage.locator(".soil-burst i")).toHaveCount(9);
      await expect(fallbackPage.locator(".soil-burst")).toHaveCount(0);
      await fallbackContext.close();
      assert.deepEqual(errors, []);
      await writeFile(
        path.join(artifact, "heritage-ux.json"),
        JSON.stringify(
          {
            liveSystem: { light, dark },
            savedDarkServerRendered: true,
            sheetEscapeOutsideFocusAndNavigation: true,
            noHorizontalOverflow: [1440, 820, 390],
            keyboardParticles: 9,
            particlesCleaned: true,
            legacySoundOptInIgnored: true,
            noAutoplay: true,
            legacyMotionOptOutHonored: true,
            realCategoryFiltering: true,
            restrictedListingExcluded: true,
            unmountNavigation: true,
            touchParticles: true,
            storageAndAudioUnavailableFallback: true,
            unexpectedBrowserErrors: errors,
          },
          null,
          2,
        ),
      );
    } finally {
      await browser.close();
      await db.end();
    }
  },
);

test("Dusk, explicit choices and local-only migration before hydration", async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const base = process.env.TEST_BASE_URL!;
  const errors: string[] = [];
  // Device, cookie, legacy localStorage value, expected choice. A valid cookie
  // must beat stale localStorage, including when the saved choice is System.
  for (const [device, cookie, legacy, choice] of [
    ["light", null, null, "dark"],
    ["dark", null, null, "dark"],
    ["light", "dark", "light", "dark"],
    ["dark", "light", null, "light"],
    ["light", "system", "dark", "system"],
    ["dark", null, "light", "light"],
    ["light", null, "system", "system"],
    ["light", null, "dark", "dark"],
    ["light", "invalid", "invalid", "dark"],
  ] as const) {
    // Seed only the application origin. An init script would also run in
    // the initial opaque about:blank document, which has no localStorage.
    const context = await browser.newContext({
      colorScheme: device,
      baseURL: base,
      storageState: legacy ? {
        cookies: [],
        origins: [{
          origin: new URL(base).origin,
          localStorage: [{ name: "hustlen:catalogue-theme", value: legacy }],
        }],
      } : undefined,
    });
    collectBrowserErrors(context, errors);
    if (cookie) await context.addCookies([{ name: "hustlen_appearance", value: cookie, url: base }]);
    const page = await context.newPage();
    const root = page.locator("html");
    const select = page.getByLabel("Appearance", { exact: true });
    const expected = choice === "system" ? device : choice;

    // Observe the actual styled frames from first paint until hydration.
    // Checking a settled root alone would miss an early flash of Light.
    await page.addInitScript({ content: `
      window.appearanceFrames = [];
      requestAnimationFrame(function sample() {
        if (document.body) {
          const css = getComputedStyle(document.documentElement);
          if (css.getPropertyValue("--paper")) window.appearanceFrames.push(css.colorScheme);
        }
        if (!document.querySelector(".header-appearance select:enabled")) requestAnimationFrame(sample);
      });
    ` });
    await page.goto("/");
    await expect(select).toBeEnabled();
    await page.waitForFunction("window.appearanceFrames.length > 0");
    const frames = await page.evaluate<string[]>("window.appearanceFrames");
    assert.deepEqual([...new Set(frames)], [expected], [device, cookie, legacy].join("/"));
    await expect(select).toHaveValue(choice);
    await expect(root).toHaveAttribute("data-theme", choice);
    await expect(root).toHaveCSS("color-scheme", expected);
    await expect(page.locator("#hustlen-legacy-appearance")).toHaveCount(0);
    if (legacy && legacy !== "invalid") {
      assert.equal((await context.cookies()).find(c => c.name === "hustlen_appearance")?.value, choice);
    }
    const other = device === "dark" ? "light" : "dark";
    await page.emulateMedia({ colorScheme: other });
    const changed = choice === "system" ? other : choice;
    await expect(root).toHaveCSS("color-scheme", changed);
    await page.reload();
    await expect(select).toBeEnabled();
    await expect(select).toHaveValue(choice);
    await expect(root).toHaveCSS("color-scheme", changed);
    await context.close();
  }
  assert.deepEqual(errors, []);
});
