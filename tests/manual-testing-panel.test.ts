import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { main, start } from "../scripts/testing-panel/launcher";
import {
  migrationFailure,
  openWorkspace,
  workspaceUrl,
} from "../scripts/testing-panel/workspace";
import { observedRequest } from "../scripts/testing-panel/controller";
import { withPreparationPhoto } from "./support/preparation-photo";
import type { Page } from "playwright";
import { expect } from "playwright/test";

// Observe the native dialog through a separate DevTools session. A Playwright
// "dialog" listener in this test would itself prevent the launcher regression.
async function chooseConfirmation(
  page: Page,
  button: string,
  message: RegExp,
  accept: boolean,
) {
  const observer = await page.context().newCDPSession(page);
  try {
    await observer.send("Page.enable");
    const opened = new Promise<string>((resolve) =>
      observer.once("Page.javascriptDialogOpening", (event) =>
        resolve(event.message),
      ),
    );
    const click = page
      .getByRole("button", { name: button, exact: true })
      .click();
    await Promise.all([
      click,
      opened.then(async (prompt) => {
        assert.match(prompt, message);
        // Verify the signed-in role is still available while the tester is deciding.
        // This also lets an accidental auto-dismiss take effect before the choice.
        const status = await page.request.get(
          new URL("/api/auth/me", page.url()).href,
        );
        try {
          assert.equal(status.status(), 200);
        } finally {
          await status.dispose();
        }
        await observer.send("Page.handleJavaScriptDialog", { accept });
      }),
    ]);
  } finally {
    await observer.detach();
  }
}

