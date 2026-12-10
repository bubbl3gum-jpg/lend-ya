import { withPreparationPhoto } from "./support/preparation-photo";
import { nextDevBundlerArgs } from "./support/next-bundler";
import {meetupFixture} from "./support/meetup-fixture";
import { connectTestDatabase } from "./support/test-database";
import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { openSync, closeSync } from "node:fs";
import { writeFile, unlink, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { Pool } from "pg";
import sharp from "sharp";
import { chromium, expect } from "@playwright/test";
import { checklistItems } from "../lib/rental-checklist";
import { boundedListingForm } from "../lib/listing-media";
const run = promisify(execFile);
type User = { id: number; cookie: string; email: string };
type Payload = {
  error: string;
  user: { id: number; role: string; name: string };
  listing: {
    id: number;
    category: string;
    categoryDetails: Record<string, string>;
    title: string;
    media: { id: number; url: string; kind: "PHOTO" | "VIDEO" }[];
    supportedStations: { station: { id: number } }[];
  };
  listings: { id: number }[];
  booking: {
    id: number;
    totalPrice: string;
    deposit: string;
    meetingStation: { id: number };
    status: string;
  };
  report: { id: number };
};
test(
  "Milestone 5: authentication, listing editing/upload privacy, CSRF, profiles and responsive marketplace",
  { timeout: 240000 },
  async (t) => {
    const ownedDatabase = await connectTestDatabase();
    await ownedDatabase.end();
    const db = process.env.TEST_DATABASE_URL;
    assert.ok(
      db && new URL(db).pathname.startsWith("/hustlen_test_"),
      "Use a separate disposable _mvp_test database.",
    );
    const pool = new Pool({ connectionString: db });
    const env = {
        ...process.env,
        DATABASE_URL: db,
        NODE_ENV: "development" as const,
      },
      port = Number(process.env.TEST_MVP_PORT ?? 3006),
      base = `http://localhost:${port}`,
      tag = randomUUID(),
      password = `Test-${randomUUID()}`,
      files: string[] = [];
    const log = openSync(
      process.env.TEST_MVP_LOG ?? path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "lend-ya-m5-server.log"),
      "w",
    );
    let server: ChildProcess | undefined,
      browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const stop = async () => {
      if (server && server.exitCode === null && server.signalCode === null) {
        const end = once(server, "exit");
        server.kill("SIGTERM");
        await end;
      }
    };
    const start = async (production = false) => {
      server = spawn(
        process.execPath,
        [
          "node_modules/next/dist/bin/next",
          production ? "start" : "dev",
          ...nextDevBundlerArgs(production),
          "--hostname",
          "localhost",
          "--port",
          String(port),
        ],
        {
          env: { ...env, NODE_ENV: production ? "production" : "development" },
          stdio: ["ignore", log, log],
        },
      );
      let ready = false;
      for (let i = 0; i < 60; i++) {
        if (server.exitCode !== null)
          throw new Error("MVP server stopped; see server log");
        try {
          if ((await fetch(base + "/api/listings")).ok) {
            ready = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(ready);
    };
    const api = async (
      url: string,
      cookie = "",
      method = "GET",
      body?: object | FormData,
      headers: Record<string, string> = {},
    ) => {
      const response = await fetch(base + url, {
          method,
          headers: {
            Cookie: cookie,
            ...(body instanceof FormData
              ? {}
              : { "Content-Type": "application/json" }),
            ...headers,
          },
          ...(body
            ? { body: body instanceof FormData ? body : JSON.stringify(body) }
            : {}),
          redirect: "manual",
        }),
        text = await response.text();
      return {
        status: response.status,
        text,
        json: (response.headers
          .get("content-type")
          ?.includes("application/json")
          ? JSON.parse(text)
          : {}) as Payload,
        headers: response.headers,
        cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "",
      };
    };
    const account = async (name: string) => {
      const email = `m5-${name}-${tag}@example.test`,
        r = await api("/api/auth/register", "", "POST", {
          name,
          email,
          password,
          role: "ADMIN",
          identityVerified: true,
        });
      assert.equal(r.status, 201, r.text);
      assert.equal(r.json.user.role, "USER");
      return { id: r.json.user.id, cookie: r.cookie, email };
    };
    const image = new Uint8Array(
      await sharp({
        create: { width: 20, height: 14, channels: 3, background: "green" },
      })
        .withMetadata()
        .png()
        .toBuffer(),
    );
    let stations: number[],
      owner: User,
      borrower: User,
      outsider: User,
      admin: User,
      listingId: number;
    let completedBookingId: number;
    const form = (
      photos = [new File([image], "item.png", { type: "image/png" })],
      video?: File,
    ) => {
      const f = new FormData();
      for (const [k, v] of Object.entries({
        title: `MVP item ${tag}`,
        description: "University demonstration item",
        category: "Electronics",
        condition: "Good",
        price: "12.34",
        deposit: "25.67",
        stationIds: JSON.stringify([stations[0]]),
      }))
        f.set(k, v);
      for (const photo of photos) f.append("photos", photo);
      if (video) f.set("video", video);
      return f;
    };
    const createListing = async (f = form()) => {
      const r = await api("/api/listings", owner.cookie, "POST", f);
      if (r.status === 201)
        r.json.listing.media.forEach((m) =>
          files.push(
            path.join(process.cwd(), "storage/listings", path.basename(m.url)),
          ),
        );
      return r;
    };
    try {
      await run(
        process.execPath,
        [
          "node_modules/prisma/build/index.js",
          "migrate",
          "deploy",
          "--config",
          "prisma7.config.ts",
        ],
        { env },
      );
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM "User"')).rows[0].n,
        0,
        "Dedicated MVP fixture database must start empty",
      );
      await start();
      owner = await account("owner");
      borrower = await account("borrower");
      outsider = await account("outsider");
      admin = await account("admin");
      await run(
        process.execPath,
        [
          "node_modules/tsx/dist/cli.mjs",
          "scripts/create-admin.ts",
          admin.email,
        ],
        { env },
      );
      stations = [];
      for (const n of [1, 2])
        stations.push(
          (
            await pool.query('SELECT id FROM "MrtStation" WHERE code=$1', [
              n === 1 ? "TPE" : "XIM",
            ])
          ).rows[0].id,
        );
      await t.test(
        "test runner refuses pre-existing data without clearing records",
        async () => {
          const before = (
            await pool.query(
              'SELECT id,name,role,"passwordHash" FROM "User" ORDER BY id',
            )
          ).rows;
          await assert.rejects(
            run(
              process.execPath,
              [
                "node_modules/tsx/dist/cli.mjs",
                "--test",
                "tests/mvp-security.test.ts",
              ],
              {
                env: {
                  ...env,
                  TEST_DATABASE_URL: db,
                  NODE_TEST_CONTEXT: undefined,
                  TEST_MVP_LOG: path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "lend-ya-m5-refusal.log"),
                },
              },
            ),
          );
          assert.deepEqual(
            (
              await pool.query(
                'SELECT id,name,role,"passwordHash" FROM "User" ORDER BY id',
              )
            ).rows,
            before,
          );
        },
      );
      await t.test(
        "registration, profile authorization, salted passwords, cookie/session hashing, expiry and isolated logout",
        async () => {
          assert.equal(
            (
              await api("/api/auth/register", "", "POST", {
                name: "Duplicate",
                email: owner.email.toUpperCase(),
                password,
              })
            ).status,
            409,
          );
          for (const body of [
            { name: "", email: "wrong", password: "short" },
            { name: "Test", email: "bad", password },
            { name: "Test", email: "valid@example.test", password: "short" },
          ])
            assert.equal(
              (await api("/api/auth/register", "", "POST", body)).status,
              400,
            );
          const users = (
            await pool.query(
              'SELECT id,role,"passwordHash","identityVerified" FROM "User" WHERE id=ANY($1::int[])',
              [[owner.id, borrower.id]],
            )
          ).rows;
          assert.ok(
            users.every(
              (u) =>
                u.role === "USER" &&
                !u.identityVerified &&
                /^scrypt\$/.test(u.passwordHash) &&
                !u.passwordHash.includes(password),
            ),
          );
          assert.notEqual(users[0].passwordHash, users[1].passwordHash);
          const login = await api("/api/auth/login", "", "POST", {
            email: owner.email,
            password,
          });
          assert.equal(login.status, 200);
          const cookie = login.headers.get("set-cookie")!;
          assert.match(cookie, /HttpOnly/i);
          assert.match(cookie, /SameSite=Lax/i);
          assert.equal(login.headers.get("cache-control"), "private, no-store");
          const token = login.cookie.split("=")[1],
            hash = createHash("sha256").update(token).digest("hex"),
            rows = (
              await pool.query(
                'SELECT "tokenHash" FROM "AuthSession" WHERE "userId"=$1',
                [owner.id],
              )
            ).rows;
          assert.ok(rows.some((r) => r.tokenHash === hash));
          assert.ok(rows.every((r) => r.tokenHash !== token));
          assert.equal(
            (
              await api("/api/auth/login", "", "POST", {
                email: owner.email,
                password: "Wrong password",
              })
            ).status,
            401,
          );
          assert.equal(
            (
              await api("/api/account", owner.cookie, "PATCH", {
                name: "Owner updated",
                userId: borrower.id,
                role: "ADMIN",
                identityVerified: true,
                trustScore: 100,
              })
            ).status,
            200,
          );
          assert.equal(
            (
              await pool.query('SELECT name FROM "User" WHERE id=$1', [
                borrower.id,
              ])
            ).rows[0].name,
            "borrower",
          );
          assert.equal(
            (
              await pool.query(
                'SELECT role,"identityVerified","trustScore" FROM "User" WHERE id=$1',
                [owner.id],
              )
            ).rows[0].role,
            "USER",
          );
          assert.equal(
            (await api("/api/auth/logout", login.cookie, "POST")).status,
            200,
          );
          assert.equal((await api("/api/auth/me", login.cookie)).status, 401);
          assert.equal(
            (await api("/api/auth/me", owner.cookie)).status,
            200,
            "Other session retained",
          );
          const expiry = await api("/api/auth/login", "", "POST", {
            email: owner.email,
            password,
          });
          const expiryHash = createHash("sha256")
            .update(expiry.cookie.split("=")[1])
            .digest("hex");
          await pool.query(
            'UPDATE "AuthSession" SET "expiresAt"=$2 WHERE "tokenHash"=$1',
            [expiryHash, new Date(Date.now() - 1000).toISOString()],
          );
          assert.equal((await api("/api/auth/me", expiry.cookie)).status, 401);
        },
      );
      await t.test(
        "authentication counters reject concurrent brute-force attempts and survive persisted state",
        async () => {
          const email = `unknown-${tag}@example.test`;
          const r = await Promise.all(
            Array.from({ length: 11 }, () =>
              api("/api/auth/login", "", "POST", { email, password: "wrong" }),
            ),
          );
          assert.equal(r.filter((x) => x.status === 401).length, 10);
          assert.equal(r.filter((x) => x.status === 429).length, 1);
          assert.equal(
            r.find((x) => x.status === 429)!.headers.get("retry-after"),
            "900",
          );
          assert.equal(
            (
              await api(
                "/api/auth/login",
                "",
                "POST",
                { email, password: "wrong" },
                { "X-Forwarded-For": "203.0.113.1" },
              )
            ).status,
            429,
          );
          const repeated = `repeat-${tag}@example.test`;
          for (let n = 0; n < 5; n++)
            assert.equal(
              (
                await api("/api/auth/register", "", "POST", {
                  name: "Repeated",
                  email: repeated,
                  password,
                })
              ).status,
              n ? 409 : 201,
            );
          assert.equal(
            (
              await api("/api/auth/register", "", "POST", {
                name: "Repeated",
                email: repeated,
                password,
              })
            ).status,
            429,
          );
        },
      );
      await t.test(
        "actual image decoding, size/dimension/type rejection, bounded bodies and valid video containers",
        async () => {
          const forged = new File(
            [new Uint8Array([137, 80, 78, 71, 0, 0, 0, 0, 0, 0, 0, 0])],
            "fake.png",
            { type: "image/png" },
          );
          assert.equal((await createListing(form([forged]))).status, 400);
          assert.equal(
            (
              await createListing(
                form([
                  new File(["<svg>bad</svg>"], "bad.svg", {
                    type: "image/svg+xml",
                  }),
                ]),
              )
            ).status,
            400,
          );
          assert.equal(
            (
              await createListing(
                form([
                  new File([new Uint8Array(10 * 1024 * 1024 + 1)], "huge.png", {
                    type: "image/png",
                  }),
                ]),
              )
            ).status,
            400,
          );
          const big = new Uint8Array(
            await sharp({
              create: {
                width: 4100,
                height: 1,
                channels: 3,
                background: "blue",
              },
            })
              .png()
              .toBuffer(),
          );
          assert.equal(
            (
              await createListing(
                form([new File([big], "wide.png", { type: "image/png" })]),
              )
            ).status,
            400,
          );
          assert.equal(
            (
              await createListing(
                form(
                  Array.from(
                    { length: 9 },
                    () => new File([image], "item.png", { type: "image/png" }),
                  ),
                ),
              )
            ).status,
            400,
          );
          assert.equal(
            (
              await createListing(
                form(
                  undefined,
                  new File(
                    [
                      new Uint8Array([
                        0, 0, 0, 0, 102, 116, 121, 112, 0, 0, 0, 0,
                      ]),
                    ],
                    "fake.mp4",
                    { type: "video/mp4" },
                  ),
                ),
              )
            ).status,
            400,
          );
          let chunks = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(c) {
              chunks++;
              c.enqueue(new Uint8Array(1024 * 1024));
            },
          });
          await assert.rejects(
            boundedListingForm(
              new Request(base + "/api/listings", {
                method: "POST",
                body: stream,
                duplex: "half",
                headers: {
                  "Content-Type": "multipart/form-data; boundary=test",
                },
              } as RequestInit),
            ),
            /exceeds/,
          );
          assert.ok(chunks <= 63);
          const videoPath = path.join(process.env.MRT_TEST_ARTIFACT_DIR!, `lend-ya-m5-${tag}.mp4`);
          await run("ffmpeg", [
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=32x32:d=0.2",
            "-c:v",
            "libx264",
            "-movflags",
            "+faststart",
            "-y",
            videoPath,
          ]);
          try {
            const bytes = new Uint8Array(await readFile(videoPath));
            const r = await createListing(
              form(undefined, new File([bytes], "valid.mp4", { type: "video/mp4" })),
            );
            assert.equal(r.status, 201, r.text);
            const video = r.json.listing.media.find((media) => media.kind === "VIDEO");
            assert.ok(video);
            const url = base + video.url;
            const head = await fetch(url, { method: "HEAD" });
            assert.equal(head.status, 200);
            assert.equal(head.headers.get("accept-ranges"), "bytes");
            assert.equal(head.headers.get("content-type"), "video/mp4");
            assert.equal((await head.arrayBuffer()).byteLength, 0);

            for (const [range, start, end] of [
              ["bytes=1-11", 1, 11],
              ["bytes=12-", 12, bytes.length - 1],
              ["bytes=-9", bytes.length - 9, bytes.length - 1],
            ] as const) {
              const response = await fetch(url, { headers: { Range: range } });
              assert.equal(response.status, 206);
              assert.equal(response.headers.get("content-type"), "video/mp4");
              assert.equal(response.headers.get("content-range"), `bytes ${start}-${end}/${bytes.length}`);
              assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes.slice(start, end + 1));
            }
            const outside = await fetch(url, { headers: { Range: `bytes=${bytes.length}-` } });
            assert.equal(outside.status, 416);
            assert.equal(outside.headers.get("content-range"), `bytes */${bytes.length}`);

            const hidden = await api(`/api/listings/${r.json.listing.id}`, owner.cookie, "PATCH", { status: "INACTIVE" });
            assert.equal(hidden.status, 200);
            const denied = await fetch(url, { headers: { Range: "bytes=0-1" } });
            assert.equal(denied.status, 404);
            assert.equal(denied.headers.get("content-range"), null);
            const ownerRange = await fetch(url, { headers: { Range: "bytes=0-1", Cookie: owner.cookie } });
            assert.equal(ownerRange.status, 206);
            assert.deepEqual(new Uint8Array(await ownerRange.arrayBuffer()), bytes.slice(0, 2));
          } finally {
            await unlink(videoPath);
          }
          const r = await createListing();
          assert.equal(r.status, 201, r.text);
          listingId = r.json.listing.id;
          const response = await fetch(base + r.json.listing.media[0].url);
          const meta = await sharp(
            Buffer.from(await response.arrayBuffer()),
          ).metadata();
          assert.equal(meta.width, 20);
          assert.equal(meta.exif, undefined, "Listing image metadata stripped");
        },
      );
      await t.test(
        "category/station/price editing persists while booking snapshots remain immutable and ownership is enforced",
        async () => {
          const b = await api("/api/bookings", borrower.cookie, "POST", {
            listingId,
            meetingStationId: stations[0],
            startAt: "2035-01-01T10:00+08:00",
            endAt: "2035-01-02T10:01+08:00",
          });
          assert.equal(b.status, 201);
          assert.equal(
            (
              await api(
                `/api/listings/${listingId}`,
                outsider.cookie,
                "PATCH",
                { title: "Hijack" },
              )
            ).status,
            403,
          );
          assert.equal(
            (await api(`/api/listings/${listingId}`, outsider.cookie, "DELETE"))
              .status,
            403,
          );
          for (const body of [
            { category: "Services" },
            { stationIds: [] },
            { stationIds: [stations[0], "bad"] },
            { stationIds: [2147483647] },
            { categoryDetails: { unrecognized: "value" } },
          ])
            assert.equal(
              (
                await api(
                  `/api/listings/${listingId}`,
                  owner.cookie,
                  "PATCH",
                  body,
                )
              ).status,
              400,
            );
          const changed = await api(
            `/api/listings/${listingId}`,
            owner.cookie,
            "PATCH",
            {
              category: "Cameras",
              categoryDetails: {
                brandModel: "Verified camera",
                includedAccessories: "Bag",
              },
              stationIds: [stations[1]],
              price: 45.67,
              deposit: 99.99,
            },
          );
          assert.equal(changed.status, 200, changed.text);
          assert.equal(changed.json.listing.category, "Cameras");
          assert.deepEqual(
            changed.json.listing.supportedStations.map((s) => s.station.id),
            [stations[1]],
          );
          const old = await api(
            `/api/bookings/${b.json.booking.id}`,
            borrower.cookie,
          );
          assert.equal(old.json.booking.totalPrice, "24.68");
          assert.equal(old.json.booking.deposit, "25.67");
          assert.equal(old.json.booking.meetingStation.id, stations[0]);
          assert.equal(
            (await api(`/api/listings/${listingId}`, owner.cookie, "DELETE"))
              .status,
            409,
          );
          const publicResponse = await api(`/api/listings/${listingId}`);
          assert.equal(publicResponse.status, 200);
          assert.ok(!publicResponse.text.includes(owner.email));
          assert.ok(
            !publicResponse.text.match(/passwordHash|tokenHash|accountStatus/),
          );
        },
      );
      await t.test(
        "owner edits listing photos atomically and removal is scoped to that listing",
        async () => {
          const listing = await createListing();
          assert.equal(listing.status, 201, listing.text);
          const route = `/api/listings/${listing.json.listing.id}`;
          const original = listing.json.listing.media[0];
          const foreignListing = await api(`/api/listings/${listingId}`);
          const foreign = foreignListing.json.listing.media[0];
          const edit = (cookie: string, removals: number[], additions: number) => {
            const fields = new FormData();
            fields.set("listing", JSON.stringify({ title: "Updated photos" }));
            fields.set("removeMediaIds", JSON.stringify(removals));
            for (let i = 0; i < additions; i++)
              fields.append("photos", new File([image], `new-${i}.png`, { type: "image/png" }));
            return api(route, cookie, "PATCH", fields);
          };
          assert.equal((await edit(outsider.cookie, [original.id], 1)).status, 403);
          assert.equal((await edit(owner.cookie, [foreign.id], 1)).status, 409);
          assert.equal((await edit(owner.cookie, [original.id], 0)).status, 409);
          assert.equal((await edit(owner.cookie, [], 8)).status, 400);
          const unchanged = (await api(route)).json.listing;
          assert.equal(unchanged.title, listing.json.listing.title);
          assert.deepEqual(unchanged.media, listing.json.listing.media);

          const edited = await edit(owner.cookie, [original.id], 2);
          assert.equal(edited.status, 200, edited.text);
          for (const media of edited.json.listing.media)
            files.push(path.join(process.cwd(), "storage/listings", path.basename(media.url)));
          const saved = (await api(route)).json.listing;
          assert.equal(saved.title, "Updated photos");
          assert.equal(saved.media.length, 2);
          assert.deepEqual(saved.media, edited.json.listing.media);
          for (const media of saved.media) assert.equal((await api(media.url)).status, 200);
          assert.equal((await api(original.url, owner.cookie)).status, 404);

          const [remove, keep] = saved.media;
          const jsonEdit = (removeMediaIds: unknown) =>
            api(route, owner.cookie, "PATCH", { title: "One remaining photo", removeMediaIds });
          for (const invalid of [null, String(remove.id), [String(remove.id)], [remove.id, remove.id]])
            assert.equal((await jsonEdit(invalid)).status, 400);
          assert.equal((await jsonEdit([remove.id, foreign.id])).status, 409);
          assert.equal((await jsonEdit([remove.id, keep.id])).status, 409);
          const afterRejected = (await api(route)).json.listing;
          assert.equal(afterRejected.title, saved.title);
          assert.deepEqual(afterRejected.media, saved.media);

          const removed = await jsonEdit([remove.id]);
          assert.equal(removed.status, 200, removed.text);
          const final = (await api(route)).json.listing;
          assert.equal(final.title, "One remaining photo");
          assert.deepEqual(final.media, [keep]);
          assert.equal((await api(remove.url, owner.cookie)).status, 404);
          assert.equal((await api(keep.url, owner.cookie)).status, 200);
          assert.equal((await api(foreign.url, owner.cookie)).status, 200);
          assert.equal((await api(route, owner.cookie, "DELETE")).status, 200);
        },
      );
      await t.test(
        "listing media honors current visibility, administrative investigation, legacy rewrites and deleted/orphan records",
        async () => {
          const r = await createListing();
          assert.equal(r.status, 201);
          const id = r.json.listing.id,
            url = r.json.listing.media[0].url,
            filename = path.basename(url);
          assert.equal((await api(url)).status, 200);
          assert.equal(
            (await api(`/uploads/listings/${filename}`)).status,
            200,
          );
          assert.equal(
            (
              await api(`/api/listings/${id}`, owner.cookie, "PATCH", {
                status: "INACTIVE",
              })
            ).status,
            200,
          );
          assert.equal((await api(url)).status, 404);
          assert.equal((await api(url, outsider.cookie)).status, 404);
          assert.equal((await api(url, owner.cookie)).status, 200);
          assert.equal((await api(url, admin.cookie)).status, 200);
          assert.equal(
            (await api(`/uploads/listings/${filename}`)).status,
            404,
          );
          const optimized = await fetch(
            `${base}/_next/image?url=${encodeURIComponent(url)}&w=640&q=75`,
          );
          assert.ok(
            optimized.status >= 400,
            "Optimizer cannot cache a private listing image",
          );
          assert.equal(
            (await api(`/api/listings/${id}`, owner.cookie, "DELETE")).status,
            200,
          );
          assert.equal((await api(url, owner.cookie)).status, 404);
          assert.equal(
            (await api(`/uploads/listings/${filename}`, owner.cookie)).status,
            404,
          );
          const orphan = randomUUID() + ".png",
            orphanPath = path.join(
              process.cwd(),
              "public/uploads/listings",
              orphan,
            );
          await mkdir(path.dirname(orphanPath), { recursive: true });
          await writeFile(orphanPath, image);
          try {
            assert.equal(
              (await api(`/api/listing-media/${orphan}`)).status,
              404,
            );
            assert.equal(
              (await api(`/uploads/listings/${orphan}`)).status,
              404,
            );
          } finally {
            await unlink(orphanPath);
          }
          assert.ok(
            (await api("/api/listing-media/%2e%2e%2f.env")).status >= 400,
          );
        },
      );
      await t.test(
        "all marketplace mutations reject hostile browser origins and JSON streams are bounded",
        async () => {
          for (const [url, method, body] of [
            ["/api/auth/login", "POST", { email: owner.email, password }],
            [
              "/api/auth/register",
              "POST",
              { name: "Forged", email: `forged-${tag}@example.test`, password },
            ],
            ["/api/account", "PATCH", { name: "Forged" }],
            [`/api/listings/${listingId}`, "PATCH", { title: "Forged" }],
            ["/api/bookings", "POST", {}],
            [`/api/listings/${listingId}/report`, "POST", { reason: "Forged" }],
          ] as [string, string, object][]) {
            assert.equal(
              (
                await api(url, owner.cookie, method, body, {
                  Origin: "https://attacker.example",
                })
              ).status,
              403,
              url,
            );
            assert.equal(
              (
                await api(url, owner.cookie, method, body, {
                  "Sec-Fetch-Site": "cross-site",
                })
              ).status,
              403,
              url,
            );
          }
          assert.equal(
            (
              await api(
                "/api/account",
                owner.cookie,
                "PATCH",
                { name: "Owner updated" },
                { Origin: base },
              )
            ).status,
            200,
          );
          const stream = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({ name: "a".repeat(40000) }),
                ),
              );
              c.close();
            },
          });
          const r = await fetch(base + "/api/account", {
            method: "PATCH",
            headers: {
              Cookie: owner.cookie,
              "Content-Type": "application/json",
            },
            body: stream,
            duplex: "half",
          } as RequestInit);
          assert.equal(r.status, 400);
        },
      );
      await t.test(
        "bilateral reviews appear on the correct public profiles without private participant fields",
        async () => {
          const l = await createListing(),
            b = await api("/api/bookings", borrower.cookie, "POST", {
              listingId: l.json.listing.id,
              meetingStationId: stations[0],
              startAt: "2035-02-01T10:00+08:00",
              endAt: "2035-02-02T10:00+08:00",
            }),
            id = b.json.booking.id;
          assert.equal(b.status, 201);
          assert.equal(
            (
              await api(`/api/bookings/${id}`, owner.cookie, "PATCH", {
                action: "accept",
              })
            ).status,
            200,
          );
          completedBookingId = id;
          const evidence = {
            checklist: Object.fromEntries(
              Object.keys(checklistItems).map((k) => [k, "yes"]),
            ),
            conditionConfirmed: true,
            returnConfirmed: true,
            conditionNotes: "Verified profile fixture evidence",
          };
          const verification=meetupFixture(base,owner.cookie,borrower.cookie);
          await verification.arrivals(id,"PICKUP");
          assert.equal((await api(`/api/bookings/${id}/handoff`,owner.cookie,"POST",withPreparationPhoto(evidence))).status,200);
          const pickupReceipt=await verification.scanPayload(id,"PICKUP");
          assert.equal((await api(`/api/bookings/${id}/handoff`,borrower.cookie,"POST",{...evidence,...pickupReceipt})).status,200);
          await verification.arrivals(id,"RETURN");
          assert.equal((await api(`/api/bookings/${id}/return`,borrower.cookie,"POST",evidence)).status,200);
          const returnReceipt=await verification.scanPayload(id,"RETURN");
          assert.equal(
            (
              await api(`/api/bookings/${id}`, owner.cookie, "PATCH", {
                action: "inspect",...returnReceipt,
              })
            ).status,
            200,
          );
          assert.equal(
            (
              await api(
                `/api/bookings/${id}/inspection`,
                owner.cookie,
                "POST",
                { ...evidence, acceptable: true },
              )
            ).status,
            200,
          );
          assert.equal(
            (
              await api(
                `/api/bookings/${id}/reviews`,
                borrower.cookie,
                "POST",
                { rating: 5, comment: "Excellent owner verified review" },
              )
            ).status,
            201,
          );
          assert.equal(
            (
              await api(`/api/bookings/${id}/reviews`, owner.cookie, "POST", {
                rating: 4,
                comment: "Careful borrower verified review",
              })
            ).status,
            201,
          );
          const op = await api(`/profile/${owner.id}`),
            bp = await api(`/profile/${borrower.id}`);
          assert.ok(op.text.includes("Excellent owner verified review"));
          assert.ok(!op.text.includes("Careful borrower verified review"));
          assert.ok(bp.text.includes("Careful borrower verified review"));
          assert.ok(!op.text.includes(owner.email));
        },
      );
      await t.test(
        "real account, listing create/edit, browse filters, reporting and keyboard navigation at mobile/tablet/desktop",
        async () => {
          browser = await chromium.launch({
            executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
            headless: true,
            args: ["--no-sandbox", "--disable-dev-shm-usage"],
          });
          const context = await browser.newContext({
              viewport: { width: 1440, height: 1000 },
            }),
            page = await context.newPage(),
            errors: string[] = [];
          page.setDefaultTimeout(15000);
          page.on("pageerror", (e) => errors.push(e.message));
          page.on("response", (r) => {
            if (r.url().startsWith(base) && r.status() >= 500)
              errors.push(`HTTP ${r.status()} ${r.url()}`);
          });
          await page.goto(base + "/register");
          await page.getByLabel("Full name").fill("Browser student");
          await page
            .getByLabel("Email address")
            .fill(`browser-${tag}@example.test`);
          await page.getByLabel("Password", { exact: true }).fill(password);
          await page
            .getByRole("button", { name: "Create account", exact: true })
            .click();
          await page.waitForURL("**/dashboard");
          await page.reload();
          await expect(
            page.getByRole("heading", { name: "Welcome, Browser student" }),
          ).toBeVisible();
          await page.goto(base + "/account");
          await page.getByLabel("Display name").fill("Browser student updated");
          await page.getByRole("button", { name: "Save settings" }).click();
          await expect(
            page.getByRole("status").filter({ hasText: "Settings saved" }),
          ).toBeVisible();
          // Use the owner's actual existing session for listing management; no database role or lifecycle manipulation.
          await context.clearCookies();
          await context.addCookies([
            {
              name: "p2p_session",
              value: owner.cookie.split("=")[1],
              url: base,
            },
          ]);
          await page.goto(base + "/listings/new");
          await page
            .getByLabel("Listing title")
            .fill(`Browser-created item ${tag}`);
          await page
            .getByRole("combobox", { name: "Category", exact: true })
            .selectOption("Electronics");
          await page.getByLabel("Price", { exact: true }).fill("0.50");
          await page.getByLabel("Deposit", { exact: true }).fill("40");
          await page
            .getByRole("textbox", { name: /^Description/ })
            .fill("Browser-created physical item");
          await page.getByLabel("Condition", { exact: true }).fill("Good");
          await page.getByLabel(/Item photos/).setInputFiles({
            name: "photo.png",
            mimeType: "image/png",
            buffer: Buffer.from(image),
          });
          await page
            .getByRole("button", {
              name: "Choose pickup stations",
              exact: true,
            })
            .click();
          await page
            .getByRole("dialog")
            .locator('[data-station-id="taipei-main"] .station-hit')
            .click();
          await page
            .getByRole("button", { name: "Confirm availability", exact: true })
            .click();
          await page
            .getByRole("button", { name: "Publish listing", exact: true })
            .click();
          await page.waitForURL(/\/listings\/\d+$/);
          const browserId = Number(
            new URL(page.url()).pathname.split("/").pop(),
          );
          const stored = await api(`/api/listings/${browserId}`, owner.cookie);
          stored.json.listing.media.forEach((m) =>
            files.push(
              path.join(
                process.cwd(),
                "storage/listings",
                path.basename(m.url),
              ),
            ),
          );
          await page.goto(`${base}/listings/${browserId}/edit`);
          await page
            .getByRole("combobox", { name: "Category", exact: true })
            .selectOption("Cameras");
          await page
            .getByLabel("Brand and model")
            .fill("Browser verified camera");
          await page
            .getByRole("button", {
              name: "Choose pickup stations",
              exact: true,
            })
            .click();
          await page
            .getByRole("dialog")
            .locator('[data-station-id="taipei-main"] .station-hit')
            .click();
          await page
            .getByRole("dialog")
            .locator('[data-station-id="ximen"] .station-hit')
            .click();
          await page
            .getByRole("button", { name: "Confirm availability", exact: true })
            .click();
          await page
            .getByRole("button", { name: "Save listing", exact: true })
            .click();
          await page.waitForURL(/\/listings\/\d+$/);
          await expect(
            page.getByText("Browser verified camera", { exact: true }),
          ).toBeVisible();
          await context.clearCookies();
          await context.addCookies([
            {
              name: "p2p_session",
              value: borrower.cookie.split("=")[1],
              url: base,
            },
          ]);
          await page.goto(base + "/listings");
          await page
            .getByLabel("Search items")
            .fill(`Browser-created item ${tag}`);
          await page
            .getByRole("combobox", { name: "Category", exact: true })
            .selectOption("Cameras");
          await page
            .getByRole("combobox", { name: "Pickup station", exact: true })
            .selectOption(
              (
                await pool.query('SELECT name FROM "MrtStation" WHERE id=$1', [
                  stations[1],
                ])
              ).rows[0].name,
            );
          await expect(
            page.getByText("1 listing", { exact: true }),
          ).toBeVisible();
          await page
            .getByRole("button", { name: "Report", exact: true })
            .click();
          await page
            .getByRole("button", { name: "Send report", exact: true })
            .click();
          await expect(page.getByText("Report received.")).toBeVisible();
          for (const width of [390, 768, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            for (const route of [
              "/",
              "/listings",
              `/listings/${browserId}`,
              "/dashboard",
              "/account",
              "/account/activity",
              "/account/verification",
              `/profile/${borrower.id}`,
              `/bookings/${completedBookingId}`,
              "/customer-service",
            ]) {
              await page.goto(base + route);
              assert.ok(
                await page.evaluate(
                  () => document.documentElement.scrollWidth <= innerWidth + 1,
                ),
                `${width}px ${route}`,
              );
            }
          }
          await context.clearCookies();
          await context.addCookies([
            {
              name: "p2p_session",
              value: owner.cookie.split("=")[1],
              url: base,
            },
          ]);
          for (const width of [390, 768, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            for (const route of [
              "/listings/new",
              `/listings/${browserId}/edit`,
            ]) {
              await page.goto(base + route);
              assert.ok(
                await page.evaluate(
                  () => document.documentElement.scrollWidth <= innerWidth + 1,
                ),
                `${width}px ${route}`,
              );
            }
          }
          await context.clearCookies();
          await context.addCookies([
            {
              name: "p2p_session",
              value: admin.cookie.split("=")[1],
              url: base,
            },
          ]);
          await page.setViewportSize({ width: 768, height: 1024 });
          for (const route of [
            "/admin",
            "/admin/users",
            `/admin/users/${owner.id}`,
            "/admin/listings",
            `/admin/listings/${browserId}`,
            "/admin/bookings",
            `/admin/bookings/${completedBookingId}`,
            "/admin/reports",
            "/admin/disputes",
            "/admin/audit-logs",
          ]) {
            const response = await page.goto(base + route);
            assert.equal(response?.status(), 200, route);
            assert.ok(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth + 1,
              ),
              `768px ${route}`,
            );
          }
          await page.screenshot({
            path: path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "lend-ya-m5-admin-tablet.png"),
            fullPage: true,
            style: "nextjs-portal{display:none!important}",
          });
          await page.setViewportSize({ width: 1440, height: 1000 });
          await page.goto(base + "/listings");
          await page.keyboard.press("Tab");
          assert.ok(
            await page.evaluate(
              () => document.activeElement?.tagName !== "BODY",
            ),
          );
          await page.screenshot({
            path: path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "lend-ya-m5-marketplace-desktop.png"),
            fullPage: true,
            style: "nextjs-portal{display:none!important}",
          });
          await page.setViewportSize({ width: 768, height: 1024 });
          await page.goto(`${base}/profile/${owner.id}`);
          await page.screenshot({
            path: path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "lend-ya-m5-profile-tablet.png"),
            fullPage: true,
            style: "nextjs-portal{display:none!important}",
          });
          assert.deepEqual(errors, []);
          await context.close();
        },
      );
      await t.test(
        "production cookies are Secure and persisted authentication throttles survive full server restart",
        async () => {
          await browser?.close();
          browser = undefined;
          await stop();
          await start(true);
          const r = await api("/api/auth/login", "", "POST", {
            email: borrower.email,
            password,
          });
          assert.equal(r.status, 200);
          assert.match(r.headers.get("set-cookie")!, /Secure/i);
          assert.match(r.headers.get("set-cookie")!, /HttpOnly/i);
          assert.equal(
            (
              await api("/api/auth/login", "", "POST", {
                email: `unknown-${tag}@example.test`,
                password: "wrong",
              })
            ).status,
            429,
          );
          assert.equal(
            (await api("/api/auth/me", borrower.cookie)).status,
            200,
          );
        },
      );
      await t.test("production browse hydration readiness, all filters, result identity and navigation", async () => {
        const prefix = `Hydration fixture ${tag}`;
        const ids: number[] = [];
        for (const [suffix, category, station] of [
          ["A", "Cameras", stations[1]], ["B", "Cameras", stations[0]],
          ["C", "Tools", stations[1]], ["D", "Cameras", stations[1]],
        ] as const) {
          const f = form(); f.set("title", `${prefix} ${suffix}`); f.set("category", category);
          f.set("stationIds", JSON.stringify([station]));
          const result = await createListing(f);
          assert.equal(result.status, 201, result.text); ids.push(result.json.listing.id);
        }
        assert.equal((await api(`/api/listings/${ids[3]}/report`, borrower.cookie, "POST",
          { reason: "Synthetic fixture concern", description: "Owned test report, not an established finding" })).status, 201);
        const stationName = (await pool.query('SELECT name FROM "MrtStation" WHERE id=$1', [stations[1]])).rows[0].name;
        const otherStation = (await pool.query('SELECT name FROM "MrtStation" WHERE id=$1', [stations[0]])).rows[0].name;
        browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium", headless: true });
        const context = await browser.newContext();
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await context.route(url => url.origin === base && url.pathname.startsWith("/_next/") && url.pathname.endsWith(".js"), async route => {
          await gate; await route.continue();
        });
        const page = await context.newPage(), errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
        const search = page.getByLabel("Search items"), category = page.getByRole("combobox", { name: "Category", exact: true }),
          status = page.getByRole("combobox", { name: "Status", exact: true }), station = page.getByRole("combobox", { name: "Pickup station", exact: true });
        const results = async (expected: number[]) => {
          await expect(page.locator("article")).toHaveCount(expected.length);
          await expect(page.getByText(`${expected.length} ${expected.length === 1 ? "listing" : "listings"}`, { exact: true })).toBeVisible();
          const links = await page.locator("article > a").all();
          assert.deepEqual((await Promise.all(links.map(link => link.getAttribute("href")))).sort(), expected.map(id => `/listings/${id}`).sort());
        };
        try {
          // Hold JavaScript, not time: the real SSR must never accept non-functional edits.
          await page.goto(base + "/listings", { waitUntil: "commit" });
          await expect(page.getByRole("group", { name: "Item filters", exact: true })).toHaveAttribute("disabled", "");
          for (const control of [search, category, status, station]) await expect(control).toBeDisabled();
          await expect(page.getByText("Preparing item filters…", { exact: true })).toBeVisible();
          release();
          for (const control of [search, category, status, station]) await expect(control).toBeEnabled();
          await expect(page.getByText("Preparing item filters…", { exact: true })).toHaveCount(0);
          await search.fill(prefix); await results(ids);
          await status.selectOption("FLAGGED"); await results([ids[3]]);
          await status.selectOption("RENTED"); await results([]);
          await status.selectOption("AVAILABLE"); await results(ids.slice(0, 3));
          await category.selectOption("Cameras"); await results(ids.slice(0, 2));
          await station.selectOption(stationName); await results([ids[0]]);
          await search.fill(`${prefix} A`.toUpperCase()); await results([ids[0]]);
          await search.fill(prefix); await status.selectOption("ALL"); await results([ids[0], ids[3]]);
          await category.selectOption("Tools"); await results([ids[2]]);
          await station.selectOption(otherStation); await results([]);
          await station.selectOption("ALL"); await results([ids[2]]);
          await category.selectOption("ALL"); await results(ids);
          await search.fill(`No matching fixture ${tag}`); await results([]);
          await search.fill(prefix); await results(ids);
          await page.locator(`article > a[href="/listings/${ids[0]}"]`).click();
          await page.waitForURL(base + `/listings/${ids[0]}`);
          await page.locator('.heritage-primary-navigation a[href="/listings"]').click();
          await page.waitForURL(base + "/listings");
          await search.fill(prefix); await results(ids);
          await status.selectOption("FLAGGED"); await results([ids[3]]);
          await page.goto(base + "/listings?category=Cameras");
          await expect(category).toBeEnabled(); await expect(category).toHaveValue("Cameras");
          await search.fill(prefix); await results([ids[0], ids[1], ids[3]]);
          await status.selectOption("AVAILABLE"); await station.selectOption(stationName); await results([ids[0]]);
          assert.deepEqual(errors, []);
          await writeFile(path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "browse-hydration-after.json"), JSON.stringify({
            mode: "production", deterministicScriptGate: true, disabledUntilHydrated: true, allFourFilters: true,
            counterMatchesRenderedIdentities: true, zeroResults: true, actualReportFlag: true,
            clientNavigation: true, initialCategoryPreserved: true, noArtificialSleepsOrTimeoutChanges: true,
          }, null, 2));
        } finally { release(); await context.close(); }
      });
    } finally {
      await browser?.close();
      await stop();
      closeSync(log);
      // Ownership was verified at entry. run-isolated.ts drops the whole
      // disposable database without bypassing append-only event constraints.
      await pool.end();
      await Promise.all(files.map((f) => unlink(f).catch(() => {})));
    }
  },
);
