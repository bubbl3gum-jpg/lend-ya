import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { extname, resolve } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { build } from "esbuild";
import { comparePortraits } from "../public/practice-face/model.mjs";

test("the three comparison outcomes explain the rejected pair without weakening acceptance", () => {
  const vector = (deg) => [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)];
  const card = vector(0), selfie = vector(40);
  assert.equal(comparePortraits(card, selfie, vector(20)), "similar");
  assert.equal(comparePortraits(card, selfie, vector(80)), "held-id");
  assert.equal(comparePortraits(card, selfie, vector(-40)), "held-selfie");
  assert.equal(comparePortraits(card, selfie, vector(160)), "held-both");
  assert.equal(comparePortraits(card, vector(80), vector(40)), "different");
  assert.equal(comparePortraits(card, selfie, [NaN, 0]), "held-both");
});

test("saving can tolerate a changed appearance only with corroborating portraits", () => {
  const selfie = [1, 0];
  const view = similarity => [similarity, Math.sqrt(1 - similarity ** 2)];
  assert.equal(comparePortraits(view(0.9), selfie, [0.8, -0.6]), "similar");
  assert.equal(comparePortraits(view(0.9), selfie, [0.8, -0.6], true), "held-id");
  assert.equal(comparePortraits(view(0.47), selfie, view(0.44), true), "similar");
  assert.equal(comparePortraits(view(0.50), selfie, view(0.38), true), "similar");
  assert.equal(comparePortraits(view(0.42), selfie, view(0.68), true), "uncertain");
  assert.equal(comparePortraits(view(0.46), selfie, view(0.37), true), "combined");
  assert.equal(comparePortraits(view(0.32), selfie, view(0.75), true), "different");
  assert.equal(comparePortraits(view(0.85), selfie, view(0.31), true), "held-selfie");
  assert.equal(comparePortraits(view(0.9), selfie, [0.7, -0.7], true), "held-id");
  assert.equal(comparePortraits(view(0.9), selfie, [0, 0], true), "held-both");
});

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
  const modelRequests = [];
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
    if (req.url.endsWith(".onnx")) modelRequests.push(req.url);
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
  const frames = await build({
    entryPoints: ["lib/identity/practice-camera-frames.ts"], bundle: true, write: false,
    format: "iife", globalName: "Frames", platform: "browser", logLevel: "silent",
  });
  await page.addScriptTag({ content: frames.outputFiles[0].text });
  const run = (mode, names, direction, step, preview, forStorage = false) =>
    page.evaluate(
      async ({ mode, names, direction, step, preview, forStorage }) => {
        const side = preview ? 640 : 320;
        const images = [];
        for (const name of names) {
          if (name === "edge" || name === "edge-tight") {
            // One fixed synthetic portrait near the edge of a horizontal student ID.
            const frames = window.Frames;
            const { held } = frames.guides("student", false);
            const source = document.createElement("canvas");
            source.width = 1600;
            source.height = 1200;
            const draw = source.getContext("2d");
            const img = await createImageBitmap(await (await fetch("/fixtures/a-front")).blob());
            draw.scale(2, 2);
            draw.fillStyle = "#e6e9df";
            draw.fillRect(0, 0, 800, 600);
            draw.drawImage(img, held.x + 228, 254, 92, 92);
            img.close();
            images.push(frames.portraitPixels(source, name === "edge" ? frames.heldPortraitRect(held) : held));
            frames.clearFrame(source);
            continue;
          }
          const ctx = new OffscreenCanvas(side, side).getContext("2d");
          if (name !== "empty") {
            const file = ["two", "close", "cropped", "small-print"].includes(name) ? "a-front" :
              ["offset", "small-move", "glasses"].includes(name) ? "a-selfie" : name;
            const img = await createImageBitmap(await (await fetch("/fixtures/" + file)).blob());
            if (name === "two") {
              ctx.drawImage(img, 0, side * 70 / 320, side / 2, side / 2);
              ctx.drawImage(img, side / 2, side * 70 / 320, side / 2, side / 2);
            } else if (name === "small-print") {
              ctx.fillStyle = "#807f77";
              ctx.fillRect(0, 0, side, side);
              ctx.filter = "brightness(55%)";
              ctx.drawImage(img, side * 0.64, side * 0.4, side * 0.21, side * 0.21);
            } else if (name === "offset" || name === "small-move") {
              ctx.drawImage(img, side * (name === "offset" ? 0.165 : 0.095), 0, side, side);
            } else if (name === "glasses") {
              ctx.filter = "brightness(55%)";
              ctx.drawImage(img, 0, 0, side, side);
              ctx.strokeStyle = "#292934";
              ctx.lineWidth = side * 0.012;
              for (const eye of [0.39, 0.61])
                ctx.strokeRect(side * (eye - 0.086), side * 0.393, side * 0.172, side * 0.105);
            } else if (name === "close" || name === "cropped") {
              // Keep all landmarks for the close-up. A larger crop loses the face.
              const width = side * (name === "close" ? 1.35 : 1.5);
              const margin = (side - width) / 2;
              ctx.drawImage(img, margin, margin, width, width);
            } else ctx.drawImage(img, 0, 0, side, side);
            img.close();
          }
          images.push(ctx.getImageData(0, 0, side, side));
        }
        const w = preview ?? new Worker("/practice-face/worker.mjs", { type: "module" });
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
            w.postMessage({ mode, images, direction, step, forStorage });
          });
        } finally {
          if (!preview) w.terminate();
        }
      },
      { mode, names, direction, step, preview, forStorage },
    );
  // One long-lived session serving consecutive previews, with no SFace model.
  const preview = await page.evaluateHandle(
    () => new Worker("/practice-face/worker.mjs", { type: "module" }),
  );
  const hints = [
    ["card portrait", "card", ["a-front"], undefined, "ready"],
    ["oversized portrait", "card", ["close"], undefined, "too-close"],
    ["cropped card still requires backing away", "card", ["cropped"], undefined, "too-close"],
    ["small dim printed face", "card", ["small-print"], undefined, "ready"],
    ["a printed-size face is too small for the selfie", "selfie", ["small-print"], undefined, "missing"],
    ["slightly off center", "selfie", ["offset"], undefined, "ready"],
    ["short lean", "movement", ["a-selfie", "small-move"], "right", "ready"],
    ["missing portrait", "card", ["empty"], undefined, "missing"],
    ["single centered face", "selfie", ["a-selfie"], undefined, "ready"],
    ["face too far left", "selfie", ["a-left"], undefined, "center-right"],
    ["face too far right", "selfie", ["a-right"], undefined, "center-left"],
    ["no face", "selfie", ["empty"], undefined, "missing"],
    ["two faces", "selfie", ["two"], undefined, "multiple"],
    ["cannot follow without a starting frame", "follow", ["a-left"], "left", "unavailable"],
    ["move left", "movement", ["a-front", "a-left"], "left", "ready"],
    ["track left with one live image", "follow", ["a-left"], "left", "ready"],
    ["still require motion on later images", "follow", ["a-front"], "left", "move"],
    ["lost face during movement", "follow", ["empty"], "left", "missing"],
    ["reject changed direction", "follow", ["a-right"], "right", "unavailable"],
    ["move right", "movement", ["a-front", "a-right"], "right", "ready"],
    ["stationary", "movement", ["a-front", "a-front"], "left", "move"],
    ["opposite direction", "movement", ["a-front", "a-left"], "right", "move"],
    ["face left frame", "movement", ["a-front", "empty"], "right", "missing"],
    ["bad starting position", "movement", ["a-left", "a-right"], "right", "recenter"],
    ["invalid start clears previous position", "follow", ["a-right"], "right", "unavailable"],
    ["missing starting face", "movement", ["empty", "a-right"], "right", "recenter"],
    ["missing direction", "movement", ["a-front", "a-right"], undefined, "unavailable"],
    ["incomplete movement", "movement", ["a-front"], "left", "unavailable"],
    ["unknown step", "other", ["a-front"], undefined, "unavailable"],
  ];
  for (const [name, step, images, direction, expected] of hints) {
    await t.test("preview: " + name, async () => {
      assert.equal(await run("guide", images, direction, step, preview), expected);
    });
  }
  // Shutter validation also uses only YuNet, even with otherwise valid framing.
  for (const [images, expected] of [
    [["a-front"], "portrait"],
    [["small-print"], "portrait"],
    [["edge-tight"], "clipped-held"],
    [["edge"], "portrait"],
    [["empty"], "retake-held"],
    [["two"], "multiple-held"],
    [["a-front", "a-front"], "unavailable"],
  ]) {
    await t.test("held portrait: " + expected, async () => {
      assert.equal(await run("held", images, undefined, undefined, preview), expected);
    });
  }
  await preview.evaluate((worker) => worker.terminate());
  await preview.dispose();
  assert.deepEqual(modelRequests, ["/practice-face/assets/detector.onnx"]);
  assert.equal(await run("document", ["small-print"]), "portrait");
  assert.ok(modelRequests.every(url => url.endsWith("detector.onnx")));
  for (const [name, images, expected] of [
    ["new glasses in dim light", ["a-front", "glasses", "a-front"], "similar"],
    ["different ID despite glasses", ["b-front", "glasses", "b-front"], "reject"],
    ["unchanged face with smaller printed portrait", ["a-front", "a-selfie", "small-print"], "similar"],
  ]) {
    await t.test("save: " + name, async () => {
      const result = await run("compare", images, undefined, undefined, undefined, true);
      if (expected === "reject") assert.ok(["different", "uncertain", "held-id", "held-selfie", "held-both", "combined"].includes(result), result);
      else assert.equal(result, expected);
    });
  }

  const cases = [
    [
      "same rendered character across independent pose and light",
      "compare",
      ["a-front", "a-selfie", "a-left"],
      undefined,
      "similar",
    ],
    ["held portrait at the edge of its guide", "compare", ["a-front", "a-selfie", "edge"], undefined, "similar"],
    ["different character", "compare", ["a-front", "b-front", "a-front"], undefined, "different"],
    [
      "different printed portrait on held card",
      "compare",
      ["a-front", "a-selfie", "b-front"],
      undefined,
      "held-both",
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
    ["short controlled movement", "challenge", ["a-selfie", "small-move"], "right", "moved"],
    ["stationary challenge", "challenge", ["a-front", "a-front"], "left", "retry"],
    ["opposite movement", "challenge", ["a-front", "a-right"], "left", "retry"],
  ];
  for (const [name, mode, images, direction, expected] of cases) {
    await t.test(name, async () => assert.equal(await run(mode, images, direction), expected));
  }
  assert.deepEqual(unexpected, []);
});
