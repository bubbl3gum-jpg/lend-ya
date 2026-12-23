import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { faceRect, guides, heldPortraitRect, photoDocuments } from "../lib/identity/practice-camera-frames";
import { launchBrowser } from "./support/browser";

test("selfies give the face more space while keeping both guides separate and preserving ID proportions", () => {
  for (const type of photoDocuments) {
    for (const vertical of type === "student" ? [true, false] : [false]) {
      const { card, held } = guides(type, vertical);
      assert.ok(faceRect.w >= 1.5 * Math.max(held.w, held.h));
      assert.ok(faceRect.x + faceRect.w < held.x);
      assert.ok(Math.abs((held.w / held.h) / (card.w / card.h) - 1) < 0.01);
      const padded = heldPortraitRect(held);
      assert.ok(padded.x < held.x && padded.x + padded.w > held.x + held.w);
      assert.ok(padded.y < held.y && padded.y + padded.h > held.y + held.h);
      assert.ok(faceRect.x + faceRect.w < padded.x);
      for (const box of [faceRect, card, held, padded]) {
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= 800 && box.y + box.h <= 600);
      }
    }
  }
});

test("the portrait crops match the unmirrored guide on landscape and portrait cameras", async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const bundle = await build({
    entryPoints: ["lib/identity/practice-camera-frames.ts"], bundle: true, write: false,
    format: "iife", globalName: "Frames", platform: "browser", logLevel: "silent",
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const results = await page.evaluate(() => {
    const frames = (window as unknown as { Frames: typeof import("../lib/identity/practice-camera-frames") }).Frames;
    return [[1600, 900], [900, 1600], [640, 480], [480, 640], [1920, 1440], [2560, 1920], [901, 1600]].map(([w, h]) => {
      const sensor = document.createElement("canvas");
      sensor.width = w; sensor.height = h;
      Object.assign(sensor, { videoWidth: w, videoHeight: h });
      const draw = sensor.getContext("2d")!;
      draw.fillStyle = "black"; draw.fillRect(0, 0, w, h);
      // A 4:3 object-cover preview clips the sensor's long axis equally on both sides.
      const pixelScale = Math.min(w / 800, h / 600);
      const clipLeft = (w - 800 * pixelScale) / 2, clipTop = (h - 600 * pixelScale) / 2;
      const guides = [frames.faceRect, frames.guides("passport", false).held];
      for (const [i, box] of guides.entries()) {
        draw.fillStyle = i === 0 ? "#ff0000" : "#00ff00";
        draw.fillRect(clipLeft + box.x * pixelScale, clipTop + box.y * pixelScale, box.w * pixelScale, box.h * pixelScale);
      }
      const shot = frames.captureReferenceFrame(sensor as unknown as HTMLVideoElement);
      const colors = guides.map(box => {
        const live = frames.cropFrame(sensor as unknown as HTMLVideoElement, box);
        const captured = frames.cropFrame(shot, box);
        for (const [x, y] of [[4, 4], [box.w - 5, box.h - 5]]) {
          const previewPixel = live.getContext("2d")!.getImageData(x, y, 1, 1).data;
          const capturePixel = captured.getContext("2d")!.getImageData(x, y, 1, 1).data;
          if (previewPixel.toString() !== capturePixel.toString()) throw Error("Preview and capture disagree");
        }
        frames.clearFrame(live);
        frames.clearFrame(captured);
        const { data, width } = frames.portraitPixels(shot, box);
        // Read an inset near each outer edge, so a center-only hit cannot pass.
        // Leave four source pixels clear of the antialiased guide boundary.
        const offset = Math.round(width * (1 - box.h / box.w) / 2);
        if (offset && data[3] !== 0) throw Error("Missing document padding");
        return [10, width - 11].map(p => {
          const row = p === 10 ? p + offset : p - offset;
          return Array.from(data.slice((width * row + p) * 4, (width * row + p) * 4 + 3));
        });
      });
      const size = [shot.width, shot.height];
      frames.clearFrame(shot);
      frames.clearFrame(sensor);
      return { size, colors, released: shot.width === 0 && shot.height === 0 };
    });
  });
  // Preserve native pixels on both sides of the reference size, bound larger
  // sensors, and round odd dimensions down to an exact 4:3 without stretching.
  assert.deepEqual(results.map(result => result.size), [
    [1200, 900], [900, 675], [640, 480], [480, 360], [1920, 1440], [1920, 1440], [900, 675],
  ]);
  for (const result of results) {
    assert.deepEqual(result.colors, [[[255, 0, 0], [255, 0, 0]], [[0, 255, 0], [0, 255, 0]]]);
    assert.equal(result.released, true);
  }
});

test("upload JPEGs fit server limits and preserve the unmirrored native shot", async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const bundle = await build({
    entryPoints: ["lib/identity/practice-camera-frames.ts"], bundle: true, write: false,
    format: "iife", globalName: "Frames", platform: "browser", logLevel: "silent",
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const sizes = await page.evaluate(async () => {
    const frames = (window as unknown as { Frames: typeof import("../lib/identity/practice-camera-frames") }).Frames;
    const sizes = [];
    for (const width of [480, 800, 1200, 1600, 1920]) {
      const frame = document.createElement("canvas");
      frame.width = width;
      frame.height = width * 3 / 4;
      const draw = frame.getContext("2d")!;
      draw.fillStyle = "red";
      draw.fillRect(0, 0, width / 2, frame.height);
      draw.fillStyle = "blue";
      draw.fillRect(width / 2, 0, width / 2, frame.height);
      const blob = await frames.jpegPhoto(frame, new AbortController().signal);
      if (blob.type !== "image/jpeg" || blob.size > 2 * 1024 * 1024) throw Error("Invalid encoding");
      if (frame.width !== width || frame.height !== width * 3 / 4) throw Error("Native frame resized");
      const bitmap = await createImageBitmap(blob);
      sizes.push([bitmap.width, bitmap.height]);
      draw.drawImage(bitmap, 0, 0, width, frame.height);
      bitmap.close();
      if (draw.getImageData(8, 8, 1, 1).data[0] < 230 || draw.getImageData(width - 8, 8, 1, 1).data[2] < 230)
        throw Error("Upload orientation changed");
      frames.clearFrame(frame);
    }
    return sizes;
  });
  assert.deepEqual(sizes, [[800, 600], [800, 600], [1200, 900], [1600, 1200], [1600, 1200]]);
});
