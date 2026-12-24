import type { Locale } from "./core";

const en = {
  question: "When do you need it?",
  previous: "Previous month",
  next: "Next month",
  weekdays: ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"],
  instructions: "Choose pickup, then return. Use arrow keys for days, Page Up or Page Down for months, and Shift with them for years.",
  pickup: "Pickup",
  return: "Return",
  selectPickup: "Select pickup",
  selectReturn: "Select return",
  edit: "Change date or time",
  choose: "Choose",
  hour: "hour",
  minute: "minute",
  time: "24-hour time",
  invalidTime: "Enter a time from 00:00 to 23:59.",
  done: "Done",
  city: "Taipei",
  unavailable: "Unavailable",
  awaitingReturn: "This item is still out. Check again after its return.",
  daily: "day",
  total: "Total at review",
  estimate: "Estimated fee",
  review: "Review request",
};

const zh: typeof en = {
  question: "什麼時候需要？",
  previous: "上個月",
  next: "下個月",
  weekdays: ["日", "一", "二", "三", "四", "五", "六"],
  instructions: "先選取件日，再選歸還日。方向鍵可切換日期，Page Up 和 Page Down 可切換月份，按住 Shift 可切換年份。",
  pickup: "取件",
  return: "歸還",
  selectPickup: "請選擇取件日",
  selectReturn: "請選擇歸還日",
  edit: "變更日期或時間",
  choose: "選擇日期",
  hour: "小時",
  minute: "分鐘",
  time: "24 小時制",
  invalidTime: "請輸入 00:00 到 23:59 之間的時間。",
  done: "完成",
  city: "台北",
  unavailable: "無法預約",
  awaitingReturn: "此物品尚未歸還，請於歸還後再試。",
  daily: "天",
  total: "檢視申請時顯示總額",
  estimate: "預估費用",
  review: "檢視租借申請",
};

export function calendarText(locale: Locale) {
  return locale === "zh-TW" ? zh : en;
}
