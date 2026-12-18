import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, openSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { expect } from "playwright/test";
import sharp from "sharp";
import { photoSessionStep } from "../lib/identity/portrait-workspace";
import { launchBrowser } from "./support/browser";
import { installSyntheticCamera, paintCameraFrame, retainedCaptures } from "./support/document-camera";
import { nextDevBundlerArgs } from "./support/next-bundler";
import { connectTestDatabase } from "./support/test-database";

async function syntheticFrames(subject: "a" | "b") {
  const fixture = (name: string) => loadImage("tests/fixtures/face-practice/" + name + ".png");
  const card = createCanvas(630, 396);
  const ctx = card.getContext("2d");
  ctx.fillStyle = "#e6e9df";
  ctx.fillRect(0, 0, 630, 396);
  ctx.drawImage(await fixture(subject + "-front"), 358, 81, 234, 234);
  ctx.fillStyle = "#374638";
  ctx.font = "bold 22px sans-serif";
  ctx.fillText("FICTION", 50, 99);
  for (let i = 1; i <= 5; i++) ctx.fillRect(50, 99 + i * 40, 630 * (0.4 - i * 0.035), 9);

  async function render(person?: "a" | "b") {
    const frame = createCanvas(800, 600);
    const f = frame.getContext("2d");
    f.fillStyle = "#363533";
    f.fillRect(0, 0, 800, 600);
    if (person) {
      f.drawImage(await fixture(person + "-selfie"), 20, 72, 448, 448);
      // Keep the held card identical even when the person holding it changes.
      f.drawImage(card, 486, 208, 292, 184);
    } else {
      f.drawImage(card, 85, 102, 630, 396);
    }
    return frame.toBuffer("image/jpeg", 92);
  }
  return { idPhoto: await render(), selfie: await render(subject), mismatch: await render(subject === "a" ? "b" : "a") };
}

function captureForm(step: string, photos: { idPhoto: Buffer; selfie: Buffer }) {
  const fields = new FormData();
  fields.set("step", step);
  fields.set("kind", "national");
  fields.set("vertical", "false");
  for (const name of ["idPhoto", "selfie"] as const) {
    fields.set(name, new Blob([Uint8Array.from(photos[name])], { type: "image/jpeg" }), name + ".jpg");
  }
  return fields;
}

