import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { hashPassword } from "../lib/password";
import { withPreparationPhoto } from "./support/preparation-photo";
import { connectTestDatabase } from "./support/test-database";

const baseline = "6b8a21f1a08ca0e0494d37748f5dec5c431edef9";
const additions = ["20261109090000_password_recovery", "20261109100000_recovery_email_outbox", "20261214120000_photo_onboarding"];

test("deploying recovery to the populated approved UI preserves credentials, sessions, bookings and evidence bytes", async () => {
  const db = await connectTestDatabase();
  const artifacts = process.env.MRT_TEST_ARTIFACT_DIR!;
  const stage = path.join(artifacts, "approved-ui");
  const migrate = (action: "deploy" | "status", config: string) =>
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", action, "--config", config], { encoding: "utf8" });
  const history = async () => (await db.query(
    'SELECT id, migration_name, checksum, finished_at FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY migration_name',
  )).rows;
  const tables = ["User", "AuthSession", "Listing", "Booking", "BookingEvidencePhoto"];
  const snapshot = async () => {
    const digest = createHash("sha256");
    for (const table of tables) {
      const { rows } = await db.query(`SELECT to_jsonb(t)::text AS row FROM "${table}" t ORDER BY id`);
      assert.ok(rows.length > 0, table);
      digest.update(JSON.stringify([table, rows]));
    }
    return digest.digest("hex");
  };
  try {
    assert.equal((await db.query(`SELECT to_regclass('public."User"') AS existing`)).rows[0].existing, null);

    // Restore the historical inputs from Git, including the original checksums and config.
    const files = execFileSync("git", ["ls-tree", "-r", "--name-only", baseline, "--", "prisma/migrations", "prisma/schema.prisma", "prisma7.config.ts"], { encoding: "utf8" }).trim().split("\n");
    for (const file of files) {
      const target = path.join(stage, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, execFileSync("git", ["show", baseline + ":" + file]));
    }
    migrate("deploy", path.join(stage, "prisma7.config.ts"));
    const baselineHistory = await history();

    for (const [id, name] of [[1, "Owner"], [2, "Renter"]] as const) {
      const hash = await hashPassword(randomBytes(24).toString("hex"));
      await db.query('INSERT INTO "User" (id, name, email, "passwordHash", role, "updatedAt") VALUES ($1,$2,$3,$4,\'USER\',now())',
        [id, name, name.toLowerCase() + "@upgrade.example.test", hash]);
      await db.query('INSERT INTO "AuthSession" ("userId","tokenHash","expiresAt") VALUES ($1,$2,now()+interval \'1 day\')',
        [id, randomBytes(32).toString("hex")]);
    }
    await db.query(`INSERT INTO "Listing" (id,"ownerId",title,description,category,price,deposit,condition,"updatedAt")
      VALUES (1,1,'Tent','Synthetic camping tent','Camping',300,500,'Good',now())`);
    await db.query(`INSERT INTO "Booking" (id,"listingId","ownerId","renterId","meetingStationId","startAt","endAt",status,"dailyPrice","totalPrice",deposit,"updatedAt")
      VALUES (1,1,1,2,(SELECT id FROM "MrtStation" WHERE code='TPE'),now(),now()+interval '1 day','CONFIRMED',300,300,500,now())`);
    const sample = withPreparationPhoto({}).get("cameraPhoto");
    assert.ok(sample instanceof Blob);
    const bytes = Buffer.from(await sample.arrayBuffer());
    await db.query(`INSERT INTO "BookingEvidencePhoto" (id,"bookingId","uploaderId",stage,"preparationRole","mimeType",data)
      VALUES ($1,1,1,'HANDOFF_OWNER','CAMERA',$2,$3)`, [randomUUID(), sample.type, bytes]);
    const before = await snapshot();

    migrate("deploy", "prisma7.config.ts");
    migrate("status", "prisma7.config.ts");
    const upgraded = await history();
    assert.deepEqual(upgraded.filter(row => !additions.includes(row.migration_name)), baselineHistory);
    assert.deepEqual(upgraded.filter(row => additions.includes(row.migration_name)).map(row => row.migration_name), additions);
    assert.equal(await snapshot(), before);
    for (const table of ["PasswordRecovery", "PasswordRecoveryRequest", "EmailOutbox", "EmailDeliveryHealth", "PhotoOnboarding"]) {
      assert.equal((await db.query(`SELECT count(*)::int AS entries FROM "${table}"`)).rows[0].entries, 0);
    }

    migrate("deploy", "prisma7.config.ts");
    migrate("status", "prisma7.config.ts");
    assert.deepEqual(await history(), upgraded);
    assert.equal(await snapshot(), before);
    assert.deepEqual((await db.query('SELECT data FROM "BookingEvidencePhoto" WHERE "bookingId"=1')).rows[0].data, bytes);
    await writeFile(path.join(artifacts, "professor-recovery-migration.json"), JSON.stringify({
      baseline, previousMigrations: baselineHistory.length, finalMigrations: upgraded.length, additions,
      unchangedTables: tables, preservedEvidenceBytes: bytes.length, statusPassed: true, repeatPassed: true,
    }, null, 2) + "\n");
  } finally {
    await db.end();
  }
});
