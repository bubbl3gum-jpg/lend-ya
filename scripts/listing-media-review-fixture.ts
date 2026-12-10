import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Client } from "pg";
import sharp from "sharp";
import { deleteStoredListingMedia, storeListingMedia } from "../lib/listing-media";
import { assertOwnedDatabase } from "../tests/support/test-database";

const run = promisify(execFile);

export async function prepareListingReview(db: Client, url: URL, runId: string) {
  await assertOwnedDatabase(db, url, runId);
  const { rows } = await db.query<{ id: number }>(
    `SELECT l.id FROM "Listing" l JOIN "User" u ON u.id = l."ownerId"
      WHERE u.email = $1 AND l.title = $2 AND l.status = 'ACTIVE'
        AND NOT EXISTS (SELECT 1 FROM "ListingMedia" m WHERE m."listingId" = l.id)`,
    ["alice@example.test", "Three-Person Camping Tent"],
  );
  if (rows.length !== 1) throw Error("Prepared listing unavailable.");
  const listingId = rows[0].id;

  const directory = path.resolve(".test-artifacts", runId, "review-files");
  await mkdir(directory);
  const overview = path.join(directory, "tent-overview.webp");
  const detail = path.join(directory, "tent-detail.jpg");
  const clip = path.join(directory, "tent-clip.mp4");
  await copyFile(path.join("public", "heritage", "plate-tent.webp"), overview);
  const { width, height } = await sharp(overview).metadata();
  if (!width || !height) throw Error("Fixture dimensions unavailable.");
  await sharp(overview)
    .extract({
      left: Math.floor(width / 4), top: Math.floor(height / 4),
      width: Math.floor(width / 2), height: Math.floor(height / 2),
    })
    .jpeg()
    .toFile(detail);
  // Two shots from the repository's synthetic tent illustration. No camera or download.
  await run("ffmpeg", [
    "-nostdin", "-loglevel", "error", "-loop", "1", "-t", "1", "-i", overview,
    "-loop", "1", "-t", "1", "-i", detail, "-filter_complex",
    "[0:v]scale=320:240,setsar=1[a];[1:v]scale=320:240,setsar=1[b];[a][b]concat=n=2:v=1:a=0",
    "-filter_complex_threads", "1", "-threads", "1", "-pix_fmt", "yuv420p",
    "-c:v", "libx264", "-movflags", "+faststart", clip,
  ], { timeout: 30_000 });
  async function upload(filename: string, type: string) {
    return new File([new Uint8Array(await readFile(filename))], path.basename(filename), { type });
  }
  const media = await storeListingMedia([
    { kind: "PHOTO", file: await upload(overview, "image/webp") },
    { kind: "PHOTO", file: await upload(detail, "image/jpeg") },
    { kind: "VIDEO", file: await upload(clip, "video/mp4") },
  ]);
  try {
    await db.query("BEGIN");
    // The general-purpose demo seed uses the historical "Camping" category.
    // Configure only this new review fixture with a category the editor accepts.
    await db.query(
      'UPDATE "Listing" SET category = $2, "categoryDetails" = $3::jsonb, "updatedAt" = now() WHERE id = $1',
      [listingId, "Camping & Outdoors", JSON.stringify({ capacity: "3 people", dimensions: "60 × 20 × 18 cm" })],
    );
    for (const item of media) {
      await db.query(
        'INSERT INTO "ListingMedia" ("listingId", url, "mimeType", kind) VALUES ($1,$2,$3,$4)',
        [listingId, item.url, item.mimeType, item.kind],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    await deleteStoredListingMedia(media);
    throw error;
  }
  return { listingId, directory, media };
}
