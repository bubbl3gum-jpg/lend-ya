import "server-only";
import { currentSessionToken, getCurrentUser } from "./auth";
import { prisma } from "./prisma";
import { primaryStagingService, stagingOrigin } from "./staging-config";
import { stagingLocationRequest } from "./meetup/managed-location";
import { verifiedStagingWorkspace } from "./staging-workspace";

export async function reportSession(request?: Request) {
  const origin = stagingOrigin();
  if (
    !origin ||
    !primaryStagingService(process.env) ||
    (request && !stagingLocationRequest(request, origin))
  )
    return null;
  const user = await getCurrentUser(),
    token = await currentSessionToken();
  if (
    !user ||
    !token ||
    user.accountStatus !== "ACTIVE" ||
    !(await verifiedStagingWorkspace(prisma))
  )
    return null;
  return { id: user.id, admin: user.role === "ADMIN", token };
}
export type ReportSession = NonNullable<
  Awaited<ReturnType<typeof reportSession>>
>;
export const channels = {
  ALL: "All types",
  MEMBER: "Profile",
  LISTING: "Listing",
  CHAT: "Chat",
  MEETUP: "Meetup help",
  THEFT: "Suspected theft",
  DISPUTE: "Rental dispute",
};
export type Entry = {
  source: Exclude<keyof typeof channels, "ALL">;
  ref: number;
  state: string;
  category: string;
  filed: string;
  pending: boolean;
  priority: number;
  safety: boolean;
  version: number;
  scoped: boolean;
  assigned: boolean;
  reporter?: number;
  subject?: number;
  statement?: string;
  warning?: number;
  fabricated?: boolean;
  strikes?: number;
  history?: { actor: number; action: string; at: string; reason: string }[];
};
export async function reportPage(
  session: ReportSession,
  params: Record<string, string | string[] | undefined>,
) {
  const { id, token, admin } = session;
  const page =
    typeof params.p === "string" && /^[1-9]\d{0,5}$/.test(params.p)
      ? Number(params.p)
      : 1;
  const scope =
    typeof params.scope === "string" &&
    (["ALL", "OPEN", "CLOSED"].includes(params.scope) ||
      (admin && params.scope === "REPEATED"))
      ? params.scope
      : admin
        ? "OPEN"
        : "ALL";
  const channel =
    typeof params.channel === "string" &&
    Object.hasOwn(channels, params.channel)
      ? params.channel
      : "ALL";
  const rows = await prisma.$queryRaw<
    { item: Entry }[]
  >`SELECT manual_panel.report_list(${token},${id}::int,${scope},${channel},${(page - 1) * 25}::int) item`;
  return {
    page,
    scope,
    channel,
    items: rows.slice(0, 25).map((r) => r.item),
    more: rows.length > 25,
  };
}
export async function myWarnings(session: ReportSession) {
  const rows = await prisma.$queryRaw<
    {
      item: {
        issue: string;
        number: number;
        at: string;
        reference: string | null;
      };
    }[]
  >`
 SELECT manual_panel.my_warnings(${session.token},${session.id}::int) item`;
  return rows.map((r) => r.item);
}
export const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
};