test("consented signup photo evidence stays tied to its account", { timeout: 360_000 }, async t => {
  const db = await connectTestDatabase();
  t.after(() => db.end());
  await db.query("SET TIME ZONE 'UTC'");
  const port = process.env.TEST_ADMIN_PORT!;
  assert.match(port, /^\d{4,5}$/);
  const origin = "http://localhost:" + port;
  const secret = randomBytes(32).toString("base64url");
  Object.assign(process.env, {
    NODE_ENV: "development", PHOTO_ONBOARDING_ORIGIN: origin, SIGNUP_PHOTO_KEY: secret,
  });
  const { prisma } = await import("../lib/prisma");
  t.after(() => prisma.$disconnect());
  const { accountPhotoStep, saveSignupPhotos, openSignupPhotos } = await import("../lib/identity/signup-photos");
  const logPath = path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "signup-photos.log");
  const log = openSync(logPath, "w");
  const server = spawn(process.execPath, [
    "node_modules/next/dist/bin/next", "dev", ...nextDevBundlerArgs(), "--hostname", "localhost", "--port", port,
  ], { stdio: ["ignore", log, log] });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, "exit");
      server.kill("SIGTERM");
      await stopped;
    }
    closeSync(log);
  });
  for (let attempt = 0; ; attempt++) {
    if (server.exitCode !== null || attempt >= 100) throw Error("Signup photo test server did not start.");
    try {
      const response = await fetch(origin + "/api/auth/me", { signal: AbortSignal.timeout(5_000) });
      if (response.status === 401) break;
    } catch { /* The server may still be starting. */ }
    await pause(200);
  }

  async function account(role: "USER" | "ADMIN" = "USER", enrolled = true) {
    const token = randomBytes(32).toString("base64url");
    const { id } = await prisma.user.create({ data: {
      email: randomUUID() + "@example.test", name: "Synthetic member", passwordHash: "no-login-fixture", role,
      authSessions: { create: {
        tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 600_000),
      } },
      ...(role === "USER" && enrolled ? { photoOnboarding: { create: {} } } : {}),
    }, select: { id: true } });
    return { id, token, cookie: "p2p_session=" + token };
  }
  const member = await account(), other = await account(), admin = await account("ADMIN");
  // Solid-color cards cannot pass face comparison. Only the persistence unit below
  // receives these bytes directly as a synthetic substitute for an approved pair.
  const jpeg = (background: string) => sharp({ create: { width: 800, height: 600, channels: 3, background } }).jpeg().toBuffer();
  const photos = { idPhoto: await jpeg("red"), selfie: await jpeg("blue") };
  const consent = "account-lifetime-v1";
  const post = (url: string, cookie: string, data: object, source = origin) => fetch(origin + url, {
    method: "POST",
    headers: { Origin: source, Cookie: cookie, ...(data instanceof FormData ? {} : { "Content-Type": "application/json" }) },
    body: data instanceof FormData ? data : JSON.stringify(data),
  });
  const onboarding = "/api/account/photo-onboarding";
  const where = { userId: member.id };
  const saved = () => prisma.signupPhotoPair.findUniqueOrThrow({ where });

  await t.test("declined, invalid, and unsuccessful submissions store neither image", async () => {
    const step = photoSessionStep(other.id, other.token);
    const fields = captureForm(step, photos);
    assert.equal((await post(onboarding, other.cookie, fields)).status, 400);
    fields.set("consent", consent);
    assert.equal((await post(onboarding, member.cookie, fields)).status, 403);
    assert.equal((await post(onboarding, other.cookie, fields, "https://elsewhere.example")).status, 403);
    assert.equal((await post(onboarding, other.cookie, fields)).status, 422);
    assert.equal(await prisma.photoOnboarding.count({ where: { completedAt: { not: null } } }), 0);
    assert.equal((await post(onboarding, other.cookie, { step })).status, 403);
    assert.equal((await prisma.photoOnboarding.findUniqueOrThrow({ where: { userId: other.id } })).completedAt, null);
    assert.equal(await prisma.signupPhotoPair.count(), 0);
  });

  await t.test("saving requires the right live session and commits with completion or rolls back", async () => {
    assert.equal(await saveSignupPhotos(prisma, member.id, other.token, photos), false);
    await db.query('UPDATE "AuthSession" SET "expiresAt" = NOW() - interval \'1 minute\' WHERE "userId" = $1', [member.id]);
    assert.equal(await saveSignupPhotos(prisma, member.id, member.token, photos), false);
    await db.query('UPDATE "AuthSession" SET "expiresAt" = NOW() + interval \'10 minutes\' WHERE "userId" = $1', [member.id]);
    await db.query('ALTER TABLE "SignupPhotoPair" ADD CONSTRAINT test_photo_failure CHECK (false)');
    try {
      await assert.rejects(saveSignupPhotos(prisma, member.id, member.token, photos));
      assert.equal((await prisma.photoOnboarding.findUniqueOrThrow({ where })).completedAt, null);
    } finally {
      await db.query('ALTER TABLE "SignupPhotoPair" DROP CONSTRAINT test_photo_failure');
    }
    assert.equal(await saveSignupPhotos(prisma, member.id, member.token, photos), true);
    const row = await saved();
    assert.equal(row.consentVersion, consent);
    assert.ok((await prisma.photoOnboarding.findUniqueOrThrow({ where })).completedAt);
    assert.equal(await saveSignupPhotos(prisma, member.id, member.token, photos), true);
    const swapped = { idPhoto: photos.selfie, selfie: photos.idPhoto };
    assert.equal(await saveSignupPhotos(prisma, member.id, member.token, swapped), false);
    assert.equal(await prisma.signupPhotoPair.count(), 1);
    assert.ok(Buffer.from(row.ciphertext).equals((await saved()).ciphertext));
    const user = await prisma.user.findUniqueOrThrow({ where: { id: member.id } });
    assert.equal(user.identityVerified, false);
    assert.equal(user.verificationStatus, "UNVERIFIED");
    assert.ok(!("ciphertext" in user));
  });

  await t.test("ciphertext authenticates the subject, consent and encrypted bytes", async () => {
    const row = await saved();
    const pair = openSignupPhotos(row);
    for (const key of ["idPhoto", "selfie"] as const) {
      assert.ok(!Buffer.from(row.ciphertext).includes(photos[key]));
      assert.ok(pair[key].equals(photos[key]));
    }
    assert.throws(() => openSignupPhotos({ ...row, userId: other.id }));
    assert.throws(() => openSignupPhotos({ ...row, consentedAt: new Date(0) }));
    assert.throws(() => openSignupPhotos({ ...row, consentVersion: "changed" }));
    const damaged = Buffer.from(row.ciphertext);
    damaged[damaged.length - 1] ^= 1;
    assert.throws(() => openSignupPhotos({ ...row, ciphertext: damaged }));
  });

  const review = "/api/admin/users/" + member.id + "/signup-photos";
  const viewer = { viewerId: admin.id };
  const logWhere = { action: "SIGNUP_PHOTOS_VIEWED", targetType: "USER", targetId: member.id };
  await t.test("only a current admin can open another account’s photos and the server records each view", async () => {
    assert.equal((await post(review, "", viewer)).status, 401);
    assert.equal((await post(review, other.cookie, { viewerId: other.id })).status, 403);
    assert.equal((await post(review, admin.cookie, { viewerId: other.id })).status, 403);
    assert.equal((await post(review, admin.cookie, {})).status, 400);
    assert.equal((await post(review, admin.cookie, { ...viewer, purpose: "ACCOUNT_SECURITY" })).status, 400);
    assert.equal((await post(review, admin.cookie, viewer, "https://elsewhere.example")).status, 403);
    assert.equal((await post("/api/admin/users/" + admin.id + "/signup-photos", admin.cookie, viewer)).status, 403);
    assert.equal((await post("/api/admin/users/" + other.id + "/signup-photos", admin.cookie, viewer)).status, 404);
    await prisma.user.update({ where: { id: admin.id }, data: { accountStatus: "SUSPENDED" } });
    try {
      assert.equal((await post(review, admin.cookie, viewer)).status, 403);
    } finally {
      await prisma.user.update({ where: { id: admin.id }, data: { accountStatus: "ACTIVE" } });
    }
    assert.equal(await prisma.adminAuditLog.count({ where: logWhere }), 0);
    const response = await post(review, admin.cookie, viewer);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    const fields = await response.formData();
    assert.equal(fields.get("consentedAt"), (await saved()).consentedAt.toISOString());
    for (const name of ["idPhoto", "selfie"] as const) {
      const file = fields.get(name);
      assert.ok(file instanceof File && file.type === "image/jpeg");
      assert.ok(Buffer.from(await file.arrayBuffer()).equals(photos[name]));
    }
    assert.deepEqual(await prisma.adminAuditLog.findMany({
      where: logWhere, select: { adminId: true, reason: true, previousState: true, newState: true },
    }), [{ adminId: admin.id, reason: "SIGNUP_PHOTO_REVIEW", previousState: {}, newState: {} }]);
  });

  if (process.env.MRT_BROWSER_PATH) await t.test("one click reveals signup photos without preloading or asking for a purpose", async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.context().addCookies([{ url: origin, name: "p2p_session", value: admin.token, httpOnly: true }]);
      let reads = 0;
      page.on("request", request => { if (request.url() === origin + review) reads++; });
      await page.goto(origin + "/admin/users/" + member.id);
      const view = page.getByRole("button", { name: "View signup photos" });
      await expect(view).toBeEnabled();
      await expect(page.getByLabel("Review purpose")).toHaveCount(0);
      const id = page.getByAltText("Submitted identification document");
      const selfie = page.getByAltText("Member holding their ID");
      await expect(id.or(selfie)).toHaveCount(0);
      assert.equal(reads, 0);
      await view.click();
      for (const photo of [id, selfie]) {
        await expect(photo).toBeVisible();
        await expect(photo).toHaveJSProperty("naturalWidth", 800);
      }
      await page.getByRole("button", { name: "Hide photos" }).click();
      await expect(id.or(selfie)).toHaveCount(0);
      await expect(view).toBeEnabled();
      assert.equal(reads, 1);
      assert.equal(await prisma.adminAuditLog.count({ where: { ...logWhere, adminId: admin.id, reason: "SIGNUP_PHOTO_REVIEW" } }), 2);
    } finally {
      await browser.close();
    }
  });

  await t.test("audit failure returns no image, and deleting the subject removes the pair", async () => {
    const priorViews = await prisma.adminAuditLog.count({ where: logWhere });
    await db.query('ALTER TABLE "AdminAuditLog" ADD CONSTRAINT test_audit_failure CHECK (false) NOT VALID');
    try {
      const denied = await post(review, admin.cookie, viewer);
      assert.equal(denied.status, 500);
      assert.match(denied.headers.get("content-type") ?? "", /application\/json/);
      const bytes = Buffer.from(await denied.arrayBuffer());
      assert.ok(!bytes.includes(photos.idPhoto) && !bytes.includes(photos.selfie));
    } finally {
      await db.query('ALTER TABLE "AdminAuditLog" DROP CONSTRAINT test_audit_failure');
    }
    const logs = readFileSync(logPath);
    for (const data of [secret, member.token, admin.token, photos.idPhoto, photos.selfie]) {
      assert.ok(!logs.includes(data));
    }
    await prisma.user.delete({ where: { id: member.id } });
    assert.equal(await prisma.signupPhotoPair.count({ where }), 0);
    assert.equal((await post(review, admin.cookie, viewer)).status, 404);
    assert.equal(await prisma.adminAuditLog.count({ where: logWhere }), priorViews);
  });

  for (const subject of ["a", "b"] as const) {
    await t.test("multipart comparison rejects a different face then encrypts the matching pair for " + subject, async () => {
      const actor = await account();
      const where = { userId: actor.id };
      const step = photoSessionStep(actor.id, actor.token);
      const { idPhoto, selfie, mismatch } = await syntheticFrames(subject);
      const submit = (face: Buffer) => {
        const fields = captureForm(step, { idPhoto, selfie: face });
        fields.set("consent", consent);
        return post(onboarding, actor.cookie, fields);
      };
      assert.equal((await submit(mismatch)).status, 422);
      assert.equal(await prisma.signupPhotoPair.count({ where }), 0);
      assert.equal((await prisma.photoOnboarding.findUniqueOrThrow({ where })).completedAt, null);

      assert.equal((await submit(selfie)).status, 204);
      const row = await prisma.signupPhotoPair.findUniqueOrThrow({ where });
      assert.equal(row.userId, actor.id);
      assert.equal(row.consentVersion, consent);
      assert.ok((await prisma.photoOnboarding.findUniqueOrThrow({ where })).completedAt);
      const pair = openSignupPhotos(row);
      const submitted = { idPhoto, selfie };
      for (const name of ["idPhoto", "selfie"] as const) {
        const cleaned = await sharp(submitted[name]).jpeg({ quality: 94 }).toBuffer();
        assert.ok(!Buffer.from(row.ciphertext).includes(cleaned));
        assert.ok(pair[name].equals(cleaned));
      }
    });
  }

  const register = "/api/auth/register";
  const registrationConsent = "signup-required-v1";
  await t.test("registration commits a matched encrypted pair, account and session together", async () => {
    const { idPhoto, selfie, mismatch } = await syntheticFrames("a");
    const details = { name: "Synthetic signup", email: randomUUID() + "@example.test", password: randomUUID() };
    const form = (face = selfie) => {
      const data = captureForm("", { idPhoto, selfie: face });
      data.delete("step");
      for (const [key, value] of Object.entries(details)) data.set(key, value);
      data.set("consent", registrationConsent);
      return data;
    };
    const byEmail = { email: details.email };
    const noAccount = async (response: Response) => {
      assert.ok(!response.headers.has("set-cookie"));
      assert.equal(await prisma.user.count({ where: byEmail }), 0);
    };
    const missingConsent = form();
    missingConsent.delete("consent");
    const oldConsent = form();
    oldConsent.set("consent", consent);
    const missingPhoto = form();
    missingPhoto.delete("selfie");
    for (const input of [details, missingConsent, oldConsent, missingPhoto]) {
      const denied = await post(register, "", input);
      rejected(denied);
      await noAccount(denied);
    }
    const foreign = await post(register, "", form(), "https://elsewhere.example");
    assert.equal(foreign.status, 403);
    await noAccount(foreign);
    const different = await post(register, "", form(mismatch));
    assert.equal(different.status, 422);
    await noAccount(different);

    // Fail only new inserts on this disposable database, leaving existing pairs intact.
    await db.query('ALTER TABLE "SignupPhotoPair" ADD CONSTRAINT test_signup_rollback CHECK (false) NOT VALID');
    try {
      const failed = await post(register, "", form());
      assert.ok(failed.status >= 500);
      await noAccount(failed);
    } finally {
      await db.query('ALTER TABLE "SignupPhotoPair" DROP CONSTRAINT test_signup_rollback');
    }
    const response = await post(register, "", form());
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie?.startsWith("p2p_session="));
    const me = await fetch(origin + "/api/auth/me", { headers: { Cookie: cookie! } });
    assert.equal(me.status, 200);
    const user = await prisma.user.findUniqueOrThrow({
      where: byEmail, select: { id: true, role: true, accountStatus: true, identityVerified: true, verificationStatus: true },
    });
    assert.deepEqual(user, { id: (await me.json()).user.id, role: "USER", accountStatus: "ACTIVE",
      identityVerified: false, verificationStatus: "UNVERIFIED" });
    const where = { userId: user.id };
    assert.ok((await prisma.photoOnboarding.findUniqueOrThrow({ where })).completedAt);
    const row = await prisma.signupPhotoPair.findUniqueOrThrow({ where });
    assert.equal(row.consentVersion, registrationConsent);
    assert.throws(() => openSignupPhotos({ ...row, consentVersion: consent }));
    const reviewed = await post("/api/admin/users/" + user.id + "/signup-photos", admin.cookie, viewer);
    assert.equal(reviewed.status, 200);
    const fields = await reviewed.formData();
    const pair = openSignupPhotos(row);
    const logs = readFileSync(logPath);
    assert.ok(!logs.includes(details.password));
    for (const key of ["idPhoto", "selfie"] as const) {
      const input = { idPhoto, selfie }[key];
      const cleaned = await sharp(input).jpeg({ quality: 94 }).toBuffer();
      assert.ok(pair[key].equals(cleaned) && !Buffer.from(row.ciphertext).includes(cleaned));
      assert.ok(Buffer.from(await (fields.get(key) as Blob).arrayBuffer()).equals(cleaned));
      assert.ok(!logs.includes(input) && !logs.includes(cleaned));
    }
    const replay = await post(register, "", form());
    assert.equal(replay.status, 409);
    assert.ok(!replay.headers.has("set-cookie"));
    assert.equal(await prisma.user.count({ where: byEmail }), 1);
    assert.equal(await prisma.authSession.count({ where }), 1);
  });

  if (process.env.MRT_BROWSER_PATH) await t.test("mobile signup requires consent before capture and saves without a second prompt", async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const email = randomUUID() + "@example.test";
      let submissions = 0;
      page.on("request", req => {
        if (req.method() === "POST" && req.url() === origin + register) submissions++;
      });
      await page.goto(origin + "/register");
      await installSyntheticCamera(page);
      const form = page.locator('form[data-auth-ready="true"]');
      const panel = page.getByTestId("face-comparison");
      const button = (name: string) => panel.getByRole("button", { name, exact: true });
      await expect(form).toContainText(/save your ID photo and selfie for safety/i);
      await page.screenshot({ path: path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "signup-notice.png"), fullPage: true });
      for (const cancel of [true, false]) {
        await form.getByPlaceholder("Alex Tan").fill("Synthetic member");
        await form.getByPlaceholder("you@example.com").fill(email);
        await form.locator('[type="password"]').fill(randomUUID());
        await form.getByRole("button", { name: "Continue" }).click();
        await panel.getByLabel("Taiwan National ID").check();
        await expect(panel.getByRole("checkbox")).toHaveCount(1);
        const agree = panel.getByLabel(/I agree to camera/);
        await expect(agree).not.toBeChecked();
        await expect(button("Open camera")).toBeDisabled();
        if (cancel) {
          await panel.screenshot({ path: path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "signup-consent.png") });
          await button("Back to account details").click();
          await expect(form).toBeVisible();
          assert.equal(submissions, 0);
          assert.equal(await prisma.user.count({ where: { email } }), 0);
        }
      }
      await panel.getByLabel(/I agree to camera/).check();
      await paintCameraFrame(page, "national", "a-front");
      await button("Open camera").click();
      await button("Open selfie camera").waitFor({ timeout: 30_000 });
      await paintCameraFrame(page, "national", "a-front", "a-selfie");
      await button("Open selfie camera").click();
      const challenge = panel.locator("[data-direction]");
      await challenge.waitFor({ timeout: 30_000 });
      const left = await challenge.getAttribute("data-direction") === "left";
      await paintCameraFrame(page, "national", "a-front", left ? "a-left" : "a-right");
      const create = button("Compare and create account");
      await create.waitFor({ timeout: 30_000 });
      await expect(panel.getByRole("checkbox")).toHaveCount(0);
      await expect.poll(() => retainedCaptures(page)).toEqual({ liveTracks: 0, imageUrls: 0 });
      assert.equal(submissions, 0);
      assert.equal(await prisma.user.count({ where: { email } }), 0);
      await create.click();
      await page.waitForURL(origin + "/dashboard", { timeout: 60_000 });
      await expect(panel).toHaveCount(0);
      assert.equal(submissions, 1);
      const me = await page.request.get(origin + "/api/auth/me");
      assert.equal(me.status(), 200);
      const { id } = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
      assert.equal((await me.json()).user.id, id);
      assert.equal(await prisma.signupPhotoPair.count({ where: { userId: id, consentVersion: registrationConsent } }), 1);
    } finally {
      await browser.close();
    }
  });

  function rejected({ status }: Response) {
    assert.ok(status >= 400 && status < 500 && status !== 429, `Expected a validation or access error, got ${status}`);
  }

  await t.test("a voluntary photo step cannot complete or bypass pending first sign-in", async () => {
    const actor = await account();
    const where = { userId: actor.id };
    const step = accountPhotoStep(actor.id, actor.token);
    const fields = captureForm(step, await syntheticFrames("a"));
    fields.set("consent", consent);
    rejected(await post(onboarding, actor.cookie, { step }));
    rejected(await post(onboarding, actor.cookie, fields));
    assert.equal((await prisma.photoOnboarding.findUniqueOrThrow({ where })).completedAt, null);
    assert.equal(await prisma.signupPhotoPair.count({ where }), 0);
  });

  await t.test("account uploads recheck live access and serialize concurrent first saves", async () => {
    const actor = await account("USER", false);
    const step = accountPhotoStep(actor.id, actor.token);
    const save = (pair = photos) => saveSignupPhotos(prisma, actor.id, actor.token, pair, step);
    await prisma.user.update({ where: { id: actor.id }, data: { accountStatus: "SUSPENDED" } });
    assert.equal(await save(), false);
    await prisma.user.update({ where: { id: actor.id }, data: { accountStatus: "ACTIVE" } });
    const swapped = { idPhoto: photos.selfie, selfie: photos.idPhoto };
    const results = await Promise.all([save(), save(swapped)]);
    assert.equal(results.filter(Boolean).length, 1);
    const winner = results[0] ? photos : swapped;
    assert.equal(await save(winner), true);
    await prisma.authSession.deleteMany({ where: { userId: actor.id } });
    assert.equal(await save(winner), false);
    assert.equal(await prisma.signupPhotoPair.count({ where: { userId: actor.id } }), 1);
  });

  for (const enrolled of [false, true]) {
    await t.test("existing member can opt in after " + (enrolled ? "device-only completion" : "legacy signup"), async () => {
      const actor = await account("USER", enrolled);
      const where = { userId: actor.id };
      const initialStep = photoSessionStep(actor.id, actor.token);
      // This member completed the old device-only flow before storage became mandatory.
      if (enrolled) await prisma.photoOnboarding.update({ where, data: { completedAt: new Date() } });
      const accountState = () => prisma.user.findUniqueOrThrow({
        where: { id: actor.id },
        select: { id: true, trustScore: true, verificationStatus: true, identityVerified: true, photoOnboarding: true },
      });
      const original = await accountState();
      const accountPage = async () => {
        const result = await fetch(origin + "/account/verification", { headers: { Cookie: actor.cookie }, redirect: "error" });
        assert.equal(result.status, 200);
        return result.text();
      };
      assert.ok((await accountPage()).includes("Redo face comparison"));
      const step = accountPhotoStep(actor.id, actor.token);
      const frames = await syntheticFrames("a");
      const submit = (proof: string, capture = frames, optIn = true) => {
        const form = captureForm(proof, capture);
        if (optIn) form.set("consent", consent);
        return post(onboarding, actor.cookie, form);
      };
      rejected(await submit(step, frames, false));
      rejected(await submit(initialStep));
      rejected(await submit(accountPhotoStep(actor.id, other.token)));
      rejected(await submit(accountPhotoStep(other.id, actor.token)));
      rejected(await submit(accountPhotoStep(actor.id, actor.token, Date.now() - 31 * 60_000)));
      rejected(await submit(accountPhotoStep(actor.id, actor.token, Date.now() + 60_000)));
      rejected(await submit(step.slice(0, -1) + (step.endsWith("a") ? "b" : "a")));
      assert.equal((await submit(step, { ...frames, selfie: frames.mismatch })).status, 422);
      assert.equal(await prisma.signupPhotoPair.count({ where }), 0);
      assert.deepEqual(await accountState(), original);

      assert.equal((await submit(step)).status, 204);
      const first = await prisma.signupPhotoPair.findUniqueOrThrow({ where });
      assert.equal(first.consentVersion, consent);
      assert.ok((await accountPage()).includes("ID and selfie saved"));
      rejected(await submit(accountPhotoStep(actor.id, actor.token), await syntheticFrames("b")));
      const retained = await prisma.signupPhotoPair.findUniqueOrThrow({ where });
      assert.ok(Buffer.from(first.ciphertext).equals(retained.ciphertext));
      assert.deepEqual(await accountState(), original);

      const reviewed = await post("/api/admin/users/" + actor.id + "/signup-photos", admin.cookie, viewer);
      assert.equal(reviewed.status, 200);
      const fields = await reviewed.formData();
      assert.equal(fields.get("consentedAt"), first.consentedAt.toISOString());
      for (const name of ["idPhoto", "selfie"] as const) {
        const cleaned = await sharp(frames[name]).jpeg({ quality: 94 }).toBuffer();
        assert.ok(!Buffer.from(first.ciphertext).includes(cleaned));
        const file = fields.get(name);
        assert.ok(file instanceof File && Buffer.from(await file.arrayBuffer()).equals(cleaned));
      }
    });
  }

  if (process.env.MRT_BROWSER_PATH) await t.test("mobile redo saves a dim VGA capture only after fresh consent", async () => {
    const actor = await account("USER", false);
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await page.context().addCookies([{ url: origin, name: "p2p_session", value: actor.token, httpOnly: true }]);
      let uploads = 0;
      page.on("request", req => {
        if (req.url() === origin + onboarding && req.method() === "POST") uploads++;
      });
      await page.goto(origin + "/account/verification");
      const panel = page.getByTestId("face-comparison");
      const button = (name: string) => panel.getByRole("button", { name, exact: true });
      await installSyntheticCamera(page);
      await expect(button("Redo face comparison")).toBeVisible();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await panel.screenshot({ path: path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "redo-mobile.png") });
      for (const action of ["decline", "save", "compareAgain"] as const) {
        const optIn = action === "save";
        const saved = action !== "decline";
        await page.evaluate(enabled => { window.portraitTestCamera.dimVga = enabled; }, optIn);
        await button(action === "compareAgain" ? "Compare on this device only" : "Redo face comparison").click();
        await panel.getByLabel("Taiwan National ID").check();
        await panel.getByLabel(/I agree to camera/).check();
        const consent = panel.getByLabel(/I agree to upload/);
        if (action === "compareAgain") {
          await expect(consent).toHaveCount(0);
        } else {
          await expect(consent).not.toBeChecked();
          if (optIn) await consent.check();
        }
        await paintCameraFrame(page, "national", "a-front");
        await button("Open camera").click();
        await expect(panel.locator("video")).toHaveJSProperty("videoWidth", optIn ? 640 : 800);
        await button("Open selfie camera").waitFor({ timeout: 30_000 });
        await paintCameraFrame(page, "national", "a-front", "a-selfie");
        await button("Open selfie camera").click();
        await expect(panel.locator("video")).toHaveJSProperty("videoHeight", optIn ? 480 : 600);
        const challenge = panel.locator("[data-direction]");
        await challenge.waitFor({ timeout: 30_000 });
        const left = await challenge.getAttribute("data-direction") === "left";
        await paintCameraFrame(page, "national", "a-front", left ? "a-left" : "a-right");
        const compare = button(optIn ? "Compare and save if matched" : "Compare faces");
        await compare.waitFor({ timeout: 30_000 });
        await expect(consent).toHaveCount(0);
        await compare.click();
        const result = action === "compareAgain" ? "cleared from this tab" : optIn ? "encrypted and saved" : "on this device";
        await expect(panel.getByRole("status")).toContainText(result, { timeout: 40_000 });
        await expect.poll(() => retainedCaptures(page)).toEqual({ liveTracks: 0, imageUrls: 0 });
        assert.equal(uploads, Number(saved));
        assert.equal(await prisma.signupPhotoPair.count({ where: { userId: actor.id } }), Number(saved));
      }
      await page.reload();
      await expect(panel.getByText("ID and selfie saved")).toBeVisible();
      await expect(button("Redo face comparison")).toHaveCount(0);
      await expect(button("Compare on this device only")).toBeVisible();
    } finally {
      await browser.close();
    }
  });
});
