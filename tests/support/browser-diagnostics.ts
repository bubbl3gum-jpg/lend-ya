import type { BrowserContext, Frame, Page, Request, Response } from "@playwright/test";
import { appendFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";

/** Owned synthetic acceptance evidence only: never records cookies, headers or request bodies. */
export function browserDiagnostics(artifact: string, label: string) {
  const pages: Page[] = [];
  let checkpoint = 0;
  const hydrationErrors: { page: number; source: string; message: string }[] = [];
  const noteHydrationError = (page: number, source: string, message: string) => {
    if (/Hydration failed|hydrated but some attributes|Minified React error #418\b/i.test(message))
      hydrationErrors.push({ page, source, message: message.slice(0, 4000) });
  };
  const pathname = (url: string) => { try { return new URL(url).pathname; } catch { return "unknown"; } };
  const record = (event: object) => appendFileSync(path.join(artifact, `${label}-browser.ndjson`), JSON.stringify({ time: new Date().toISOString(), ...event }) + "\n", { mode: 0o600 });
  function observePage(page: Page) {
    if (pages.includes(page)) return;
    const index = pages.push(page) - 1;
    const emit = (kind: string, data: object = {}) => record({ page: index, kind, ...data });
    let nextSocket = 0;
    page.on("domcontentloaded", () => emit("document-lifecycle", {event:"domcontentloaded"}));
    page.on("load", () => emit("document-lifecycle", {event:"load"}));
    page.on("requestfinished", request => { if (request.isNavigationRequest()) emit("navigation-finished", {path:pathname(request.url()), timing:request.timing()}); });
    page.on("console", message => {
      const text = message.text();
      emit("console", { type: message.type(), text: text.slice(0, 4000) });
      if (message.type() === "error" || message.type() === "warning") noteHydrationError(index, "console", text);
    });
    page.on("pageerror", error => {
      emit("pageerror", { message: error.message, stack: error.stack?.slice(0, 4000) });
      noteHydrationError(index, "pageerror", error.message);
    });
    page.on("requestfailed", request => emit("requestfailed", { method: request.method(), type: request.resourceType(), path: pathname(request.url()), error: request.failure()?.errorText }));
    page.on("response", response => { if (response.status() >= 300 || response.request().resourceType() === "image" || !["GET", "HEAD"].includes(response.request().method())) emit("response", { method:response.request().method(), path: pathname(response.url()), status: response.status(), timing:response.request().timing() }); });
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) emit("navigation", { path: pathname(frame.url()) }); });
    page.on("websocket", socket => {
      const endpoint = pathname(socket.url());
      if (endpoint !== "/_next/hmr" && !endpoint.includes("webpack-hmr")) return;
      const identity = nextSocket++;
      const socketEvent = (kind:string, data:object = {}) => emit(kind, {socket:identity, ...data});
      socketEvent("hmr-open", {endpoint});
      socket.on("close", () => socketEvent("hmr-close"));
      socket.on("framereceived", event => {
        // Binary frames carry React debug payloads, not HMR control messages.
        if (typeof event.payload !== "string") return;
        socketEvent("hmr", { data: event.payload.slice(0, 2000) });
      });
      socket.on("framesent", event => {
        if (typeof event.payload !== "string") return;
        try {
          const message = JSON.parse(event.payload);
          if (message.type === "turbopack-subscribe" || message.type === "turbopack-unsubscribe") {
            const resource = typeof message.path === "string" ? message.path.split(/[?#]/, 1)[0] : "";
            socketEvent("hmr-subscription", { type: message.type, resource: /^static\/chunks\//.test(resource) ? resource.slice(0, 1000) : "nonstandard-resource", hmrVersion: typeof message.hmrVersion === "string" ? message.hmrVersion.slice(0, 64) : undefined });
          }
          if (message.event === "client-full-reload")
            socketEvent("hmr-reload", { stackTrace: String(message.stackTrace ?? "").slice(0, 4000), dependencyChain: message.dependencyChain, hadRuntimeError: message.hadRuntimeError });
        } catch { /* Binary/non-JSON diagnostics are not application requests. */ }
      });
    });
    page.on("crash", () => emit("crash"));
  }
  return {
    assertNoHydrationErrors() {
      if (hydrationErrors.length)
        throw new Error("Unexpected hydration errors in browser acceptance: " + JSON.stringify(hydrationErrors));
    },
    caseResult(name: string, error: unknown) { record({kind:"case", name, error:error instanceof Error ? {message:error.message, stack:error.stack} : null}); },
    observeContext(context: BrowserContext) { context.pages().forEach(observePage); context.on("page", observePage); },
    async checkpoint() {
      const step = checkpoint++;
      for (const [index, page] of pages.entries()) {
        if (page.isClosed()) continue;
        const prefix = path.join(artifact, `${label}-${step}-${index}`);
        record({ kind: "checkpoint", step, page: index, path: pathname(page.url()), state: await page.evaluate(() => ({ readyState: document.readyState, bookingReady: document.querySelector("[data-booking-ready]")?.getAttribute("data-booking-ready"), authReady: document.querySelector("[data-auth-ready]")?.getAttribute("data-auth-ready"), title: document.title })).catch(() => null) });
        await page.screenshot({ path: prefix + ".png", fullPage: true, timeout: 5000 }).catch(() => {});
        await writeFile(prefix + ".html", await page.content().catch(() => "Unavailable"), { mode: 0o600 });
      }
    },
  };
}

/** Opt-in timeline for directory navigation. Use only allowlisted route metadata. */
export function observeDirectoryNavigation(page: Page, artifact: string) {
  const file = path.join(artifact, "admin-directory.ndjson");
  const ids = new WeakMap<Request, number>();
  let nextId = 0;
  let writeFailed = false;
  function record(event: string, metadata: object) {
    if (writeFailed) return;
    try {
      appendFileSync(file, JSON.stringify({ time: Date.now(), event, ...metadata }) + "\n", { mode: 0o600 });
    } catch {
      writeFailed = true;
      console.warn("Admin directory diagnostics unavailable");
    }
  }
  function route(url: string) {
    const pathname = new URL(url).pathname;
    return /^\/admin(?:\/(?:users|listings|bookings)(?:\/\d+)?)?$/.test(pathname)
      ? pathname : "OTHER";
  }
  function started(request: Request) {
    const document = request.isNavigationRequest() && request.resourceType() === "document";
    const rsc = request.headers()["rsc"] === "1";
    if (!document && !rsc) return;
    const id = ++nextId;
    ids.set(request, id);
    record("request", { id, document, rsc, path: route(request.url()) });
  }
  function responded(response: Response) {
    const id = ids.get(response.request());
    if (id !== undefined) record("response", { id, status: response.status() });
  }
  function finished(request: Request) {
    const id = ids.get(request);
    if (id !== undefined) record("finished", { id });
  }
  function failed(request: Request) {
    const id = ids.get(request);
    if (id !== undefined) record("failed", { id, aborted: request.failure()?.errorText === "net::ERR_ABORTED" });
  }
  function committed(frame: Frame) {
    if (frame === page.mainFrame()) record("committed", { path: route(frame.url()) });
  }
  page.on("request", started);
  page.on("response", responded);
  page.on("requestfinished", finished);
  page.on("requestfailed", failed);
  page.on("framenavigated", committed);
  record("observing", {});
  return {
    detailVisible(detail: "user" | "listing" | "booking") { record("detail-visible", { detail }); },
    stop() {
      page.off("request", started);
      page.off("response", responded);
      page.off("requestfinished", finished);
      page.off("requestfailed", failed);
      page.off("framenavigated", committed);
      record("stopped", {});
    },
  };
}
