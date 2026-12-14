import nodemailer from "nodemailer";
import { gmailRecipient, validGmailSender, type EmailConfig } from "./config";
import type { DeliveryResult } from "./resend";
import type { EmailMessage } from "./templates";

type GmailCredentials = NonNullable<EmailConfig["gmail"]>;
type GmailMessage = Omit<EmailMessage, "to"> & {
  to: string;
  messageId: string;
  envelope: { from: string; to: string[] };
};
export type GmailTransport = (mail: GmailMessage) => Promise<{ accepted: string[]; rejected: string[] }>;

// Only the private setup process and delivery worker import this module.
function gmailConnection(user: string, pass: string) {
  return nodemailer.createTransport({
    host: "smtp.gmail.com", port: 465, secure: true, forceAuth: true,
    tls: { servername: "smtp.gmail.com", minVersion: "TLSv1.2", rejectUnauthorized: true },
    auth: { user, pass }, connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 12_000,
    disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false,
  });
}

export async function verifyGmail(user: string, appPassword: string) {
  if (!validGmailSender(user, appPassword)) return false;
  try {
    const client = gmailConnection(user, appPassword);
    try { return await client.verify(); }
    finally { client.close(); }
  } catch {
    // Provider errors may contain mailbox or login details.
    return false;
  }
}

async function deliver(credentials: GmailCredentials, mail: GmailMessage) {
  const client = gmailConnection(credentials.user, credentials.appPassword);
  try {
    return await client.sendMail({ ...mail, signal: AbortSignal.timeout(20_000) });
  } finally { client.close(); }
}

export async function sendWithGmail(
  credentials: GmailCredentials | undefined, id: string, message: EmailMessage, transport?: GmailTransport,
): Promise<DeliveryResult> {
  if (!credentials || !validGmailSender(credentials.user, credentials.appPassword) ||
      message.from !== "Hustlen' <" + credentials.user + ">" ||
      message.to.length !== 1 || !gmailRecipient(message.to[0]) || !/^[a-f0-9-]{36}$/.test(id))
    return { outcome: "permanent", code: "SMTP_ADDRESS_BLOCKED" };
  const to = message.to[0];
  const mail: GmailMessage = {
    from: message.from, to, subject: message.subject, html: message.html, text: message.text,
    messageId: "<" + id + "@gmail.com>", envelope: { from: credentials.user, to: [to] },
  };
  try {
    const result = await (transport ? transport(mail) : deliver(credentials, mail));
    if (result.accepted.length === 1 && result.accepted[0] === to && !result.rejected.length)
      return { outcome: "accepted", providerId: mail.messageId };
    return { outcome: "permanent", code: "SMTP_REJECTED" };
  } catch (error) {
    const { code, responseCode } = (error ?? {}) as { code?: string; responseCode?: number };
    if (code === "EAUTH" || responseCode === 535)
      return { outcome: "unavailable", code: "PROVIDER_AUTH", retryAfterMs: 60_000 };
    if (responseCode && responseCode >= 500 && responseCode < 600)
      return { outcome: "permanent", code: "SMTP_REJECTED" };
    if (responseCode && responseCode >= 400 && responseCode < 500)
      return { outcome: "temporary", code: "SMTP_TEMPORARY", retryAfterMs: 60_000 };
    if (code === "EDNS" || code === "ECONNREFUSED" || code === "ENOTFOUND")
      return { outcome: "unavailable", code: "PROVIDER_NETWORK", retryAfterMs: 30_000 };
    // A disconnect after DATA can mean Google accepted the message. SMTP has
    // no idempotency key, so never auto-resend after ambiguous delivery.
    return { outcome: "permanent", code: "SMTP_DELIVERY_UNKNOWN" };
  }
}
