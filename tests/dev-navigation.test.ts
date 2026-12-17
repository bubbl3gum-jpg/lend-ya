import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { BrowserContext, Page } from "@playwright/test";
import { developmentNavigation } from "./support/dev-navigation";

function fixture() {
  const events = new EventEmitter();
  const url = () => "https://example.test/bookings/2";
  const frame = { url };
  const page = Object.assign(events, {
    url, mainFrame: () => frame, isClosed: () => false, evaluate: async () => true,
  }) as unknown as Page;
  const navigation = developmentNavigation();
  navigation.observeContext({ pages: () => [page], on() {} } as unknown as BrowserContext);
  function start(document: boolean, offset: number) {
    const request = {
      isNavigationRequest: () => document, frame: () => frame, url,
      headers: () => document ? {} : { rsc: "1" },
      timing: () => ({ startTime: 1000 + offset }),
    };
    events.emit("request", request);
    return request;
  }
  const commit = (request: ReturnType<typeof start>) => {
    events.emit("response", { request: () => request, status: () => 200 });
    events.emit("framenavigated", frame);
    events.emit("requestfinished", request);
    events.emit("domcontentloaded");
    events.emit("load");
  };
  return { events, start, frame, commit, settle: () => navigation.settle(page) };
}

test("replacement document retires an outgoing RSC started after reload began", async t => {
  let now = 0;
  t.mock.method(Date, "now", () => now += 1000);
  const { start, commit, settle } = fixture();
  const document = start(true, 0);
  start(false, 55); // No terminal event from the abandoned document.
  commit(document);
  await settle();
});

test("SPA navigation and failed document loads cannot hide an active RSC", async t => {
  let now = 0;
  t.mock.method(Date, "now", () => now += 5000);
  const { events, frame, start, commit, settle } = fixture();
  commit(start(true, 0));
  const active = start(false, 120);
  events.emit("framenavigated", frame);
  await assert.rejects(settle(), /"startTime":1120/);
  const cancelled = start(true, 220);
  events.emit("requestfailed", cancelled);
  await assert.rejects(settle(), /"startTime":1120/);
  events.emit("requestfinished", active);
  await settle();
});
