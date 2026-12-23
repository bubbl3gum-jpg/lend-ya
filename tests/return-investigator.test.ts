import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { expect } from "playwright/test";
import sharp from "sharp";
import { launchBrowser } from "./support/browser";

test("private booking viewer never preloads, handles partial records and clears visible data", async t => {
  // The staging database suite tests real grants and audit rollback. Here the
  // browser sees only synthetic responses and never contacts a deployed site.
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { SignupPhotos } from "./components/admin/signup-photos";
        createRoot(document.querySelector("main")).render(
          <SignupPhotos bookingId={17} viewerId={11} userId={23} reported={location.search !== "?noReport"} />
        );`,
    },
    jsx: "automatic", platform: "browser", bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const origin = "https://admin.example.test";
  const phone = "+12025550123";
  const jpeg = await sharp({ create: { width: 80, height: 60, channels: 3, background: "navy" } }).jpeg().toBuffer();
  const reads: unknown[] = [];
  await page.route("**/*", async route => {
    const request = route.request();
    if (request.url().split("?")[0] === origin + "/admin/bookings/17")
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" });
    if (request.url() !== origin + "/api/admin/users/23/signup-photos" || request.method() !== "POST")
      return route.abort();
    reads.push(request.postDataJSON());
    if (reads.length === 1) return route.fulfill({ status: 404, json: { error: "Unavailable" } });
    const form = new FormData();
    if (request.postDataJSON().documentRequest === "THEFT_DOCUMENTS") form.set("phone", phone);
    else {
      form.set("consentedAt", "2026-12-23T00:00:00.000Z");
      for (const key of ["idPhoto", "selfie"])
        form.set(key, new Blob([Uint8Array.from(jpeg)], { type: "image/jpeg" }), key + ".jpg");
    }
    const response = new Response(form);
    return route.fulfill({ contentType: response.headers.get("content-type")!,
      body: Buffer.from(await response.arrayBuffer()) });
  });
  await page.goto(origin + "/admin/bookings/17");
  await page.clock.install();
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const reveal = page.getByRole("button", { name: "View signup photos and log access" });
  const hide = page.getByRole("button", { name: "Hide details" });
  const contact = page.getByText(phone, { exact: true });
  const images = page.getByRole("img");
  await expect(reveal).toBeVisible();
  assert.equal(reads.length, 0);
  await reveal.click();
  await expect(page.getByRole("alert")).toContainText("No eligible record");
  await expect(contact).toHaveCount(0);
  const documents = page.getByRole("button", { name: "Reveal phone and log access" });
  const confirm = page.getByRole("checkbox");
  await documents.click();
  await expect(confirm).not.toBeChecked();
  assert.equal(reads.length, 1);
  await confirm.check();
  await documents.click();
  await expect(contact).toBeVisible();
  await expect(images).toHaveCount(0);
  await hide.click();
  await expect(contact).toHaveCount(0);
  await reveal.click();
  await expect(images).toHaveCount(2);
  await expect(images.first()).toHaveJSProperty("naturalWidth", 80);
  await expect(contact).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect(images).toHaveCount(0);
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await documents.click();
  await expect(contact).toBeVisible();
  await expect(images).toHaveCount(0);
  await page.clock.fastForward(61_000);
  await expect(contact).toHaveCount(0);
  await expect(images).toHaveCount(0);
  const photos = { bookingId: 17, viewerId: 11 };
  const request = { ...photos, documentRequest: "THEFT_DOCUMENTS" };
  assert.deepEqual(reads, [photos, request, photos, request]);
  await page.goto(origin + "/admin/bookings/17?noReport");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await expect(reveal).toBeVisible();
  await expect(documents).toHaveCount(0);
  await expect(confirm).toHaveCount(0);
  assert.equal(reads.length, 4);
});
