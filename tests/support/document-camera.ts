import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Page } from "playwright/test";
import { faceRect, guides, type PhotoDocument, type FrameRect } from "../../lib/identity/practice-camera-frames";

type VirtualCamera = {
  canvas: HTMLCanvasElement;
  tracks: MediaStreamTrack[];
  regions?: FrameRect[];
  images: Set<string>;
  denyNext: boolean;
  busyNext?: boolean;
  dimVga?: boolean;
  storageWrites: string[];
};

declare global {
  interface Window {
    portraitTestCamera: VirtualCamera;
  }
}

// Only the browser's device input is substituted. Model selection, inference,
// comparison and account rendering go through the real application.
export async function installSyntheticCamera(page: Page) {
  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 600;
    const camera: VirtualCamera = { canvas, tracks: [], images: new Set(), denyNext: false, storageWrites: [] };
    window.portraitTestCamera = camera;
    const store = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      camera.storageWrites.push("Web Storage");
      return store.call(this, key, value);
    };
    const idbPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      camera.storageWrites.push("IndexedDB put");
      return idbPut.apply(this, args);
    };
    const idbAdd = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      camera.storageWrites.push("IndexedDB add");
      return idbAdd.apply(this, args);
    };
    const cachePut = Cache.prototype.put;
    Cache.prototype.put = function (...args) {
      camera.storageWrites.push("Cache Storage");
      return cachePut.apply(this, args);
    };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = object => {
      const url = create(object);
      if (object instanceof Blob && object.type.startsWith("image/")) camera.images.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { camera.images.delete(url); revoke(url); };
    navigator.mediaDevices.getUserMedia = async () => {
      if (camera.denyNext) {
        camera.denyNext = false;
        throw new DOMException("Synthetic permission denial", "NotAllowedError");
      }
      if (camera.busyNext) {
        camera.busyNext = false;
        throw new DOMException("Synthetic device busy", "NotReadableError");
      }
      const output = document.createElement("canvas");
      output.width = canvas.width;
      output.height = canvas.height;
      const context = output.getContext("2d")!;
      context.drawImage(canvas, 0, 0);
      const stream = output.captureStream(15);
      const track = stream.getVideoTracks()[0];
      const timer = setInterval(() => context.drawImage(canvas, 0, 0), 65);
      const stop = track.stop.bind(track);
      track.stop = () => { clearInterval(timer); stop(); };
      camera.tracks.push(track);
      return stream;
    };
  });
}

export async function retainedCaptures(page: Page) {
  return page.evaluate(() => ({
    liveTracks: window.portraitTestCamera.tracks.filter(track => track.readyState === "live").length,
    imageUrls: window.portraitTestCamera.images.size,
  }));
}

type Portrait = "a-front" | "a-selfie" | "a-left" | "a-right" | "b-front";

