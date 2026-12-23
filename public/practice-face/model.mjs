// Image-only helpers used inside a disposable, same-origin worker. Coordinates here
// use the unmirrored image (x grows rightward), including the camera challenge.
const detectorSize = 640;
const template = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];
const cosineCutoff = 0.363; // OpenCV SFace's published LFW operating point, a similarity heuristic only.

function squareCanvas(side) {
  const context = new OffscreenCanvas(side, side).getContext("2d", { willReadFrequently: true });
  if (!context) throw Error("Canvas unavailable");
  return context;
}
function inputCanvas(image) {
  if (
    !(image instanceof ImageData) ||
    image.width !== image.height ||
    image.width < 112 ||
    image.width > 640
  ) {
    throw Error("Unexpected portrait crop");
  }
  const context = squareCanvas(image.width);
  context.putImageData(image, 0, 0);
  return context.canvas;
}
function planar(image, bgr) {
  const pixels = image.data;
  const area = image.width * image.height;
  const data = new Float32Array(area * 3);
  for (let i = 0; i < area; i++) {
    const p = i * 4;
    data[i] = pixels[p + (bgr ? 2 : 0)];
    data[i + area] = pixels[p + 1];
    data[i + 2 * area] = pixels[p + (bgr ? 0 : 2)];
  }
  return data;
}
function overlap(a, b) {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}
function decode(output) {
  const candidates = [];
  for (const stride of [8, 16, 32]) {
    const cls = output["cls_" + stride].data;
    const obj = output["obj_" + stride].data;
    const boxes = output["bbox_" + stride].data;
    const kps = output["kps_" + stride].data;
    const cols = detectorSize / stride;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.max(0, Math.min(1, cls[i])) * Math.max(0, Math.min(1, obj[i])));
      if (!(score >= 0.88)) continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const w = Math.exp(boxes[i * 4 + 2]) * stride;
      const h = Math.exp(boxes[i * 4 + 3]) * stride;
      const x = (col + boxes[i * 4]) * stride - w / 2;
      const y = (row + boxes[i * 4 + 1]) * stride - h / 2;
      const points = Array.from({ length: 5 }, (_, j) => [
        (col + kps[i * 10 + j * 2]) * stride,
        (row + kps[i * 10 + j * 2 + 1]) * stride,
      ]);
      candidates.push({ x, y, w, h, score, points });
    }
  }
  const faces = [];
  for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
    if (!faces.some((face) => overlap(face, candidate) > 0.3)) faces.push(candidate);
  }
  return faces;
}

// Fit a non-reflecting similarity transform to all five corresponding landmarks.
// Canvas applies [a, b, -b, a, e, f] as the source-to-target transform.
function align(face, canvas) {
  const points = face.points;
  const mean = (p) => [
    p.reduce((s, v) => s + v[0], 0) / p.length,
    p.reduce((s, v) => s + v[1], 0) / p.length,
  ];
  const [sx, sy] = mean(points);
  const [tx, ty] = mean(template);
  let dot = 0,
    cross = 0,
    norm = 0;
  for (let i = 0; i < points.length; i++) {
    const x = points[i][0] - sx,
      y = points[i][1] - sy;
    const u = template[i][0] - tx,
      v = template[i][1] - ty;
    dot += x * u + y * v;
    cross += x * v - y * u;
    norm += x * x + y * y;
  }
  if (!Number.isFinite(norm) || norm < 1) return null;
  const a = dot / norm,
    b = cross / norm;
  const context = squareCanvas(112);
  context.setTransform(a, b, -b, a, tx - a * sx + b * sy, ty - b * sx - a * sy);
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, 112, 112);
}
export function similar(a, b) {
  let dot = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  const cosine = dot / Math.sqrt(aa * bb);
  return Number.isFinite(cosine) && cosine >= cosineCutoff;
}
// Keep the primary check first. Both smaller-portrait comparisons must
// pass independently. Only categorical results leave this worker.
export function compareFeatures(card, selfie, held) {
  if (!similar(card, selfie)) return "different";
  const matchesCard = similar(card, held);
  const matchesSelfie = similar(selfie, held);
  if (!matchesCard && !matchesSelfie) return "held-both";
  if (!matchesCard) return "held-id";
  if (!matchesSelfie) return "held-selfie";
  return "similar";
}

