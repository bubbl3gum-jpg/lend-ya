import { randomUUID } from "node:crypto";
import { link, lstat, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parse } from "dotenv";
import { personalSender } from "../lib/email/config";
import { mailFile, parseProfessorMail } from "./professor-environment";
import { DemoError } from "./testing-panel/workspace";

async function existingSettings() {
  try {
    const info = await lstat(mailFile);
    if (!info.isFile()) throw new DemoError("The mail settings path must be a regular file.");
    const content = await readFile(mailFile, "utf8");
    const fields = ["RECOVERY_EMAIL_MODE", "RECOVERY_EMAIL_FROM", "RECOVERY_EMAIL_TEST_RECIPIENT", "RESEND_API_KEY"];
    if (Object.keys(parse(content)).some(key => !fields.includes(key)))
      throw new DemoError("The file contains other settings. Keep it and follow docs/identity-email/resend.md to edit only the mail fields.");
    return content;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function setup() {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.argv.length !== 2)
    throw new DemoError("Run npm run mail:setup in a private terminal. Enter the key only at the hidden prompt.");

  const original = await existingSettings();
  // No echo for the key, no command-line arguments, shell history or saved readline history.
  let hidden = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const ui = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const stop = new AbortController();
  ui.on("SIGINT", () => stop.abort());
  const ask = async (prompt: string) => (await ui.question(prompt, { signal: stop.signal })).trim();
  try {
    console.log("Set up password reset emails for this Mac. No email will be sent during setup.");
    if (original !== null && (await ask("Replace the existing professor mail settings? [y/N] ")).toLowerCase() !== "y")
      return console.log("Settings unchanged.");
    console.log("1  Try my own inbox using the email I signed up with at Resend. No domain needed.");
    console.log("2  Send to all eligible registered users using a domain verified at https://resend.com/domains");
    const mode = await ask("Choose 1 or 2 > ");
    if (mode !== "1" && mode !== "2") throw new DemoError("Choose 1 or 2. Settings unchanged.");
    const personal = mode === "1";
    const email = await ask(personal
      ? "Your Resend account email (also register this address in the app) > "
      : "Sender email on your verified domain > ");
    console.log("Create a Sending access key at https://resend.com/api-keys");
    process.stdout.write("Paste your key (hidden), then press Return > ");
    hidden = true;
    const key = await ask("");
    hidden = false;
    console.log();
    const settings: Record<string, string> = {
      RECOVERY_EMAIL_MODE: personal ? "professor-resend-personal" : "professor-resend",
      RECOVERY_EMAIL_FROM: personal ? personalSender : email,
      ...(personal ? { RECOVERY_EMAIL_TEST_RECIPIENT: email } : {}),
      RESEND_API_KEY: key,
    };
    parseProfessorMail(settings);
    const contents = Object.entries(settings).map(([name, value]) => name + "=" + value).join("\n") + "\n";
    // Reject dotenv metacharacters that would cause a different address on reload.
    const parsed = parse(contents);
    if (Object.keys(settings).some(name => parsed[name] !== settings[name]))
      throw new DemoError("Check the email address format. Settings unchanged.");
    const temp = mailFile + "." + randomUUID();
    await writeFile(temp, contents, { flag: "wx", mode: 0o600 });
    try {
      if (original === null) await link(temp, mailFile);
      else {
        if (await existingSettings() !== original) throw new DemoError("Settings changed during setup. Please try again.");
        await rename(temp, mailFile);
      }
    } finally {
      await unlink(temp).catch(() => {});
    }
    console.log("Private settings saved. Restart the professor app with the same workspace ID.");
    console.log("Use Forgot your password? with a registered email. Open the link on this Mac.");
  } finally {
    ui.close();
  }
}

setup().catch(error => {
  console.error(error instanceof DemoError ? error.message : "Mail setup stopped. Check that you can write the private settings file.");
  process.exitCode = 1;
});
