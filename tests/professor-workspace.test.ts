import assert from "node:assert/strict";
import test from "node:test";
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
