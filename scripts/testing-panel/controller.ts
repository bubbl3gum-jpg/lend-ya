import { chromium, type Browser, type Page } from "playwright";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DemoError,
  newListing,
  roles,
  type Role,
  type Workspace,
  type source,
} from "./workspace";

const expected = [
  "Booking request saved",
  "Owner acceptance saved",
  "Inspection saved",
  "QR displayed",
  "Camera opened",
  "QR verified",
  "Physical receipt saved",
  "Monitor updated",
];
const happened = [
  "Request rejected",
  "Page did not update",
  "Camera unavailable",
  "Code expired",
  "State differs from expectation",
  "Required control unavailable",
];
export function observedRequest(
  rawUrl: string,
  origin: string,
  method: string,
  status: number,
) {
  const url = new URL(rawUrl);
  if (
    url.origin !== origin ||
    !["POST", "PATCH", "PUT", "DELETE", "GET"].includes(method)
  )
    return null;
  const match =
    /^\/api\/bookings(?:\/(\d+)(?:\/(handoff|return|inspection|dispute|meetup\/(?:issue|verify|receipt|checkin|fallback|status|test-location)))?)?$/.exec(
      url.pathname,
    );
  if (!match || (method === "GET" && status > 0 && status < 400)) return null;
  return {
    action: match[2] ?? (match[1] ? "booking detail" : "booking request"),
    booking: match[1] ? Number(match[1]) : null,
    method,
    status: status || "network failure",
  };
}
export function nextStep(row: Record<string, unknown>) {
  if (row.ambiguous || row.openCase)
    return "See the booking for case-specific obligations.";
  if (row.receivedAt && !row.inspected)
    return "Owner inspects the returned item.";
  if (row.status === "PENDING") return "Owner reviews the request.";
  if (row.status === "CONFIRMED" && !row.prepared)
    return "Owner saves pickup condition evidence.";
  if (row.status === "HANDOFF_PENDING")
    return "Both check in. Owner displays pickup QR. Renter scans and confirms receipt.";
  if (row.status === "IN_USE" && !row.submitted)
    return "Both check in for return. Renter records condition evidence.";
  if (row.submitted && !row.receivedAt)
    return "Renter displays return QR. Owner scans and confirms physical receipt.";
  return "Unavailable";
}

