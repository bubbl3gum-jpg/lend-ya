import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { launchBrowser } from "./support/browser";

test("separately photographed sample artwork must have this attempt's QR and printed stripe in both frames", async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const bundle = await build({
    entryPoints: ["lib/practice-sample-card.ts"], bundle: true, write: false,
    platform: "browser", format: "iife", globalName: "SampleCard", logLevel: "silent",
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(async () => {
    const card = (window as Window & { SampleCard: typeof import("../lib/practice-sample-card") }).SampleCard;
    const sheet = document.createElement("canvas"), other = document.createElement("canvas");
    const marker = "398AD12FBACD25E8", second = "01606CF93B72DE50";
    const drawn = Array.from({ length: 8 }, () => card.newPracticeCardMarker());
    await card.drawPracticeSampleCard(sheet, marker);
    await card.drawPracticeSampleCard(other, second);
    const frames = [];
    for (const [src, w, h, skew] of [
      [sheet, 630, 360, false], [sheet, 350, 200, true],
      [sheet, 350, 200, false], [other, 350, 200, false],
    ] as const) {
      const out = document.createElement("canvas");
      out.width = w; out.height = h;
      const ctx = out.getContext("2d", { willReadFrequently: true })!;
      ctx.fillStyle = "#c8c9c3"; ctx.fillRect(0, 0, w, h);
      if (skew) ctx.transform(0.95, 0.018, -0.03, 0.96, w * 0.04, h * 0.012);
      ctx.drawImage(src, 0, 0, w, h);
      frames.push(out);
    }
    const [first, held, plain, swapped] = frames;
    const blank = document.createElement("canvas");
    // The code is still completely visible. Remove only the registration band.
    const ctx = plain.getContext("2d")!;
    ctx.fillStyle = "white"; ctx.fillRect(0, 180, plain.width, 20);
    return {
      freshMarkers: new Set(drawn).size === drawn.length && drawn.every(value => /^[A-F0-9]{16}$/.test(value)),
      matching: await card.checkPracticeCardFrames(first, held, marker),
      bareCode: await card.checkPracticeCardFrames(first, plain, marker),
      missingFirstStripe: await card.checkPracticeCardFrames(plain, held, marker),
      switched: await card.checkPracticeCardFrames(first, swapped, marker),
      previousAttempt: await card.checkPracticeCardFrames(first, held, second),
      missingFirst: await card.checkPracticeCardFrames(blank, held, marker),
      missingHeld: await card.checkPracticeCardFrames(first, blank, marker),
    };
  });
  assert.deepEqual(result, {
    freshMarkers: true, matching: true, bareCode: false, missingFirstStripe: false, switched: false,
    previousAttempt: false, missingFirst: false, missingHeld: false,
  });
});
