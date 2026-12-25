import "server-only";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { currentSessionToken } from "../auth";
import { prisma } from "../prisma";
import { network } from "../mrt/network";
import { locationSettings } from "../meetup/location";
import { checkedDetails, type Counter } from "../meetup/counter";
import { counterWorkspace } from "../meetup/counter-store";
import { AdminInputError } from "./auth";
import { requireLocationsAdmin } from "./locations";

export async function counterDirectory() {
  await requireLocationsAdmin();
  if (!(await counterWorkspace(prisma))) return null;
  return prisma.$queryRaw<Counter[]>`SELECT id,station_id AS "stationId",code,active,details
    FROM meetup_guide.latest ORDER BY station_id,code`;
}

export async function reviseCounter(request: Request, actor: number, body: Record<string, unknown>) {
  const origin = await counterWorkspace(prisma);
  if (
    !origin ||
    request.headers.get("origin") !== origin ||
    request.headers.get("host") !== new URL(origin).host ||
    new URL(request.url).search
  )
    throw new AdminInputError("Local counter review unavailable.", 403);
  const { stationId, code, previous, reason, active } = body;
  const validId = (n: unknown): n is number =>
    typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 2147483647;
  if (
    Object.keys(body).some(
      (k) => !["stationId", "code", "previous", "active", "details", "reason", "checked"].includes(k),
    ) ||
    !validId(stationId) ||
    typeof code !== "string" ||
    !/^[a-z0-9-]{1,30}$/.test(code) ||
    !(previous === null || validId(previous)) ||
    typeof active !== "boolean" ||
    body.checked !== true ||
    typeof reason !== "string" ||
    !reason.trim() ||
    reason.length > 500
  )
    throw new AdminInputError("Check the counter, source and review fields.");
  const session = await currentSessionToken();
  if (!session) throw new AdminInputError("Sign in again.", 401);
  const digest = createHash("sha256").update(session).digest("hex");
  return prisma.$transaction(async (tx) => {
    const [admin] = await tx.$queryRaw<{ id: number }[]>`SELECT u.id FROM "User" u
      JOIN "AuthSession" s ON s."userId"=u.id
      WHERE u.id=${actor} AND u."accountStatus"='ACTIVE' AND u.role='ADMIN'
        AND s."tokenHash"=${digest} AND s."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
      FOR SHARE OF s,u`;
    if (!admin || !(await counterWorkspace(tx))) throw new AdminInputError("Administrator required.", 403);
    const [station] = await tx.$queryRaw<{ canonicalId: string }[]>`SELECT "canonicalId" FROM "MrtStation"
      WHERE id=${stationId} FOR UPDATE`;
    const record = network.stations.find((s) => s.id === station?.canonicalId);
    if (!record) throw new AdminInputError("Choose a mapped MRT station.");
    const [prior] = await tx.$queryRaw<Counter[]>`SELECT id,station_id AS "stationId",code,active,details
      FROM meetup_guide.latest WHERE station_id=${stationId} AND code=${code}`;
    if ((prior?.id ?? null) !== previous)
      throw new AdminInputError("Counter changed. Reload before editing.", 409);
    const pin =
      record.latitude != null && record.longitude != null
        ? { latitude: record.latitude, longitude: record.longitude }
        : null;
    const details = active
      ? checkedDetails(body.details, pin, locationSettings(record.id).radiusMeters)
      : prior?.details;
    if (!details || (!active && !prior?.active))
      throw new AdminInputError(
        "Use an unpaid counter with both routes and a verified pin inside the station area, or omit the pin.",
      );
    if (active && details.photo) {
      const photo = await readFile("public/mrt-counters/" + details.photo + ".webp").catch(() => null);
      if (!photo || createHash("sha256").update(photo).digest("hex") !== details.photo)
        throw new AdminInputError("Photo unavailable. Use a reviewed local photo or leave it empty.");
    }
    const [saved] = await tx.$queryRaw<Counter[]>`INSERT INTO meetup_guide.counter
      (station_id,code,previous,active,details,actor)
      VALUES (${stationId},${code},${previous},${active},${JSON.stringify(details)}::jsonb,${actor})
      RETURNING id,station_id AS "stationId",code,active,details`;
    await tx.adminAuditLog.create({
      data: {
        adminId: actor,
        action: active ? "COUNTER_REVIEWED" : "COUNTER_WITHDRAWN",
        targetType: "MRT_STATION",
        targetId: stationId,
        reason: reason.trim(),
        previousState: { revision: previous },
        newState: { code, revision: saved.id, active },
      },
    });
    return { counter: saved };
  });
}
