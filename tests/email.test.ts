import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { deliveryHealthId, readEmailConfig, recipientAllowed } from "../lib/email/config";
import { encryptEmail, decryptEmail } from "../lib/email/crypto";
import { recoveryEmail, passwordChangedEmail } from "../lib/email/templates";
import { sendWithGmail, verifyGmail } from "../lib/email/gmail";
import { sendWithResend } from "../lib/email/resend";

const validEnv = () => ({
  RECOVERY_EMAIL_MODE: "resend-test", RESEND_API_KEY: "test-not-real",
  RECOVERY_EMAIL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  RECOVERY_APP_ORIGIN: "http://localhost:3000", RECOVERY_EMAIL_FROM: "onboarding@resend.dev",
  RECOVERY_EMAIL_TEST_RECIPIENT: "owner@example.test",
});
const message = () => recoveryEmail("Hustlen' <onboarding@resend.dev>", "owner@example.test", "http://localhost:3000", randomBytes(32).toString("base64url"), new Date("2026-11-09T12:30:00Z"));

test("email stays disabled by default; invalid configuration fails without leaking values", () => {
  assert.equal(readEmailConfig({}), null);
  const env = validEnv();
  assert.equal(readEmailConfig(env)?.origin, "http://localhost:3000");
  assert.equal(readEmailConfig(env)?.from, "Hustlen' <onboarding@resend.dev>");
  assert.equal(readEmailConfig({ ...env, RESEND_API_KEY: "" }, false)?.apiKey, "");
  for (const overrides of [
    { RECOVERY_EMAIL_MODE: "other" }, { RESEND_API_KEY: "" }, { RECOVERY_EMAIL_ENCRYPTION_KEY: "invalid-secret" },
    { RECOVERY_APP_ORIGIN: "https://user:secret@example.com" }, { RECOVERY_APP_ORIGIN: "https://example.com/path" },
    { RECOVERY_APP_ORIGIN: "http://example.com" }, { RECOVERY_APP_ORIGIN: "https://example.com?token=secret" },
    { RECOVERY_APP_ORIGIN: "https://example.com#token=secret" }, { RECOVERY_EMAIL_TEST_RECIPIENT: "" },
    { RECOVERY_EMAIL_FROM: "User <email@example.com>" }, { RECOVERY_TRUSTED_IP_HEADER: "x-forwarded-for" },
    { RECOVERY_EMAIL_MODE: "resend-production" },
  ]) {
    assert.throws(() => readEmailConfig({ ...env, ...overrides }), { message: "Recovery email configuration is invalid." });
  }
});

test("public web process needs no sending key and cannot report a different worker as available", () => {
  const env = { ...validEnv(), RECOVERY_EMAIL_MODE: "resend-production", RECOVERY_APP_ORIGIN: "https://app.fictional.demo",
    RECOVERY_EMAIL_FROM: "security@fictional.demo", RECOVERY_TRUSTED_IP_HEADER: "x-real-ip",
    RESEND_API_KEY: "re_" + randomUUID(), RECOVERY_EMAIL_TEST_RECIPIENT: "" };
  const worker = readEmailConfig(env)!;
  const web = readEmailConfig({ ...env, RESEND_API_KEY: "" }, false)!;
  assert.equal(web.apiKey, "");
  assert.equal(deliveryHealthId(web), deliveryHealthId(worker));
  for (const changed of [{ origin: "http://localhost" }, { from: "changed" }, { mode: "local-inbox" as const },
    { encryptionKey: randomBytes(32) }, { testRecipient: "someone@example.test" }])
    assert.notEqual(deliveryHealthId(web), deliveryHealthId({ ...worker, ...changed }));
  assert.equal(recipientAllowed(worker, "renter+home@fictional.demo"), true);
  for (const address of ["bob@example.test", "abc@localhost", "name@example.com", "a,b@fictional.demo"])
    assert.equal(recipientAllowed(worker, address), false);
  for (const changed of [{ RESEND_API_KEY: "" }, { RESEND_API_KEY: "invalid" }, { RECOVERY_EMAIL_TEST_RECIPIENT: "other@fictional.demo" },
    { RECOVERY_APP_ORIGIN: "http://app.fictional.demo" }, { RECOVERY_APP_ORIGIN: "https://127.0.0.1" },
    { RECOVERY_EMAIL_FROM: "test@example.test" }, { RECOVERY_EMAIL_FROM: "onboarding@resend.dev" },
    { RECOVERY_TRUSTED_IP_HEADER: "" }])
    assert.throws(() => readEmailConfig({ ...env, ...changed }), { message: "Recovery email configuration is invalid." });
});

