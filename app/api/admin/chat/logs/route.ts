import { chatApi, fail, fields, integer, json, page } from "@/lib/chat/http";
import { listChatLogs, readChatLog } from "@/lib/chat/logs";

export async function GET(request: Request) {
  return chatApi(async (admin) => {
    const { params, limit } = page(request, ["before", "limit", "bookingId", "conversationId"]);
    const optionalId = (key: string) => params.has(key) ? integer(params.get(key)) : undefined;
    return listChatLogs(admin.id, limit, optionalId("before"), optionalId("bookingId"), optionalId("conversationId"));
  }, true);
}

export async function POST(request: Request) {
  return chatApi(async (admin) => {
    page(request, []);
    const body = await json(request);
    fields(body, ["conversationId", "purpose", "limit", "before"]);
    const limit = body.limit === undefined ? 50 : integer(body.limit);
    if (limit > 50) fail(400, "INVALID_INPUT", "Page limit is 50.");
    return readChatLog(
      admin.id, integer(body.conversationId), body.purpose, limit,
      body.before === undefined ? undefined : integer(body.before),
    );
  }, true);
}
