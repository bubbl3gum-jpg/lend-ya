import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { readEmailConfig, recipientAllowed } from "../lib/email/config";
import { emailDeliveryAvailable } from "../lib/email/outbox";
import type { GmailTransport } from "../lib/email/gmail";
import { sendWithResend } from "../lib/email/resend";
import { processNextEmail } from "../lib/email/worker";
import { utcPostgresUrl } from "../lib/postgres-utc";
import { recoveryConfirmation } from "../lib/password-recovery";
import { professorApp } from "./support/professor-app";
import { launchBrowser } from "./support/browser";

test("without email credentials the launcher offers no fake inbox or request form", async t => {
  const { env, base, workspace } = await professorApp(t);
  assert.equal(env.RECOVERY_EMAIL_MODE, "disabled");
  assert.equal(readEmailConfig(env), null);
  const page = await fetch(base + "/forgot-password");
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Password reset email is unavailable/);
  assert.match(html, /npm run mail:setup/);
  assert.doesNotMatch(html, /local demo inbox|demo folder|Request recovery email|bob@example.test/);
  const result = await fetch(base + "/api/auth/forgot-password", {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ email: workspace.email("RENTER") }),
  });
  assert.equal(result.status, 503);
  assert.equal((await workspace.db.query('SELECT count(*)::int AS n FROM "EmailOutbox"')).rows[0].n, 0);
  await assert.rejects(access(path.join(workspace.dir, "inbox")), { code: "ENOENT" });
});

async function mailWorkspace(t: TestContext, settings: NonNullable<Parameters<typeof professorApp>[1]>) {
  const key = "key" in settings ? settings.key : "";
  const { env, base, workspace } = await professorApp(t, settings);
  assert.equal(env.RESEND_API_KEY, "");
  assert.equal(env.RECOVERY_GMAIL_APP_PASSWORD, "");
  assert.throws(() => readEmailConfig(env));
  const worker = {
    ...env, RESEND_API_KEY: key,
    RECOVERY_GMAIL_APP_PASSWORD: "gmailAppPassword" in settings ? settings.gmailAppPassword : "",
  };
  const config = readEmailConfig(worker)!;
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: utcPostgresUrl(workspace.appUrl.toString()) }) });
  const original = process.env;
  process.env = { ...original, ...env };
  t.after(async () => { process.env = original; await db.$disconnect(); });
  const delivered: { from: string; to: string[]; text: string }[] = [];
  const smtp: Parameters<GmailTransport>[0][] = [];
  const transport: GmailTransport = async mail => {
    smtp.push(mail);
    return { accepted: [mail.to], rejected: [] };
  };
  const tick = (current = config) => current.mode === "professor-gmail"
    ? processNextEmail(db, current, undefined, transport)
    : processNextEmail(db, current, (apiKey, id, message) =>
    sendWithResend(apiKey, id, message, async (url, options) => {
      assert.equal(url, "https://api.resend.com/emails");
      assert.ok(new Headers(options?.headers).get("authorization") === "Bearer " + key);
      assert.equal(new Headers(options?.headers).get("idempotency-key"), "hustlen-email/" + id);
      delivered.push(JSON.parse(String(options?.body)));
      return Response.json({ id: randomUUID() });
    }));
  process.env.MRT_TEST_RUN_ID = "0".repeat(24);
  await assert.rejects(tick, /owned professor/);
  process.env.MRT_TEST_RUN_ID = workspace.id;
  assert.equal(await tick(), "idle");

  const browser = await launchBrowser();
  t.after(() => browser.close());
  const context = await browser.newContext({ baseURL: base });
  context.setDefaultTimeout(15_000);
  const api = context.request;
  const requestReset = async (email: string) => {
    const result = await api.post("/api/auth/forgot-password", { data: { email } });
    assert.equal(result.status(), 202);
    return result.json();
  };
  const register = async (email: string, password: string = randomUUID()) => {
    const created = await api.post("/api/auth/register", { data: { name: "Sample", email, password } });
    assert.equal(created.status(), 201);
    const { user } = await created.json();
    assert.equal(user.verificationStatus, "UNVERIFIED");
    return user;
  };
  const resetAndSignIn = async (text: string, userId: number, email: string, password: string) => {
    assert.ok(await db.authSession.count({ where: { userId } }) > 0);
    const link = text.split(/\s+/).find(word => word.startsWith(base + "/reset-password#token="));
    assert.ok(link && !link.includes("?"));
    const updated = randomUUID();
    const reset = () => api.post("/api/auth/reset-password", { data: {
      token: new URLSearchParams(new URL(link).hash.slice(1)).get("token"),
      password: updated, confirmPassword: updated,
    } });
    assert.equal((await reset()).status(), 200);
    assert.equal((await reset()).status(), 400);
    assert.equal(await db.authSession.count({ where: { userId } }), 0);
    assert.equal((await api.post("/api/auth/login", { data: { email, password } })).status(), 401);
    assert.equal((await api.post("/api/auth/login", { data: { email, password: updated } })).status(), 200);
  };
  return { config, worker, db, workspace, tick, delivered, smtp, api, context, requestReset, register, resetAndSignIn };
}

