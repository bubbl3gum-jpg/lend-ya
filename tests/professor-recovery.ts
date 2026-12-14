import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { BrowserContext, Page } from "playwright";
import { prisma } from "../lib/prisma";
import { recoveryConfirmation } from "../lib/password-recovery";
import { readEmailConfig } from "../lib/email/config";
import { connectTestDatabase } from "./support/test-database";
import { verifyApplicationDatabase } from "./support/application-database";
import { launchBrowser } from "./support/browser";

let stage = "owned workspace";
async function main() {
  const config = readEmailConfig();
  assert.ok(config?.mode === "local-inbox" && config.workspace && config.testRecipient);
  const baseURL = process.env.TEST_BASE_URL!;
  assert.equal(config.origin, baseURL);
  const email = config.testRecipient;
  const original = randomBytes(16).toString("hex");
  const next = randomBytes(16).toString("hex");
  const inbox = path.resolve(".test-artifacts", config.workspace.runId, "inbox");
  const savedFiles: string[] = [];
  const checks: string[] = [];
  const logs: string[] = [];
  const db = await connectTestDatabase();
  const browser = await launchBrowser().catch(async () => { await db.end(); throw new Error("Browser unavailable"); });
  const actor = await browser.newContext({ baseURL });
  const device = await browser.newContext({ baseURL });
  const guest = await browser.newContext({ baseURL });
  for (const context of [actor, device, guest]) context.setDefaultTimeout(15_000);
  const resetPage = await guest.newPage();
  const workerArgs = ["node_modules/tsx/dist/cli.mjs", "scripts/email-worker.ts", "--once"];
  async function tick() {
    const result = await promisify(execFile)(process.execPath, workerArgs, { env: process.env });
    logs.push(result.stdout, result.stderr);
    assert.match(result.stdout, /Local recovery inbox worker started/);
  }
  async function signIn(page: Page, password: string, expected: number) {
    await page.goto("/login");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    const response = page.waitForResponse(r => r.url().endsWith("/api/auth/login") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    assert.equal((await response).status(), expected);
    if (expected === 200) await page.waitForURL("**/dashboard");
  }
  async function requestReset(address = email) {
    await resetPage.goto("/login");
    await resetPage.getByRole("link", { name: "Forgot your password?" }).click();
    await resetPage.waitForURL("**/forgot-password");
    const form = resetPage.locator('form[data-recovery-ready="true"]');
    const initial = await resetPage.locator(".recovery-sheet").innerText();
    assert.match(initial, /Isolated test inbox only/);
    assert.ok(!initial.includes(email));
    assert.match(await form.locator(".auth-form-intro").innerText(), /email you use to sign in/);
    await form.getByLabel("Email address").fill(address);
    const pending = resetPage.waitForResponse(r => r.url().endsWith("/api/auth/forgot-password"));
    await resetPage.getByRole("button", { name: "Request recovery email" }).click();
    const response = await pending;
    assert.equal(response.status(), 202);
    stage = "browser recovery acknowledgment";
    await resetPage.getByRole("heading", { name: "Check your inbox" }).waitFor();
    const sheet = resetPage.locator(".recovery-sheet");
    assert.match(await sheet.innerText(), /No external email will be sent/);
    assert.ok(!(await sheet.innerText()).includes(email));
    assert.doesNotMatch(await sheet.innerText(), /Finder|demo folder|#token=/);
    assert.equal(await sheet.getByRole("link", { name: /inbox/i }).count(), 0);
    console.log("Browser confirmed receipt of the recovery request.");
  }
  async function readInbox(kind: "RECOVERY" | "PASSWORD_CHANGED") {
    const job = await prisma.emailOutbox.findFirstOrThrow({ where: { kind, status: "PENDING" }, orderBy: { createdAt: "desc" } });
    assert.ok(job.encryptedPayload && !job.encryptedPayload.includes(email));
    await tick();
    const receipt = await prisma.emailOutbox.findUniqueOrThrow({ where: { id: job.id } });
    assert.equal(receipt.status, "ACCEPTED");
    assert.equal(receipt.encryptedPayload, null);
    const filename = path.join(inbox, job.id + ".txt");
    savedFiles.push(filename);
    assert.equal((await stat(filename)).mode & 0o777, 0o600);
    const body = await readFile(filename, "utf8");
    assert.ok(body.includes("To: " + email));
    return body;
  }
  async function deliveredLink() {
    const mail = await readInbox("RECOVERY");
    const link = mail.split("\n").find(line => line.startsWith(baseURL + "/reset-password#token="));
    assert.ok(link);
    assert.equal(new URL(link).search, "");
    return link;
  }
  async function openAndSubmit(link: string, result: "success" | "invalid", password = next) {
    await resetPage.goto(link);
    await resetPage.locator('[data-reset-state="form"]').waitFor();
    assert.equal(new URL(resetPage.url()).hash, "");
    await resetPage.getByLabel("New password", { exact: true }).fill(password);
    await resetPage.getByLabel("Confirm new password", { exact: true }).fill(password);
    await resetPage.getByRole("button", { name: "Update password" }).click();
    await resetPage.locator('[data-reset-state="' + result + '"]').waitFor();
  }
  async function identity(context: BrowserContext, status: number) {
    const response = await context.request.get("/api/auth/me");
    assert.equal(response.status(), status);
    if (status === 200) assert.equal((await response.json()).user.email, email);
  }
  const emailHash = createHash("sha256").update("email:" + email).digest("hex");
  try {
    await verifyApplicationDatabase(browser, prisma, baseURL, config.workspace.runId);
    stage = "migration and worker startup";
    for (const migration of ["20261109090000_password_recovery", "20261109100000_recovery_email_outbox"]) {
      assert.equal((await db.query('SELECT count(*)::int n FROM "_prisma_migrations" WHERE migration_name=$1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL', [migration])).rows[0].n, 1);
    }
    const wrongMarker = await promisify(execFile)(process.execPath, workerArgs, {
      env: { ...process.env, MRT_TEST_RUN_ID: "0".repeat(24) }
    }).then(() => false, () => true);
    assert.equal(wrongMarker, true);
    await tick();
    checks.push("Both migrations deployed. Real worker starts on its marked DB and rejects another run ID.");
    // Compile each interactive entry point before measuring browser controls.
    // Several isolated Next developers can share this machine during acceptance.
    stage = "application route readiness";
    for (const route of ["/register", "/login", "/forgot-password", "/reset-password", "/dashboard"]) {
      stage = "cold server route " + route;
      assert.equal((await guest.request.get(route, { timeout: 120_000 })).status(), 200);
    }
    stage = "local guidance ownership check";
    const { database, runId } = config.workspace;
    assert.match(database, /^hustlen_test_[a-z0-9_]+$/);
    assert.match(runId, /^[a-f0-9]{24}$/);
    try {
      await db.query(`COMMENT ON DATABASE "${database}" IS 'wrong-recovery-workspace'`);
      const page = await guest.request.get("/forgot-password");
      assert.equal(page.status(), 200);
      const markup = await page.text();
      assert.ok(markup.includes("Password reset email is unavailable"));
      assert.ok(!markup.includes("Isolated test inbox") && !markup.includes("Request recovery email"));
      assert.ok(!markup.includes(email), "Unverified workspace exposed the synthetic inbox recipient");
    } finally {
      await db.query(`COMMENT ON DATABASE "${database}" IS 'hustlen-mrt-test:${runId}'`);
    }
    checks.push("The unverified workspace omitted all local-inbox guidance.");
    stage = "saved recovery appearance";
    const painted = async (route: string, preference: "light" | "dark" | "system", system: "light" | "dark") => {
      await guest.addCookies([{ name: "hustlen_appearance", value: preference, url: baseURL }]);
      await resetPage.emulateMedia({ colorScheme: system });
      await resetPage.goto(route);
      return resetPage.locator(".recovery-sheet").evaluate(element => {
        const sheet = getComputedStyle(element);
        return { scheme: sheet.colorScheme, surface: sheet.backgroundColor, ink: sheet.color };
      });
    };
    for (const route of ["/forgot-password", "/reset-password"]) {
      const light = await painted(route, "light", "dark");
      const dark = await painted(route, "dark", "light");
      assert.equal(light.scheme, "light"); assert.equal(dark.scheme, "dark");
      assert.notEqual(light.surface, dark.surface); assert.notEqual(light.ink, dark.ink);
      assert.deepEqual(await painted(route, "system", "dark"), dark);
      assert.deepEqual(await painted(route, "system", "light"), light);
    }
    checks.push("Both recovery pages paint saved light/dark preferences and follow the system appearance.");
    stage = "browser registration and second device sign-in";
    const signup = await actor.newPage();
    await signup.goto("/register");
    await signup.getByLabel("Full name").fill("Professor demo renter");
    await signup.getByLabel("Email address").fill(email);
    await signup.getByLabel("Password", { exact: true }).fill(original);
    await signup.getByRole("button", { name: "Create account" }).click();
    await signup.waitForURL("**/dashboard");
    const devicePage = await device.newPage();
    await signIn(devicePage, original, 200);
    await Promise.all([identity(actor, 200), identity(device, 200)]);
    const account = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(account.role, "USER");
    checks.push("Registered and signed in through the ordinary UI with two independent sessions.");
    stage = "neutral request and fresh local delivery";
    await tick();
    await requestReset("unknown-professor@example.test");
    const neutralLocalStatus = await resetPage.getByRole("status").innerText();
    await requestReset();
    assert.equal(await resetPage.getByRole("status").innerText(), neutralLocalStatus);
    stage = "neutral acknowledgment comparison";
    const acknowledgement = { message: recoveryConfirmation };
    for (const address of ["unknown-professor@example.test", email]) {
      const response = await guest.request.post("/api/auth/forgot-password", { data: { email: address } });
      assert.equal(response.status(), 202);
      assert.deepEqual(await response.json(), acknowledgement);
    }
    assert.equal(await prisma.emailOutbox.count({ where: { kind: "RECOVERY" } }), 1);
    // Direct grants exist only inside this verified disposable test.
    for (const role of ["ADMIN", "reviewer", "staff"] as const) {
      const address = role.toLowerCase() + "-fixture@example.test";
      const restricted = await prisma.user.create({ data: {
        email: address, name: "Restricted recovery fixture", passwordHash: "no-login-credential", role: role === "ADMIN" ? "ADMIN" : "USER",
        ...(role === "reviewer" ? { chatReviewer: { create: {} } } : {})
      } });
      if (role === "staff") {
        const person = await prisma.staffPerson.create({ data: {} });
        await prisma.staffAccountAssociation.create({ data: {
          userId: restricted.id, personId: person.id, state: "PENDING", provenanceRef: randomUUID(),
        } });
      }
      const response = await guest.request.post("/api/auth/forgot-password", { data: { email: address } });
      assert.equal(response.status(), 202);
      assert.deepEqual(await response.json(), acknowledgement);
      assert.equal(await prisma.passwordRecovery.count({ where: { userId: restricted.id } }), 0);
    }
    stage = "reading delivered test email";
    const first = await deliveredLink();
    console.log("Private test inbox accepted a recovery message.");
    checks.push("Known, unknown, throttled and privileged requests acknowledge identically. A real queued test email contains the application’s fragment-only link.");
    stage = "redemption and session revocation";
    await openAndSubmit(first, "success");
    console.log("Browser confirmed the password reset.");
    await Promise.all([identity(actor, 401), identity(device, 401)]);
    assert.equal(await prisma.authSession.count({ where: { userId: account.id } }), 0);
    assert.match(await readInbox("PASSWORD_CHANGED"), /Your Hustlen' password was changed/);
    await signIn(devicePage, original, 401);
    await signIn(devicePage, next, 200);
    await identity(device, 200);
    await openAndSubmit(first, "invalid");
    checks.push("Opening and submitting the inbox link changed the password, generated the change notice, revoked both old sessions, denied the old password and replay, and allowed fresh sign-in.");
    stage = "expired and elevated-account credentials";
    for (const scenario of ["expired", "elevated"]) {
      await prisma.passwordRecoveryRequest.updateMany({ where: { emailHash }, data: { createdAt: new Date(Date.now() - 65_000) } });
      await tick();
      await requestReset();
      const link = await deliveredLink();
      if (scenario === "expired") await prisma.passwordRecovery.update({ where: { userId: account.id }, data: { expiresAt: new Date(0) } });
      else await prisma.user.update({ where: { id: account.id }, data: { role: "ADMIN" } });
      await openAndSubmit(link, "invalid", original);
      assert.equal(await prisma.authSession.count({ where: { userId: account.id } }), 1);
    }
    checks.push("Expired links and links issued before privilege elevation fail without changing the credential or revoking a valid session.");
    stage = "redacted logs";
    const serverLog = await readFile(path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "server.log"), "utf8");
    const secretMarkers = [original, next, "#token=", new URL(first).hash.slice("#token=".length)];
    assert.ok(secretMarkers.every(secret => ![serverLog, ...logs].some(log => log.includes(secret))));
    checks.push("Private inbox files use mode 0600. Application and worker logs contained none of the tested credentials.");
    await writeFile(path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "professor-recovery.json"), JSON.stringify({ passed: true, checks }, null, 2));
    console.log(checks.join("\n"));
  } finally {
    await Promise.all(savedFiles.map(file => unlink(file)));
    await browser.close();
    await prisma.$disconnect();
    await db.end();
  }
}

main().catch((error: unknown) => {
  // Browser errors may include an inbox URL, credentials or a rendered email.
  const category = error instanceof Error && ["TimeoutError", "AssertionError", "PrismaClientKnownRequestError"].includes(error.name) ? error.name : "Error";
  console.error("Recovery acceptance failed at " + stage + " (" + category + "). Private browser and message details omitted.");
  process.exitCode = 1;
});
