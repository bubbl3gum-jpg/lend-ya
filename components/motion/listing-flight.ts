import { duration as readDuration } from "./timing";

// Only the public listing image can travel. Never snapshot the document, a
// container, canvas, camera, private attachment or an authenticated form.
type Photo = {
  src: string;
  rect: DOMRect;
  kind: string;
  path: string;
  time: number;
};

function visible(image: HTMLImageElement) {
  const rect = image.getBoundingClientRect();
  return image.complete && image.naturalWidth && rect.width && rect.height &&
    rect.bottom > 0 && rect.top < innerHeight && rect.left < innerWidth && rect.right > 0;
}

export function photoAt(link: Element | null, path: string): Photo | undefined {
  const image = link?.querySelector<HTMLImageElement>("img[data-listing-cover]");
  if (!image || !visible(image)) return;
  const url = new URL(image.currentSrc);
  if (url.origin !== location.origin || !/^\/(api\/listing-media|heritage)\//.test(url.pathname)) return;
  return { src: image.currentSrc, rect: image.getBoundingClientRect(),
    kind: image.dataset.listingCover!, path, time: performance.now() };
}

// Interpolate a uniformly scaled image and its crop, independently. Animating
// width/height of the bitmap itself would stretch a landscape photo on mobile.
export async function flyPhoto(photo: Photo, returningTo: string, signal: AbortSignal) {
  if (photo.path !== location.pathname || performance.now() - photo.time > 1600) return;
  const kind = photo.kind === "detail" ? returningTo : "detail";
  const dest = Array.from(document.querySelectorAll<HTMLImageElement>("img[data-listing-cover]"))
    .find(img => img.dataset.listingCover === kind && img.currentSrc === photo.src && visible(img));
  if (!dest) return; // A delayed or unavailable photo uses the normal reveal.
  const image = new Image();
  image.className = "listing-flight";
  image.alt = "";
  image.setAttribute("aria-hidden", "true");
  image.src = photo.src;
  if (!image.complete || !image.naturalWidth) {
    try { await image.decode(); } catch { return; }
  }
  if (signal.aborted || !dest.isConnected || dest.currentSrc !== photo.src ||
      performance.now() - photo.time > 1600 || !visible(dest)) return;
  const end = dest.getBoundingClientRect();
  const ratio = dest.naturalWidth / dest.naturalHeight;
  const width = Math.max(end.width, end.height * ratio);
  const height = width / ratio;
  function frame(box: DOMRect) {
    const scale = Math.max(box.width / width, box.height / height);
    const x = (width * scale - box.width) / 2;
    const y = (height * scale - box.height) / 2;
    return {
      transform: "translate(" + (box.left - x) + "px," + (box.top - y) + "px) scale(" + scale + ")",
      clipPath: "inset(" + y / scale + "px " + x / scale + "px round " + 16 / scale + "px)",
    };
  }
  Object.assign(image.style, { width: width + "px", height: height + "px" });
  document.body.append(image);
  const style = getComputedStyle(image);
  const duration = readDuration(style, "--motion-photo");
  const movement = image.animate([frame(photo.rect), frame(end)], {
    duration, easing: style.getPropertyValue("--ease-transition").trim(),
  });
  image.animate([{ opacity: 1, offset: 0.68 }, { opacity: 0 }], { duration });
  const reveal = dest.animate([
    { opacity: 0 }, { opacity: 0, offset: .58 }, { opacity: 1, offset: .91 },
  ], { duration });
  function finish() {
    reveal.cancel();
    image.remove();
    signal.removeEventListener("abort", finish);
    window.removeEventListener("scroll", finish, true);
    window.removeEventListener("resize", finish);
    image.getAnimations().forEach(animation => animation.cancel());
  }
  movement.onfinish = finish;
  signal.addEventListener("abort", finish, { once: true });
  window.addEventListener("scroll", finish, { capture: true, passive: true });
  window.addEventListener("resize", finish);
}
