import "server-only";
import sharp from "sharp";
import { photoDocuments } from "./practice-camera-frames";
import { maxPhotoBytes } from "./signup-photos";
import { confirmSignupPortraits } from "./signup-photo-match";

const maxBody = 2 * maxPhotoBytes + 8192;
const captureFields = ["consent", "kind", "vertical", "idPhoto", "selfie"];

// Bound the stream even when the client omits or understates Content-Length.
export async function photoForm(request: Request, mode: "account" | "registration") {
  const fields = [...captureFields, ...(mode === "registration" ? ["name", "email", "password"] : ["step"])];
  if (!request.body || Number(request.headers.get("content-length")) > maxBody) return null;
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBody) { await reader.cancel(); return null; }
      parts.push(value);
    }
    const raw = Buffer.concat(parts);
    try {
      const form = await new Response(raw, { headers: { "Content-Type": request.headers.get("content-type")! } }).formData();
      // Optional on signup only. Keep rejecting duplicate and unknown fields.
      if (mode === "registration" && form.has("phone")) fields.push("phone", "phoneConsent");
      if ([...form.keys()].length !== fields.length || !fields.every(name => form.has(name))) return null;
      return form;
    } finally { raw.fill(0); }
  } catch { return null; }
  finally { reader.releaseLock(); }
}

// Accept only a decoded camera frame. Strip metadata, filenames and trailing data
// before either the model or storage sees it.
async function cameraJPEG(value: FormDataEntryValue | null) {
  if (!value || typeof value === "string" || value.type !== "image/jpeg" || !value.size || value.size > maxPhotoBytes) return null;
  const input = Buffer.from(await value.arrayBuffer());
  try {
    if (input[0] !== 0xff || input[1] !== 0xd8) return null;
    const frame = sharp(input, { limitInputPixels: 1600 * 1200, failOn: "warning" });
    const { format, width, height } = await frame.metadata();
    if (format !== "jpeg" || width < 800 || width > 1600 || height < 600 || height > 1200 ||
        Math.abs(width * 3 - height * 4) > 4) return null;
    const cleaned = await frame.jpeg({ quality: 94 }).toBuffer();
    if (cleaned.length <= maxPhotoBytes) return cleaned;
    cleaned.fill(0);
    return null;
  } catch { return null; }
  finally { input.fill(0); }
}

// A successful result is used only in this request. The caller clears both
// buffers after commit or rollback. Failures release them here.
export async function matchedPhotos(form: FormData) {
  const kind = photoDocuments.find(value => value === form.get("kind"));
  const vertical = form.get("vertical");
  if (!kind || (vertical !== "true" && vertical !== "false") || (vertical === "true" && kind !== "student"))
    return null;
  const idPhoto = await cameraJPEG(form.get("idPhoto"));
  const selfie = await cameraJPEG(form.get("selfie"));
  let matched = false;
  try {
    if (!idPhoto || !selfie) return null;
    matched = await confirmSignupPortraits(idPhoto, selfie, kind, vertical === "true");
    return matched ? { idPhoto, selfie } : null;
  } finally {
    if (!matched) {
      idPhoto?.fill(0);
      selfie?.fill(0);
    }
  }
}
