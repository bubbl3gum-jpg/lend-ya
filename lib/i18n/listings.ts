import { message, type Locale } from "./core";
import type { MessageId } from "./catalogues";
const categories: Readonly<Record<string, MessageId>> = {
  Cameras: "category.cameras",
  "Camping & Outdoors": "category.camping",
  Electronics: "category.electronics",
  "Home & Kitchen": "category.home",
  "Musical Instruments": "category.music",
  "Sports & Fitness": "category.sports",
  Tools: "category.tools",
  Other: "category.other",
};
const details: Readonly<Record<string, MessageId>> = {
  brandModel: "detail.brandModel",
  includedAccessories: "detail.includedAccessories",
  capacity: "detail.capacity",
  dimensions: "detail.dimensions",
  specifications: "detail.specifications",
  materials: "detail.materials",
  instrumentType: "detail.instrumentType",
  size: "detail.size",
};
export function categoryLabel(locale: Locale, value: string) {
  return Object.prototype.hasOwnProperty.call(categories, value)
    ? message(locale, categories[value])
    : value;
}
export function detailLabel(locale: Locale, value: string) {
  return Object.prototype.hasOwnProperty.call(details, value)
    ? message(locale, details[value])
    : value;
}

const mediaValidation: ReadonlyMap<string, MessageId> = new Map([
  ["Uploaded file submission is empty.", "editor.mediaEmpty"],
  ["Uploaded file multipart submission is malformed.", "editor.mediaMultipart"],
  [
    "Listing creation requires a multipart request with at least one photo.",
    "editor.mediaPublish",
  ],
  ["Upload at least one item photo before publishing.", "editor.photoNeeded"],
  [
    "Upload at least one item photo before publishing this listing.",
    "editor.keepPhoto",
  ],
  ["Keep at least one item photo on an active listing.", "editor.keepPhoto"],
  ["Upload no more than 8 photos.", "editor.mediaPhotoMax"],
  ["Keep no more than 8 listing photos.", "editor.mediaPhotoMax"],
  ["Photos must be uploaded as files.", "editor.mediaPhotoFiles"],
  ["Each photo must be between 1 byte and 10 MB.", "editor.mediaPhotoSize"],
  [
    "Uploaded file photo is malformed, animated, oversized or does not match JPEG/PNG/WebP content.",
    "editor.mediaPhotoInvalid",
  ],
  ["The optional video must be uploaded as a file.", "editor.mediaVideoFile"],
  ["Choose at most one video file.", "editor.mediaVideoMax"],
  ["Keep no more than one listing video.", "editor.mediaVideoMax"],
  [
    "The optional video must be between 1 byte and 30 MB.",
    "editor.mediaVideoSize",
  ],
  ["Uploaded file video must be MP4 or WebM.", "editor.mediaVideoType"],
  [
    "Uploaded file video is malformed or unsupported; MP4/WebM validation requires ffprobe.",
    "editor.mediaVideoInvalid",
  ],
  [
    "The combined photo and video size must be 60 MB or smaller.",
    "editor.mediaTotalSize",
  ],
  ["Uploaded file submission exceeds 60 MB.", "editor.mediaTotalSize"],
  ["Uploaded file is invalid.", "editor.mediaInvalid"],
  ["Choose valid listing media to remove.", "editor.mediaRemoval"],
  ["Invalid removeMediaIds field.", "editor.mediaRemoval"],
  [
    "Some selected media is no longer on this listing. Refresh and try again.",
    "editor.mediaStale",
  ],
]);

/** API responses contain public validation copy. Keep unknown responses and references intact. */
export function listingMediaError(locale: Locale, serverMessage: string) {
  const id = mediaValidation.get(serverMessage);
  return locale === "en" || !id ? serverMessage : message(locale, id);
}
