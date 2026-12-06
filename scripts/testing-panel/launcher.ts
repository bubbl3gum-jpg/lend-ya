import "dotenv/config";
import { spawn, type ChildProcess, execFileSync } from "node:child_process";
import { readFile, unlink, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { parse } from "dotenv";
import { nextDevBundlerArgs } from "../../tests/support/next-bundler";
import { controller } from "./controller";
import {
  openWorkspace,
  fixtures,
  source,
  deploy,
  DemoError,
  type Role,
} from "./workspace";

async function freePort() {
  const socket = net.createServer();
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const port = (socket.address() as net.AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    socket.close((e) => (e ? reject(e) : resolve())),
  );
  return port;
}
async function childEnvironment() {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "development" };
  for (const key of [
    "PATH",
    "Path",
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "ComSpec",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LOCALAPPDATA",
    "APPDATA",
    "LANG",
  ])
    if (process.env[key]) env[key] = process.env[key];
  // Next loads project dotenv files itself. Suppress unrelated bindings in this child.
  for (const file of [
    ".env",
    ".env.local",
    ".env.development",
    ".env.development.local",
  ]) {
    try {
      for (const key of Object.keys(parse(await readFile(file))))
        env[key] ??= "";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return env;
}
async function stopApp(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()),
  );
  try {
    if (process.platform === "win32")
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    else process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  await exited;
}

export async function start(requested?: string, headless = false) {
  const w = await openWorkspace(requested);
  console.log(
    "Disposable workspace " +
      w.id +
      " · Resume: npm run demo:testing -- --resume " +
      w.id +
      " · Cleanup: npm run demo:testing -- --clean " +
      w.id,
  );
  let child: ChildProcess | undefined;
  let windows: Awaited<ReturnType<typeof controller>> | undefined;
  let resolveStop!: (clean: boolean) => void;
  const stopped = new Promise<boolean>((resolve) => {
    resolveStop = resolve;
  });
  let closed = false;
  async function close(clean = false) {
    if (closed) return;
    closed = true;
    try {
      await windows?.close();
      if (child) await stopApp(child);
      if (clean) {
        await w.cleanup();
        await unlink(path.join(w.dir, "private.json"));
        console.log("Deleted owned database; local reports retained.");
      }
    } finally {
      await w.db.end().catch(() => {});
      await w.admin.end();
    }
  }
  try {
    const build = source();
    await deploy(w);
    // The hash helper imports the regular Prisma module. Bind it only to the synthetic runtime.
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = w.appUrl.toString();
    let fixture;
    try {
      fixture = await fixtures(w);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
    await writeFile(
      path.join(w.dir, "tsconfig.json"),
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
    const port = await freePort(),
      origin = "http://127.0.0.1:" + port;
    const participants = [fixture.ids.OWNER, fixture.ids.RENTER].join(",");
    const env: NodeJS.ProcessEnv = {
      ...(await childEnvironment()),
      NODE_ENV: "development",
      NEXT_TELEMETRY_DISABLED: "1",
      DATABASE_URL: w.appUrl.toString(),
      MRT_TEST_DATABASE_URL: w.appUrl.toString(),
      MRT_TEST_RUN_ID: w.id,
      FOUNDER_DECISION_DATABASE_URL: "",
      MEETUP_CODE_SECRET: w.keys.qr,
      MEETUP_CONFIRMATION_TTL_SECONDS: "900",
      MEETUP_PREVIEW_USER_IDS: participants,
      MEETUP_TEST_LOCATION_ENABLED: "true",
      MEETUP_TEST_LOCATION_USER_IDS: participants,
    };
    child = spawn(
      process.execPath,
      [
        "node_modules/next/dist/bin/next",
        "dev",
        ...nextDevBundlerArgs(),
        "--hostname",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      { env, detached: process.platform !== "win32", stdio: "ignore" },
    );
    let exited = false;
    child.once("error", () => {
      exited = true;
      resolveStop(false);
    });
    child.once("exit", () => {
      exited = true;
      resolveStop(false);
    });
    const deadline = Date.now() + 120000;
    while (true) {
      if (exited || Date.now() > deadline)
        throw new DemoError(
          "Application startup failed before role verification. Resume this workspace after checking local dependencies.",
        );
      const res = await fetch(origin + "/api/auth/me", {
        redirect: "manual",
        signal: AbortSignal.timeout(3000),
      }).catch(() => null);
      if (res?.status === 401) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    windows = await controller(
      w,
      origin,
      fixture.ids,
      fixture.listing,
      build,
      resolveStop,
      headless,
    );
    console.log(
      "Verified OWNER, RENTER and ADMIN on " +
        origin +
        " · " +
        build.branch +
        " " +
        build.sha,
    );
    return {
      w,
      origin,
      fixture,
      windows,
      close,
      stopped,
      requestStop: resolveStop,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function main(args: string[]) {
  if (
    args.length &&
    (args.length !== 2 ||
      !["--clean", "--resume"].includes(args[0]) ||
      !/^[a-f0-9]{24}$/.test(args[1]))
  )
    throw new DemoError(
      "Use npm run demo:testing, or append -- --resume ID or -- --clean ID.",
    );
  if (args[0] === "--clean") {
    const w = await openWorkspace(args[1]);
    try {
      await w.cleanup();
      await unlink(path.join(w.dir, "private.json"));
      console.log(
        "Deleted owned workspace database. Local reports are retained.",
      );
    } finally {
      await w.admin.end();
      await w.db.end().catch(() => {});
    }
    return;
  }
  let interrupted = false;
  let session: Awaited<ReturnType<typeof start>> | undefined;
  const stop = () => {
    interrupted = true;
    session?.requestStop(false);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const active = await start(args[1]);
    session = active;
    if (interrupted) active.requestStop(false);
    const lines = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    console.log(
      "Type owner, renter or admin and press Enter to reopen a window. Type stop to preserve this workspace.",
    );
    lines.on("line", (line) => {
      const role = line.trim().toUpperCase();
      if (role === "STOP") active.requestStop(false);
      else if (["OWNER", "RENTER", "ADMIN"].includes(role))
        active.windows
          .open(role as Role)
          .catch(() =>
            console.error(
              "Window unavailable. Check this workspace and retry.",
            ),
          );
    });
    lines.on("SIGINT", stop);
    try {
      await active.close(await active.stopped);
    } finally {
      lines.close();
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
