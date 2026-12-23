// One-off Railway staging cutover. No shared web routes, migrations or live restore.
import { execFileSync, spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { constants, readFileSync } from "node:fs";
import { link, lstat, mkdir, open, statfs, unlink } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const project = "a8c3d67d-3862-4a45-b0b7-19af6c7d498f";
const environment = "40222e7d-7bc5-45a7-80f1-4652ded1149b";
const marker = "lendya-staging-v1:" + project + ":" + environment;
const databaseMarker = "hustlen-mrt-test:" + createHash("sha256").update(marker).digest("hex").slice(0, 24);
const database = "hustlen_test_railway_staging";
const mount = "/app/storage";
const archivePath = join(mount, ".rollout-8774751");
const bin = "/usr/lib/postgresql/17/bin/";
const MiB = 1024 * 1024;
const maximum = 512 * MiB;
const label = Buffer.from("Hustlen/Railway/8774751/v1\0" + marker);
const header = Buffer.from("HUSTPG01"); // magic | 12-byte IV | encrypted pg_dump -Fc | 16-byte GCM tag
const reject = () => { throw new Error("Staging cutover check failed."); };

export function binding(env) {
  const preview = env.RAILWAY_SERVICE_NAME === "lendya-eugene" &&
    env.RAILWAY_SERVICE_ID === "69ec5f9c-21cd-4ed8-baa2-0a0761fa738d" &&
    env.STAGING_ORIGIN === "https://lendya-eugene-staging.up.railway.app";
  const primary = env.RAILWAY_SERVICE_NAME === "lendya" &&
    env.RAILWAY_SERVICE_ID === "3da417ce-89cb-4b21-b004-366c65c5adba" &&
    env.STAGING_ORIGIN === "https://lendya-staging.up.railway.app";
  if ((!preview && !primary) || env.RAILWAY_PROJECT_ID !== project ||
      env.RAILWAY_ENVIRONMENT_ID !== environment || env.RAILWAY_VOLUME_MOUNT_PATH !== mount ||
      env.LENDYA_STAGING !== "1" || env.NODE_ENV !== "production") reject();
  if (preview) {
    if (env.STAGING_OWNER_DATABASE_URL || env.STAGING_ROLLOUT_BACKUP_KEY) reject();
    return null;
  }
  const key = Buffer.from(env.STAGING_ROLLOUT_BACKUP_KEY ?? "", "base64");
  if (key.length !== 32 || key.toString("base64") !== env.STAGING_ROLLOUT_BACKUP_KEY ||
      [env.RECOVERY_EMAIL_ENCRYPTION_KEY, env.REGISTRATION_PHONE_ENCRYPTION_KEY, env.SIGNUP_PHOTO_KEY]
        .some(value => value && Buffer.from(value, "base64").equals(key))) reject();
  const owner = URL.parse(env.STAGING_OWNER_DATABASE_URL);
  const app = URL.parse(env.DATABASE_URL);
  for (const url of [owner, app]) {
    if (!url || !["postgres:", "postgresql:"].includes(url.protocol) ||
        url.host !== "pgstaging.railway.internal:5432" || url.pathname !== "/" + database ||
        url.hash || url.search || !url.password) reject();
  }
  if (owner.username !== "postgres" || app.username !== "lendya_staging_app" ||
      !/^[a-zA-Z0-9_-]{32,128}$/.test(app.password) || decodeURIComponent(owner.password) === app.password) reject();
  return { key, pg: {
    PGHOST: owner.hostname, PGPORT: owner.port, PGDATABASE: database, PGUSER: "postgres",
    PGPASSWORD: decodeURIComponent(owner.password), PGCONNECT_TIMEOUT: "10",
    PGOPTIONS: "-c default_transaction_read_only=on",
  } };
}

function verifyTarget(pg) {
  const query = "SELECT current_user = session_user AND session_user='postgres'" +
    " AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999" +
    " AND d.datdba = 'postgres'::regrole AND d.datname='" + database + "'" +
    " AND shobj_description(d.oid,'pg_database')='" + databaseMarker + "'" +
    " AND shobj_description(r.oid,'pg_authid')='" + marker + "'" +
    " AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit" +
    " OR r.rolreplication OR r.rolbypassrls) AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)" +
    " AND NOT has_database_privilege(r.oid,d.oid,'CREATE') AND NOT has_schema_privilege(r.oid,'public','CREATE')" +
    " AND NOT EXISTS (SELECT FROM manual_panel.registration_phone WHERE version <> 1)" +
    " FROM pg_database d, pg_roles r WHERE d.datname=current_database() AND r.rolname='lendya_staging_app';";
  const result = execFileSync(bin + "psql", ["-XAtqw", "-v", "ON_ERROR_STOP=1"], {
    env: pg, input: query, stdio: ["pipe", "pipe", "ignore"], timeout: 15_000, maxBuffer: 1024,
  });
  if (result.toString().trim() !== "t") reject();
}

async function viaPostgres(program, args, env, io) {
  const child = spawn(bin + program, args, {
    env, stdio: ["pipe", "pipe", "ignore"], timeout: 90_000, killSignal: "SIGKILL",
  });
  try {
    const [[code]] = await Promise.all([once(child, "close"), io(child)]);
    if (code !== 0) reject();
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
}

function dump(pg, consume) {
  return viaPostgres("pg_dump", ["-Fc", "-w", "--lock-wait-timeout=10s"], pg, child => {
    child.stdin.end();
    return consume(child.stdout);
  });
}

// No database, credentials or commands executed. Read all archive data into a discard sink.
function checkArchive(stream) {
  return viaPostgres("pg_restore", ["-Fc", "-w", "--file=/dev/null"], {}, child => {
    child.stdout.resume();
    return pipeline(stream, child.stdin);
  });
}

async function writeEncrypted(file, key, source, limit) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(label);
  const prefix = Buffer.concat([header, iv]);
  let size = prefix.length + 16;
  await file.writeFile(prefix);
  for await (const part of source) {
    size += part.length;
    if (size > limit) reject();
    await file.writeFile(cipher.update(part));
  }
  await file.writeFile(Buffer.concat([cipher.final(), cipher.getAuthTag()]));
  await file.sync();
}

async function verify(path, key, check) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const start = header.length + 12;
    const end = info.size - 16;
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o600 ||
        end <= start || info.size > maximum || Date.now() - info.mtimeMs > 86_400_000) reject();
    const prefix = Buffer.alloc(start);
    const tag = Buffer.alloc(16);
    if ((await file.read(prefix, 0, start, 0)).bytesRead !== start ||
        !prefix.subarray(0, header.length).equals(header) ||
        (await file.read(tag, 0, tag.length, end)).bytesRead !== 16) reject();
    async function* decrypt() {
      const cipher = createDecipheriv("aes-256-gcm", key, prefix.subarray(header.length));
      cipher.setAAD(label);
      cipher.setAuthTag(tag);
      for await (const chunk of file.createReadStream({ start, end: end - 1, autoClose: false })) {
        yield cipher.update(chunk);
      }
      cipher.final();
    }
    // Authenticate the complete file before exposing any plaintext to pg_restore.
    for await (const chunk of decrypt()) chunk.fill(0);
    await check(decrypt());
  } finally {
    await file.close();
  }
}

