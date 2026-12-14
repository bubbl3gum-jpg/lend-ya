import type { Locale } from "./core";

const en = {
  cancelCamera: "Cancel camera", retry: "Try camera again",
  opening: "Opening camera…", camera: "Live camera preview",
  denied: "Camera access was denied. Allow camera access in your browser, then try again.",
  busy: "The camera is busy. Close the other app or tab using it, then try again.",
  unavailable: "The camera is unavailable. Check the connection and try again.",
  captureFailed: "That frame could not be captured. Try taking the photo again.",
};

const zh: Record<keyof typeof en, string> = {
  cancelCamera: "取消拍攝", retry: "重新開啟相機",
  opening: "正在開啟相機…", camera: "即時相機預覽",
  denied: "瀏覽器未允許使用相機。請開啟相機權限後再試一次。",
  busy: "相機正在使用中。請關閉使用相機的其他程式或分頁後再試一次。",
  unavailable: "目前無法使用相機。請檢查連線後再試一次。",
  captureFailed: "無法擷取這個畫面，請再拍一次。",
};

export const practiceText = (locale: Locale) => locale === "zh-TW" ? zh : en;
