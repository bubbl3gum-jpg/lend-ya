import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";

export async function captureReview(page: Page, name: string, anchor?: string) {
  const dir = process.env.MRT_VISUAL_REVIEW_DIR;
  if (!dir || !process.env.MRT_TEST_ARTIFACT_DIR) return;
  await mkdir(dir, { recursive: true });
  const viewport = page.viewportSize();
  const scroll = await page.evaluate(() => window.scrollY);
  try {
    for (const [label, width, height] of [
      ["desktop", 1440, 960],
      ["mobile", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      if (anchor)
        await page
          .locator(anchor)
          .first()
          .evaluate((el) => el.scrollIntoView({ block: "start" }));
      else await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(async () => {
        const visible = Array.from(document.images).filter(img => {
          const box = img.getBoundingClientRect();
          return box.width > 0 && box.top < innerHeight && box.bottom > 0;
        });
        await Promise.all(visible.map(img => img.decode()));
      });
      if (anchor === "#condition-records") {
        const photo = page.getByAltText("Owner handoff condition photo 1");
        await photo.scrollIntoViewIfNeeded();
        await photo.evaluate(async el => { await (el as HTMLImageElement).decode(); });
      }
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.screenshot({
        path: path.join(dir, name + "-" + label + ".png"),
        animations: "disabled",
        caret: "initial",
      });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      if (overflow > 1)
        throw new Error(
          name + " overflows " + label + " by " + overflow + "px",
        );
    }
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.evaluate((y) => window.scrollTo(0, y), scroll);
  }
}

export async function captureRoute(actor: Page, route: string, name: string) {
  if (!process.env.MRT_VISUAL_REVIEW_DIR) return;
  const page = await actor.context().newPage();
  try {
    const url = new URL(route, actor.url());
    const response = await page.goto(url.href);
    if (!response?.ok()) throw new Error("Review route failed: " + route);
    if (new URL(page.url()).pathname !== url.pathname) throw new Error("Review route redirected: " + url.pathname);
    await page.locator("h1").first().waitFor();
    if (name === "case") await page.getByRole("region", {name: "Investigation context loading"}).waitFor({state:"hidden"});
    await captureReview(page, name);
  } finally {
    await page.close();
  }
}
