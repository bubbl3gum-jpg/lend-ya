import { changeAppointment } from "@/lib/return-policy/service";
import { prisma } from "@/lib/prisma";
import { logOperationalError } from "@/lib/operational-error";
import { getCurrentUser, currentSessionToken } from "@/lib/auth";
import { stagingOrigin } from "@/lib/staging-config";
import { parsePathId } from "@/lib/api-validation";
import { readJsonObject } from "@/lib/api-response";
import { RentalError } from "@/lib/rental-errors";
import { stagingLocationOrigin, stagingLocationRequest } from "@/lib/meetup/managed-location";
import { isSerializationConflict } from "@/lib/database-conflicts";
import {
  status,
  enroll,
  checkIn,
  acknowledgeFallback,
  issue,
  verify,
  receiveReturn,
  declinePickup,
  assistance,
  temporaryLocation,
} from "@/lib/meetup/service";
async function route(
  request: Request,
  params: Promise<{ id: string; operation: string }>,
) {
  let response: Response;
  try {
    const user = await getCurrentUser();
    if (!user) throw new RentalError("Authentication required.", 401);
    const staging = stagingLocationOrigin();
    if (staging && !stagingLocationRequest(request, staging))
      throw new RentalError("Use the private staging address.", 403);
    const { id: raw, operation } = await params,
      id = parsePathId(raw);
    if (id === null) throw new RentalError("Invalid booking ID.", 400);
    if (request.method === "GET") {
      if (operation !== "status")
        throw new RentalError("Unknown meetup operation.", 404);
      response = Response.json(await status(id, user.id));
    } else {
      if (
        request.headers.get("content-type")?.split(";")[0] !==
        "application/json"
      )
        throw new RentalError("Use JSON for verification requests.", 415);
      const body = await readJsonObject(request);
      if (!body)
        throw new RentalError("Provide a JSON object of at most 32 KB.", 400);
      const handlers: Record<
        string,
        (
          id: number,
          uid: number,
          body: Record<string, unknown>,
        ) => Promise<object>
      > = {
        "test-location": temporaryLocation,
        assistance,
        enroll,
        checkin: checkIn,
        fallback: acknowledgeFallback,
        issue,
        verify,
        receipt: receiveReturn,
        appointment: async (bookingId, actorId, input) => {
          const origin = stagingOrigin() ?? new URL(request.url).origin;
          if (!stagingLocationRequest(request, origin))
            throw new RentalError("Use the booking’s own address.", 403);
          const token = await currentSessionToken();
          if (!token) throw new RentalError("Sign in again.", 401);
          return changeAppointment(prisma, token, actorId, bookingId, input);
        },
        decline: async (bookingId, actorId, input) => {
          const origin = stagingOrigin() ?? new URL(request.url).origin;
          if (!stagingLocationRequest(request, origin))
            throw new RentalError("Use the booking’s own address.", 403);
          const token = await currentSessionToken();
          if (!token) throw new RentalError("Sign in again.", 401);
          return declinePickup(bookingId, actorId, input, token);
        },
      };
      const handler = Object.hasOwn(handlers, operation)
        ? handlers[operation]
        : null;
      if (!handler) throw new RentalError("Unknown meetup operation.", 404);
      const result = await handler(id, user.id, body);
      response =
        "failure" in result
          ? Response.json(
              { error: result.failure },
              { status: "status" in result ? Number(result.status) : 409 },
            )
          : Response.json(result);
    }
  } catch (error) {
    if (error instanceof RentalError)
      response = Response.json(
        { error: error.message },
        { status: error.status },
      );
    else if (isSerializationConflict(error))
      response = Response.json(
        {
          error:
            "Booking changed concurrently; retry with the same request key.",
        },
        { status: 409 },
      );
    else {
      logOperationalError("meetup.request", error);
      response = Response.json(
        {
          error:
            "Meetup verification unavailable. Your existing evidence is preserved; request assistance.",
        },
        { status: 503 },
      );
    }
  }
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Vary", "Cookie");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; operation: string }> },
) {
  return route(request, params);
}
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; operation: string }> },
) {
  return route(request, params);
}
