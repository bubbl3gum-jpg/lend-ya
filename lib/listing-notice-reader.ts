import "server-only";
import { internalServerError } from "@/lib/api-response";
import { getCurrentUser } from "@/lib/auth";

export async function ownerNoticeResponse(request: Request, run: (ownerId: number) => Promise<Response>) {
  let response: Response;
  try {
    const user = await getCurrentUser();
    const viewer = request.headers.get("x-listing-viewer");
    // A tab left open across a change of account cannot read the next user's notices.
    if (!user || viewer !== String(user.id)) {
      response = Response.json({ error: "Sign in again." }, { status: user ? 403 : 401 });
    } else {
      response = await run(user.id);
    }
  } catch (error) {
    response = internalServerError("Listing notices", error);
  }
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Vary", "Cookie, X-Listing-Viewer");
  return response;
}