test("professor Resend path isolates recipients and credentials, rotates passwords and rejects replay", async t => {
  const key = "re_" + randomUUID();
  const { config, worker, db, workspace, tick, delivered, context, requestReset, register, resetAndSignIn } =
    await mailWorkspace(t, { key, from: "sender@fictional.demo" });
  assert.equal(config.mode, "professor-resend");
  for (const override of [{ NODE_ENV: "production" }, { RECOVERY_EMAIL_FROM: "onboarding@resend.dev" },
    { PROFESSOR_DEMO_ORIGIN: "" }, { RECOVERY_APP_ORIGIN: "https://foreign.invalid" }])
    assert.throws(() => readEmailConfig({ ...worker, ...override }));
  for (const address of ["someone@example.com", "a@local.invalid", "alice@example.test", workspace.email("RENTER")])
    assert.equal(recipientAllowed(config, address), false);
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await page.waitForURL("**/forgot-password");
  await page.locator('form[data-recovery-ready="true"]').waitFor();
  const markup = await page.content();
  assert.match(markup, /Open the reset link on this computer/);
  assert.doesNotMatch(markup, /demo folder|test inbox|local demo inbox|bob@example.test/);
  assert.ok(!markup.includes(key));
  assert.equal(await tick(), "idle");
  assert.equal(await emailDeliveryAvailable(db, config), true);
  assert.equal(await emailDeliveryAvailable(db, { ...config, from: "other@fictional.demo" }), false);
  const generic = await requestReset(workspace.email("ADMIN"));
  assert.deepEqual(await requestReset("missing@fictional.demo"), generic);
  assert.deepEqual(await requestReset(workspace.email("RENTER")), generic);
  assert.equal(await tick(), "idle");
  assert.equal(await db.passwordRecovery.count(), 0);
  assert.equal(await db.emailOutbox.count(), 0);
  const accounts = ["one@fictional.demo", "two@fictional.demo"];
  for (const email of accounts) {
    const password = randomUUID();
    const user = await register(email, password);
    if (email === accounts[0]) {
      await page.getByLabel("Email address").fill(email);
      const ack = page.waitForResponse(r => r.url().endsWith("/api/auth/forgot-password"));
      await page.getByRole("button", { name: "Request recovery email" }).click();
      const response = await ack;
      assert.equal(response.status(), 202);
      await page.getByRole("heading", { name: "Check your inbox" }).waitFor();
      assert.deepEqual(await response.json(), generic);
      assert.doesNotMatch(await page.locator(".recovery-sheet").innerText(), /local demo inbox|demo folder|#token=/);
    } else {
      assert.deepEqual(await requestReset("  " + email.toUpperCase() + " "), generic);
    }
    assert.equal(await db.passwordRecovery.count({ where: { userId: user.id } }), 1);
    assert.deepEqual(await requestReset(email), generic);
    assert.equal(await tick(), "accepted");
    const message = delivered.at(-1)!;
    assert.deepEqual(message.to, [email]);
    await resetAndSignIn(message.text, user.id, email, password);
    assert.equal(await tick(), "accepted");
    assert.deepEqual(delivered.at(-1)?.to, [email]);
    assert.equal(await tick(), "idle");
  }
  await assert.rejects(access(path.join(workspace.dir, "inbox")), { code: "ENOENT" });
  // A queued link must never go to the old or the new mailbox after an address change.
  const oldAddress = "before@fictional.demo";
  const account = await register(oldAddress);
  assert.deepEqual(await requestReset(oldAddress), generic);
  assert.equal(await db.emailOutbox.count({ where: { userId: account.id, status: "PENDING" } }), 1);
  await workspace.verify();
  await workspace.db.query('UPDATE "User" SET email=$1 WHERE id=$2', ["after@fictional.demo", account.id]);
  assert.equal(await tick(), "cancelled");
  assert.equal(await db.emailOutbox.count({ where: { userId: account.id, status: "CANCELLED" } }), 1);
  assert.equal(delivered.length, 4);
  assert.equal(await db.emailOutbox.count({ where: { encryptedPayload: { not: null } } }), 0);
});

test("personal Resend only sends to the configured address once it is registered in this workspace", async t => {
  const key = "re_" + randomUUID();
  const testRecipient = "owner@fictional.demo";
  const { config, db, workspace, tick, delivered, api, requestReset, register } =
    await mailWorkspace(t, { key, from: "onboarding@resend.dev", testRecipient });
  assert.equal(config.mode, "professor-resend-personal");
  assert.equal(config.testRecipient, testRecipient);
  const form = await api.get("/forgot-password");
  assert.equal(form.status(), 200);
  const markup = await form.text();
  assert.match(markup, /Request recovery email/);
  assert.ok(!markup.includes(key) && !markup.includes(testRecipient));

  // An operator setting alone must never create a credential or a user.
  assert.equal(await tick(), "idle");
  const generic = await requestReset(testRecipient);
  assert.deepEqual(generic, { message: recoveryConfirmation });
  assert.equal(await db.user.count({ where: { email: testRecipient } }), 0);
  assert.equal(await db.passwordRecovery.count(), 0);
  assert.equal(await db.emailOutbox.count(), 0);

  // Age the sole fixture request past the cooldown before registering the address.
  await workspace.verify();
  assert.equal((await workspace.db.query(
    `UPDATE "PasswordRecoveryRequest" SET "createdAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '65 seconds'`,
  )).rowCount, 1);
  const other = "another@fictional.demo";
  await register(other);
  const owner = await register(testRecipient);
  for (const email of [other, workspace.email("RENTER"), workspace.email("ADMIN")]) {
    assert.deepEqual(await requestReset(email), generic);
  }
  assert.equal(await db.passwordRecovery.count(), 0);
  assert.equal(await db.emailOutbox.count(), 0);
  assert.equal(await tick(), "idle");

  assert.deepEqual(await requestReset("  OWNER@Fictional.demo "), generic);
  assert.equal(await db.passwordRecovery.count({ where: { userId: owner.id } }), 1);
  assert.deepEqual(await requestReset(testRecipient), generic);
  assert.equal(await db.emailOutbox.count(), 1);
  assert.equal(await tick(), "accepted");
  assert.equal(await tick(), "idle");
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].from, config.from);
  assert.deepEqual(delivered[0].to, [testRecipient]);
  assert.ok(delivered[0].text.includes("/reset-password#token="));

  // A pending personal reset must not be sent using a newly configured domain.
  await workspace.verify();
  await workspace.db.query(`UPDATE "PasswordRecoveryRequest"
    SET "createdAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '65 seconds'`);
  assert.deepEqual(await requestReset(testRecipient), generic);
  assert.equal(await tick({ ...config, mode: "professor-resend", testRecipient: undefined,
    from: "Hustlen' <sender@fictional.demo>" }), "cancelled");
  assert.equal(await db.emailOutbox.count({ where: { lastErrorCode: "SENDER_CHANGED", encryptedPayload: null } }), 1);
  assert.equal(delivered.length, 1);
});

