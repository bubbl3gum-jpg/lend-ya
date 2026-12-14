import { parseCurrency, parsePositiveInteger, parseRequiredString } from "../api-validation";

export function parseGrant(body: Record<string, unknown>) {
  if (Object.keys(body).some(key => !["userId", "amount", "reason", "requestId"].includes(key))) return null;
  const userId = parsePositiveInteger(body.userId);
  const amount = typeof body.amount === "string" ? parseCurrency(body.amount, false) : null;
  const reason = parseRequiredString(body.reason, 300);
  const requestId = body.requestId;
  if (!userId || userId > 2147483647 || !amount || !reason || reason.includes("\0") ||
      typeof requestId !== "string" || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(requestId)) {
    return null;
  }
  return { userId, amount: amount.toFixed(2), reason, requestId };
}
