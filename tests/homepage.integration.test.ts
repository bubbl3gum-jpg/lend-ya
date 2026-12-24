import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Browser } from "playwright/test";
import { launchBrowser, collectBrowserErrors } from "./support/browser";
import { connectTestDatabase } from "./support/test-database";
import { cataloguePlate } from "../lib/heritage/plates";

// Exercise the opening with the first two real, eligible fixture rows before
// adding the remaining catalogue entries. The clock belongs to this page only.
async function checkOpening(browser: Browser, base: string, camera: number, tool: number) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const errors: string[] = [];
  collectBrowserErrors(context, errors);
  try {
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(base + "/");
    const hero = page.locator(".market-feature");
    const current = hero.locator("img[data-active=true]");
    const view = hero.getByRole("link", { name: "View listing" });
    const next = hero.getByRole("button", { name: "Next listing" });
    const previous = hero.getByRole("button", { name: "Previous listing" });
    const pause = hero.getByRole("button", { name: "Pause slideshow" });
    const resume = hero.getByRole("button", { name: "Resume slideshow" });
    const outside = page.getByLabel("Appearance", { exact: true });
    const cards = page.locator(".market-grid article h3");
    const titles = ["Design fixture — Tools", "Design fixture — Cameras"];
    async function checkSlide(id: number) {
      const title = titles[id === tool ? 0 : 1];
      await expect(current).toHaveAttribute("alt", title);
      const expected = new URL(cataloguePlate(id === tool ? "Tools" : "Cameras")!, base);
      await expect.poll(() => current.evaluate((img: HTMLImageElement) => img.currentSrc)).toBe(expected.href);
      await expect(hero).toContainText(title);
      await expect(hero).toContainText(id === tool ? "$112.50" : "$100.00");
      await expect(view).toHaveAttribute("href", `/listings/${id}`);
    }
    await expect(pause).toBeEnabled();
    await expect(hero.locator('[data-plane="next"] img')).toHaveAttribute("data-shape", /.+/);
    await expect(hero.getByRole("link", { name: "Explore items" })).toHaveAttribute("href", "#records");
    await expect(page.locator("#records h2")).toBeInViewport();
    await expect(cards).toHaveText(titles);
    await checkSlide(tool);
    await page.clock.fastForward(6_100);
    await checkSlide(camera);
    await expect(cards).toHaveText(titles);

    await pause.tap();
    await expect(resume).toBeVisible();
    await outside.focus();
    await page.clock.fastForward(7_000);
    await checkSlide(camera);
    await resume.tap();
    await expect(pause).toBeVisible();
    await view.focus();
    await page.clock.fastForward(7_000);
    await checkSlide(camera);
    await outside.focus();
    await page.clock.fastForward(6_100);
    await checkSlide(tool);

    await previous.focus();
    await page.keyboard.press("Enter");
    await expect(previous).toBeFocused();
    await expect(resume).toBeVisible();
    await outside.focus();
    await page.clock.fastForward(7_000);
    await checkSlide(camera);

    // Follow the active link without mixing the fast-forwarded clock and
    // keyboard events with Chromium's real-time touchscreen gesture state.
    await view.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(base + "/listings/" + camera);

    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    });
    collectBrowserErrors(phone, errors);
    try {
      const screen = await phone.newPage();
      await screen.goto(base + "/");
      const opening = screen.locator(".market-feature");
      const destination = opening.getByRole("link", { name: "View listing" });
      await expect(opening.locator('[data-plane="next"] img')).toHaveAttribute("data-shape", /.+/);
      await expect(destination).toHaveAttribute("href", "/listings/" + tool);
      const touch = await phone.newCDPSession(screen);
      // A frame-by-frame drag with a decelerating release. Two instant
      // jumps synthesize a fling, where Chromium consumes the next tap
      // to stop inertial scrolling before the page receives a click.
      for (const x of [310, 299, 280, 251, 212, 175, 144, 128, 122, 121, 120, 119]) {
        await screen.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        await touch.send("Input.dispatchTouchEvent", {
          type: x === 310 ? "touchStart" : "touchMove", touchPoints: [{ x, y: 200 }],
        });
      }
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(opening.getByRole("button", { name: "Resume slideshow" })).toBeVisible();
      await expect(opening.locator('[data-plane="leaving"]')).toHaveCount(0);
      await expect(opening.locator("img[data-active=true]")).toHaveAttribute("alt", titles[1]);
      await expect(destination).toHaveAttribute("href", "/listings/" + camera);
      await expect(screen).toHaveURL(base + "/");
      await destination.tap();
      await expect(screen).toHaveURL(base + "/listings/" + camera);
    } finally {
      await phone.close();
    }

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(base + "/catalogue");
    await expect(next).toBeEnabled();
    await expect(pause.or(resume)).toHaveCount(0);
    await page.clock.fastForward(7_000);
    await checkSlide(tool);
    await next.tap();
    await checkSlide(camera);
    assert.equal(await current.evaluate(image => image.getAnimations().length), 0);
    await page.locator('#discovery a[href*="category=Cameras"]').tap();
    await expect(cards).toHaveText([titles[1]]);
    await checkSlide(camera);
    await expect(next.or(previous)).toHaveCount(0);

    // Return undecodable bytes with 200 to test failure recovery while keeping
    // the browser's unexpected HTTP/console error collector strict.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.route("**/plate-tool.webp", route =>
      route.fulfill({ contentType: "image/webp", body: "invalid" }));
    await page.goto(base + "/");
    await checkSlide(camera);
    await expect(next.or(previous).or(pause).or(resume)).toHaveCount(0);
    await page.clock.fastForward(7_000);
    await checkSlide(camera);
    await expect(cards).toHaveText(titles);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

