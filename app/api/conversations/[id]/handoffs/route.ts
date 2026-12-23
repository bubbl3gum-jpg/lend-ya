import { currentSessionToken } from "@/lib/auth";
import { chatApi, fail, integer, json } from "@/lib/chat/http";
import { changeHandoff } from "@/lib/chat/service";
import { primaryStagingService, stagingOrigin } from "@/lib/staging-config";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return chatApi(async user => {
    const origin = stagingOrigin();
    if (!primaryStagingService(process.env) || !origin) fail(404, "NOT_FOUND", "Handoff unavailable.");
    if (request.headers.get("origin") !== origin || request.headers.get("host") !== new URL(origin).host ||
        request.headers.get("x-chat-viewer") !== String(user.id) || new URL(request.url).search)
      fail(403, "HANDOFF_DENIED", "Reopen the conversation on this site.");
    const token = await currentSessionToken();
    if (!token) fail(401, "AUTH_REQUIRED", "Sign in to change the handoff time.");
    return changeHandoff(user.id, token, integer((await ctx.params).id), await json(request));
  });
}