export async function paintCameraFrame(
  page: Page, kind: PhotoDocument, card: Portrait, person?: Portrait, horizontalStudent = false,
) {
  const load = async (name: Portrait) => "data:image/png;base64," + (await readFile(
    path.join("tests", "fixtures", "face-practice", name + ".png"),
  )).toString("base64");
  const sources = [await load(card)];
  if (person) sources.push(await load(person));
  const vertical = kind === "student" && !horizontalStudent;
  const moving = person === "a-left" || person === "a-right";
  await page.evaluate(async ({ urls, kind, boxes, face, vertical, moving }) => {
    const [portrait, selfie] = await Promise.all(urls.map(async src => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return img;
    }));
    // Fictional artwork is confined to test input. The app needs no markers or templates.
    const doc = document.createElement("canvas");
    const { w, h } = boxes.card;
    doc.width = w;
    doc.height = h;
    const ctx = doc.getContext("2d")!;
    ctx.fillStyle = "#e6e9df";
    ctx.fillRect(0, 0, w, h);
    const handheld = kind === "student" && !vertical;
    const right = kind === "arc" || kind === "national" || handheld;
    const { canvas, dimVga } = window.portraitTestCamera;
    const edge = Math.round(Math.min(w, h) * (vertical ? 0.67 : dimVga ? 0.5 : 0.59));
    ctx.drawImage(portrait, vertical ? (w-edge)/2 : right ? w*0.94-edge : w*0.06,
      vertical ? 38 : (h-edge)/2, edge, edge);
    const textX = vertical || right ? w*0.08 : w*0.54, textY = vertical ? h*0.63 : h*0.25;
    ctx.fillStyle = "#374638";
    ctx.font = "bold 22px sans-serif";
    ctx.fillText("FICTION", textX, textY);
    for (let i = 1; i <= 5; i++) ctx.fillRect(textX, textY + i*(vertical ? 24 : 40), w*(0.4 - i*0.035), 9);
    // Apply the resolution and optical loss at the video source. The real
    // preview, crops, motion check and uploaded JPEGs all see the degraded frame.
    const scale = dimVga ? 0.8 : 1;
    canvas.width = 800 * scale;
    canvas.height = 600 * scale;
    const frame = canvas.getContext("2d")!;
    frame.scale(scale, scale);
    frame.fillStyle = "#363533";
    frame.fillRect(0, 0, 800, 600);
    if (dimVga) {
      frame.filter = "brightness(64%) blur(0.65px)";
      face.x += 24;
      face.y += 15;
      boxes.held.x -= 16;
      boxes.held.y += 12;
    }
    window.portraitTestCamera.regions = (selfie ? [face, boxes.held] : [boxes.card]).map(rect => ({
      x: Math.round(rect.x * scale), y: Math.round(rect.y * scale),
      w: Math.round(rect.w * scale), h: Math.round(rect.h * scale),
    }));
    if (selfie) frame.drawImage(selfie, face.x, face.y, face.w, face.h);
    // The card was visible in the saved frontal pose but drops out during the lean.
    if (dimVga && moving) return;
    const rect = selfie ? boxes.held : boxes.card;
    if (selfie && handheld) {
      // A hand-held ID extends just beyond the camera's right edge, with the
      // portrait still in view. Let it shift a little during the head turn.
      const scale = moving ? 1.18 : 1.2;
      frame.save();
      frame.translate(rect.x + rect.w / 2 + (moving ? -2 : 0), rect.y + rect.h / 2 + (moving ? 5 : 2));
      frame.rotate((moving ? -2 : -3) * Math.PI / 180);
      frame.scale(scale, scale);
      frame.drawImage(doc, -rect.w / 2, -rect.h / 2, rect.w, rect.h);
      frame.restore();
    } else {
      frame.drawImage(doc, rect.x, rect.y, rect.w, rect.h);
    }
  }, { urls: sources, kind, boxes: guides(kind, vertical), face: faceRect, vertical, moving });
  await presentFrame(page);
}

export async function presentFrame(page: Page) {
  // Compare the camera's displayed pixels to its input in both active guides.
  // A callback alone can still present an older buffered camera frame.
  const video = page.getByTestId("face-comparison").locator("video");
  if (!await video.count()) return;
  await video.scrollIntoViewIfNeeded();
  await expect.poll(() => video.evaluate(element => {
    const decoded = element as HTMLVideoElement;
    if (decoded.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return Number.POSITIVE_INFINITY;
    const actual = document.createElement("canvas");
    const source = window.portraitTestCamera.canvas;
    if (decoded.videoWidth !== source.width || decoded.videoHeight !== source.height) return Number.POSITIVE_INFINITY;
    actual.width = source.width;
    actual.height = source.height;
    const ctx = actual.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(decoded, 0, 0);
    const input = source.getContext("2d")!;
    let worst = 0;
    const regions = window.portraitTestCamera.regions;
    if (!regions?.length) throw Error("The fixture has no active capture region");
    for (const { x, y, w, h } of regions) {
      // Compare at native resolution. Downscaling a video and a canvas separately
      // can alias the document's edges differently even with identical input.
      const expected = input.getImageData(x, y, w, h).data;
      const observed = ctx.getImageData(x, y, w, h).data;
      let delta = 0;
      let count = 0;
      for (let row = 1; row < h; row += 3) {
        for (let col = 1; col < w; col += 3) {
          const offset = (row * w + col) * 4;
          for (let c = 0; c < 3; c++) delta += Math.abs(observed[offset + c] - expected[offset + c]);
          count += 3;
        }
      }
      worst = Math.max(worst, delta / count);
    }
    return worst;
  }), { message: "the live video now shows the generated card and face in both guides" }).toBeLessThan(5);
}
