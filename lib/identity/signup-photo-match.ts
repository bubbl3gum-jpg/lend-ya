import "server-only";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { photoDocuments, type PhotoDocument } from "./practice-camera-frames";

const maxPhotoBytes = 2 * 1024 * 1024;
let busy = false;
const unavailable = () => new Error("Photo comparison unavailable.");

/**
 * Recheck the submitted pair independently of the browser's verdict. Only the
 * two server-decoded and re-encoded JPEGs may enter this process. The result
 * authorizes storage only, never account verification or a trust change.
 */
export async function confirmSignupPortraits(
  idPhoto: Buffer, selfie: Buffer, kind: PhotoDocument, vertical: boolean,
): Promise<boolean> {
  const index = photoDocuments.indexOf(kind);
  if (index === -1 || (vertical && kind !== "student") ||
      [idPhoto, selfie].some(image => !image.length || image.length > maxPhotoBytes)) return false;
  // Don't queue private images in memory when a previous request is still running.
  if (busy) throw unavailable();
  busy = true;
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const checker = spawn(process.execPath, [
        "--max-old-space-size=128", join(process.cwd(), "scripts", "signup-photo-match.mjs"),
      ], {
        env: { NODE_ENV: "production", RAYON_NUM_THREADS: "1", DISABLE_SYSTEM_FONTS_LOAD: "1" },
        stdio: ["pipe", "ignore", "ignore"],
        timeout: 20_000, killSignal: "SIGKILL", windowsHide: true,
      });
      // No photos, keys, names, model output or scores in arguments or logs.
      // An exit code is the only information returned by the disposable process.
      let failed = false;
      checker.on("error", () => { failed = true; });
      checker.stdin.on("error", () => { failed = true; });
      checker.once("close", code => {
        if (failed || (code !== 0 && code !== 2)) reject(unavailable());
        else resolve(code === 0);
      });
      const header = Buffer.alloc(6);
      header[0] = index;
      header[1] = Number(vertical);
      header.writeUInt32BE(idPhoto.length, 2);
      checker.stdin.write(header);
      checker.stdin.write(idPhoto);
      checker.stdin.end(selfie);
    });
  } finally {
    busy = false;
  }
}
