// Run only with signup-contacts.test.ts in an isolated child process.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { POST as register } from "../../app/api/auth/register/route";
import { POST as contact } from "../../app/api/auth/register/contact/route";
import { photoForm } from "../../lib/identity/signup-photo-upload";

const origin = "http://127.0.0.1:4100";
const headers = { origin, host: "127.0.0.1:4100" };
const request = (body: BodyInit) => new Request(origin + "/api/auth/register", { method: "POST", headers, body });
async function run() {
  assert.equal(process.env.DATABASE_URL, "postgresql://127.0.0.1:1/hustlen_test_unconnected");
  const api = new Request(origin + "/api/auth/register/contact", { method: "POST", headers });
  assert.equal((await contact(api)).status, 404);
  assert.equal((await register(request("{}"))).status, 415);
  process.env.SIGNUP_CONTACT_MODE = "local-verify";
  assert.equal((await register(request("{}"))).status, 503);
  process.env.PHOTO_ONBOARDING_ORIGIN = origin;
  process.env.SIGNUP_PHOTO_KEY = randomBytes(32).toString("base64url");
  assert.equal((await register(request("{}"))).status, 403);
  assert.equal((await contact(api)).status, 503);
  const form = new FormData();
  for (const [key, value] of Object.entries({
    name: "Synthetic", email: "synthetic@example.test", password: randomBytes(24).toString("hex"),
    consent: "signup-required-v1", idPhoto: "", selfie: "", kind: "national", vertical: "false",
  })) form.set(key, value);
  assert.ok(await photoForm(request(form), "registration"));
  assert.equal((await register(request(form))).status, 400);
  form.set("phone", "+12025550148");
  form.set("contactProof", "invalid");
  assert.equal(await photoForm(request(form), "registration"), null);
  assert.ok(await photoForm(request(form), "registration-with-contacts"));
  assert.equal((await register(request(form))).status, 503);
  form.set("consent", "stale");
  assert.equal((await register(request(form))).status, 400);
  form.append("contactProof", "duplicate");
  assert.equal(await photoForm(request(form), "registration-with-contacts"), null);
}

void run();
