import "server-only";
import type { Prisma } from "@prisma/client";
import { currentSessionToken } from "./auth";
import { prisma } from "./prisma";
import type { ReportSession } from "./reporting";
import { RentalError } from "./rental-errors";
import { primaryStagingService } from "./staging-config";
import { verifiedStagingWorkspace } from "./staging-workspace";
import { parseClips, type VideoStage } from "./video-policy";

export async function attachVideos(
  tx: Prisma.TransactionClient,
  bid: number,
  uid: number,
  stage: string,
  raw?: unknown,
) {
  const ids = parseClips(raw);
  if (!ids.length) return;
  const token = await currentSessionToken();
  if (
    !token ||
    !primaryStagingService(process.env) ||
    !(await verifiedStagingWorkspace(tx))
  )
    throw new RentalError("Video evidence is unavailable.", 403);
  const [result] = await tx.$queryRaw<
    { ok: boolean }[]
  >`SELECT manual_panel.attach_videos(${token},${uid}::int,${bid}::int,${stage},${ids}::uuid[]) ok`;
  if (!result?.ok)
    throw new RentalError(
      "A video is unavailable or expired. Remove it and upload it again.",
    );
}

export function listVideos(
  { token, id }: ReportSession,
  booking: number,
  dispute: number,
) {
  return prisma.$queryRaw<
    { id: string; stage: VideoStage }[]
  >`SELECT * FROM manual_panel.video_list(${token},${id}::int,${booking}::int,${dispute}::int)`;
}