export async function backup(directory, key, produce, check = checkArchive, cap = maximum) {
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o700) reject();
  const final = join(directory, "staging.dump.gcm");
  const partial = join(directory, "staging.dump.partial");
  const present = await lstat(final).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (present) {
    await verify(final, key, check);
    return;
  }

  const fs = await statfs(directory);
  const limit = Math.min(maximum, cap, fs.bavail * fs.bsize - 64 * MiB);
  if (limit <= 0) reject();
  const file = await open(partial, "wx", 0o600);
  try {
    try { await produce(stream => writeEncrypted(file, key, stream, limit)); }
    finally { await file.close(); }
    await verify(partial, key, check);
    await link(partial, final); // Atomic and exclusive even if another writer races publication.
  } finally {
    await unlink(partial);
  }
}

export function maintenance(req, res) {
  const health = req.url === "/_staging/health" && ["GET", "HEAD"].includes(req.method);
  res.writeHead(health ? 200 : 503, {
    "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8",
    ...(health ? {} : { "Retry-After": "60" }),
  }).end(health ? "OK" : "Hustlen’ is briefly offline for maintenance. Please try again soon.");
}

async function start() {
  process.umask(0o077);
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || process.getuid() !== 0 ||
      !readFileSync("/proc/self/mountinfo", "utf8").split("\n").some(line => line.split(" ")[4] === mount)) reject();
  const target = binding(process.env);
  if (target) {
    try {
      verifyTarget(target.pg);
      await backup(archivePath, target.key, stream => dump(target.pg, stream));
      console.log("Staging encrypted archive authenticated and verified.");
    } finally {
      target.key.fill(0);
      delete target.pg.PGPASSWORD;
    }
  }
  for (const name of Object.keys(process.env)) delete process.env[name];
  process.setgroups([]);
  process.setgid(65534);
  process.setuid(65534);
  const server = createServer(maintenance);
  server.listen(port, "0.0.0.0");
  await once(server, "listening");
  console.log("Staging maintenance active.");
}

if (import.meta.main) {
  start().catch(() => {
    console.error("Staging maintenance checks failed. Traffic remains closed on this instance.");
    process.exit(1);
  });
}