test("email payload encryption is randomized, authenticated and bound to its job", () => {
  const key = randomBytes(32), id = randomUUID(), mail = message();
  const one = encryptEmail(mail, key, id), two = encryptEmail(mail, key, id);
  assert.notEqual(one, two);
  assert.deepEqual(decryptEmail(one, key, id), mail);
  assert.equal(one.includes(mail.to[0]), false);
  assert.equal(one.includes("#token="), false);
  for (const attempt of [
    () => decryptEmail(one, randomBytes(32), id), () => decryptEmail(one, key, randomUUID()),
    () => decryptEmail(one.slice(0, -10) + "corrupted!", key, id), () => decryptEmail("plaintext", key, id),
  ]) assert.throws(attempt, { message: "Encrypted email payload is invalid." });
});

test("Hustlen' templates include both formats, exact safe links and no remote tracking content", () => {
  const mail = message();
  assert.equal(mail.subject, "Reset your Hustlen' password");
  assert.match(mail.html, /Hustlen'/);
  assert.match(mail.text, /30 minutes/);
  assert.match(mail.text, /can be used once/);
  assert.match(mail.text, /newer link/);
  assert.match(mail.text, /Didn't request this/);
  const link = /http:\/\/localhost:3000\/reset-password#token=[A-Za-z0-9_-]+/.exec(mail.text)![0];
  assert.equal(new URL(link).search, "");
  assert.equal(new URL(link).hash.startsWith("#token="), true);
  assert.equal(mail.html.includes(link), true);
  assert.doesNotMatch(mail.html, /<img|<script|<iframe|fonts\.google|utm_/i);
  const notification = passwordChangedEmail(mail.from, mail.to[0], "https://hustlen.example", new Date("2026-11-09T12:00:00Z"));
  assert.equal(notification.subject, "Your Hustlen' password was changed");
  assert.match(notification.text, /All existing sessions were signed out/);
  assert.match(notification.text, /didn't make this change/);
  assert.doesNotMatch(notification.text, /#token=/);
});

test("Resend requests use a fixed endpoint, stable body/key and never follow redirects", async () => {
  const id = randomUUID(), mail = message();
  const calls: RequestInit[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(url, "https://api.resend.com/emails");
    calls.push(init!);
    return Response.json({ id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
  };
  assert.equal((await sendWithResend("secret-key", id, mail, fetcher)).outcome, "accepted");
  await sendWithResend("secret-key", id, mail, fetcher);
  assert.equal(calls[0].body, calls[1].body);
  assert.equal(new Headers(calls[0].headers).get("Idempotency-Key"), `hustlen-email/${id}`);
  assert.equal(calls[0].redirect, "error");
  assert.ok(calls[0].signal);
});

test("provider errors become safe operational codes with correct retry classification", async () => {
  const id = randomUUID(), mail = message();
  for (const [status, name, outcome] of [
    [422, "validation_error", "permanent"], [403, "validation_error", "permanent"],
    [401, "missing_api_key", "unavailable"], [403, "restricted_api_key", "unavailable"],
    [429, "rate_limit_exceeded", "unavailable"], [503, "service_unavailable", "unavailable"],
    [409, "concurrent_idempotent_requests", "temporary"], [409, "invalid_idempotent_request", "permanent"],
    [408, "timeout", "temporary"],
  ] as const) {
    const result = await sendWithResend("secret-key", id, mail, async () => Response.json({ name, message: `private-recipient@example.test ${mail.text}` }, { status, headers: { "retry-after": "120" } }));
    assert.equal(result.outcome, outcome);
    assert.equal(JSON.stringify(result).includes("private-recipient"), false);
    assert.equal(JSON.stringify(result).includes("#token="), false);
    if (status === 429) assert.equal(result.retryAfterMs, 120_000);
  }
  assert.equal((await sendWithResend("key", id, mail, async () => { throw new Error("sensitive network error"); })).outcome, "unavailable");
  assert.equal((await sendWithResend("key", id, mail, async () => Response.json({ noId: true }))).outcome, "temporary");
});

test("local inbox requires a loopback development workspace and one synthetic recipient", () => {
  const local = {
    ...validEnv(), NODE_ENV: "development", RECOVERY_EMAIL_MODE: "local-inbox",
    RECOVERY_EMAIL_FROM: "test@example.test", RECOVERY_EMAIL_TEST_RECIPIENT: "learner@example.test",
    MRT_TEST_RUN_ID: "a".repeat(24), DATABASE_URL: "postgresql://127.0.0.1/hustlen_test_local_inbox",
    MRT_TEST_DATABASE_URL: "postgresql://127.0.0.1/hustlen_test_local_inbox", RESEND_API_KEY: "",
  };
  assert.equal(readEmailConfig(local)?.workspace?.database, "hustlen_test_local_inbox");
  for (const overrides of [
    { NODE_ENV: "production" }, { MRT_TEST_RUN_ID: "../outside" },
    { DATABASE_URL: "postgresql://127.0.0.1/other" }, { RECOVERY_APP_ORIGIN: "https://example.test" },
    { RECOVERY_EMAIL_TEST_RECIPIENT: "person@example.com" }, { RECOVERY_TRUSTED_IP_HEADER: "x-real-ip" },
  ]) assert.throws(() => readEmailConfig({ ...local, ...overrides }));
});

test("professor mail preflight requires private opt-in and never prints the sender or key", async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), "recovery-preflight-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, ".env.professor.local");
  const key = "re_" + randomUUID();
  const from = "security@fictional.demo";
  const googleUser = "setup.fixture@gmail.com";
  const googlePass = "abcdefghijklmnop";
  const check = (status: number) => {
    const run = spawnSync(process.execPath, ["--import", pathToFileURL(require.resolve("tsx")).href,
      path.resolve("scripts/professor-demo.ts"), "--check-mail"], {
      cwd, encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, RESEND_API_KEY: key, RECOVERY_EMAIL_FROM: from,
        RECOVERY_EMAIL_MODE: "professor-resend" },
    });
    const message = run.stdout + run.stderr;
    assert.ok(!message.includes(key) && !message.includes(from));
    assert.ok(!message.includes(googleUser) && !message.includes(googlePass));
    assert.equal(run.status, status);
    return message;
  };
  assert.match(check(1), /Reset email is off/);
  await writeFile(file, "RECOVERY_EMAIL_MODE=local-inbox", { mode: 0o600 });
  assert.match(check(1), /Reset email is off/);
  await writeFile(file, ["RECOVERY_EMAIL_MODE=professor-resend", "RECOVERY_EMAIL_FROM=" + from, "RESEND_API_KEY=" + key].join("\n"));
  assert.match(check(0), /No mail sent/);
  const personal = ["RECOVERY_EMAIL_MODE=professor-resend-personal", "RECOVERY_EMAIL_FROM=onboarding@resend.dev", "RESEND_API_KEY=" + key];
  await writeFile(file, personal.join("\n"));
  assert.match(check(1), /Check .env.professor.local/);
  await writeFile(file, [...personal, "RECOVERY_EMAIL_TEST_RECIPIENT=" + from].join("\n"));
  assert.match(check(0), /Personal inbox only/);
  const gmail = ["RECOVERY_EMAIL_MODE=professor-gmail", "RECOVERY_EMAIL_FROM=" + googleUser];
  await writeFile(file, gmail.join("\n"));
  assert.match(check(1), /Check .env.professor.local/);
  await writeFile(file, [...gmail, "RECOVERY_GMAIL_APP_PASSWORD=" + googlePass].join("\n"));
  assert.match(check(0), /Gmail for all eligible registered accounts/);
  if (process.platform !== "win32") {
    await chmod(file, 0o644);
    assert.match(check(1), /private permissions/);
  }
});

test("personal Resend is restricted to one external inbox in the owned professor environment", () => {
  const url = "postgresql://127.0.0.1/hustlen_test_professor_" + "a".repeat(24);
  const env = {
    ...validEnv(), NODE_ENV: "development", RECOVERY_EMAIL_MODE: "professor-resend-personal",
    RECOVERY_EMAIL_TEST_RECIPIENT: "One@Fictional.demo", RESEND_API_KEY: "re_" + randomUUID(),
    DATABASE_URL: url, MRT_TEST_DATABASE_URL: url, MRT_TEST_RUN_ID: "a".repeat(24),
    PROFESSOR_DEMO_ORIGIN: "http://127.0.0.1:3400", RECOVERY_APP_ORIGIN: "http://127.0.0.1:3400",
  };
  const config = readEmailConfig(env)!;
  const web = readEmailConfig({ ...env, RESEND_API_KEY: "" }, false)!;
  assert.ok(config.workspace);
  assert.equal(deliveryHealthId(config), deliveryHealthId(web));
  assert.equal(recipientAllowed(config, "one@fictional.demo"), true);
  assert.equal(recipientAllowed(config, "two@fictional.demo"), false);
  for (const override of [
    { NODE_ENV: "production" }, { PROFESSOR_DEMO_ORIGIN: "" }, { MRT_TEST_RUN_ID: "" },
    { RECOVERY_EMAIL_TEST_RECIPIENT: "" }, { RECOVERY_EMAIL_TEST_RECIPIENT: "other@example.test" },
    { RECOVERY_EMAIL_TEST_RECIPIENT: "a,b@fictional.demo" }, { RECOVERY_EMAIL_FROM: "sender@fictional.demo" },
    { RECOVERY_EMAIL_MODE: "professor-resend" }, { RESEND_API_KEY: "bad" },
  ]) assert.throws(() => readEmailConfig({ ...env, ...override }));
});

test("Gmail requires a private app password in the worker and refuses production or overlapping providers", async () => {
  const url = "postgresql://127.0.0.1/hustlen_test_professor_" + "a".repeat(24);
  const env = {
    NODE_ENV: "development", RECOVERY_EMAIL_MODE: "professor-gmail", RECOVERY_EMAIL_FROM: "sender@gmail.com",
    DATABASE_URL: url, MRT_TEST_DATABASE_URL: url, MRT_TEST_RUN_ID: "a".repeat(24),
    PROFESSOR_DEMO_ORIGIN: "http://127.0.0.1:3400", RECOVERY_APP_ORIGIN: "http://127.0.0.1:3400",
    RECOVERY_EMAIL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  const worker = { ...env, RECOVERY_GMAIL_APP_PASSWORD: "abcdefghijklmnop" };
  assert.throws(() => readEmailConfig(env));
  assert.throws(() => readEmailConfig(worker, false));
  const web = readEmailConfig(env, false)!;
  assert.equal(web.gmail, undefined);
  assert.equal(deliveryHealthId(readEmailConfig(worker)!), deliveryHealthId(web));
  assert.equal(recipientAllowed(web, "renter+account@fictional.demo"), true);
  for (const address of ["a,b@fictional.demo", "display(name)@fictional.demo", "a@fictional.demo\r\nBcc: b@fictional.demo", "fake@example.test"])
    assert.equal(recipientAllowed(web, address), false);
  for (const override of [
    { NODE_ENV: "production" }, { MRT_TEST_RUN_ID: "" }, { PROFESSOR_DEMO_ORIGIN: "" },
    { RECOVERY_EMAIL_FROM: "sender@fictional.demo" }, { RECOVERY_EMAIL_TEST_RECIPIENT: "one@fictional.demo" },
    { RESEND_API_KEY: "re_test" }, { RECOVERY_GMAIL_APP_PASSWORD: "too short" },
    { RECOVERY_APP_ORIGIN: "https://foreign.invalid" },
  ]) assert.throws(() => readEmailConfig({ ...worker, ...override }));
  assert.equal(await verifyGmail("sender@fictional.demo", worker.RECOVERY_GMAIL_APP_PASSWORD), false);
});

test("Gmail retries explicit temporary refusals, suppresses ambiguous replays and never exposes SMTP details", async () => {
  const credentials = { user: "sender@gmail.com", appPassword: "abcdefghijklmnop" };
  const mail = { ...message(), from: "Hustlen' <sender@gmail.com>", to: ["member@fictional.demo"] };
  const id = randomUUID();
  for (const [error, outcome, code] of [
    [{ responseCode: 535 }, "unavailable", "PROVIDER_AUTH"],
    [{ responseCode: 451 }, "temporary", "SMTP_TEMPORARY"],
    [{ responseCode: 550 }, "permanent", "SMTP_REJECTED"],
    [{ code: "ECONNRESET" }, "permanent", "SMTP_DELIVERY_UNKNOWN"],
    [{ code: "EABORT" }, "permanent", "SMTP_DELIVERY_UNKNOWN"],
  ] as const) {
    const result = await sendWithGmail(credentials, id, mail, async () => {
      throw { ...error, message: credentials.appPassword + mail.to[0] + mail.text };
    });
    assert.equal(result.outcome, outcome);
    assert.ok("code" in result && result.code === code);
    for (const sensitive of [credentials.appPassword, mail.to[0], "#token="])
      assert.ok(!JSON.stringify(result).includes(sensitive));
  }
  let attempts = 0;
  for (const to of [["a@fictional.demo", "b@fictional.demo"], ["bob@example.test"], ["a,b@fictional.demo"]]) {
    const result = await sendWithGmail(credentials, id, { ...mail, to }, async () => {
      attempts++;
      return { accepted: to, rejected: [] };
    });
    assert.deepEqual(result, { outcome: "permanent", code: "SMTP_ADDRESS_BLOCKED" });
  }
  assert.equal(attempts, 0);
});
