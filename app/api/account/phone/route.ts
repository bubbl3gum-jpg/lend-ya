import { currentSessionToken } from "@/lib/auth";
import { readJsonObject } from "@/lib/api-response";
import { parsePassword } from "@/lib/password-policy";
import { prisma } from "@/lib/prisma";
import { stagingOrigin } from "@/lib/staging-config";
import { registrationPhoneEnabled, openRegistrationPhone } from "@/lib/identity/registration-phone";
import { phoneViewTag, readOwnEncryptedPhone } from "@/lib/identity/self-phone";

function reply(status: number, phone?: string | null) {
  return Response.json(status === 200 ? { phone } : {}, { status, headers: {
    "Cache-Control": "private, no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Cookie",
    ...(status === 429 ? { "Retry-After": "900" } : {}),
  } });
}

export async function POST(request: Request) {
  try {
    const origin = stagingOrigin();
    if (!origin || !registrationPhoneEnabled()) return reply(404);
    const h = request.headers;
    if (h.get("origin") !== origin || h.get("host") !== new URL(origin).host ||
        (h.has("sec-fetch-site") && h.get("sec-fetch-site") !== "same-origin")) return reply(403);
    if (new URL(request.url).search) return reply(400);
    if (h.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return reply(415);
    const token = await currentSessionToken();
    if (!token || h.get("x-hustlen-phone-view") !== phoneViewTag(token)) return reply(401);
    const body = await readJsonObject(request);
    const password = parsePassword(body?.currentPassword, 1);
    if (!body || Object.keys(body).length !== 1 || !password) return reply(400);

    const result = await readOwnEncryptedPhone(prisma, token, password);
    if (result.status !== 200) return reply(result.status);
    if (!result.encrypted) return reply(200, null);
    const phone = openRegistrationPhone(result.id, 2, result.encrypted);
    return phone ? reply(200, phone) : reply(503);
  } catch {
    // Do not send or log request parameters, private payloads or database exceptions.
    return reply(503);
  }
}