test("professor Gmail delivers one reset and a change notice per eligible account and never replays an uncertain send", async t => {
  const from = "sender@gmail.com";
  const gmailAppPassword = "abcdefghijklmnop";
  const { config, worker, db, workspace, tick, delivered, smtp, api, requestReset, register, resetAndSignIn } =
    await mailWorkspace(t, { from, gmailAppPassword });
  assert.equal(config.mode, "professor-gmail");
  assert.equal(config.apiKey, "");
  assert.equal(config.gmail?.user, from);
  assert.ok(config.gmail?.appPassword === gmailAppPassword);
  for (const override of [{ NODE_ENV: "production" }, { PROFESSOR_DEMO_ORIGIN: "" }, { RECOVERY_GMAIL_APP_PASSWORD: "" }])
    assert.throws(() => readEmailConfig({ ...worker, ...override }));
  const form = await api.get("/forgot-password");
  assert.equal(form.status(), 200);
  const markup = await form.text();
  assert.match(markup, /Request recovery email/);
  assert.ok(!markup.includes(gmailAppPassword) && !markup.includes(from));

  // A privileged account with a deliverable address must still be excluded.
  const reviewer = await register("reviewer@fictional.demo");
  await workspace.verify();
  await workspace.db.query('INSERT INTO "ChatReviewer"("userId") VALUES ($1)', [reviewer.id]);
  const generic = { message: recoveryConfirmation };
  for (const email of ["missing@fictional.demo", from, reviewer.email, workspace.email("ADMIN"), workspace.email("RENTER")]) {
    assert.deepEqual(await requestReset(email), generic);
  }
  assert.equal(await db.passwordRecovery.count(), 0);
  assert.equal(await db.emailOutbox.count(), 0);
  assert.equal(await tick(), "idle");
  assert.equal(smtp.length, 0);

  for (const email of ["first@fictional.demo", "second@fictional.demo"]) {
    const password = randomUUID();
    const user = await register(email, password);
    assert.deepEqual(await requestReset(" " + email.toUpperCase() + " "), generic);
    assert.deepEqual(await requestReset(email), generic);
    assert.deepEqual((await Promise.all([tick(), tick()])).sort(), ["accepted", "idle"]);
    const reset = smtp.at(-1)!;
    assert.equal(reset.subject, "Reset your Hustlen' password");
    await resetAndSignIn(reset.text, user.id, email, password);
    assert.equal(await tick(), "accepted");
    const notice = smtp.at(-1)!;
    assert.equal(notice.subject, "Your Hustlen' password was changed");
    assert.ok(!notice.text.includes("#token=") && !notice.html.includes("#token="));
    for (const mail of [reset, notice]) {
      assert.equal(mail.from, config.from);
      assert.equal(mail.to, email);
      assert.deepEqual(mail.envelope, { from, to: [email] });
      assert.ok(!JSON.stringify(mail).includes(gmailAppPassword));
    }
  }
  assert.equal(smtp.length, 4);
  assert.equal(new Set(smtp.map(mail => mail.messageId)).size, 4);

  // Model a crash after SMTP might already have accepted this message.
  const interrupted = await register("interrupted@fictional.demo");
  assert.deepEqual(await requestReset(interrupted.email), generic);
  const job = await db.emailOutbox.findFirstOrThrow({ where: { userId: interrupted.id, status: "PENDING" } });
  await db.emailOutbox.update({ where: { id: job.id }, data: {
    status: "PROCESSING", attempts: 1, leaseToken: randomUUID(), leaseUntil: new Date(0),
  } });
  await tick();
  assert.equal(await tick(), "idle");
  const outcome = await db.emailOutbox.findUniqueOrThrow({ where: { id: job.id },
    select: { status: true, lastErrorCode: true, encryptedPayload: true } });
  assert.deepEqual(outcome, { status: "FAILED", lastErrorCode: "SMTP_DELIVERY_UNKNOWN", encryptedPayload: null });
  assert.equal(smtp.length, 4);
  assert.equal(delivered.length, 0);
  assert.equal(await db.emailOutbox.count({ where: { encryptedPayload: { not: null } } }), 0);
  await assert.rejects(access(path.join(workspace.dir, "inbox")), { code: "ENOENT" });
});
