import type { Locale } from "./core";

const en = {
  title: "Practice identity photos",
  intro: "Automated identity verification (eKYC) is unavailable. Use a blank card clearly marked SAMPLE for this practice. Leave real identity documents and personal details out of the frame. Both photos stay in this tab and are discarded when you finish or exit.",
  open: "Start photo practice",
  card: "Sample ID",
  selfie: "Selfie with sample card",
  cardGuide: "Fill the frame with your sample card. Keep its lettering sharp and readable.",
  selfieGuide: "Hold the same sample card beside your face. Keep your whole face and the card visible together.",
  review: "Review both photos. Can you read the same sample card in each view?",
  openCard: "Photograph sample card", openSelfie: "Take selfie with sample card",
  retakeCard: "Retake sample card", retakeSelfie: "Retake selfie",
  capture: "Take photo", cancelCamera: "Cancel camera", retry: "Try camera again",
  opening: "Opening camera…", camera: "Live camera preview",
  denied: "Camera access was denied. Allow camera access in your browser, then try again.",
  busy: "The camera is busy. Close the other app or tab using it, then try again.",
  unavailable: "The camera is unavailable. Check the connection and try again.",
  captureFailed: "That frame could not be captured. Try taking the photo again.",
  exit: "Exit practice", finish: "Complete practice", done: "Practice complete",
  result: "Your practice photos were discarded. Your account verification and borrowing access are unchanged.",
  again: "Practice again",
};

const zh: Record<keyof typeof en, string> = {
  title: "身分拍照練習",
  intro: "目前未開放線上身分驗證（eKYC）。練習時請使用清楚寫著 SAMPLE 的空白卡片。請勿拍攝真實身分證件或個人資料。兩張照片只會留在此分頁，完成或離開練習時即會清除。",
  open: "開始拍照練習",
  card: "示範證件", selfie: "手持示範卡片的自拍照",
  cardGuide: "讓示範卡片填滿畫面，並確認字樣清晰可讀。",
  selfieGuide: "將同一張示範卡片拿在臉旁，讓整張臉與卡片一起入鏡。",
  review: "請檢查兩張照片。兩張都能看清楚同一張示範卡片嗎？",
  openCard: "拍攝示範卡片", openSelfie: "拍攝手持卡片自拍照",
  retakeCard: "重拍示範卡片", retakeSelfie: "重拍自拍照",
  capture: "拍照", cancelCamera: "取消拍攝", retry: "重新開啟相機",
  opening: "正在開啟相機…", camera: "即時相機預覽",
  denied: "瀏覽器未允許使用相機。請開啟相機權限後再試一次。",
  busy: "相機正在使用中。請關閉使用相機的其他程式或分頁後再試一次。",
  unavailable: "目前無法使用相機。請檢查連線後再試一次。",
  captureFailed: "無法擷取這個畫面，請再拍一次。",
  exit: "離開練習", finish: "完成練習", done: "練習完成",
  result: "練習照片已清除。帳號驗證狀態與租借權限沒有改變。",
  again: "再次練習",
};

export const practiceText = (locale: Locale) => locale === "zh-TW" ? zh : en;
