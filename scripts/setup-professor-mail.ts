import { randomUUID } from "node:crypto";
import { link, lstat, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parse } from "dotenv";
import { personalSender } from "../lib/email/config";
import { verifyGmail } from "../lib/email/gmail";
import { mailFile, parseProfessorMail } from "./professor-environment";
import { DemoError } from "./testing-panel/workspace";

async function existingSettings() {
  try {
    const info = await lstat(mailFile);
    if (!info.isFile()) throw new DemoError("The mail settings path must be a regular file.");
    const content = await readFile(mailFile, "utf8");
    const fields = ["RECOVERY_EMAIL_MODE", "RECOVERY_EMAIL_FROM", "RECOVERY_EMAIL_TEST_RECIPIENT", "RESEND_API_KEY", "RECOVERY_GMAIL_APP_PASSWORD"];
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
    throw new DemoError("Run npm run mail:setup in a private terminal. Enter credentials only at the hidden prompt.");

  const original = await existingSettings();
  // Hide addresses too, in case a credential is pasted at the wrong prompt.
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
    console.log("3  Send to all eligible registered users from a dedicated Gmail account. No domain needed.");
    const mode = await ask("Choose 1, 2 or 3 > ");
    if (!["1", "2", "3"].includes(mode)) throw new DemoError("Choose 1, 2 or 3. Settings unchanged.");
    const personal = mode === "1";
    const gmail = mode === "3";
    hidden = true;
    const askPrivate = async (prompt: string) => {
      process.stdout.write(prompt);
      const value = await ask("");
      console.log();
      return value;
    };
    const email = (await askPrivate(gmail
      ? "Dedicated sender address ending in @gmail.com (hidden) > "
      : personal ? "Your Resend account email (hidden, also register this address in the app) > "
        : "Sender email on your verified domain (hidden) > ")).toLowerCase();
    if (!email.includes("@") || (gmail && !email.endsWith("@gmail.com")))
      throw new DemoError("Check the email address. Settings unchanged.");

    let settings: Record<string, string>;
    if (gmail) {
      console.log("1. Turn on 2-Step Verification for that account at https://myaccount.google.com/signinoptions/two-step-verification");
      console.log("2. Create an app password named Lend-Ya at https://myaccount.google.com/apppasswords");
      console.log("3. Paste the 16-letter app password below. Spaces are fine. Never enter your normal Google password.");
      console.log("Pressing Return will check the login with Gmail before saving. No email will be sent.");
      const appPassword = await askPrivate("Gmail app password (hidden) > ");
      settings = {
        RECOVERY_EMAIL_MODE: "professor-gmail",
        RECOVERY_EMAIL_FROM: email,
        RECOVERY_GMAIL_APP_PASSWORD: appPassword.replace(/\s+/g, ""),
      };
    } else {
      console.log("Create a Sending access key at https://resend.com/api-keys");
      settings = {
        RECOVERY_EMAIL_MODE: personal ? "professor-resend-personal" : "professor-resend",
        RECOVERY_EMAIL_FROM: personal ? personalSender : email,
        ...(personal ? { RECOVERY_EMAIL_TEST_RECIPIENT: email } : {}),
        RESEND_API_KEY: await askPrivate("Paste your key (hidden), then press Return > "),
      };
    }
    parseProfessorMail(settings);
    const contents = Object.entries(settings).map(([name, value]) => name + "=" + value).join("\n") + "\n";
    // Reject dotenv metacharacters that would cause a different address on reload.
    const parsed = parse(contents);
    if (Object.keys(settings).some(name => parsed[name] !== settings[name]))
      throw new DemoError("Check the email address format. Settings unchanged.");
    if (gmail) {
      console.log("Checking sign-in with Gmail…");
      const verified = await verifyGmail(email, settings.RECOVERY_GMAIL_APP_PASSWORD).catch(() => false);
      stop.signal.throwIfAborted();
      if (!verified)
        throw new DemoError("Couldn’t sign in to Gmail. Check your connection and use an app password created for this sender. Settings unchanged.");
      console.log("Gmail sign-in verified. Send a reset request in the app to check inbox delivery.");
    }
    const temp = mailFile + "." + randomUUID();
    await writeFile(temp, contents, { flag: "wx", mode: 0o600 });
    try {
      stop.signal.throwIfAborted();
      if (original === null) await link(temp, mailFile);
      else {
        if (await existingSettings() !== original) throw new DemoError("Settings changed during setup. Please try again.");
        stop.signal.throwIfAborted();
        await rename(temp, mailFile);
      }
    } finally {
      await unlink(temp).catch(() => {});
    }
    console.log("Private settings saved. Restart the professor app with the same workspace ID.");
    console.log("Use Forgot your password? with a registered email. Open the link on this Mac.");
  } catch (error) {
    if (stop.signal.aborted) throw new DemoError("Mail setup cancelled. Settings unchanged.");
    throw error;
  } finally {
    ui.close();
  }
}

setup().catch(error => {
  console.error(error instanceof DemoError ? error.message : "Mail setup stopped. Check that you can write the private settings file.");
  process.exitCode = 1;
});
