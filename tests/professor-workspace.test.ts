import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { portraitAvailable, recordPhotoAcknowledgement } from "../lib/identity/portrait-workspace";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { deploy, fixtures, openWorkspace } from "../scripts/testing-panel/workspace";
import { connectTestDatabaseTarget } from "./support/test-database";

test("the professor runtime can register ordinary accounts and recover only eligible credentials", async () => {
  const w = await openWorkspace(undefined, "professor");
  try {
    await deploy(w);
    const { ids } = await fixtures(w);
    const runtime = await connectTestDatabaseTarget(w.appUrl);
    try {
      // Exercise Prisma's ordinary signup insert, including values supplied
      // for defaults. A narrower column grant can otherwise pass raw-SQL tests.
      const orm = new PrismaClient({ adapter: new PrismaPg({ connectionString: w.appUrl.toString() }) });
      try {
        const registered = await orm.user.create({ data: {
          name: "Sample", email: "sample@example.test", passwordHash: "unusable",
          role: "USER", verificationStatus: "UNVERIFIED",
        }, select: { identityVerified: true } });
        assert.equal(registered.identityVerified, false);
      } finally {
        await orm.$disconnect();
      }
      await runtime.query("BEGIN");
      const update = async (id: number) => (await runtime.query(
        'UPDATE "User" SET "updatedAt" = "updatedAt" WHERE id = $1', [id],
      )).rowCount;
      assert.equal(await update(ids.ADMIN), 0);
      assert.equal(await update(ids.RENTER), 1);
      for (const field of ["id", "trustScore", "confidenceIndicator"]) {
        const result = await runtime.query(
          `SELECT has_column_privilege(current_user,'public."User"',$1,'INSERT') AS allowed`, [field],
        );
        assert.equal(result.rows[0].allowed, false, field);
      }
      await runtime.query("ROLLBACK");
      // Prisma includes database defaults in its INSERT. Row policy requires
      // the ordinary defaults even when the caller explicitly supplies them.
      for (const [role, verified, status] of [["ADMIN", false, "ACTIVE"], ["USER", true, "ACTIVE"], ["USER", false, "SUSPENDED"]]) {
        await assert.rejects(runtime.query(`INSERT INTO "User"(name,email,"passwordHash",role,"identityVerified","accountStatus","updatedAt")
          VALUES('Sample','inadmissible@example.test','unusable',$1,$2,$3,now())`, [role, verified, status]),
          (error: Error & {code?: string}) => error.code === "42501");
      }
      await w.verify();
      await w.db.query('INSERT INTO "ChatReviewer"("userId") VALUES ($1)', [ids.RENTER]);
      const person = await w.db.query('INSERT INTO "StaffPerson"(id) VALUES(gen_random_uuid()) RETURNING id');
      await w.db.query(`INSERT INTO "StaffAccountAssociation"(id,"personId","userId","provenanceRef")
        VALUES(gen_random_uuid(),$1,$2,gen_random_uuid())`, [person.rows[0].id, ids.OWNER]);
      assert.equal(await update(ids.RENTER), 0);
      assert.equal(await update(ids.OWNER), 0);
      await fixtures(w);
      assert.equal(await update(ids.ADMIN), 0);
      assert.equal(await update(ids.OWNER), 0);
    } finally {
      await runtime.end();
    }
  } finally {
    try { await w.cleanup(); await unlink(path.join(w.dir, "private.json")); }
    finally { await w.db.end().catch(() => {}); await w.admin.end(); }
  }
});

test("professor listing permissions support publishing and editing media and stations on new and resumed workspaces", async () => {
  const w = await openWorkspace(undefined, "professor");
  try {
    await deploy(w);
    const { ids } = await fixtures(w);
    const runtime = await connectTestDatabaseTarget(w.appUrl);
    const orm = new PrismaClient({ adapter: new PrismaPg({ connectionString: w.appUrl.toString() }) });
    try {
      const station = await orm.mrtStation.findFirstOrThrow({ where: { code: "TPE" } });
      const data = {
        ownerId: ids.OWNER, title: "Listing permission fixture", description: "Synthetic item",
        price: 50, deposit: 25, category: "Tools", categoryDetails: { brand: "Fixture" },
        condition: "Good", status: "ACTIVE" as const,
        supportedStations: { create: [{ stationId: station.id }] },
        media: { create: [{ url: "/heritage/plate-tool.webp", mimeType: "image/webp", kind: "PHOTO" as const }] },
      };
      const listing = await orm.listing.create({ data, include: { media: true } });
      assert.equal(listing.adminRestricted, false);

      // Simulate the missing station INSERT privilege in an old workspace.
      // Reconciliation must restore the ability to edit its existing listing.
      await w.verify();
      await w.db.query(`REVOKE INSERT ("listingId","stationId") ON "ListingStation" FROM "${w.runtime}"`);
      assert.equal((await runtime.query(`SELECT has_column_privilege(current_user,'public."ListingStation"','stationId','INSERT') AS allowed`)).rows[0].allowed, false);
      await fixtures(w);
      const newStation = await orm.mrtStation.findFirstOrThrow({ where: { code: { not: "TPE" }, operational: true, canonicalId: { not: null } } });
      const revised = await orm.listing.update({
        where: { id: listing.id },
        data: {
          title: "Updated listing fixture",
          supportedStations: { deleteMany: {}, create: [{ stationId: newStation.id }] },
          media: {
            deleteMany: { id: listing.media[0].id },
            create: [{ url: "/heritage/plate-tent.webp", mimeType: "image/webp", kind: "PHOTO" }],
          },
        },
        include: { media: true, supportedStations: true },
      });
      assert.equal(revised.ownerId, ids.OWNER);
      assert.equal(revised.media[0].url, "/heritage/plate-tent.webp");
      assert.deepEqual(revised.supportedStations.map(row => row.stationId), [newStation.id]);
      await assert.rejects(runtime.query(
        `INSERT INTO "Listing"("ownerId",title,description,category,price,condition,"adminRestricted","updatedAt")
         VALUES($1,'Fixture','Synthetic','Tools',5,'Good',true,now())`, [ids.OWNER],
      ), (error: Error & {code?: string}) => error.code === "42501");
      for (const name of ["ownerId", "id", "adminRestricted"]) {
        const privilege = await runtime.query(
          `SELECT has_column_privilege(current_user,'public."Listing"',$1,'UPDATE') AS allowed`, [name],
        );
        assert.equal(privilege.rows[0].allowed, false, name);
      }
    } finally {
      await orm.$disconnect();
      await runtime.end();
    }
  } finally {
    try { await w.cleanup(); await unlink(path.join(w.dir, "private.json")); }
    finally { await w.db.end().catch(() => {}); await w.admin.end(); }
  }
});

