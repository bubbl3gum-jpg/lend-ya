import { type ChildProcess, execFileSync } from "node:child_process";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import { parse } from "dotenv";

export async function freePort() {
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
export async function childEnvironment() {
  // The isolated testing panel and professor role do not have chat table access.
  const env: NodeJS.ProcessEnv = { NODE_ENV: "development", CHAT_ENABLED: "false", CHAT_PREVIEW_USER_IDS: "" };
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
export async function stopApp(child: ChildProcess) {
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

export async function writeTestTsConfig(directory: string) {
  await writeFile(
    path.join(directory, "tsconfig.json"),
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
}
