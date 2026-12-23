import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { expect } from "playwright/test";
import { launchBrowser } from "./support/browser";

const updatedAt = "2026-12-23T04:25:12.301Z";
const cases = [
  { kind: "account", id: 31, endpoint: "/api/admin/users/31/status", field: "status",
    fixed: { expectedStatus: "ACTIVE" }, options: [{ value: "SUSPENDED", label: "Suspend account" }] },
  { kind: "listing", id: 72, endpoint: "/api/admin/listings/72/moderation", field: "restricted",
    fixed: { expectedRestricted: false }, options: [{ value: "true", label: "Restrict listing" }] },
];

for (const { kind, id, ...props } of cases) {
  test(`Admin ${kind} deletion needs the feature, exact confirmation and a reason`, async t => {
    // Mount the real component twice with the same moderation options. Only
    // the first form gets the server's staging-only deletion capability.
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(), loader: "tsx",
        contents: `
          import { createRoot } from "react-dom/client";
          import { AdminActionForm } from "./components/admin/action-form";
          const props = ${JSON.stringify(props)};
          createRoot(document.querySelector("main")).render(<>
            <AdminActionForm {...props} title="Enabled" method="PATCH"
              deletion={${JSON.stringify({ kind, id, updatedAt })}} />
            <AdminActionForm {...props} title="Disabled" method="PATCH" />
          </>);`,
      },
      plugins: [{
        name: "router-stub",
        setup(builder) {
          builder.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "router", namespace: "stub" }));
          builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: "export const useRouter = () => ({ refresh() { document.title += 'refreshed'; } });",
          }));
        },
      }],
      jsx: "automatic", platform: "browser", bundle: true, write: false,
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    const origin = "https://admin.example.test";
    const conflict = "Finish outstanding bookings, returns, disputes and bills before deletion.";
    const requests: unknown[] = [], prompts: string[] = [];
    let approve = false;
    page.on("dialog", async dialog => {
      prompts.push(dialog.message());
      if (approve) await dialog.accept();
      else await dialog.dismiss();
    });
    await page.route("**/*", async route => {
      const req = route.request();
      if (req.url() === origin + "/" && req.method() === "GET")
        return route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" });
      if (req.url() !== origin + props.endpoint || req.method() !== "PATCH") return route.abort();
      requests.push(req.postDataJSON());
      return requests.length === 1
        ? route.fulfill({ status: 409, json: { error: conflict } })
        : route.fulfill({ json: { ok: true } });
    });
    await page.goto(origin);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const disabled = page.getByRole("group", { name: "Disabled" });
    await expect(disabled.getByRole("combobox")).toBeEnabled();
    await expect(disabled.locator("option")).toHaveText([props.options[0].label]);
    await expect(disabled.getByLabel(/Type DELETE/)).toHaveCount(0);

    const form = page.getByRole("group", { name: "Enabled" });
    const decision = form.getByRole("combobox");
    await expect(decision).toHaveValue(props.options[0].value);
    await decision.selectOption({ label: `Delete ${kind}` });
    const phrase = `DELETE #${id}`;
    const confirmation = form.getByLabel(`Type ${phrase} to confirm`);
    const reason = form.getByLabel("Required administrative reason");
    const submit = form.getByRole("button", { name: `Delete ${kind}` });
    await expect(form).toContainText("Rental history, evidence and audit records are retained.");
    await confirmation.fill(phrase);
    await submit.click();
    await expect(reason).toBeFocused();
    await reason.fill("Synthetic test request");
    await confirmation.fill(`DELETE #${id + 1}`);
    await submit.click();
    await expect(page.getByRole("alert")).toHaveText(`Type ${phrase} to confirm.`);
    assert.deepEqual(prompts, []);
    await confirmation.fill(phrase);
    await submit.click();
    assert.deepEqual(prompts, [`Permanently delete ${kind} #${id}? You cannot undo this.`]);
    assert.deepEqual(requests, []);
    approve = true;
    await submit.click();
    await expect(page.getByRole("alert")).toHaveText(conflict);
    await expect(submit).toBeEnabled();
    assert.equal(await page.title(), "");
    const expected = { action: "DELETE", confirmation: phrase, expectedUpdatedAt: updatedAt,
      reason: "Synthetic test request" };
    assert.deepEqual(requests, [expected]);
    await submit.click();
    await expect(page.getByRole("status")).toHaveText("Decision saved and audit record created.");
    await expect(page).toHaveTitle("refreshed");
    assert.deepEqual(requests, [expected, expected]);
  });
}
