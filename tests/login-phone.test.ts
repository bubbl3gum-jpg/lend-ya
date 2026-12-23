import assert from "node:assert/strict";
import test from "node:test";
import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import { openRegistrationPhone, registrationContact, registrationPhoneEnabled, storeRegistrationPhone } from "../lib/identity/registration-phone";
import { build } from "esbuild";
import { expect } from "playwright/test";
import { localeCookie } from "../lib/i18n/core";
import { launchBrowser } from "./support/browser";

test("registration, camera retries and login only send a private contact with consent", async t => {
  // Mount the real forms independently of the deployment-only Railway gate.
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { LocaleProvider } from "./components/i18n/locale";
        import { AuthForm } from "./components/auth-form";
        const params = new URLSearchParams(location.search);
        createRoot(document.querySelector("main")).render(
          <LocaleProvider initialLocale="en">
            <AuthForm mode={location.pathname.slice(1)} allowPhone={params.has("enabled")}
              photos={params.has("camera") ? "required" : "off"} />
          </LocaleProvider>
        );`,
    },
    // Drive the capture callback with synthetic fields. Camera and matching
    // have their own integration coverage and are never activated here.
    plugins: [{
      name: "synthetic-camera",
      setup(builder) {
        builder.onResolve({ filter: /^\.\/face-comparison$/ }, () => ({ path: "camera", namespace: "fixture" }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          resolveDir: process.cwd(), loader: "tsx",
          contents: `
            export function FaceComparison({ registration }) {
              function submit() {
                const body = new FormData();
                body.set("consent", "synthetic-photo-consent");
                return registration.submit(body, new AbortController().signal);
              }
              return <><button onClick={registration.back}>Edit details</button>
                <button onClick={submit}>Send test pair</button></>;
            }`,
        }));
      },
    }],
    jsx: "automatic", platform: "browser", bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  const origin = "https://auth.example.test";
  const requests: unknown[] = [];
  const registrations: unknown[] = [];
  await page.route("**/*", async route => {
    const request = route.request();
    if (request.isNavigationRequest() && request.url().startsWith(origin + "/")) {
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" });
    }
    if (request.method() === "POST" && request.url() === origin + "/api/auth/login") {
      requests.push(request.postDataJSON());
      return route.fulfill({ status: 401, json: { error: "Test response" } });
    }
    if (request.method() === "POST" && request.url() === origin + "/api/auth/register") {
      const type = request.headers()["content-type"];
      if (type.startsWith("multipart/form-data")) {
        const raw = new Response(Uint8Array.from(request.postDataBuffer()!), { headers: { "content-type": type } });
        const form = await raw.formData();
        assert.equal(form.getAll("phone").length, form.has("phone") ? 1 : 0);
        registrations.push(Object.fromEntries(form));
      } else {
        registrations.push(request.postDataJSON());
      }
      return route.fulfill({ status: 409, json: { error: "Test response" } });
    }
    return route.abort();
  });
  const optIn = page.getByRole("checkbox", { name: /add a private phone|新增私人手機/iu });
  const agree = page.getByRole("checkbox", { name: /I agree|我同意/u });
  const phone = page.locator('input[type="tel"]');
  async function mount(path: string) {
    await page.goto(origin + path);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await expect(page.locator('form[data-auth-ready="true"]')).toBeVisible();
  }

  for (const path of ["/login", "/register"]) {
    await mount(path);
    await expect(optIn).toHaveCount(0);
    await expect(phone).toHaveCount(0);
  }
  await mount("/register?enabled");
  await expect(phone).toBeVisible();
  await expect(phone).toHaveJSProperty("required", false);

  const credentials = { email: "member@example.test", password: "synthetic-entry" };
  const number = "+1 202 555 0142";
  const approved = { phone: number, phoneConsent: "unresolved-return-v1" };
  const member = { name: "Synthetic member", ...credentials };
  const submit = page.locator('button[type="submit"]');
  async function fillDetails() {
    await page.getByLabel("Full name").fill(member.name);
    await page.locator('input[type="email"]').fill(credentials.email);
    await page.locator('input[type="password"]').fill(credentials.password);
  }
  await fillDetails();
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("Test response");
  await phone.fill(number);
  await agree.check();
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("Test response");
  assert.deepEqual(registrations.splice(0), [member, { ...member, ...approved }]);

  await mount("/register?enabled&camera");
  await fillDetails();
  await phone.fill("invalid");
  await agree.check();
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("Taiwan mobile");
  await phone.fill("  " + number + "  ");
  await expect(agree).not.toBeChecked();
  await submit.click();
  await expect(phone).toBeVisible();
  await agree.check();
  await submit.click();
  const send = page.getByRole("button", { name: "Send test pair" });
  await expect(send).toBeVisible();
  assert.equal(registrations.length, 0);
  async function sendPair() {
    const sent = page.waitForResponse(origin + "/api/auth/register");
    await send.click();
    assert.equal((await sent).status(), 409);
  }
  await sendPair();
  await sendPair();
  await page.getByRole("button", { name: "Edit details" }).click();
  await expect(phone).toHaveValue("  " + number + "  ");
  await phone.fill("");
  await expect(agree).toHaveCount(0);
  await submit.click();
  await sendPair();
  const pair = { ...member, consent: "synthetic-photo-consent" };
  assert.deepEqual(registrations.splice(0), [{ ...pair, ...approved }, { ...pair, ...approved }, pair]);

  for (const locale of ["en", "zh-TW"]) {
    await page.context().addCookies([{ name: localeCookie, value: locale, url: origin }]);
    await mount("/login?enabled");
    await expect(optIn).toHaveAccessibleName(locale === "en" ? /phone/i : /手機|電話/);
    await expect(optIn).not.toBeChecked();
    await expect(phone).toHaveCount(0);
    const email = page.locator('input[type="email"]');
    const password = page.locator('input[type="password"]');
    await optIn.check();
    await expect(email).toHaveJSProperty("required", true);
    await expect(password).toHaveJSProperty("required", true);
    await expect(phone).toHaveAccessibleName(locale === "en" ? /phone/i : /手機|電話/);
    await expect(phone).toHaveAttribute("autocomplete", "off");
    await expect(phone).toHaveJSProperty("required", false);
    await expect(phone).toHaveAccessibleDescription(locale === "en" ? /test number/i : /測試號碼/);
    await email.fill(credentials.email);
    await password.fill(credentials.password);
    await phone.fill("  " + number + "  ");
    await expect(agree).toHaveAccessibleName(locale === "en" ? /Every view is logged/ : /每次查看/);
    await agree.check();
    await optIn.uncheck();
    await expect(agree).toHaveCount(0);
    await expect(phone).toHaveCount(0);
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("Test response");
    await optIn.check();
    await expect(phone).toHaveValue("");
    await phone.fill("  " + number + "  ");
    await expect(agree).not.toBeChecked();
    await agree.check();
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("Test response");
    assert.equal(page.url(), origin + "/login?enabled");
    assert.deepEqual(requests.splice(0), [credentials, { ...credentials, ...approved }]);
  }
});

function phoneSites() {
  // Local synthetic environment values only. No requests are sent.
  const root = randomBytes(32);
  const phoneKey = Buffer.from(hkdfSync("sha256", root, "hustlen-staging", "registration-phone:v1", 32));
  const primary: NodeJS.ProcessEnv = {
    NODE_ENV: "production", LENDYA_STAGING: "1",
    STAGING_ORIGIN: "https://lendya-staging.up.railway.app",
    RAILWAY_PROJECT_ID: "a8c3d67d-3862-4a45-b0b7-19af6c7d498f",
    RAILWAY_ENVIRONMENT_ID: "40222e7d-7bc5-45a7-80f1-4652ded1149b",
    RAILWAY_SERVICE_ID: "3da417ce-89cb-4b21-b004-366c65c5adba",
    DATABASE_URL: `postgresql://lendya_staging_app:${randomBytes(32).toString("hex")}@db.railway.internal:5432/hustlen_test_railway_staging`,
    RECOVERY_EMAIL_ENCRYPTION_KEY: root.toString("base64"),
  };
  const preview: NodeJS.ProcessEnv = {
    ...primary, STAGING_ORIGIN: "https://lendya-eugene-staging.up.railway.app",
    RAILWAY_SERVICE_NAME: "lendya-eugene", RAILWAY_SERVICE_ID: "69ec5f9c-21cd-4ed8-baa2-0a0761fa738d",
    REGISTRATION_PHONE_ENCRYPTION_KEY: phoneKey.toString("base64"),
  };
  delete preview.RECOVERY_EMAIL_ENCRYPTION_KEY;
  return { root, phoneKey, primary, preview };
}

