import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { parsePathId } from "@/lib/api-validation";
import { parseByteRange } from "@/lib/byte-range";
import { listVideos } from "@/lib/handoff-videos";
import { prisma } from "@/lib/prisma";
import { RentalError } from "@/lib/rental-errors";
import { privateHeaders, reportSession } from "@/lib/reporting";
import { validClip, videoStages } from "@/lib/video-policy";
import { clipPath, discardClip, saveClip } from "@/lib/video-storage";

type Context = { params: Promise<{ id: string }> };
const unavailable = () =>
  new Response(null, { status: 404, headers: privateHeaders });
export async function POST(request: Request, { params }: Context) {
  try {
    const session = await reportSession(request),
      bid = parsePathId((await params).id),
      stage = new URL(request.url).searchParams.get("stage");
    if (!session || !bid || !stage || !Object.hasOwn(videoStages, stage))
      return unavailable();
    const { token, id } = session;
    const [allowed] = await prisma.$queryRaw<
      { ok: boolean }[]
    >`SELECT manual_panel.video_eligible(${token},${id}::int,${bid}::int,${stage}) ok`;
    if (!allowed.ok) return unavailable();
    const clip = randomUUID();
    await saveClip(request, clip);
    try {
      const [draft] = await prisma.$queryRaw<
        { ok: boolean }[]
      >`SELECT manual_panel.stage_video(${token},${id}::int,${bid}::int,${stage},${clip}::uuid) ok`;
      if (!draft.ok)
        throw new RentalError(
          "The booking changed. Refresh and check the handoff.",
        );
    } catch (error) {
      await discardClip(clip);
      throw error;
    }
    return Response.json(
      { id: clip },
      { status: 201, headers: privateHeaders },
    );
  } catch (error) {
    const known = error instanceof RentalError;
    return Response.json(
      { error: known ? error.message : "Upload failed. Please try again." },
      { status: known ? error.status : 503, headers: privateHeaders },
    );
  }
}

export async function GET(request: Request, { params }: Context) {
  const session = await reportSession(request),
    bid = parsePathId((await params).id),
    query = new URL(request.url).searchParams;
  const clip = query.get("clip"),
    dispute = query.has("dispute") ? parsePathId(query.get("dispute")!) : 0;
  if (!session || !bid || dispute === null || !validClip(clip))
    return unavailable();
  if (!(await listVideos(session, bid, dispute)).some((v) => v.id === clip))
    return unavailable();
  if (dispute)
    await prisma.adminAuditLog.create({
      data: {
        adminId: session.id,
        action: "EVIDENCE_VIEWED",
        targetType: "DISPUTE",
        targetId: dispute,
        reason: "Review private handoff video",
        previousState: {},
        newState: { videoId: clip, bookingId: bid },
      },
    });
  const file = await open(clipPath(clip), "r").catch(() => null);
  if (!file) return unavailable();
  let streaming = false;
  try {
    const { size } = await file.stat();
    const range = request.headers.has("if-range")
      ? undefined
      : parseByteRange(request.headers.get("range") ?? "", size);
    const headers = new Headers({
      ...privateHeaders,
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    if (range === "unsatisfiable") {
      headers.set("Content-Range", "bytes */" + size);
      return new Response(null, { status: 416, headers });
    }
    if (range)
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
    headers.set(
      "Content-Length",
      String(range ? range.end - range.start + 1 : size),
    );
    const status = range ? 206 : 200;
    if (request.method === "HEAD")
      return new Response(null, { headers, status });
    const body = Readable.toWeb(
      file.createReadStream(range),
    ) as ReadableStream<Uint8Array>;
    streaming = true;
    return new Response(body, { headers, status });
  } finally {
    if (!streaming) await file.close();
  }
}
