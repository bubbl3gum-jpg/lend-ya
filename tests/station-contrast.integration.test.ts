import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { expect, type Locator } from "playwright/test";
import { prisma } from "../lib/prisma";
import { network } from "../lib/mrt/network";
import { launchBrowser } from "./support/browser";
import { verifyApplicationDatabase } from "./support/application-database";
import { connectTestDatabase } from "./support/test-database";

function luminance(rgb: string) {
  const channels = rgb.match(/[\d.]+/g)?.map(Number);
  assert.ok(channels?.length === 3, `Expected an opaque sRGB color, got ${rgb}`);
  const [r, g, b] = channels.map(v => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function measuredContrast(locator: Locator, property: string, pseudo?: string) {
  await expect(locator).toBeVisible();
  const [fg, bg] = await locator.evaluate((el, options) => {
    const fg = getComputedStyle(el, options.pseudo).getPropertyValue(options.property);
    for (let parent: Element | null = el; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.opacity !== "1") throw Error("Composite opacity requires separate measurement.");
      const bg = style.backgroundColor;
      if (bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") return [fg, bg];
    }
    throw Error("No opaque background.");
  }, { property, pseudo });
  const a = luminance(fg), b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test("station chooser has legible controls and preserves selection in explicit and system themes", async t => {
  const baseURL = process.env.TEST_BASE_URL!, dir = process.env.MRT_TEST_ARTIFACT_DIR!;
  const db = await connectTestDatabase();
  await db.end();
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await prisma.$disconnect(); });
  await verifyApplicationDatabase(browser, prisma, baseURL, process.env.MRT_TEST_RUN_ID!);
  const evidence: Record<string, Record<string, number>> = {};
  let listingId = 0;

  for (const role of ["owner", "renter"] as const) {
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
    const response = await context.request.post("/api/auth/register", { data: {
      name: `Station fixture ${role}`, email: `${role}@station-picker.fixture.test`, password: "Local-fixture-passphrase",
    } });
    assert.equal(response.status(), 201);
    if (role === "owner") {
      const station = await prisma.mrtStation.findUniqueOrThrow({ where: { canonicalId: "zhongshan" } });
      const listing = await prisma.listing.create({ data: {
        ownerId: (await response.json()).user.id, title: "Station picker fixture", category: "Tools", condition: "Good",
        description: "Local MRT contrast check", price: 20,
        supportedStations: { create: { stationId: station.id } },
        media: { create: { url: "/heritage/plate-tool.webp", kind: "PHOTO", mimeType: "image/webp" } },
      } });
      listingId = listing.id;
    }
    const page = await context.newPage();
    await page.goto(role === "owner" ? "/listings/new" : `/listings/${listingId}`, { timeout: 90000 });
    const trigger = page.getByRole("button", { name: role === "owner" ? "Choose pickup stations" : "Choose meeting station" });
    for (const [theme, system] of [["light", "light"], ["dark", "light"], ["system", "dark"], ["system", "light"]] as const) {
      await page.emulateMedia({ colorScheme: system });
      await page.getByRole("combobox", { name: "Appearance" }).selectOption(theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const key = `${role}-${theme}-${system}`;
      const measures: Record<string, number> = {};
      evidence[key] = measures;
      async function check(label: string, locator: Locator, property = "color", pseudo?: string) {
        const ratio = await measuredContrast(locator, property, pseudo);
        measures[label] = Number(ratio.toFixed(2));
        assert.ok(ratio >= (property === "outline-color" || property === "stroke" ? 3 : 4.5), `${key} ${label}: ${ratio.toFixed(2)}:1`);
      }
      await check("trigger", trigger);
      await trigger.click();
      const dialog = page.getByRole("dialog");
      const dark = theme === "dark" || (theme === "system" && system === "dark");
      for (const surface of [dialog, dialog.locator(".map-stage"), dialog.locator(".map-tools"), dialog.locator(".mrt-footer")]) {
        const lightness = luminance(await surface.evaluate(el => getComputedStyle(el).backgroundColor));
        assert.ok(dark ? lightness < 0.2 : lightness > 0.7, `${key}: surface must follow the effective theme`);
      }
      const search = dialog.getByRole("textbox", { name: "Search stations" });
      const confirm = dialog.getByRole("button", { name: /^Confirm / });
      await dialog.getByRole("button", { name: "Clear selection" }).click();
      await expect(confirm).toBeDisabled();
      await check("disabled confirm", confirm);
      for (const [label, locator] of [
        ["title", dialog.getByRole("heading")],
        ["close", dialog.getByRole("button", { name: "Close station map" })],
        ["instructions", dialog.locator("p").first()],
        ["search label", dialog.locator("label").filter({ hasText: "Search stations" })],
        ["count", dialog.locator("[aria-live]")],
        ["map guide", dialog.locator(".map-guidance")],
        ["zoom", dialog.getByRole("button", { name: "Zoom in" })],
        ["map caption", dialog.locator(".map-caption")],
        ["line legend", dialog.locator(".mrt-line-key").first()],
        ["clear", dialog.getByRole("button", { name: "Clear selection" })],
      ] as const) await check(label, locator);
      await check("track casing", dialog.locator(".track-casing"), "stroke");
      await check("search placeholder", search, "color", "::placeholder");
      if (role === "renter") await check("unavailable", dialog.locator(".mrt-station-list button:disabled").first());
      await search.fill("Zhongshan");
      await check("search input", search);
      const result = dialog.getByRole("button", { name: /Zhongshan · 中山/ });
      await check("station result", result);
      await page.keyboard.press("Tab");
      await expect(result).toBeFocused();
      assert.notEqual(await result.evaluate(el => getComputedStyle(el).outlineStyle), "none");
      await check("keyboard focus", result, "outline-color");
      await page.keyboard.press("Enter");
      await expect(result).toHaveAttribute("aria-pressed", "true");
      await check("selected station", result);
      await check("confirm", confirm);
      await check("locate", dialog.getByRole("button", { name: "Locate Zhongshan", exact: true }));
      await check("map label", dialog.locator(".map-label text").first(), "fill");
      for (const line of network.lines!) {
        await expect(dialog.locator(`line[data-line="${line.id}"]`).first()).toHaveAttribute("stroke", line.color);
      }
      if (theme !== "system") await page.screenshot({ path: path.join(dir, `station-picker-${role}-${theme}.png`) });
      await confirm.click();
      await expect(dialog).not.toBeVisible();
      await expect(page.getByRole("list", { name: "Confirmed stations" })).toContainText("Zhongshan");
    }
    await context.close();
  }
  await writeFile(path.join(dir, "station-contrast.json"), JSON.stringify(evidence, null, 2));
});