test("both reviewed sites require separate phone consent and the preview never falls back to the mail key", () => {
  const { root, phoneKey, primary, preview } = phoneSites();
  for (const invalid of [
    { RAILWAY_SERVICE_ID: primary.RAILWAY_SERVICE_ID },
    { REGISTRATION_PHONE_ENCRYPTION_KEY: "bad" },
    { REGISTRATION_PHONE_ENCRYPTION_KEY: "", RECOVERY_EMAIL_ENCRYPTION_KEY: root.toString("base64") },
    { REGISTRATION_PHONE_ENCRYPTION_KEY: root.toString("base64"), RECOVERY_EMAIL_ENCRYPTION_KEY: root.toString("base64") },
    { STAGING_OWNER_DATABASE_URL: "present" },
  ]) {
    assert.equal(registrationPhoneEnabled({ ...preview, ...invalid }), false);
  }

  const approved = { phone: "+1 202 555 0142", phoneConsent: "unresolved-return-v1" };
  const canonical = "+12025550142";
  const seal = (version: number) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", phoneKey, nonce);
    cipher.setAAD(Buffer.from(`registration-phone:v${version}:42`));
    const data = Buffer.concat([cipher.update(canonical), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), data]);
  };
  const old = seal(1);
  const current = seal(2);
  const original = process.env;
  try {
    for (const env of [primary, preview]) {
      process.env = env;
      const origin = env.STAGING_ORIGIN!;
      const request = new Request(origin + "/api/auth/register", {
        method: "POST", headers: { origin, host: new URL(origin).host, "sec-fetch-site": "same-origin" },
      });
      assert.deepEqual(registrationContact(request, {}), {});
      assert.deepEqual(registrationContact(request, approved), { phone: canonical });
      for (const invalid of [
        { phone: canonical }, { ...approved, phoneConsent: true }, { ...approved, phone: {} },
        { ...approved, phoneConsent: "signup-required-v1" }, { ...approved, phone: "" },
      ]) {
        assert.ok("error" in registrationContact(request, invalid));
      }
      request.headers.set("origin", "https://other.example.test");
      assert.ok("error" in registrationContact(request, approved));
      assert.equal(openRegistrationPhone(42, 2, current), canonical);
      assert.equal(openRegistrationPhone(43, 2, current), null);
      assert.equal(openRegistrationPhone(42, 1, old), null);
      assert.equal(openRegistrationPhone(42, 2, old), null);
      assert.equal(openRegistrationPhone(42, 2, current.subarray(0, -1)), null);
    }
  } finally { process.env = original; }
});

