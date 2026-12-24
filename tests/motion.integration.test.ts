import { prepareMotionCovers } from "./support/motion-covers";
import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "playwright/test";
import { launchBrowser } from "./support/browser";
import { connectTestDatabase } from "./support/test-database";

test("Dusk discovery, interruptions and accessible fallbacks", { timeout: 180_000 }, async (t) => {
  const db = await connectTestDatabase();
  t.after(() => db.end());
  await prepareMotionCovers(db);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.TEST_BASE_URL, viewport: { width: 1320, height: 740 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", m => {
    if (m.type() === "error" && /hydrat|uncaught|maximum update|content security policy/i.test(m.text())) errors.push(m.text());
  });
  await page.addInitScript(() => {
    // Exercise both enhancement levels even on a two-core CI worker.
    const constrained = sessionStorage.getItem("test-low-power") === "yes";
    Object.defineProperty(navigator, "hardwareConcurrency", { value: constrained ? 2 : 8 });
    Object.defineProperty(navigator, "deviceMemory", { value: 8 });
    document.addEventListener("animationstart", (e) => {
      if (e.animationName === "aperture") sessionStorage.setItem("test-launches",
        String(Number(sessionStorage.getItem("test-launches")) + 1));
    });
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof HTMLImageElement && node.matches(".listing-flight")) {
          document.documentElement.dataset.testFlight = new URL(node.src).pathname;
          const timing = node.getAnimations()[0]?.effect?.getTiming();
          document.documentElement.dataset.testTravelMs = String(timing?.duration);
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const home = page.locator(".catalogue-masthead .heritage-home-brand");
  const browse = page.locator('.heritage-primary-navigation a[href="/listings"]');
  const search = page.locator(".browse-layout input");
  const live = page.locator(".listing-flight");
  const gallery = page.locator('[data-listing-cover="detail"]');
  const firstCard = page.locator('[data-listing-cover="card"]').first();
  await page.goto("/");
  await expect(page.locator(".header-appearance select")).toBeEnabled();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("test-launches"))).toBe("1");
  await page.keyboard.press("Tab");
  await expect(page.locator(".catalogue-skip")).toBeFocused();
  await page.locator(".header-appearance select").selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.locator(".header-preference-control select").first().selectOption("zh-TW");
  await expect(page.locator(".heritage").first()).toHaveAttribute("lang", "zh-TW");
  await page.locator(".header-preference-control select").first().selectOption("en");
  await page.locator(".header-appearance select").selectOption("light");
  await browse.click();
  await expect(page).toHaveURL(/\/listings$/, { timeout: 30_000 });
  await expect(search).toBeEnabled({ timeout: 30_000 });
  await search.fill("tent");
  await page.locator(".browse-layout select").first().selectOption("Camping");
  await expect(page.locator(".discovery-card")).toHaveCount(1);
  await firstCard.evaluate((img: HTMLImageElement) => img.decode());
  // Warm the actual client route, including its RSC payload and browser chunks.
  // Fetching the HTML alone leaves a cold compile inside the 1.6s flight window.
  await firstCard.click();
  await expect(gallery).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await expect(search).toHaveValue("tent");
  await firstCard.evaluate((img: HTMLImageElement) => img.decode());
  await expect(live).toHaveCount(0);
  await page.evaluate(() => {
    delete document.documentElement.dataset.testFlight;
    delete document.documentElement.dataset.testTravelMs;
  });
  await firstCard.click();
  await expect(gallery).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("html")).toHaveAttribute("data-test-flight", "/heritage/plate-tent.webp");
  const travel = Number(await page.locator("html").getAttribute("data-test-travel-ms"));
  assert.ok(travel >= 450 && travel <= 700, "Check real duration in both minified and development CSS");
  const dialog = page.locator("dialog[open]");
  const opener = gallery.locator("..");
  for (let i = 0; i < 3; i++) {
    await opener.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
  await page.goBack();
  await expect(search).toHaveValue("tent");
  await expect(page.locator(".browse-layout select").first()).toHaveValue("Camping");
  await page.goForward();
  await expect(gallery).toBeVisible();
  await home.click();
  await expect(page.locator("#records")).toBeVisible();
  await page.reload();
  await expect(page.locator(".header-appearance select")).toBeEnabled();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("test-launches")), "1");

  // Change routes again before the previous transition has finished.
  for (let i = 0; i < 3; i++) {
    await firstCard.click();
    await expect(gallery).toBeAttached();
    await home.click();
    await expect(page.locator("#records")).toBeVisible();
  }
  await expect(live).toHaveCount(0);
  await page.evaluate(() => sessionStorage.setItem("test-low-power", "yes"));
  await page.reload();
  await expect(page.locator("#hustlen-lite")).toHaveCount(1);
  await firstCard.click();
  await expect(gallery).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-test-flight", /.+/);
  await home.click();
  await expect(page.locator("#records")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.locator(".header-appearance select")).toBeEnabled();
  await page.evaluate(() => window.scrollTo(0, 330));
  await firstCard.scrollIntoViewIfNeeded();
  const top = await page.evaluate(() => scrollY);
  await firstCard.click();
  await expect(gallery).toBeVisible();
  await expect(live).toHaveCount(0);
  await page.goBack();
  await expect(firstCard).toBeVisible();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(top);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("test-launches")), null);

  // Hold the main image indefinitely. The keyboard and links must still work.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/heritage/plate-*.webp", async route => {
    await gate;
    if (route.request().url().endsWith("tent.webp")) await route.abort();
    else await route.continue();
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("link", { name: "Explore items" })).toBeEnabled();
    await page.getByRole("link", { name: "Explore items" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#records$/);
  } finally { release(); }
  await page.waitForLoadState("load");
  await expect(page.locator('img[alt*="Tent"]').last()).toHaveJSProperty("naturalWidth", 0);
  await page.setViewportSize({ width: 1340, height: 820 });
  await expect.poll(() => page.evaluate(() => document.getAnimations()
    .filter(a => a.timeline instanceof DocumentTimeline && a.playState === "running").length)).toBe(0);
  await expect(live).toHaveCount(0);

  // Hold the login transport, without sending test credentials to any service.
  // The normal form, disabled state and Next link stay in use while it waits.
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  let attempts = 0;
  await page.route("**/api/auth/login", async route => {
    attempts++;
    await pending;
    await route.abort();
  });
  await page.goto("/login");
  const submit = page.locator('form button[type="submit"]');
  await expect(submit).toBeEnabled();
  await page.locator('input[type="email"]').fill("motion@example.test");
  await page.locator('input[type="password"]').fill("synthetic-only");
  try {
    await submit.dblclick();
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveAttribute("data-motion", "progress");
    await expect.poll(() => attempts).toBe(1);
    await page.locator('a[href="/forgot-password"]').click();
    await expect(page).toHaveURL(/\/forgot-password$/, { timeout: 30_000 });
  } finally { resume(); }
  assert.equal(attempts, 1);
  await expect(live).toHaveCount(0);
  assert.deepEqual(errors, []);
});
