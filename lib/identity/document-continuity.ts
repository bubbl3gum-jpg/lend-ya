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
    let brightest = 0;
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
        brightest = Math.max(brightest, mean);
        detail[k] = Math.sqrt(Math.max(0, squares / count - mean * mean));
      }
    }
    // Underexposed print loses contrast. Allow less contrast in a dark
    // capture, but still require detail distributed across the card.
    const minContrast = Math.max(5, Math.min(9, 9 * brightest / 170));
    let textured = 0, minX = side, maxX = 0, minY = side, maxY = 0;
    for (let y = 2; y < side - 2; y++) {
      for (let x = 2; x < side - 2; x++) {
        if (detail[y * side + x] >= minContrast) {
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

// The close-up and selfie often use different cameras. Suppress broad changes
// in lighting (shadows and reflected light), while retaining some of the card's
// original shading. Texture and the single-photo quality check are unchanged.
function compensateLighting(light: Float32Array) {
  const local = light.slice();
  try {
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        let sum = 0, count = 0;
        for (let j = Math.max(0, y - 3); j <= Math.min(side - 1, y + 3); j++) {
          for (let i = Math.max(0, x - 3); i <= Math.min(side - 1, x + 3); i++) {
            sum += local[j * side + i];
            count++;
          }
        }
        light[y * side + x] -= 0.85 * sum / count;
      }
    }
  } finally {
    local.fill(0);
  }
}

// Sample between grid cells so a slight shift or tilt doesn't move a narrow
// row of text into a different cell. Coordinates are already bounds checked.
function sample(grid: Float32Array, x: number, y: number) {
  const col = Math.floor(x), row = Math.floor(y);
  const i = row * side + col, fx = x - col, fy = y - row;
  return (grid[i] * (1 - fx) + grid[i + 1] * fx) * (1 - fy)
    + (grid[i + side] * (1 - fx) + grid[i + side + 1] * fx) * fy;
}

// Zero-mean normalized cross-correlation tolerates changes in exposure.
// Compare both brightness and texture at the same alignment. Rotate in
// document pixels, accounting for the rectangular guide's width and height.
function correlation(a: Float32Array, b: Float32Array, dx: number, dy: number,
  cosine: number, sine: number, aspect: number) {
  let aa = 0, bb = 0, ab = 0, sumA = 0, sumB = 0, n = 0;
  const center = (side - 1) / 2;
  const inset = 3;
  for (let y = inset; y < side - inset; y++) {
    const rowX = center + dx - (y - center) * sine / aspect;
    const rowY = center + dy + (y - center) * cosine;
    for (let x = inset; x < side - inset; x++) {
      const col = rowX + (x - center) * cosine;
      const row = rowY + (x - center) * sine * aspect;
      if (col < 0 || row < 0 || col >= side - 1 || row >= side - 1) continue;
      const p = a[y * side + x], q = sample(b, col, row);
      sumA += p;
      sumB += q;
      aa += p * p;
      bb += q * q;
      ab += p * q;
      n++;
    }
  }
  // Permit a clipped edge, but never score a tiny matching patch.
  if (n < (side - 2 * inset) ** 2 * 0.75) return 0;
  const norm = Math.sqrt((aa - sumA * sumA / n) * (bb - sumB * sumB / n));
  return norm > 0 ? (ab - sumA * sumB / n) / norm : 0;
}

const offsets = [0, -1, 1, -2, 2, -3, 3, -4, 4];

/** Inputs are upright, tightly cropped guide regions. Retains neither frame. */
export function documentInFrame(first: HTMLCanvasElement, held?: HTMLCanvasElement): boolean {
  const light = new Float32Array(cells), detail = new Float32Array(cells);
  const heldLight = new Float32Array(cells), heldDetail = new Float32Array(cells);
  try {
    if (!describe(first, light, detail)) return false;
    if (!held) return true;
    if (!describe(held, heldLight, heldDetail)) return false;
    if (Math.abs((first.width * held.height) / (first.height * held.width) - 1) > 0.05) return false;

    compensateLighting(light);
    compensateLighting(heldLight);
    // The first photo can have a margin while the ID held beside a face
    // extends beyond its guide. Try the usual positions before wider ones.
    const aspect = first.width / first.height;
    for (const degrees of [0, -4, 4, -8, 8, -12, 12]) {
      const angle = degrees * Math.PI / 180;
      for (const scale of [1, 1.1, 0.9, 1.2, 0.8, 1.3, 1.4, 0.7]) {
        const cosine = scale * Math.cos(angle), sine = scale * Math.sin(angle);
        for (const dx of offsets) {
          for (const dy of offsets) {
            const tone = correlation(light, heldLight, dx, dy, cosine, sine, aspect);
            if (tone < 0.45) continue;
            const texture = correlation(detail, heldDetail, dx, dy, cosine, sine, aspect);
            // Brightness alone cannot stand in for matching printed details.
            // At the outer positions less of the card overlaps the first
            // image. Require stronger evidence to accept a wider shift.
            const wide = Math.abs(dx) > 3 || Math.abs(dy) > 3;
            if (texture >= 0.28 && (tone + texture) / 2 >= (wide ? 0.62 : 0.5)) return true;
          }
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