export async function controller(
  w: Workspace,
  origin: string,
  ids: Record<Role, number>,
  initialListing: number,
  build: ReturnType<typeof source>,
  onStop: (clean: boolean) => void,
  headless = false,
) {
  const sessions = new Map<Role, { browser: Browser; page: Page }>();
  let listing = initialListing,
    booking: number | null = null,
    panel: Page | undefined,
    adminDetail: Page | undefined;
  const observations: {
    actor: Role;
    time: string;
    action: string;
    booking: number | null;
    method: string;
    status: string | number;
    correlationId: string;
  }[] = [];
  const panelUrl = origin + "/__local_manual_panel";
  const json = async (page: Page, route: string) => {
    const response = await page
      .context()
      .request.get(origin + route, { maxRedirects: 0, timeout: 10000 });
    try {
      if (!response.ok())
        throw new DemoError(
          "Application access denied or unavailable (HTTP " +
            response.status() +
            ").",
        );
      return await response.json();
    } finally {
      await response.dispose();
    }
  };
  async function identity(role: Role, page: Page) {
    const { user } = await json(page, "/api/auth/me");
    if (
      user.id !== ids[role] ||
      user.email !== w.email(role) ||
      user.role !== (role === "ADMIN" ? "ADMIN" : "USER")
    )
      throw new DemoError(
        "The authenticated " + role + " identity differs from the fixture.",
      );
  }
  const home = (role: Role) =>
    booking
      ? (role === "ADMIN" ? "/admin/bookings/" : "/bookings/") + booking
      : role === "ADMIN"
        ? "/admin/bookings"
        : "/listings/" + listing;
  async function participantHome(page: Page, role: Role) {
    const target = origin + home(role);
    const response = await page.goto(target);
    if (!response?.ok() || page.url() !== target)
      throw new DemoError(role + " could not open the selected rental.");
    await page
      .getByRole("heading", {
        level: 1,
        name: "Synthetic cordless drill",
        exact: true,
      })
      .waitFor({ timeout: 15000 });
    if (booking !== null) {
      // The server renders rental actions disabled until the client is ready.
      await page
        .locator('[data-booking-ready="true"]')
        .waitFor({ timeout: 30000 })
        .catch(() => {
          throw new DemoError(
            role +
              " booking controls did not finish loading. Refresh that window and follow the booking again.",
          );
        });
    }
  }
  async function open(role: Role, navigate = false) {
    await w.verify();
    let session = sessions.get(role);
    if (!session || !session.browser.isConnected() || session.page.isClosed()) {
      await session?.browser.close().catch(() => {});
      const browser = await chromium.launch({
        headless,
        executablePath: process.env.MRT_BROWSER_PATH || undefined,
      });
      try {
        const ctx = await browser.newContext({ viewport: null });
        // Without a listener Playwright dismisses native confirmations immediately.
        // Leave them open for the tester's own OK or Cancel, including in reopened tabs.
        ctx.on("dialog", () => {});
        await ctx.addInitScript((name) => {
          document.addEventListener("DOMContentLoaded", () => {
            const prefix = name + " · ";
            // This callback runs in Chromium, outside the launcher's TS runtime.
            new MutationObserver(() => {
              if (!document.title.startsWith(prefix))
                document.title = prefix + document.title;
            }).observe(document.head, {
              childList: true,
              subtree: true,
              characterData: true,
            });
            if (!document.title.startsWith(prefix))
              document.title = prefix + document.title;
          });
        }, role);
        const page = await ctx.newPage();
        const res = await ctx.request.post(origin + "/api/auth/login", {
          headers: { Origin: origin },
          maxRedirects: 0,
          data: { email: w.email(role), password: w.keys.passwords[role] },
        });
        const status = res.status();
        await res.dispose();
        if (status !== 200)
          throw new DemoError(role + " login failed (HTTP " + status + ").");
        await identity(role, page);
        const observe = (
          url: string,
          method: string,
          status: number,
          errorId?: string,
        ) => {
          const attempt = observedRequest(url, origin, method, status);
          if (attempt) {
            observations.unshift({
              actor: role,
              time: new Date().toISOString(),
              correlationId:
                errorId &&
                /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(errorId)
                  ? errorId
                  : "Unavailable",
              ...attempt,
            });
            observations.splice(15);
          }
        };
        page.on("response", (r) =>
          observe(
            r.url(),
            r.request().method(),
            r.status(),
            r.headers()["x-error-id"],
          ),
        );
        page.on("requestfailed", (r) => observe(r.url(), r.method(), 0));
        session = { browser, page };
        sessions.set(role, session);
        if (role === "ADMIN") {
          panel = page;
          adminDetail = undefined;
          await installPanel(page);
        } else await participantHome(page, role);
      } catch (error) {
        await browser.close();
        sessions.delete(role);
        throw error;
      }
    } else {
      await identity(role, session.page);
      if (role === "ADMIN" && session.page.url() !== panelUrl)
        await session.page.goto(panelUrl);
      if (
        role !== "ADMIN" &&
        navigate &&
        session.page.url() !== origin + home(role)
      )
        await participantHome(session.page, role);
    }
    await session.page.bringToFront();
    return session.page;
  }
  async function choices() {
    return (
      await w.db.query(
        `SELECT b.id,b."listingId",b.status FROM "Booking" b JOIN manual_panel.listing l ON l.id=b."listingId"
      WHERE b."ownerId"=$1 AND b."renterId"=$2 ORDER BY b.id DESC`,
        [ids.OWNER, ids.RENTER],
      )
    ).rows;
  }
  async function monitor() {
    // A tester can switch rentals while the Admin detail request is in flight.
    const selectedBooking = booking;
    const selectedListing = listing;
    const bookings = await choices();
    let facts = null,
      events: unknown[] = [];
    if (selectedBooking !== null) {
      if (!bookings.some((row) => row.id === selectedBooking))
        throw new DemoError("Booking is outside this workspace.");
      const { record } = await json(
        panel!,
        "/api/admin/bookings/" + selectedBooking,
      );
      if (
        record.ownerId !== ids.OWNER ||
        record.renterId !== ids.RENTER ||
        record.listingId !== selectedListing
      )
        throw new DemoError("Booking scope changed.");
      const row = (
        await w.db.query(
          'SELECT * FROM "RentalCustody" WHERE "bookingId"=$1 AND "listingId"=$2',
          [selectedBooking, selectedListing],
        )
      ).rows[0];
      const checks = (
        await w.db.query(
          `SELECT DISTINCT ON (purpose,role) purpose,role,outcome,"expiresAt"
        FROM "MeetupCheckIn" WHERE "bookingId"=$1 AND "userId" IN ($2,$3) ORDER BY purpose,role,id DESC`,
          [selectedBooking, ids.OWNER, ids.RENTER],
        )
      ).rows;
      facts = {
        checkIns:
          checks
            .map(
              (c) =>
                c.purpose +
                " " +
                c.role +
                " " +
                c.outcome +
                " (expires " +
                c.expiresAt.toISOString() +
                ")",
            )
            .join(" · ") || "No check-ins recorded",
        status: record.status,
        pickup: row?.pickupAt ?? "No verified pickup recorded",
        pickupAssurance: row?.pickupProvenance ?? "Unavailable",
        returned: row?.receivedAt ?? "No verified receipt recorded",
        returnAssurance: row?.receiptProvenance ?? "Unavailable",
        ownerEvidence: record.handoff?.timestamp ?? "No submission",
        borrowerEvidence: record.return?.timestamp ?? "No submission",
        inspection: record.return?.inspectedAt ?? "No inspection recorded",
        next: row ? nextStep(row) : "Unavailable",
      };
      if (!row) {
        facts.pickup = "Unavailable";
        facts.returned = "Unavailable";
      }
      events = (
        await w.db.query(
          'SELECT kind,purpose,"actorId","createdAt" FROM "MeetupEvent" WHERE "bookingId"=$1 ORDER BY id DESC LIMIT 12',
          [selectedBooking],
        )
      ).rows;
    }
    return {
      build,
      workspace: w.id,
      ids,
      listing: selectedListing,
      booking: selectedBooking,
      bookings,
      facts,
      events,
      observations: observations.filter(
        (o) => o.booking === null || o.booking === selectedBooking,
      ),
      refreshed: new Date().toISOString(),
    };
  }
  async function detail() {
    if (!adminDetail || adminDetail.isClosed())
      adminDetail = await panel!.context().newPage();
    if (adminDetail.url() !== origin + home("ADMIN"))
      await adminDetail.goto(origin + home("ADMIN"));
    await adminDetail.bringToFront();
  }
  let busy = false;
  async function command(action: unknown, arg: unknown) {
    await w.verify();
    await identity("ADMIN", panel!);
    if (action === "poll") return monitor();
    if (busy) throw new DemoError("Another panel operation is in progress.");
    busy = true;
    try {
      if (action === "owner" || action === "renter")
        await open(action === "owner" ? "OWNER" : "RENTER");
      else if (action === "detail") await detail();
      else if (action === "follow") {
        const row = (await choices()).find((b) => b.id === arg);
        if (!row) throw new DemoError("Select a booking from this workspace.");
        booking = row.id;
        listing = row.listingId;
        await open("OWNER", true);
        await open("RENTER", true);
        await detail();
        await panel!.bringToFront();
      } else if (action === "another") {
        listing = await newListing(w, ids.OWNER);
        booking = null;
        await open("OWNER", true);
        await open("RENTER", true);
        if (adminDetail && !adminDetail.isClosed())
          await adminDetail.goto(origin + home("ADMIN"));
      } else if (action === "capture") {
        const input = arg as {
          expected?: unknown;
          happened?: unknown;
          actor?: unknown;
        };
        if (
          !input ||
          !expected.includes(String(input.expected)) ||
          !happened.includes(String(input.happened)) ||
          !roles.includes(input.actor as Role)
        )
          throw new DemoError(
            "Select the actor, expected result and observation.",
          );
        const state = await monitor();
        const name = "problem-" + Date.now() + ".json";
        await writeFile(
          path.join(w.dir, name),
          JSON.stringify(
            {
              time: state.refreshed,
              build,
              workspace: w.id,
              actor: input.actor,
              booking,
              listing,
              persisted: state.facts,
              events: state.events,
              observed: state.observations,
              expected: input.expected,
              happened: input.happened,
            },
            null,
            2,
          ),
          { mode: 0o600, flag: "wx" },
        );
        return { message: "Saved .test-artifacts/" + w.id + "/" + name };
      } else if (action === "stop" || action === "clean") {
        onStop(action === "clean");
      } else throw new DemoError("Unknown panel operation.");
      return { message: "Done" };
    } finally {
      busy = false;
    }
  }
  async function installPanel(page: Page) {
    // A page-scoped Playwright binding is the controller capability. There is no HTTP control endpoint.
    await page.exposeBinding("manualPanel", async (source, action, arg) => {
      if (
        source.page !== panel ||
        source.frame !== page.mainFrame() ||
        source.frame.url() !== panelUrl
      )
        throw new Error("Controller origin denied.");
      try {
        return await command(action, arg);
      } catch (error) {
        throw new Error(
          error instanceof DemoError
            ? error.message
            : "Workspace operation unavailable.",
        );
      }
    });
    await page.route(panelUrl, async (route) => {
      const req = route.request();
      if (
        req.method() !== "GET" ||
        !req.isNavigationRequest() ||
        req.frame() !== page.mainFrame()
      )
        return route.abort();
      return route.fulfill({
        contentType: "text/html",
        headers: {
          "Cache-Control": "no-store",
          "X-Frame-Options": "DENY",
          "Cross-Origin-Opener-Policy": "same-origin",
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
        },
        body: (
          await readFile(
            path.resolve("scripts/testing-panel/panel.html"),
            "utf8",
          )
        ).replace("/*REPORT_CHOICES*/", JSON.stringify({ expected, happened })),
      });
    });
    await page.goto(panelUrl);
    await page
      .getByText(/Application ready · Monitor connected/)
      .waitFor({ timeout: 15000 });
  }
  const close = async () => {
    await Promise.allSettled(
      [...sessions.values()].map((s) => s.browser.close()),
    );
  };
  try {
    for (const role of roles) await open(role);
  } catch (error) {
    await close();
    throw error;
  }
  return { open, close };
}
