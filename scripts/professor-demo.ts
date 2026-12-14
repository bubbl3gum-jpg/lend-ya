import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { cameraAssetsReady } from "../lib/identity/portrait-workspace";
import { professorEnvironment, professorMailSettings, workerMailEnv } from "./professor-environment";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { nextDevBundlerArgs } from "../tests/support/next-bundler";
import { freePort, stopApp, writeTestTsConfig } from "./local-app-process";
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
  if (args.length === 1 && args[0] === "--check-mail") {
    const mail = await professorMailSettings();
    if (!mail)
      throw new DemoError("Reset email is off. Run npm run mail:setup to connect Gmail or Resend.");
    console.log(mail.gmailAppPassword ? "Gmail for all eligible registered accounts." : mail.testRecipient ? "Personal inbox only." : "Verified-domain mode for all eligible accounts.");
    console.log("Private mail settings passed local checks. No mail sent. Confirm delivery by requesting a reset for a registered address.");
    return;
  }
  if (args.length && (args.length !== 2 || args[0] !== "--resume" || !/^[a-f0-9]{24}$/.test(args[1])))
    throw new DemoError("Use npm run demo:professor or append -- --resume ID.");
  const mail = await professorMailSettings();
  if (!await cameraAssetsReady()) {
    console.warn("Camera comparison is unavailable. Run npm run face:prepare before launch to enable it.");
  }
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
    const env = await professorEnvironment(w, origin, mail);
    let failed: string | undefined;
    function start(label: string, cli: string[], childEnv = env) {
      const child = spawn(process.execPath, cli, { env: childEnv, stdio: "inherit", detached: process.platform !== "win32" });
      children.push(child);
      const exited = () => { if (!stopped.signal.aborted) { failed = label; stop(); } };
      child.once("error", exited);
      child.once("exit", exited);
    }
    if (stopped.signal.aborted) return;
    start("Web server", ["node_modules/next/dist/bin/next", "dev", ...nextDevBundlerArgs(), "--hostname", "127.0.0.1", "--port", String(port)]);
    if (mail) start("Recovery worker", ["--import", "tsx", "scripts/email-worker.ts"],
      { ...env, ...workerMailEnv(mail) });
    const deadline = Date.now() + 120_000;
    while (!stopped.signal.aborted) {
      const probe = await fetch(origin + "/api/auth/me", { redirect: "manual", signal: AbortSignal.timeout(3000) }).catch(() => null);
      if (probe?.status === 401) break;
      if (Date.now() > deadline) throw new DemoError("Web server startup timed out. The workspace is preserved.");
      await sleep(250);
    }
    if (!stopped.signal.aborted) {
      console.log(`Open ${origin}/login in separate browser profiles. Initial logins in ${signIns}.`);
      console.log(!mail ? "Reset email is off. Run npm run mail:setup and resume this workspace to enable it."
        : mail.gmailAppPassword ? "Gmail configured for eligible registered accounts. Open reset links on this computer."
        : mail.testRecipient ? "Personal Resend mode. Only the registered address matching your Resend account can receive a link on this Mac."
        : "Resend configured. Register with a real mailbox and open reset links on this computer.");
      console.log(`Tent: ${origin}/listings/${listing}. Ctrl-C preserves this workspace.`);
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
