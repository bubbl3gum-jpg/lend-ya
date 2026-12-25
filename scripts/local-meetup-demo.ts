import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { hashPassword } from "../lib/password";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import { prepareMotionCovers } from "../tests/support/motion-covers";
import { nextDevBundlerArgs } from "../tests/support/next-bundler";
import { prepareListingReview } from "./listing-media-review-fixture";
import { deleteStoredListingMedia } from "../lib/listing-media";
import {
  assertOwnedDatabase,
  connectTestDatabaseTarget,
  testDatabaseUrl,
  testRunId,
} from "../tests/support/test-database";

async function main() {
  if (process.env.NODE_ENV === "production") throw Error("Development only.");
  const counterReview = process.argv[2] === "--meeting-points";
  const duskReview = process.argv[2] === "--dusk";
  const mediaReview = duskReview || process.argv[2] === "--listing-media";
  if (process.argv.length > 2 && ((!mediaReview && !counterReview) || process.argv.length !== 3))
    throw Error("Unknown demo option.");
  let prepared: Awaited<ReturnType<typeof prepareListingReview>> | undefined;
  const url = testDatabaseUrl(
    process.env.MRT_TEST_DATABASE_URL,
    process.env.DATABASE_URL,
  );
  const database = url.pathname.slice(1),
    runId = testRunId();
  const admin = await connectTestDatabaseTarget(url, true);
  let owned = false,
    app: ChildProcess | undefined;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "development",
    DATABASE_URL: url.toString(),
    MRT_TEST_DATABASE_URL: url.toString(),
    MRT_TEST_RUN_ID: runId,
    MEETUP_TEST_LOCATION_ENABLED: "true",
    MEETUP_CODE_SECRET: randomBytes(32).toString("hex"),
    MEETUP_CONFIRMATION_TTL_SECONDS: "900",
  };
  async function run(args: string[]) {
    const verified = await connectTestDatabaseTarget(url);
    try { await assertOwnedDatabase(verified, url, runId); }
    finally { await verified.end(); }
    const child = spawn(process.execPath, args, { env, stdio: "inherit" });
    const [code] = await once(child, "exit");
    if (code !== 0) throw Error("Demo setup subprocess failed.");
  }
  try {
    // Never adopt an existing database. This is the only database this command may modify.
    await admin.query(`CREATE DATABASE "${database}"`);
    owned = true;
    await admin.query(
      `COMMENT ON DATABASE "${database}" IS 'hustlen-mrt-test:${runId}'`,
    );
    const verified = await connectTestDatabaseTarget(url);
    try { await assertOwnedDatabase(verified, url, runId); }
    finally { await verified.end(); }

    await mkdir(`.test-artifacts/${runId}`, { recursive: true });
    await writeFile(
      `.test-artifacts/${runId}/tsconfig.json`,
      JSON.stringify({
        extends: "../../tsconfig.json",
        include: [
          "../../next-env.d.ts",
          "../../app/**/*.ts",
          "../../app/**/*.tsx",
          "../../components/**/*.tsx",
          "../../lib/**/*.ts",
        ],
        exclude: ["../../node_modules"],
      }),
    );
    await run([
      "node_modules/prisma/build/index.js",
      "migrate",
      "deploy",
      "--config",
      "prisma7.config.ts",
    ]);
    await run([
      "node_modules/prisma/build/index.js",
      "db",
      "seed",
      "--config",
      "prisma7.config.ts",
    ]);
    const db = await connectTestDatabaseTarget(url);
    let ids: string;
    try {
      await assertOwnedDatabase(db, url, runId);
      const result = await db.query(
        'SELECT id FROM "User" WHERE email IN ($1,$2) ORDER BY id',
        ["alice@example.test", "bob@example.test"],
      );
      if (result.rows.length !== 2)
        throw Error("Demo participants unavailable.");
      ids = result.rows.map((row) => row.id).join(",");
      if (counterReview) {
        // A listing requires media before the normal rental form can open.
        await prepareMotionCovers(db);
        await db.query(await readFile("tests/support/meetup-counters.sql","utf8"));
        const password = randomBytes(18).toString("base64url");
        await db.query(`INSERT INTO "User" (name,email,"passwordHash",role,"updatedAt")
          VALUES ('Local reviewer','counter@example.test',$1,'ADMIN',now())`,[await hashPassword(password)]);
        env.TEST_DATABASE_URL = url.toString();
        env.HUSTLEN_COUNTERS_ORIGIN = "http://localhost:3000";
        console.log("Use the local seed accounts for the confirmed camera booking in My rentals.");
        console.log("Disposable local reviewer counter@example.test · one-run password", password);
      } else if (duskReview) {
        await prepareMotionCovers(db);
        console.log("Dusk review with the three existing motion test illustrations. Sign in as bob@example.test with LocalDev123! to review a request.");
      } else if (mediaReview) {
        prepared = await prepareListingReview(db, url, runId);
        console.log("One-tab review logins: alice@example.test (owner), bob@example.test (renter). Local demo password: LocalDev123!");
        console.log(`Prepared Three-Person Camping Tent at /listings/${prepared.listingId}. Upload samples: ${prepared.directory}`);
      }
    } finally {
      await db.end();
    }
    console.log(
      `Disposable demo ${database}; run ${runId}. Stop with Ctrl-C to erase test data. Only Alice and Bob are allowlisted.`,
    );
    app = spawn(
      process.execPath,
      [
        "node_modules/next/dist/bin/next",
        "dev",
        ...(mediaReview || counterReview ? nextDevBundlerArgs() : []),
        "--hostname",
        mediaReview ? "127.0.0.1" : "localhost",
        "--port",
        mediaReview ? "0" : "3000",
      ],
      {
        env: {
          ...env,
          MEETUP_PREVIEW_USER_IDS: ids,
          MEETUP_TEST_LOCATION_USER_IDS: ids,
        },
        stdio: "inherit",
      },
    );
    const stop = () => {
      app?.kill("SIGTERM");
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      const [code, signal] = await once(app!, "exit");
      if (code !== 0 && signal !== "SIGTERM" && signal !== "SIGINT")
        throw Error("Demo server stopped unexpectedly.");
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  } finally {
    if (app && app.exitCode === null && app.signalCode === null) {
      app.kill("SIGTERM");
      await once(app!, "exit");
    }
    if (owned) {
      const db = await connectTestDatabaseTarget(url);
      try {
        await assertOwnedDatabase(db, url, runId);
        // The owner may have removed a seeded item while editing.
        if (prepared) await deleteStoredListingMedia(prepared.media);
        const table = await db.query(
          "SELECT to_regclass('public.\"ListingMedia\"') AS name",
        );
        if (table.rows[0].name) {
          const { rows } = await db.query('SELECT url FROM "ListingMedia"');
          for (const row of rows) {
            const filename = String(row.url).split("/").at(-1)!;
            if (!/^[a-f0-9-]{36}\.(png|jpg|webp|webm|mp4)$/.test(filename))
              continue;
            await unlink(path.resolve("storage/listings", filename)).catch(
              (error) => {
                if (error.code !== "ENOENT") throw error;
              },
            );
          }
        }
      } finally {
        await db.end();
      }
      await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
      console.log(
        "Removed this run's owned disposable demo database. Test centres were memory-only.",
      );
    }
    await admin.end();
  }
}
main().catch(() => {
  console.error(
    "Local meetup demo failed; private connection details omitted. Never reset an existing database to retry.",
  );
  process.exitCode = 1;
});
