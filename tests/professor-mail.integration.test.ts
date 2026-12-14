import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { readEmailConfig, recipientAllowed } from "../lib/email/config";
import { sendWithResend } from "../lib/email/resend";
import { processNextEmail } from "../lib/email/worker";
import { professorApp } from "./support/professor-app";
import { launchBrowser } from "./support/browser";

test("professor Resend path isolates recipients and credentials, rotates passwords and rejects replay", async t => {
  const key = "re_" + randomUUID();
  const { env, base, workspace } = await professorApp(t, { key, from: "sender@fictional.demo" });
  assert.equal(env.RESEND_API_KEY, "");
  assert.throws(() => readEmailConfig(env));
  const worker = { ...env, RESEND_API_KEY: key };
  const config = readEmailConfig(worker)!;
  assert.equal(config.mode, "professor-resend");
  for (const override of [{ NODE_ENV: "production" }, { RECOVERY_EMAIL_FROM: "onboarding@resend.dev" },
    { PROFESSOR_DEMO_ORIGIN: "" }, { RECOVERY_APP_ORIGIN: "https://foreign.invalid" }])
    assert.throws(() => readEmailConfig({ ...worker, ...override }));
  for (const address of ["someone@example.com", "a@local.invalid", "alice@example.test"])
    assert.equal(recipientAllowed(config, address), false);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: workspace.appUrl.toString() }) });
  const original = process.env;
  process.env = { ...original, ...env };
  t.after(async () => { process.env = original; await db.$disconnect(); });
  const delivered: { to: string[]; text: string }[] = [];
  const tick = () => processNextEmail(db, config, (apiKey, id, message) =>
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
  const api = (await browser.newContext({ baseURL: base })).request;
  const requestReset = async (email: string) => {
    const result = await api.post("/api/auth/forgot-password", { data: { email } });
    assert.equal(result.status(), 202);
    return result.json();
  };
  const generic = await requestReset(workspace.email("ADMIN"));
  assert.deepEqual(await requestReset("missing@fictional.demo"), generic);
  assert.equal(await tick(), "idle");
  const accounts = ["one@fictional.demo", "two@fictional.demo"];
  for (const email of accounts) {
    const password = randomUUID();
    const created = await api.post("/api/auth/register", { data: { name: "Sample", email, password } });
    assert.equal(created.status(), 201);
    const { user } = await created.json();
    assert.equal(user.verificationStatus, "UNVERIFIED");
    assert.deepEqual(await requestReset(email), generic);
    assert.deepEqual(await requestReset(email), generic);
    assert.equal(await tick(), "accepted");
    const message = delivered.at(-1)!;
    assert.deepEqual(message.to, [email]);
    const link = message.text.split(/\s+/).find(word => word.startsWith(base + "/reset-password#token="));
    assert.ok(link && !link.includes("?"));
    const updated = randomUUID();
    const reset = () => api.post("/api/auth/reset-password", { data: {
      token: new URLSearchParams(new URL(link).hash.slice(1)).get("token"),
      password: updated, confirmPassword: updated,
    } });
    assert.equal((await reset()).status(), 200);
    assert.equal((await reset()).status(), 400);
    assert.equal(await db.authSession.count({ where: { userId: user.id } }), 0);
    assert.equal((await api.post("/api/auth/login", { data: { email, password } })).status(), 401);
    assert.equal((await api.post("/api/auth/login", { data: { email, password: updated } })).status(), 200);
    assert.equal(await tick(), "accepted");
    assert.deepEqual(delivered.at(-1)?.to, [email]);
    assert.equal(await tick(), "idle");
  }
  assert.equal(delivered.length, 4);
  assert.equal(await db.emailOutbox.count({ where: { encryptedPayload: { not: null } } }), 0);
});
