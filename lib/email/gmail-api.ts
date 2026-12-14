import nodemailer from "nodemailer";
import { gmailRecipient, validGmailSender, type EmailConfig } from "./config";
import type { DeliveryResult } from "./resend";
import type { EmailMessage } from "./templates";

const gmailSendScope = "https://www.googleapis.com/auth/gmail.send";
const post = {
  method: "POST", cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
} as const;
const authFailure = { outcome: "unavailable", code: "PROVIDER_AUTH", retryAfterMs: 300_000 } as const;
const providerUnavailable = { outcome: "unavailable", code: "PROVIDER_NETWORK", retryAfterMs: 60_000 } as const;

// No mailbox, headers, attachments or URLs are accepted from an HTTP request.
// The caller has authenticated the encrypted job and rechecked its recipient.
export async function sendWithGmailApi(
  credentials: EmailConfig["gmailApi"], jobId: string, mail: EmailMessage, fetcher: typeof fetch = fetch,
): Promise<DeliveryResult> {
  if (!credentials) return authFailure;
  const { user, clientId, clientSecret, refreshToken } = credentials;
  if (!validGmailSender(user, undefined, false) || mail.from !== "Hustlen' <" + user + ">" ||
      !/^[a-f0-9-]{36}$/.test(jobId) || mail.to.length !== 1 || !gmailRecipient(mail.to[0]) ||
      /[\r\n]/.test(mail.subject)) return { outcome: "permanent", code: "GMAIL_MESSAGE_BLOCKED" };

  // Stream transport only composes MIME in memory. No SMTP or filesystem reads.
  const composer = nodemailer.createTransport({
    streamTransport: true, newline: "windows", buffer: true,
    disableFileAccess: true, disableUrlAccess: true, logger: false,
  });
  let raw: string;
  try {
    const result = await composer.sendMail({
      from: { name: "Hustlen'", address: user }, to: { name: "", address: mail.to[0] },
      messageId: "<" + jobId + "@gmail.com>", subject: mail.subject, text: mail.text, html: mail.html,
    });
    if (!Buffer.isBuffer(result.message) || result.envelope.to.length !== 1 || result.envelope.to[0] !== mail.to[0])
      return { outcome: "permanent", code: "GMAIL_MESSAGE_BLOCKED" };
    raw = result.message.toString("base64url");
  } catch {
    return { outcome: "permanent", code: "GMAIL_MESSAGE_BLOCKED" };
  } finally { composer.close(); }

  // A token request can safely be retried. Require a dedicated send-only grant.
  let token: string;
  try {
    const response = await fetcher("https://oauth2.googleapis.com/token", {
      ...post, signal: AbortSignal.timeout(8_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token", client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken,
      }),
    });
    if (response.status === 429 || response.status >= 500) return providerUnavailable;
    if (response.status !== 200) return authFailure;
    const result = await response.json();
    if (result?.token_type !== "Bearer" || result.scope !== gmailSendScope ||
        typeof result.access_token !== "string" || !/^[\w.~+/-]{16,4096}={0,2}$/.test(result.access_token)) return authFailure;
    token = result.access_token;
  } catch { return providerUnavailable; }

  // Gmail has no idempotency key. Lost acknowledgements, redirects, 5xx and
  // unrecognizable successes must not automatically trigger a second send.
  try {
    const response = await fetcher("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      ...post, signal: AbortSignal.timeout(10_000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ raw }),
    });
    if (response.status === 401 || response.status === 403) return authFailure;
    if (response.status === 429) return { outcome: "unavailable", code: "PROVIDER_LIMIT", retryAfterMs: 60_000 };
    if (response.status === 400) return { outcome: "permanent", code: "GMAIL_REJECTED" };
    if (response.status === 200) {
      const result = await response.json();
      if (typeof result?.id === "string" && /^[a-f0-9]{8,32}$/i.test(result.id))
        return { outcome: "accepted", providerId: result.id };
    }
  } catch { /* Never expose provider responses or private parameters. */ }
  return { outcome: "permanent", code: "GMAIL_DELIVERY_UNKNOWN" };
}