test("local bindings and reports omit bearer material", () => {
  assert.equal(
    observedRequest(
      "https://foreign.test/api/bookings/1",
      "http://localhost",
      "POST",
      403,
    ),
    null,
  );
  const event = observedRequest(
    "http://localhost/api/bookings/1/meetup/verify?qr=SECRET",
    "http://localhost",
    "POST",
    403,
  );
  assert.deepEqual(event, {
    action: "meetup/verify",
    booking: 1,
    method: "POST",
    status: 403,
  });
  assert.equal(
    observedRequest(
      "http://localhost/api/auth/login",
      "http://localhost",
      "POST",
      401,
    ),
    null,
  );
  assert.match(
    migrationFailure(
      "Migration name: 20261203120000_founder_rental_decisions\nError P3018 postgres://private\nDatabase error code: 42501",
    ).message,
    /P3018, PostgreSQL 42501/,
  );
  assert.doesNotMatch(migrationFailure("postgres://secret").message, /secret/);
  assert.throws(() => workspaceUrl("../other"));
  const saved = process.env.NODE_ENV;
  Reflect.set(process.env, "NODE_ENV", "production");
  try {
    assert.throws(() => workspaceUrl("0123456789abcdef01234567"));
  } finally {
    if (saved === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Reflect.set(process.env, "NODE_ENV", saved);
  }
});

test(
  "owned workspace, isolated sessions, selected booking and preserved evidence",
  { timeout: 300000 },
  async (t) => {
    const headless = process.env.MANUAL_PANEL_VISIBLE_TEST !== "1";
    const session = await start(undefined, headless);
    const { w, windows, origin, fixture } = session;
    let preserved = false;
    try {
      const owner = await windows.open("OWNER"),
        renter = await windows.open("RENTER"),
        admin = await windows.open("ADMIN");
      assert.notEqual(owner.context(), renter.context());
      const identity = async (p: Page) =>
        (await (await p.context().request.get(origin + "/api/auth/me")).json())
          .user;
      for (const [role, page] of [
        ["OWNER", owner],
        ["RENTER", renter],
        ["ADMIN", admin],
      ] as const)
        assert.equal((await identity(page)).id, fixture.ids[role]);
      const call = (action: string, arg?: unknown) =>
        admin.evaluate(
          ([a, b]) =>
            (
              window as unknown as {
                manualPanel: (
                  action: unknown,
                  arg: unknown,
                ) => Promise<{ facts: { status: string }; listing: number }>;
              }
            ).manualPanel(a, b),
          [action, arg],
        );
      assert.equal(
        (
          await renter.context().request.get(origin + "/api/admin/bookings")
        ).status(),
        403,
      );
      assert.equal(
        (
          await (
            await renter
              .context()
              .request.get(origin + "/heritage/plate-tool.webp")
          ).body()
        ).length > 1000,
        true,
      );
      const listingUrl = renter.url();
      const ownerProfile = `/profile/${fixture.ids.OWNER}?role=owner`;
      await renter.locator(`a[href="${ownerProfile}"]`).filter({ hasText: "Test OWNER" }).click();
      await renter.waitForURL(origin + ownerProfile);
      await expect(renter.getByRole("heading", { name: "Test OWNER", exact: true })).toBeVisible();
      await renter.goBack();
      await expect(renter).toHaveURL(listingUrl);

      // Chromium exposes the native picker in a browser surface outside the document.
      // Count trusted pointer invocations while still calling the real browser picker.
      for (const label of ["Start date", "End date"]) {
        const field = renter.getByLabel(label);
        await field.evaluate((input: HTMLInputElement) => {
          const realShow = input.showPicker.bind(input);
          input.showPicker = () => {
            realShow();
            input.dataset.pickerCalls = String(Number(input.dataset.pickerCalls ?? 0) + 1);
          };
        });
        const bounds = await field.boundingBox();
        assert.ok(bounds);
        for (const x of [bounds.width / 2, bounds.width - 15]) {
          await field.click({ position: { x, y: bounds.height / 2 } });
          await renter.keyboard.press("Escape");
        }
        assert.equal(await field.getAttribute("data-picker-calls"), "2");
        const beforeKeyboardEdit = "2035-01-13T09:22";
        await field.fill(beforeKeyboardEdit);
        await field.focus();
        await renter.keyboard.press("ArrowUp");
        const edited = await field.inputValue();
        assert.match(edited, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Keyboard entry retains a complete date and time");
        assert.notEqual(edited, beforeKeyboardEdit, "Arrow keys change the focused native date or time segment");
        assert.equal(await field.getAttribute("data-picker-calls"), "2", "Keyboard editing must not open the popup");
      }
      // The inputs represent Taipei wall time, irrespective of the test machine.
      const taipeiTomorrow = new Date(Date.now() + 32 * 3600000);
      const startAt = taipeiTomorrow.toISOString().slice(0, 16);
      const endAt = new Date(taipeiTomorrow.getTime() + 86400000)
        .toISOString()
        .slice(0, 16);
      await renter.getByLabel("Start date").fill(startAt);
      await renter.getByLabel("End date").fill(endAt);
      await renter
        .getByRole("button", { name: "Choose meeting station" })
        .click();
      await renter
        .getByRole("button", { name: /^Taipei Main Station ·/ })
        .click();
      await renter
        .getByRole("button", { name: "Confirm meeting station" })
        .click();
      await renter.getByRole("button", { name: "Review quotation" }).click();
      await expect(renter.getByRole("heading", { name: "Request summary" })).toBeVisible();
      await expect(renter.getByLabel("Start date")).toHaveValue(startAt);
      await expect(renter.getByLabel("End date")).toHaveValue(endAt);
      await expect(renter.getByText(/billable days ×/)).toBeHidden();
      await renter.getByText("Daily rate breakdown", { exact: true }).click();
      await expect(renter.getByText(/billable days ×/)).toBeVisible();
      await renter
        .getByRole("button", { name: "Confirm and submit request" })
        .click();
      await renter.waitForURL(/\/bookings\/\d+$/);
      const id = Number(new URL(renter.url()).pathname.split("/").pop());
      await assert.rejects(call("follow", id + 99999));
      await admin.getByLabel("Workspace bookings").selectOption(String(id));
      await chooseConfirmation(
        admin,
        "Follow in all windows",
        /Navigate the role windows/,
        false,
      );
      assert.equal(owner.url(), origin + "/listings/" + fixture.listing);
      await chooseConfirmation(
        admin,
        "Follow in all windows",
        /Navigate the role windows/,
        true,
      );
      await admin
        .getByText("Following booking #" + id, { exact: false })
        .waitFor({ timeout: 30000 });
      assert.equal(new URL(renter.url()).pathname, "/bookings/" + id);
      assert.equal(new URL(owner.url()).pathname, "/bookings/" + id);
      await expect
        .poll(
          () =>
            admin
              .context()
              .pages()
              .some((p) => p.url() === origin + "/admin/bookings/" + id),
          { timeout: 30000 },
        )
        .toBe(true);
      await expect
        .poll(
          () =>
            admin
              .getByRole("button", { name: "Follow in all windows" })
              .isEnabled(),
          { timeout: 30000 },
        )
        .toBe(true);
      assert.match(await owner.title(), /^OWNER · /);
      assert.match(await renter.title(), /^RENTER · /);
      const incoming = owner.url();
      await owner.getByRole("link", { name: "Test RENTER", exact: true }).click();
      await owner.waitForURL(origin + "/profile/" + fixture.ids.RENTER);
      await expect(owner.getByRole("heading", { name: "Test RENTER", exact: true })).toBeVisible();
      await owner.goBack();
      await expect(owner).toHaveURL(incoming);
      await expect(owner.getByRole("button", { name: "Accept request", exact: true })).toBeEnabled();
      const state = await call("poll");
      assert.equal(state.facts.status, "PENDING");
      await owner.close();
      const reopened = await windows.open("OWNER");
      assert.equal((await identity(reopened)).id, fixture.ids.OWNER);
      assert.equal(
        (await w.db.query('SELECT count(*)::int AS n FROM "User"')).rows[0].n,
        3,
      );
      const accept = (page: Page) =>
        page.evaluate(async (booking) => {
          const response = await fetch("/api/bookings/" + booking, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "accept" }),
          });
          return response.status;
        }, id);
      assert.equal(await accept(renter), 403);
      assert.equal((await call("poll")).facts.status, "PENDING");
      await expect
        .poll(() =>
          reopened
            .getByRole("button", { name: "Accept request", exact: true })
            .isEnabled(),
        )
        .toBe(true);
      await chooseConfirmation(
        reopened,
        "Accept request",
        /Confirm accept booking/,
        false,
      );
      assert.equal((await call("poll")).facts.status, "PENDING");
      await chooseConfirmation(
        reopened,
        "Accept request",
        /Confirm accept booking/,
        true,
      );
      await reopened
        .getByRole("button", { name: "Submit owner handoff", exact: true })
        .waitFor();
      assert.equal((await call("poll")).facts.status, "CONFIRMED");
      await assert.rejects(
        call("capture", {
          actor: "RENTER",
          expected: "postgres://secret",
          happened: "Code expired",
        }),
      );
      await call("capture", {
        actor: "RENTER",
        expected: "Booking request saved",
        happened: "Page did not update",
      });
      const report = (await readdir(w.dir)).find((s) =>
        s.startsWith("problem-"),
      )!;
      const text = await readFile(path.join(w.dir, report), "utf8");
      const captured = JSON.parse(text);
      assert.equal(captured.booking, id);
      assert.equal(captured.persisted.status, "CONFIRMED");
      assert.ok(
        captured.observed.some(
          (event: { actor: string; status: number }) =>
            event.actor === "RENTER" && event.status === 403,
        ),
      );
      for (const hidden of [
        w.keys.runtime,
        w.keys.qr,
        ...Object.values(w.keys.passwords),
        w.url.toString(),
        "p2p_session",
      ])
        assert.equal(text.includes(hidden), false);
      const form = reopened.locator("form").filter({
        has: reopened.getByRole("button", { name: "Submit owner handoff" }),
      });
      for (const field of await form.getByRole("combobox").all())
        await field.selectOption({ index: 1 });
      await form
        .getByLabel("Condition notes")
        .fill("Synthetic drill checked before pickup.");
      await form.getByRole("checkbox").check();
      const submitHandoff = form.getByRole("button", { name: "Submit owner handoff" });
      assert.equal(await submitHandoff.isDisabled(), true);
      const sample = withPreparationPhoto({}).get("cameraPhoto") as File;
      await form.getByLabel("Additional photos from your device", { exact: false }).setInputFiles({
        name: "scratch.png", mimeType: sample.type, buffer: Buffer.from(await sample.arrayBuffer()),
      });
      assert.equal(await submitHandoff.isDisabled(), true);
      // Only this browser test supplies video frames. The launcher uses the device camera.
      await reopened.bringToFront();
      await reopened.evaluate(() => {
        Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
          configurable: true,
          async value() { throw new DOMException("Denied", "NotAllowedError"); },
        });
      });
      await form.getByRole("button", { name: "Open preparation camera" }).click();
      await form.getByRole("alert").filter({ hasText: "Allow camera access" }).waitFor();
      assert.equal(await submitHandoff.isDisabled(), true);
      await reopened.evaluate(() => {
        Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
          configurable: true,
          async value() { throw new DOMException("Device in use", "NotReadableError"); },
        });
      });
      await form.getByRole("button", { name: "Retry preparation camera" }).click();
      await expect(form.getByRole("alert")).toContainText("camera is busy");
      await expect(form.getByLabel("Condition notes")).toHaveValue("Synthetic drill checked before pickup.");
      await expect(form.getByRole("checkbox")).toBeChecked();
      await expect(form.getByText("scratch.png", { exact: false }).first()).toBeVisible();
      await reopened.evaluate(() => {
        Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
          configurable: true,
          async value() {
            const canvas = document.createElement("canvas");
            canvas.width = 64;
            canvas.height = 48;
            const context = canvas.getContext("2d")!;
            const stream = canvas.captureStream(10);
            const timer = setInterval(() => {
              if (!stream.active) return clearInterval(timer);
              context.fillStyle = "blue";
              context.fillRect(0, 0, canvas.width, canvas.height);
            }, 80);
            return stream;
          },
        });
      });
      for (let attempt = 0; attempt < 2; attempt++) {
        await form.getByRole("button", { name: attempt === 0 ? "Retry preparation camera" : "Open preparation camera" }).click();
        await form.getByRole("button", { name: "Take photo", exact: true }).click();
        await form.getByAltText("Preparation photo 1").waitFor();
        if (attempt === 0) {
          await form.getByRole("button", { name: "Remove photo 1" }).click();
          assert.equal(await submitHandoff.isDisabled(), true);
        }
      }
      const [handoff] = await Promise.all([
        reopened.waitForResponse(response =>
          response.url() === origin + "/api/bookings/" + id + "/handoff" &&
          response.request().method() === "POST"
        ),
        chooseConfirmation(
          reopened,
          "Submit owner handoff",
          /condition record will be saved permanently/,
          true,
        ),
      ]);
      assert.equal(handoff.status(), 200, await handoff.text());
      await expect
        .poll(async () => (await call("poll")).facts.status)
        .toBe("HANDOFF_PENDING");
      const custody = (
        await w.db.query(
          'SELECT "pickupAt" FROM "RentalCustody" WHERE "bookingId"=$1',
          [id],
        )
      ).rows[0];
      assert.equal(custody.pickupAt, null);
      await renter.reload();
      await renter.getByAltText("Owner handoff condition photo 2").waitFor();
      await renter.getByText("Required camera photo", { exact: true }).waitFor();
      await renter.getByText("Supporting photo", { exact: true }).waitFor();
      const photos = (await w.db.query(
        'SELECT id, "createdAt", "preparationRole" FROM "BookingEvidencePhoto" WHERE "bookingId"=$1 AND stage=$2',
        [id, "HANDOFF_OWNER"],
      )).rows;
      assert.deepEqual(photos.map(photo => photo.preparationRole).sort(), ["CAMERA", "SUPPORTING"]);
      for (const photo of photos) {
        assert.ok(photo.createdAt instanceof Date);
        const url = origin + "/api/bookings/" + id + "/evidence/" + photo.id;
        for (const participant of [renter, reopened])
          assert.equal((await participant.request.get(url)).status(), 200);
      }
      // Hold the selected booking's read across the actual switch to listing two.
      const reachedDetail = Promise.withResolvers<void>();
      const releaseDetail = Promise.withResolvers<void>();
      const client = admin.context().request;
      const get = client.get.bind(client);
      const delayed = t.mock.method(
        client,
        "get",
        async (...args: Parameters<typeof get>) => {
          if (args[0] === origin + "/api/admin/bookings/" + id) {
            reachedDetail.resolve();
            await releaseDetail.promise;
          }
          return get(...args);
        },
      );
      const oldRefresh = call("poll");
      try {
        await reachedDetail.promise;
        await chooseConfirmation(
          admin,
          "Start another rental",
          /Navigate the role windows/,
          true,
        );
        await renter.waitForURL((url) => url.pathname.startsWith("/listings/"));
      } finally {
        delayed.mock.restore();
        releaseDetail.resolve();
      }
      const oldState = await oldRefresh;
      assert.equal(oldState.facts.status, "HANDOFF_PENDING");
      assert.equal(oldState.listing, fixture.listing);
      await expect
        .poll(async () => (await call("poll")).listing)
        .not.toBe(fixture.listing);

      assert.equal(
        (await w.db.query('SELECT status FROM "Booking" WHERE id=$1', [id]))
          .rows[0].status,
        "HANDOFF_PENDING",
      );
      await assert.rejects(openWorkspace(w.id));
      const second = await start(undefined, headless);
      try {
        assert.notEqual(second.origin, origin);
        assert.notEqual(second.w.email("RENTER"), w.email("RENTER"));
        assert.equal(
          (
            await renter.context().request.get(second.origin + "/api/auth/me")
          ).status(),
          401,
        );
        const secondAdmin = await second.windows.open("ADMIN");
        assert.equal(
          (
            await secondAdmin.context().request.get(origin + "/api/auth/me")
          ).status(),
          401,
        );
      } finally {
        await second.close(true);
      }
      assert.equal((await identity(renter)).id, fixture.ids.RENTER);
      await admin.goto(origin + "/login");
      await assert.rejects(call("another"), /origin denied/);
      await admin.route("http://foreign.localhost/probe", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<title>Foreign origin</title>",
        }),
      );
      await admin.goto("http://foreign.localhost/probe");
      await assert.rejects(call("another"), /origin denied/);
      await windows.open("ADMIN");
      assert.equal((await call("poll")).facts, null);
      await session.close(false);
      preserved = true;
      const resumed = await start(w.id, headless);
      try {
        assert.deepEqual(resumed.fixture.ids, fixture.ids);
        assert.equal(
          (await resumed.w.db.query('SELECT count(*)::int AS n FROM "User"'))
            .rows[0].n,
          3,
        );
      } finally {
        await resumed.close(true);
      }
    } finally {
      if (!preserved) await session.close(false);
    }
  },
);

