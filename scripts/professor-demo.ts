import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { hkdfSync } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { nextDevBundlerArgs } from "../tests/support/next-bundler";
import { childEnvironment, freePort, stopApp, writeTestTsConfig } from "./local-app-process";
import { DemoError, deploy, fixtures, openWorkspace, roles } from "./testing-panel/workspace";

async function savedPort(dir: string) {
  const file = path.join(dir, "app-port");
  try {
    const port = Number(await readFile(file, "utf8"));
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      throw new DemoError("The saved web port is invalid.");
    return port;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const port = await freePort();
    await writeFile(file, String(port), { flag: "wx", mode: 0o600 });
    return port;
  }
}

async function main(args: string[]) {
  if (args.length && (args.length !== 2 || args[0] !== "--resume" || !/^[a-f0-9]{24}$/.test(args[1])))
    throw new DemoError("Use npm run demo:professor or append -- --resume ID.");
  const w = await openWorkspace(args[1], "professor");
  console.log(`Workspace ${w.id}. Resume this database with npm run demo:professor -- --resume ${w.id}`);
  const children: ChildProcess[] = [];
  const stopped = new AbortController();
  const stop = () => stopped.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await deploy(w);
    const { listing } = await fixtures(w);
    await writeTestTsConfig(w.dir);
    const signIns = path.join(w.dir, "sign-in.txt");
    // These are initial passwords. Resuming never rewrites credentials in the database.
    await writeFile(signIns, roles.map(role => `${role}  ${w.email(role)}  ${w.keys.passwords[role]}`).join("\n") + "\n", { mode: 0o600 });
    const port = await savedPort(w.dir);
    const origin = `http://127.0.0.1:${port}`;
    const env: NodeJS.ProcessEnv = {
      ...await childEnvironment(), DATABASE_URL: w.appUrl.toString(), MRT_TEST_DATABASE_URL: w.appUrl.toString(),
      HUSTLEN_PORTRAIT_PRACTICE: "owned-sample-card",
      MRT_TEST_RUN_ID: w.id, NEXT_TELEMETRY_DISABLED: "1", FOUNDER_DECISION_DATABASE_URL: "",
      MEETUP_CODE_SECRET: w.keys.qr, MEETUP_CONFIRMATION_TTL_SECONDS: "900",
      MEETUP_CHALLENGE_TTL_SECONDS: "180", MEETUP_CHECKIN_TTL_SECONDS: "600",
      MEETUP_STATION_RADII_JSON: "{}", MEETUP_STATION_RADIUS_M: "200", MEETUP_INTERCHANGE_RADIUS_M: "350",
      MEETUP_MAX_ACCURACY_M: "100", MEETUP_TEST_LOCATION_ENABLED: "false", MEETUP_TEST_LOCATION_USER_IDS: "",
      RECOVERY_EMAIL_MODE: "local-inbox", RECOVERY_APP_ORIGIN: origin, RECOVERY_EMAIL_FROM: "recovery@example.test",
      RECOVERY_EMAIL_TEST_RECIPIENT: w.email("RENTER"), RECOVERY_TRUSTED_IP_HEADER: "", RESEND_API_KEY: "",
      RECOVERY_EMAIL_ENCRYPTION_KEY: Buffer.from(hkdfSync("sha256", Buffer.from(w.keys.qr, "hex"), w.id, "professor-recovery-outbox", 32)).toString("base64"),
    };
    let failed: string | undefined;
    function start(label: string, cli: string[]) {
      const child = spawn(process.execPath, cli, { env, stdio: "inherit", detached: process.platform !== "win32" });
      children.push(child);
      const exited = () => { if (!stopped.signal.aborted) { failed = label; stop(); } };
      child.once("error", exited);
      child.once("exit", exited);
    }
    if (stopped.signal.aborted) return;
    start("Web server", ["node_modules/next/dist/bin/next", "dev", ...nextDevBundlerArgs(), "--hostname", "127.0.0.1", "--port", String(port)]);
    start("Local inbox worker", ["--import", "tsx", "scripts/email-worker.ts"]);
    const deadline = Date.now() + 120_000;
    while (!stopped.signal.aborted) {
      const probe = await fetch(origin + "/api/auth/me", { redirect: "manual", signal: AbortSignal.timeout(3000) }).catch(() => null);
      if (probe?.status === 401) break;
      if (Date.now() > deadline) throw new DemoError("Web server startup timed out. The workspace is preserved.");
      await sleep(250);
    }
    if (!stopped.signal.aborted) {
      console.log(`Open ${origin}/login in separate browser profiles. Initial logins in ${signIns}.`);
      console.log(`Tent: ${origin}/listings/${listing}. Bob’s local recovery inbox: ${w.dir}/inbox. Ctrl-C preserves this workspace.`);
      await new Promise<void>((resolve) => stopped.signal.addEventListener("abort", () => resolve(), { once: true }));
    }
    if (failed) throw new DemoError(failed + " stopped. Check the output above. The workspace is preserved.");
  } finally {
    stop();
    await Promise.all(children.map(stopApp));
    await w.db.end();
    await w.admin.end();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof DemoError ? error.message : "Demo startup failed. Check local PostgreSQL and Prisma setup. Private details omitted.");
  process.exitCode = 1;
});
