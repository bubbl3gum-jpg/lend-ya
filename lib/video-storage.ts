import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { stat, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { MAX_CLIP_BYTES, validClip } from "./video-policy";
import { RentalError } from "./rental-errors";

const run = promisify(execFile);
const directory = join(process.cwd(), "storage", "handoff-videos");
export function clipPath(id: string) {
  if (!validClip(id)) throw new RentalError("Invalid video.", 400);
  return join(directory, id + ".mp4");
}
export async function discardClip(id: string) {
  await unlink(clipPath(id)).catch(() => {});
}
let processing = 0;
export async function saveClip(request: Request, id: string) {
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  const format =
    type === "video/webm"
      ? "matroska"
      : type === "video/mp4" || type === "video/quicktime"
        ? "mov"
        : null;
  if (!request.body || !format)
    throw new RentalError("Choose an MP4, MOV or WebM video.", 415);
  const tooLarge = new RentalError("Each video must be 30 MB or less.", 413);
  if (Number(request.headers.get("content-length")) > MAX_CLIP_BYTES)
    throw tooLarge;
  const output = clipPath(id),
    input = output + ".part";
  if (processing >= 2)
    throw new RentalError("Video processing is busy. Try again shortly.", 429);
  processing++;
  try {
    const disk = await statfs(directory);
    if (disk.bavail * disk.bsize < 5 * MAX_CLIP_BYTES)
      throw new RentalError("Video storage is full. Contact support.", 507);
    const reader = request.body.getReader();
    async function* bounded() {
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_CLIP_BYTES) throw tooLarge;
          yield value;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    }
    await pipeline(
      bounded(),
      createWriteStream(input, { flags: "wx", mode: 0o600 }),
      { signal: AbortSignal.timeout(90000) },
    );
    // Only local, self-contained video containers. Discard audio, GPS tags,
    // subtitles, attachments and chapters. Never pass application secrets.
    const options = {
      env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
      encoding: "utf8" as const,
      timeout: 45000,
      killSignal: "SIGKILL" as const,
      maxBuffer: 65536,
    };
    const source = [
      "-v",
      "error",
      "-max_alloc",
      "134217728",
      "-protocol_whitelist",
      "file",
      "-f",
      format,
      "-i",
      input,
    ];
    const probe = await run(
      "ffprobe",
      [
        ...source,
        "-select_streams",
        "V:0",
        "-show_entries",
        "stream=index,width,height,codec_name",
        "-of",
        "json",
      ],
      options,
    );
    const stream = JSON.parse(probe.stdout).streams?.[0];
    if (
      !stream ||
      !["h264", "hevc", "vp8", "vp9", "av1", "mpeg4"].includes(
        stream.codec_name,
      ) ||
      !(
        stream.width > 0 &&
        stream.height > 0 &&
        stream.width * stream.height <= 4096 * 2160
      )
    )
      throw new RentalError("Use a supported video up to 4K.", 400);
    await run(
      "ffmpeg",
      [
        "-nostdin",
        "-n",
        "-xerror",
        "-threads",
        "1",
        "-filter_threads",
        "1",
        ...source,
        "-map",
        "0:" + stream.index,
        "-map_metadata",
        "-1",
        "-map_metadata:s:v",
        "-1",
        "-map_chapters",
        "-1",
        "-an",
        "-sn",
        "-dn",
        "-vf",
        "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        "-c:v",
        "libx264",
        "-threads",
        "1",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-fs",
        String(MAX_CLIP_BYTES + 1024 * 1024),
        "-f",
        "mp4",
        output,
      ],
      options,
    );
    if ((await stat(output)).size > MAX_CLIP_BYTES)
      throw new RentalError(
        "Processed video exceeds 30 MB. Try a shorter clip.",
        413,
      );
    const check = await run(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=nb_frames",
        "-of",
        "csv=p=0",
        output,
      ],
      options,
    );
    if (!(Number(check.stdout) > 0)) throw new Error();
  } catch (error) {
    await discardClip(id);
    if (error instanceof RentalError) throw error;
    throw new RentalError(
      "Could not process this video. Try a shorter MP4, MOV or WebM clip.",
      422,
    );
  } finally {
    processing--;
    await unlink(input).catch(() => {});
  }
}
