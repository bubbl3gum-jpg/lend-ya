import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const versions = [
  {
    name: "20261025160000_support_private_channel_candidate",
    original: "de40878b8df2bf4211e06836b0f73f1f449b9e2f66a66150401a46d4504166d0",
    corrected: "b4be0c3f00602101d945d93130c141657db6927d312a432e16f03e051bed0246",
  },
  {
    name: "20261026010000_scoped_support_candidate",
    original: "8737984cfac36d264b7968fac48efe1a081c433ac41764bd1792f258e84701d5",
    corrected: "a7207ca45ba96a7bd65d71dfa351687ec4e875cbe91ddf57f3e5510962363e1f",
  },
];

for (const version of versions) {
  test(`${version.name}: archived history and approved install-only change are exact`, async () => {
    const original = await readFile(`docs/migration-history/original/${version.name}/migration.sql`);
    const corrected = await readFile(`prisma/migrations/${version.name}/migration.sql`);
    const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    assert.equal(hash(original), version.original);
    assert.equal(hash(corrected), version.corrected);
    // The anonymous initial DDL gate leaves no stored routine. All persisted
    // function/trigger definitions, privileges, backfill and transactions must
    // remain exactly the same, including their runtime ownership checks.
    let expected = original.toString("utf8");
    const initialGate = /^DO \$\$ BEGIN\r?\n IF current_database\(\).*?\r?\nEND \$\$;\r?\n/m;
    assert.ok(initialGate.test(expected));
    expected = expected.replace(initialGate, "").replace(
      "-- Isolated requester-only candidate. Refuse DDL outside a verified disposable DB.",
      "-- Dormant candidate schema; owned-test runtime checks remain mandatory.",
    );
    assert.equal(corrected.toString("utf8"), expected);
    assert.match(expected, /current_database\(\) !~ '\^hustlen_test_/);
    assert.match(expected, /hustlen-mrt-test:/);
  });
}
