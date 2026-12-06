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
import type { Page } from "playwright";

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
  async () => {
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
      const station = (
        await w.db.query(
          'SELECT "stationId" FROM "ListingStation" WHERE "listingId"=$1',
          [fixture.listing],
        )
      ).rows[0].stationId;
      const data = {
        listingId: fixture.listing,
        meetingStationId: station,
        startAt: new Date(Date.now() + 3600000).toISOString(),
        endAt: new Date(Date.now() + 90000000).toISOString(),
      };
      const response = await renter
        .context()
        .request.post(origin + "/api/bookings", {
          headers: { Origin: origin },
          data,
        });
      assert.equal(response.status(), 201);
      const id = (await response.json()).booking.id;
      await assert.rejects(call("follow", id + 99999));
      await call("follow", id);
      assert.equal(new URL(renter.url()).pathname, "/bookings/" + id);
      assert.equal(new URL(owner.url()).pathname, "/bookings/" + id);
      assert.ok(
        admin
          .context()
          .pages()
          .some((p) => p.url() === origin + "/admin/bookings/" + id),
      );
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
      assert.equal(await accept(reopened), 200);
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
      await call("another");
      assert.notEqual((await call("poll")).listing, fixture.listing);
      assert.equal(
        (await w.db.query('SELECT status FROM "Booking" WHERE id=$1', [id]))
          .rows[0].status,
        "CONFIRMED",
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
