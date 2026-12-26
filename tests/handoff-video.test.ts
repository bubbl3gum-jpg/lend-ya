import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { parseByteRange } from "../lib/byte-range";

test("clip playback supports bounded requests and rejects invalid offsets", () => {
  assert.deepEqual(parseByteRange("bytes=25-", 100), { start: 25, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.equal(parseByteRange("bytes=100-115", 100), "unsatisfiable");
});

test("private video pipeline decodes clips, removes sound and metadata and cleans up failures", async () => {
  const original = process.cwd(),
    root = await mkdtemp(join(tmpdir(), "handoff-"));
  try {
    process.chdir(root);
    const dir = "storage/handoff-videos";
    await mkdir(dir, { recursive: true });
    const { saveClip, clipPath, discardClip } = await import(
      "../lib/video-storage"
    );
    const video = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=blue:s=160x120:d=1",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=d=1",
      "-metadata",
      "title=private notes",
      "-c:v",
      "libvpx",
      "-c:a",
      "libopus",
      "-f",
      "webm",
      "pipe:1",
    ]);
    const request = (body: Buffer, type: string, length = body.length) =>
      new Request("https://example.invalid", {
        method: "POST",
        headers: { "Content-Type": type, "Content-Length": String(length) },
        body: new Uint8Array(body),
      });
    const id = randomUUID();
    await saveClip(request(video, "video/webm"), id);
    const probe = execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name:format_tags=title",
      "-of",
      "json",
      clipPath(id),
    ]).toString();
    assert.deepEqual(JSON.parse(probe).streams, [
      { codec_name: "h264", codec_type: "video" },
    ]);
    assert.ok(!probe.includes("private notes"));
    const mp4 = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-i",
      clipPath(id),
      "-c",
      "copy",
      "-movflags",
      "frag_keyframe+empty_moov",
      "-f",
      "mp4",
      "pipe:1",
    ]);
    await discardClip(id);
    for (const mime of ["video/mp4", "video/quicktime"]) {
      await saveClip(request(mp4, mime), id);
      await discardClip(id);
    }
    await assert.rejects(saveClip(request(video, "video/mp4"), randomUUID()));
    await assert.rejects(
      saveClip(request(Buffer.from("fake"), "video/webm"), randomUUID()),
    );
    await assert.rejects(
      saveClip(request(video, "video/webm", 32000000), randomUUID()),
    );
    await assert.rejects(saveClip(request(video, "image/jpeg"), randomUUID()));
    assert.deepEqual(await readdir(dir), []);
  } finally {
    process.chdir(original);
    await rm(root, { recursive: true, force: true });
  }
});
