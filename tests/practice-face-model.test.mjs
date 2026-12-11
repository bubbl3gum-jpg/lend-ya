import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { extname, resolve } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";

test("local WASM models compare original synthetic avatars and evaluate directional movement", async (t) => {
  const assets = [
    "detector.onnx",
    "recognizer.onnx",
    "ort.wasm.min.mjs",
    "ort-wasm-simd-threaded.wasm",
    "ort-wasm-simd-threaded.mjs",
  ];
  const publicFiles = ["worker.mjs", "model.mjs", ...assets.map((name) => "assets/" + name)];
  const fixtures = ["a-front", "a-selfie", "a-left", "a-right", "b-front"];
  const files = new Map([
    ...publicFiles.map((name) => ["/practice-face/" + name, resolve("public/practice-face", name)]),
    ...fixtures.map((name) => [
      "/fixtures/" + name,
      resolve("tests/fixtures/face-practice", name + ".png"),
    ]),
  ]);
  const unexpected = [];
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<!DOCTYPE html><title>Local model test</title><link rel=icon href=data:,>");
      return;
    }
    const file = files.get(req.url);
    if (req.method !== "GET" || !file) {
      unexpected.push([req.method, req.url]);
      res.writeHead(404).end();
      return;
    }
    const type = {
      ".wasm": "application/wasm",
      ".mjs": "application/javascript",
      ".png": "image/png",
    }[extname(file)];
    try {
      res
        .writeHead(200, { "content-type": type ?? "application/octet-stream" })
        .end(await readFile(file));
    } catch {
      res.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    unexpected.push(["external", url.origin]);
    await route.abort();
  });
  await page.goto(origin);
  const run = (mode, names, direction) =>
    page.evaluate(
      async ({ mode, names, direction }) => {
        const images = [];
        for (const name of names) {
          const ctx = new OffscreenCanvas(320, 320).getContext("2d");
          if (name !== "empty") {
            const img = await createImageBitmap(
              await (await fetch("/fixtures/" + (name === "two" ? "a-front" : name))).blob(),
            );
            if (name === "two") {
              ctx.drawImage(img, 0, 70, 160, 160);
              ctx.drawImage(img, 160, 70, 160, 160);
            } else ctx.drawImage(img, 0, 0, 320, 320);
            img.close();
          }
          images.push(ctx.getImageData(0, 0, 320, 320));
        }
        const w = new Worker("/practice-face/worker.mjs", { type: "module" });
        try {
          return await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(Error("Worker timed out")), 60_000);
            w.onerror = () => {
              clearTimeout(timeout);
              reject(Error("Worker failed"));
            };
            w.onmessage = (e) => {
              clearTimeout(timeout);
              resolve(e.data);
            };
            w.postMessage({ mode, images, direction });
          });
        } finally {
          w.terminate();
        }
      },
      { mode, names, direction },
    );
  const cases = [
    [
      "same rendered character across independent pose and light",
      "compare",
      ["a-front", "a-selfie", "a-left"],
      undefined,
      "similar",
    ],
    ["different character", "compare", ["a-front", "b-front", "a-front"], undefined, "different"],
    [
      "different printed portrait on held card",
      "compare",
      ["a-front", "a-selfie", "b-front"],
      undefined,
      "different-held",
    ],
    [
      "missing card portrait",
      "compare",
      ["empty", "a-selfie", "a-front"],
      undefined,
      "retake-card",
    ],
    [
      "two faces in live guide",
      "compare",
      ["a-front", "two", "a-front"],
      undefined,
      "multiple-selfie",
    ],
    ["requested movement to left", "challenge", ["a-front", "a-left"], "left", "moved"],
    ["requested movement to right", "challenge", ["a-front", "a-right"], "right", "moved"],
    ["stationary challenge", "challenge", ["a-front", "a-front"], "left", "retry"],
    ["opposite movement", "challenge", ["a-front", "a-right"], "left", "retry"],
  ];
  for (const [name, mode, images, direction, expected] of cases) {
    await t.test(name, async () => assert.equal(await run(mode, images, direction), expected));
  }
  assert.deepEqual(unexpected, []);
});
