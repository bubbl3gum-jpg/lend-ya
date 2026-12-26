import { reportSession, privateHeaders } from "@/lib/reporting";
import { parsePathId } from "@/lib/api-validation";
import { prisma } from "@/lib/prisma";
import { formatRentalTime } from "@/lib/booking-time";
import { internalServerError } from "@/lib/api-response";
import { randomBytes } from "node:crypto";
type RecordData = {
  booking: number;
  listing: number;
  serial: number;
  state: string;
  title: string;
  issued: string;
  pickup: string;
  due: string;
  received: string | null;
  events: { action: string; at: string }[];
};
const labels: Record<string, string> = {
  REPORT: "Owner submitted report",
  REVIEW: "Admin opened investigation",
  DISMISS: "Report dismissed",
  RESOLVE: "Case resolved",
  OPEN: "Awaiting review",
  DISMISSED: "Dismissed",
  RESOLVED: "Resolved",
};
const escapeText = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const s = await reportSession(request),
      id = parsePathId((await params).id);
    if (!s || !id) return new Response(null, { status: 403 });
    const [row] = await prisma.$queryRaw<
      { doc: RecordData | null }[]
    >`SELECT manual_panel.investigation_record(${s.token},${s.id}::int,${id}::int) doc`;
    const d = row.doc;
    if (!d) return new Response(null, { status: 404 });
    const nonce = randomBytes(16).toString("base64");
    const stamp = (s: string) =>
      escapeText(formatRentalTime(s, "en-US", "second"));
    const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Hustlen’ · Investigation record ${id}</title>
  <style>body{font:16px/1.6 system-ui;max-width:44rem;margin:5vh auto;padding:1.4rem;color:#19382d;overflow-wrap:anywhere}h1{font:2.2rem Georgia,serif}h2{font-size:1rem;border-top:1px solid;padding-top:1rem}button{background:#20513a;color:white;border:0;border-radius:2rem;padding:1em;cursor:pointer}@media print{button{display:none}body{margin:0}}</style>
  <header><strong>Hustlen’ · Staging</strong> / Record HT-${id}-${d.serial}</header>
  <h1>Suspected theft investigation record</h1><p>Generated ${stamp(d.issued)}</p>
  <p>Booking #${id} · Listing #${d.listing} · ${escapeText(d.title)}</p>
  <h2>Recorded handoff</h2>Pickup · ${stamp(d.pickup)}<br>Scheduled return · ${stamp(d.due)}<br>Receipt · ${d.received ? stamp(d.received) : "No confirmed receipt on file"}
  <h2>Case timeline</h2>${d.events.map((e) => `<p>${labels[e.action]} · ${stamp(e.at)}</p>`).join("")}
  <p>Current status · ${d.state === "REVIEW" ? "Under review" : labels[d.state]}</p>
  <h2>Scope of this record</h2><p>This document records platform events. It does not establish theft or liability, file a police report or authorize release of personal information.</p>
  <button type="button">Print or save as PDF</button><script nonce="${nonce}">document.querySelector("button").onclick=()=>window.print()</script></html>`;
    return new Response(html, {
      headers: {
        ...privateHeaders,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
      },
    });
  } catch (error) {
    return internalServerError("POST report record", error);
  }
}
