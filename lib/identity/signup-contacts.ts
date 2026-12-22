// Server-only, isolated signup proposal. No verification flags, trust or access
// changes. The provider owns code generation, attempt limits and consumption.
import { createCipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { parseEmail } from "../api-validation";
import { disposableDatabaseUrl } from "../disposable-database-url";
import { stagingDatabase, stagingRole } from "../staging-workspace";

type Db = Pick<Prisma.TransactionClient, "$queryRaw">;
type Contacts = { email: string; phone: string };
type Config = { key: Buffer; service: string; account: string; token: string; origin: string };
type Channel = "email" | "sms";
type Step = Channel | "complete";

export function signupContactsRequired(env = process.env) {
  return Object.keys(env).some(name => name.startsWith("SIGNUP_CONTACT_") && env[name] !== undefined);
}

// A partial configuration must never turn the signup gate off. This candidate
// requires the disposable staging fixture and the original photo consent flow.
export async function signupContactConfig(db: Db, env = process.env): Promise<Config | null> {
  const { SIGNUP_CONTACT_KEY: key, SIGNUP_CONTACT_SERVICE_SID: service,
    SIGNUP_CONTACT_ACCOUNT_SID: account, SIGNUP_CONTACT_AUTH_TOKEN: token,
    PHOTO_ONBOARDING_ORIGIN: origin } = env;
  if (env.SIGNUP_CONTACT_MODE !== "local-verify" || env.NODE_ENV !== "development" ||
    env.RAILWAY_PROJECT_ID || env.LENDYA_STAGING || env.STAGING_OWNER_DATABASE_URL ||
    !origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(origin) ||
    !service || !/^VA[a-f\d]{32}$/i.test(service) || !account || !/^AC[a-f\d]{32}$/i.test(account) ||
    !token || !/^[a-f\d]{32}$/i.test(token) || !key || !/^[\w-]{43}$/.test(key) ||
    Buffer.from(key, "base64url").toString("base64url") !== key || key === env.SIGNUP_PHOTO_KEY) return null;
  try {
    const url = disposableDatabaseUrl(env.DATABASE_URL, undefined, env);
    if (url.hostname !== "127.0.0.1" || url.username !== stagingRole ||
      url.pathname !== "/" + stagingDatabase || new URL(origin).origin !== origin) return null;
    const [row] = await db.$queryRaw<{ allowed: boolean }[]>`
      SELECT current_database() = ${stagingDatabase} AND current_user = ${stagingRole}
        AND session_user = current_user AND inet_server_addr() = '127.0.0.1'::inet
        AND NOT r.rolsuper AND NOT r.rolbypassrls
        AND shobj_description(r.oid,'pg_authid') LIKE 'lendya-staging-v1:%'
        AND shobj_description(d.oid,'pg_database')='hustlen-mrt-test:' ||
          left(encode(sha256(convert_to(shobj_description(r.oid,'pg_authid'),'UTF8')),'hex'),24)
        AND has_table_privilege('manual_panel.signup_contact','INSERT')
        AND NOT has_table_privilege('manual_panel.signup_contact','SELECT,UPDATE,DELETE')
        AS allowed
      FROM pg_database d, pg_roles r WHERE d.datname=current_database() AND r.rolname=current_user`;
    return row?.allowed ? { key: Buffer.from(key, "base64url"), service, account, token, origin } : null;
  } catch { return null; }
}

export function signupContacts(email: unknown, rawPhone: unknown): Contacts | null {
  const address = parseEmail(email);
  const phone = typeof rawPhone === "string" && rawPhone.length <= 24 ? rawPhone.replace(/[ -]/g, "") : "";
  if (!address || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(address) || !/^\+[1-9]\d{7,14}$/.test(phone))
    return null;
  return { email: address, phone };
}

// Bind each stage to the exact pair of contacts, channel, service and provider
// challenge. No codes, phone numbers or email addresses go into a proof.
function sign(c: Config, pair: Contacts, stage: Step, sid: string, issued: number) {
  const payload = JSON.stringify(["contacts-v1", c.origin, c.account, c.service, pair.email, pair.phone, stage, sid, issued]);
  const mac = createHmac("sha256", c.key).update(payload).digest("hex");
  return `${issued}.${sid}.${mac}`;
}

function validProof(c: Config, pair: Contacts, step: Step, value: unknown) {
  if (typeof value !== "string" || !/^\d{13}\.VE[0-9a-f]{32}\.[0-9a-f]{64}$/i.test(value)) return null;
  const [stamp, sid] = value.split(".");
  const issued = Number(stamp);
  const age = Date.now() - issued;
  if (age < 0 || age >= (step === "complete" ? 20 : 10) * 60_000 ||
    !timingSafeEqual(Buffer.from(value), Buffer.from(sign(c, pair, step, sid, issued)))) return null;
  return { sid, issued };
}

// Twilio Verify requires an Email Integration on the same service as SMS.
// Never follow redirects with credentials or expose provider errors to a client.
async function verify(c: Config, pair: Contacts, channel: Channel, transport: typeof fetch,
  check?: { sid: string; code: string }) {
  const to = channel === "email" ? pair.email : pair.phone;
  const action = check ? "VerificationCheck" : "Verifications";
  const response = await transport(`https://verify.twilio.com/v2/Services/${c.service}/${action}`, {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
    headers: { Authorization: "Basic " + Buffer.from(c.account + ":" + c.token).toString("base64") },
    body: new URLSearchParams(check ? { VerificationSid: check.sid, Code: check.code } : { To: to, Channel: channel }),
  });
  if (check && response.status === 404) return null;
  if (!response.ok) throw Error("Verification unavailable");
  const data = await response.json();
  if (data.account_sid !== c.account || data.service_sid !== c.service || data.channel !== channel ||
    data.to !== to || typeof data.sid !== "string" || !/^VE[a-f\d]{32}$/i.test(data.sid)) return null;
  if (check) return data.sid === check.sid && data.status === "approved" && data.valid === true ? data.sid : null;
  return data.status === "pending" ? data.sid : null;
}

export async function advanceSignupContacts(
  c: Config, pair: Contacts, stage: "start" | Channel, proof: unknown, code: unknown, transport: typeof fetch = fetch,
) {
  let next: Step = "email";
  let sid: string | null = null;
  if (stage !== "start") {
    const challenge = validProof(c, pair, stage, proof);
    if (!challenge || typeof code !== "string" || !/^\d{4,10}$/.test(code)) return null;
    sid = await verify(c, pair, stage, transport, { sid: challenge.sid, code });
    if (!sid) return null;
    next = stage === "email" ? "sms" : "complete";
  }
  // A successful email challenge is required before sending even one SMS.
  if (next !== "complete") sid = await verify(c, pair, next, transport);
  return sid ? { stage: next, proof: sign(c, pair, next, sid, Date.now()) } : null;
}

export function verifiedSignupContacts(c: Config, email: string, phone: unknown, proof: unknown) {
  const pair = signupContacts(email, phone);
  const checked = pair && validProof(c, pair, "complete", proof);
  if (!pair || !checked) return null;

  // Only the registration transaction may attach this proof to a newly
  // created ordinary account. A unique provider receipt prevents replay.
  return async (tx: Prisma.TransactionClient, userId: number) => {
    const receipt = createHmac("sha256", c.key).update("used:" + checked.sid).digest("hex");
    const nonce = randomBytes(12);
    const phoneKey = Buffer.from(hkdfSync("sha256", c.key, "", "phone-at-rest-v1", 32));
    const cipher = createCipheriv("aes-256-gcm", phoneKey, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify(["phone-v1", userId, pair.email, checked.issued, receipt])));
    const sealed = Buffer.concat([nonce, cipher.update(pair.phone, "utf8"), cipher.final(), cipher.getAuthTag()]);
    // Bind epoch milliseconds. The adapter can serialize a Date as a UTC wall
    // time, which a non-UTC database session would reinterpret as local time.
    const inserted = await tx.$executeRaw`
      INSERT INTO manual_panel.signup_contact (user_id, verified_at, sealed_phone, receipt)
      SELECT id, to_timestamp(${checked.issued}::double precision / 1000), ${sealed}, ${receipt} FROM public."User"
      WHERE id=${userId} AND email=${pair.email} AND role='USER'
        AND to_timestamp(${checked.issued}::double precision / 1000) > clock_timestamp() - interval '20 minutes'`;
    if (inserted !== 1) throw Error("Contact confirmation expired");
  };
}