test("dedicated phone keys work in both directions and never fall back on a bad override", async () => {
  const { primary, preview } = phoneSites();
  const dedicated = randomBytes(32).toString("base64");
  const mail = primary.RECOVERY_EMAIL_ENCRYPTION_KEY!;
  const canonical = "+12025550142";
  const sites = [primary, preview].map(site => ({ ...site, REGISTRATION_PHONE_ENCRYPTION_KEY: dedicated }));
  for (const site of sites) {
    for (const invalid of ["", "bad", dedicated + "\n", dedicated.slice(0, -1), mail]) {
      assert.equal(registrationPhoneEnabled({
        ...site, RECOVERY_EMAIL_ENCRYPTION_KEY: mail, REGISTRATION_PHONE_ENCRYPTION_KEY: invalid,
      }), false);
    }
  }
  assert.equal(registrationPhoneEnabled({
    ...preview, REGISTRATION_PHONE_ENCRYPTION_KEY: undefined, RECOVERY_EMAIL_ENCRYPTION_KEY: mail,
  }), false);

  // Exercise the actual insert path, capturing only its bound synthetic ciphertext.
  const original = process.env;
  try {
    for (const [sender, recipient] of [sites, [...sites].reverse()]) {
      process.env = sender;
      let payload = Buffer.alloc(0);
      const tx = {
        $queryRaw: async () => [{ allowed: true }],
        $executeRaw: async (_sql: TemplateStringsArray, id: number, bytes: Buffer) => {
          assert.equal(id, 42);
          payload = Buffer.from(bytes);
          return 1;
        },
      } as unknown as Parameters<typeof storeRegistrationPhone>[0];
      await storeRegistrationPhone(tx, 42, canonical);
      assert.equal(payload.includes(canonical), false);
      process.env = recipient;
      assert.equal(openRegistrationPhone(42, 2, payload), canonical);
      assert.equal(openRegistrationPhone(42, 1, payload), null);
      process.env = primary;
      assert.equal(openRegistrationPhone(42, 2, payload), null);
    }
  } finally { process.env = original; }
});
