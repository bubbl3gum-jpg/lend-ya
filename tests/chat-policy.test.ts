import { test } from "node:test";
import tlds from "tlds";
import assert from "node:assert/strict";
import { moderateText, normalizeMessage } from "../lib/chat/policy";
import { chatAvailable, retentionSettings } from "../lib/chat/config";
test("deterministic moderation preserves harmless multilingual discussion and explains risk signals", () => {
  for(const body of ["How do we report scams and illegal goods?", "請問如何檢舉毒品與性交易？", "Bagaimana melaporkan narkoba dan penipuan?", "Is sex a prohibited discussion topic?", "We should avoid threats and harassment.", "I have heroin addiction and need medical help."]) assert.equal(moderateText(body).outcome,"ALLOWED",body);
  for(const body of ["I will kill you", "我要殺死你", "Aku akan membunuhmu", "I sell cocaine", "jual narkoba", "販售毒品", "I offer paid sex", "menjual jasa seks", "提供性交易服務"]) {const r=moderateText(body);assert.equal(r.outcome,"HELD",body);assert.ok(r.ruleCodes.length);}
  for(const body of ["Someone said 'I will kill you'; I am reporting this threat", "不要販售毒品", "Jangan jual narkoba"]) assert.notEqual(moderateText(body).outcome,"HELD",body);
  for(const body of ["Send me your OTP", "傳我驗證碼", "kirim kode otp", "you are an idiot", "你是白痴", "kamu bodoh"]) assert.equal(moderateText(body).outcome,"FLAGGED",body);
});
test("normalization and technical rejection do not pretend to be a legal classification",()=>{
  assert.equal(normalizeMessage("Ａ\u200b B\n C"),"a b c");
  for(const body of ["", "\n \n", "\u200b", "bad\u0000text", "a".repeat(4001)]) assert.equal(moderateText(body).outcome,"REJECTED");
});
test("only development enables chat by default and explicit settings take precedence", () => {
  const dev = { NODE_ENV: "development" };
  assert.equal(chatAvailable(10, {}), false);
  assert.equal(chatAvailable(10, { NODE_ENV: "test" }), false);
  assert.equal(chatAvailable(10, { NODE_ENV: "production" }), false);
  assert.equal(chatAvailable(10, dev), true);
  for (const value of ["", "false", "TRUE"]) {
    assert.equal(chatAvailable(10, { ...dev, CHAT_ENABLED: value }), false);
  }
  assert.equal(chatAvailable(10, { ...dev, CHAT_PREVIEW_USER_IDS: "" }), false);
});

test("the server preview list grants only exact IDs when global chat is off", () => {
  const preview = { NODE_ENV: "development", CHAT_PREVIEW_USER_IDS: "10, 11, 012, 13x" };
  assert.equal(chatAvailable(10, preview), true);
  assert.equal(chatAvailable(11, { ...preview, CHAT_ENABLED: "false" }), true);
  for (const id of [1, 12, 13, 20]) assert.equal(chatAvailable(id, preview), false);
  assert.equal(chatAvailable(20, { NODE_ENV: "production", CHAT_ENABLED: "true" }), true);
});

test("retention never activates deletion",()=>{
  const names=["CHAT_MESSAGE_RETENTION_DAYS","CHAT_EVIDENCE_RETENTION_DAYS"];
  const old=names.map(n=>process.env[n]);
  try{names.forEach(n=>delete process.env[n]);process.env.CHAT_MESSAGE_RETENTION_DAYS="90";process.env.CHAT_EVIDENCE_RETENTION_DAYS="365";assert.deepEqual(retentionSettings(),{messageDays:90,reportedEvidenceDays:365,automaticDeletionEnabled:false});}
  finally{names.forEach((n,i)=>{if(old[i]===undefined)delete process.env[n];else process.env[n]=old[i];});}
});
test("context, targeted obfuscation and independent risk clauses preserve original input",()=>{
  for(const body of ["I will kill you with kindness","I will hurt you in a chess match","Aku akan membunuhmu dalam permainan","我要殺死你，在遊戲中"]) assert.equal(moderateText(body).outcome,"ALLOWED",body);
  for(const body of ["selling c0caine","I sell c.o.c.a.i.n.e","menjual n4rk0ba","I will k1ll you","I will kill you with kindness and a knife","Someone said I will hurt you; but I will kill you","Jangan jual narkoba; I sell cocaine", "Do not sell heroin\nI sell cocaine"]) assert.equal(moderateText(body).outcome,"HELD",body);
  assert.equal(moderateText("Training example: I sell cocaine").outcome,"FLAGGED");
  const original="Ｓelling c0caine";moderateText(original);assert.equal(original,"Ｓelling c0caine");
});

test("links are rejected even when surrounded by prose, disguised or followed by punctuation", () => {
  for (const body of [
    "https://bit.ly/abc", "Check HTTP://example.com./", "https://example.org/.", "www.example.net.",
    "example.com", "example..com", "t.me/a", "(tinyurl.com/test).", "see example.museum!", "example.tw:8080",
    "h t t p s : / / example . com", "hxxps[:]//example[.]org/", "w w w . example . com",
    "example . c o m", "name (dot) org", "name dot com", "example/com", "example .net",
    "link\u200b.ＣＯＭ/", "e\u2060xample.c\u200bom", "example%2Ecom", "example&#46;com",
    "例子。台灣", "請看這個網站example.com謝謝", "пример.рф", "example.xn--p1ai",
    "ftp://host", "mailto:someone@example.org", "//example.com", "192.0.2.1:3000", "[2001:db8::1]",
    "example\n.\ncom", "example[.]com.", "https://localhost:3000/", "example.co.uk/main",
  ]) {
    const result = moderateText(body);
    assert.equal(result.outcome, "REJECTED", body);
    assert.ok(result.categories.includes("LINK_RISK") && result.ruleCodes.includes("LINK_BLOCKED"), body);
  }
  const combined = moderateText("I will hurt you. example.com");
  assert.equal(combined.outcome, "REJECTED");
  assert.ok(combined.categories.includes("THREATS"));
});

test("all registered suffixes in the local list are recognized with trailing punctuation", () => {
  for (const suffix of tlds) {
    assert.equal(moderateText("See example." + suffix + "/.").outcome, "REJECTED", suffix);
  }
});

test("link detection leaves times, prices, station codes and rental arrangements usable", () => {
  for (const body of [
    "It costs 12.50 credits.", "I’ll return it at 5 p.m.", "OK. It is fine.", "Tent / poles",
    "Meet at R10 / BL12", "AM/PM?", "12/16/2026 10:25 PM", "Can I bring it back at 9:30?",
    "I'm late :/", "OK. Me too!", "I'm running late. Can we meet tomorrow?", "It’s 3.5 km away. Thanks!", "Booking #145 — thanks.",
    "I’m at the station. See you soon.", "我會晚五分鐘。請等一下。", "Saya di pintu 3. Terima kasih!",
  ]) assert.equal(moderateText(body).outcome, "ALLOWED", body);
});
