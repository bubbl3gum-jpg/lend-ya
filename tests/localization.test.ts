import { test } from "node:test";
import assert from "node:assert/strict";
import { en, zhTW, type MessageId } from "../lib/i18n/catalogues";
import {
  parseLocale,
  message,
  formatMoney,
  formatNumber,
  formatTime,
} from "../lib/i18n/core";
test("USD display retains zero, fractional and DECIMAL(12,2) maximum values in existing locales", () => {
  for (const [value, en, zh] of [["0", "$0.00", "US$0.00"], ["0.01", "$0.01", "US$0.01"],
    ["12.34", "$12.34", "US$12.34"], ["9999999999.99", "$9,999,999,999.99", "US$9,999,999,999.99"]]) {
    assert.equal(formatMoney("en", value), en);
    assert.equal(formatMoney("zh-TW", value), zh);
  }
});
test("exact locales, complete typed catalogues and matching interpolation contracts", () => {
  assert.equal(Object.keys(en).length, 500);
  assert.equal(message("en", "install.link"), "Install Hustlen’");
  assert.equal(message("zh-TW", "install.link"), "安裝 Hustlen’");
  assert.equal(message("en", "install.iphone"), "Install on iPhone");
  assert.equal(message("zh-TW", "install.iphone"), "在 iPhone 上安裝");
  assert.match(message("en", "install.homeHint"), /Edit Actions/);
  assert.match(message("zh-TW", "install.homeHint"), /編輯動作/);
  assert.match(message("zh-TW", "install.apple2"), /加入主畫面/);
  assert.match(message("en", "install.android2"), /Add to Home screen/);
  assert.equal(en["nav.messages"], "Inbox");
  assert.equal(zhTW["nav.messages"], "收件匣");
  for (const id of [
    "nav.unread", "listing.trustDeposit", "listing.trustScore", "listing.scorePending", "listing.ownerReviews", "listing.noReviews", "listing.chatHint",
    "wallet.held","wallet.depositHeld","wallet.depositReleased","wallet.rentalFee","wallet.income","wallet.booking"] as const) {
    assert.ok(en[id].trim() && zhTW[id].trim());
    assert.notEqual(en[id], zhTW[id]);
  }
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zhTW).sort());
  for (const value of [
    undefined,
    null,
    "zh",
    "zh-tw",
    "zh-Hant",
    "en-US",
    "de",
    [],
    {},
    "__proto__",
  ])
    assert.equal(parseLocale(value), "en");
  assert.equal(parseLocale("zh-TW"), "zh-TW");
  assert.equal(parseLocale("en"), "en");
  for (const id of Object.keys(en) as MessageId[]) {
    assert.ok(en[id].trim(), id);
    assert.ok(zhTW[id].trim(), id);
    const placeholders = (s: string) =>
      [...s.matchAll(/\{([A-Za-z]+)\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(placeholders(en[id]), placeholders(zhTW[id]), id);
  }
});
test("pickup decisions and actual release are clear in each locale", () => {
  for (const [locale, accept, decline, result, released] of [
    ["en", "Accept item", "Decline item", "Pickup declined", "Deposit released · 450.00 credits"],
    ["zh-TW", "接受物品", "拒收物品", "已拒收物品", "已解除押金保留 · 450.00 點"],
  ] as const) {
    assert.equal(message(locale, "pickup.accept"), accept);
    assert.equal(message(locale, "pickup.decline"), decline);
    assert.equal(message(locale, "pickup.declined"), result);
    assert.equal(message(locale, "pickup.released", { amount: "450.00" }), released);
  }
});
test("wallet displays simulated credits and grants in both locales", () => {
  const value = { amount: "1,000.00" };
  assert.equal(message("en", "wallet.amount", value), "1,000.00 credits");
  assert.equal(message("zh-TW", "wallet.amount", value), "1,000.00 點");
  assert.equal(message("en", "wallet.grant"), "Admin grant");
  assert.equal(message("zh-TW", "wallet.grant"), "管理員發放點數");
});
test("integrated marketplace and media controls identify the item and action in each locale", () => {
  const photo = { number: 2, total: 3, title: "Fixture camera" };
  for (const [locale, copy] of [
    ["en", {
      headline: "What would you like to borrow?", options: "Rental options",
      viewPhoto: "View photo 2 of 3: Fixture camera", closePhoto: "Close photo",
      video: "Item video", failed: "This video could not be played here.",
      download: "Download the video to try another player", choose: "Choose photos",
      remove: "Remove saved photo 2", keep: "Keep at least one item photo on an active listing.",
      login: "Already have an account?",
    }],
    ["zh-TW", {
      headline: "今天想借什麼？", options: "租借選項",
      viewPhoto: "檢視「Fixture camera」的第 2 張照片（共 3 張）", closePhoto: "關閉照片",
      video: "物品影片", failed: "無法在此播放這段影片。",
      download: "下載影片並嘗試使用其他播放器", choose: "選擇照片",
      remove: "移除已儲存的第 2 張照片", keep: "上架中的物品至少須保留一張照片。",
      login: "已經有帳號了嗎？",
    }],
  ] as const) {
    assert.equal(message(locale, "home.headline"), copy.headline);
    assert.equal(message(locale, "listing.options"), copy.options);
    assert.equal(message(locale, "listing.viewPhoto", photo), copy.viewPhoto);
    assert.equal(message(locale, "listing.closePhoto"), copy.closePhoto);
    assert.equal(message(locale, "listing.video"), copy.video);
    assert.equal(message(locale, "listing.videoPlaybackFailed"), copy.failed);
    assert.equal(message(locale, "listing.downloadVideo"), copy.download);
    assert.equal(message(locale, "editor.choosePhotos"), copy.choose);
    assert.equal(message(locale, "editor.removeSavedPhoto", photo), copy.remove);
    assert.equal(message(locale, "editor.keepPhoto"), copy.keep);
    assert.equal(message(locale, "auth.existingAccount"), copy.login);
  }
});
test("known media validation messages display in the selected language without changing server results", async () => {
  const { listingMediaError } = await import("../lib/i18n/listings");
  for (const id of [
    "editor.mediaPhotoSize", "editor.mediaVideoSize", "editor.mediaPhotoInvalid",
    "editor.mediaVideoType", "editor.mediaStale",
  ] as const) {
    assert.equal(listingMediaError("en", en[id]), en[id]);
    assert.equal(listingMediaError("zh-TW", en[id]), zhTW[id]);
  }
  assert.equal(listingMediaError("zh-TW", "Uploaded file submission exceeds 60 MB."), zhTW["editor.mediaTotalSize"]);
  assert.equal(listingMediaError("zh-TW", "Keep no more than 8 listing photos."), zhTW["editor.mediaPhotoMax"]);
  assert.equal(listingMediaError("zh-TW", "Unrelated validation message."), "Unrelated validation message.");
});
test("English fallback, unknown-message safety and literal interpolation", () => {
  assert.equal(message("zh-TW", "nav.home", {}, {}), "Home");
  assert.equal(
    message("zh-TW", "__proto__" as MessageId),
    "This text is unavailable.",
  );
  assert.equal(
    message("en", "nav.account", { name: "<img src=x onerror=evil()>" }),
    "Account center · <img src=x onerror=evil()>",
  );
  assert.equal(
    message("zh-TW", "home.categoryRecent", { category: "Cameras" }),
    "Cameras／最新刊登",
  );
});
test("locale presentation keeps USD numerical value and Taiwan time explicit", () => {
  for (const locale of ["en", "zh-TW"] as const) {
    assert.ok(formatMoney(locale, "1234.50").includes("1,234.50"));
    assert.equal(formatNumber(locale, 1234), "1,234");
  }
  assert.ok(formatMoney("zh-TW", 100).includes("US$"));
  assert.match(
    formatTime("zh-TW", "2026-10-26T16:00:00Z"),
    /2026年10月27日|2026\/10\/27/,
  );
  assert.match(formatTime("en", "2026-10-26T16:00:00Z"), /27 Oct 2026/);
});
test("development missing-message diagnostics are bounded and never include interpolated or unknown input", () => {
  const previous = process.env.NODE_ENV,
    original = console.warn,
    captured: unknown[][] = [];
  try {
    Reflect.set(process.env, "NODE_ENV", "development");
    console.warn = (...args: unknown[]) => {
      captured.push(args);
    };
    message("zh-TW", "form.invalid", { name: "PRIVATE_FIXTURE_VALUE" }, {});
    message("zh-TW", "form.invalid", {}, {});
    message("zh-TW", "UNTRUSTED_SECRET_IDENTIFIER" as MessageId);
    for (const id of Object.keys(en) as MessageId[])
      message("zh-TW", id, {}, {});
    assert.equal(captured.length, 32);
    const text = JSON.stringify(captured);
    assert.ok(text.includes("UNKNOWN_MESSAGE"));
    assert.ok(!text.includes("PRIVATE_FIXTURE_VALUE"));
    assert.ok(!text.includes("UNTRUSTED_SECRET_IDENTIFIER"));
  } finally {
    console.warn = original;
    if (previous === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Reflect.set(process.env, "NODE_ENV", previous);
  }
});

test("discovery display mapping never rewrites identifiers or unknown user data", async () => {
  const { categoryLabel, detailLabel } = await import("../lib/i18n/listings");
  for (const locale of ["en", "zh-TW"] as const) {
    for (const raw of [
      "__proto__",
      "constructor",
      "Custom <script>分類</script>",
      "cameras",
    ]) {
      assert.equal(categoryLabel(locale, raw), raw);
      assert.equal(detailLabel(locale, raw), raw);
    }
  }
  assert.equal(categoryLabel("zh-TW", "Cameras"), "相機");
  assert.equal(categoryLabel("en", "Cameras"), "Cameras");
  assert.equal(detailLabel("zh-TW", "brandModel"), "品牌與型號");
});
