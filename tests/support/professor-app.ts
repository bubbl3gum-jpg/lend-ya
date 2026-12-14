import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { open, unlink, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { type TestContext } from "node:test";
import { expect } from "playwright/test";
import { freePort, stopApp, writeTestTsConfig } from "../../scripts/local-app-process";
import { deploy, fixtures, openWorkspace } from "../../scripts/testing-panel/workspace";
import { professorEnvironment } from "../../scripts/professor-environment";
import { nextDevBundlerArgs } from "./next-bundler";

export async function professorApp(
  t: TestContext, mail: Parameters<typeof professorEnvironment>[2] = null, options: { retention?: boolean } = {},
) {
  const workspace = await openWorkspace(undefined, "professor");
  t.diagnostic("Owned synthetic workspace " + workspace.id);
  const handles: { app?: ChildProcess; log?: FileHandle } = {};
  t.after(async () => {
    if (handles.app) await stopApp(handles.app);
    await handles.log?.close();
    try { await workspace.cleanup(); await unlink(path.join(workspace.dir, "private.json")); }
    finally { await workspace.admin.end(); }
  });
  await deploy(workspace);
  const { ids, listing } = await fixtures(workspace);
  await writeTestTsConfig(workspace.dir);
  const port = await freePort();
  const base = "http://127.0.0.1:" + port;
  const log = await open(path.join(workspace.dir, "browser-server.log"), "w", 0o600);
  handles.log = log;
  const env = await professorEnvironment(workspace, base, mail);
  if (options.retention) {
    // Disposable test only. Never change normal demo credentials or grants.
    await workspace.verify();
    env.ACCOUNT_PHOTO_KEY = randomBytes(32).toString("hex");
    await workspace.db.query(`GRANT INSERT, SELECT("receipt","userId","expiresAt")
      ON "AccountPhotoPair" TO "${workspace.runtime}"`);
  }
  const app = spawn(process.execPath, [
    "node_modules/next/dist/bin/next", "dev", ...nextDevBundlerArgs(), "--hostname", "127.0.0.1", "--port", String(port),
  ], {
    detached: process.platform !== "win32", stdio: ["ignore", log.fd, log.fd],
    env,
  });
  handles.app = app;
  await expect.poll(async () => {
    if (app.exitCode !== null) throw new Error("Professor app exited. See browser-server.log.");
    return (await fetch(base + "/api/auth/me", { signal: AbortSignal.timeout(2000) }).catch(() => null))?.status;
  }, { timeout: 90000 }).toBe(401);
  return { workspace, ids, base, listing, env };
}
