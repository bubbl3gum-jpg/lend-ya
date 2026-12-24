import assert from "node:assert/strict";

// Existing suites use both Playwright entry points, with different locked versions.
type Page = import("@playwright/test").Page | import("playwright").Page;

// Compute fixtures in Taipei even when the browser and the test runner are elsewhere.
export function nextTaipeiMonth(day: number) {
  const local = new Date(Date.now() + 8 * 3600000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, day))
    .toISOString().slice(0, 10);
}

export async function editRentalTime(page: Page, endpoint: "pickup" | "return", time: string) {
  const form = page.locator(".rental-request");
  const [hour, minute] = time.split(":");
  const label = endpoint === "pickup" ? /^(Pickup hour|取件小時)$/ : /^(Return hour|歸還小時)$/;
  const minutes = endpoint === "pickup" ? /^(Pickup minute|取件分鐘)$/ : /^(Return minute|歸還分鐘)$/;
  await form.locator(`button[data-endpoint="${endpoint}"]`).click();
  await form.getByLabel(label).fill(hour);
  await form.getByLabel(minutes).fill(minute);
  await form.getByRole("button", { name: /^(Done|完成)$/ }).click();
}

/** Select via the real in-page grid. Fixtures start in this or the following month. */
export async function selectRentalPeriod(
  page: Page,
  pickup = nextTaipeiMonth(7) + "T10:00",
  handback = nextTaipeiMonth(8) + "T10:00",
) {
  const form = page.locator(".rental-request");
  await form.locator("button[data-date]").first().waitFor({ state: "visible" });
  assert.equal(await form.locator('input[type="datetime-local"], input[type="date"], input[type="time"]').count(), 0);
  for (const value of [pickup, handback]) {
    const day = form.locator(`button[data-date="${value.slice(0, 10)}"]`);
    if (!(await day.count())) await form.getByRole("button", { name: /^(Next month|下個月)$/ }).click();
    await day.click();
  }
  await editRentalTime(page, "pickup", pickup.slice(11));
  await editRentalTime(page, "return", handback.slice(11));
}
