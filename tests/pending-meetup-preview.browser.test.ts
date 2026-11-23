import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { openSync, closeSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { connectTestDatabase } from "./support/test-database";
import { browserLaunchOptions } from "./support/browser";
import { browserMeetupFixture } from "./support/meetup-fixture";
import { checklistItems } from "../lib/rental-checklist";

declare global {
  interface Window {
    pendingMeetupDeviceCalls: { location: number; camera: number };
  }
}

test("pending meetup preview: both roles, no device/polling work, acceptance and later stages", { timeout: 240000 }, async (t) => {
  const db = await connectTestDatabase();
  const base = `http://localhost:${process.env.TEST_BROWSER_PORT}`;
  const artifact = process.env.MRT_TEST_ARTIFACT_DIR!;
  const log = openSync(path.join(artifact, "pending-preview-server.log"), "a");
  let server: ChildProcess | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const jsonPost = async (page: Page, url: string, data: object, expected = 200) => {
    const response = await page.request.post(base + url, { data });
    assert.equal(response.status(), expected, url);
    return response.json();
  };
  try {
    // Only the existing runner's fresh owned database is used. No demo seed.
    execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/import-mrt.ts"], { env: process.env, stdio: "ignore" });
    let ready = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "localhost", "--port", process.env.TEST_BROWSER_PORT!], {
        env: { ...process.env, NODE_ENV: "development", TZ: "UTC" },
        stdio: ["ignore", log, log],
      });
      for (let i = 0; i < 120; i++) {
        if (server.exitCode !== null) break;
        try {
          if ((await fetch(base + "/api/listings", { signal: AbortSignal.timeout(2000) })).ok) { ready = true; break; }
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      // Next can print Ready and then exit to show its asynchronous security
      // advisory. Follow only its explicit same-command retry, once, before
      // creating users/bookings. No dependency change or advisory suppression.
      if (ready) await new Promise(resolve => setTimeout(resolve, 5000));
      if (server.exitCode === null && ready) break;
      ready = false;
      const nudge = readFileSync(path.join(artifact, "pending-preview-server.log"), "utf8").includes("This command stopped to show the upgrade recommendation. Retry the same command");
      if (attempt !== 0 || !nudge) throw Error("Owned test server exited; inspect pending-preview-server.log");
    }
    assert.ok(ready, "Owned test server must become ready");
    browser = await chromium.launch(browserLaunchOptions(process.env.CHROMIUM_PATH));
    const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const borrowerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const outsiderContext = await browser.newContext();
    for (const context of [ownerContext, borrowerContext]) {
      await context.addInitScript(() => {
        window.pendingMeetupDeviceCalls = { location: 0, camera: 0 };
        navigator.geolocation.getCurrentPosition = () => { window.pendingMeetupDeviceCalls.location++; throw Error("Unexpected pending location request"); };
        navigator.geolocation.watchPosition = () => { window.pendingMeetupDeviceCalls.location++; throw Error("Unexpected pending location watch"); };
        if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { window.pendingMeetupDeviceCalls.camera++; throw Error("Unexpected pending camera request"); };
      });
    }
    const owner = await ownerContext.newPage();
    const borrower = await borrowerContext.newPage();
    const outsider = await outsiderContext.newPage();
    const meetupRequests = new Map<Page, string[]>([[owner, []], [borrower, []]]);
    for (const page of [owner, borrower]) {
      page.on("dialog", dialog => dialog.accept());
      page.on("request", request => {
        if (/\/api\/bookings\/\d+\/meetup\//.test(new URL(request.url()).pathname)) meetupRequests.get(page)!.push(request.url());
      });
    }
    const tag = randomUUID();
    const password = `Preview-${tag}`;
    for (const [page, role] of [[owner, "owner"], [borrower, "borrower"], [outsider, "outsider"]] as const) {
      await jsonPost(page, "/api/auth/register", { name: `Preview ${role}`, email: `pending-${role}-${tag}@example.test`, password }, 201);
    }
    const station = (await db.query('SELECT id FROM "MrtStation" WHERE code=\'TPE\'')).rows[0].id;
    const image = await sharp({ create: { width: 20, height: 16, channels: 3, background: "green" } }).png().toBuffer();
    const listingResponse = await owner.request.post(base + "/api/listings", { multipart: {
      title: "Pending meetup preview equipment", description: "Disposable synthetic browser fixture", category: "Cameras", condition: "Good", price: "12.34", deposit: "25.67",
      stationIds: JSON.stringify([station]), photos: { name: "preview.png", mimeType: "image/png", buffer: image },
    } });
    assert.equal(listingResponse.status(), 201);
    const listingId = (await listingResponse.json()).listing.id;
    const create = async (day: number) => {
      const response = await jsonPost(borrower, "/api/bookings", {
        listingId, meetingStationId: station, startAt: `2035-01-${String(day).padStart(2, "0")}T10:00:00+08:00`, endAt: `2035-01-${String(day + 1).padStart(2, "0")}T10:00:00+08:00`, notes: "Disposable pending preview",
      }, 201);
      return response.booking.id as number;
    };
    const id = await create(10);
    const panel = (page: Page) => page.getByRole("region", { name: "MRT meetup verification", exact: true });
    const assertPending = async (page: Page, guidance: string) => {
      await expect(panel(page)).toHaveCount(0);
      await expect(page.getByText(guidance, { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /Refresh verification status|Generate .*QR|Scan .*QR|Check in/i })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Customer Service and reporting options", exact: true })).toBeVisible();
      assert.deepEqual(await page.evaluate(() => window.pendingMeetupDeviceCalls), { location: 0, camera: 0 });
      assert.equal(meetupRequests.get(page)!.length, 0, "Pending browser must make no meetup endpoint requests");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Pending view fits viewport");
    };
    await t.test("pending dashboards and detail omit the component, retain actions/support, and never poll", async () => {
      for (const [page, role] of [[owner, "owner"], [borrower, "borrower"]] as const) {
        await page.goto(base + "/dashboard");
        const card = page.getByRole("article", { name: `Booking #${id}: PENDING`, exact: true });
        await expect(card.locator(`a[href="/bookings/${id}"]`)).toBeVisible();
        await expect(card).toContainText("$12.34");
        await expect(card).toContainText("2035");
        await assertPending(page, role === "owner" ? "Review this booking request." : "Waiting for the owner to accept.");
        if (role === "owner") {
          await expect(card.getByRole("button", { name: "Accept request", exact: true })).toBeVisible();
          await expect(card.getByRole("button", { name: "Reject request", exact: true })).toBeVisible();
          await expect(card.getByRole("button", { name: "Cancel booking", exact: true })).toBeVisible();
        } else await expect(card.getByRole("button", { name: "Accept request", exact: true })).toHaveCount(0);
        // Longer than the existing verification interval (3000ms).
        await page.waitForTimeout(3400);
        await assertPending(page, role === "owner" ? "Review this booking request." : "Waiting for the owner to accept.");
        await card.locator(`a[href="/bookings/${id}"]`).click();
        await expect(page.getByText("Meeting station", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Cancel booking", exact: true })).toBeVisible();
        await assertPending(page, role === "owner" ? "Review this booking request." : "Waiting for the owner to accept.");
        await page.waitForTimeout(3400);
        await assertPending(page, role === "owner" ? "Review this booking request." : "Waiting for the owner to accept.");
        await page.screenshot({ path: path.join(artifact, `pending-${role}.png`), fullPage: true });
      }
    });
    const patchThroughUi = async (page: Page, action: string, label: string) => {
      const response = page.waitForResponse(r => r.url() === base + `/api/bookings/${id}` && r.request().method() === "PATCH");
      await page.getByRole("button", { name: label, exact: true }).click();
      assert.equal((await response).status(), 200, action);
    };
    await t.test("owner acceptance reveals verification through normal refresh; borrower sees it on reload", async () => {
      await patchThroughUi(owner, "accept", "Accept request");
      await expect(panel(owner)).toBeVisible();
      await expect(owner.getByRole("button", { name: "Accept request", exact: true })).toHaveCount(0);
      await expect(owner.getByRole("heading", { name: "Submit owner handoff", exact: true })).toBeVisible();
      await borrower.reload();
      await expect(panel(borrower)).toBeVisible();
      await expect(borrower.getByText("Waiting for the owner to accept.", { exact: true })).toHaveCount(0);
      await expect.poll(() => meetupRequests.get(borrower)!.length).toBeGreaterThan(0);
      await expect(owner.getByText("CONFIRMED", { exact: true })).toBeVisible();
    });
    await t.test("existing later workflow stays accessible to participants only", async () => {
      const fixture = await browserMeetupFixture(base, ownerContext, borrowerContext);
      await fixture.arrivals(id, "PICKUP");
      const evidence = { conditionNotes: "Synthetic browser regression evidence", conditionConfirmed: true, returnConfirmed: true, checklist: Object.fromEntries(Object.keys(checklistItems).map(k => [k, "yes"])) };
      const sendEvidence = async (page: Page, action: string, extra = {}) => {
        const response = await page.request.post(base + `/api/bookings/${id}/${action}`, { multipart: { payload: JSON.stringify({ ...evidence, ...extra }) } });
        assert.equal(response.status(), 200, action);
      };
      await sendEvidence(owner, "handoff");
      for (const page of [owner, borrower]) {
        await page.reload();
        await expect(page.getByText("HANDOFF_PENDING", { exact: true })).toBeVisible();
        await expect(panel(page)).toBeVisible();
      }
      await expect(borrower.getByRole("heading", { name: "Confirm receipt as borrower", exact: true })).toBeVisible();
      await sendEvidence(borrower, "handoff", await fixture.scanPayload(id, "PICKUP"));
      await borrower.reload();
      await expect(borrower.getByText("IN_USE", { exact: true })).toBeVisible();
      await expect(borrower.getByRole("heading", { name: "Submit item return", exact: true })).toBeVisible();
      await fixture.arrivals(id, "RETURN");
      await sendEvidence(borrower, "return");
      await owner.reload();
      await expect(owner.getByText("RETURN_PENDING", { exact: true })).toBeVisible();
      const proof = await fixture.scanPayload(id, "RETURN");
      await jsonPost(owner, `/api/bookings/${id}/meetup/receipt`, proof);
      await owner.reload();
      await expect(owner.getByText("INSPECTION", { exact: true })).toBeVisible();
      await expect(owner.getByRole("heading", { name: "Save owner inspection decision", exact: true })).toBeVisible();
      await sendEvidence(owner, "inspection", { acceptable: true });
      for (const page of [owner, borrower]) {
        await page.reload();
        await expect(page.getByText("COMPLETED", { exact: true })).toBeVisible();
        await expect(page.getByText("Synthetic browser regression evidence", { exact: true }).first()).toBeVisible();
      }
      assert.equal((await outsider.request.get(base + `/api/bookings/${id}`)).status(), 403);
      await outsider.goto(base + `/bookings/${id}`);
      await expect(outsider.getByRole("heading", { name: /could not be found/i })).toBeVisible();
      await expect(outsider.getByRole("heading", { name: "Pending meetup preview equipment", exact: true })).toHaveCount(0);
    });
    await t.test("pending reject/cancel actions remain usable and dashboard status refreshes", async () => {
      for (const [day, page, label] of [[15, owner, "Reject request"], [18, borrower, "Cancel booking"]] as const) {
        const pendingId = await create(day);
        await page.goto(base + `/bookings/${pendingId}`);
        await expect(panel(page)).toHaveCount(0);
        const response = page.waitForResponse(r => r.url() === base + `/api/bookings/${pendingId}` && r.request().method() === "PATCH");
        await page.getByRole("button", { name: label, exact: true }).click();
        assert.equal((await response).status(), 200);
        await expect(page.getByText("CANCELLED", { exact: true })).toBeVisible();
        await page.goto(base + "/dashboard");
        await expect(page.getByRole("article", { name: `Booking #${pendingId}: CANCELLED`, exact: true })).toBeVisible();
      }
    });
  } finally {
    await browser?.close();
    if (server && server.exitCode === null && server.pid) {
      if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], { stdio: "ignore" });
      else server.kill("SIGTERM");
    }
    closeSync(log);
    await db.end();
  }
});