test("new and resumed accounts store a one-time camera acknowledgment with no identity authority", async () => {
  const w = await openWorkspace(undefined, "professor");
  const orm = new PrismaClient({ adapter: new PrismaPg({ connectionString: w.appUrl.toString() }) });
  try {
    await deploy(w);
    const { ids } = await fixtures(w);
    const user = await orm.user.create({
      data: { name: "New member", email: "camera@example.test", passwordHash: "unusable" },
    });
    assert.equal(await orm.photoOnboarding.count(), 0);
    const member = user.id;
    await orm.photoOnboarding.create({ data: { userId: member } });
    const receipt = async () => (await orm.photoOnboarding.findUniqueOrThrow({ where: { userId: member } })).completedAt;
    const env = { NODE_ENV: "production", PHOTO_ONBOARDING_ORIGIN: "https://app.example" } as const;
    assert.equal(await portraitAvailable(user, orm, env), true);
    const token = randomUUID();
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await orm.authSession.create({ data: { userId: member, tokenHash, expiresAt: new Date(0) } });
    assert.equal(await recordPhotoAcknowledgement(orm, member, token), false);
    await orm.authSession.update({ where: { tokenHash }, data: { expiresAt: new Date(Date.now() + 60_000) } });
    assert.equal(await recordPhotoAcknowledgement(orm, member, randomUUID()), false);
    assert.equal(await recordPhotoAcknowledgement(orm, ids.RENTER, token), false);
    await w.db.query('INSERT INTO "ChatReviewer"("userId") VALUES ($1)', [member]);
    assert.equal(await portraitAvailable(user, orm, env), false);
    assert.equal(await recordPhotoAcknowledgement(orm, member, token), false);
    await w.db.query('DELETE FROM "ChatReviewer" WHERE "userId" = $1', [member]);
    assert.equal(await receipt(), null);
    const finish = () => recordPhotoAcknowledgement(orm, member, token);
    assert.deepEqual(await Promise.all([finish(), finish()]), [true, true]);
    const time = await receipt();
    assert.ok(time instanceof Date);
    assert.equal(await finish(), true);
    assert.deepEqual(await receipt(), time);
    await orm.authSession.delete({ where: { tokenHash } });
    assert.equal(await finish(), false);
    assert.deepEqual(await orm.user.findUniqueOrThrow({ where: { id: member } }), user);

    // On resume migrate only legacy pending steps. Neither legacy success nor
    // a previous acknowledgment may re-enroll someone or change user trust.
    await w.verify();
    await w.db.query('CREATE TABLE manual_panel.onboarding(user_id int PRIMARY KEY, completed_at timestamptz)');
    await w.db.query('INSERT INTO manual_panel.onboarding VALUES ($1, NULL), ($2, now()), ($3, NULL)',
      [ids.RENTER, ids.OWNER, member]);
    await fixtures(w);
    await fixtures(w);
    assert.deepEqual(await orm.photoOnboarding.findMany({ orderBy: { userId: "asc" } }),
      [{ userId: ids.RENTER, completedAt: null }, { userId: member, completedAt: time }]);
    assert.equal((await w.db.query('SELECT user_id FROM manual_panel.onboarding')).rowCount, 3);
    assert.equal((await w.db.query(`SELECT has_column_privilege($1,'public."PhotoOnboarding"','userId','UPDATE') AS allowed`,
      [w.runtime])).rows[0].allowed, false);
  } finally {
    await orm.$disconnect();
    try { await w.cleanup(); await unlink(path.join(w.dir, "private.json")); }
    finally { await w.db.end().catch(() => {}); await w.admin.end(); }
  }
});
