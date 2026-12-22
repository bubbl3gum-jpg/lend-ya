import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import {
  advanceSignupContacts, signupContactConfig, signupContacts, signupContactsRequired, verifiedSignupContacts,
} from "../../lib/identity/signup-contacts";
import { onlyFixture } from "./local-staging-guard";

// Test-cluster proposal only. Neither Prisma nor the hosted provisioning script
// imports this file. Read access and other disclosure rules need separate review.
const proposal = onlyFixture + `
  CREATE TABLE IF NOT EXISTS manual_panel.signup_contact (
    user_id int PRIMARY KEY REFERENCES public."User"(id) ON DELETE CASCADE,
    verified_at timestamptz NOT NULL,
    sealed_phone bytea NOT NULL CHECK (octet_length(sealed_phone) BETWEEN 37 AND 44),
    receipt text NOT NULL UNIQUE CHECK (receipt ~ '^[0-9a-f]{64}$')
  );
  REVOKE ALL ON manual_panel.signup_contact FROM PUBLIC, lendya_staging_app;
  GRANT INSERT ON manual_panel.signup_contact TO lendya_staging_app;
`;

export async function exerciseSignupContacts(db: PrismaClient, owner: Client, appUrl: string) {
  const random = () => randomBytes(16).toString("hex");
  const service = "VA" + random();
  const account = "AC" + random();
  const env: NodeJS.ProcessEnv = {
    DATABASE_URL: appUrl, NODE_ENV: "development", PHOTO_ONBOARDING_ORIGIN: "http://127.0.0.1:4200",
    SIGNUP_CONTACT_MODE: "local-verify", SIGNUP_CONTACT_KEY: randomBytes(32).toString("base64url"),
    SIGNUP_CONTACT_SERVICE_SID: service, SIGNUP_CONTACT_ACCOUNT_SID: account, SIGNUP_CONTACT_AUTH_TOKEN: random(),
  };
  assert.equal(signupContactsRequired({ NODE_ENV: "development" }), false);
  assert.equal(signupContactsRequired({ NODE_ENV: "development", SIGNUP_CONTACT_MODE: "" }), true);
  assert.equal(await signupContactConfig(db, env), null); // absent table
  await owner.query(proposal);
  await owner.query(proposal);
  try {
    for (const change of [{ NODE_ENV: "production" as const }, { SIGNUP_CONTACT_AUTH_TOKEN: "" },
      { RAILWAY_PROJECT_ID: randomUUID() }, { DATABASE_URL: "postgresql://example.invalid/test" },
      { SIGNUP_PHOTO_KEY: env.SIGNUP_CONTACT_KEY }]) {
      assert.equal(await signupContactConfig(db, { ...env, ...change }), null);
    }
    const config = await signupContactConfig(db, env);
    assert.ok(config);
    const { pair, save, proof } = await confirmSyntheticSignup(config);
    const data = { name: "Synthetic contact", email: pair.email, passwordHash: randomUUID() };
    await assert.rejects(db.$transaction(async tx => {
      const member = await tx.user.create({ data });
      await save(tx, member.id);
      throw Error("Synthetic rollback");
    }), /Synthetic rollback/);
    assert.equal(await db.user.count({ where: { email: pair.email } }), 0);
    const user = await db.$transaction(async tx => {
      const member = await tx.user.create({ data });
      await save(tx, member.id);
      return member;
    });
    assert.equal(user.verificationStatus, "UNVERIFIED");
    await assert.rejects(db.$transaction(tx => save(tx, user.id)));
    const { rows } = await owner.query("SELECT * FROM manual_panel.signup_contact");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, user.id);
    assert.equal(rows[0].verified_at.getTime(), Number(proof.split(".")[0]));
    assert.equal(rows[0].sealed_phone.includes(pair.phone), false);
    await assert.rejects(db.$queryRaw`SELECT * FROM manual_panel.signup_contact`);
  } finally {
    await owner.query(onlyFixture + "DROP TABLE manual_panel.signup_contact;");
  }
}

export async function confirmSyntheticSignup(config: NonNullable<Awaited<ReturnType<typeof signupContactConfig>>>) {
  const random = () => randomBytes(16).toString("hex");
  const { service, account } = config;
  const pair = signupContacts(" CASE@example.test ", "+1 202-555-0148");
  assert.deepEqual(pair, { email: "case@example.test", phone: "+12025550148" });
  assert.equal(signupContacts(pair.email, "bad"), null);
  assert.equal(signupContacts("bad", pair.phone), null);
  const calls: string[] = [];
  const sid = { email: "VE" + random(), sms: "VE" + random() };
  const fake: typeof fetch = async (url, init) => {
    assert.ok(init?.body instanceof URLSearchParams);
    const check = init.body.has("Code");
    const channel = check ? (init.body.get("VerificationSid") === sid.email ? "email" : "sms") : init.body.get("Channel");
    assert.ok(channel === "sms" || channel === "email");
    calls.push((check ? "check " : "send ") + channel);
    const to = channel === "email" ? pair.email : pair.phone;
    assert.equal(init.redirect, "error");
    assert.equal(url, "https://verify.twilio.com/v2/Services/" + service + (check ? "/VerificationCheck" : "/Verifications"));
    if (!check) assert.equal(init.body.get("To"), to);
    const approved = check && init.body.get("Code") === "123456";
    return Response.json({
      sid: sid[channel], account_sid: account, service_sid: service, channel, to, valid: approved,
      status: approved ? "approved" : "pending",
    });
  };
  const email = await advanceSignupContacts(config, pair, "start", null, null, fake);
  assert.equal(email?.stage, "email");
  assert.equal(await advanceSignupContacts(config, pair, "email", email.proof, "999999", fake), null);
  assert.equal(await advanceSignupContacts(config, pair, "sms", email.proof, "123456", fake), null);
  const other = { ...pair, phone: "+12025550149" };
  assert.equal(await advanceSignupContacts(config, other, "email", email.proof, "123456", fake), null);
  assert.deepEqual(calls, ["send email", "check email"]);
  const sms = await advanceSignupContacts(config, pair, "email", email.proof, "123456", fake);
  assert.equal(sms?.stage, "sms");
  assert.equal(verifiedSignupContacts(config, pair.email, pair.phone, sms.proof), null);
  assert.equal(await advanceSignupContacts(config, pair, "sms", sms.proof, "999999", fake), null);
  const complete = await advanceSignupContacts(config, pair, "sms", sms.proof, "123456", fake);
  assert.equal(complete?.stage, "complete");
  assert.deepEqual(calls, ["send email", "check email", "check email", "send sms", "check sms", "check sms"]);
  assert.equal(verifiedSignupContacts(config, pair.email, other.phone, complete.proof), null);
  assert.equal(verifiedSignupContacts(config, "other@example.test", pair.phone, complete.proof), null);
  assert.equal(verifiedSignupContacts(config, pair.email, pair.phone, complete.proof + "x"), null);
  const save = verifiedSignupContacts(config, pair.email, pair.phone, complete.proof);
  assert.ok(save);
  return { pair, save, proof: complete.proof };
}
