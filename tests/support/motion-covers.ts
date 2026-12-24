import assert from "node:assert/strict";
import type { Client } from "pg";

// Reproduce the existing motion test in an explicitly owned local demo.
// These are seed illustrations only. The marketplace has no artwork fallback.
export async function prepareMotionCovers(db: Client) {
  for (const [title, plate] of [
    ["Sony A7 III Camera", "camera"],
    ["Three-Person Camping Tent", "tent"],
    ["Cordless Drill Driver", "tool"],
  ]) {
    const result = await db.query(
      `INSERT INTO "ListingMedia" ("listingId",url,kind,"mimeType")
       SELECT id,$1,'PHOTO','image/webp' FROM "Listing" WHERE title=$2`,
      ["/heritage/plate-" + plate + ".webp", title],
    );
    assert.equal(result.rowCount, 1);
  }
}
