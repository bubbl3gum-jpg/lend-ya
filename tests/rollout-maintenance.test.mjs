import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { backup, binding, maintenance } from "../scripts/rollout-maintenance.mjs";

const privateKey = () => randomBytes(32).toString("base64");
function primary() {
  const target = "@pgstaging.railway.internal:5432/hustlen_test_railway_staging";
  return {
    RAILWAY_PROJECT_ID: "a8c3d67d-3862-4a45-b0b7-19af6c7d498f",
    RAILWAY_ENVIRONMENT_ID: "40222e7d-7bc5-45a7-80f1-4652ded1149b",
    RAILWAY_SERVICE_ID: "3da417ce-89cb-4b21-b004-366c65c5adba",
    RAILWAY_SERVICE_NAME: "lendya",
    STAGING_ORIGIN: "https://lendya-staging.up.railway.app",
    NODE_ENV: "production", LENDYA_STAGING: "1", RAILWAY_VOLUME_MOUNT_PATH: "/app/storage",
    STAGING_ROLLOUT_BACKUP_KEY: privateKey(),
    DATABASE_URL: "postgresql://lendya_staging_app:" + randomBytes(24).toString("hex") + target,
    STAGING_OWNER_DATABASE_URL: "postgresql://postgres:" + randomBytes(24).toString("hex") + target,
  };
}

test("restrict the backup to the primary, isolate the preview and PG child environment", () => {
  const original = primary();
  const { pg, key } = binding(original);
  assert.equal(pg.PGHOST, "pgstaging.railway.internal");
  assert.equal(pg.PGUSER, "postgres");
  assert.equal(key.length, 32);
  assert.equal(pg.STAGING_ROLLOUT_BACKUP_KEY, undefined);
  const preview = {
    ...original, RAILWAY_SERVICE_NAME: "lendya-eugene", RAILWAY_SERVICE_ID: "69ec5f9c-21cd-4ed8-baa2-0a0761fa738d",
    STAGING_ORIGIN: "https://lendya-eugene-staging.up.railway.app",
  };
  assert.throws(() => binding(preview));
  delete preview.STAGING_OWNER_DATABASE_URL;
  delete preview.STAGING_ROLLOUT_BACKUP_KEY;
  assert.equal(binding(preview), null);
  for (const change of [
    { RAILWAY_PROJECT_ID: "" }, { RAILWAY_ENVIRONMENT_ID: "" }, { RAILWAY_SERVICE_ID: "" },
    { STAGING_ORIGIN: preview.STAGING_ORIGIN }, { RAILWAY_VOLUME_MOUNT_PATH: "/tmp" },
    { STAGING_ROLLOUT_BACKUP_KEY: "invalid" }, { REGISTRATION_PHONE_ENCRYPTION_KEY: original.STAGING_ROLLOUT_BACKUP_KEY },
    { RECOVERY_EMAIL_ENCRYPTION_KEY: original.STAGING_ROLLOUT_BACKUP_KEY },
    { SIGNUP_PHOTO_KEY: key.toString("base64url") },
    { STAGING_OWNER_DATABASE_URL: original.DATABASE_URL },
    { DATABASE_URL: original.DATABASE_URL + "?host=localhost" },
    { STAGING_OWNER_DATABASE_URL: original.STAGING_OWNER_DATABASE_URL.replace("pgstaging", "other") },
    { STAGING_OWNER_DATABASE_URL: original.STAGING_OWNER_DATABASE_URL.replace("staging", "production") },
  ]) assert.throws(() => binding({ ...original, ...change }));
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "maintenance-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, "private");
  const key = randomBytes(32);
  const source = [Buffer.from("synthetic cutover fixture"), randomBytes(192 * 1024)];
  const dump = consume => consume(source);
  const verify = async stream => assert.deepEqual(await buffer(stream), Buffer.concat(source));
  return { folder, key, source, dump, verify, file: join(folder, "staging.dump.gcm") };
}

test("verify every byte before publication and reuse only the authenticated archive", async t => {
  const { folder, key, source, dump, verify, file } = await fixture(t);
  await backup(folder, key, dump, verify);
  assert.equal((await lstat(folder)).mode & 0o777, 0o700);
  assert.equal((await lstat(file)).mode & 0o777, 0o600);
  const stored = await readFile(file);
  assert.equal(stored.includes(source[0]), false);
  const noRewrite = () => assert.fail("backup already exists");
  await backup(folder, key, noRewrite, verify);
  assert.deepEqual(await readFile(file), stored);
  let exposed = false;
  const neverDecrypt = () => { exposed = true; };
  await assert.rejects(backup(folder, randomBytes(32), dump, neverDecrypt));
  for (const index of [0, 10, 25, stored.length - 1]) {
    const altered = Buffer.from(stored);
    altered[index] ^= 1;
    await writeFile(file, altered);
    await assert.rejects(backup(folder, key, dump, neverDecrypt));
    assert.deepEqual(await readFile(file), altered);
  }
  assert.equal(exposed, false);
});

test("never publish incomplete, oversized or unrestorable archives, or follow links", async t => {
  const { folder, key, dump, verify, file } = await fixture(t);
  await assert.rejects(backup(folder, key, dump, verify, 32));
  await assert.rejects(backup(folder, key, async consume => {
    await dump(consume);
    throw new Error("dump failed");
  }, verify));
  await assert.rejects(backup(folder, key, dump, () => { throw new Error("archive failed"); }));
  await assert.rejects(lstat(file), { code: "ENOENT" });
  await assert.rejects(lstat(join(folder, "staging.dump.partial")), { code: "ENOENT" });
  await symlink(folder, folder + "-link");
  await assert.rejects(backup(folder + "-link", key, dump, verify));
  await chmod(folder, 0o755);
  await assert.rejects(backup(folder, key, dump, verify));
});

test("only the exact health route is available during maintenance", async t => {
  const server = createServer(maintenance);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  for (const [path, method, status] of [
    ["/_staging/health", "GET", 200], ["/_staging/health", "POST", 503], ["/", "GET", 503],
    ["/api/auth/login", "POST", 503], ["/storage/.rollout-8774751/staging.dump.gcm", "GET", 503],
  ]) {
    const response = await fetch(base + path, { method });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    await response.text();
  }
});
