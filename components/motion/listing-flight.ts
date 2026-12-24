import { duration as readDuration } from "./timing";

// Only the public listing image can travel. Never snapshot the document, a
// container, canvas, camera, private attachment or an authenticated form.
type Photo = {
  src: string;
  area: ReturnType<typeof paintedArea>;
  kind: string;
  path: string;
  time: number;
};

function visible(image: HTMLImageElement) {
  const rect = image.getBoundingClientRect();
  return image.complete && image.naturalWidth && rect.width && rect.height &&
    rect.bottom > 0 && rect.top < innerHeight && rect.left < innerWidth && rect.right > 0;
}

// Contained covers may have empty space on either side. Match the painted
// bitmap at both ends, including the off-centre crop on narrow screens.
function paintedArea(image: HTMLImageElement) {
  const box = image.getBoundingClientRect();
  const style = getComputedStyle(image);
  if (style.objectFit !== "contain") {
    const [position] = style.objectPosition.split(" ");
    return { box, anchor: position.endsWith("%") ? parseFloat(position) / 100 : 0.5 };
  }
  const fit = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
  const width = image.naturalWidth * fit;
  const height = image.naturalHeight * fit;
  return {
    box: new DOMRect(box.left + (box.width - width) / 2, box.top + (box.height - height) / 2, width, height),
    anchor: 0.5,
  };
}

export function photoAt(link: Element | null, path: string): Photo | undefined {
  const cover = link?.hasAttribute("data-feature-link") ? link.closest(".market-feature") : link;
  const image = cover?.querySelector<HTMLImageElement>("img[data-listing-cover]");
  if (!image || !visible(image)) return;
  const url = new URL(image.currentSrc);
  if (url.origin !== location.origin || !/^\/(api\/listing-media|heritage)\//.test(url.pathname)) return;
  return { src: image.currentSrc, area: paintedArea(image),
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
  const end = paintedArea(dest);
  const ratio = dest.naturalWidth / dest.naturalHeight;
  const width = Math.max(end.box.width, end.box.height * ratio);
  const height = width / ratio;
  function frame({ box, anchor }: Photo["area"]) {
    const scale = Math.max(box.width / width, box.height / height);
    const crop = width * scale - box.width;
    const x = crop * anchor;
    const y = (height * scale - box.height) / 2;
    return {
      transform: "translate(" + (box.left - x) + "px," + (box.top - y) + "px) scale(" + scale + ")",
      clipPath: `inset(${y / scale}px ${(crop - x) / scale}px ${y / scale}px ${x / scale}px round ${16 / scale}px)`,
    };
  }
  Object.assign(image.style, { width: width + "px", height: height + "px" });
  document.body.append(image);
  const style = getComputedStyle(image);
  const duration = readDuration(style, "--motion-photo");
  const movement = image.animate([frame(photo.area), frame(end)], {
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
