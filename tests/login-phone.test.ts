import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { expect } from "playwright/test";
import { localeCookie } from "../lib/i18n/core";
import { signupContact } from "../lib/identity/registration-phone";
import { launchBrowser } from "./support/browser";

test("primary staging requires a private test phone on signup and omits it from login", async t => {
  // Mount the real forms independently of the deployment-only Railway gate.
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { LocaleProvider } from "./components/i18n/locale";
        import { AuthForm } from "./components/auth-form";
        createRoot(document.querySelector("main")).render(
          <LocaleProvider initialLocale="en">
            <AuthForm mode={location.pathname.slice(1)} allowPhone={location.search === "?enabled"} />
          </LocaleProvider>
        );`,
    },
    jsx: "automatic", platform: "browser", bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  const origin = "https://auth.example.test";
  const requests: unknown[] = [];
  await page.route("**/*", route => {
    const request = route.request();
    if (request.isNavigationRequest() && request.url().startsWith(origin + "/")) {
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" });
    }
    if (request.method() === "POST" && ["/api/auth/login", "/api/auth/register"].includes(new URL(request.url()).pathname)) {
      requests.push(request.postDataJSON());
      return route.fulfill({ status: 401, json: { error: "Test response" } });
    }
    return route.abort();
  });
  const optIn = page.getByRole("checkbox");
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
  await expect(phone).toHaveJSProperty("required", true);
  await expect(optIn).toHaveJSProperty("required", true);

  const credentials = { email: "member@example.test", password: "synthetic-entry" };
  const number = "+1 202 555 0142";
  for (const locale of ["en", "zh-TW"]) {
    await page.context().addCookies([{ name: localeCookie, value: locale, url: origin }]);
    await mount("/register?enabled");
    const submit = page.locator('button[type="submit"]');
    const email = page.locator('input[type="email"]');
    const password = page.locator('input[type="password"]');
    await expect(phone).toHaveAccessibleName(locale === "en" ? /required/i : /必填/);
    await expect(phone).toHaveAttribute("autocomplete", "off");
    await expect(phone).toHaveAccessibleDescription(locale === "en" ? /test number/i : /測試號碼/);
    await email.fill(credentials.email);
    await password.fill(credentials.password);
    await page.getByLabel("Full name").fill("Test");
    await submit.click();
    await expect(phone).toBeFocused();
    await optIn.check();
    await phone.fill(" " + number + " ");
    await expect(optIn).not.toBeChecked();
    await submit.click();
    await expect(optIn).toBeFocused();
    assert.equal(requests.length, 0);
    await optIn.check();
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("Test response");
    assert.deepEqual(requests.splice(0), [{ ...credentials, name: "Test", phone: number, phoneConsent: "private-test-v1" }]);

    await mount("/login?enabled");
    await expect(optIn).toHaveCount(0);
    await expect(phone).toHaveCount(0);
    await expect(email).toHaveJSProperty("required", true);
    await expect(password).toHaveJSProperty("required", true);
    await email.fill(credentials.email);
    await password.fill(credentials.password);
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("Test response");
    assert.equal(page.url(), origin + "/login?enabled");
    assert.deepEqual(requests.splice(0), [credentials]);
  }
});

test("photo-only preview accepts signup without a phone and rejects supplied contact", () => {
  const origin = "https://lendya-eugene-staging.up.railway.app";
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production", LENDYA_STAGING: "1",
    RAILWAY_SERVICE_NAME: "lendya-eugene", STAGING_ORIGIN: origin,
  };
  const request = new Request(origin + "/api/auth/register", {
    method: "POST", headers: { origin, host: new URL(origin).host },
  });
  assert.deepEqual(signupContact(request, { phone: null, phoneConsent: null }, env), {});
  for (const body of [{ phone: "+12025550142" }, { phoneConsent: "private-test-v1" }]) {
    const denied = signupContact(request, body, env);
    assert.ok("error" in denied && denied.status === 503);
  }
  const unavailable = signupContact(request, {}, { ...env, RAILWAY_SERVICE_NAME: "unknown" });
  assert.ok("error" in unavailable && unavailable.status === 503);
});
