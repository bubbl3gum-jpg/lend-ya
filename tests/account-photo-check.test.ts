import assert from "node:assert/strict";
import test from "node:test";
import sharp, { type Metadata } from "sharp";
import { checkPhotoPair, clearPair, type PhotoInput } from "../lib/identity/photo-check";
import { faceRect, guides } from "../lib/identity/practice-camera-frames";

type Layout = PhotoInput["layout"];
type Artwork = "a-front" | "a-selfie" | "a-left" | "b-front";
const solid = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 3, background } });
const avatar = (name: Artwork, edge: number) =>
  sharp("tests/fixtures/face-practice/" + name + ".png").resize(edge, edge).png().toBuffer();

// Use the same fictional portraits, card proportions and text-like detail
// as the browser exercises. No camera, personal data or saved output.
async function frame(layout: Layout, scale: number, portrait: Artwork, person?: Artwork) {
  const vertical = layout === "vertical";
  const kind = vertical ? "student" : layout === "passport" ? "passport" : "national";
  const boxes = guides(kind, vertical);
  const { w, h } = boxes.card;
  const target = person ? boxes.held : boxes.card;
  const edge = Math.round(Math.min(w, h) * (vertical ? 0.67 : 0.59));
  const items = [{
    input: await avatar(portrait, edge),
    left: Math.round(vertical ? (w - edge) / 2 : layout === "standard" ? w * 0.94 - edge : w * 0.06),
    top: Math.round(vertical ? 38 : (h - edge) / 2),
  }];
  for (let i = 0; i < 6; i++) {
    items.push({
      input: await solid(Math.round(w * (0.4 - i * 0.035)), 9, "#374638").png().toBuffer(),
      left: Math.round(w * (kind === "passport" ? 0.54 : 0.08)),
      top: Math.round(h * (vertical ? 0.63 : 0.25) + i * (vertical ? 24 : 40)),
    });
  }
  const card = await solid(w, h, "#e6e9df").composite(items).png().toBuffer();
  const layers = [{
    input: await sharp(card).resize(target.w, target.h, { fit: "fill" }).png().toBuffer(),
    left: target.x, top: target.y,
  }];
  if (person) {
    layers.push({ input: await avatar(person, faceRect.w), left: faceRect.x, top: faceRect.y });
  }
  const scene = await solid(800, 600, "#363533").composite(layers).png().toBuffer();
  return sharp(scene).resize(800 * scale, 600 * scale)
    .withExif({ IFD0: { Artist: "EXIF-TEST" } }).jpeg({ quality: 93 }).toBuffer();
}

const check = (input: PhotoInput) => checkPhotoPair(input, new AbortController().signal);

test("the isolated account photo worker returns only the matching, metadata-free JPEG pair", async t => {
  for (const layout of ["standard", "vertical", "passport"] as const) {
    await t.test(layout, async () => {
      const scale = layout === "passport" ? 2 : 1;
      const card = await frame(layout, scale, "a-front");
      const selfie = await frame(layout, scale, "a-front", "a-selfie");
      const pending = check({ layout, card, selfie });
      // A second request must not start another memory-intensive model.
      assert.equal(await check({ layout, card, selfie }), "busy");
      const result = await pending;
      assert.ok(typeof result === "object");
      assert.deepEqual(Object.keys(result).sort(), ["card", "selfie"]);
      for (const key of ["card", "selfie"] as const) {
        assert.ok(Buffer.isBuffer(result[key]));
        const original = key === "card" ? card : selfie;
        assert.ok((await sharp(original).metadata()).exif);
        const metadata: Metadata = await sharp(result[key]).metadata();
        assert.equal(metadata.exif, undefined);
        assert.equal(metadata.format, "jpeg");
        assert.equal(metadata.width, 800 * scale);
        assert.equal(metadata.height, 600 * scale);
      }
      assert.ok(!result.card.equals(result.selfie));
      clearPair(result);
    });
  }
});

test("rechecks reject mismatches independently of client input and return no photos", async t => {
  for (const [label, first, held, person] of [
    ["different selfie", "a-front", "a-front", "b-front"],
    ["different held portrait", "a-front", "b-front", "a-selfie"],
    ["both IDs differ from selfie", "b-front", "b-front", "a-selfie"],
    ["off-center matching face", "a-front", "a-front", "a-left"],
  ] as const) {
    await t.test(label, async () => {
      const card = await frame("standard", 1, first);
      const selfie = await frame("standard", 1, held, person);
      assert.equal(await check({ layout: "standard", card, selfie }), "mismatch");
    });
  }
});

test("invalid photos and cancelled attempts cannot return a pair", async () => {
  const selfie = await frame("standard", 1, "a-front", "a-selfie");
  const input: PhotoInput = { layout: "standard", selfie, card: Buffer.from([255, 216, 255, 217]) };
  assert.equal(await check(input), "mismatch");
  const valid: PhotoInput = { ...input, card: await frame("standard", 1, "a-front") };
  const controller = new AbortController();
  const pending = checkPhotoPair(valid, controller.signal);
  controller.abort();
  assert.equal(await pending, "unavailable");
  assert.equal(await checkPhotoPair(valid, controller.signal), "unavailable");
});
