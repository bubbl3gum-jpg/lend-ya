import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { expect, type Page } from "playwright/test";
import { launchBrowser } from "./support/browser";
import { professorApp } from "./support/professor-app";

test("Only Admin can grant credits, and retrying a lost confirmation credits the selected member once", async t => {
  const { workspace, ids, base } = await professorApp(t);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  // Each newPage gets an isolated cookie jar.
  const page = () => browser.newPage({
    baseURL: base, viewport: { width: 1440, height: 980 }, colorScheme: "light",
  });
  const admin = await page(), bob = await page(), alice = await page();
  const capture = async (p: Page, filename: string) => {
    if (process.env.WALLET_SCREENSHOTS === "1") {
      await p.screenshot({ fullPage: true, caret: "initial", animations: "disabled", path: path.join(workspace.dir, filename + ".png") });
    }
  };
  const narrow = async (p: Page) => {
    await p.setViewportSize({ width: 390, height: 844 });
    await p.emulateMedia({ colorScheme: "dark" });
    const fits = await p.evaluate(async () => {
      await document.fonts.ready;
      return document.documentElement.scrollWidth <= window.innerWidth;
    });
    assert.ok(fits, new URL(p.url()).pathname + " overflows at 390px");
  };
  const endpoint = "/api/admin/wallet";
  const reason = "Camping equipment demonstration";
  const grant = { userId: ids.RENTER, amount: "1000", reason, requestId: randomUUID() };
  const post = (p: Page, data: object = grant, origin = base) =>
    p.request.post(endpoint, { headers: { Origin: origin }, data });
  assert.equal((await post(bob)).status(), 401);
  for (const [p, role] of [[admin, "ADMIN"], [bob, "RENTER"], [alice, "OWNER"]] as const) {
    const login = await p.request.post("/api/auth/login", {
      headers: { Origin: base },
      data: { email: workspace.email(role), password: workspace.keys.passwords[role] },
    });
    assert.equal(login.status(), 200);
    assert.equal((await login.json()).user.id, ids[role]);
  }
  assert.equal((await post(bob)).status(), 403);
  assert.equal((await post(alice)).status(), 403);
  assert.equal((await post(admin, grant, "https://unrelated.invalid")).status(), 403);
  assert.equal((await admin.request.post(endpoint, { data: grant })).status(), 403);
  for (const amount of ["0", "-1", "1.001"]) {
    assert.equal((await post(admin, { ...grant, amount })).status(), 400);
  }

  const available = (p: Page) =>
    p.locator("dt").filter({ hasText: /^Available balance$/ }).locator("..").locator("dd");
  await bob.goto("/dashboard");
  await bob.getByRole("link", { name: "Wallet", exact: true }).click();
  await bob.waitForURL("**/account/wallet");
  await expect(available(bob)).toHaveText("0.00 credits");
  await admin.goto("/admin");
  await admin.getByRole("link", { name: "Wallet", exact: true }).click();
  await admin.waitForURL("**/admin/wallet");
  await expect(admin.getByRole("heading", { name: "Member wallets" })).toBeVisible();
  await admin.getByLabel("Find a member").fill("#" + ids.RENTER);
  await admin.getByRole("button", { name: "Search", exact: true }).click();
  await expect(admin.getByRole("link", { name: /bob@example\.test/i })).toBeVisible();
  await expect(admin.getByRole("link", { name: /alice@example\.test/i })).toHaveCount(0);
  await admin.getByLabel("Find a member").fill(workspace.email("RENTER"));
  await admin.getByRole("button", { name: "Search", exact: true }).click();
  await admin.waitForURL(url => url.searchParams.get("q") === workspace.email("RENTER"));
  await admin.getByRole("link", { name: /bob@example\.test/i }).click();
  await admin.waitForURL(url => url.searchParams.get("userId") === String(ids.RENTER));
  await capture(admin, "wallet-empty");
  await admin.getByLabel("Amount (credits)").fill(grant.amount);
  await admin.getByLabel("Reason", { exact: true }).fill(reason);
  await admin.getByRole("button", { name: "Review grant" }).click();
  const confirm = admin.getByRole("button", { name: "Confirm grant" });
  await expect(confirm).toBeVisible();
  await capture(admin, "wallet-review");
  await bob.reload();
  await expect(available(bob)).toHaveText("0.00 credits");

  // Commit the actual grant, then lose just its response. Retrying must use
  // the original key, including when the first response never reached the UI.
  let submitted: typeof grant | undefined;
  let firstId: string | undefined;
  await admin.route("**" + endpoint, async route => {
    submitted = route.request().postDataJSON();
    const saved = await route.fetch();
    assert.equal(saved.status(), 200);
    const result = await saved.json();
    assert.equal(result.replayed, false);
    firstId = result.id;
    await route.abort("connectionfailed");
  }, { times: 1 });
  await confirm.click();
  const retry = admin.getByRole("button", { name: "Retry this grant" });
  await expect(retry).toBeVisible();
  assert.ok(submitted && firstId);
  const [response] = await Promise.all([
    admin.waitForResponse(r => r.url() === base + endpoint && r.request().method() === "POST"),
    retry.click(),
  ]);
  assert.equal(response.status(), 200);
  assert.deepEqual(response.request().postDataJSON(), submitted);
  const replay = await response.json();
  assert.equal(replay.replayed, true);
  assert.equal(replay.id, firstId);
  assert.equal(replay.available, "1000.00");
  await expect(admin.getByRole("status").filter({ hasText: "Grant confirmed" })).toBeVisible();
  assert.equal((await post(admin, { ...submitted, amount: "1001" })).status(), 409);
  const history = admin.getByRole("region", { name: "Wallet history" });
  await expect(history.getByText(reason, { exact: true })).toBeVisible();
  await admin.reload();
  await expect(history.getByText(reason, { exact: true })).toHaveCount(1);
  await expect(history.getByText("Admin #" + ids.ADMIN, { exact: true })).toBeVisible();
  await capture(admin, "wallet-admin");
  await narrow(admin);
  await capture(admin, "wallet-admin-narrow");

  await history.getByRole("link", { name: "View all grants in Audit Logs" }).click();
  await admin.waitForURL(url => url.pathname === "/admin/audit-logs" && url.searchParams.get("targetId") === String(ids.RENTER));
  await expect(admin.getByText(reason, { exact: true })).toBeVisible();
  await expect(admin.getByText("Simulated credit grant", { exact: true })).toBeVisible();

  await bob.getByRole("button", { name: "Refresh balance" }).click();
  await expect(available(bob)).toHaveText("1,000.00 credits");
  await bob.reload();
  await expect(available(bob)).toHaveText("1,000.00 credits");
  await expect(bob.getByText("Admin grant", { exact: true })).toHaveCount(1);
  await expect(bob.getByText(reason)).toHaveCount(0);
  await capture(bob, "wallet-member");
  await bob.getByRole("combobox", { name: "Language", exact: true }).selectOption("zh-TW");
  await expect(bob.getByText("1,000.00 點", { exact: true })).toBeVisible();
  await expect(bob.getByText("管理員發放點數", { exact: true })).toBeVisible();
  await narrow(bob);
  await capture(bob, "wallet-member-narrow");

  await alice.goto("/account/wallet?userId=" + ids.RENTER);
  await expect(available(alice)).toHaveText("0.00 credits");
  await expect(alice.getByText("Admin grant", { exact: true })).toHaveCount(0);
  await alice.goto("/admin/wallet?userId=" + ids.RENTER);
  await expect(alice.getByLabel("Amount (credits)")).toHaveCount(0);
  await expect(alice.getByText(reason)).toHaveCount(0);

  // A new member is also eligible. Two concurrent identical requests create
  // only one entry, even if neither caller saw the other's response.
  const newcomer = await page();
  const signup = await newcomer.request.post("/api/auth/register", {
    headers: { Origin: base },
    data: { email: randomUUID() + "@fixture.test", name: "New member", password: randomUUID() },
  });
  assert.equal(signup.status(), 201);
  const fresh = { ...grant, userId: (await signup.json()).user.id, requestId: randomUUID(), amount: "20.50" };
  const results = await Promise.all([post(admin, fresh), post(admin, fresh)]);
  for (const result of results) assert.equal(result.status(), 200);
  const receipts = await Promise.all(results.map(r => r.json()));
  assert.equal(receipts[0].id, receipts[1].id);
  assert.deepEqual(receipts.map(r => r.replayed).sort(), [false, true]);
  for (const receipt of receipts) assert.equal(receipt.available, "20.50");
});