test(
  "a failing migration stops startup and ownership mismatch prevents cleanup",
  { timeout: 90000 },
  async () => {
    const created = await openWorkspace();
    try {
      await created.db.query("CREATE SCHEMA founder_decision");
    } finally {
      await created.db.end();
      await created.admin.end();
    }
    try {
      await assert.rejects(
        start(created.id, true),
        /20261203120000_founder_rental_decisions.*(?:P3018|aborted transaction)/,
      );
      const w = await openWorkspace(created.id);
      try {
        assert.equal(
          (
            await w.db.query(
              "SELECT to_regclass('manual_panel.listing') AS fixture",
            )
          ).rows[0].fixture,
          null,
        );
        const database = w.url.pathname.slice(1);
        await w.admin.query('COMMENT ON DATABASE "' + database + '" IS NULL');
        try {
          await assert.rejects(w.cleanup(), /ownership marker/);
          assert.equal(
            (
              await w.admin.query(
                "SELECT count(*)::int AS n FROM pg_database WHERE datname=$1",
                [database],
              )
            ).rows[0].n,
            1,
          );
        } finally {
          await w.admin.query(
            'COMMENT ON DATABASE "' +
              database +
              "\" IS 'hustlen-mrt-test:" +
              w.id +
              "'",
          );
        }
      } finally {
        await w.db.end();
        await w.admin.end();
      }
    } finally {
      await main(["--clean", created.id]);
    }
  },
);
