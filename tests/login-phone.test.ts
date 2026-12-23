import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { expect } from "playwright/test";
import { localeCookie } from "../lib/i18n/core";
import { launchBrowser } from "./support/browser";

test("login only sends an optional private contact after opt-in", async t => {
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
    if (request.method() === "POST" && request.url() === origin + "/api/auth/login") {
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
  await expect(phone).toHaveJSProperty("required", false);

  const credentials = { email: "member@example.test", password: "synthetic-entry" };
  const number = "+1 202 555 0142";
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
    await optIn.uncheck();
    await expect(phone).toHaveCount(0);
    const submit = page.locator('button[type="submit"]');
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("Test response");
    await optIn.check();
    await expect(phone).toHaveValue("");
    await phone.fill("  " + number + "  ");
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("Test response");
    assert.equal(page.url(), origin + "/login?enabled");
    assert.deepEqual(requests.splice(0), [credentials, { ...credentials, phone: number }]);
  }
});