test(
  "11B actual homepage: eligible data, real browse/category/listing/MRT navigation, shared preferences and protected sessions",
  { timeout: 120000 },
  async () => {
    const db = await connectTestDatabase(),
      browser = await launchBrowser();
    const base = process.env.TEST_BASE_URL!,
      artifact = process.env.MRT_TEST_ARTIFACT_DIR!;
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1100 },
    });
    const errors: string[] = [];
    collectBrowserErrors(context, errors);
    try {
      await context.addInitScript({
        content: `window.__homeAudio={created:0,closed:0};const A=window.AudioContext;if(A)window.AudioContext=class extends A{constructor(...args){super(...args);window.__homeAudio.created++;}close(){window.__homeAudio.closed++;return super.close();}};`,
      });
      const page = await context.newPage();
      await page.goto(base + "/");
      await expect(
        page.getByText("No active item listings yet."),
      ).toBeVisible();
      await expect(page.locator(".market-feature").getByRole("button")).toHaveCount(0);
      await expect(page.locator(".market-feature").getByRole("link", { name: "View listing" })).toHaveCount(0);
      const categoryNavigation = page.getByRole("navigation", { name: "Category", exact: true });
      await expect(categoryNavigation.getByRole("link")).toHaveCount(1);
      await expect(categoryNavigation.getByRole("link", { name: "All categories" })).toHaveAttribute("href", "/listings");
      await expect(
        page.getByRole("button", { name: /Account center/ }),
      ).toHaveCount(0);
      assert.equal(
        (
          await context.request.get(base + "/account", { maxRedirects: 0 })
        ).status(),
        307,
      );
      assert.equal(
        (
          await context.request.get(base + "/api/admin/account-security")
        ).status(),
        401,
      );
      // Check the server gates directly before timing keyboard and pointer navigation.
      // This keeps cold development route compilation outside Playwright's UI wait.
      for (const route of ["/dashboard", "/listings/new"]) {
        const denied = await context.request.get(base + route, { maxRedirects: 0 });
        if (denied.status() === 307) {
          assert.equal(new URL(denied.headers().location, base).pathname, "/login");
        } else {
          // A loading boundary streams HTML before Next emits its redirect.
          assert.equal(denied.status(), 200);
          const redirectsToLogin = (await denied.text()).includes(
            'id="__next-page-redirect" http-equiv="refresh" content="1;url=/login"',
          );
          assert.ok(redirectsToLogin, `${route} must redirect a signed-out visitor to /login`);
        }
      }
      assert.equal((await context.request.get(base + "/login")).status(), 200);
      // Consolidated public entry points preserve server-side authentication and pilot isolation.
      await page.goto(base + "/customer-service");
      await expect(page.getByRole("heading", { name: "Help & customer service" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Create ticket", exact: true })).toHaveCount(0);
      await expect(page.locator('a[href^="/dev/"]')).toHaveCount(0);
      for (const [label, width, height] of [["desktop", 1440, 1100], ["tablet", 820, 1180], ["mobile", 390, 844]] as const) {
        await page.setViewportSize({ width, height });
        for (const theme of ["light", "dark"]) {
          await page.getByLabel("Appearance", { exact: true }).selectOption(theme);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          const helpAction = page.getByRole("link", { name: "Browse items", exact: true });
          const colors = await helpAction.evaluate((element) => ({
            foreground: getComputedStyle(element).color,
            background: getComputedStyle(element).backgroundColor,
            height: element.getBoundingClientRect().height,
          }));
          const luminance = (rgb: string) => {
            const channels = rgb.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(v => {
              const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
          };
          const foreground = luminance(colors.foreground), background = luminance(colors.background);
          const readability = { ratio: (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05), height: colors.height };
          assert.ok(readability.ratio >= 4.5, "Help action text must remain readable in each theme");
          assert.ok(readability.height >= 44, "Help actions retain a usable touch target");
          await page.screenshot({ path: path.join(artifact, `help-${theme}-${label}.png`), fullPage: true });
        }
      }
      await page.getByRole("button", { name: "Explore", exact: true }).click();
      const publicMenu = page.getByRole("dialog");
      await expect(publicMenu.getByRole("link", { name: "List an item", exact: true })).toHaveAttribute("href", "/listings/new");
      await expect(publicMenu.getByRole("link", { name: "My rentals", exact: true })).toHaveAttribute("href", "/dashboard");
      await page.keyboard.press("Escape");
      await expect(publicMenu).not.toBeVisible();
      await expect(page.getByRole("button", { name: "Explore", exact: true })).toBeFocused();
      await page.getByRole("button", { name: "Explore", exact: true }).click();
      await publicMenu.getByRole("link", { name: "My rentals", exact: true }).click();
      await expect(page).toHaveURL(base + "/login");
      await page.setViewportSize({ width: 1440, height: 1100 });
      await page.goto(base + "/customer-service");
      await page.locator(".heritage-primary-navigation").getByRole("link", { name: "List an item", exact: true }).click();
      await expect(page).toHaveURL(base + "/login");
      await page.goto(base + "/");
      await page.getByLabel("Appearance", { exact: true }).selectOption("light");
      async function actor(name: string) {
        const response = await fetch(base + "/api/auth/register", {
          method: "POST",
          headers: { Origin: base, "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            email: randomUUID() + "@fixture.test",
            password: "Owned-home-fixture-93!",
          }),
        });
        assert.equal(response.status, 201);
        const { user } = await response.json();
        return {
          id: user.id as number,
          token: response.headers
            .get("set-cookie")!
            .match(/p2p_session=([^;]+)/)![1],
        };
      }
      const owner = await actor("Home fixture owner"),
        renter = await actor("Home reader"),
        suspended = await actor("Restricted fixture owner");
      await db.query(
        `UPDATE "User" SET "accountStatus"='SUSPENDED' WHERE id=$1`,
        [suspended.id],
      );
      const station = (
        await db.query(
          `SELECT id,name FROM "MrtStation" WHERE operational AND "canonicalId" IS NOT NULL ORDER BY id LIMIT 1`,
        )
      ).rows[0];
      assert.ok(station);
      const visible: number[] = [];
      for (const [category, ownerId, status, restricted, media] of [
        ["Cameras", owner.id, "ACTIVE", false, true],
        ["Tools", owner.id, "ACTIVE", false, true],
        ["Outdoor & Camping", owner.id, "ACTIVE", false, true],
        ["Electronics", owner.id, "ACTIVE", false, true],
        ["Hidden restricted", owner.id, "ACTIVE", true, true],
        ["Hidden inactive", owner.id, "INACTIVE", false, true],
        ["Hidden owner", suspended.id, "ACTIVE", false, true],
        ["Hidden missing photo", owner.id, "ACTIVE", false, false],
        ["Hidden video", owner.id, "ACTIVE", false, true],
      ] as const) {
        const id = (
          await db.query(
            `INSERT INTO "Listing" ("ownerId",title,description,category,price,condition,status,"adminRestricted","updatedAt") VALUES ($1,$2,'Owned development fixture; not a real product.',$3,$6,'Synthetic fixture',$4,$5,now()) RETURNING id`,
            [
              ownerId,
              `Design fixture — ${category}`,
              category,
              status,
              restricted,
              category === "Tools" ? 112.50 : 100,
            ],
          )
        ).rows[0].id;
        if (media)
          await db.query(
            `INSERT INTO "ListingMedia" ("listingId",url,"mimeType",kind) VALUES ($1,$2,$3,$4)`,
            [
              id,
              category === "Hidden video"
                ? "/nonpublic-video-fixture.webm"
                : (cataloguePlate(category) ?? "/heritage/plate-tool.webp"),
              category === "Hidden video" ? "video/webm" : "image/webp",
              category === "Hidden video" ? "VIDEO" : "PHOTO",
            ],
          );
        if (!category.startsWith("Hidden")) {
          visible.push(id);
          await db.query(
            `INSERT INTO "ListingStation" ("listingId","stationId") VALUES ($1,$2)`,
            [id, station.id],
          );
          if (visible.length === 2)
            await checkOpening(browser, base, visible[0], visible[1]);
        }
      }
      await page.reload();
      await expect(
        page
          .getByRole("navigation", {
            name: "Marketplace",
            exact: true,
          })
          .getByRole("link", { name: "Home", exact: true }),
      ).toHaveAttribute("aria-current", "page");
      await expect(page.locator(".market-grid article")).toHaveCount(4);
      await expect(page.locator('#discovery a[href*="category="]')).toHaveCount(4);
      await expect(page.getByText(/Design fixture — Hidden/)).toHaveCount(0);
      await expect(
        page.getByText(
          "Design study · Real marketplace records · Provisional appearance",
        ),
      ).toHaveCount(0);
      await page
        .locator('#discovery a[href*="category="]')
        .filter({ hasText: "Cameras" })
        .click();
      await expect(page).toHaveURL(
        /\/listings\?category=Cameras#marketplace-filters$/,
      );
      await expect(
        page.getByRole("combobox", { name: "Category", exact: true }),
      ).toHaveValue("Cameras");
      await expect(page.locator("article")).toHaveCount(1);
      // A result links to both the listing and its owner. Verify each
      // destination and navigate via the listing's accessible name.
      const card = page.locator("article");
      await expect(card.getByRole("link", { name: "Home fixture owner", exact: true }))
        .toHaveAttribute("href", `/profile/${owner.id}?role=owner`);
      const item = card.getByRole("link", { name: /Design fixture — Cameras/ });
      await expect(item).toHaveAttribute("href", `/listings/${visible[0]}`);
      await item.click();
      await expect(page).toHaveURL(base + "/listings/" + visible[0]);
      await expect(
        page.getByRole("heading", {
          name: "Design fixture — Cameras",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Login to book" }),
      ).toBeVisible();
      await page.goto(base + "/");
      await page
        .getByRole("link", { name: "MRT pickup stations" })
        .click();
      await expect(
        page.getByRole("combobox", { name: "Pickup station", exact: true }),
      ).toBeVisible();
      await page
        .getByRole("combobox", { name: "Pickup station", exact: true })
        .selectOption(station.name);
      await expect(page.locator("article")).toHaveCount(4);
      await page.goto(base + "/listings?category=Hidden%20owner");
      await expect(
        page.getByRole("combobox", { name: "Category", exact: true }),
      ).toHaveValue("ALL");
      await expect(page.locator("article")).toHaveCount(4);
      await context.addCookies([
        { name: "p2p_session", value: renter.token, url: base },
      ]);
      await page.goto(base + "/");
      await page.getByLabel("Appearance", { exact: true }).selectOption("dark");
      for (const [label, width, height] of [
        ["desktop", 1440, 1100],
        ["tablet", 820, 1180],
        ["mobile", 390, 844],
      ] as const) {
        await page.setViewportSize({ width, height });
        for (const mode of ["light", "dark"]) {
          await page
            .getByLabel("Appearance", { exact: true })
            .selectOption(mode);
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          );
          await page.screenshot({
            path: path.join(artifact, `homepage-${mode}-${label}.png`),
            fullPage: true,
          });
        }
      }
      await page.getByRole("button", { name: "Explore", exact: true }).click();
      const menu = page.getByRole("dialog");
      await expect(menu).toBeVisible();
      await page.screenshot({
        path: path.join(artifact, "marketplace-menu-mobile.png"),
      });
      await page.keyboard.press("Escape");
      await expect(menu).not.toBeVisible();
      await expect(
        page.getByRole("button", { name: "Explore", exact: true }),
      ).toBeFocused();
      await page.getByRole("button", { name: "Explore", exact: true }).click();
      await menu.getByRole("link", { name: "Browse", exact: true }).click();
      await expect(page).toHaveURL(base + "/listings");
      await expect(page.getByRole("dialog")).not.toBeVisible();
      await expect(page.locator(".heritage")).toHaveAttribute(
        "data-theme",
        "dark",
      );
      await page.screenshot({
        path: path.join(artifact, "browse-dark-mobile.png"),
        fullPage: true,
      });
      await page.goto(base + "/listings/" + visible[0]);
      await page
        .getByRole("button", { name: "Choose meeting station", exact: true })
        .click();
      await expect(
        page.getByRole("dialog", {
          name: "Choose meeting station",
          exact: true,
        }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Close station map", exact: true })
        .click();
      await page.goto(base + "/");
      await page.evaluate(() => localStorage.setItem("hustlen:sound", "on"));
      await page
        .getByRole("button", { name: "Account center · Home reader" })
        .click();
      const account = page.getByRole("dialog");
      await expect(
        account.getByRole("link", { name: "Admin Desktop", exact: true }),
      ).toHaveCount(0);
      await expect(
        account.getByRole("link", { name: "My listings", exact: true }),
      ).toHaveAttribute("href", "/dashboard#listings");
      await expect(
        account.getByRole("link", {
          name: "My borrowings · active & historical",
          exact: true,
        }),
      ).toHaveAttribute("href", "/dashboard#borrowings");
      await account
        .getByRole("link", { name: "Account settings", exact: true })
        .click();
      await expect(page).toHaveURL(base + "/account");
      await expect(page.locator("header #experience-preferences").getByRole("checkbox")).toHaveCount(0);
      await expect(page.getByLabel("Appearance", { exact: true })).toHaveValue(
        "dark",
      );
      await page
        .getByLabel("Appearance", { exact: true })
        .selectOption("system");
      await page.emulateMedia({ colorScheme: "light" });
      const color = () =>
        page
          .locator("body")
          .evaluate((e) => getComputedStyle(e).backgroundColor);
      const light = await color();
      await page.emulateMedia({ colorScheme: "dark" });
      await expect.poll(color).not.toBe(light);
      await page.goto(base + "/");
      await expect(page.getByLabel("Appearance", { exact: true })).toHaveValue(
        "system",
      );
      const audio = () =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __homeAudio: { created: number; closed: number };
              }
            ).__homeAudio,
        );
      const explore = page.getByRole("link", { name: "Explore items" });
      await expect(page.locator("header #experience-preferences").getByRole("combobox")).toHaveCount(2);
      assert.equal((await audio()).created, 0);
      await explore.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".soil-burst i")).toHaveCount(9);
      await expect(page.locator(".soil-burst")).toHaveCount(0);
      assert.equal((await audio()).created, 0);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await explore.click();
      assert.equal(await page.locator(".soil-burst").count(), 0);
      assert.equal((await audio()).created, 0);
      await page.goto(base + "/account");
      await expect(page.getByRole("checkbox", { name: "Discovery sound" })).toHaveCount(0);
      await page.goto(base + "/dashboard#borrowings");
      await expect(
        page.getByRole("heading", { name: "Welcome, Home reader" }),
      ).toBeVisible();
      await db.query(
        `UPDATE "User" SET "accountStatus"='SUSPENDED' WHERE id=$1`,
        [renter.id],
      );
      await page.goto(base + "/listings/" + visible[0]);
      await expect(
        page.getByRole("button", {
          name: "Choose meeting station",
          exact: true,
        }),
      ).toHaveCount(0);
      await expect(
        page.getByText("This listing or your account is restricted", {
          exact: false,
        }),
      ).toBeVisible();
      const denied = await context.request.post(base + "/api/bookings", {
        data: {
          listingId: visible[0],
          meetingStationId: station.id,
          startAt: new Date(Date.now() + 86400000).toISOString(),
          endAt: new Date(Date.now() + 172800000).toISOString(),
        },
      });
      assert.equal(denied.status(), 403);
      await page
        .getByRole("button", { name: "Account center · Home reader" })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Sign out", exact: true })
        .click();
      await expect(page).toHaveURL(base + "/login");
      assert.equal(
        (await context.request.get(base + "/api/auth/me")).status(),
        401,
      );
      const nativeContext = await browser.newContext({
        javaScriptEnabled: false,
        viewport: { width: 1440, height: 1100 },
      });
      const nativeErrors: string[] = [];
      collectBrowserErrors(nativeContext, nativeErrors);
      const nativePage = await nativeContext.newPage();
      await nativePage.goto(base + "/");
      await expect(
        nativePage.getByRole("combobox", { name: "Appearance", exact: true }),
      ).toBeDisabled();
      await expect(
        nativePage.getByRole("combobox", { name: "Language", exact: true }),
      ).toBeDisabled();
      await nativePage
        .locator('#discovery a[href*="category="]')
        .filter({ hasText: "Cameras" })
        .click();
      await expect(nativePage).toHaveURL(/category=Cameras/);
      await expect(nativePage.locator("article")).toHaveCount(1);
      await nativeContext.close();
      // Explicit JS-disabled fixture: only its blocked development HMR script is expected.
      // Keep the shared collector and normal browser errors completely strict.
      assert.ok(nativeErrors.length <= 2);
      assert.ok(
        nativeErrors.every((error) =>
          /^GET \/_next\/static\/chunks\/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_[a-zA-Z0-9_.-]+\.js: csp$/.test(
            error,
          ),
        ),
      );
      assert.deepEqual(errors, []);
      await writeFile(
        path.join(artifact, "homepage-navigation.json"),
        JSON.stringify(
          {
            actualHomepage: true,
            truthfulEmptyState: true,
            eligibleListings: 4,
            excludedRestrictionsAndMissingMedia: true,
            categoryToRealBrowse: true,
            detailAndExistingStationMap: true,
            mobileMenuFocusAndDismissal: true,
            accountAndRentalNavigation: true,
            sharedSystemTheme: true,
            previouslyEnabledDiscoverySoundSilent: true,
            videoOnlyExcluded: true,
            activeNavigation: true,
            serverPreferenceControlsWaitForHydration: true,
            nativeCategoryNavigationWithoutJavaScript: true,
            expectedBlockedDevScriptReads: nativeErrors.length,
            keyboardParticles: 9,
            reducedMotion: true,
            ordinaryNoAdminLink: true,
            suspendedBookingDenied: true,
            realLogout: true,
            unexpectedErrors: errors,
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