// Share the exact same YuNet decoding and evidence bounds with camera hints.
// A preview never aligns the face or extracts an SFace embedding.
async function detect(image, detector, ort) {
  const data = planar(image, true);
  const input = new ort.Tensor("float32", data, [1, 3, detectorSize, detectorSize]);
  let output, faces;
  try {
    output = await detector.run({ input });
    faces = decode(output);
  } finally {
    data.fill(0);
    input.dispose();
    for (const tensor of Object.values(output ?? {})) {
      tensor.data.fill(0);
      tensor.dispose();
    }
  }
  if (faces.length !== 1) return { issue: faces.length ? "multiple" : "retake" };
  const face = faces[0];
  // A tiny portrait or landmarks cut off at the crop edge are unsuitable evidence.
  if (
    Math.min(face.w, face.h) < 64 ||
    face.points.flat().some((v) => !Number.isFinite(v) || v < 0 || v >= detectorSize)
  ) {
    return { issue: "retake" };
  }
  return {
    face,
    width: face.w / detectorSize,
    height: face.h / detectorSize,
    center: (face.x + face.w / 2) / detectorSize,
  };
}

// Run once on the actual shutter frame before asking the user to move.
// Reject a portrait crossing the image boundary or a landmark in the
// transparent letterbox around the card. Never run recognition here.
export async function checkHeldPortrait(image, detector, ort) {
  if (!(image instanceof ImageData) || image.width !== detectorSize || image.height !== detectorSize)
    return "unavailable";
  const { issue, face } = await detect(image, detector, ort);
  if (issue) return issue + "-held";
  const { x, y, w, h, points } = face;
  if (
    ![x, y, w, h].every(Number.isFinite) ||
    x < 0 || y < 0 || x + w > detectorSize || y + h > detectorSize ||
    points.some(([px, py]) => !image.data[(Math.floor(py) * detectorSize + Math.floor(px)) * 4 + 3])
  ) return "clipped-held";
  return "portrait";
}

function oversizedPortrait(result) {
  return result.width > 0.59 || result.height > 0.73;
}
function centered(result) {
  return Math.abs(result.center - 0.5) <= 0.15;
}
function moved(a, b, direction) {
  return (b.center - a.center) * (direction === "left" ? -1 : 1) >= 0.12;
}

// Only position feedback. A well-framed face may still fail the actual comparison.
export async function guide({ step, images, direction }, detector, ort, anchor = {}) {
  for (const image of images) {
    if (!(image instanceof ImageData) || image.width !== detectorSize || image.height !== detectorSize)
      return "unavailable";
  }
  // A movement preview worker lasts for just one pose. Reuse only its
  // horizontal starting position, never an image or facial descriptor.
  if (step === "follow" && (anchor.direction !== direction || !Number.isFinite(anchor.center)))
    return "unavailable";
  if (step === "movement") {
    const initial = await detect(images[0], detector, ort);
    if (initial.issue || !centered(initial)) return "recenter";
    anchor.center = initial.center;
    anchor.direction = direction;
  }
  const current = await detect(images.at(-1), detector, ort);
  if (current.issue) return current.issue === "multiple" ? "multiple" : "missing";
  if (step === "card") return oversizedPortrait(current) ? "too-close" : "ready";
  if (step === "movement" || step === "follow") return moved(anchor, current, direction) ? "ready" : "move";
  if (centered(current)) return "ready";
  return current.center > 0.5 ? "center-left" : "center-right";
}

export async function extract(image, detector, recognizer, ort) {
  const canvas = squareCanvas(detectorSize);
  canvas.drawImage(inputCanvas(image), 0, 0, detectorSize, detectorSize);
  const pixels = canvas.getImageData(0, 0, detectorSize, detectorSize);
  const { issue, face, width, height, center } = await detect(pixels, detector, ort);
  if (issue) return { issue };
  const normalized = align(face, canvas.canvas);
  if (!normalized) return { issue: "retake" };
  const sample = new ort.Tensor("float32", planar(normalized, false), [1, 3, 112, 112]);
  const { fc1 } = await recognizer.run({ data: sample });
  const feature = Float32Array.from(fc1.data);
  fc1.dispose();
  sample.dispose();
  if (!feature.length || feature.some((v) => !Number.isFinite(v)) || !feature.some((v) => v !== 0))
    return { issue: "retake" };
  return { feature, width, height, center };
}
export async function evaluate(request, detector, recognizer, ort) {
  const features = [];
  try {
    for (const [index, image] of request.images.entries()) {
      const result = await extract(image, detector, recognizer, ort);
      if (result.issue)
        return request.mode === "challenge"
          ? "retry"
          : result.issue + "-" + ["card", "selfie", "held"][index];
      features.push(result);
      // A close-up of a person's face filling the page is not a framed ID.
      if (request.mode === "document")
        return oversizedPortrait(result) ? "retake-card" : "portrait";
    }
    const [a, b, held] = features;
    if (request.mode === "challenge") {
      return centered(a) && moved(a, b, request.direction) && similar(a.feature, b.feature)
        ? "moved"
        : "retry";
    }
    return compareFeatures(a.feature, b.feature, held.feature);
  } finally {
    for (const { feature } of features) feature.fill(0);
  }
}
