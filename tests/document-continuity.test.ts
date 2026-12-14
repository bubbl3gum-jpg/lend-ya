import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { build } from "esbuild";
import { guides } from "../lib/identity/practice-camera-frames";
import { launchBrowser } from "./support/browser";

test("camera guidance checks the document area across different layouts, sizes and lighting", async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const bundle = await build({
    entryPoints: ["lib/identity/document-continuity.ts"], bundle: true, write: false,
    platform: "browser", format: "iife", globalName: "DocumentGuide", logLevel: "silent",
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const fictional = await readFile("tests/fixtures/face-practice/a-front.png");
  const results = await page.evaluate(async ({ src, layouts }) => {
    const { documentInFrame } = Reflect.get(window, "DocumentGuide") as typeof import("../lib/identity/document-continuity");
    const image = new Image();
    image.src = src;
    await image.decode();
    // Keep helpers inside the evaluated page without bundler dependencies.
    const { create, draw } = {
      create(w: number, h: number) {
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        ctx.fillStyle = "#444";
        ctx.fillRect(0, 0, w, h);
        return ctx;
      },
      // Fictional layouts. No template, code, real documents or personal data.
      draw(w: number, h: number, reverse: boolean): HTMLCanvasElement {
        const ctx = create(w, h);
        ctx.fillStyle = "#e5ebee";
        ctx.fillRect(0, 0, w, h);
        const tall = h > w;
        const size = Math.min(w, h) * 0.53;
        const x = tall ? (w - size) / 2 : reverse ? w * 0.94 - size : w * 0.06;
        const y = tall ? reverse ? h * 0.55 : h * 0.1 : (h - size) / 2;
        ctx.drawImage(image, x, y, size, size);
        const tx = tall || reverse ? w * 0.08 : w * 0.50;
        const ty = tall ? reverse ? h * 0.10 : h * 0.55 : h * 0.27;
        ctx.fillStyle = "#29352e";
        ctx.font = "bold " + Math.round(h / 21) + "px sans-serif";
        ctx.fillText("FICTION", tx, ty);
        for (let i = 1; i <= 4; i++) {
          ctx.fillRect(tx, ty + i * h * 0.085, w * (0.36 - i * 0.035), h * 0.018);
        }
        return ctx.canvas;
      },
    };
    const outputs = [];
    for (const { card: { w, h }, held: { w: sw, h: sh } } of layouts) {
      for (const reversed of [false, true]) {
        const source = draw(w, h, reversed);
        const steady = create(sw, sh);
        steady.drawImage(source, 0, 0, sw, sh);
        const skewed = create(sw, sh);
        skewed.transform(0.95, 0.018, -0.03, 0.96, sw * 0.06, sh * 0.012);
        skewed.filter = "brightness(73%) blur(0.7px)";
        skewed.drawImage(source, 0, 0, sw, sh);
        const shifted = create(sw, sh);
        shifted.drawImage(source, -sw * 0.05, sh * 0.05, sw, sh);
        const wrong = draw(w, h, !reversed);
        const blank = create(sw, sh);
        blank.fillStyle = "#ddd";
        blank.fillRect(0, 0, sw, sh);
        blank.strokeStyle = "#222";
        blank.strokeRect(2, 2, sw - 4, sh - 4);
        const isolated = create(sw, sh);
        isolated.drawImage(image, sw / 3, sh / 3, sw / 3, sh / 3);
        outputs.push({
          first: documentInFrame(source),
          steady: documentInFrame(source, steady.canvas),
          skewed: documentInFrame(source, skewed.canvas),
          shifted: documentInFrame(source, shifted.canvas),
          changedLayout: documentInFrame(source, wrong),
          blankFirst: documentInFrame(blank.canvas),
          blankHeld: documentInFrame(source, blank.canvas),
          isolatedPortrait: documentInFrame(isolated.canvas),
          cleared: documentInFrame(source, create(0, 0).canvas),
        });
      }
    }
    return outputs;
  }, {
    src: "data:image/png;base64," + fictional.toString("base64"),
    layouts: [guides("national", false), guides("passport", false), guides("student", true)],
  });
  assert.equal(results.length, 6);
  for (const [index, observed] of results.entries()) {
    assert.deepEqual(observed, {
      first: true, steady: true, skewed: true, shifted: true, changedLayout: false,
      blankFirst: false, blankHeld: false, isolatedPortrait: false, cleared: false,
    }, "layout " + index);
  }
});
