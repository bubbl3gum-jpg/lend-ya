// Advisory camera guidance only. A similar layout does not establish the document's
// type, authenticity or ownership. The face comparison is a separate check.
const side = 24;
const cells = side * side;

function describe(frame: HTMLCanvasElement, light: Float32Array, detail: Float32Array) {
  const { width, height } = frame;
  const ctx = frame.getContext("2d", { willReadFrequently: true });
  if (!ctx || Math.min(width, height) < 96) return false;
  const { data } = ctx.getImageData(0, 0, width, height);
  try {
    // Area averages make the close-up and smaller held image comparable. Local
    // contrast also preserves detail from text too small to read at this scale.
    let textured = 0, minX = side, maxX = 0, minY = side, maxY = 0;
    for (let y = 0; y < side; y++) {
      const top = Math.floor(y * height / side), bottom = Math.floor((y + 1) * height / side);
      for (let x = 0; x < side; x++) {
        const left = Math.floor(x * width / side), right = Math.floor((x + 1) * width / side);
        let sum = 0, squares = 0;
        for (let row = top; row < bottom; row++) {
          for (let col = left; col < right; col++) {
            const i = (row * width + col) * 4;
            const gray = (data[i] + 2 * data[i + 1] + data[i + 2]) / 4;
            sum += gray;
            squares += gray * gray;
          }
        }
        const count = (bottom - top) * (right - left);
        const k = y * side + x;
        const mean = sum / count;
        light[k] = mean;
        detail[k] = Math.sqrt(Math.max(0, squares / count - mean * mean));
        // Ignore the outside edge. A blank rectangle in the guide is insufficient.
        if (detail[k] >= 9 && x >= 2 && y >= 2 && x < side - 2 && y < side - 2) {
          textured++;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      }
    }
    return textured >= 30 && maxX - minX >= 10 && maxY - minY >= 10;
  } finally {
    data.fill(0);
  }
}

// Zero-mean normalized cross-correlation tolerates changes in exposure. Compare
// the inner area to avoid mistaking similar surrounding backgrounds for a match.
function correlation(a: Float32Array, b: Float32Array, dx: number, dy: number, scale: number) {
  let aa = 0, bb = 0, ab = 0, sumA = 0, sumB = 0, n = 0;
  const center = (side - 1) / 2;
  for (let y = 3; y < side - 3; y++) {
    const row = Math.round(center + (y - center) * scale) + dy;
    for (let x = 3; x < side - 3; x++) {
      const col = Math.round(center + (x - center) * scale) + dx;
      const p = a[y * side + x], q = b[row * side + col];
      sumA += p;
      sumB += q;
      aa += p * p;
      bb += q * q;
      ab += p * q;
      n++;
    }
  }
  const norm = Math.sqrt((aa - sumA * sumA / n) * (bb - sumB * sumB / n));
  return norm > 0 ? (ab - sumA * sumB / n) / norm : 0;
}

/** Inputs are upright, tightly cropped guide regions. Retains neither frame. */
export function documentInFrame(first: HTMLCanvasElement, held?: HTMLCanvasElement): boolean {
  const light = new Float32Array(cells), detail = new Float32Array(cells);
  const heldLight = new Float32Array(cells), heldDetail = new Float32Array(cells);
  try {
    if (!describe(first, light, detail)) return false;
    if (!held) return true;
    if (!describe(held, heldLight, heldDetail)) return false;
    if (Math.abs((first.width * held.height) / (first.height * held.width) - 1) > 0.05) return false;

    // Both guides show the whole document. Allow a small change in distance
    // and translation, but do not search for an isolated matching portrait.
    for (const scale of [1, 0.9, 1.1]) {
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          const tone = correlation(light, heldLight, dx, dy, scale);
          const texture = correlation(detail, heldDetail, dx, dy, scale);
          if (tone >= 0.45 && (tone + texture) / 2 >= 0.5) return true;
        }
      }
    }
    return false;
  } catch {
    // A cleared or unreadable canvas cannot satisfy a capture step.
    return false;
  } finally {
    for (const grid of [light, detail, heldLight, heldDetail]) grid.fill(0);
  }
}
