import { createHmac } from "node:crypto";
import { apiError, readJsonObject } from "@/lib/api-response";
import { authenticationLimit } from "@/lib/auth-rate-limit";
import { photoRequestAllowed } from "@/lib/identity/portrait-workspace";
import { advanceSignupContacts, signupContactConfig, signupContacts, signupContactsRequired } from "@/lib/identity/signup-contacts";
import { signupPhotoStorageEnabled } from "@/lib/identity/signup-photos";
import { prisma } from "@/lib/prisma";

async function advance(request: Request) {
  if (!signupContactsRequired()) return new Response(null, { status: 404 });
  const config = signupPhotoStorageEnabled() && await signupContactConfig(prisma);
  if (!config) return apiError("Contact verification unavailable.", 503);
  if (!photoRequestAllowed(request, config.origin)) return apiError("Use the registration page.", 403);

  const body = await readJsonObject(request);
  const pair = signupContacts(body?.email, body?.phone);
  const step = body?.stage;
  if (!body || !pair || (step !== "start" && step !== "email" && step !== "sms") ||
    Object.keys(body).some(key => !["email", "phone", "stage", "proof", "code"].includes(key)))
    return apiError("Check your email address and international phone number.", 400);
  const action = `contact-${step}` as const;
  // Phone numbers have a small search space. Key the rate-limit identifiers
  // before passing them to the existing persistent authentication limiter.
  const key = (value: string) => createHmac("sha256", config.key).update("limit:" + value).digest("hex");
  const limited = await authenticationLimit(action, key(pair.email))
    ?? await authenticationLimit(action, key(pair.phone));
  if (limited) return limited;

  const result = await advanceSignupContacts(config, pair, step, body.proof, body.code);
  return result ? Response.json(result) : apiError("Invalid or expired code.", 422);
}

export async function POST(request: Request) {
  let response;
  try {
    response = await advance(request);
  } catch {
    // Do not log provider details, codes, proofs or contact information.
    response = apiError("Contact verification unavailable.", 503);
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
