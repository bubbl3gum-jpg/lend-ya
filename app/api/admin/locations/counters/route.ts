import { adminMutation } from "@/lib/admin/mutations";
import { reviseCounter } from "@/lib/admin/counters";

export function POST(request: Request) {
  return adminMutation(request, (actor, body) => reviseCounter(request, actor, body));
}
